import { Stack } from "../primitives.tsx";
import {
  DecimalField,
  SegmentedControl,
  SelectField,
  type SelectOption,
  TextField,
} from "../fields.tsx";
import { CategoryPicker } from "./category-picker.tsx";

export type ReceiptLineEditorValue = {
  type: "purchase" | "adjustment";
  description: string;
  categoryId: string;
  amount: string;
  quantity?: string;
  unitPrice?: string;
  lineId?: string;
};

export type ReceiptLineEditorProps = {
  value: ReceiptLineEditorValue;
  categories: SelectOption[];
  linkOptions?: SelectOption[];
  onChange: (value: ReceiptLineEditorValue) => void;
  manual?: boolean;
};

export function ReceiptLineEditor(
  { value, categories, linkOptions = [], onChange, manual = false }:
    ReceiptLineEditorProps,
) {
  const adjustment = value.type === "adjustment";
  const charge = adjustment && value.amount.startsWith("-");
  const magnitude = value.amount.replace(/^-/, "");
  return (
    <Stack gap={3}>
      <TextField
        label="Description"
        isRequired
        value={value.description}
        onChange={(description) => onChange({ ...value, description })}
      />
      {adjustment && (
        <SegmentedControl
          label="Adjustment type"
          fullWidth
          options={[
            { id: "credit", label: "Discount / refund" },
            { id: "charge", label: "Extra charge" },
          ]}
          value={charge ? "charge" : "credit"}
          onChange={(direction) =>
            onChange({
              ...value,
              amount: direction === "charge" ? "-" + magnitude : magnitude,
            })}
        />
      )}
      <DecimalField
        label={adjustment
          ? "Adjustment amount"
          : manual
          ? "Amount paid"
          : "Line total"}
        isRequired
        placeholder="0.00"
        value={magnitude}
        onChange={(amount) =>
          onChange({
            ...value,
            amount: charge && !amount.startsWith("-") ? "-" + amount : amount,
          })}
        description={adjustment
          ? charge ? "Adds to spending." : "Reduces spending."
          : undefined}
      />
      <CategoryPicker
        label="Category"
        categories={categories}
        value={value.categoryId}
        maxQuickChips={0}
        onValueChange={(categoryId) => onChange({ ...value, categoryId })}
      />
      {value.type === "purchase"
        ? (
          <div className="ds-receipt-line-editor__quantity">
            <DecimalField
              label="Quantity (optional)"
              value={value.quantity ?? ""}
              onChange={(quantity) => onChange({ ...value, quantity })}
            />
            <DecimalField
              label="Unit price (optional)"
              value={value.unitPrice ?? ""}
              onChange={(unitPrice) => onChange({ ...value, unitPrice })}
            />
          </div>
        )
        : (
          <SelectField
            label="Link to purchase (optional)"
            options={[
              { id: "", label: "Receipt-wide adjustment" },
              ...linkOptions,
            ]}
            value={value.lineId ?? ""}
            onValueChange={(lineId) =>
              onChange({ ...value, lineId: lineId || undefined })}
          />
        )}
    </Stack>
  );
}
