import { useId } from "react";
import { Button, Heading, Inline, List, MoneyText } from "../primitives.tsx";

export type CategoryTotal = {
  id: string;
  name: string;
  color?: string;
  amount: string;
  currency: string;
  /** Optional magnitude relative to the largest category in this currency. */
  weight?: number;
};

export type CategoryBreakdownProps = {
  categories: CategoryTotal[];
  currencyLabel?: string;
  onSelect?: (id: string) => void;
  onViewAll?: () => void;
};

export function CategoryBreakdown(
  { categories, currencyLabel, onSelect, onViewAll }: CategoryBreakdownProps,
) {
  const id = useId();
  return (
    <div className="ds-breakdown">
      <Inline justify="space-between">
        <Heading size="sm">
          {currencyLabel && `${currencyLabel} · `}By category
        </Heading>
        {onViewAll
          ? <Button variant="quiet" onPress={onViewAll}>View all</Button>
          : null}
      </Inline>
      <List
        label={currencyLabel
          ? `${currencyLabel} category totals`
          : "Category totals"}
      >
        {categories.map((category, index) => (
          <li key={category.id + "-" + category.currency}>
            <button
              type="button"
              className="ds-breakdown__row"
              aria-label={category.name}
              aria-describedby={`${id}-${index}`}
              disabled={!onSelect}
              onClick={() =>
                onSelect?.(category.id)}
            >
              <span>
                {category.color && (
                  <span
                    className="ds-category-swatch"
                    style={{ backgroundColor: category.color }}
                  />
                )}
                {category.name}
              </span>
              <span id={`${id}-${index}`} className="ds-breakdown__value">
                <MoneyText
                  amount={category.amount}
                  currency={category.currency}
                />
              </span>
              {category.weight !== undefined &&
                (
                  <span aria-hidden="true" className="ds-breakdown__track">
                    <span
                      style={{
                        width: `${category.weight * 100}%`,
                        backgroundColor: category.color,
                      }}
                    />
                  </span>
                )}
            </button>
          </li>
        ))}
      </List>
    </div>
  );
}
