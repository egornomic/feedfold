import { Plus, X } from "lucide-react";
import {
    AnimatePresence,
    motion,
    useIsPresent,
    useReducedMotion,
} from "motion/react";
import { useRef } from "react";
import {
    ARTICLE_ACTIONS,
    RULE_FIELDS,
    RULE_PATTERN_MAX_LENGTH,
    type RuleField,
} from "../../../shared/rules";
import { DropdownSelect } from "../../ui/dropdown";
import { surfaceTransition } from "../../ui/motion";
import type { ArticleRuleDraft } from "./rule-draft";
import {
    RULE_ACTION_COPY,
    RULE_FIELD_LABELS,
    RuleActionIcon,
} from "./rule-presentation";
import { RuleSwitch } from "./rule-switch";

const fieldOptions = RULE_FIELDS.map((value) => ({
    value,
    label: RULE_FIELD_LABELS[value],
}));

type Condition = ArticleRuleDraft["conditions"][number];

function ConditionRow({
    item,
    index,
    onChange,
    onRemove,
}: {
    item: Condition;
    index: number;
    onChange: (next: Condition) => void;
    onRemove: (() => void) | undefined;
}) {
    const { id, field, pattern } = item;
    const present = useIsPresent();
    const reduced = Boolean(useReducedMotion());
    const fieldId = `rule-condition-field-${id}`;
    const valueId = `rule-condition-value-${id}`;

    return (
        <motion.li
            className="rule-condition-row"
            inert={!present}
            initial={{ opacity: 0, y: reduced ? 0 : 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={surfaceTransition(reduced)}
            exit="closed"
            variants={{
                closed: () => ({
                    opacity: 0,
                    ...(!reduced && { height: 0, marginBlockStart: 0, y: 4 }),
                    transition: surfaceTransition(reduced, true),
                }),
            }}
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
                        onChange({ ...item, field: value as RuleField })
                    }
                />
            </div>
            <span className="rule-condition-comparator">contains</span>
            <div className="rule-condition-control">
                <label className="sr-only" htmlFor={valueId}>
                    {field === "media" ? "Media value" : "Text to match"} for
                    condition {index + 1}
                </label>
                <input
                    id={valueId}
                    required
                    aria-invalid={
                        pattern.trim().length > RULE_PATTERN_MAX_LENGTH
                    }
                    data-dialog-initial-focus={index === 0 || undefined}
                    disabled={!present}
                    value={pattern}
                    placeholder={field === "media" ? "short" : "sponsored"}
                    onChange={(event) =>
                        onChange({ ...item, pattern: event.target.value })
                    }
                />
            </div>

            {onRemove && present && (
                <button
                    className="icon-button rule-condition-remove"
                    type="button"
                    onClick={onRemove}
                    aria-label={`Remove condition ${index + 1}${pattern ? `: ${pattern}` : ""}`}
                >
                    <X aria-hidden="true" size={16} />
                </button>
            )}
        </motion.li>
    );
}

export function ArticleRuleFields({
    article,
    onChange,
}: {
    article: ArticleRuleDraft;
    onChange: (article: ArticleRuleDraft) => void;
}) {
    const { conditions, conditionOperator, action } = article;
    const conditionList = useRef<HTMLOListElement>(null);
    const nextConditionId = useRef((conditions.at(-1)?.id ?? 0) + 1);
    function setConditions(next: Condition[]) {
        onChange({ ...article, conditions: next });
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
        setConditions([...conditions, { id, field, pattern: "" }]);
        focusCondition(id);
    }
    function removeCondition(index: number) {
        const neighbor = conditions[index - 1] ?? conditions[index + 1];
        if (neighbor) {
            setConditions(conditions.toSpliced(index, 1));
            focusCondition(neighbor.id);
        }
    }

    return (
        <>
            <section aria-labelledby="rule-conditions-heading">
                <div className="rule-condition-heading">
                    <h3 id="rule-conditions-heading">Conditions</h3>
                    {conditions.length > 1 && (
                        <RuleSwitch
                            legend="How to match conditions"
                            first={{ label: "Match any" }}
                            second={{ label: "Match all" }}
                            showSecond={conditionOperator === "and"}
                            onChange={(all) =>
                                onChange({
                                    ...article,
                                    conditionOperator: all ? "and" : "or",
                                })
                            }
                        />
                    )}
                </div>
                <ol className="rule-condition-list" ref={conditionList}>
                    <AnimatePresence initial={false}>
                        {conditions.map((item, index) => (
                            <ConditionRow
                                key={item.id}
                                item={item}
                                index={index}
                                onChange={(next) =>
                                    setConditions(conditions.with(index, next))
                                }
                                onRemove={
                                    conditions.length > 1
                                        ? () => removeCondition(index)
                                        : undefined
                                }
                            />
                        ))}
                    </AnimatePresence>
                </ol>
                {conditions.some(
                    (c) => c.pattern.trim().length > RULE_PATTERN_MAX_LENGTH,
                ) && (
                    <p role="alert">
                        Use up to {RULE_PATTERN_MAX_LENGTH} characters per
                        condition.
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
                        <label className="rule-action-option" key={value}>
                            <input
                                type="radio"
                                aria-label={RULE_ACTION_COPY[value].label}
                                name="rule-action"
                                value={value}
                                checked={action === value}
                                onChange={() =>
                                    onChange({ ...article, action: value })
                                }
                            />
                            <RuleActionIcon action={value} size={16} />
                            {RULE_ACTION_COPY[value].shortLabel}
                        </label>
                    ))}
                </fieldset>
                <p id="rule-action-description">
                    {Object.entries(RULE_ACTION_COPY).map(([value, copy]) => (
                        <span key={value} aria-hidden={action !== value}>
                            {copy.description}
                        </span>
                    ))}
                </p>
            </section>
        </>
    );
}
