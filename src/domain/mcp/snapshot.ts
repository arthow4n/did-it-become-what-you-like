import type { ExpenseQuerySource } from "../queries/types.ts";
import type {
  Expense,
  PortableDataset,
  Project,
  ReceiptAdjustment,
  ReceiptParent,
  ReceiptPurchaseLine,
} from "../schema/index.ts";
import {
  MCP_SNAPSHOT_SCHEMA_VERSION,
  type McpInboxOperation,
  type McpSnapshot,
  McpSnapshotSchema,
} from "./types.ts";

function sortById<T extends { readonly id: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0
  );
}

export function buildMcpSnapshot(
  dataset: PortableDataset,
  generation: number,
  exportedAt: string,
): McpSnapshot {
  return McpSnapshotSchema.parse({
    schemaVersion: MCP_SNAPSHOT_SCHEMA_VERSION,
    type: "mcp-read-snapshot",
    generation,
    exportedAt,
    projects: sortById(dataset.projects),
    categories: sortById(dataset.categories),
    expenses: sortById(dataset.expenses),
    receipts: sortById(dataset.receipts),
    receiptPurchaseLines: sortById(dataset.receiptPurchaseLines),
    receiptAdjustments: sortById(dataset.receiptAdjustments),
    settings: dataset.settings,
  });
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${
      entries.map(([key, entryValue]) =>
        `${JSON.stringify(key)}:${stableStringify(entryValue)}`
      ).join(",")
    }}`;
  }
  return JSON.stringify(value);
}

/** Deterministic fingerprint of snapshot contents, excluding exportedAt. */
export function mcpSnapshotContentFingerprint(snapshot: McpSnapshot): string {
  return stableStringify({
    schemaVersion: snapshot.schemaVersion,
    type: snapshot.type,
    generation: snapshot.generation,
    projects: sortById(snapshot.projects),
    categories: sortById(snapshot.categories),
    expenses: sortById(snapshot.expenses),
    receipts: sortById(snapshot.receipts),
    receiptPurchaseLines: sortById(snapshot.receiptPurchaseLines),
    receiptAdjustments: sortById(snapshot.receiptAdjustments),
    settings: snapshot.settings,
  });
}

export function parseMcpSnapshot(body: string): McpSnapshot {
  const parsed = JSON.parse(body) as unknown;
  return McpSnapshotSchema.parse(parsed);
}

export type McpOverlayResult = {
  readonly source: ExpenseQuerySource;
  readonly projects: readonly Project[];
  readonly pendingExpenseIds: ReadonlySet<string>;
  readonly pendingReceiptIds: ReadonlySet<string>;
  readonly pendingOps: readonly McpInboxOperation[];
};

/**
 * Overlays unmerged inbox operations for the current (or newer) generation
 * onto the flat Drive read snapshot so AI clients have immediate read-after-write
 * consistency before the PWA runs its next sync.
 */
export function overlayInboxOnSnapshot(
  snapshot: McpSnapshot,
  ops: readonly McpInboxOperation[],
): McpOverlayResult {
  const expenses: Expense[] = [...snapshot.expenses];
  const receipts: ReceiptParent[] = [...snapshot.receipts];
  const receiptPurchaseLines: ReceiptPurchaseLine[] = [
    ...snapshot.receiptPurchaseLines,
  ];
  const receiptAdjustments: ReceiptAdjustment[] = [
    ...snapshot.receiptAdjustments,
  ];

  const existingExpenseIds = new Set(expenses.map((expense) => expense.id));
  const existingReceiptIds = new Set(receipts.map((receipt) => receipt.id));
  const pendingExpenseIds = new Set<string>();
  const pendingReceiptIds = new Set<string>();
  const pendingOps: McpInboxOperation[] = [];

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
    if (op.generation < snapshot.generation) continue;

    if (op.opType === "add_expense") {
      if (existingExpenseIds.has(op.expense.id)) continue;
      existingExpenseIds.add(op.expense.id);
      pendingExpenseIds.add(op.expense.id);
      expenses.push(op.expense);
      pendingOps.push(op);
    } else {
      if (existingReceiptIds.has(op.receipt.id)) continue;
      existingReceiptIds.add(op.receipt.id);
      pendingReceiptIds.add(op.receipt.id);
      receipts.push(op.receipt);
      receiptPurchaseLines.push(...op.purchaseLines);
      receiptAdjustments.push(...op.adjustments);
      pendingOps.push(op);
    }
  }

  return {
    source: {
      expenses,
      receipts,
      receiptPurchaseLines,
      receiptAdjustments,
      categories: snapshot.categories,
      settings: snapshot.settings,
    },
    projects: snapshot.projects,
    pendingExpenseIds,
    pendingReceiptIds,
    pendingOps,
  };
}
