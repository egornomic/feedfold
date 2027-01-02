import { glob } from "node:fs/promises";
import { join, relative } from "node:path";
import send from "@fastify/send";
import type { FastifyInstance, FastifyReply } from "fastify";

export async function sendFile(
    reply: FastifyReply,
    root: string,
    file: string,
) {
    const { statusCode, headers, stream } = await send(
        reply.request.raw,
        file,
        {
            root,
            dotfiles: "allow",
        },
    );
    reply.code(statusCode).headers(headers);
    if (
        file === "sw.js" ||
        file.endsWith(".html") ||
        file.endsWith("security.txt")
    ) {
        reply.header("Cache-Control", "no-cache");
    } else if (/^assets\/[^/]+-[\w-]{8}\.\w+$/.test(file)) {
        reply.header("Cache-Control", "public, max-age=31536000, immutable");
    }
    return reply.send(stream);
}

// Register only files present at startup. No request path becomes a filesystem path.
export async function registerFiles(
    app: FastifyInstance,
    root: string,
    prefix: string,
) {
    for await (const entry of glob("**/*", {
        cwd: root,
        withFileTypes: true,
    })) {
        const file = relative(root, join(entry.parentPath, entry.name));
        if (!entry.isFile() || file === "index.html") {
            continue;
        }
        app.get(prefix + file, (_request, reply) =>
            sendFile(reply, root, file),
        );
    }
}
