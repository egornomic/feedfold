import { describe, expect, it } from "vitest";
import { feedSourceUrl } from "../../src/client/features/feeds/feed-source.js";

describe("add feed source input", () => {
  it.each([
    [" https://example.com/feed.xml ", "https://example.com/feed.xml"],
    ["http://example.com/feed.xml", "http://example.com/feed.xml"],
    [" gwern.net ", "https://gwern.net"],
    ["example.com/feed.xml?format=rss#latest", "https://example.com/feed.xml?format=rss#latest"],
    ["example.com:8443/feed", "https://example.com:8443/feed"],
    ["xcopy.uk/banteg/rss", "https://x.com/banteg"],
  ])("normalizes the pasted address %s for discovery", (input, expected) => {
    expect(feedSourceUrl("rss", input)).toBe(expected);
  });

  it.each([
    [
      "youtube",
      "https://www.youtube.com/@kurzgesagt",
      [
        " @kurzgesagt ",
        "kurzgesagt",
        "https://www.youtube.com/@kurzgesagt?si=abc",
        "m.youtube.com/@kurzgesagt/videos",
      ],
    ],
    [
      "telegram",
      "https://t.me/Example_Channel",
      [
        "Example_Channel",
        "@Example_Channel",
        "https://t.me/Example_Channel",
        "t.me/s/Example_Channel/?before=123",
      ],
    ],
    [
      "x",
      "https://x.com/banteg",
      [
        "banteg",
        "@banteg",
        "https://x.com/banteg?s=21",
        "https://twitter.com/banteg/with_replies",
        "https://nitter.netbub.com/banteg/with_replies/rss",
      ],
    ],
  ] as const)(
    "resolves %s handles and shared links to a single profile",
    (source, profile, inputs) => {
      for (const input of inputs) expect(feedSourceUrl(source, input), input).toBe(profile);
    },
  );

  it("keeps the channel ID in YouTube channel and feed links", () => {
    const id = "UCsXVk37bltHxD1rDPwtNM8Q";
    const feed = `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`;
    expect(feedSourceUrl("youtube", `youtube.com/channel/${id}`)).toBe(
      `https://www.youtube.com/channel/${id}`,
    );
    for (const host of ["www.youtube.com", "youtube.com", "m.youtube.com"]) {
      expect(feedSourceUrl("youtube", `https://${host}/feeds/videos.xml?channel_id=${id}`)).toBe(
        feed,
      );
    }
  });

  it.each([
    ["youtube", "https://www.youtube.com/watch?v=abc"],
    ["youtube", "https://example.com/@kurzgesagt"],
    ["youtube", "https://example.com/feeds/videos.xml?channel_id=UCsXVk37bltHxD1rDPwtNM8Q"],
    ["youtube", "https://www.youtube.com/feeds/videos.xml?playlist_id=PL123"],
    ["youtube", "https://www.youtube.com/feeds/videos.xml?channel_id="],
    ["youtube", "https://www.youtube.com/watch?channel_id=UCsXVk37bltHxD1rDPwtNM8Q"],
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
