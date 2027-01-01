import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { registerFiles } from "../../src/server/http/static-files.js";

export const mediaRoutes = ["/player", "/tone.wav", "/test-media", "/delayed-image.svg"];

export async function registerReaderMedia(app: FastifyInstance) {
  // The reader API retrieves these posts as a publisher would serve them.
  app.get("/tweet-result", async () => ({
    mediaDetails: [
      {
        type: "video",
        video_info: {
          aspect_ratio: [3, 2],
          variants: [
            {
              content_type: "video/mp4",
              url: "https://video.twimg.com/test-media/article-video.mp4",
            },
          ],
        },
      },
    ],
  }));
  app.get("/readerchannel/42", async (request, reply) => {
    const photo = `${request.protocol}://${request.host}/delayed-image.svg`;
    return reply
      .type("text/html")
      .send(`<div class="tgme_widget_message" data-post="readerchannel/42">
      <a class="tgme_widget_message_photo_wrap" style="background-image:url('${photo}')"></a>
    </div>`);
  });
  app.get("/delayed-image.svg", async (_request, reply) => {
    return reply
      .type("image/svg+xml")
      .send(
        '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="teal"/></svg>',
      );
  });
  app.get("/tone.wav", async (_request, reply) => {
    const samples = 8000 * 30;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write("RIFF");
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(16000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(samples * 2, 40);
    return reply.type("audio/wav").send(wav);
  });
  await registerFiles(app, fileURLToPath(new URL("../fixtures/", import.meta.url)), "/test-media/");
  app.get("/player", async (_request, reply) =>
    reply
      .header("X-Frame-Options", "SAMEORIGIN")
      .header("Content-Security-Policy", "frame-ancestors *")
      .type("text/html")
      .send('<video src="/tone.wav" autoplay muted loop controls></video>'),
  );
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.url.startsWith("/player")) {
      reply.removeHeader("X-Frame-Options");
      reply.header("Content-Security-Policy", "frame-ancestors *");
    }
    return payload;
  });
}
