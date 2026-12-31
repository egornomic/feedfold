import { describe, expect, it } from "vitest";
import { youtubeEmbedRequestHeaders } from "../../src/desktop/youtube-player.js";

const embed = {
  url: "https://www.youtube.com/embed/video-id?autoplay=1",
  resourceType: "subFrame",
  webContentsId: 7,
  requestHeaders: { Accept: "text/html" },
};

describe("desktop YouTube player requests", () => {
  it("identifies Feedfold when a player has no web referrer, without duplicating headers", () => {
    const referrer = "https://github.com/egornomic/feedfold/";
    expect(youtubeEmbedRequestHeaders(embed, 7)).toEqual({
      Accept: "text/html",
      Referer: referrer,
    });
    expect(
      youtubeEmbedRequestHeaders({ ...embed, requestHeaders: { referer: "feedfold://app/" } }, 7),
    ).toEqual({ referer: referrer });
  });

  it("leaves existing web referrers and requests outside the reader's YouTube player alone", () => {
    for (const request of [
      { ...embed, requestHeaders: { Referer: "https://reader.example/" } },
      { ...embed, webContentsId: 8 },
      { ...embed, resourceType: "mainFrame" },
      { ...embed, url: "https://www.youtube.com/watch?v=video-id" },
      { ...embed, url: "https://other.example/embed/video-id" },
      { ...embed, url: "http://www.youtube.com/embed/video-id" },
    ]) {
      const original = { ...request.requestHeaders };
      expect(youtubeEmbedRequestHeaders(request, 7)).toEqual(original);
    }
  });
});
