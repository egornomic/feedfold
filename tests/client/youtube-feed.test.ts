import { describe, expect, it } from "vitest";
import { youtubeFeedChannelId } from "../../src/shared/youtube.js";

describe("YouTube sync suggestion eligibility", () => {
  it("offers sync for channel feeds from either YouTube host", () => {
    const id = "UCsXVk37bltHxD1rDPwtNM8Q";
    for (const host of ["www.youtube.com", "youtube.com"]) {
      expect(youtubeFeedChannelId(`https://${host}/feeds/videos.xml?channel_id=${id}`)).toBe(id);
    }
    for (const url of [
      `https://example.com/feeds/videos.xml?channel_id=${id}`,
      "https://www.youtube.com/feeds/videos.xml?playlist_id=PL123",
      "https://www.youtube.com/feeds/videos.xml?channel_id=",
      `https://www.youtube.com/watch?channel_id=${id}`,
    ]) {
      expect(youtubeFeedChannelId(url), url).toBeNull();
    }
  });
});
