import { once } from "node:events";
import {
    createServer,
    type Server as HttpServer,
    type IncomingMessage,
    type OutgoingHttpHeaders,
    request as requestHttp,
    type ServerResponse,
} from "node:http";
import { type AddressInfo, connect as connectTcp, type Socket } from "node:net";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import {
    type PublicAddressResolver,
    PublicNetworkError,
    publicHttpUrl,
    resolvePublicAddress,
} from "./addresses.js";

function proxyError(response: ServerResponse): void {
    if (response.headersSent) {
        response.destroy();
        return;
    }
    response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Public target unavailable");
}

export class PinnedPublicProxy {
    readonly #server: HttpServer;
    readonly #sockets = new Set<Socket>();
    #url: Promise<string> | undefined;
    #agent: ProxyAgent | undefined;
    #closed = false;

    constructor(
        private readonly connectTimeoutMs = 15_000,
        private readonly resolveAddress: PublicAddressResolver = resolvePublicAddress,
    ) {
        this.#server = createServer((request, response) => {
            void this.#forwardHttp(request, response);
        });
        this.#server.on("connect", (request, socket, head) => {
            void this.#forwardConnect(request, socket as Socket, head);
        });
        this.#server.on("connection", (socket) => this.#trackSocket(socket));
    }

    url(): Promise<string> {
        if (this.#closed) {
            return Promise.reject(
                new PublicNetworkError(
                    "Publisher connections have stopped.",
                    "network",
                ),
            );
        }
        this.#url ??= this.#listen();
        return this.#url;
    }

    async #listen() {
        this.#server.listen(0, "127.0.0.1");
        await once(this.#server, "listening");
        this.#server.unref();
        const address = this.#server.address() as AddressInfo;
        return `http://127.0.0.1:${address.port}`;
    }

    // Validate before dispatch to report a useful error to the reader. The
    // proxy validates again at the point where it opens the connection.
    fetch = async (value: string, options: RequestInit): Promise<Response> => {
        const url = publicHttpUrl(value);
        await this.resolveAddress(url.hostname);
        const uri = await this.url();
        this.#agent ??= new ProxyAgent({ uri, proxyTunnel: true });
        const response = await undiciFetch(url, {
            ...(options as unknown as Parameters<typeof undiciFetch>[1]),
            dispatcher: this.#agent,
        });
        return response as unknown as Response;
    };

    async close(): Promise<void> {
        this.#closed = true;
        await this.#url?.catch(() => undefined);
        await this.#agent?.destroy();
        for (const socket of this.#sockets) {
            socket.destroy();
        }
        this.#sockets.clear();
        if (!this.#server.listening) {
            return;
        }
        await new Promise<void>((resolve) =>
            this.#server.close(() => resolve()),
        );
    }

    async #forwardHttp(
        request: IncomingMessage,
        response: ServerResponse,
    ): Promise<void> {
        try {
            const target = publicHttpUrl(request.url ?? "");
            if (target.protocol !== "http:") {
                throw new PublicNetworkError(
                    "Use CONNECT for secure proxy requests.",
                    "inaccessible",
                );
            }
            const pinned = await this.resolveAddress(target.hostname);
            if (response.destroyed) {
                return;
            }
            const headers: OutgoingHttpHeaders = {
                ...request.headers,
                host: target.host,
            };
            delete headers["proxy-authorization"];
            delete headers["proxy-connection"];
            const upstream = requestHttp(
                {
                    family: pinned.family,
                    headers,
                    host: pinned.address,
                    method: request.method,
                    path: `${target.pathname}${target.search}`,
                    port: target.port ? Number(target.port) : 80,
                },
                (upstreamResponse) => {
                    response.writeHead(
                        upstreamResponse.statusCode ?? 502,
                        upstreamResponse.statusMessage,
                        upstreamResponse.headers,
                    );
                    upstreamResponse.once("error", () => response.destroy());
                    upstreamResponse.pipe(response);
                },
            );
            upstream.setTimeout(this.connectTimeoutMs, () =>
                upstream.destroy(),
            );
            upstream.once("socket", (socket) => this.#trackSocket(socket));
            upstream.once("error", () => proxyError(response));
            // The request may already be complete when the browser leaves
            // an open response, such as a live news stream.
            response.once("close", () => {
                if (!response.writableFinished) {
                    upstream.destroy();
                }
            });
            request.pipe(upstream);
        } catch {
            proxyError(response);
        }
    }

    async #forwardConnect(
        request: IncomingMessage,
        client: Socket,
        head: Buffer,
    ): Promise<void> {
        let upstreamSocket: Socket | undefined;
        client.once("error", () => upstreamSocket?.destroy());
        try {
            const authority = request.url;
            if (!authority) {
                throw new PublicNetworkError(
                    "The proxy target is missing.",
                    "inaccessible",
                );
            }
            let target: URL;
            try {
                // URL removes the scheme's default port. Match the fallback
                // below so an explicit port 80 survives the tunnel.
                target = new URL(`https://${authority}`);
            } catch {
                throw new PublicNetworkError(
                    "The proxy target is invalid.",
                    "inaccessible",
                );
            }
            const port = target.port ? Number(target.port) : 443;
            if (!Number.isInteger(port) || port < 1 || port > 65_535) {
                throw new PublicNetworkError(
                    "The proxy target port is invalid.",
                    "inaccessible",
                );
            }
            const pinned = await this.resolveAddress(target.hostname);
            if (client.destroyed || client.readableEnded) {
                return;
            }
            const upstream = connectTcp({
                family: pinned.family,
                host: pinned.address,
                port,
            });
            upstreamSocket = upstream;
            this.#trackSocket(upstream);
            client.once("close", () => upstream.destroy());
            const fail = (): void => {
                if (!client.destroyed) {
                    client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
                }
                upstream.destroy();
            };
            upstream.setTimeout(this.connectTimeoutMs, fail);
            upstream.once("error", fail);
            upstream.once("connect", () => {
                upstream.setTimeout(0);
                upstream.off("error", fail);
                upstream.once("error", () => client.destroy());
                client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
                if (head.length > 0) {
                    upstream.write(head);
                }
                client.pipe(upstream);
                upstream.pipe(client);
            });
        } catch {
            if (!client.destroyed) {
                client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
            }
        }
    }

    #trackSocket(socket: Socket): void {
        // A keep-alive socket can serve many HTTP requests.
        if (this.#sockets.has(socket)) {
            return;
        }
        this.#sockets.add(socket);
        socket.once("close", () => this.#sockets.delete(socket));
    }
}
