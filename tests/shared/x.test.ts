import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  withXVideoPlaceholder,
  xPostId,
  xVideoPlaceholderId,
  xVideoPostIds,
} from "../../src/shared/x.js";

const VIDEO_POST_ID = "2086315104472383847";
const OUTER_POST_ID = "2086315619226681697";
const CONTENT = `<p>Thank you for understanding 🙏</p><blockquote><b>Quoted post</b>
<a href="https://x.com/marclou/status/${VIDEO_POST_ID}#m"><br>Video<br>
<img src="https://pbs.twimg.com/amplify_video_thumb/2086314948196765696/img/poster.jpg"></a></blockquote>
<p>— <a href="https://x.com/marclou/status/${OUTER_POST_ID}#m">source post</a></p>`;
const CURRENT_POSTER_ID = "2087231350134980830";
const CURRENT_POSTER_CONTENT = `<p>Now in preview: The ChatGPT desktop app for Linux.</p>
<a href="https://x.com/OpenAI/status/${CURRENT_POSTER_ID}#m"><br>Video<br>
<img src="https://pbs.twimg.com/media/HPdd088aAAAEfFu.jpg"></a>`;

describe("X video helpers", () => {
  it("embeds the main and quoted videos in their own positions while preserving photos", () => {
    const html = `<a href="https://x.com/itspdfu/status/2098842999346077711#m"><br>Video<br><img src="https://pbs.twimg.com/amplify_video_thumb/2098842807964418048/img/h5Pnw3xv8TZKHkTB.jpg"></a>
      <blockquote><a href="https://x.com/itspdfu/status/2098819246134321283#m"><br>Video<br><img src="https://pbs.twimg.com/amplify_video_thumb/2098819232624422920/img/RiRYpzr68cDOsRDO.jpg"></a>
      <img src="https://pbs.twimg.com/media/HSCAGjSWkAcgQQN.jpg"></blockquote>`;
    const ids = xVideoPostIds("https://x.com/itspdfu/status/2098842999346077711#m", html);
    expect(ids).toEqual(["2098842999346077711", "2098819246134321283"]);
    const fragment = JSDOM.fragment(
      ids.reduce((content, id) => withXVideoPlaceholder(content, id, 5568), html),
    );
    const [main, quoted] = ids.map((id) => fragment.getElementById(xVideoPlaceholderId(5568, id)));
    expect(main?.parentNode).toBe(fragment);
    expect(quoted?.closest("blockquote")).toBeTruthy();
    expect([...fragment.querySelectorAll("img")].map((image) => image.src)).toEqual([
      "https://pbs.twimg.com/media/HSCAGjSWkAcgQQN.jpg",
    ]);
  });

  it("extracts post IDs from X status URLs", () => {
    expect(xPostId(`https://x.com/marclou/status/${VIDEO_POST_ID}#m`)).toBe(VIDEO_POST_ID);
    expect(xPostId(`https://example.com/marclou/status/${VIDEO_POST_ID}`)).toBeNull();
  });

  it("plays the quoted post's video without replacing the outer post's link", () => {
    const outer = `https://x.com/marclou/status/${OUTER_POST_ID}#m`;
    expect(xVideoPostIds(outer, CONTENT)).toEqual([VIDEO_POST_ID]);
    const fragment = JSDOM.fragment(withXVideoPlaceholder(CONTENT, VIDEO_POST_ID, 42));
    expect(fragment.querySelector("img")).toBeNull();
    expect(fragment.querySelector("a")?.href).toBe(outer);
    expect(
      fragment.getElementById(xVideoPlaceholderId(42, VIDEO_POST_ID))?.closest("blockquote"),
    ).toBeTruthy();
  });

  it("uses the article link for an unlinked native video poster but not for a photo", () => {
    const url = `https://x.com/marclou/status/${VIDEO_POST_ID}`;
    expect(
      xVideoPostIds(url, '<img src="https://pbs.twimg.com/ext_tw_video_thumb/poster.jpg">'),
    ).toEqual([VIDEO_POST_ID]);
    expect(xVideoPostIds(url, '<img src="https://pbs.twimg.com/media/photo.jpg">')).toEqual([]);
  });

  it("replaces only the playable media link alongside escaped fragments and captioned photos", () => {
    const links = `<a href="https://x.com/person&amp;#39;/status/${VIDEO_POST_ID}"><br>Video<br><img src="poster.jpg"></a>
      <a href="https://x.com/person/status/${OUTER_POST_ID}#m">Video<br><img src="https://pbs.twimg.com/media/fixture.jpg"><br>from yesterday</a>`;
    const html = links + CURRENT_POSTER_CONTENT;
    expect(xVideoPostIds(null, html)).toEqual([CURRENT_POSTER_ID]);
    const fragment = JSDOM.fragment(withXVideoPlaceholder(html, CURRENT_POSTER_ID, 7));
    expect(fragment.getElementById(xVideoPlaceholderId(7, CURRENT_POSTER_ID))).not.toBeNull();
    expect(
      [...fragment.querySelectorAll("a img")].map((image) => image.getAttribute("src")),
    ).toEqual(["poster.jpg", "https://pbs.twimg.com/media/fixture.jpg"]);
    expect(fragment.textContent).toContain("from yesterday");
  });
});
