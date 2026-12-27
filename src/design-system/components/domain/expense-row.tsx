import { MoneyText } from "../primitives.tsx";

export type ExpenseViewModel = {
  id: string;
  merchant?: string;
  description?: string;
  category: string;
  categoryColor?: string;
  amount: string;
  currency: string;
  date?: string;
  time?: string;
};

export type ExpenseRowProps = {
  expense: ExpenseViewModel;
  showDate?: boolean;
  onSelect?: (id: string) => void;
};

export function ExpenseRow(
  { expense, showDate = true, onSelect }: ExpenseRowProps,
) {
  const description = expense.description?.trim();
  const merchant = expense.merchant?.trim();
  const primaryText = description || merchant || expense.category ||
    "Untitled expense";
  const distinctMerchant = merchant && merchant !== primaryText;
  const category = primaryText !== expense.category;
  const content = (
    <>
      <span className="ds-expense-row__identity">
        <strong>{primaryText}</strong>
        {(distinctMerchant || category) && (
          <span className="ds-expense-row__details">
            {distinctMerchant && <span>{merchant}</span>}
            {distinctMerchant && category && " · "}
            {category && (
              <span>
                {expense.categoryColor && (
                  <span
                    className="ds-category-swatch"
                    style={{ backgroundColor: expense.categoryColor }}
                  />
                )}
                {expense.category}
              </span>
            )}
          </span>
        )}
      </span>
      <span className="ds-expense-row__value">
        <MoneyText
          amount={expense.amount}
          currency={expense.currency}
        />
        {(showDate && expense.date || expense.time) && (
          <span className="ds-expense-row__details">
            {showDate && expense.date
              ? <time dateTime={expense.date}>{expense.date}</time>
              : null}
            {showDate && expense.date && expense.time ? " · " : null}
            {expense.time && (
              <time dateTime={expense.time}>{expense.time.slice(0, 5)}</time>
            )}
          </span>
        )}
      </span>
    </>
  );
  return (
    <li className="ds-expense-row" data-expense-id={expense.id}>
      {onSelect
        ? (
          <button
            type="button"
            className="ds-expense-row__trigger"
            onClick={() => onSelect(expense.id)}
          >
            {content}
          </button>
        )
        : <div className="ds-expense-row__trigger">{content}</div>}
    </li>
  );
}
