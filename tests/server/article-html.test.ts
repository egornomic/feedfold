import { JSDOM } from "jsdom";
import katex from "katex";
import { describe, expect, it } from "vitest";
import { cleanArticleHtml } from "../../src/server/article-html.js";
import { feedSummary } from "../../src/server/feed-parser.js";

function articleBody(html: string): HTMLElement {
  return new JSDOM(`<body>${html}</body>`).window.document.body;
}

describe("article HTML rendering", () => {
  it("keeps the language and reading direction of multilingual passages and attributions", () => {
    const source = `<blockquote lang="ar" dir="rtl">العدد <bdi>ABC 123</bdi></blockquote>
      <p lang="he" dir="rtl">— נועה</p><p lang="fr" dir="ltr">Une traduction.</p>`;
    const body = articleBody(cleanArticleHtml(source));
    expect(body.querySelector("blockquote[lang=ar][dir=rtl] bdi")?.textContent).toBe("ABC 123");
    expect(body.querySelector("figcaption[lang=he][dir=rtl]")?.textContent).toBe("— נועה");
    expect(body.querySelector("p[lang=fr][dir=ltr]")?.textContent).toBe("Une traduction.");
  });

  it("omits margin toggles but keeps the image, caption and mathematical symbols", () => {
    const source = `<figure><label class="margin-toggle" for="mf-0">&#8853;</label>
      <input type="checkbox" id="mf-0" class="margin-toggle">
      <span class="marginnote"><img src="/diagram.png"><br>A ⊕ B</span></figure>`;
    const body = articleBody(cleanArticleHtml(source));
    expect(body.querySelector("img")?.getAttribute("src")).toBe("/diagram.png");
    expect(body.textContent?.trim()).toBe("A ⊕ B");
    expect(feedSummary(source)).toBe("A ⊕ B");
  });

  it("leaves navigation, unrelated pages and missing destinations as ordinary links", () => {
    const body = articleBody(
      cleanArticleHtml(
        `<a href="#chapter">Chapter</a><div id="chapter">Chapter text</div>
       <sup><a href="https://elsewhere.test/essay#detail">1</a></sup>
       <sup><a href="/other#detail">2</a></sup>
       <sup><a href="#missing">3</a></sup>
       <ol><li id="detail">Unrelated item</li></ol>`,
        "https://example.test/essay",
      ),
    );
    expect([...body.querySelectorAll("a")].map((link) => link.href)).toEqual([
      "https://example.test/essay#chapter",
      "https://elsewhere.test/essay#detail",
      "https://example.test/other#detail",
      "https://example.test/essay#missing",
    ]);
    expect(body.querySelectorAll("[data-reader-note-ref]")).toHaveLength(0);
  });

  it("uses the destination before a tooltip and keeps only safe formatting from tooltip notes", () => {
    const url = "https://example.test/essay";
    const html = cleanArticleHtml(
      `<p><a role="doc-noteref" href="#extra" title="Abbreviated">a</a>
       <a href="#second" title="More &lt;a href='/sources'&gt;&lt;em onclick='bad()'&gt;detail&lt;/em&gt;&lt;/a&gt;&lt;script&gt;bad()&lt;/script&gt;"><sup>2</sup></a></p>
       <aside id="extra" role="doc-footnote">Full note</aside>`,
      url,
    );
    const body = articleBody(html);
    expect(
      [...body.querySelectorAll("[data-reader-note]")].map((note) => note.textContent),
    ).toEqual(["Full note", "More detail"]);
    expect(body.querySelector("em")?.textContent).toBe("detail");
    expect(body.querySelector("li a")?.getAttribute("href")).toBe("https://example.test/sources");
    expect(body.querySelector("script, [onclick], [id], [title]")).toBeNull();
    expect(cleanArticleHtml(html, url)).toBe(html);
  });

  it.each(["mathml", "htmlAndMathml"] as const)(
    "preserves publisher equations from %s as one renderable formula",
    (output) => {
      const formula = String.raw`f\colon[a,b]\to\mathbb{R},\quad a < b`;
      for (const displayMode of [false, true]) {
        const rendered = katex.renderToString(formula, { output, displayMode });
        const html = cleanArticleHtml(`<p>Before ${rendered} after.</p>`);
        const expected = displayMode ? `\\[${formula}\\]` : `\\(${formula}\\)`;
        expect(articleBody(html).textContent).toBe(`Before ${expected} after.`);
        expect(cleanArticleHtml(html)).toBe(html);
      }
    },
  );

  it("preserves asterisk-prefixed code and distinguishes their data and layout tables", () => {
    const html = cleanArticleHtml(
      `<p>Views are declarative markup in <code>.native</code> files.</p>
       <pre><code>native init my_app
cd my_app
native dev
</code></pre>
       <table><tbody><tr><td><img src="/notes.png" alt="Notes"></td><td><img src="/calculator.png" alt="Calculator"></td></tr></tbody></table>
       <table><thead><tr><th>Got a tip?</th></tr></thead><tbody><tr><td>Send it to WIRED.</td></tr></tbody></table>
       <table><thead><tr><th>Example</th><th>What it shows</th></tr></thead><tbody><tr><td>calculator</td><td>A complete small app.</td></tr></tbody></table>`,
      "https://github.com/vercel-labs/native",
    );
    const body = articleBody(html);
    const tables = body.querySelectorAll("table");

    expect(body.querySelector("pre code")?.textContent).toBe(
      "native init my_app\ncd my_app\nnative dev\n",
    );
    expect(body.querySelector("p code")?.textContent).toBe(".native");
    expect(tables).toHaveLength(3);
    expect(tables[0]?.closest(".article-table-scroll")).toBeNull();
    expect(tables[1]?.closest(".article-table-scroll")).toBeNull();
    expect(tables[2]?.parentElement).toMatchObject({
      className: "article-table-scroll",
      tabIndex: 0,
    });
    expect(tables[2]?.parentElement?.getAttribute("role")).toBe("region");
    expect(tables[2]?.parentElement?.getAttribute("aria-label")).toBe("Scrollable table");

    const cleanedAgain = articleBody(cleanArticleHtml(html));
    expect(cleanedAgain.querySelectorAll(".article-table-scroll")).toHaveLength(1);
  });

  it("associates the marked Torvalds attribution without absorbing Daring Fireball commentary", () => {
    const html = cleanArticleHtml(
      `<blockquote><p>I realize that some people really dislike AI, but this is an area where I'm willing to absolutely put my foot down as the top-level maintainer.</p></blockquote>
       <p>— <a href="https://lore.kernel.org/example">Linus Torvalds</a>, Linux Media Mailing List</p>
       <blockquote><p>OpenAI says it’s folding ChatGPT, Codex, and its developer-facing API into one core product team.</p></blockquote>
       <p>I’ll give them credit for sticking with a plan for two whole months to get this out the door.</p>`,
    );
    const body = articleBody(html);
    const quotes = body.querySelectorAll("blockquote");

    expect(quotes).toHaveLength(2);
    const attributedQuote = quotes[0]?.closest("figure.article-quote");
    expect(attributedQuote?.querySelector("figcaption")?.textContent).toContain(
      "Linus Torvalds, Linux Media Mailing List",
    );
    expect(attributedQuote?.nextElementSibling?.tagName).toBe("BLOCKQUOTE");
    expect(quotes[1]?.closest("figure")).toBeNull();
    expect(quotes[1]?.nextElementSibling?.textContent).toContain(
      "I’ll give them credit for sticking with a plan",
    );

    const cleanedAgain = articleBody(cleanArticleHtml(html));
    expect(cleanedAgain.querySelectorAll("figure.article-quote")).toHaveLength(1);
  });

  it("applies one quotation-mark treatment to prose, callouts, and structured quotes", () => {
    const html = cleanArticleHtml(
      `<blockquote>
         <p>Beginning July 20, Claude Fable 5 will be included in all Max and Team Premium plans, at 50% of limits.</p>
         <p>Pro and Team Standard users will continue to have access to Fable via usage credits, and will receive a one-time $100 credit.</p>
       </blockquote>
       <blockquote><p><strong>Abstract:</strong> This quotation starts with a former callout keyword.</p></blockquote>
       <blockquote><p>Under the new terms:</p><ul><li>Structured quotation item</li></ul></blockquote>
       <blockquote><p>[!TIP] Run <code>native check</code> before building.</p></blockquote>
       <blockquote><p>“This publisher already included an opening quote.”</p></blockquote>
       <blockquote>&quot;We are honored to share this update.&quot;</blockquote>
       <blockquote><p>„Ten wydawca również dodał znak otwierający.”</p></blockquote>
       <blockquote><p>Final quotation.</p></blockquote>`,
    );
    const body = articleBody(html);
    const quotes = body.querySelectorAll("blockquote");

    expect(quotes).toHaveLength(8);
    expect([...quotes].map((quote) => quote.className)).toEqual([
      "article-prose-quote-marked",
      "article-prose-quote-marked",
      "article-prose-quote-marked",
      "article-prose-quote-marked",
      "",
      "",
      "",
      "article-prose-quote-marked",
    ]);
    expect(body.querySelectorAll("blockquote > .article-quote-mark")).toHaveLength(5);
    for (const marker of body.querySelectorAll("blockquote > .article-quote-mark")) {
      expect(marker).toMatchObject({ ariaHidden: "true", textContent: "“" });
    }
    expect(quotes[1]?.textContent).toContain("Abstract: This quotation");
    expect(quotes[2]?.querySelector("ul li")?.textContent).toBe("Structured quotation item");
    expect(quotes[4]?.textContent).toContain("“This publisher already included");
    expect(quotes[6]?.textContent).toContain("„Ten wydawca również dodał");

    expect(cleanArticleHtml(html)).toBe(html);
  });

  it.each(["「余白が大事だ。」", "‘A quiet hour.’", "”En läsare.”"])(
    "keeps the publisher’s quotation marks around %s",
    (quote) => {
      const body = articleBody(cleanArticleHtml(`<blockquote><p>${quote}</p></blockquote>`));
      expect(body.querySelector("blockquote")?.textContent).toBe(quote);
    },
  );

  it("applies the same quotation treatment to Telegram blockquotes", () => {
    const source = `<blockquote>Средняя продолжительность жизни российского военного на поле боя сейчас — <b>от 20 до 30 минут.</b><br><br><b>20–30 минут.</b> Это потому что ИИ-дроны стали специализированными машинами.</blockquote>
      <blockquote>&quot;Противники США, включая <b>как минимум Россию,</b> имеют возможности компрометировать инфраструктуру&quot;.</blockquote>
      <blockquote><b>Note:</b> This remains a callout.</blockquote>`;
    const telegramUrl = "https://t.me/ToBeOr_Official/21389";
    const html = cleanArticleHtml(source, telegramUrl);
    const body = articleBody(html);
    const quotes = body.querySelectorAll("blockquote");

    expect([...quotes].map((quote) => quote.className)).toEqual([
      "article-prose-quote-marked",
      "",
      "article-prose-quote-marked",
    ]);
    expect(body.querySelectorAll("blockquote > .article-quote-mark")).toHaveLength(2);
    expect(quotes[0]?.querySelector("b")?.textContent).toBe("от 20 до 30 минут.");
    expect(cleanArticleHtml(html, telegramUrl)).toBe(html);
    expect(cleanArticleHtml(source, "https://example.test/article")).toBe(html);
  });

  it("applies the same quotation treatment to Nitter quoted posts", () => {
    const source = `<p>Truth btw</p>
      <hr>
      <blockquote>
        <b>Barter (@BarterDeFi)</b>
        <p>But we at Barter are disappointed that the best thing Uniswap chose to put its effort into is a meme launchpad.<br>
        The market's largest shifts came from durable primitives: Bitcoin, Ethereum, Binance, Solana.<br>
        Not from people getting burned and scammed.</p>
        <video poster="/pic/tweet_video_thumb%2FHPhpv0WagAAaEYO.jpg" autoplay muted loop>
          <source src="/pic/video.twimg.com%2Ftweet_video%2FHPhpv0WagAAaEYO.mp4" type="video/mp4">
        </video>
        <footer>— <cite><a href="https://nitter.net/BarterDeFi/status/2087534708154675323#m">source post</a></cite></footer>
      </blockquote>`;
    const nitterUrl = "https://nitter.net/newmichwill/status/2087539154447999314#m";
    const html = cleanArticleHtml(source, nitterUrl);
    const quote = articleBody(html).querySelector("blockquote");

    expect(quote?.className).toBe("article-prose-quote-marked");
    expect(quote?.querySelector(":scope > .article-quote-mark")).toMatchObject({
      ariaHidden: "true",
      textContent: "“",
    });
    expect(quote?.querySelector(":scope > b")?.textContent).toBe("Barter (@BarterDeFi)");
    const video = quote?.querySelector("video source");
    const citation = quote?.querySelector("footer a");
    expect(video?.getAttribute("src")).toBe(
      "https://video.twimg.com/tweet_video/HPhpv0WagAAaEYO.mp4",
    );
    expect(video?.getAttribute("type")).toBe("video/mp4");
    expect(citation?.getAttribute("href")).toBe(
      "https://x.com/BarterDeFi/status/2087534708154675323#m",
    );
    expect(citation?.getAttribute("target")).toBe("_blank");
    expect(cleanArticleHtml(html, nitterUrl)).toBe(html);
  });

  it("keeps commas inside responsive image URLs while resolving relative candidates", () => {
    const webpCandidate =
      "https://substackcdn.com/image/fetch/$s_!token!,w_424,c_limit,f_webp,q_auto:good/https%3A%2F%2Fmedia.example%2Fhero.png";
    const imageCandidate =
      "https://substackcdn.com/image/fetch/$s_!token!,w_424,c_limit,f_auto,q_auto:good/https%3A%2F%2Fmedia.example%2Fhero.png";
    const fallback =
      "https://substackcdn.com/image/fetch/$s_!token!,w_1456,c_limit,f_auto,q_auto:good/https%3A%2F%2Fmedia.example%2Fhero.png";
    const html = cleanArticleHtml(
      `<picture>
         <source type="image/webp" srcset="${webpCandidate} 424w, /images/hero-848.webp 848w">
         <img src="${fallback}" srcset="${imageCandidate} 424w, /images/hero-848.png 848w" alt="Hero">
       </picture>`,
      "https://publisher.example/p/article",
    );
    const body = articleBody(html);

    expect(body.querySelector("source")?.getAttribute("srcset")).toBe(
      `${webpCandidate} 424w, https://publisher.example/images/hero-848.webp 848w`,
    );
    expect(body.querySelector("img")?.getAttribute("srcset")).toBe(
      `${imageCandidate} 424w, https://publisher.example/images/hero-848.png 848w`,
    );
    expect(body.querySelector("img")?.getAttribute("src")).toBe(fallback);
    expect(html).not.toContain("https://publisher.example/p/w_424");
  });

  it("preserves Nitter inline videos while resolving their media URLs", () => {
    const sourceUrl = "https://nitter.net/person/status/2087000000000000000#m";
    const html = cleanArticleHtml(
      `<video poster="/pic/media%2Fposter.jpg" autoplay muted loop playsinline>
         <source src="/pic/tweet_video%2Ffixture.mp4" type="video/mp4">
       </video>`,
      sourceUrl,
    );
    const video = articleBody(html).querySelector("video");

    expect(video?.getAttribute("poster")).toBe("https://pbs.twimg.com/media/poster.jpg");
    expect(video?.hasAttribute("autoplay")).toBe(true);
    expect(video?.hasAttribute("muted")).toBe(true);
    expect(video?.hasAttribute("loop")).toBe(true);
    expect(video?.hasAttribute("playsinline")).toBe(true);
    expect(video?.querySelector("source")).toMatchObject({
      src: "https://video.twimg.com/tweet_video/fixture.mp4",
      type: "video/mp4",
    });
  });
});
