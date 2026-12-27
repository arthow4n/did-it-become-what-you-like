import { ReceiptText } from "lucide-react";
import { Button, MoneyText, type MoneyTextProps } from "../primitives.tsx";
import { Disclosure } from "../dialogs.tsx";
import { ExpenseList } from "./expense-list.tsx";
import type { ExpenseViewModel } from "./expense-row.tsx";

export type ReceiptGroupProps = {
  merchant: string;
  date: string;
  time?: string;
  showDate?: boolean;
  lines: ExpenseViewModel[];
  total: MoneyTextProps;
  defaultExpanded?: boolean;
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
  total,
  defaultExpanded,
  filtered,
  onSelectLine,
  onViewReceipt,
}: ReceiptGroupProps) {
  const lineExpenses = lines.map((line) => ({
    ...line,
    time: undefined,
    merchant: line.description?.trim() ? undefined : line.merchant,
  }));
  return (
    <Disclosure
      className="ds-receipt-group"
      defaultExpanded={defaultExpanded}
      title={
        <span className="ds-receipt-group__summary">
          <span className="ds-expense-row__identity">
            <strong>
              <ReceiptText size={17} aria-hidden="true" />
              {merchant}
            </strong>
            <span className="ds-expense-row__details">
              {lines.length} {filtered ? "matching " : ""}
              {lines.length === 1 ? "item" : "items"}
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
      <ExpenseList
        expenses={lineExpenses}
        showDate={false}
        onSelect={onSelectLine}
      />
      {onViewReceipt && (
        <Button
          variant="quiet"
          data-receipt-view="true"
          onPress={onViewReceipt}
        >
          View receipt
        </Button>
      )}
    </Disclosure>
  );
}
