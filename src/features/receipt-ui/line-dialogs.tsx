import { useState } from "react";
import { Check, ChevronDown, Pencil } from "lucide-react";
import {
  CanonicalDecimalSchema,
  type Category,
  StableIdSchema,
} from "../../domain/index.ts";
import type { ReceiptDraftLine } from "../../domain/receipt.ts";
import {
  AdaptiveDialog,
  Button,
  FormActions,
  IconButton,
  Inline,
  InlineNotice,
  ReceiptLineEditor,
  Stack,
  Text,
  TextField,
} from "../../design-system/index.ts";
import { categoryOptions } from "./types.ts";

function unsignedDecimal(value: string): string {
  return value.startsWith("-") ? value.slice(1) : value;
}

function outflowDecimal(value: string): string {
  const unsigned = unsignedDecimal(value);
  return unsigned === "0" ? "0" : `-${unsigned}`;
}

function editorValue(line: ReceiptDraftLine, manual = false): {
  type: "purchase" | "adjustment";
  description: string;
  categoryId: string;
  amount: string;
  quantity?: string;
  unitPrice?: string;
  lineId?: string;
} {
  return line.type === "purchase"
    ? {
      type: line.type,
      description: line.description,
      categoryId: line.categoryId,
      amount: manual ? unsignedDecimal(line.lineTotal) : line.lineTotal,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
    }
    : {
      type: line.type,
      description: line.description,
      categoryId: line.categoryId,
      amount: line.amount,
      lineId: line.lineId,
    };
}

function updatedLine(
  line: ReceiptDraftLine,
  value: ReturnType<typeof editorValue>,
  manual = false,
): ReceiptDraftLine | undefined {
  const amount = CanonicalDecimalSchema.safeParse(value.amount);
  if (!amount.success) return undefined;
  if (line.type === "purchase" && value.type === "purchase") {
    const quantity = value.quantity?.trim();
    const unitPrice = value.unitPrice?.trim();
    if (quantity && !CanonicalDecimalSchema.safeParse(quantity).success) {
      return undefined;
    }
    if (unitPrice && !CanonicalDecimalSchema.safeParse(unitPrice).success) {
      return undefined;
    }
    return {
      ...line,
      description: value.description,
      categoryId: StableIdSchema.parse(value.categoryId),
      lineTotal: manual ? outflowDecimal(amount.data) : amount.data,
      ...(quantity ? { quantity } : { quantity: undefined }),
      ...(unitPrice ? { unitPrice } : { unitPrice: undefined }),
    };
  }
  if (line.type === "adjustment" && value.type === "adjustment") {
    return {
      ...line,
      description: value.description,
      categoryId: StableIdSchema.parse(value.categoryId),
      amount: amount.data,
      ...(value.lineId
        ? { lineId: StableIdSchema.parse(value.lineId) }
        : { lineId: undefined }),
    };
  }
  return undefined;
}

export function LineEditorDialog({
  line,
  categories,
  linkOptions,
  onSave,
  onClose,
  triggerLabel,
  triggerVariant = "quiet",
  fullWidth,
  dialogTitle,
  manual = false,
  isDisabled,
  adding,
}: {
  line: ReceiptDraftLine;
  categories: readonly Category[];
  linkOptions: Array<{ id: string; label: string }>;
  onSave: (line: ReceiptDraftLine) => void;
  onClose?: () => void;
  triggerLabel: string;
  triggerVariant?: "primary" | "secondary" | "quiet" | "danger";
  fullWidth?: boolean;
  dialogTitle?: string;
  manual?: boolean;
  isDisabled?: boolean;
  adding?: boolean;
}) {
  const [value, setValue] = useState(editorValue(line, manual));
  const [error, setError] = useState<string>();

  return (
    <AdaptiveDialog
      onOpenChange={(open) => {
        if (open) {
          // Snapshot on opening. A background refresh must not reset typing.
          const initial = editorValue(line, manual);
          setValue(adding ? { ...initial, amount: "" } : initial);
          setError(undefined);
        }
      }}
      trigger={!adding
        ? (
          <IconButton
            icon={<Pencil size={18} />}
            aria-label={`Edit ${line.description || "item"}`}
            isDisabled={isDisabled}
          />
        )
        : (
          <Button
            variant={triggerVariant}
            fullWidth={fullWidth}
            isDisabled={isDisabled}
          >
            {triggerLabel}
          </Button>
        )}
      title={dialogTitle ??
        (line.type === "purchase" ? "Edit receipt line" : "Edit adjustment")}
    >
      {(close) => (
        <Stack gap={4}>
          <ReceiptLineEditor
            value={value}
            categories={categoryOptions(categories)}
            linkOptions={linkOptions}
            manual={manual}
            onChange={(next) => {
              setValue(next);
              setError(undefined);
            }}
          />
          {error
            ? (
              <InlineNotice tone="danger" title="Check this line">
                {error}
              </InlineNotice>
            )
            : null}
          <FormActions className="ds-dialog__pair ds-dialog__footer">
            <Button variant="secondary" onPress={close}>
              Cancel
            </Button>
            <Button
              isDisabled={isDisabled || !value.description.trim() ||
                !value.amount.trim() || value.amount === "-"}
              onPress={() => {
                const next = updatedLine(line, value, manual);
                if (!next) {
                  setError(
                    "Enter valid decimal values before saving this line.",
                  );
                  return;
                }
                onSave(next);
                close();
                onClose?.();
              }}
            >
              Save line
            </Button>
          </FormActions>
        </Stack>
      )}
    </AdaptiveDialog>
  );
}

export function QuickCategoryDialog({
  line,
  categories,
  onSelect,
  isDisabled,
}: {
  line: { readonly categoryId: string; readonly description?: string };
  categories: readonly Category[];
  onSelect: (categoryId: string) => void;
  isDisabled?: boolean;
}) {
  const currentCategory =
    categories.find((c) => c.id === line.categoryId)?.name ??
      line.categoryId;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const options = open ? categoryOptions(categories) : [];
  const matches = options.filter((option) =>
    option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  );

  return (
    <AdaptiveDialog
      trigger={
        <Button
          variant="quiet"
          isDisabled={isDisabled}
          className="ds-receipt-line-category-trigger"
          aria-label={`Category: ${currentCategory}. Tap to change category.`}
        >
          <Inline gap={1}>
            <span>{currentCategory}</span>
            <ChevronDown size={14} />
          </Inline>
        </Button>
      }
      title="Change category"
      isOpen={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      {(close) => (
        <Stack gap={2}>
          <Text size="label" tone="secondary">
            {line.description || "Unclear item"}
          </Text>
          {options.length > 7 && (
            <TextField
              type="search"
              label="Find category"
              value={query}
              onChange={setQuery}
            />
          )}
          {matches.length === 0 && <Text>No matching categories</Text>}
          {matches.map((option) => (
            <Button
              key={option.id}
              variant="quiet"
              className="local-ui-category-option"
              aria-pressed={option.id === line.categoryId}
              onPress={() => {
                if (line.categoryId !== option.id) onSelect(option.id);
                close();
              }}
            >
              {option.label}
              {option.id === line.categoryId && (
                <Check size={18} aria-hidden="true" />
              )}
            </Button>
          ))}
        </Stack>
      )}
    </AdaptiveDialog>
  );
}
