import { describe, expect, it } from "vitest";
import { youtubeFeedChannelId } from "../../src/shared/youtube.js";

describe("YouTube sync suggestion eligibility", () => {
  it("offers sync for channel feeds from either YouTube host", () => {
    const channels = ["www.youtube.com", "youtube.com"].map(
      (host) => `https://${host}/feeds/videos.xml?channel_id=UCsXVk37bltHxD1rDPwtNM8Q`,
    );
    const sources = [
      ...channels,
      "https://example.com/feed.xml",
      "https://example.com/feeds/videos.xml?channel_id=UCsXVk37bltHxD1rDPwtNM8Q",
      "https://www.youtube.com/feeds/videos.xml?playlist_id=PL123",
      "https://www.youtube.com/feeds/videos.xml?channel_id=",
      "https://www.youtube.com/@kurzgesagt",
    ];
    expect(sources.filter(youtubeFeedChannelId)).toEqual(channels);
  });
});
