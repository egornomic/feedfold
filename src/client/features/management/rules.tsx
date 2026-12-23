import {
    AlertTriangle,
    Edit3,
    EyeOff,
    ListFilter,
    Plus,
    Trash2,
} from "lucide-react";
import { useRef, useState } from "react";
import type { BootstrapData, Rule, RuleCondition } from "../../../shared/types";
import { errorMessage } from "../../api/api";
import { Modal, useDialog } from "../../ui/dialog";
import { useDelayedPending } from "../../ui/loading";
import { triggerCenter } from "../../ui/motion";
import { formatNumber } from "../../ui/number-format";
import type { ReaderDataMutations } from "../reader/reader-data";
import { RuleForm } from "../rules/rule-form";
import type { RuleFormDraft } from "../rules/rule-form-types";
import {
    RULE_ACTION_COPY,
    RULE_FIELD_LABELS,
    RuleActionIcon,
    ruleConditionDescription,
} from "../rules/rule-presentation";
import { PageHeader } from "./shared";
import "./dialogs.css";
import "./rules.css";

const ruleColumns = [
    "Rule",
    "Scope",
    "Conditions",
    "Action",
    "Matched",
    "Actions",
];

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
    mutations,
    onShowHidden,
    onClearDraft,
    onReturnToArticle,
    onRetry,
    showToast,
}: {
    bootstrap: BootstrapData;
    rules: Rule[] | null;
    loading: boolean;
    error: string | null;
    draft: RuleFormDraft | null;
    mutations: ReaderDataMutations;
    onShowHidden: () => void;
    onClearDraft: () => void;
    onReturnToArticle: (draft: RuleFormDraft) => void;
    onRetry: () => Promise<void> | void;
    showToast: (message: string) => void;
}) {
    const showLoading = useDelayedPending(rules === null && !error, "rules");
    const addRuleRef = useRef<HTMLButtonElement>(null);
    const [editing, setEditing] = useState<Rule | null>(null);
    const dialog = useDialog(
        () => {
            if (draft) {
                onClearDraft();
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
                    preset={draft ?? undefined}
                    mutations={mutations}
                    onCancel={dialog.close}
                    onSaved={(rule) => {
                        showToast(
                            editing
                                ? `Saved ${rule.name}`
                                : `Added ${rule.name}`,
                        );
                        dialog.close();
                    }}
                    showToast={showToast}
                />
            </Modal>

            <section
                className="management-section rules-section"
                aria-labelledby="active-rules-heading"
                aria-busy={loading}
            >
                <div className="section-title-row">
                    <div>
                        <h2 id="active-rules-heading">Saved rules</h2>
                        <p>
                            Rules apply to existing articles and new arrivals.
                        </p>
                    </div>
                    {rules !== null ? (
                        <span className="rules-count">
                            {formatNumber(
                                rules.filter((rule) => rule.enabled).length,
                            )}{" "}
                            active
                        </span>
                    ) : !error ? (
                        <span
                            className="rules-count skeleton-line"
                            aria-hidden="true"
                        />
                    ) : null}
                </div>

                {error ? (
                    <div className="section-error" role="alert">
                        <span className="error-message">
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
                                {rules === null ? (
                                    <>
                                        <RuleSkeleton />
                                        <RuleSkeleton />
                                    </>
                                ) : (
                                    rules.map((rule) => (
                                        <RuleRow
                                            key={rule.id}
                                            rule={rule}
                                            bootstrap={bootstrap}
                                            mutations={mutations}
                                            onDeleted={() =>
                                                addRuleRef.current?.focus()
                                            }
                                            onEdit={(trigger) =>
                                                openRuleForm(trigger, rule)
                                            }
                                            showToast={showToast}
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
    rule,
    bootstrap,
    mutations,
    onDeleted,
    onEdit,
    showToast,
}: {
    rule: Rule;
    bootstrap: BootstrapData;
    mutations: ReaderDataMutations;
    onDeleted: () => void;
    onEdit: (trigger: HTMLButtonElement) => void;
    showToast: (message: string) => void;
}) {
    const [busy, setBusy] = useState(false);
    const scope = rule.feedId
        ? (bootstrap.feeds.find((feed) => feed.id === rule.feedId)?.title ??
          "Deleted feed")
        : rule.folderId
          ? (bootstrap.folders.find((folder) => folder.id === rule.folderId)
                ?.name ?? "Deleted folder")
          : "All feeds";
    const [firstCondition] = rule.conditions as [
        RuleCondition,
        ...RuleCondition[],
    ];
    const conditionDescription = ruleConditionDescription(rule);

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
                        disabled={busy}
                        onClick={() => {
                            setBusy(true);
                            void mutations
                                .updateRule(rule.id, { enabled: !rule.enabled })
                                .then(() =>
                                    showToast(
                                        rule.enabled
                                            ? `Disabled ${rule.name}`
                                            : `Enabled ${rule.name}`,
                                    ),
                                )
                                .catch((error) =>
                                    showToast(
                                        `Could not update ${rule.name}: ${errorMessage(error)}`,
                                    ),
                                )
                                .finally(() => setBusy(false));
                        }}
                    >
                        <span />
                    </button>
                    <strong>{rule.name}</strong>
                </div>
            </td>
            <td data-label="Scope">{scope}</td>
            <td data-label="Conditions">
                <span className="rule-condition" title={conditionDescription}>
                    <span className="sr-only">{conditionDescription}</span>
                    <small aria-hidden="true">
                        {firstCondition.field === "paragraph"
                            ? firstCondition.wholeWords
                                ? "Whole words"
                                : "Contains"
                            : rule.conditionOperator === "and"
                              ? "Match all"
                              : "Match any"}
                    </small>
                    <span className="rule-condition-summary" aria-hidden="true">
                        <code>
                            {firstCondition.field === "paragraph"
                                ? firstCondition.target === "section"
                                    ? "Section"
                                    : "Paragraph"
                                : RULE_FIELD_LABELS[firstCondition.field]}
                            : {firstCondition.pattern}
                        </code>
                        {rule.conditions.length > 1 ? (
                            <span className="rule-condition-count">
                                +{formatNumber(rule.conditions.length - 1)}
                            </span>
                        ) : null}
                    </span>
                </span>
            </td>
            <td data-label="Action">
                <span className={`action-badge ${rule.action}`}>
                    <RuleActionIcon action={rule.action} size={13} />
                    {RULE_ACTION_COPY[rule.action].shortLabel}
                </span>
            </td>
            <td data-label="Matched">
                <span className="numeric-cell">
                    {formatNumber(rule.matchedCount)}
                </span>
            </td>
            <td className="row-actions">
                <button
                    type="button"
                    onClick={(event) => onEdit(event.currentTarget)}
                    aria-label={`Edit ${rule.name}`}
                >
                    <Edit3 aria-hidden="true" size={15} />
                </button>
                <button
                    className="danger-action"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                        if (
                            !window.confirm(
                                `Delete rule “${rule.name}”? This cannot be undone.`,
                            )
                        ) {
                            return;
                        }
                        setBusy(true);
                        void mutations
                            .deleteRule(rule.id)
                            .then(() => {
                                onDeleted();
                                showToast(`Deleted ${rule.name}`);
                            })
                            .catch((error) =>
                                showToast(
                                    `Could not delete ${rule.name}: ${errorMessage(error)}`,
                                ),
                            )
                            .finally(() => setBusy(false));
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
