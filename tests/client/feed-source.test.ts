import { describe, expect, it } from "vitest";
import { feedSourceKey, feedSourceUrl } from "../../src/client/features/feeds/feed-source.js";

describe("add feed source input", () => {
  it("turns YouTube channel handles into discoverable channel URLs", () => {
    expect(feedSourceUrl("youtube", " @kurzgesagt ")).toBe("https://www.youtube.com/@kurzgesagt");
    expect(feedSourceUrl("youtube", "kurzgesagt")).toBe("https://www.youtube.com/@kurzgesagt");
  });

  it("keeps direct feed and website URLs unchanged", () => {
    expect(feedSourceUrl("rss", " https://example.com/feed.xml ")).toBe(
      "https://example.com/feed.xml",
    );
    expect(feedSourceUrl("rss", "https://example.com/articles")).toBe(
      "https://example.com/articles",
    );
    expect(feedSourceUrl("rss", "http://example.com/feed.xml")).toBe("http://example.com/feed.xml");
  });

  it.each([
    ["gwern.net/blog", "https://gwern.net/blog"],
    [" gwern.net ", "https://gwern.net"],
    ["example.com/feed.xml?format=rss#latest", "https://example.com/feed.xml?format=rss#latest"],
    ["example.com:8443/feed", "https://example.com:8443/feed"],
  ])("uses HTTPS for a website address without a protocol: %s", (input, expected) => {
    expect(feedSourceUrl("rss", input)).toBe(expected);
  });

  it("turns Telegram and X handles into discoverable source URLs", () => {
    expect(feedSourceUrl("telegram", "Example_Channel")).toBe("https://t.me/Example_Channel");
    expect(feedSourceUrl("telegram", "@Example_Channel")).toBe("https://t.me/Example_Channel");
    expect(feedSourceUrl("x", "banteg")).toBe("https://x.com/banteg");
    expect(feedSourceUrl("x", "@banteg")).toBe("https://x.com/banteg");
    expect(feedSourceUrl("rss", "xcopy.uk/banteg/rss")).toBe("https://x.com/banteg");
  });

  it.each([
    ["youtube", " https://www.youtube.com/@kurzgesagt?si=abc ", "kurzgesagt"],
    ["youtube", "m.youtube.com/@kurzgesagt/videos", "@kurzgesagt"],
    ["telegram", "https://t.me/example", "@example"],
    ["telegram", "t.me/s/example/?before=123", "example"],
    ["x", "https://x.com/banteg?s=21", "@banteg"],
    ["x", "x.com/banteg/", "banteg"],
    ["x", "https://twitter.com/banteg/with_replies", "@banteg"],
    ["x", "https://nitter.netbub.com/banteg/with_replies/rss", "@banteg"],
    ["x", "x.com/banteg/with_replies/rss", "banteg"],
  ] as const)("resolves %s links like handles: %s", (source, link, handle) => {
    expect(feedSourceUrl(source, link)).toBe(feedSourceUrl(source, handle));
  });

  it("keeps the channel ID in YouTube channel and feed links", () => {
    const id = "UCsXVk37bltHxD1rDPwtNM8Q";
    const feed = `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`;
    expect(feedSourceUrl("youtube", `youtube.com/channel/${id}`)).toBe(
      `https://www.youtube.com/channel/${id}`,
    );
    expect(feedSourceUrl("youtube", feed)).toBe(feed);
  });

  it.each([
    ["youtube", "https://www.youtube.com/watch?v=abc"],
    ["youtube", "https://example.com/@kurzgesagt"],
    ["telegram", "https://t.me/example/123"],
    ["telegram", "https://x.com/example"],
    ["telegram", "abcd"],
    ["x", "https://x.com/banteg/status/123"],
    ["x", "https://x.com.example.com/banteg"],
    ["x", "@too_long_for_a_handle"],
  ] as const)("rejects an invalid %s source: %s", (source, input) => {
    expect(() => feedSourceUrl(source, input)).toThrow();
  });
});

describe("subscription identity", () => {
  it.each([
    ["https://x.com/NASA", "https://x.com/nasa/rss"],
    ["https://twitter.com/NASA/with_replies/rss", "https://x.com/nasa/rss"],
    ["https://t.me/Telegram", "https://t.me/s/telegram"],
  ])("recognizes %s when already subscribed with a different spelling", (profile, feed) => {
    expect(feedSourceKey(profile)).toBe(feedSourceKey(feed));
  });

  it("keeps channels, profiles and case-sensitive feed addresses distinct", () => {
    const feeds = [
      "https://www.nasa.gov/feed/",
      "https://x.com/NASA",
      "https://x.com/NASA/media",
      "https://www.youtube.com/feeds/videos.xml?channel_id=UCAb",
      "https://www.youtube.com/feeds/videos.xml?channel_id=UCab",
      "https://example.com/Research",
      "https://example.com/research",
    ];
    expect(new Set(feeds.map(feedSourceKey)).size).toBe(feeds.length);
  });
});
