import { ReceiptText } from "lucide-react";
import { Button, MoneyText, type MoneyTextProps } from "../primitives.tsx";
import { Disclosure } from "../dialogs.tsx";
import { ExpenseList } from "./expense-list.tsx";
import type { ExpenseViewModel } from "./expense-row.tsx";

export function receiptLineSummary(
  lineCount: number,
  adjustmentCount = 0,
  filtered = false,
) {
  const count = (value: number, name: string) =>
    value
      ? `${value} ${filtered ? "matching " : ""}${name}${
        value === 1 ? "" : "s"
      }`
      : "";
  return [
    count(lineCount - adjustmentCount, "item"),
    count(adjustmentCount, "adjustment"),
  ].filter(Boolean).join(" · ");
}

export type ReceiptGroupProps = {
  merchant: string;
  date: string;
  time?: string;
  showDate?: boolean;
  lines: ExpenseViewModel[];
  adjustmentCount?: number;
  total: MoneyTextProps;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  filtered?: boolean;
  onSelectLine?: (id: string) => void;
  onViewReceipt?: () => void;
};

export function ReceiptGroup({
  merchant,
  date,
  time,
  showDate = true,
  lines,
  adjustmentCount,
  total,
  defaultExpanded,
  onExpandedChange,
  filtered,
  onSelectLine,
  onViewReceipt,
}: ReceiptGroupProps) {
  const lineExpenses = lines.map((line) => ({
    ...line,
    time: undefined,
    merchant: line.description?.trim() ? undefined : line.merchant,
  }));
  const action = onViewReceipt && (
    <Button
      variant="quiet"
      data-receipt-view="true"
      onPress={onViewReceipt}
    >
      View receipt
    </Button>
  );
  return (
    <Disclosure
      className="ds-receipt-group"
      defaultExpanded={defaultExpanded}
      onExpandedChange={onExpandedChange}
      title={
        <span className="ds-receipt-group__summary">
          <span className="ds-expense-row__identity">
            <strong>
              <ReceiptText size={17} aria-hidden="true" />
              {merchant}
            </strong>
            <span className="ds-expense-row__details">
              {receiptLineSummary(lines.length, adjustmentCount, filtered)}
            </span>
          </span>
          <span className="ds-expense-row__value">
            <MoneyText {...total} />
            {(showDate || time) && (
              <span className="ds-expense-row__details">
                {showDate && <time dateTime={date}>{date}</time>}
                {showDate && time && " · "}
                {time && <time dateTime={time}>{time.slice(0, 5)}</time>}
              </span>
            )}
          </span>
        </span>
      }
    >
      {lines.length > 5 && action}
      <ExpenseList
        expenses={lineExpenses}
        showDate={false}
        onSelect={onSelectLine}
      />
      {lines.length <= 5 && action}
    </Disclosure>
  );
}
