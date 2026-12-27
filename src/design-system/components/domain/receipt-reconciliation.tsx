import type { ReactNode } from "react";
import { DefinitionList, MoneyText } from "../primitives.tsx";

export type ReceiptReconciliationProps = {
  printed: string;
  selected: string;
  difference: string;
  currency: string;
  printedLabel?: ReactNode;
  selectedLabel?: ReactNode;
  mismatchMessage?: ReactNode;
};

export function ReceiptReconciliation(
  {
    printed,
    selected,
    difference,
    currency,
    printedLabel = "Receipt total",
    selectedLabel = "Selected lines",
    mismatchMessage = "The items don’t add up to the receipt total.",
  }: ReceiptReconciliationProps,
) {
  return (
    <div className="ds-receipt-summary">
      <DefinitionList
        className="ds-receipt-summary__totals"
        items={[{
          term: printedLabel,
          description: <MoneyText amount={printed} currency={currency} />,
        }, {
          term: selectedLabel,
          description: <MoneyText amount={selected} currency={currency} />,
        }, {
          term: "Difference",
          description: (
            <MoneyText
              amount={difference}
              currency={currency}
              className={difference === "0"
                ? undefined
                : "ds-receipt-summary__difference"}
              tone={difference === "0" ? "positive" : undefined}
            />
          ),
        }]}
      />
      {difference !== "0"
        ? (
          <p role="status" className="ds-receipt-summary__warning">
            {mismatchMessage}
          </p>
        )
        : null}
    </div>
  );
}
