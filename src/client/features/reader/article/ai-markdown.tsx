import Markdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { parseHttpUrl } from "../../../../shared/article-links.js";
import "katex/dist/katex.min.css";
import type { AiGrounding } from "../../../../shared/ai.js";
import { CodeBlock } from "./code-block.js";

const components: Components = {
    pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
    a: ({ node: _node, href, children, ...props }) => {
        if (!href) {
            return children;
        }
        if (href.startsWith("#")) {
            return (
                <a {...props} href={href}>
                    {children}
                </a>
            );
        }
        return (
            <a {...props} href={href} target="_blank" rel="noreferrer">
                {children}
                <span className="sr-only"> (opens in a new tab)</span>
            </a>
        );
    },
    h1: ({ node: _node, ...props }) => <h4 {...props} />,
    h2: ({ node: _node, ...props }) => <h5 {...props} />,
    h3: ({ node: _node, ...props }) => <h6 {...props} />,
    h4: ({ node: _node, ...props }) => <h6 {...props} />,
    h5: ({ node: _node, ...props }) => <h6 {...props} />,
    h6: ({ node: _node, ...props }) => <h6 {...props} />,
    table: ({ node: _node, ...props }) => (
        <div className="article-summary-table-scroll">
            <table {...props} />
        </div>
    ),
};

function withCitations(text: string, grounding: AiGrounding): string {
    const links = grounding.sources.map(({ uri, title }, index) => {
        const url = parseHttpUrl(uri);
        if (!url) {
            return null;
        }
        // Keep publisher data literal inside Markdown destinations and titles.
        const href = url.href.replaceAll("&", "&amp;");
        const label = title
            .replaceAll("&", "&amp;")
            .replaceAll("\\", "\\\\")
            .replaceAll('"', '\\"')
            .replaceAll(/\s+/gu, " ");
        return `[${index + 1}](<${href}> "${label}")`;
    });
    const byPosition = new Map<number, Set<number>>();
    for (const { endIndex, sourceIndices } of grounding.supports) {
        if (endIndex > text.length) {
            continue;
        }
        const citations = byPosition.get(endIndex) ?? new Set<number>();
        for (const index of sourceIndices) {
            if (links[index]) {
                citations.add(index);
            }
        }
        if (citations.size) {
            byPosition.set(endIndex, citations);
        }
    }

    let result = "";
    let position = 0;
    for (const [endIndex, indices] of [...byPosition].sort(
        ([a], [b]) => a - b,
    )) {
        const references = [...indices]
            .sort((a, b) => a - b)
            .map((index) => links[index])
            .join("");
        result += `${text.slice(position, endIndex)} ${references}`;
        position = endIndex;
    }
    return result + text.slice(position);
}

export function AiMarkdown({
    text,
    grounding = null,
}: {
    text: string;
    grounding?: AiGrounding | null;
}) {
    const citedText = grounding ? withCitations(text, grounding) : text;
    return (
        <>
            <Markdown
                disallowedElements={["img"]}
                components={components}
                remarkPlugins={[
                    [remarkGfm, { singleTilde: false }],
                    [remarkMath, { singleDollarTextMath: false }],
                ]}
                rehypePlugins={[[rehypeKatex, { errorColor: "currentColor" }]]}
                skipHtml
                urlTransform={(value) => {
                    if (value.startsWith("#")) {
                        return value;
                    }
                    return parseHttpUrl(value)?.href ?? null;
                }}
            >
                {citedText.replace(/^([ \t]{0,3})•(?=[ \t]|$)/gmu, "$1-")}
            </Markdown>
            {grounding?.searchSuggestionsHtml ? (
                <section
                    className="article-summary-search-suggestions"
                    aria-label="Google Search suggestions"
                    // biome-ignore lint/security/noDangerouslySetInnerHtml: Google results.
                    dangerouslySetInnerHTML={{
                        __html: grounding.searchSuggestionsHtml,
                    }}
                />
            ) : null}
        </>
    );
}
