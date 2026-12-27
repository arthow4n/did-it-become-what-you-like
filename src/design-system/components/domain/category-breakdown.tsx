import { Button, Heading, Inline, List, MoneyText } from "../primitives.tsx";

export type CategoryTotal = {
  id: string;
  name: string;
  color?: string;
  amount: string;
  currency: string;
};

export type CategoryBreakdownProps = {
  categories: CategoryTotal[];
  onSelect?: (id: string) => void;
  onViewAll?: () => void;
};

export function CategoryBreakdown(
  { categories, onSelect, onViewAll }: CategoryBreakdownProps,
) {
  return (
    <div className="ds-breakdown">
      <Inline justify="space-between">
        <Heading size="sm">By category</Heading>
        {onViewAll
          ? <Button variant="quiet" onPress={onViewAll}>View all</Button>
          : null}
      </Inline>
      <List label="Category totals">
        {categories.map((category) => (
          <li key={category.id + "-" + category.currency}>
            <button
              type="button"
              className="ds-breakdown__row"
              aria-label={category.name}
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
              <MoneyText
                amount={category.amount}
                currency={category.currency}
              />
            </button>
          </li>
        ))}
      </List>
    </div>
  );
}
