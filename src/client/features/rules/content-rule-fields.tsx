import { Check } from "lucide-react";
import type { ParagraphCondition } from "../../../shared/rules";
import {
    CONTENT_TARGETS,
    RULE_PATTERN_MAX_LENGTH,
} from "../../../shared/rules";

// Show the same paragraph in both options. Only the extent of the highlight changes.
function TargetIllustration({ section }: { section: boolean }) {
    return (
        <svg
            aria-hidden="true"
            width="54"
            height="44"
            viewBox="0 0 54 44"
            fill="none"
        >
            <rect
                x="1"
                y={section ? 1 : 19}
                width="52"
                height={section ? 34 : 16}
                rx="4"
                fill="currentColor"
                opacity=".16"
            />
            <g
                stroke={section ? "currentColor" : "var(--muted)"}
                opacity={section ? 1 : 0.62}
            >
                <rect
                    x="6"
                    y="6"
                    width="12"
                    height="9"
                    rx="1.5"
                    strokeWidth="1.4"
                />
                <path
                    d="m7 14 4-4 2.5 2.5L15 11l2.5 2.5"
                    strokeLinejoin="round"
                />
                <path
                    d="M23 8h19m-19 5h12"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                />
            </g>
            <path
                d="M7 24.5h40m-40 5h29"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
            />
            <path
                d="M7 40h40"
                stroke="var(--muted)"
                strokeWidth="2"
                strokeLinecap="round"
                opacity=".42"
            />
        </svg>
    );
}

export function ContentRuleFields({
    paragraph,
    onChange,
}: {
    paragraph: ParagraphCondition;
    onChange: (paragraph: ParagraphCondition) => void;
}) {
    const excess = paragraph.pattern.trim().length - RULE_PATTERN_MAX_LENGTH;
    return (
        <>
            <div className="rule-phrase">
                <div className="rule-phrase-heading">
                    <label htmlFor="rule-phrase">Contains</label>
                    <label className="rule-whole-words">
                        <input
                            type="checkbox"
                            checked={paragraph.wholeWords}
                            onChange={(event) =>
                                onChange({
                                    ...paragraph,
                                    wholeWords: event.target.checked,
                                })
                            }
                        />
                        <Check aria-hidden="true" size={12} strokeWidth={3} />
                        Whole words only
                    </label>
                </div>
                <textarea
                    id="rule-phrase"
                    data-dialog-initial-focus
                    required
                    rows={2}
                    placeholder="Word or phrase"
                    value={paragraph.pattern}
                    onChange={(event) =>
                        onChange({ ...paragraph, pattern: event.target.value })
                    }
                    aria-invalid={excess > 0}
                    aria-describedby={
                        excess > 0 ? "rule-phrase-error" : undefined
                    }
                />
                {excess > 0 && (
                    <p id="rule-phrase-error" role="alert">
                        Shorten the phrase by {excess} character
                        {excess === 1 ? "" : "s"}.
                    </p>
                )}
            </div>
            <fieldset
                className="rule-target"
                aria-describedby="rule-target-description"
            >
                <legend>What to hide</legend>
                <div className="rule-target-options">
                    {CONTENT_TARGETS.map((target) => (
                        <label className="rule-target-option" key={target}>
                            <input
                                type="radio"
                                name="rule-target"
                                aria-label={
                                    target === "section"
                                        ? "Hide surrounding section"
                                        : "Hide matching paragraph"
                                }
                                value={target}
                                checked={paragraph.target === target}
                                onChange={() =>
                                    onChange({ ...paragraph, target })
                                }
                            />
                            <TargetIllustration
                                section={target === "section"}
                            />
                            {target === "section" ? "Section" : "Paragraph"}
                            <Check
                                size={15}
                                strokeWidth={2.5}
                                aria-hidden="true"
                            />
                        </label>
                    ))}
                </div>
                <p id="rule-target-description">
                    {paragraph.target === "section"
                        ? "Hide the paragraph with its heading or image. Keep standalone paragraphs."
                        : "Hide each matching paragraph. Keep nearby headings and images."}
                </p>
            </fieldset>
        </>
    );
}
