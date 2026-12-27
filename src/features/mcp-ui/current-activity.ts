import { moneySum, receiptLineAmount } from "../../domain/index.ts";
import type { McpActivityEntry } from "../../domain/mcp/index.ts";
import type { ProjectCategoryState } from "../../domain/organization.ts";

export type CurrentActivityEntry = McpActivityEntry & {
  readonly adjustmentCount?: number;
  readonly differentPrintedTotal?: string;
};

// The activity log records what arrived. Review and edit the latest ledger
// values, keeping the original label only when the record has been deleted.
export function currentActivity(
  entries: readonly McpActivityEntry[],
  ledger?: ProjectCategoryState,
): readonly CurrentActivityEntry[] {
  if (!ledger || entries.length === 0) return entries;
  const projects = new Map(ledger.projects.map((p) => [p.id, p.name]));
  const categories = new Map(ledger.categories.map((c) => [c.id, c.name]));
  const expenses = new Map(ledger.expenses.map((e) => [e.id, e]));
  const receipts = new Map(ledger.receipts.map((r) => [r.id, r]));
  // The ledger counts items and signed adjustments. The printed total is
  // a reference for reconciliation and can legitimately differ after edits.
  const totals = new Map(
    entries.filter((entry) => entry.kind === "receipt")
      .map((
        entry,
      ) => [entry.recordId, { amounts: [] as string[], adjustments: 0 }]),
  );
  for (
    const lines of [ledger.receiptPurchaseLines, ledger.receiptAdjustments]
  ) {
    for (const line of lines) {
      const total = totals.get(line.receiptId);
      if (!total) continue;
      total.amounts.push(receiptLineAmount(line));
      if (line.type === "receipt-adjustment") total.adjustments++;
    }
  }
  return entries.map((entry) => {
    const record = entry.kind === "receipt"
      ? receipts.get(entry.recordId)
      : expenses.get(entry.recordId);
    if (!record) return entry;
    const { projectId, merchant, date, time, currency } = record;
    const current = {
      ...entry,
      merchant,
      projectId,
      projectName: projects.get(projectId) ?? entry.projectName,
      date,
      time,
      currency,
    };
    if ("printedTotal" in record) {
      const lines = totals.get(record.id);
      if (!lines?.amounts.length) return current;
      const amount = moneySum(lines.amounts);
      return {
        ...current,
        amount,
        lineCount: lines.amounts.length,
        adjustmentCount: lines.adjustments,
        differentPrintedTotal: amount !== record.printedTotal
          ? record.printedTotal
          : undefined,
        description: "",
      };
    }
    return {
      ...current,
      amount: record.amount,
      description: record.description,
      categoryName: categories.get(record.categoryId) ?? entry.categoryName,
    };
  });
}
