import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { contentMatcher, matchContent } from "../../src/shared/content-filter.js";

function hide(pattern: string, target: "paragraph" | "section" = "paragraph", wholeWords = true) {
  return contentMatcher({ field: "paragraph", pattern, target, wholeWords });
}

describe("article content filters", () => {
  const appeal = `<div><h3>Fund our work</h3><div><img src="https://example.org/support.png"><p></p>
  <p>Our <a href="/about">editorial team</a> relies on readers.</p><div></div><p> </p></div></div>`;
  const article = `${appeal}<p>First line of the story.</p><p>Our editorial team also contributed.</p>`;

  it("removes a whole appeal while keeping an unrelated paragraph that uses the same phrase", () => {
    const paragraph = matchContent(article, "", [hide("editorial team")]);
    expect(paragraph?.count).toBe(2);
    expect(paragraph?.passages[0]?.blocks[0]?.section).toBe(true);
    const partial = JSDOM.fragment(paragraph?.filteredHtml() ?? "");
    expect(partial.querySelector("img")).not.toBeNull();
    expect(partial.querySelector("h3")?.textContent).toBe("Fund our work");
    const section = matchContent(article, "", [hide("editorial team", "section")]);
    expect(section?.count).toBe(1);
    expect(section?.passages[0]?.after).toBe("First line of the story.");
    expect(section?.passages[0]?.blocks[0]?.image).toBe("https://example.org/support.png");
    const visible = JSDOM.fragment(section?.filteredHtml() ?? "");
    expect(visible.querySelector("img,h3")).toBeNull();
    expect(visible.querySelectorAll("p")).toHaveLength(2);
    expect(visible.querySelector("p")?.textContent).toBe("First line of the story.");
    expect(visible.querySelector("template")?.content.querySelector("h3")?.textContent).toBe(
      "Fund our work",
    );
  });

  it("hides a standalone donation line without treating its parent or the story as a paragraph", () => {
    const body =
      '<div><p>Story.</p><div><p><img src="/support"></p><div>Help us continue</div><p></p></div><p>More news.</p></div>';
    const line = matchContent(body, "", [hide("Help us")]);
    expect(line?.count).toBe(1);
    const partial = JSDOM.fragment(line?.filteredHtml() ?? "");
    expect(partial.querySelector("img")?.getAttribute("src")).toBe("/support");
    expect(partial.textContent).toBe("Story.More news.");
    const section = matchContent(body, "", [hide("Help us", "section")]);
    const visible = JSDOM.fragment(section?.filteredHtml() ?? "");
    expect(visible.querySelector("img")).toBeNull();
    expect(visible.textContent).toBe("Story.More news.");
    expect(visible.querySelector("template")?.content.textContent).toBe("Help us continue");
  });

  it("previews the same groups of consecutive paragraphs as the reader", () => {
    const body = "<p>A.</p><p>Promo one.</p>\n<p>Promo two.</p><p>B.</p><p>Promo three.</p>";
    const match = matchContent(body, "", [hide("promo")]);
    const passages = match?.passages;
    expect(passages?.map(({ blocks }) => blocks.map(({ line }) => line))).toEqual([
      ["Promo one.", "Promo two."],
      ["Promo three."],
    ]);
    expect(passages?.[0]).toMatchObject({ before: "A.", after: "B." });
    const reader = JSDOM.fragment(match?.filteredHtml() ?? "");
    expect(
      [...reader.querySelectorAll("template")].map((t) => t.content.childElementCount),
    ).toEqual([2, 1]);
  });

  it("keeps a section containing other prose even when the heading and keyword match", () => {
    const body = "<section><h2>News</h2><p>Fund us.</p><p>Actual news.</p></section>";
    expect(matchContent(body, "", [hide("Fund", "section")])).toBeNull();
    const paragraph = matchContent(body, "", [hide("Fund")]);
    expect(paragraph?.passages[0]?.blocks[0]).toMatchObject({ line: "Fund us.", section: false });
    expect(JSDOM.fragment(paragraph?.filteredHtml() ?? "").textContent).toBe("NewsActual news.");
  });

  it("matches visible words across formatting and ignores URLs, substrings and other blocks", () => {
    const html =
      '<h2>Cardano</h2><p><a href="https://example.org/cardano">Link</a></p>' +
      "<p>Cardanology</p><p>Écardano</p><p>New <b>CAR</b>dano’s news</p><p>Car</p><p>dano</p>";
    const match = matchContent(html, "", [hide("cardano"), hide("news")]);
    expect(match?.count).toBe(1);
    const result = JSDOM.fragment(match?.filteredHtml() ?? "");
    expect(result.querySelector("h2")?.textContent).toBe("Cardano");
    expect(result.querySelectorAll("p")).toHaveLength(5);
    expect(result.querySelector("a")?.href).toBe("https://example.org/cardano");
    expect(matchContent(html, "", [hide("cardano", "paragraph", false)])?.count).toBe(3);
  });

  it("keeps a reveal control in each filtered list item without losing sibling text or media", () => {
    const html =
      '<ul><li><p>Cardano</p></li><li><p>More Cardano.</p><p>Keep this.</p></li><li><p>Cardano</p><img src="/photo"></li></ul>';
    const result = JSDOM.fragment(matchContent(html, "", [hide("cardano")])?.filteredHtml() ?? "");
    expect(result.querySelectorAll("li > template")).toHaveLength(3);
    expect(result.querySelectorAll("li")[1]?.textContent).toBe("Keep this.");
    expect(result.textContent).toBe("Keep this.");
    expect(result.querySelector("img")).not.toBeNull();
  });

  it("treats punctuation literally, collapses spaces and matches plain feed summaries", () => {
    const phrase = hide("C++   weekly (v2.0)");
    expect(
      matchContent("<p>C++&nbsp;weekly<br>(v2.0)</p><p>C++ weekly (v2x0)</p>", "", [phrase])?.count,
    ).toBe(1);
    expect(matchContent(null, "C++ weekly (v2.0)", [phrase])?.filteredHtml()).toBe("");
    expect(matchContent("<p>Actual text.</p>", "C++ weekly (v2.0)", [phrase])).toBeNull();
  });
});
