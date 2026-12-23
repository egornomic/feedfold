import { Check, ListFilter, LoaderCircle, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { contentMatcher, matchContent } from "../../../shared/content-filter";
import { folderPath } from "../../../shared/folder-tree";
import type {
    ArticleCondition,
    BootstrapData,
    ParagraphCondition,
    Rule,
    RuleAction,
    RuleConditionOperator,
    RuleField,
} from "../../../shared/types";
import { errorMessage, type RuleInput } from "../../api/api";
import { DropdownSelect } from "../../ui/dropdown";
import { collapseWhileExiting, motionExitDuration } from "../../ui/motion";
import type { ReaderDataMutations } from "../reader/reader-data";
import { filterRuleName } from "../reader/reader-state";
import type { RuleFormPreset } from "./rule-form-types";
import {
    RULE_ACTION_COPY,
    RULE_FIELD_LABELS,
    RuleActionIcon,
} from "./rule-presentation";
import { RulePreview } from "./rule-preview";
import { RuleScopeSelect } from "./rule-scope-select";
import "./rule-form.css";

interface EditableRuleCondition extends ArticleCondition {
    id: number;
    animatePresence?: boolean;
}

export function RuleForm({
    bootstrap,
    initial,
    preset,
    mutations,
    onCancel,
    onSaved,
    showToast,
}: {
    bootstrap: BootstrapData;
    initial?: Rule | undefined;
    preset?: RuleFormPreset | undefined;
    mutations: ReaderDataMutations;
    onCancel: () => void;
    onSaved: (rule: Rule) => Promise<void> | void;
    showToast: (message: string) => void;
}) {
    const [name, setName] = useState(initial?.name ?? preset?.name ?? "");
    const [scope, setScope] = useState(
        initial?.feedId
            ? `feed:${initial.feedId}`
            : initial?.folderId
              ? `folder:${initial.folderId}`
              : preset?.feedId
                ? `feed:${preset.feedId}`
                : preset?.folderId
                  ? `folder:${preset.folderId}`
                  : "all",
    );
    const nextConditionId = useRef(initial?.conditions.length ?? 1);
    const conditionInputs = useRef(new Map<number, HTMLInputElement>());
    const conditionRemovalTimers = useRef(new Map<number, number>());
    const addConditionButtonRef = useRef<HTMLButtonElement>(null);
    const [conditions, setConditions] = useState<EditableRuleCondition[]>(
        () => {
            const values = initial?.conditions.filter(
                (c) => c.field !== "paragraph",
            ) ?? [
                {
                    field: preset?.field ?? "title",
                    pattern: preset?.pattern ?? "",
                },
            ];
            return values.map((condition, id) => ({ ...condition, id }));
        },
    );
    const [conditionOperator, setConditionOperator] =
        useState<RuleConditionOperator>(initial?.conditionOperator ?? "or");
    const [removingConditionIds, setRemovingConditionIds] = useState<
        ReadonlySet<number>
    >(() => new Set());
    const [action, setAction] = useState<RuleAction>(initial?.action ?? "hide");
    const [contentMode, setContentMode] = useState(
        Boolean(preset?.content) || initial?.action === "hide_content",
    );
    const [paragraph, setParagraph] = useState<ParagraphCondition>(() => {
        const first = initial?.conditions[0];
        return first?.field === "paragraph"
            ? first
            : {
                  field: "paragraph",
                  pattern: preset?.pattern ?? "",
                  target: "paragraph",
                  wholeWords: true,
              };
    });
    const [enabled, setEnabled] = useState(initial?.enabled ?? true);
    const [saving, setSaving] = useState(false);

    useEffect(
        () => () => {
            for (const timer of conditionRemovalTimers.current.values()) {
                window.clearTimeout(timer);
            }
        },
        [],
    );

    const [scopeType, rawId] = scope.split(":");
    const criteria = {
        feedId: scopeType === "feed" ? Number(rawId) : null,
        folderId: scopeType === "folder" ? Number(rawId) : null,
        conditions: contentMode
            ? [{ ...paragraph, pattern: paragraph.pattern.trim() }]
            : conditions
                  .filter(({ id }) => !removingConditionIds.has(id))
                  .map(({ field, pattern }) => ({
                      field,
                      pattern: pattern.trim(),
                  })),
        conditionOperator,
    };
    const complete = criteria.conditions.every(
        ({ pattern }) =>
            pattern.length > 0 && (!contentMode || pattern.length <= 500),
    );
    const selection = preset?.content;
    const currentExample = useMemo(() => {
        if (!selection || !complete) {
            return null;
        }
        const { article, full } = selection;
        if (
            (criteria.feedId !== null && criteria.feedId !== article.feedId) ||
            (criteria.folderId !== null &&
                !folderPath(article.folderId, bootstrap.folders).some(
                    (folder) => folder.id === criteria.folderId,
                ))
        ) {
            return null;
        }
        return matchContent(
            full ? article.contentHtml : article.feedContentHtml,
            article.summary,
            [contentMatcher(paragraph)],
        );
    }, [
        selection,
        complete,
        criteria.feedId,
        criteria.folderId,
        bootstrap.folders,
        paragraph,
    ]);
    const defaultName =
        contentMode && paragraph.pattern.trim()
            ? filterRuleName(paragraph.pattern.trim())
            : "";

    return (
        <form
            className={
                contentMode ? "rule-form content-rule-form" : "rule-form"
            }
            onSubmit={(event) => {
                event.preventDefault();
                const input: RuleInput = {
                    ...criteria,
                    name: name.trim() || defaultName,
                    action: contentMode ? "hide_content" : action,
                    enabled,
                };
                setSaving(true);
                const save = initial
                    ? mutations.updateRule(initial.id, input)
                    : mutations.createRule(input);
                void save
                    .then(onSaved)
                    .catch((error) =>
                        showToast(
                            `Could not save the rule: ${errorMessage(error)}`,
                        ),
                    )
                    .finally(() => setSaving(false));
            }}
        >
            <div className="management-dialog-heading">
                <span className="dialog-icon">
                    <ListFilter size={18} aria-hidden="true" />
                </span>
                <h2>
                    {selection
                        ? "Hide from article"
                        : initial
                          ? "Edit rule"
                          : preset?.pattern
                            ? "Filter selected text"
                            : "Add rule"}
                </h2>
                <button
                    className="icon-button"
                    type="button"
                    onClick={onCancel}
                    aria-label={
                        preset?.pattern ? "Back to article" : "Close rule form"
                    }
                >
                    <X aria-hidden="true" size={18} />
                </button>
            </div>
            <div className="rule-form-body">
                <div className="rule-form-sections">
                    {!initial && !preset?.pattern && (
                        <fieldset className="segmented-control rule-type">
                            <legend className="sr-only">Rule type</legend>
                            <button
                                type="button"
                                aria-pressed={!contentMode}
                                onClick={() => setContentMode(false)}
                            >
                                Filter articles
                            </button>
                            <button
                                type="button"
                                aria-pressed={contentMode}
                                onClick={() => setContentMode(true)}
                            >
                                Hide from article
                            </button>
                        </fieldset>
                    )}
                    <div className="form-grid">
                        <label className="field">
                            <span>Rule name</span>
                            <input
                                data-dialog-initial-focus={
                                    contentMode ? undefined : true
                                }
                                required={!contentMode}
                                maxLength={200}
                                value={name}
                                placeholder={
                                    contentMode
                                        ? defaultName || "Use word or phrase"
                                        : "Skip weekly sponsor posts"
                                }
                                onChange={(event) =>
                                    setName(event.target.value)
                                }
                            />
                        </label>
                        <div className="field">
                            <RuleScopeSelect
                                folders={bootstrap.folders}
                                feeds={bootstrap.feeds}
                                value={scope}
                                onChange={setScope}
                            />
                        </div>
                    </div>

                    {contentMode && (
                        <div className="content-rule-fields">
                            <label className="field">
                                <span>Contains</span>
                                <textarea
                                    required
                                    data-dialog-initial-focus
                                    rows={2}
                                    placeholder="Word or phrase"
                                    value={paragraph.pattern}
                                    onChange={(event) =>
                                        setParagraph({
                                            ...paragraph,
                                            pattern: event.target.value,
                                        })
                                    }
                                />
                            </label>
                            {paragraph.pattern.trim().length > 500 && (
                                <p role="alert">
                                    Shorten the phrase to 500 characters or
                                    fewer.
                                </p>
                            )}
                            <div className="content-rule-options">
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={paragraph.wholeWords}
                                        onChange={(event) =>
                                            setParagraph({
                                                ...paragraph,
                                                wholeWords:
                                                    event.target.checked,
                                            })
                                        }
                                    />
                                    Whole words only
                                </label>
                                {(!selection ||
                                    currentExample?.hasSection ||
                                    paragraph.target === "section") && (
                                    <label>
                                        <input
                                            type="checkbox"
                                            checked={
                                                paragraph.target === "section"
                                            }
                                            onChange={(event) =>
                                                setParagraph({
                                                    ...paragraph,
                                                    target: event.target.checked
                                                        ? "section"
                                                        : "paragraph",
                                                })
                                            }
                                        />
                                        Hide surrounding section
                                    </label>
                                )}
                            </div>
                            <p>
                                {paragraph.target === "section"
                                    ? "Hide only sections that group a matching paragraph with a heading or image."
                                    : "Hide each matching paragraph. Keep the rest of the article."}
                            </p>
                        </div>
                    )}
                    <section
                        hidden={contentMode}
                        aria-labelledby="rule-conditions-heading"
                    >
                        <div className="rule-condition-heading">
                            <h3 id="rule-conditions-heading">Conditions</h3>
                            {criteria.conditions.length > 1 && (
                                <fieldset className="segmented-control">
                                    <legend className="sr-only">
                                        How to match conditions
                                    </legend>
                                    <button
                                        type="button"
                                        aria-pressed={
                                            conditionOperator === "or"
                                        }
                                        onClick={() =>
                                            setConditionOperator("or")
                                        }
                                    >
                                        Match any
                                    </button>
                                    <button
                                        type="button"
                                        aria-pressed={
                                            conditionOperator === "and"
                                        }
                                        onClick={() =>
                                            setConditionOperator("and")
                                        }
                                    >
                                        Match all
                                    </button>
                                </fieldset>
                            )}
                        </div>
                        <ol className="rule-condition-list">
                            {conditions.map((condition, index) => {
                                const fieldId = `rule-condition-field-${condition.id}`;
                                const valueId = `rule-condition-value-${condition.id}`;
                                return (
                                    <li
                                        className="rule-condition-row"
                                        key={condition.id}
                                        data-motion-state={
                                            removingConditionIds.has(
                                                condition.id,
                                            )
                                                ? "closed"
                                                : condition.animatePresence
                                                  ? "open"
                                                  : undefined
                                        }
                                        inert={
                                            removingConditionIds.has(
                                                condition.id,
                                            )
                                                ? true
                                                : undefined
                                        }
                                    >
                                        <div
                                            className={
                                                "rule-condition-control " +
                                                "rule-condition-field-control"
                                            }
                                        >
                                            <label
                                                className="sr-only"
                                                htmlFor={fieldId}
                                            >
                                                Field for condition {index + 1}
                                            </label>
                                            <DropdownSelect
                                                id={fieldId}
                                                value={condition.field}
                                                options={Object.entries(
                                                    RULE_FIELD_LABELS,
                                                ).map(([value, label]) => ({
                                                    value,
                                                    label,
                                                }))}
                                                onChange={(value) =>
                                                    setConditions((current) =>
                                                        current.map((item) =>
                                                            item.id ===
                                                            condition.id
                                                                ? {
                                                                      ...item,
                                                                      field: value as RuleField,
                                                                  }
                                                                : item,
                                                        ),
                                                    )
                                                }
                                            />
                                        </div>

                                        <span className="rule-condition-comparator">
                                            contains
                                        </span>

                                        <div className="rule-condition-control">
                                            <label
                                                className="sr-only"
                                                htmlFor={valueId}
                                            >
                                                {condition.field === "media"
                                                    ? "Media value"
                                                    : "Text to match"}{" "}
                                                for condition {index + 1}
                                            </label>
                                            <input
                                                id={valueId}
                                                ref={(element) => {
                                                    if (element) {
                                                        conditionInputs.current.set(
                                                            condition.id,
                                                            element,
                                                        );
                                                    } else {
                                                        conditionInputs.current.delete(
                                                            condition.id,
                                                        );
                                                    }
                                                }}
                                                required
                                                disabled={contentMode}
                                                value={condition.pattern}
                                                placeholder={
                                                    condition.field === "media"
                                                        ? "short"
                                                        : "sponsored"
                                                }
                                                onChange={(event) =>
                                                    setConditions((current) =>
                                                        current.map((item) =>
                                                            item.id ===
                                                            condition.id
                                                                ? {
                                                                      ...item,
                                                                      pattern:
                                                                          event
                                                                              .target
                                                                              .value,
                                                                  }
                                                                : item,
                                                        ),
                                                    )
                                                }
                                            />
                                        </div>

                                        {conditions.length -
                                            removingConditionIds.size >
                                            1 &&
                                        !removingConditionIds.has(
                                            condition.id,
                                        ) ? (
                                            <button
                                                className="icon-button rule-condition-remove"
                                                type="button"
                                                onClick={() => {
                                                    const conditionId =
                                                        condition.id;
                                                    if (
                                                        conditionRemovalTimers.current.has(
                                                            conditionId,
                                                        )
                                                    ) {
                                                        return;
                                                    }
                                                    const activeConditions =
                                                        conditions.filter(
                                                            (condition) =>
                                                                !removingConditionIds.has(
                                                                    condition.id,
                                                                ),
                                                        );
                                                    if (
                                                        activeConditions.length <=
                                                        1
                                                    ) {
                                                        return;
                                                    }
                                                    const index =
                                                        activeConditions.findIndex(
                                                            (condition) =>
                                                                condition.id ===
                                                                conditionId,
                                                        );
                                                    const focusId =
                                                        activeConditions[
                                                            index - 1
                                                        ]?.id ??
                                                        activeConditions[
                                                            index + 1
                                                        ]?.id;
                                                    const finishRemoval =
                                                        () => {
                                                            conditionRemovalTimers.current.delete(
                                                                conditionId,
                                                            );
                                                            setConditions(
                                                                (current) =>
                                                                    current.filter(
                                                                        (
                                                                            condition,
                                                                        ) =>
                                                                            condition.id !==
                                                                            conditionId,
                                                                    ),
                                                            );
                                                            setRemovingConditionIds(
                                                                (current) => {
                                                                    const next =
                                                                        new Set(
                                                                            current,
                                                                        );
                                                                    next.delete(
                                                                        conditionId,
                                                                    );
                                                                    return next;
                                                                },
                                                            );
                                                            conditionInputs.current.delete(
                                                                conditionId,
                                                            );
                                                        };
                                                    const duration =
                                                        motionExitDuration();
                                                    if (duration === 0) {
                                                        finishRemoval();
                                                    } else {
                                                        setRemovingConditionIds(
                                                            (current) =>
                                                                new Set(
                                                                    current,
                                                                ).add(
                                                                    conditionId,
                                                                ),
                                                        );
                                                        const row =
                                                            conditionInputs.current
                                                                .get(
                                                                    conditionId,
                                                                )
                                                                ?.closest("li");
                                                        if (row) {
                                                            collapseWhileExiting(
                                                                row,
                                                                duration,
                                                            );
                                                        }
                                                        conditionRemovalTimers.current.set(
                                                            conditionId,
                                                            window.setTimeout(
                                                                finishRemoval,
                                                                duration,
                                                            ),
                                                        );
                                                    }
                                                    window.requestAnimationFrame(
                                                        () => {
                                                            const target =
                                                                focusId ===
                                                                undefined
                                                                    ? addConditionButtonRef.current
                                                                    : conditionInputs.current.get(
                                                                          focusId,
                                                                      );
                                                            target?.focus();
                                                        },
                                                    );
                                                }}
                                                aria-label={`Remove condition ${index + 1}${
                                                    condition.pattern
                                                        ? `: ${condition.pattern}`
                                                        : ""
                                                }`}
                                            >
                                                <X
                                                    aria-hidden="true"
                                                    size={16}
                                                />
                                            </button>
                                        ) : null}
                                    </li>
                                );
                            })}
                        </ol>
                        <div className="rule-condition-actions">
                            <button
                                ref={addConditionButtonRef}
                                className="quiet-button"
                                type="button"
                                onClick={() => {
                                    const id = nextConditionId.current;
                                    nextConditionId.current += 1;
                                    setConditions((current) => [
                                        ...current,
                                        {
                                            id,
                                            field:
                                                current[current.length - 1]
                                                    ?.field ?? "title",
                                            pattern: "",
                                            animatePresence: true,
                                        },
                                    ]);
                                    window.requestAnimationFrame(() =>
                                        conditionInputs.current
                                            .get(id)
                                            ?.focus(),
                                    );
                                }}
                            >
                                <Plus aria-hidden="true" size={15} />
                                Add condition
                            </button>
                            {conditions.some(
                                (condition) => condition.field === "media",
                            ) ? (
                                <small>
                                    For media type, use <code>short</code>,{" "}
                                    <code>video</code>, <code>article</code>, or{" "}
                                    <code>youtube</code>.
                                </small>
                            ) : null}
                        </div>
                    </section>
                </div>
                <RulePreview
                    criteria={criteria}
                    complete={complete}
                    example={currentExample}
                    currentId={selection?.article.id}
                />
                {!contentMode && (
                    <section
                        className="rule-action"
                        aria-labelledby="rule-action-heading"
                    >
                        <h3 id="rule-action-heading">Action</h3>
                        <fieldset
                            className="rule-action-options"
                            aria-describedby="rule-action-description"
                        >
                            <legend className="sr-only">Rule action</legend>
                            {(["hide", "keep", "mark_read"] as const).map(
                                (value) => (
                                    <label
                                        className={
                                            "rule-action-option" +
                                            `${action === value ? " is-selected" : ""}`
                                        }
                                        key={value}
                                    >
                                        <input
                                            type="radio"
                                            className="sr-only"
                                            aria-label={
                                                RULE_ACTION_COPY[value].label
                                            }
                                            name="rule-action"
                                            value={value}
                                            checked={action === value}
                                            onChange={() => setAction(value)}
                                        />
                                        <RuleActionIcon
                                            action={value}
                                            size={16}
                                        />
                                        {RULE_ACTION_COPY[value].shortLabel}
                                    </label>
                                ),
                            )}
                        </fieldset>
                        <p id="rule-action-description">
                            {Object.entries(RULE_ACTION_COPY).map(
                                ([value, copy]) => (
                                    <span
                                        key={value}
                                        aria-hidden={action !== value}
                                    >
                                        {copy.description}
                                    </span>
                                ),
                            )}
                        </p>
                    </section>
                )}
            </div>
            <div className="form-actions">
                <label className="rule-enabled-field">
                    <button
                        className={enabled ? "switch is-on" : "switch"}
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        onClick={() => setEnabled(!enabled)}
                    >
                        <span />
                    </button>
                    Enable rule
                </label>
                <button
                    className="secondary-button"
                    type="button"
                    onClick={onCancel}
                >
                    {preset?.pattern ? "Back to article" : "Cancel"}
                </button>
                <button
                    className="primary-button"
                    type="submit"
                    aria-busy={saving}
                    disabled={
                        saving || (!name.trim() && !defaultName) || !complete
                    }
                >
                    {saving ? (
                        <LoaderCircle
                            className="spin"
                            aria-hidden="true"
                            size={16}
                        />
                    ) : (
                        <Check aria-hidden="true" size={16} />
                    )}
                    {preset?.pattern ? "Save and return" : "Save rule"}
                </button>
            </div>
        </form>
    );
}
