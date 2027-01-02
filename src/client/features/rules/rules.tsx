import { useMutation } from "@tanstack/react-query";
import {
    AlertTriangle,
    Edit3,
    EyeOff,
    Folder,
    Layers,
    ListFilter,
    Plus,
    Rss,
    Search,
    SearchX,
    Trash2,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import type { Rule, RuleCondition } from "../../../shared/rules";
import type { BootstrapData } from "../../../shared/types";
import { useLibraryEdits } from "../../library/edits";
import { folderTree } from "../../library/folders";
import { PageHeader } from "../../library/page-header";
import { useListFilters } from "../../session/provider";
import { Modal, useDialog } from "../../ui/dialog";
import { errorMessage } from "../../ui/error-message.js";
import { useDelayedPending } from "../../ui/loading";
import { triggerCenter } from "../../ui/motion";
import { formatNumber } from "../../ui/number-format";
import type { RuleFormDraft } from "./rule-draft";
import { filterRuleName } from "./rule-draft";
import { RuleForm } from "./rule-form";
import {
    RULE_ACTION_COPY,
    RULE_FIELD_LABELS,
    RuleActionIcon,
    ruleConditionDescription,
} from "./rule-presentation";
import "./rules.css";

const ruleColumns = ["Rule", "Applies to", "Action", "Articles", "Actions"];

function describeRule(
    rule: Rule,
    titles: Map<number, string>,
    paths: Map<number, string>,
) {
    const scope = rule.feedId
        ? (titles.get(rule.feedId) ?? "Deleted feed")
        : rule.folderId
          ? (paths.get(rule.folderId) ?? "Deleted folder")
          : "All feeds";
    const first = rule.conditions[0] as RuleCondition;
    const automatic = rule.name === filterRuleName(first.pattern);
    const description = ruleConditionDescription(rule);
    const title = automatic ? first.pattern : rule.name;
    const action =
        first.field === "paragraph"
            ? `Hide ${first.target}s`
            : RULE_ACTION_COPY[rule.action].shortLabel;
    let detail = description;
    if (first.field === "paragraph") {
        const match = first.wholeWords
            ? "Whole words only"
            : "Partial words included";
        detail = automatic ? match : `${match} · “${first.pattern}”`;
    } else if (automatic && rule.conditions.length === 1) {
        detail = RULE_FIELD_LABELS[first.field];
    }
    return { rule, scope, title, action, detail, description };
}

function RuleSkeleton() {
    return (
        <tr className="rule-loading">
            {ruleColumns.map((label) => (
                <td
                    key={label}
                    data-label={label}
                    className={label === "Actions" ? "row-actions" : undefined}
                >
                    <div className="skeleton-line" />
                </td>
            ))}
        </tr>
    );
}

function RulesPage({
    bootstrap,
    rules,
    loading,
    error,
    draft,
    onShowHidden,
    onReturnToArticle,
    onRetry,
}: {
    bootstrap: BootstrapData;
    rules: Rule[] | null;
    loading: boolean;
    error: string | null;
    draft: RuleFormDraft | null;
    onShowHidden: () => void;
    onReturnToArticle: (draft: RuleFormDraft) => void;
    onRetry: () => Promise<void> | void;
}) {
    const showLoading = useDelayedPending(rules === null && !error, "rules");
    const [query, setQuery] = useListFilters("rules", "", rules?.length);
    const searchRef = useRef<HTMLInputElement>(null);
    const words = query.trim().toLocaleLowerCase().split(/\s+/);
    const { paths } = folderTree(bootstrap.folders);
    const titles = new Map(
        bootstrap.feeds.map((feed) => [feed.id, feed.title]),
    );
    const rows = rules
        ?.map((rule) => describeRule(rule, titles, paths))
        .filter(({ rule, scope, action, detail, description }) => {
            const text = [rule.name, scope, action, detail, description]
                .join(" ")
                .toLocaleLowerCase();
            return words.every((word) => text.includes(word));
        });
    const addRuleRef = useRef<HTMLButtonElement>(null);
    const [editing, setEditing] = useState<Rule | null>(null);
    const dialog = useDialog(
        () => {
            if (draft) {
                onReturnToArticle(draft);
            }
        },
        { autoOpen: draft !== null },
    );

    const openRuleForm = (trigger: HTMLButtonElement, rule: Rule | null) => {
        setEditing(rule);
        dialog.open(triggerCenter(trigger));
    };

    return (
        <div className="management-page rules-page">
            <PageHeader
                title="Rules"
                description="Filter articles or hide parts of them while you read."
                actions={
                    <>
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={onShowHidden}
                        >
                            <EyeOff aria-hidden="true" size={16} />
                            Hidden articles
                        </button>
                        <button
                            ref={addRuleRef}
                            className="primary-button"
                            type="button"
                            onClick={(event) =>
                                openRuleForm(event.currentTarget, null)
                            }
                        >
                            <Plus aria-hidden="true" size={16} />
                            Add rule
                        </button>
                    </>
                }
            />

            <Modal
                dialog={dialog}
                origin={draft?.origin ?? dialog.origin}
                className="management-dialog"
                aria-label={editing ? "Edit rule" : "Add rule"}
            >
                <RuleForm
                    bootstrap={bootstrap}
                    initial={editing ?? undefined}
                    preset={
                        draft
                            ? {
                                  feedId: draft.article.feedId,
                                  pattern: draft.pattern,
                                  field: "any",
                              }
                            : undefined
                    }
                    onClose={dialog.close}
                />
            </Modal>

            <section
                className="management-section rules-section"
                aria-labelledby="active-rules-heading"
                aria-busy={loading}
            >
                <div className="section-title-row">
                    <div>
                        <h2 id="active-rules-heading">
                            Saved rules
                            {rules !== null && (
                                <span className="rules-count">
                                    {formatNumber(
                                        rules.filter((rule) => rule.enabled)
                                            .length,
                                    )}{" "}
                                    active
                                </span>
                            )}
                        </h2>
                        <p>
                            Rules apply to existing articles and new arrivals.
                        </p>
                    </div>
                    {rules && rules.length > 0 && (
                        <label className="management-search rule-search-field">
                            <Search aria-hidden="true" size={16} />
                            <input
                                ref={searchRef}
                                type="search"
                                aria-label="Search rules"
                                placeholder="Search rules"
                                value={query}
                                onChange={(event) =>
                                    setQuery(event.target.value)
                                }
                            />
                        </label>
                    )}
                </div>

                {error ? (
                    <div className="section-error" role="alert">
                        <span className="error-message with-inline-icon">
                            <AlertTriangle aria-hidden="true" size={18} />
                            {error}
                        </span>
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={() => void onRetry()}
                        >
                            Try again
                        </button>
                    </div>
                ) : null}
                {rules === null &&
                (error || !showLoading) ? null : rules?.length === 0 ? (
                    <div className="section-empty">
                        <ListFilter aria-hidden="true" size={22} />
                        <h3>No rules yet</h3>
                        <p>
                            Create a rule to filter articles or hide repeated
                            text.
                        </p>
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={(event) =>
                                openRuleForm(event.currentTarget, null)
                            }
                        >
                            Create your first rule
                        </button>
                    </div>
                ) : rows?.length === 0 ? (
                    <div className="section-empty" role="status">
                        <SearchX aria-hidden="true" size={22} />
                        <h3>No matching rules</h3>
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={(event) => {
                                setQuery("");
                                if (event.detail === 0) {
                                    searchRef.current?.focus();
                                }
                            }}
                        >
                            Clear search
                        </button>
                    </div>
                ) : (
                    <div className="table-scroll">
                        <table
                            className="data-table rules-table"
                            aria-hidden={rules === null}
                        >
                            <thead>
                                <tr>
                                    {ruleColumns.map((label) => (
                                        <th key={label} scope="col">
                                            {label === "Actions" ? (
                                                <span className="sr-only">
                                                    {label}
                                                </span>
                                            ) : (
                                                label
                                            )}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {!rows ? (
                                    <>
                                        <RuleSkeleton />
                                        <RuleSkeleton />
                                    </>
                                ) : (
                                    rows.map((row) => (
                                        <RuleRow
                                            key={row.rule.id}
                                            row={row}
                                            onDeleted={() =>
                                                addRuleRef.current?.focus()
                                            }
                                            onEdit={(trigger) =>
                                                openRuleForm(trigger, row.rule)
                                            }
                                        />
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </div>
    );
}

function RuleRow({
    row,
    onDeleted,
    onEdit,
}: {
    row: ReturnType<typeof describeRule>;
    onDeleted: () => void;
    onEdit: (trigger: HTMLButtonElement) => void;
}) {
    const edits = useLibraryEdits();
    const { rule, title, detail, action, scope, description } = row;
    const change = useMutation({
        mutationFn: async (operation: "update" | "delete") => {
            if (operation === "delete") {
                await edits.deleteRule(rule.id);
                return null;
            }
            return edits.updateRule(rule.id, { enabled: !rule.enabled });
        },
        onSuccess(saved) {
            if (saved) {
                toast(
                    `${saved.enabled ? "Enabled" : "Disabled"} ${saved.name}`,
                );
                return;
            }
            if (document.activeElement === document.body) {
                onDeleted();
            }
            toast(`Deleted ${rule.name}`);
        },
        onError(error, operation) {
            toast.error(
                `Could not ${operation} ${rule.name}: ${errorMessage(error)}`,
            );
        },
    });
    const ScopeIcon = rule.feedId ? Rss : rule.folderId ? Folder : Layers;

    return (
        <tr className={rule.enabled ? "" : "is-disabled"}>
            <td data-label="Rule">
                <div className="rule-name-cell">
                    <button
                        className={`switch ${rule.enabled ? "is-on" : ""}`}
                        type="button"
                        role="switch"
                        aria-label={`Enable ${rule.name}`}
                        aria-checked={rule.enabled}
                        disabled={change.isPending}
                        onClick={() => change.mutate("update")}
                    >
                        <span />
                    </button>
                    <span className="rule-condition" title={description}>
                        <strong>{title}</strong>
                        <small>{detail}</small>
                    </span>
                </div>
            </td>
            <td data-label="Applies to">
                <span className="rule-scope">
                    <ScopeIcon size={15} aria-hidden="true" />
                    {scope}
                </span>
            </td>
            <td data-label="Action">
                <span className={`action-badge ${rule.action}`}>
                    <RuleActionIcon action={rule.action} size={16} />
                    {action}
                </span>
            </td>
            <td data-label="Articles">
                <span className="numeric-cell">
                    {formatNumber(rule.matchedCount)}
                    <span className="rule-match-unit">
                        {rule.matchedCount === 1 ? " article" : " articles"}
                    </span>
                </span>
            </td>
            <td className="row-actions">
                <button
                    type="button"
                    disabled={change.isPending}
                    onClick={(event) => onEdit(event.currentTarget)}
                    aria-label={`Edit ${rule.name}`}
                >
                    <Edit3 aria-hidden="true" size={15} />
                </button>
                <button
                    className="danger-action"
                    type="button"
                    disabled={change.isPending}
                    onClick={() => {
                        if (
                            window.confirm(
                                `Delete rule “${rule.name}”? This cannot be undone.`,
                            )
                        ) {
                            change.mutate("delete");
                        }
                    }}
                    aria-label={`Delete ${rule.name}`}
                >
                    <Trash2 aria-hidden="true" size={15} />
                </button>
            </td>
        </tr>
    );
}

export default RulesPage;
