import { randomBytes } from "node:crypto";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { getGlobalDispatcher, Pool, setGlobalDispatcher } from "undici";
import type { AppDatabase } from "../../src/server/database.js";

import { YouTubeTokenCipher } from "../../src/server/features/youtube/crypto.js";
import { YouTubeService } from "../../src/server/features/youtube/service.js";

const refreshToken = "test-refresh-token";

export function createTestYouTube(
  database: AppDatabase,
  origin: string,
  encryptionKey = randomBytes(32),
) {
  const cipher = new YouTubeTokenCipher(encryptionKey);
  const service = new YouTubeService(database, database.readers, {
    clientId: "test-client",
    clientSecret: randomBytes(32).toString("base64"),
    encryptionKey,
    redirectUri: new URL("/api/youtube/callback", origin).href,
  });
  const connect = (userId: number, token = refreshToken) =>
    database.connection
      .prepare(`INSERT INTO youtube_connections
        (user_id, channel_id, channel_title, refresh_token, next_sync_at)
        VALUES (?, ?, 'Reader channel', ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET refresh_token = excluded.refresh_token`)
      .run(userId, `UC${"r".repeat(22)}`, cipher.encrypt(userId, token), new Date().toISOString());
  return { service, cipher, connect };
}

export async function startRevocationProvider(onRevoke?: () => void | Promise<void>) {
  return startYouTubeProvider(async (request, response) => {
    const body = new URLSearchParams(await text(request));
    if (
      request.method === "POST" &&
      request.url === "/revoke" &&
      body.get("token") === refreshToken
    ) {
      await onRevoke?.();
      response.end("{}");
    } else {
      response.writeHead(400).end(JSON.stringify({ error: "invalid_request" }));
    }
  });
}

// Use a local HTTP provider for this suite only.
export async function startYouTubeProvider(handler: RequestListener) {
  const provider = createServer(handler);
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const previous = getGlobalDispatcher();
  const client = new Pool(`http://127.0.0.1:${(provider.address() as AddressInfo).port}`);
  setGlobalDispatcher(client);
  return async () => {
    setGlobalDispatcher(previous);
    await client.close();
    await provider[Symbol.asyncDispose]();
  };
}
