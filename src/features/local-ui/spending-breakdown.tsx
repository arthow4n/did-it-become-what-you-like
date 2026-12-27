import { moneyCompare, moneyDivide } from "../../domain/index.ts";
import type {
  CategoryBreakdownEntry,
  ExpenseQueryResult,
} from "../../domain/queries/index.ts";
import { CategoryBreakdown, MoneySummary } from "../../design-system/index.ts";

// Rank and scale bars within a single currency. Only the decorative bar
// width is approximate. All visible totals come from the ledger query.
function byMagnitude(
  rows: readonly CategoryBreakdownEntry[],
  colors: ReadonlyMap<string, { color?: string }>,
) {
  const ranked = rows.map((row) => ({
    row,
    magnitude: row.net.replace(/^-/, ""),
  }))
    .sort((a, b) => moneyCompare(b.magnitude, a.magnitude));
  const largest = ranked[0]?.magnitude;
  return ranked.map(({ row, magnitude }) => ({
    id: row.categoryId,
    name: row.categoryName,
    color: colors.get(row.categoryId)?.color,
    amount: row.net,
    currency: row.currency,
    weight: ranked.length > 1 && largest !== "0"
      ? Number(moneyDivide(magnitude, largest))
      : undefined,
  }));
}

export function SpendingBreakdown(
  { result, categoryById, onSelect, onViewAll }: {
    result: Pick<ExpenseQueryResult, "totals" | "categoryBreakdown">;
    categoryById: ReadonlyMap<string, { color?: string }>;
    onSelect: (categoryId: string, currency?: string) => void;
    onViewAll?: () => void;
  },
) {
  const multiple = result.totals.length > 1;
  return result.totals.map((total) => {
    const { currency } = total;
    const categories = byMagnitude(
      result.categoryBreakdown.filter((row) => row.currency === currency),
      categoryById,
    );
    return (
      <div key={currency} className="local-ui-spending__currency">
        <MoneySummary
          label={`${currency} cash flow`}
          items={[
            { label: "Outflows", amount: total.outflow, currency },
            { label: "Money back", amount: total.moneyBack, currency },
          ]}
        />
        <CategoryBreakdown
          categories={categories}
          currencyLabel={multiple ? currency : undefined}
          onSelect={(id) => onSelect(id, multiple ? currency : undefined)}
          onViewAll={onViewAll}
        />
      </div>
    );
  });
}
