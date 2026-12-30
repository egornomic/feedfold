import { pipeline, Readable } from "node:stream";
import { createGzip } from "node:zlib";
import type { FastifyReply, FastifyRequest } from "fastify";

const readerRoutes = new Set([
    "/api/bootstrap",
    "/api/articles",
    "/api/articles/:id",
]);

function prefersGzip(header = "") {
    const weights = new Map<string, number>();
    for (const encoding of header.toLowerCase().split(",")) {
        const [token, parameter] = encoding.split(";", 2);
        const name = token?.trim();
        const quality = parameter?.trim();
        if (name && (quality === undefined || quality.startsWith("q="))) {
            weights.set(
                name,
                quality === undefined ? 1 : Number(quality.slice(2)),
            );
        }
    }
    const gzip = weights.get("gzip") ?? weights.get("*") ?? 0;
    return gzip > 0 && gzip >= (weights.get("identity") ?? 0);
}

export async function compressResponse(
    request: FastifyRequest,
    reply: FastifyReply,
    payload: unknown,
) {
    if (request.method !== "GET" || reply.statusCode !== 200) {
        return payload;
    }
    const route = request.routeOptions.url ?? "";
    const page =
        !route.startsWith("/api/") &&
        String(reply.getHeader("Content-Type")).startsWith("text/html");
    const asset =
        payload instanceof Readable &&
        (page || /\.(css|js|svg|webmanifest)$/.test(route));
    const text =
        typeof payload === "string" && (page || readerRoutes.has(route));
    if (!asset && !text) {
        return payload;
    }
    const vary = reply.getHeader("Vary");
    reply.header("Vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding");
    if (!prefersGzip(request.headers["accept-encoding"])) {
        return payload;
    }
    reply.removeHeader("Content-Length");
    reply.header("Content-Encoding", "gzip");
    const compressed = createGzip();
    if (asset) {
        // Fastify handles errors on the returned stream. Stop reading the file
        // if the client closes the connection.
        pipeline(payload, compressed, () => {});
    } else {
        compressed.end(payload);
    }
    return compressed;
}
