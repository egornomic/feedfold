import type { ServerResponse } from "node:http";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ArticleStateInput } from "../../shared/api/reading-inputs.js";
import type { AuthSessions } from "../features/auth/sessions.js";
import type { ReaderChanges } from "../reader-changes.js";
import { checkReaderAccount, type RequestSession } from "./access.js";

// Six live responses can occupy every HTTP/1.1 connection in one browser.
// Leave room for navigation and edits, independently for each signed-in device.
const LIVE_STREAMS_PER_SESSION = 4;

interface ReaderStream {
    sessionHash: string;
    reader: string | undefined;
    sessionActive: () => boolean;
    close: () => void;
}

function sourceReader(request: FastifyRequest) {
    const reader = request.headers["x-feedfold-reader"];
    return typeof reader === "string" ? reader : undefined;
}

export function registerReaderEvents(
    app: FastifyInstance,
    {
        readers,
        sessions,
        session,
    }: {
        readers: ReaderChanges;
        sessions: AuthSessions;
        session: RequestSession;
    },
) {
    const streams = new Map<number, Set<ReaderStream>>();

    app.addHook("preClose", async () => {
        for (const connections of streams.values()) {
            for (const connection of connections) {
                connection.close();
            }
        }
    });

    type Updates = { Querystring: { reader?: string; account?: string } };
    app.get<Updates>("/api/refresh/events", (request, reply) => {
        const { user, token, tokenHash } = session(request);
        const { reader, account } = request.query;
        checkReaderAccount(user.publicId, account);
        const accountId = user.id;
        const stream = reply.raw;
        reply.hijack();
        stream.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
        });
        const connections = streams.get(accountId) ?? new Set<ReaderStream>();
        const version = readers.version(accountId);
        const sameSession = [...connections].filter(
            (connection) => connection.sessionHash === tokenHash,
        );
        if (sameSession.length >= LIVE_STREAMS_PER_SESSION) {
            stream.end(`event: version\ndata: ${version}\n\n`);
            return;
        }
        streams.set(accountId, connections);
        const sessionActive = () =>
            sessions.verify(token)?.user.id === accountId;
        const unsubscribe = readers.subscribe(
            accountId,
            (sourceReaderId, change) => {
                // The reader that made a change has already applied it.
                if (sourceReaderId !== undefined && sourceReaderId === reader) {
                    return;
                }
                if (!sessionActive()) {
                    close();
                    return;
                }
                writeEvent(
                    stream,
                    change === undefined
                        ? "data: changed\n\n"
                        : `event: article\ndata: ${JSON.stringify(change)}\n\n`,
                );
            },
        );
        const heartbeat = setInterval(() => {
            if (!sessionActive()) {
                close();
                return;
            }
            writeEvent(stream, ": keep-alive\n\n");
        }, 15_000);
        heartbeat.unref();
        const cleanup = () => {
            if (!connections.delete(connection)) {
                return;
            }
            clearInterval(heartbeat);
            unsubscribe();
            if (!connections.size) {
                streams.delete(accountId);
            }
        };
        const close = () => {
            cleanup();
            if (!stream.destroyed && !stream.writableEnded) {
                stream.end();
            }
        };
        const connection = {
            reader,
            sessionHash: tokenHash,
            sessionActive,
            close,
        };
        connections.add(connection);
        stream.once("close", cleanup);
        stream.once("finish", cleanup);
        stream.once("error", cleanup);
        writeEvent(stream, `event: connected\ndata: ${version}\n\n`);
    });

    function notifyReaders(
        request: FastifyRequest,
        change?: ArticleStateInput,
    ) {
        readers.publish(
            session(request).user.id,
            sourceReader(request),
            change,
        );
    }

    // Revoking a session closes only its event streams. Other devices keep
    // their current library version and do not need to fetch their lists.
    function closeExpiredSessions(request: FastifyRequest) {
        const source = sourceReader(request);
        const connections = streams.get(session(request).user.id);
        for (const connection of connections ?? []) {
            if (source !== undefined && connection.reader === source) {
                continue;
            }
            if (!connection.sessionActive()) {
                connection.close();
            }
        }
    }
    return { notifyReaders, closeExpiredSessions };
}

function writeEvent(stream: ServerResponse, event: string): void {
    if (stream.destroyed || stream.writableEnded) {
        return;
    }
    stream.write(event);
}
