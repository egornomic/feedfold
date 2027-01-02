import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AiMarkdown } from "../../src/client/features/reader/article/ai-markdown.js";
import type { AiGrounding } from "../../src/shared/ai.js";

function renderMarkdown(text: string, grounding?: AiGrounding): DocumentFragment {
  return JSDOM.fragment(
    renderToStaticMarkup(createElement(AiMarkdown, { text, grounding: grounding ?? null })),
  );
}

describe("AI Markdown", () => {
  it("renders inline and display math while preserving currency and code examples", () => {
    const fragment = renderMarkdown(
      `Inline $$E = mc^2$$. Costs $5 or $10.

$$
\\frac{1}{2} + \\sqrt{x}
$$

\`$$code$$\`

\`\`\`tex
$$example$$
\`\`\``,
    );
    expect(fragment.querySelectorAll("math")).toHaveLength(2);
    expect(fragment.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(fragment.querySelector("annotation")?.textContent).toBe("E = mc^2");
    expect(fragment.querySelector("p")?.textContent).toContain("Costs $5 or $10.");
    expect(fragment.querySelector("p code")?.textContent).toBe("$$code$$");
    expect(fragment.querySelector("pre code")?.textContent).toBe("$$example$$\n");
  });

  it("keeps malformed formulas readable and does not let math embed links or images", () => {
    const fragment = renderMarkdown(String.raw`$$\frac{$$

$$\href{javascript:alert(1)}{click}$$

$$\includegraphics{https://tracker.example.test/pixel.png}$$

Still readable.`);
    expect(fragment.querySelector(".katex-error")?.textContent).toBe(String.raw`\frac{`);
    expect(fragment.textContent).toContain("Still readable.");
    expect(fragment.querySelector("a, img, script")).toBeNull();
  });

  it("offers copying for fenced code while preserving whitespace and inline code", () => {
    const fragment = renderMarkdown('Inline `value`\n\n```js\n\tconst value = "<tag>";\n```');
    expect(fragment.querySelectorAll('button[aria-label="Copy code"]')).toHaveLength(1);
    expect(fragment.querySelector("pre")?.textContent).toBe('\tconst value = "<tag>";\n');
    expect(fragment.querySelector("p code")?.textContent).toBe("value");
  });

  it("renders formatted LLM output without changing its block order", () => {
    const fragment = renderMarkdown(`Here is the result:

• **Core technology:** Uses \`pread\`.
• **Value:** Runs locally.

Closing note.`);

    expect([...fragment.children].map((element) => element.tagName)).toEqual(["P", "UL", "P"]);
    expect(fragment.querySelectorAll("li")).toHaveLength(2);
    expect(fragment.querySelector("li strong")?.textContent).toBe("Core technology:");
    expect(fragment.querySelector("li code")?.textContent).toBe("pread");
    expect(fragment.textContent).not.toContain("**");
  });

  it("supports headings and GitHub-flavored result structures", () => {
    const fragment = renderMarkdown(`# Recommendation

~~Discarded~~ Current

| Model | Status |
| --- | --- |
| Local | Ready |

- [x] Verified`);

    expect(fragment.querySelector("h4")?.textContent).toBe("Recommendation");
    expect(fragment.querySelector("del")?.textContent).toBe("Discarded");
    expect(fragment.querySelector("table")?.textContent).toContain("LocalReady");
    expect(fragment.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  });

  it("keeps generated HTML, unsafe links, and remote images inert", () => {
    const fragment = renderMarkdown(`
[Safe](https://example.test/path)
[Unsafe](javascript:alert(1))
![Tracking pixel](https://tracker.example.test/pixel.png)
<strong>Raw HTML</strong>
`);
    const links = [...fragment.querySelectorAll("a")];

    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("https://example.test/path");
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(fragment.querySelector("img")).toBeNull();
    expect(fragment.querySelector("strong")).toBeNull();
  });

  it("keeps punctuation and spaces in the publisher links for a claim", () => {
    const text = "Winter arrives.";
    const fragment = renderMarkdown(text, {
      sources: [
        {
          uri: "https://news.example.test/report?section=art)&edition=1",
          title: 'The "Winter" edition',
        },
        { uri: "https://news.example.test/first report?q=a&copy;b", title: "Search for a&copy;b" },
      ],
      supports: [{ startIndex: 0, endIndex: text.length, sourceIndices: [0, 1] }],
      searchSuggestionsHtml: null,
    });

    expect([...fragment.querySelectorAll("a")].map((link) => [link.href, link.title])).toEqual([
      ["https://news.example.test/report?section=art)&edition=1", 'The "Winter" edition'],
      ["https://news.example.test/first%20report?q=a&copy;b", "Search for a&copy;b"],
    ]);
    expect(fragment.textContent).not.toContain("edition=1");
  });

  it.each([null, "<div>Search suggestions</div>"])(
    "links each claim to the right source with search suggestions set to %s",
    (searchSuggestionsHtml) => {
      const first = "The trial is free.";
      const text = `${first}\n\nIt lasts one week.`;
      const fragment = renderMarkdown(text, {
        sources: [
          { uri: "https://source.example.test/trial", title: "Trial length" },
          { uri: "https://source.example.test/pricing", title: "Pricing" },
        ],
        supports: [
          { startIndex: 0, endIndex: first.length, sourceIndices: [1] },
          { startIndex: first.length + 2, endIndex: text.length, sourceIndices: [0] },
        ],
        searchSuggestionsHtml,
      });
      const [price, duration] = fragment.querySelectorAll("p");
      expect(price?.textContent).toContain("The trial is free. 2");
      expect(price?.querySelector("a")).toMatchObject({
        href: "https://source.example.test/pricing",
        title: "Pricing",
      });
      expect(duration?.textContent).toContain("It lasts one week. 1");
      expect(duration?.querySelector("a")).toMatchObject({
        href: "https://source.example.test/trial",
        title: "Trial length",
      });
      const suggestions = fragment.querySelector('[aria-label="Google Search suggestions"]');
      if (searchSuggestionsHtml) expect(suggestions?.textContent).toBe("Search suggestions");
      else expect(suggestions).toBeNull();
    },
  );
});
