import { useMutation } from "@tanstack/react-query";
import { Check, ListFilter, LoaderCircle, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { contentMatcher, matchContent } from "../../../shared/content-filter";
import { ruleScope } from "../../../shared/folder-tree";
import type {
    ArticleCondition,
    ParagraphCondition,
    Rule,
    RuleAction,
    RuleConditionOperator,
    RuleField,
} from "../../../shared/rules";
import {
    ARTICLE_ACTIONS,
    RULE_NAME_MAX_LENGTH,
    RULE_PATTERN_MAX_LENGTH,
    ruleDefinitionChanges,
} from "../../../shared/rules";
import type { BootstrapData } from "../../../shared/types";
import { errorMessage } from "../../api/api-contract";
import { useLibraryEdits } from "../../library/edits";
import { DialogError } from "../../ui/dialog";
import { DropdownSelect } from "../../ui/dropdown";
import { collapseWhileExiting, motionExitDuration } from "../../ui/motion";
import { PassageFold } from "../../ui/passage-fold";
import { ContentRuleFields } from "./content-rule-fields";
import type { RuleFormPreset } from "./rule-draft";
import { filterRuleName } from "./rule-draft";
import {
    RULE_ACTION_COPY,
    RULE_FIELD_LABELS,
    RuleActionIcon,
} from "./rule-presentation";
import { RulePreview } from "./rule-preview";
import { RuleScopeSelect } from "./rule-scope-select";
import { RuleSwitch } from "./rule-switch";
import "./rule-form.css";

interface EditableRuleCondition extends ArticleCondition {
    id: number;
    motion?: "open" | "closed";
}

const fieldOptions = Object.entries(RULE_FIELD_LABELS).map(
    ([value, label]) => ({ value, label }),
);

export function RuleForm({
    bootstrap,
    initial,
    preset,
    onClose,
}: {
    bootstrap: BootstrapData;
    initial?: Rule | undefined;
    preset?: RuleFormPreset | undefined;
    onClose: () => void;
}) {
    const edits = useLibraryEdits();
    const source = initial ?? preset;
    const [name, setName] = useState(() => {
        const savedName = initial?.name;
        const phrase = initial?.conditions[0]?.pattern ?? preset?.pattern;
        return savedName && (!phrase || filterRuleName(phrase) !== savedName)
            ? savedName
            : "";
    });
    const [scope, setScope] = useState(
        source?.feedId
            ? `feed:${source.feedId}`
            : source?.folderId
              ? `folder:${source.folderId}`
              : "all",
    );
    const nextConditionId = useRef(initial?.conditions.length ?? 1);
    const conditionList = useRef<HTMLOListElement>(null);
    const conditionRemovalTimers = useRef(new Map<number, number>());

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
    const active = conditions.filter((item) => item.motion !== "closed");
    const [articleAction, setArticleAction] = useState<RuleAction>(
        initial?.action ?? "hide",
    );
    const [contentMode, setContentMode] = useState(
        Boolean(preset?.content) || initial?.action === "hide_content",
    );
    const action = contentMode ? "hide_content" : articleAction;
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
    useEffect(
        () => () => {
            for (const timer of conditionRemovalTimers.current.values()) {
                window.clearTimeout(timer);
            }
        },
        [],
    );

    const [scopeType, rawId] = scope.split(":");
    const feedId = scopeType === "feed" ? Number(rawId) : null;
    const folderId = scopeType === "folder" ? Number(rawId) : null;
    const criteria = {
        feedId,
        folderId,
        conditions: contentMode
            ? [{ ...paragraph, pattern: paragraph.pattern.trim() }]
            : active.map(({ field, pattern }) => ({
                  field,
                  pattern: pattern.trim(),
              })),
        conditionOperator,
    };
    const changes =
        initial && ruleDefinitionChanges(initial, { ...criteria, action });
    const previewCriteria =
        initial && !changes ? { ...criteria, ruleId: initial.id } : criteria;
    const complete = criteria.conditions.every(
        ({ pattern }) =>
            pattern.length > 0 && pattern.length <= RULE_PATTERN_MAX_LENGTH,
    );
    const filter = useMemo(
        () => (contentMode ? contentMatcher(paragraph) : null),
        [contentMode, paragraph],
    );
    const selection = preset?.content;
    const currentExample = useMemo(() => {
        if (!filter || !selection || !complete) {
            return null;
        }
        const { article, full } = selection;
        if (!ruleScope({ feedId, folderId }, bootstrap.folders)(article)) {
            return null;
        }
        const example = matchContent(
            full ? article.contentHtml : article.feedContentHtml,
            article.summary,
            [filter],
        );
        return example
            ? { article, example, sourceLine: selection.sourceLine }
            : null;
    }, [selection, complete, feedId, folderId, bootstrap.folders, filter]);
    const firstPattern = criteria.conditions[0]?.pattern;
    const defaultName = firstPattern ? filterRuleName(firstPattern) : "";
    const save = useMutation({
        mutationFn: () => {
            const ruleName = name.trim() || defaultName;
            if (!initial) {
                return edits.createRule({
                    ...criteria,
                    name: ruleName,
                    action,
                    enabled,
                });
            }
            return edits.updateRule(initial.id, {
                ...changes,
                ...(ruleName !== initial.name && { name: ruleName }),
                ...(enabled !== initial.enabled && { enabled }),
            });
        },
        onSuccess: (rule) => {
            toast(initial ? `Saved ${rule.name}` : `Added ${rule.name}`);
        },
    });

    const canSave = complete && !save.isPending;
    const saveLabel = preset?.pattern ? "Save and return" : "Save rule";
    function changeMode(content: boolean) {
        if (content === contentMode) {
            return;
        }
        const first = active[0];
        if (content && !paragraph.pattern && firstPattern) {
            setParagraph({ ...paragraph, pattern: firstPattern });
        } else if (!content && first && !first.pattern && firstPattern) {
            updateCondition(first.id, { pattern: firstPattern });
        }
        setContentMode(content);
    }

    function updateCondition(
        id: number,
        patch: Partial<EditableRuleCondition>,
    ) {
        setConditions((items) =>
            items.map((item) =>
                item.id === id ? { ...item, ...patch } : item,
            ),
        );
    }

    function focusCondition(id: number) {
        window.requestAnimationFrame(() =>
            conditionList.current
                ?.querySelector<HTMLInputElement>(`#rule-condition-value-${id}`)
                ?.focus(),
        );
    }

    function addCondition() {
        const id = nextConditionId.current++;
        const field = conditions.at(-1)?.field ?? "title";
        setConditions((items) => [
            ...items,
            { id, field, pattern: "", motion: "open" },
        ]);
        focusCondition(id);
    }

    function removeCondition(id: number, row: HTMLElement | null) {
        const index = active.findIndex((item) => item.id === id);
        const neighbor = active[index - 1] ?? active[index + 1];
        if (!neighbor || conditionRemovalTimers.current.has(id)) {
            return;
        }
        function finish() {
            conditionRemovalTimers.current.delete(id);
            setConditions((items) => items.filter((item) => item.id !== id));
        }
        const duration = motionExitDuration();
        if (duration) {
            updateCondition(id, { motion: "closed" });
            if (row) {
                collapseWhileExiting(row, duration);
            }
            conditionRemovalTimers.current.set(
                id,
                window.setTimeout(finish, duration),
            );
        } else {
            finish();
        }
        focusCondition(neighbor.id);
    }

    function renderCondition(
        { id, field, pattern, motion }: EditableRuleCondition,
        index: number,
    ) {
        const fieldId = `rule-condition-field-${id}`;
        const valueId = `rule-condition-value-${id}`;
        return (
            <li
                className="rule-condition-row"
                key={id}
                data-motion-state={motion}
                inert={motion === "closed"}
            >
                <div className="rule-condition-control rule-condition-field-control">
                    <label className="sr-only" htmlFor={fieldId}>
                        Field for condition {index + 1}
                    </label>
                    <DropdownSelect
                        id={fieldId}
                        value={field}
                        options={fieldOptions}
                        onChange={(value) =>
                            updateCondition(id, { field: value as RuleField })
                        }
                    />
                </div>
                <span className="rule-condition-comparator">contains</span>
                <div className="rule-condition-control">
                    <label className="sr-only" htmlFor={valueId}>
                        {field === "media" ? "Media value" : "Text to match"}{" "}
                        for condition {index + 1}
                    </label>
                    <input
                        id={valueId}
                        required
                        aria-invalid={
                            pattern.trim().length > RULE_PATTERN_MAX_LENGTH
                        }
                        data-dialog-initial-focus={
                            (!contentMode && index === 0) || undefined
                        }
                        disabled={contentMode || motion === "closed"}
                        value={pattern}
                        placeholder={field === "media" ? "short" : "sponsored"}
                        onChange={(event) =>
                            updateCondition(id, { pattern: event.target.value })
                        }
                    />
                </div>
                {active.length > 1 && motion !== "closed" && (
                    <button
                        className="icon-button rule-condition-remove"
                        type="button"
                        onClick={(event) =>
                            removeCondition(
                                id,
                                event.currentTarget.closest("li"),
                            )
                        }
                        aria-label={`Remove condition ${index + 1}${pattern ? `: ${pattern}` : ""}`}
                    >
                        <X aria-hidden="true" size={16} />
                    </button>
                )}
            </li>
        );
    }

    return (
        <form
            className="rule-form"
            onKeyDown={(event) => {
                if (
                    event.key === "Enter" &&
                    (event.metaKey || event.ctrlKey) &&
                    !event.nativeEvent.isComposing
                ) {
                    event.preventDefault();
                    event.currentTarget.requestSubmit();
                }
            }}
            onSubmit={(event) => {
                event.preventDefault();
                if (!canSave) {
                    return;
                }
                save.mutate(undefined, { onSuccess: onClose });
            }}
        >
            <div className="management-dialog-heading">
                <span className="dialog-icon">
                    {contentMode ? (
                        <PassageFold size={20} />
                    ) : (
                        <ListFilter size={18} aria-hidden="true" />
                    )}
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
                {!initial && !preset?.pattern && (
                    <RuleSwitch
                        legend="Rule type"
                        className="rule-type"
                        first={{
                            label: "Filter articles",
                            icon: <ListFilter aria-hidden="true" size={16} />,
                        }}
                        second={{
                            label: "Hide from article",
                            icon: <PassageFold size={17} />,
                        }}
                        showSecond={contentMode}
                        onChange={changeMode}
                    />
                )}
                <button
                    className="icon-button"
                    type="button"
                    onClick={onClose}
                    aria-label={
                        preset?.pattern ? "Back to article" : "Close rule form"
                    }
                >
                    <X aria-hidden="true" size={18} />
                </button>
            </div>
            <div className="rule-form-body">
                <div className="rule-form-sections">
                    {contentMode && (
                        <ContentRuleFields
                            paragraph={paragraph}
                            onChange={setParagraph}
                        />
                    )}
                    <section
                        hidden={contentMode}
                        aria-labelledby="rule-conditions-heading"
                    >
                        <div className="rule-condition-heading">
                            <h3 id="rule-conditions-heading">Conditions</h3>
                            {criteria.conditions.length > 1 && (
                                <RuleSwitch
                                    legend="How to match conditions"
                                    first={{ label: "Match any" }}
                                    second={{ label: "Match all" }}
                                    showSecond={conditionOperator === "and"}
                                    onChange={(all) =>
                                        setConditionOperator(all ? "and" : "or")
                                    }
                                />
                            )}
                        </div>
                        <ol className="rule-condition-list" ref={conditionList}>
                            {conditions.map(renderCondition)}
                        </ol>
                        {criteria.conditions.some(
                            (c) => c.pattern.length > RULE_PATTERN_MAX_LENGTH,
                        ) && (
                            <p role="alert">
                                Use up to {RULE_PATTERN_MAX_LENGTH} characters
                                per condition.
                            </p>
                        )}
                        <div className="rule-condition-actions">
                            <button
                                className="quiet-button"
                                type="button"
                                onClick={addCondition}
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
                                {ARTICLE_ACTIONS.map((value) => (
                                    <label
                                        className="rule-action-option"
                                        key={value}
                                    >
                                        <input
                                            type="radio"
                                            aria-label={
                                                RULE_ACTION_COPY[value].label
                                            }
                                            name="rule-action"
                                            value={value}
                                            checked={action === value}
                                            onChange={() =>
                                                setArticleAction(value)
                                            }
                                        />
                                        <RuleActionIcon
                                            action={value}
                                            size={16}
                                        />
                                        {RULE_ACTION_COPY[value].shortLabel}
                                    </label>
                                ))}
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

                    <div className="form-grid">
                        <div className="field">
                            <RuleScopeSelect
                                folders={bootstrap.folders}
                                feeds={bootstrap.feeds}
                                value={scope}
                                onChange={setScope}
                            />
                        </div>
                        <label className="field">
                            <span>
                                Rule name{" "}
                                <small>
                                    {!name.trim() ? "Automatic" : "Optional"}
                                </small>
                            </span>
                            <input
                                aria-label="Rule name"
                                maxLength={RULE_NAME_MAX_LENGTH}
                                value={name}
                                placeholder={defaultName || "Use matching text"}
                                onChange={(event) =>
                                    setName(event.target.value)
                                }
                            />
                        </label>
                    </div>
                </div>
                <RulePreview
                    key={contentMode ? "content" : "articles"}
                    criteria={previewCriteria}
                    complete={complete}
                    filter={filter}
                    current={currentExample}
                    action={action}
                />
            </div>
            <div className="form-actions">
                {save.error && (
                    <DialogError
                        message={`Could not save the rule: ${errorMessage(save.error)}`}
                    />
                )}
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
                    onClick={onClose}
                >
                    {preset?.pattern ? "Back to article" : "Cancel"}
                </button>
                <button
                    className="primary-button"
                    type="submit"
                    aria-busy={save.isPending}
                    disabled={!canSave}
                    aria-label={saveLabel}
                    aria-keyshortcuts="Meta+Enter Control+Enter"
                >
                    {save.isPending ? (
                        <LoaderCircle
                            className="spin"
                            aria-hidden="true"
                            size={16}
                        />
                    ) : (
                        <Check aria-hidden="true" size={16} />
                    )}
                    {saveLabel}
                    <kbd>
                        {navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl"}↵
                    </kbd>
                </button>
            </div>
        </form>
    );
}
