import type { McpActivityEntry } from "../../domain/mcp/index.ts";
import type { ProjectCategoryState } from "../../domain/organization.ts";

// The activity log records what arrived. Review and edit the latest ledger
// values, keeping the original label only when the record has been deleted.
export function currentActivity(
  entries: readonly McpActivityEntry[],
  ledger?: ProjectCategoryState,
): readonly McpActivityEntry[] {
  if (!ledger || entries.length === 0) return entries;
  const projects = new Map(ledger.projects.map((p) => [p.id, p.name]));
  const categories = new Map(ledger.categories.map((c) => [c.id, c.name]));
  const expenses = new Map(ledger.expenses.map((e) => [e.id, e]));
  const receipts = new Map(ledger.receipts.map((r) => [r.id, r]));
  const lineCounts = new Map<string, number>();
  for (const line of ledger.receiptPurchaseLines) {
    lineCounts.set(line.receiptId, (lineCounts.get(line.receiptId) ?? 0) + 1);
  }
  for (const line of ledger.receiptAdjustments) {
    lineCounts.set(line.receiptId, (lineCounts.get(line.receiptId) ?? 0) + 1);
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
    return "printedTotal" in record
      ? {
        ...current,
        amount: record.printedTotal,
        lineCount: lineCounts.get(record.id) ?? entry.lineCount,
        description: "",
      }
      : {
        ...current,
        amount: record.amount,
        description: record.description,
        categoryName: categories.get(record.categoryId) ?? entry.categoryName,
      };
  });
}
