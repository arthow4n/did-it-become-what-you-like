import { useSelector } from "@xstate/react";
import { memo, type ReactNode, useCallback, useMemo } from "react";
import type {
  ManualExpenseDraft,
  ManualExpenseValidationErrors,
} from "../../actors/manual-expense.ts";
import { ReceiptText } from "lucide-react";
import { compareExpenseTimelineEntries } from "../../domain/queries/index.ts";
import { CurrencyCodeSchema } from "../../domain/index.ts";
import type { ProjectCategoryState } from "../../domain/organization.ts";
import {
  Button,
  CategoryPicker,
  CurrencyPicker,
  MerchantPicker,
  MoneyField,
  NativeDateField,
  NativeTimeField,
  ProjectPicker,
  SegmentedControl,
  TextField,
} from "../../design-system/index.ts";
import { BarcodeField } from "../barcode/barcode-field.tsx";
import type { ManualExpenseActor } from "./manual-expense-screen.tsx";
import { CURRENCY_OPTIONS } from "./types.ts";

const CURRENCIES = CURRENCY_OPTIONS.map((code) => ({ id: code, label: code }));

// Each field observes only its own value. Editing one input must not render
// the other inputs, suggestion chips, selectors, or form layout.
export function ExpenseDraftField<K extends keyof ManualExpenseDraft>({
  actor,
  field,
  children,
}: {
  actor: ManualExpenseActor;
  field: K;
  children: (
    value: ManualExpenseDraft[K],
    onChange: (value: ManualExpenseDraft[K]) => void,
  ) => ReactNode;
}) {
  const value = useSelector(
    actor,
    (snapshot) => snapshot.context.draft?.[field],
  );
  const onChange = useCallback((value: ManualExpenseDraft[K]) => {
    const draft = actor.getSnapshot().context.draft;
    if (draft === null || draft[field] === value) return;
    actor.send({ type: "expense.change", draft: { ...draft, [field]: value } });
  }, [actor, field]);
  return actor.getSnapshot().context.draft === null
    ? null
    : children(value as ManualExpenseDraft[K], onChange);
}

export const ExpenseBarcodeAction = memo(function ExpenseBarcodeAction({
  actor,
  isDisabled,
}: {
  actor: ManualExpenseActor;
  isDisabled: boolean;
}) {
  const barcodeProductLabels = useSelector(
    actor,
    (s) => s.context.barcodeProductLabels,
  );
  return (
    <ExpenseDraftField actor={actor} field="barcodeObservations">
      {(value, onChange) => (
        <BarcodeField
          observations={value}
          productLabels={barcodeProductLabels}
          onChange={onChange}
          disabled={isDisabled}
        />
      )}
    </ExpenseDraftField>
  );
});

export const ManualExpenseFields = memo(function ManualExpenseFields({
  actor,
  state,
  validation,
  isDisabled,
  autoFocus,
  onManualReceipt,
}: {
  actor: ManualExpenseActor;
  state: ProjectCategoryState;
  validation: ManualExpenseValidationErrors;
  isDisabled: boolean;
  autoFocus: boolean;
  onManualReceipt?: () => void;
}) {
  const categoryId = useSelector(actor, (s) => s.context.draft?.categoryId);
  const projectId = useSelector(actor, (s) => s.context.draft?.projectId);
  const currency = useSelector(actor, (s) => s.context.draft?.currency);
  const recentCategoryIds = useMemo(() => {
    const recent = state.expenses.filter((expense) =>
      expense.projectId === projectId
    )
      .sort((a, b) => compareExpenseTimelineEntries(a, b, "newest"));
    return Array.from(new Set(recent.map((expense) => expense.categoryId)));
  }, [state.expenses, projectId]);
  const categories = useMemo(
    () =>
      state.categories.filter((c) => !c.archived || c.id === categoryId)
        .map((c) => ({
          id: c.id,
          label: c.name,
          suggest: !c.system && !c.archived,
        })),
    [state.categories, categoryId],
  );
  const projects = useMemo(
    () =>
      state.projects.filter((p) => !p.archived || p.id === projectId)
        .map((p) => ({ id: p.id, label: p.name })),
    [state.projects, projectId],
  );
  return (
    <>
      <div className="local-ui-expense-kind">
        <ExpenseDraftField actor={actor} field="direction">
          {(value, onChange) => (
            <SegmentedControl
              label="Payment direction"
              options={[{ id: "spent", label: "Spent" }, {
                id: "money-back",
                label: "Money back",
              }]}
              value={value}
              onChange={(next) =>
                onChange(next === "money-back" ? "money-back" : "spent")}
              isDisabled={isDisabled}
              fullWidth
            />
          )}
        </ExpenseDraftField>
        {onManualReceipt && (
          <Button
            className="local-ui-expense-receipt"
            type="button"
            aria-label="Enter receipt manually"
            variant="secondary"
            isDisabled={isDisabled}
            onPress={onManualReceipt}
          >
            <ReceiptText size={18} aria-hidden="true" />Receipt
          </Button>
        )}
      </div>
      <div className="local-ui-form-row local-ui-form-row--amount-currency">
        <ExpenseDraftField actor={actor} field="amount">
          {(value, onChange) => (
            <MoneyField
              autoFocus={autoFocus}
              placeholder="0.00"
              enterKeyHint="next"
              className="local-ui-expense-amount"
              label="Amount"
              isRequired
              value={value}
              onChange={onChange}
              currency={currency ?? ""}
              error={validation.amount}
              isDisabled={isDisabled}
            />
          )}
        </ExpenseDraftField>
        <ExpenseDraftField actor={actor} field="currency">
          {(value, onChange) => (
            <CurrencyPicker
              value={value}
              options={CURRENCIES}
              error={validation.currency}
              onValueChange={(next) => onChange(CurrencyCodeSchema.parse(next))}
              isDisabled={isDisabled}
            />
          )}
        </ExpenseDraftField>
      </div>
      <ExpenseDraftField actor={actor} field="categoryId">
        {(value, onChange) => (
          <CategoryPicker
            label="Category"
            categories={categories}
            value={value}
            onValueChange={onChange}
            recentCategoryIds={recentCategoryIds}
            error={validation.categoryId}
            isDisabled={isDisabled}
          />
        )}
      </ExpenseDraftField>
      <ExpenseDraftField actor={actor} field="merchant">
        {(value, onChange) => (
          <MerchantPicker
            error={validation.merchant}
            value={value ?? ""}
            onValueChange={onChange}
            isDisabled={isDisabled}
          />
        )}
      </ExpenseDraftField>
      <ExpenseDraftField actor={actor} field="description">
        {(value, onChange) => (
          <TextField
            label="Description (optional)"
            value={value}
            onChange={onChange}
            error={validation.description}
            isDisabled={isDisabled}
          />
        )}
      </ExpenseDraftField>
      <div className="local-ui-form-row local-ui-form-row--date-time">
        <ExpenseDraftField actor={actor} field="date">
          {(value, onChange) => (
            <NativeDateField
              label="Date"
              required
              value={value}
              onChange={(event) => onChange(event.currentTarget.value)}
              error={validation.date}
              disabled={isDisabled}
            />
          )}
        </ExpenseDraftField>
        <ExpenseDraftField actor={actor} field="time">
          {(value, onChange) => (
            <NativeTimeField
              label="Time (optional)"
              value={value ?? ""}
              onChange={(event) =>
                onChange(event.currentTarget.value || undefined)}
              error={validation.time}
              disabled={isDisabled}
            />
          )}
        </ExpenseDraftField>
      </div>
      <ExpenseDraftField actor={actor} field="projectId">
        {(value, onChange) => (
          <ProjectPicker
            options={projects}
            error={validation.projectId}
            value={value}
            onValueChange={onChange}
            isDisabled={isDisabled}
          />
        )}
      </ExpenseDraftField>
    </>
  );
});
