import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChevronLeft, ChevronRight, Rss } from "lucide-react";
import { Fragment, useMemo, useRef, useState } from "react";
import {
    contentMatcher,
    matchArticleContent,
    type matchContent,
} from "../../../shared/content-filter";
import type { Article, ParagraphCondition } from "../../../shared/types";
import { articleQuery } from "../../api/query";
import { routeUrl } from "../../app/route";
import { isDesktopApp } from "../../platform/desktop";
import { PassageToggle } from "../../ui/passage-fold";

type Example = NonNullable<ReturnType<typeof matchContent>>;

export interface SelectedPassage {
    article: Article;
    example: Example;
    sourceLine: string;
}

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

// Keep the sentence next to the fold, even when it ends mid-paragraph.
function nearbySentence(text: string, side: "before" | "after") {
    const previous = side === "before";
    const sentence =
        sentences
            .segment(text)
            .containing(previous ? text.length - 1 : 0)
            ?.segment.trim() ?? text;
    if (sentence.length <= 200) {
        return sentence;
    }
    return previous
        ? `…${sentence.slice(-120).replace(/^\S*\s+/u, "")}`
        : `${sentence.slice(0, 200).replace(/\s+\S*$/u, "")}…`;
}

// A long paragraph can run past the bottom of the preview, especially on a phone.
// Move only the inner viewport, leaving the form and the reader in place.
function revealMatch(view: HTMLDivElement | null) {
    if (!view) {
        return;
    }
    const target =
        view.querySelector<HTMLElement>("[data-selected] mark") ??
        view.querySelector<HTMLElement>("mark, .article-content-notice");
    if (!target) {
        return;
    }
    const observer = new ResizeObserver(() => {
        const line = target.getClientRects()[0];
        if (!line) {
            return;
        }
        const bounds = view.getBoundingClientRect();
        if (line.bottom > bounds.bottom || line.top < bounds.top) {
            view.scrollTop +=
                line.top - bounds.top - (bounds.height - line.height) / 2;
        }
    });
    observer.observe(view);
    return () => observer.disconnect();
}

export function MatchText({
    text,
    pattern,
}: {
    text: string;
    pattern: RegExp;
}) {
    const parts = [];
    let start = 0;
    for (const match of text.matchAll(
        new RegExp(pattern.source, `${pattern.flags}g`),
    )) {
        parts.push(
            text.slice(start, match.index),
            <mark key={match.index}>{match[0]}</mark>,
        );
        start = match.index + match[0].length;
    }
    parts.push(text.slice(start));
    return parts;
}

export function ContentPreview({
    condition,
    articleId,
    selection,
    checking,
}: {
    checking: boolean;
    condition: ParagraphCondition;
    articleId: number;
    selection: SelectedPassage | null;
}) {
    const { data, isPending, refetch } = useQuery({
        ...articleQuery(articleId),
        enabled: !selection,
    });
    const { pattern, wholeWords, target } = condition;
    const example = useMemo(() => {
        if (selection) {
            return selection.example;
        }
        if (!data) {
            return null;
        }
        return matchArticleContent(
            data,
            contentMatcher({ field: "paragraph", pattern, wholeWords, target }),
        );
    }, [selection, data, pattern, wholeWords, target]);
    const article = selection?.article ?? data;
    if (!article || !example) {
        return checking || isPending ? (
            <p role="status">Loading article…</p>
        ) : (
            <div className="rule-preview-error">
                <p>Article preview unavailable.</p>
                <button
                    className="quiet-button"
                    type="button"
                    onClick={() => void refetch()}
                >
                    Try again
                </button>
            </div>
        );
    }
    return (
        <ContentExample
            article={article}
            example={example}
            condition={condition}
            sourceLine={selection?.sourceLine}
        />
    );
}

function ContentExample({
    article,
    example,
    condition,
    sourceLine,
}: {
    article: Article;
    example: Example;
    condition: ParagraphCondition;
    sourceLine: string | undefined;
}) {
    const [filtered, setFiltered] = useState(false);
    const matchesButton = useRef<HTMLButtonElement>(null);
    const passages = useMemo(() => example.passages, [example]);
    const [position, setPosition] = useState(() =>
        sourceLine
            ? Math.max(
                  0,
                  passages.findIndex((passage) =>
                      passage.blocks.some((block) => block.line === sourceLine),
                  ),
              )
            : 0,
    );
    const index = Math.min(position, passages.length - 1);
    const passage = passages[index];
    if (!passage) {
        return null;
    }
    const { before, after, blocks } = passage;
    const section = condition.target === "section";
    const { pattern } = contentMatcher(condition);
    const title = <span>{article.title}</span>;
    return (
        <div className="content-example">
            <div className="content-example-heading">
                <div className="content-example-source">
                    <Rss size={13} aria-hidden="true" />
                    <span>
                        {sourceLine ? "This article" : article.feedTitle}
                    </span>
                </div>
                {passages.length > 1 && (
                    <div className="passage-navigation">
                        <button
                            className="icon-button"
                            type="button"
                            aria-label="Previous match in this article"
                            onClick={() =>
                                setPosition(
                                    (index + passages.length - 1) %
                                        passages.length,
                                )
                            }
                        >
                            <ChevronLeft size={16} aria-hidden="true" />
                        </button>
                        <span aria-live="polite">
                            {index + 1} of {passages.length}
                        </span>
                        <button
                            className="icon-button"
                            type="button"
                            aria-label="Next match in this article"
                            onClick={() =>
                                setPosition((index + 1) % passages.length)
                            }
                        >
                            <ChevronRight size={16} aria-hidden="true" />
                        </button>
                    </div>
                )}
                <fieldset className="segmented-control preview-mode">
                    <legend className="sr-only">Preview mode</legend>
                    <button
                        type="button"
                        ref={matchesButton}
                        aria-label="Show matches"
                        aria-pressed={!filtered}
                        onClick={() => setFiltered(false)}
                    >
                        Matches
                    </button>
                    <button
                        type="button"
                        aria-label="Preview result"
                        aria-pressed={filtered}
                        onClick={() => setFiltered(true)}
                    >
                        Result
                    </button>
                </fieldset>
            </div>
            <div
                className="passage-preview"
                ref={revealMatch}
                key={`${index}:${filtered}:${condition.target}`}
            >
                <h4 title={article.title}>
                    {isDesktopApp() || sourceLine ? (
                        title
                    ) : (
                        <a
                            href={routeUrl({
                                kind: "article",
                                articleId: article.id,
                            })}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            {title}
                            <ArrowUpRight size={16} aria-hidden="true" />
                            <span className="sr-only">
                                (opens in a new tab)
                            </span>
                        </a>
                    )}
                </h4>
                {before && <p>{nearbySentence(before, "before")}</p>}
                {blocks.map(
                    ({ line, heading, image, section: grouped, position }) => {
                        const context = (
                            <>
                                {heading && <strong>{heading}</strong>}
                                {image && (
                                    <img
                                        alt=""
                                        referrerPolicy="no-referrer"
                                        src={image}
                                    />
                                )}
                            </>
                        );
                        const keepContext = grouped && !section;
                        return (
                            <Fragment key={position}>
                                {keepContext && context}
                                {!filtered && (
                                    <div
                                        className="preview-removal"
                                        data-selected={
                                            line === sourceLine || undefined
                                        }
                                    >
                                        {!keepContext && context}
                                        <MatchText
                                            text={line}
                                            pattern={pattern}
                                        />
                                    </div>
                                )}
                            </Fragment>
                        );
                    },
                )}
                {filtered && (
                    <PassageToggle
                        unit={condition.target}
                        count={blocks.length}
                        open={false}
                        onToggle={() => {
                            setFiltered(false);
                            matchesButton.current?.focus({
                                preventScroll: true,
                            });
                        }}
                    />
                )}
                {after && <p>{nearbySentence(after, "after")}</p>}
                {filtered && !before && !after && (
                    <p>No other paragraphs in this article.</p>
                )}
            </div>
        </div>
    );
}
