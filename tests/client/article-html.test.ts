// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it } from "vitest";
import { ArticleHtml } from "../../src/client/features/reader/article/article-html.js";
import { cleanArticleHtml } from "../../src/server/content/html.js";
import { waitFor } from "./react-harness.js";

describe("article HTML", () => {
  let container: HTMLDivElement;
  let render: (sanitizedHtml: string, className?: string) => Promise<void>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    render = async (sanitizedHtml, className = "article-content") => {
      await act(async () =>
        root.render(
          createElement(StrictMode, null, createElement(ArticleHtml, { sanitizedHtml, className })),
        ),
      );
    };
    return async () => {
      await act(async () => root.unmount());
      container.remove();
    };
  });

  it.each([
    ["encoded delimiters", "<p>&#36;&#36;x^2&#36;&#36;</p>", "x^2"],
    [
      "LaTeX environments",
      String.raw`<p>\begin{align}a&=b\end{align}</p>`,
      String.raw`\begin{align}a&=b\end{align}`,
    ],
  ])("renders %s after loading equation support", async (_name, sanitizedHtml, source) => {
    await render(sanitizedHtml);
    await waitFor(
      "equation",
      () => container.querySelector("math annotation")?.textContent === source,
    );
  });

  it("renders sanitized article and translation math without changing prices or code", async () => {
    const html = cleanArticleHtml(String.raw`<p>Inline \(E = mc^2\). Costs $5 or $10.</p>
      <p>\[\frac{1}{2}\]</p><p>$$\sqrt{x}$$</p>
      <pre><code>\(example\)</code></pre><p><code>$$code$$</code></p>
      <p>\(\frac\)</p><p>Still readable.</p>`);
    await render(html);
    await waitFor("article equations", () => container.querySelectorAll("math").length === 3);
    expect(container.querySelectorAll(".katex-display")).toHaveLength(2);
    expect(container.querySelector("annotation")?.textContent).toBe("E = mc^2");
    expect(container.querySelector("p")?.textContent).toContain("Costs $5 or $10.");
    expect(container.querySelector("pre code")?.textContent).toBe(String.raw`\(example\)`);
    expect(container.querySelector("p code")?.textContent).toBe("$$code$$");
    expect(container.querySelector(".katex-error")?.textContent).toBe(String.raw`\frac`);
    expect(container.textContent).toContain("Still readable.");
    await render(
      String.raw`<p>Translated \(a^2 + b^2 = c^2\).</p>`,
      "article-content article-translation",
    );
    await waitFor(
      "translated equation",
      () => container.querySelector("annotation")?.textContent === "a^2 + b^2 = c^2",
    );
    expect(container.querySelectorAll("math")).toHaveLength(1);
    await render("<p>Next article.</p>");
    expect(container.textContent).toBe("Next article.");
  });

  it("keeps code intact and updates copy controls when the reader changes content", async () => {
    const html =
      "<p>Inline <code>value</code></p><pre><code>\tconst value = &quot;&lt;tag&gt;&quot;;\n</code></pre><pre>second block</pre>";
    await render(html);
    expect(container.querySelectorAll('button[aria-label="Copy code"]')).toHaveLength(2);
    expect(container.querySelector("pre")?.textContent).toBe('\tconst value = "<tag>";\n');
    expect(container.querySelector("p code")?.textContent).toBe("value");
    await render("<pre>replacement</pre>");
    expect(container.querySelectorAll('button[aria-label="Copy code"]')).toHaveLength(1);
    expect(container.querySelector("pre")?.textContent).toBe("replacement");
    await render("<p>Prose only</p>");
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.textContent).toBe("Prose only");
  });

  it("keeps selected text visible when an article action renders", async () => {
    const html = "<p>Readers should retain this selection.</p>";

    await render(html);

    const textNode = container.querySelector("p")?.firstChild;
    if (!textNode) throw new Error("Article fixture is incomplete");
    const range = document.createRange();
    range.setStart(textNode, 8);
    range.setEnd(textNode, 21);
    const selection = document.getSelection();
    selection?.addRange(range);
    expect(selection?.toString()).toBe("should retain");

    await render(html);

    expect(selection?.toString()).toBe("should retain");
  });
});
