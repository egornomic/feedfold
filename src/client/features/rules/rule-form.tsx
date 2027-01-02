import { useMutation } from "@tanstack/react-query";
import { Check, ListFilter, LoaderCircle, X } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { contentMatcher, matchContent } from "../../../shared/content-filter";
import { ruleScope } from "../../../shared/folder-tree";
import {
    type ParagraphCondition,
    RULE_NAME_MAX_LENGTH,
    RULE_PATTERN_MAX_LENGTH,
    type Rule,
    type RuleScope,
    ruleDefinitionChanges,
} from "../../../shared/rules";
import type { BootstrapData } from "../../../shared/types";
import { useLibraryEdits } from "../../library/edits";
import { DialogError } from "../../ui/dialog";
import { errorMessage } from "../../ui/error-message.js";
import { PassageFold } from "../../ui/passage-fold";
import { ArticleRuleFields } from "./article-rule-fields";
import { ContentRuleFields } from "./content-rule-fields";
import {
    articleRuleDraft,
    filterRuleName,
    type RuleFormPreset,
} from "./rule-draft";
import { RulePreview } from "./rule-preview";
import { RuleScopeSelect, useRuleScopes } from "./rule-scope-select";
import { RuleSwitch } from "./rule-switch";
import "./rule-form.css";

function previewInstruction(
    conditions: { pattern: string }[],
    hasScope: boolean,
    contentMode: boolean,
) {
    const validPatterns = conditions.every(
        ({ pattern }) =>
            pattern.length > 0 && pattern.length <= RULE_PATTERN_MAX_LENGTH,
    );
    if (!hasScope) {
        return "Choose a new feed or folder under “Apply to”.";
    } else if (!validPatterns) {
        return contentMode
            ? "Enter a word or phrase to see the passages it would hide."
            : "Enter text for each condition to see matching articles.";
    }
    return null;
}

function formLabels(initial?: Rule, preset?: RuleFormPreset) {
    const fromArticle = !!preset?.pattern;
    let title = "Add rule";
    if (preset?.content) {
        title = "Hide from article";
    } else if (initial) {
        title = "Edit rule";
    } else if (fromArticle) {
        title = "Filter selected text";
    }
    return {
        title,
        canChangeMode: !initial && !fromArticle,
        saveLabel: fromArticle ? "Save and return" : "Save rule",
        closeLabel: fromArticle ? "Back to article" : "Close rule form",
        cancelLabel: fromArticle ? "Back to article" : "Cancel",
    };
}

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
    const [scope, setScope] = useState<RuleScope>({
        feedId: source?.feedId ?? null,
        folderId: source?.folderId ?? null,
    });
    const [article, setArticle] = useState(() =>
        articleRuleDraft(initial, preset),
    );
    const [contentMode, setContentMode] = useState(
        Boolean(preset?.content) || initial?.action === "hide_content",
    );
    const action = contentMode ? "hide_content" : article.action;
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
    const scopes = useRuleScopes(bootstrap, scope);
    const { feedId, folderId } = scope;
    const criteria = {
        feedId,
        folderId,
        conditions: contentMode
            ? [{ ...paragraph, pattern: paragraph.pattern.trim() }]
            : article.conditions.map(({ field, pattern }) => ({
                  field,
                  pattern: pattern.trim(),
              })),
        conditionOperator: article.conditionOperator,
    };
    const changes =
        initial && ruleDefinitionChanges(initial, { ...criteria, action });
    const previewCriteria =
        initial && !changes ? { ...criteria, ruleId: initial.id } : criteria;
    const instruction = previewInstruction(
        criteria.conditions,
        !!scopes.selected,
        contentMode,
    );
    const complete = instruction === null;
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
    const { title, canChangeMode, saveLabel, closeLabel, cancelLabel } =
        formLabels(initial, preset);
    function changeMode(content: boolean) {
        if (content === contentMode) {
            return;
        }
        const first = article.conditions[0];
        if (content && !paragraph.pattern && firstPattern) {
            setParagraph({ ...paragraph, pattern: firstPattern });
        } else if (!content && first && !first.pattern && firstPattern) {
            setArticle({
                ...article,
                conditions: article.conditions.with(0, {
                    ...first,
                    pattern: firstPattern,
                }),
            });
        }
        setContentMode(content);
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
                <h2>{title}</h2>
                {canChangeMode && (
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
                    aria-label={closeLabel}
                >
                    <X aria-hidden="true" size={18} />
                </button>
            </div>
            <div className="rule-form-body">
                <div className="rule-form-sections">
                    {contentMode ? (
                        <ContentRuleFields
                            paragraph={paragraph}
                            onChange={setParagraph}
                        />
                    ) : (
                        <ArticleRuleFields
                            article={article}
                            onChange={setArticle}
                        />
                    )}
                    <div className="form-grid">
                        <div className="field">
                            <RuleScopeSelect {...scopes} onChange={setScope} />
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
                    instruction={instruction}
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
                    {cancelLabel}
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
