import { randomBytes } from "node:crypto";
import type { AppDatabase } from "../../src/server/database.js";

import { YouTubeTokenCipher } from "../../src/server/features/youtube/crypto.js";
import { YouTubeService } from "../../src/server/features/youtube/service.js";

export const refreshToken = "test-refresh-token";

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
