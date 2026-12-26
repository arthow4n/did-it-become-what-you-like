import { expect, test } from "vitest";
import { buildProductIdentifier } from "../barcodes/index.ts";
import {
  CURRENT_SCHEMA_VERSION,
  DATASET_FORMAT,
  type PortableDataset,
  UNCATEGORIZED_CATEGORY_ID,
} from "../schema/index.ts";
import {
  buildMcpSnapshot,
  type McpInboxOperation,
  McpInboxOperationSchema,
  mcpSnapshotContentFingerprint,
  overlayInboxOnSnapshot,
  parseMcpSnapshot,
  planMcpInboxIngestion,
} from "./index.ts";

function makeDataset(
  overrides: Partial<PortableDataset> = {},
): PortableDataset {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    format: DATASET_FORMAT,
    projects: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "project",
        id: "proj-sweden",
        name: "Sweden",
        defaultCurrency: "SEK",
        archived: false,
      },
    ],
    categories: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      },
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "category",
        id: "cat-food",
        name: "Food",
        sortOrder: 1,
        archived: false,
        system: false,
      },
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "category",
        id: "cat-coffee",
        name: "Coffee",
        sortOrder: 2,
        archived: false,
        system: false,
      },
    ],
    expenses: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "expense",
        id: "exp-existing",
        projectId: "proj-sweden",
        categoryId: "cat-food",
        date: "2026-12-01",
        amount: "-50",
        currency: "SEK",
        merchant: "ICA",
        description: "Bread",
        source: "manual",
      },
    ],
    receipts: [],
    receiptPurchaseLines: [],
    receiptAdjustments: [],
    barcodeObservations: [],
    barcodeAssociations: [],
    productIdentifiers: [],
    products: [],
    devices: [],
    tombstones: [],
    retirementMarkers: [],
    revisions: [],
    settings: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "portable-settings",
      id: "settings-portable",
      expenseDayBoundary: "03:00",
    },
    ...overrides,
  };
}

function makeExpenseOp(
  overrides: Partial<Extract<McpInboxOperation, { opType: "add_expense" }>> =
    {},
): McpInboxOperation {
  return {
    opId: "mcp-op-1",
    generation: 2,
    opType: "add_expense",
    createdAt: "2026-12-10T10:00:00.000Z",
    expense: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "expense",
      id: "exp-ai-1",
      projectId: "proj-sweden",
      categoryId: "cat-coffee",
      date: "2026-12-10",
      time: "09:15",
      amount: "-45.5",
      currency: "SEK",
      merchant: "Drop Coffee",
      description: "Latte",
      source: "manual",
    },
    ...overrides,
  };
}

function makeReceiptOp(
  overrides: Partial<Extract<McpInboxOperation, { opType: "add_receipt" }>> =
    {},
): McpInboxOperation {
  return {
    opId: "mcp-op-2",
    generation: 2,
    opType: "add_receipt",
    createdAt: "2026-12-10T11:00:00.000Z",
    receipt: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "receipt",
      id: "receipt-ai-1",
      projectId: "proj-sweden",
      date: "2026-12-10",
      time: "10:45",
      merchant: "ICA Maxi",
      currency: "SEK",
      printedTotal: "-102",
    },
    purchaseLines: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt-purchase-line",
        id: "line-ai-1",
        receiptId: "receipt-ai-1",
        projectId: "proj-sweden",
        categoryId: "cat-food",
        description: "Oat milk",
        quantity: "2",
        unitPrice: "-25",
        lineTotal: "-50",
      },
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt-purchase-line",
        id: "line-ai-2",
        receiptId: "receipt-ai-1",
        projectId: "proj-sweden",
        categoryId: "cat-coffee",
        description: "Beans",
        lineTotal: "-60",
      },
    ],
    adjustments: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt-adjustment",
        id: "adj-ai-1",
        receiptId: "receipt-ai-1",
        projectId: "proj-sweden",
        categoryId: "cat-food",
        description: "Member discount",
        amount: "10",
        lineId: "line-ai-1",
      },
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt-adjustment",
        id: "adj-ai-2",
        receiptId: "receipt-ai-1",
        projectId: "proj-sweden",
        categoryId: "cat-food",
        description: "Pant deposit",
        amount: "-2",
      },
    ],
    ...overrides,
  };
}

test("buildMcpSnapshot strips causal metadata and keeps content fingerprint independent of exportedAt", () => {
  const dataset = makeDataset({
    devices: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "device",
        id: "dev-1",
        createdAt: "2026-12-01T00:00:00.000Z",
        lastSeenAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    tombstones: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "tombstone",
        id: "tomb-1",
        targetType: "expense",
        targetId: "exp-deleted",
        deletedAt: "2026-12-01T00:00:00.000Z",
        deletedBy: "dev-1",
      },
    ],
  });

  const first = buildMcpSnapshot(dataset, 2, "2026-12-10T10:00:00.000Z");
  const second = buildMcpSnapshot(dataset, 2, "2026-12-10T12:00:00.000Z");
  const parsed = parseMcpSnapshot(JSON.stringify(first));

  expect(parsed).toEqual(first);
  expect("devices" in parsed).toBe(false);
  expect("tombstones" in parsed).toBe(false);
  expect(mcpSnapshotContentFingerprint(first)).toBe(
    mcpSnapshotContentFingerprint(second),
  );

  const bumped = buildMcpSnapshot(dataset, 3, "2026-12-10T12:00:00.000Z");
  expect(mcpSnapshotContentFingerprint(bumped)).not.toBe(
    mcpSnapshotContentFingerprint(first),
  );
});

test("overlayInboxOnSnapshot provides read-after-write and skips already-synced or stale ops", () => {
  const snapshot = buildMcpSnapshot(
    makeDataset(),
    2,
    "2026-12-10T09:00:00.000Z",
  );
  const existingExpenseOp = makeExpenseOp({
    opId: "mcp-op-existing",
    expense: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "expense",
      id: "exp-existing",
      projectId: "proj-sweden",
      categoryId: "cat-food",
      date: "2026-12-01",
      amount: "-50",
      currency: "SEK",
      merchant: "ICA",
      description: "Bread",
      source: "manual",
    },
  });
  const staleOp = makeExpenseOp({
    opId: "mcp-op-stale",
    generation: 1,
    expense: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "expense",
      id: "exp-stale",
      projectId: "proj-sweden",
      categoryId: "cat-food",
      date: "2026-12-01",
      amount: "-10",
      currency: "SEK",
      description: "Old",
      source: "manual",
    },
  });
  const pendingExpense = makeExpenseOp();
  const pendingReceipt = makeReceiptOp();

  const overlaid = overlayInboxOnSnapshot(snapshot, [
    staleOp,
    existingExpenseOp,
    pendingReceipt,
    pendingExpense,
  ]);

  expect(overlaid.pendingOps.map((op) => op.opId)).toEqual([
    "mcp-op-1",
    "mcp-op-2",
  ]);
  expect(overlaid.pendingExpenseIds.has("exp-ai-1")).toBe(true);
  expect(overlaid.pendingExpenseIds.has("exp-existing")).toBe(false);
  expect(overlaid.pendingExpenseIds.has("exp-stale")).toBe(false);
  expect(overlaid.pendingReceiptIds.has("receipt-ai-1")).toBe(true);
  expect(overlaid.source.expenses).toHaveLength(2);
  expect(overlaid.source.receipts).toHaveLength(1);
  expect(overlaid.source.receiptPurchaseLines).toHaveLength(2);
  expect(overlaid.source.receiptAdjustments).toHaveLength(2);
});

test("planMcpInboxIngestion handles expense and multi-line receipt ingestion with computed totals", () => {
  const dataset = makeDataset();
  const plan = planMcpInboxIngestion(
    dataset,
    2,
    [makeReceiptOp(), makeExpenseOp()],
    "2026-12-10T12:00:00.000Z",
  );

  expect(plan.skippedWarnings).toEqual([]);
  expect(plan.acknowledgeOpIds).toEqual(["mcp-op-1", "mcp-op-2"]);
  expect(plan.recordsToPut.map((item) => item.key)).toEqual([
    "exp-ai-1",
    "receipt-ai-1",
    "line-ai-1",
    "line-ai-2",
    "adj-ai-1",
    "adj-ai-2",
  ]);
  expect(plan.activityEntries).toEqual([
    {
      opId: "mcp-op-1",
      kind: "expense",
      recordId: "exp-ai-1",
      projectId: "proj-sweden",
      projectName: "Sweden",
      date: "2026-12-10",
      time: "09:15",
      merchant: "Drop Coffee",
      description: "Latte",
      amount: "-45.5",
      currency: "SEK",
      categoryName: "Coffee",
      addedAt: "2026-12-10T10:00:00.000Z",
      syncedAt: "2026-12-10T12:00:00.000Z",
      read: false,
    },
    {
      opId: "mcp-op-2",
      kind: "receipt",
      recordId: "receipt-ai-1",
      projectId: "proj-sweden",
      projectName: "Sweden",
      date: "2026-12-10",
      time: "10:45",
      merchant: "ICA Maxi",
      description: "Oat milk",
      amount: "-102",
      currency: "SEK",
      categoryName: "2 categories",
      lineCount: 4,
      addedAt: "2026-12-10T11:00:00.000Z",
      syncedAt: "2026-12-10T12:00:00.000Z",
      read: false,
    },
  ]);
});

test("planMcpInboxIngestion deduplicates existing and tombstoned records and drops stale generations", () => {
  const dataset = makeDataset({
    tombstones: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "tombstone",
        id: "tomb-exp-deleted",
        targetType: "expense",
        targetId: "exp-ai-1",
        deletedAt: "2026-12-10T11:30:00.000Z",
        deletedBy: "dev-1",
      },
    ],
  });

  const duplicateReceipt = makeReceiptOp({ opId: "mcp-op-2-dup" });
  const staleOp = makeExpenseOp({ opId: "mcp-op-stale", generation: 1 });
  const existingOp = makeExpenseOp({
    opId: "mcp-op-existing",
    expense: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "expense",
      id: "exp-existing",
      projectId: "proj-sweden",
      categoryId: "cat-food",
      date: "2026-12-01",
      amount: "-50",
      currency: "SEK",
      description: "Bread",
      source: "manual",
    },
  });

  const plan = planMcpInboxIngestion(
    dataset,
    2,
    [makeExpenseOp(), makeReceiptOp(), duplicateReceipt, staleOp, existingOp],
    "2026-12-10T12:00:00.000Z",
  );

  expect(plan.acknowledgeOpIds).toEqual([
    "mcp-op-1",
    "mcp-op-existing",
    "mcp-op-stale",
    "mcp-op-2",
    "mcp-op-2-dup",
  ]);
  expect(plan.activityEntries.map((entry) => entry.opId)).toEqual(["mcp-op-2"]);
  expect(plan.recordsToPut.map((item) => item.key)).toEqual([
    "receipt-ai-1",
    "line-ai-1",
    "line-ai-2",
    "adj-ai-1",
    "adj-ai-2",
  ]);
});

test("planMcpInboxIngestion redirects deleted categories via tombstone chains and cycles fallback to Uncategorized", () => {
  const dataset = makeDataset({
    tombstones: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "tombstone",
        id: "tomb-cat-a",
        targetType: "category",
        targetId: "cat-deleted-a",
        replacementCategoryId: "cat-deleted-b",
        deletedAt: "2026-12-10T09:00:00.000Z",
        deletedBy: "dev-1",
      },
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "tombstone",
        id: "tomb-cat-b",
        targetType: "category",
        targetId: "cat-deleted-b",
        replacementCategoryId: "cat-food",
        deletedAt: "2026-12-10T09:01:00.000Z",
        deletedBy: "dev-1",
      },
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "tombstone",
        id: "tomb-cycle-1",
        targetType: "category",
        targetId: "cat-cycle-1",
        replacementCategoryId: "cat-cycle-2",
        deletedAt: "2026-12-10T09:02:00.000Z",
        deletedBy: "dev-1",
      },
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "tombstone",
        id: "tomb-cycle-2",
        targetType: "category",
        targetId: "cat-cycle-2",
        replacementCategoryId: "cat-cycle-1",
        deletedAt: "2026-12-10T09:03:00.000Z",
        deletedBy: "dev-1",
      },
    ],
  });

  const chainedOp = makeExpenseOp({
    opId: "mcp-op-chained",
    expense: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "expense",
      id: "exp-chained",
      projectId: "proj-sweden",
      categoryId: "cat-deleted-a",
      date: "2026-12-10",
      amount: "-30",
      currency: "SEK",
      description: "Snack",
      source: "manual",
    },
  });
  const cycleOp = makeExpenseOp({
    opId: "mcp-op-cycle",
    createdAt: "2026-12-10T10:05:00.000Z",
    expense: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "expense",
      id: "exp-cycle",
      projectId: "proj-sweden",
      categoryId: "cat-cycle-1",
      date: "2026-12-10",
      amount: "-20",
      currency: "SEK",
      description: "Other",
      source: "manual",
    },
  });

  const plan = planMcpInboxIngestion(
    dataset,
    2,
    [chainedOp, cycleOp],
    "2026-12-10T12:00:00.000Z",
  );

  expect(plan.recordsToPut[0]?.value).toMatchObject({
    id: "exp-chained",
    categoryId: "cat-food",
  });
  expect(plan.activityEntries[0]).toMatchObject({
    recordId: "exp-chained",
    categoryName: "Food",
    categoryRedirected: true,
  });
  expect(plan.recordsToPut[1]?.value).toMatchObject({
    id: "exp-cycle",
    categoryId: UNCATEGORIZED_CATEGORY_ID,
  });
  expect(plan.activityEntries[1]).toMatchObject({
    recordId: "exp-cycle",
    categoryName: "Uncategorized",
    categoryRedirected: true,
  });
});

test("planMcpInboxIngestion skips operations referencing a deleted project with a warning", () => {
  const dataset = makeDataset();
  const deletedProjectOp = makeExpenseOp({
    opId: "mcp-op-missing-proj",
    expense: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "expense",
      id: "exp-missing-proj",
      projectId: "proj-gone",
      categoryId: "cat-food",
      date: "2026-12-10",
      amount: "-80",
      currency: "SEK",
      merchant: "Ghost Cafe",
      description: "Lunch",
      source: "manual",
    },
  });

  const plan = planMcpInboxIngestion(
    dataset,
    2,
    [deletedProjectOp],
    "2026-12-10T12:00:00.000Z",
  );

  expect(plan.recordsToPut).toEqual([]);
  expect(plan.activityEntries).toEqual([]);
  expect(plan.acknowledgeOpIds).toEqual(["mcp-op-missing-proj"]);
  expect(plan.skippedWarnings).toEqual([
    "Skipped AI expense \"Ghost Cafe\" (2026-12-10) because its project was deleted.",
  ]);
});

test("barcode observations, identifiers, and associations survive inbox ingestion and the next synced MCP snapshot", () => {
  const dataset = makeDataset();
  const expense = makeExpenseOp();
  const receipt = makeReceiptOp();
  if (expense.opType !== "add_expense" || receipt.opType !== "add_receipt") {
    throw new Error("Unexpected fixture operation");
  }

  const upcIdent = buildProductIdentifier({
    rawValue: "036000291452",
    symbology: "upc_a",
  });
  const eanIdent = buildProductIdentifier({
    rawValue: "0036000291452",
    symbology: "ean_13",
  });
  expect(upcIdent.id).toBe(eanIdent.id);

  const receiptIdent = buildProductIdentifier({
    rawValue: "4006381333931",
    symbology: "ean_13",
  });
  const opaqueIdent = buildProductIdentifier({
    rawValue: "0012345",
    symbology: "unknown",
  });

  const operations = [
    McpInboxOperationSchema.parse({
      ...expense,
      identifiers: [upcIdent],
      observations: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-observation",
          id: "bobs-exp-1",
          projectId: expense.expense.projectId,
          ownerType: "expense",
          ownerId: expense.expense.id,
          rawValue: "036000291452",
          symbology: "upc_a",
          identifierId: upcIdent.id,
          captureOrigin: "mcp",
          capturedAt: "2026-12-10T10:00:00.000Z",
        },
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-observation",
          id: "bobs-exp-2",
          projectId: expense.expense.projectId,
          ownerType: "expense",
          ownerId: expense.expense.id,
          rawValue: "0036000291452",
          symbology: "ean_13",
          identifierId: eanIdent.id,
          captureOrigin: "mcp",
          capturedAt: "2026-12-10T10:00:01.000Z",
        },
      ],
    }),
    McpInboxOperationSchema.parse({
      ...receipt,
      identifiers: [receiptIdent, opaqueIdent],
      observations: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-observation",
          id: "bobs-rec-1",
          projectId: receipt.receipt.projectId,
          ownerType: "receipt",
          ownerId: receipt.receipt.id,
          rawValue: "4006381333931",
          symbology: "ean_13",
          identifierId: receiptIdent.id,
          captureOrigin: "mcp",
          capturedAt: "2026-12-10T10:05:00.000Z",
        },
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-observation",
          id: "bobs-rec-2",
          projectId: receipt.receipt.projectId,
          ownerType: "receipt",
          ownerId: receipt.receipt.id,
          rawValue: "0012345",
          symbology: "unknown",
          identifierId: opaqueIdent.id,
          captureOrigin: "mcp",
          capturedAt: "2026-12-10T10:05:01.000Z",
        },
      ],
      associations: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-association",
          id: "bass-rec-1",
          projectId: receipt.receipt.projectId,
          receiptId: receipt.receipt.id,
          observationId: "bobs-rec-2",
          targetType: "receipt-purchase-line",
          targetId: receipt.purchaseLines[0]!.id,
          relationshipType: "exact_item",
          origin: "mcp",
          verificationStatus: "inferred",
          createdAt: "2026-12-10T10:05:01.000Z",
          updatedAt: "2026-12-10T10:05:01.000Z",
        },
      ],
    }),
  ];

  const ingested = planMcpInboxIngestion(
    dataset,
    2,
    operations,
    "2026-12-10T12:00:00.000Z",
  );
  for (const { value } of ingested.recordsToPut) {
    switch (value.type) {
      case "expense":
        if ("source" in value) dataset.expenses.push(value);
        break;
      case "receipt":
        if ("printedTotal" in value) dataset.receipts.push(value);
        break;
      case "receipt-purchase-line":
        if ("lineTotal" in value) dataset.receiptPurchaseLines.push(value);
        break;
      case "receipt-adjustment":
        if ("receiptId" in value && "amount" in value && !("source" in value)) {
          dataset.receiptAdjustments.push(value);
        }
        break;
      case "barcode-observation":
        if ("ownerType" in value) dataset.barcodeObservations.push(value);
        break;
      case "barcode-association":
        if ("observationId" in value) dataset.barcodeAssociations.push(value);
        break;
      case "product-identifier":
        if ("normalizedValue" in value) dataset.productIdentifiers.push(value);
        break;
      case "product":
        if ("fieldMeta" in value) dataset.products.push(value);
        break;
    }
  }

  const snapshot = buildMcpSnapshot(dataset, 2, "2026-12-10T12:00:00.000Z");
  expect(snapshot.barcodeObservations.map((o) => o.rawValue)).toEqual([
    "036000291452",
    "0036000291452",
    "4006381333931",
    "0012345",
  ]);
  expect(snapshot.productIdentifiers.map((i) => i.id).sort()).toEqual(
    [upcIdent.id, receiptIdent.id, opaqueIdent.id].sort(),
  );
  expect(snapshot.barcodeAssociations).toHaveLength(1);
  expect(snapshot.barcodeAssociations[0]?.targetId).toBe(
    receipt.purchaseLines[0]!.id,
  );
  expect(overlayInboxOnSnapshot(snapshot, operations).pendingOps).toEqual([]);
});
