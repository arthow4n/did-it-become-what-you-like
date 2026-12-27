import { useId, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { CanonicalDecimalSchema, moneyCompare } from "../../domain/index.ts";
import {
  Button,
  CurrencyPicker,
  DecimalField,
  FilterSheet,
  Icon,
  SegmentedControl,
  SelectField,
  Stack,
  Text,
} from "../../design-system/index.ts";
import { CURRENCY_OPTIONS } from "./types.ts";

export type ExpenseFilters = {
  categoryId: string;
  currency: string;
  sort: "newest" | "oldest";
  minimum: string;
  maximum: string;
};

export const defaultFilters: ExpenseFilters = {
  categoryId: "",
  currency: "",
  sort: "newest",
  minimum: "",
  maximum: "",
};

const currencyOptions = [
  { id: "all", label: "All currencies" },
  ...CURRENCY_OPTIONS.map((code) => ({ id: code, label: code })),
];

export function ExpenseFilterSheet({ value, onApply, onReset, categories }: {
  categories: { id: string; name: string }[];
  value: ExpenseFilters;
  onApply: (value: ExpenseFilters) => void;
  onReset: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [submitted, setSubmitted] = useState(false);
  const id = useId();
  const minimum = CanonicalDecimalSchema.optional().safeParse(
    draft.minimum || undefined,
  );
  const maximum = CanonicalDecimalSchema.optional().safeParse(
    draft.maximum || undefined,
  );
  const reversed = minimum.data !== undefined && maximum.data !== undefined &&
    moneyCompare(minimum.data, maximum.data) > 0;
  const amountError = "Enter a number such as -12.50 or 5.";
  return (
    <FilterSheet
      trigger={
        <Button
          variant="secondary"
          className="local-ui-expenses-filter-bar__trigger"
        >
          <Icon>
            <SlidersHorizontal />
          </Icon>{" "}
          Filters
        </Button>
      }
      onOpenChange={(open) => {
        if (open) {
          setDraft(value);
          setSubmitted(false);
        }
      }}
      onReset={onReset}
      onApply={(event) => {
        if (!minimum.success || !maximum.success || reversed) {
          event.preventDefault();
          setSubmitted(true);
          const invalid = !minimum.success || reversed ? "minimum" : "maximum";
          document.getElementById(id + invalid)?.focus();
          return;
        }
        onApply({
          ...draft,
          minimum: minimum.data ?? "",
          maximum: maximum.data ?? "",
        });
      }}
    >
      <Stack gap={3}>
        <SelectField
          label="Category"
          value={draft.categoryId || "all"}
          options={[
            { id: "all", label: "All categories" },
            ...categories.map(({ id, name }) => ({ id, label: name })),
          ]}
          searchable={categories.length > 10}
          onValueChange={(id) =>
            setDraft({ ...draft, categoryId: id === "all" ? "" : id })}
        />
        <CurrencyPicker
          value={draft.currency || "all"}
          options={currencyOptions}
          onValueChange={(currency) =>
            setDraft({
              ...draft,
              currency: currency === "all" ? "" : currency,
            })}
        />
        <Stack gap={2}>
          <Text size="label" tone="secondary">
            Spending is negative. Money back is positive.
          </Text>
          <div className="local-ui-amount-range">
            <DecimalField
              id={id + "minimum"}
              label="Minimum"
              placeholder="No limit"
              signToggleLabel="Change minimum sign"
              value={draft.minimum}
              error={submitted && !minimum.success
                ? amountError
                : submitted && reversed
                ? "Minimum cannot be greater than maximum."
                : undefined}
              onChange={(minimum) => setDraft({ ...draft, minimum })}
            />
            <DecimalField
              id={id + "maximum"}
              label="Maximum"
              placeholder="No limit"
              signToggleLabel="Change maximum sign"
              value={draft.maximum}
              error={submitted && !maximum.success ? amountError : undefined}
              onChange={(maximum) => setDraft({ ...draft, maximum })}
            />
          </div>
        </Stack>
        <SegmentedControl
          fullWidth
          label="Sort order"
          value={draft.sort}
          onChange={(sort) =>
            setDraft({
              ...draft,
              sort: sort === "oldest" ? "oldest" : "newest",
            })}
          options={[{ id: "newest", label: "Newest first" }, {
            id: "oldest",
            label: "Oldest first",
          }]}
        />
      </Stack>
    </FilterSheet>
  );
}
