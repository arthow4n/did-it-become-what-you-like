import { moneySum } from "../money/index.ts";
import {
  type Category,
  type Expense,
  type PortableDataset,
  type ReceiptAdjustment,
  type ReceiptParent,
  type ReceiptPurchaseLine,
  UNCATEGORIZED_CATEGORY_ID,
} from "../schema/index.ts";
import { type McpActivityEntry, type McpInboxOperation } from "./types.ts";

export type McpIngestableRecord =
  | Expense
  | ReceiptParent
  | ReceiptPurchaseLine
  | ReceiptAdjustment;

export type McpIngestionPlan = {
  readonly recordsToPut: readonly {
    readonly key: string;
    readonly value: McpIngestableRecord;
  }[];
  readonly activityEntries: readonly McpActivityEntry[];
  readonly acknowledgeOpIds: readonly string[];
  readonly skippedWarnings: readonly string[];
};

function buildCategoryRedirectMap(
  dataset: PortableDataset,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const tombstone of dataset.tombstones) {
    if (tombstone.targetType !== "category") continue;
    map.set(
      tombstone.targetId,
      tombstone.replacementCategoryId ?? UNCATEGORIZED_CATEGORY_ID,
    );
  }
  return map;
}

function resolveCategoryId(
  originalId: string,
  categoriesById: ReadonlyMap<string, Category>,
  redirects: ReadonlyMap<string, string>,
): { readonly categoryId: string; readonly redirected: boolean } {
  if (categoriesById.has(originalId)) {
    return { categoryId: originalId, redirected: false };
  }
  let current = originalId;
  const visited = new Set<string>();
  while (!categoriesById.has(current)) {
    if (visited.has(current)) {
      return {
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        redirected: originalId !== UNCATEGORIZED_CATEGORY_ID,
      };
    }
    visited.add(current);
    const next = redirects.get(current);
    if (next === undefined) {
      return {
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        redirected: originalId !== UNCATEGORIZED_CATEGORY_ID,
      };
    }
    current = next;
  }
  return { categoryId: current, redirected: current !== originalId };
}

function summarizeReceiptCategory(
  purchaseLines: readonly ReceiptPurchaseLine[],
  adjustments: readonly ReceiptAdjustment[],
  categoriesById: ReadonlyMap<string, Category>,
): string {
  const distinctIds = new Set<string>([
    ...purchaseLines.map((line) => line.categoryId),
    ...adjustments.map((adjustment) => adjustment.categoryId),
  ]);
  if (distinctIds.size === 1) {
    const [onlyId] = [...distinctIds];
    return categoriesById.get(onlyId)?.name ?? "Uncategorized";
  }
  return `${distinctIds.size} categories`;
}

/**
 * Computes the atomic, idempotent plan for applying pending MCP inbox operations
 * onto the current local dataset without performing any I/O.
 */
export function planMcpInboxIngestion(
  dataset: PortableDataset,
  currentGeneration: number,
  ops: readonly McpInboxOperation[],
  syncedAt: string,
): McpIngestionPlan {
  const categoriesById = new Map(
    dataset.categories.map((category) => [category.id, category]),
  );
  const projectsById = new Map(
    dataset.projects.map((project) => [project.id, project]),
  );
  const redirects = buildCategoryRedirectMap(dataset);
  const tombstonedIds = new Set(
    dataset.tombstones.map((tombstone) => tombstone.targetId),
  );
  const existingIds = new Set<string>([
    ...dataset.projects.map((r) => r.id),
    ...dataset.categories.map((r) => r.id),
    ...dataset.expenses.map((r) => r.id),
    ...dataset.receipts.map((r) => r.id),
    ...dataset.receiptPurchaseLines.map((r) => r.id),
    ...dataset.receiptAdjustments.map((r) => r.id),
    ...dataset.devices.map((r) => r.id),
    ...dataset.tombstones.map((r) => r.id),
    ...dataset.retirementMarkers.map((r) => r.id),
    ...dataset.revisions.map((r) => r.id),
    dataset.settings.id,
  ]);

  const recordsToPut: { key: string; value: McpIngestableRecord }[] = [];
  const activityEntries: McpActivityEntry[] = [];
  const acknowledgeOpIds: string[] = [];
  const skippedWarnings: string[] = [];

  const ordered = [...ops].sort((left, right) =>
    left.createdAt < right.createdAt
      ? -1
      : left.createdAt > right.createdAt
      ? 1
      : left.opId < right.opId
      ? -1
      : left.opId > right.opId
      ? 1
      : 0
  );

  for (const op of ordered) {
    if (op.generation < currentGeneration) {
      acknowledgeOpIds.push(op.opId);
      continue;
    }

    if (op.opType === "add_expense") {
      const expense = op.expense;
      if (existingIds.has(expense.id) || tombstonedIds.has(expense.id)) {
        acknowledgeOpIds.push(op.opId);
        continue;
      }
      const project = projectsById.get(expense.projectId);
      if (project === undefined) {
        acknowledgeOpIds.push(op.opId);
        const label = expense.merchant ??
          (expense.description || "AI expense");
        skippedWarnings.push(
          `Skipped AI expense "${label}" (${expense.date}) because its project was deleted.`,
        );
        continue;
      }
      const resolvedCategory = resolveCategoryId(
        expense.categoryId,
        categoriesById,
        redirects,
      );
      const normalizedExpense: Expense = {
        ...expense,
        categoryId: resolvedCategory.categoryId,
      };
      existingIds.add(normalizedExpense.id);
      recordsToPut.push({
        key: normalizedExpense.id,
        value: normalizedExpense,
      });
      const categoryName =
        categoriesById.get(normalizedExpense.categoryId)?.name ??
          "Uncategorized";
      activityEntries.push({
        opId: op.opId,
        kind: "expense",
        recordId: normalizedExpense.id,
        projectId: project.id,
        projectName: project.name,
        date: normalizedExpense.date,
        ...(normalizedExpense.time === undefined
          ? {}
          : { time: normalizedExpense.time }),
        ...(normalizedExpense.merchant === undefined
          ? {}
          : { merchant: normalizedExpense.merchant }),
        description: normalizedExpense.description,
        amount: normalizedExpense.amount,
        currency: normalizedExpense.currency,
        categoryName,
        ...(resolvedCategory.redirected ? { categoryRedirected: true } : {}),
        addedAt: op.createdAt,
        syncedAt,
        read: false,
      });
      acknowledgeOpIds.push(op.opId);
      continue;
    }

    // add_receipt
    const opIds = [
      op.receipt.id,
      ...op.purchaseLines.map((line) => line.id),
      ...op.adjustments.map((adjustment) => adjustment.id),
    ];
    if (
      existingIds.has(op.receipt.id) ||
      tombstonedIds.has(op.receipt.id) ||
      opIds.some((id) => existingIds.has(id) || tombstonedIds.has(id))
    ) {
      acknowledgeOpIds.push(op.opId);
      continue;
    }
    const project = projectsById.get(op.receipt.projectId);
    if (project === undefined) {
      acknowledgeOpIds.push(op.opId);
      const label = op.receipt.merchant ?? "AI receipt";
      skippedWarnings.push(
        `Skipped AI receipt "${label}" (${op.receipt.date}) because its project was deleted.`,
      );
      continue;
    }

    let categoryRedirected = false;
    const normalizedPurchaseLines: ReceiptPurchaseLine[] = op.purchaseLines.map(
      (line) => {
        const resolved = resolveCategoryId(
          line.categoryId,
          categoriesById,
          redirects,
        );
        if (resolved.redirected) categoryRedirected = true;
        return { ...line, categoryId: resolved.categoryId };
      },
    );
    const normalizedAdjustments: ReceiptAdjustment[] = op.adjustments.map(
      (adjustment) => {
        const resolved = resolveCategoryId(
          adjustment.categoryId,
          categoriesById,
          redirects,
        );
        if (resolved.redirected) categoryRedirected = true;
        return { ...adjustment, categoryId: resolved.categoryId };
      },
    );

    existingIds.add(op.receipt.id);
    recordsToPut.push({ key: op.receipt.id, value: op.receipt });
    for (const line of normalizedPurchaseLines) {
      existingIds.add(line.id);
      recordsToPut.push({ key: line.id, value: line });
    }
    for (const adjustment of normalizedAdjustments) {
      existingIds.add(adjustment.id);
      recordsToPut.push({ key: adjustment.id, value: adjustment });
    }

    const total = moneySum([
      ...normalizedPurchaseLines.map((line) => line.lineTotal),
      ...normalizedAdjustments.map((adjustment) => adjustment.amount),
    ]);
    const lineCount = normalizedPurchaseLines.length +
      normalizedAdjustments.length;
    const categoryName = summarizeReceiptCategory(
      normalizedPurchaseLines,
      normalizedAdjustments,
      categoriesById,
    );

    activityEntries.push({
      opId: op.opId,
      kind: "receipt",
      recordId: op.receipt.id,
      projectId: project.id,
      projectName: project.name,
      date: op.receipt.date,
      ...(op.receipt.time === undefined ? {} : { time: op.receipt.time }),
      ...(op.receipt.merchant === undefined
        ? {}
        : { merchant: op.receipt.merchant }),
      description: normalizedPurchaseLines[0]?.description ?? "",
      amount: total,
      currency: op.receipt.currency,
      categoryName,
      lineCount,
      ...(categoryRedirected ? { categoryRedirected: true } : {}),
      addedAt: op.createdAt,
      syncedAt,
      read: false,
    });
    acknowledgeOpIds.push(op.opId);
  }

  return {
    recordsToPut,
    activityEntries,
    acknowledgeOpIds,
    skippedWarnings,
  };
}
