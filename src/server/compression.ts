import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { FastifyReply, FastifyRequest } from "fastify";

const compress = promisify(gzip);
const readerRoutes = new Set([
    "/api/bootstrap",
    "/api/articles",
    "/api/articles/:id",
]);

export async function compressResponse(
    request: FastifyRequest,
    reply: FastifyReply,
    payload: unknown,
) {
    if (request.method !== "GET" || reply.statusCode !== 200) {
        return payload;
    }
    const asset =
        payload instanceof Readable &&
        /\.(css|js)$/.test(request.routeOptions.url ?? "");
    const readerData =
        typeof payload === "string" &&
        readerRoutes.has(request.routeOptions.url ?? "");
    if (!asset && !readerData) {
        return payload;
    }
    reply.header("Vary", "Accept-Encoding");
    const encodings = request.headers["accept-encoding"]?.split(",") ?? [];
    const acceptsGzip = encodings.some((encoding) => {
        const [name, quality = "1"] = encoding
            .trim()
            .toLowerCase()
            .split(/;\s*q=/);
        return name === "gzip" && Number(quality) > 0;
    });
    if (!acceptsGzip) {
        return payload;
    }
    const compressed = await compress(
        payload instanceof Readable ? await buffer(payload) : payload,
    );
    reply.removeHeader("Content-Length");
    reply.header("Content-Encoding", "gzip");
    return compressed;
}
