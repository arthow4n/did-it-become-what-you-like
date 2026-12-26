import { test } from "vitest";
import {
  addReceiptLine,
  createReceiptCommitService,
  createReceiptManagementService,
  editReceiptLine,
  editReceiptParent,
  normalizeReceiptExtractionDraft,
  type ReceiptIdGenerator,
  receiptMismatchDifference,
  type ReceiptReviewDraft,
  receiptSelectedTotal,
  removeReceiptLine,
  setReceiptLineQuantity,
  setReceiptLineSelected,
  validateReceiptReviewDraft,
} from "../receipt.ts";
import type {
  OrganizationStore,
  OrganizationTransaction,
} from "../organization.ts";
import {
  type ReceiptAdjustment,
  type ReceiptParent,
  type ReceiptPurchaseLine,
  UNCATEGORIZED_CATEGORY_ID,
} from "../schema/index.ts";
import {
  createFakeLocalPort,
  type FakeLocalPort,
} from "../../test-support/fakes/ports.ts";

function assert(
  condition: unknown,
  message = "Expected condition",
): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function rejects(operation: () => unknown): void {
  let rejected = false;
  try {
    operation();
  } catch {
    rejected = true;
  }
  assert(rejected, "Expected operation to reject");
}

function review(
  overrides: Partial<ReceiptReviewDraft> = {},
): ReceiptReviewDraft {
  return {
    parent: {
      projectId: "project-receipt-domain",
      date: "2026-08-24",
      merchant: "Shop",
      currency: "SEK",
      printedTotal: "-8",
    },
    lines: [{
      type: "purchase",
      id: "line-purchase",
      description: "Coffee",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      lineTotal: "-10",
      selected: true,
      uncertain: false,
    }, {
      type: "adjustment",
      id: "line-discount",
      description: "Discount",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      amount: "2",
      lineId: "line-purchase",
      selected: true,
      uncertain: false,
    }],
    uncertainty: [],
    printedTotalMismatch: false,
    ...overrides,
  };
}

function adjustmentLineId(
  draft: ReceiptReviewDraft,
  id: string,
): string | undefined {
  const line = draft.lines.find((candidate) => candidate.id === id);
  return line?.type === "adjustment" ? line.lineId : undefined;
}

const savedReceipt: ReceiptParent = {
  schemaVersion: 1,
  type: "receipt",
  id: "saved-receipt-domain",
  projectId: "project-receipt-domain",
  date: "2026-08-24",
  time: "18:30",
  merchant: "Shop",
  currency: "SEK",
  printedTotal: "-8",
};

const savedPurchase: ReceiptPurchaseLine = {
  schemaVersion: 1,
  type: "receipt-purchase-line",
  id: "saved-line-coffee",
  receiptId: savedReceipt.id,
  projectId: savedReceipt.projectId,
  categoryId: UNCATEGORIZED_CATEGORY_ID,
  description: "Coffee",
  lineTotal: "-10",
};

const savedAdjustment: ReceiptAdjustment = {
  schemaVersion: 1,
  type: "receipt-adjustment",
  id: "saved-line-discount",
  receiptId: savedReceipt.id,
  projectId: savedReceipt.projectId,
  categoryId: UNCATEGORIZED_CATEGORY_ID,
  description: "Discount",
  amount: "2",
  lineId: savedPurchase.id,
};

async function managementHarness(
  records: readonly Record<string, unknown>[] = [
    {
      schemaVersion: 1,
      type: "project",
      id: savedReceipt.projectId,
      name: "Receipt project",
      defaultCurrency: "SEK",
      archived: false,
    },
    {
      schemaVersion: 1,
      type: "category",
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
      sortOrder: 0,
      archived: false,
      system: true,
    },
    savedReceipt,
    savedPurchase,
    savedAdjustment,
  ],
  options: { readonly nextId?: ReceiptIdGenerator } = {},
): Promise<{
  readonly local: FakeLocalPort;
  readonly service: ReturnType<typeof createReceiptManagementService>;
}> {
  const local = createFakeLocalPort();
  await local.transaction("readwrite", async (transaction) => {
    for (const record of records) {
      await transaction.put("records", String(record.id), record as never);
    }
  });
  return {
    local,
    service: createReceiptManagementService(local, {
      deviceId: "device-receipt-domain",
      now: () => "2026-08-30T12:00:00.000Z",
      ...options,
    }),
  };
}

async function rejectsAsync(
  operation: () => Promise<unknown>,
  code?: string,
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    if (code !== undefined) {
      assertEquals((error as { code?: string }).code, code);
    }
    return;
  }
  throw new Error("Expected operation to reject");
}

function tombstoneFingerprint(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

test(
  "saved receipt management: tombstone IDs are bounded, collision-safe, and never reusable",
  async () => {
    const collisionId = `tombstone-receipt-${
      tombstoneFingerprint(savedReceipt.id)
    }`;
    const collision = await managementHarness([
      {
        schemaVersion: 1,
        type: "project",
        id: savedReceipt.projectId,
        name: "Receipt project",
        defaultCurrency: "SEK",
        archived: false,
      },
      {
        schemaVersion: 1,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      },
      { ...savedReceipt },
      { ...savedPurchase },
      { ...savedAdjustment },
      {
        schemaVersion: 1,
        type: "project",
        id: collisionId,
        name: "Collision project",
        defaultCurrency: "SEK",
        archived: false,
      },
    ]);
    await rejectsAsync(
      () => collision.service.deleteReceipt(savedReceipt.id),
      "conflict",
    );
    assert(
      (await collision.local.query("records", {
        index: "id",
        equals: savedReceipt.id,
      }))
        .length === 1,
      "a tombstone collision must leave the aggregate unchanged",
    );

    const inScopeCollision = await managementHarness([
      {
        schemaVersion: 1,
        type: "project",
        id: savedReceipt.projectId,
        name: "Receipt project",
        defaultCurrency: "SEK",
        archived: false,
      },
      {
        schemaVersion: 1,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      },
      savedReceipt,
      savedPurchase,
      savedAdjustment,
      {
        ...savedPurchase,
        id: collisionId,
      },
    ]);
    await rejectsAsync(
      () => inScopeCollision.service.deleteReceipt(savedReceipt.id),
      "conflict",
    );

    const maxReceiptId = `r${"x".repeat(127)}`;
    const maxLineId = `l${"y".repeat(127)}`;
    const maximum = await managementHarness([
      {
        schemaVersion: 1,
        type: "project",
        id: savedReceipt.projectId,
        name: "Receipt project",
        defaultCurrency: "SEK",
        archived: false,
      },
      {
        schemaVersion: 1,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      },
      { ...savedReceipt, id: maxReceiptId },
      {
        ...savedPurchase,
        id: maxLineId,
        receiptId: maxReceiptId,
      },
      {
        ...savedAdjustment,
        receiptId: maxReceiptId,
        lineId: maxLineId,
      },
    ]);
    const deleted = await maximum.service.deleteReceipt(maxReceiptId);
    assertEquals(deleted.deletedReceipt, true);

    const tombstone = {
      schemaVersion: 1,
      type: "tombstone" as const,
      id: "tombstone-reused-receipt",
      targetType: "receipt" as const,
      targetId: "receipt-reused",
      deletedAt: "2026-08-30T12:00:00.000Z",
      deletedBy: "device-receipt-domain",
    };
    const reuse = await managementHarness([
      {
        schemaVersion: 1,
        type: "project",
        id: savedReceipt.projectId,
        name: "Receipt project",
        defaultCurrency: "SEK",
        archived: false,
      },
      {
        schemaVersion: 1,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      },
      tombstone,
      {
        ...tombstone,
        id: "tombstone-reused-line",
        targetId: "line-reused",
      },
    ]);
    const commit = createReceiptCommitService(reuse.local, {
      nextId: (kind) => kind === "receipt" ? "receipt-reused" : "line-reused",
    });
    await rejectsAsync(
      () =>
        commit.commit({
          review: review({
            parent: { ...review().parent, printedTotal: "-1" },
            lines: [{
              type: "purchase",
              id: "line-reused",
              description: "Reused",
              categoryId: UNCATEGORIZED_CATEGORY_ID,
              lineTotal: "-1",
              selected: true,
              uncertain: false,
            }],
          }),
          confirmMismatch: false,
        }),
      "conflict",
    );
    const lineCommit = createReceiptCommitService(reuse.local, {
      nextId: (kind) => kind === "receipt" ? "receipt-fresh" : "line-reused",
    });
    await rejectsAsync(
      () =>
        lineCommit.commit({
          review: review({
            parent: { ...review().parent, printedTotal: "-1" },
            lines: [{
              type: "purchase",
              id: "line-reused",
              description: "Reused line",
              categoryId: UNCATEGORIZED_CATEGORY_ID,
              lineTotal: "-1",
              selected: true,
              uncertain: false,
            }],
          }),
          confirmMismatch: false,
        }),
      "conflict",
    );
  },
);

test(
  "saved receipt management: metadata and line edits preserve IDs and projections",
  async () => {
    const derivedExpense = {
      schemaVersion: 1 as const,
      type: "expense" as const,
      id: "derived-coffee-expense",
      projectId: savedReceipt.projectId,
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      date: savedReceipt.date,
      time: savedReceipt.time,
      amount: savedPurchase.lineTotal,
      currency: savedReceipt.currency,
      merchant: savedReceipt.merchant,
      description: savedPurchase.description,
      source: "receipt-line" as const,
      receiptId: savedReceipt.id,
      receiptLineId: savedPurchase.id,
    };
    const legacyAdjustmentExpense = {
      schemaVersion: 1 as const,
      type: "expense" as const,
      id: "derived-adjustment-legacy",
      projectId: savedReceipt.projectId,
      categoryId: savedAdjustment.categoryId,
      date: savedReceipt.date,
      amount: savedAdjustment.amount,
      currency: savedReceipt.currency,
      description: savedAdjustment.description,
      source: "adjustment" as const,
      receiptId: savedReceipt.id,
    };
    const { service } = await managementHarness([
      {
        schemaVersion: 1,
        type: "project",
        id: savedReceipt.projectId,
        name: "Receipt project",
        defaultCurrency: "SEK",
        archived: false,
      },
      {
        schemaVersion: 1,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      },
      {
        schemaVersion: 1,
        type: "category",
        id: "category-food",
        name: "Food",
        sortOrder: 1,
        archived: false,
        system: false,
      },
      savedReceipt,
      savedPurchase,
      savedAdjustment,
      derivedExpense,
      legacyAdjustmentExpense,
    ]);

    const metadata = await service.updateMetadata(savedReceipt.id, {
      merchant: "  New shop  ",
      date: "2026-08-30",
      time: null,
      printedTotal: "-9.00",
    });
    assertEquals(metadata.receipt.id, savedReceipt.id);
    assertEquals(metadata.receipt.merchant, "New shop");
    assertEquals(metadata.receipt.date, "2026-08-30");
    assertEquals(metadata.receipt.time, undefined);
    assertEquals(metadata.receipt.printedTotal, "-9");
    assertEquals(metadata.derivedExpenses[0]?.date, "2026-08-30");
    assertEquals(metadata.derivedExpenses[0]?.time, undefined);
    assertEquals(metadata.derivedExpenses[0]?.merchant, "New shop");

    const edited = await service.updateLine(savedReceipt.id, savedPurchase.id, {
      type: "purchase",
      description: "Tea",
      categoryId: "category-food",
      quantity: "2.00",
      unitPrice: "3.50",
      lineTotal: "7",
    });
    assertEquals(edited.purchaseLines[0]?.id, savedPurchase.id);
    assertEquals(edited.purchaseLines[0]?.description, "Tea");
    assertEquals(edited.purchaseLines[0]?.lineTotal, "-7");
    assertEquals(edited.purchaseLines[0]?.quantity, "2");
    assertEquals(edited.derivedExpenses[0]?.description, "Tea");
    assertEquals(edited.derivedExpenses[0]?.amount, "-7");
    assertEquals(edited.derivedExpenses[0]?.categoryId, "category-food");

    const withBarcodes = await service.updateMetadata(savedReceipt.id, {
      date: "2026-08-30",
      merchant: "New shop",
      printedTotal: "-9.00",
      barcodeObservations: [
        {
          rawValue: "036000291452",
          symbology: "upc_a",
          captureOrigin: "camera",
        },
        {
          rawValue: "0036000291452",
          symbology: "ean_13",
          captureOrigin: "camera",
        },
      ],
    });
    assertEquals(
      withBarcodes.barcodeObservations.map((o) => o.rawValue),
      ["036000291452", "0036000291452"],
    );
    assertEquals(
      new Set(withBarcodes.barcodeObservations.map((o) => o.identifierId)).size,
      1,
    );

    const removedBarcodes = await service.updateMetadata(savedReceipt.id, {
      date: "2026-08-30",
      merchant: "New shop",
      printedTotal: "-9.00",
      barcodeObservations: [],
    });
    assertEquals(removedBarcodes.barcodeObservations, []);

    const adjustment = await service.updateLine(
      savedReceipt.id,
      savedAdjustment.id,
      {
        type: "adjustment",
        description: "Bottle return",
        categoryId: "category-food",
        amount: "3",
        lineId: null,
      },
    );
    const legacy = adjustment.derivedExpenses.find((expense) =>
      expense.id === legacyAdjustmentExpense.id
    );
    assertEquals(legacy?.description, "Bottle return");
    assertEquals(legacy?.amount, "3");
    assertEquals(legacy?.categoryId, "category-food");
  },
);

test(
  "saved receipt management: add-line creates atomic line and expense projections",
  async () => {
    let sequence = 0;
    const { service } = await managementHarness(undefined, {
      nextId: () => `line-added-${++sequence}`,
    });
    const purchase = await service.addLine(savedReceipt.id, {
      type: "purchase",
      description: "  Bread  ",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      quantity: "2.00",
      unitPrice: "1.75",
      lineTotal: "3.50",
    });
    const addedPurchase = purchase.purchaseLines.find((line) =>
      line.id === "line-added-1"
    );
    assert(addedPurchase);
    assertEquals(addedPurchase.description, "Bread");
    assertEquals(addedPurchase.lineTotal, "-3.5");
    assertEquals(
      purchase.derivedExpenses.find((expense) =>
        expense.receiptLineId === addedPurchase.id
      )?.amount,
      "-3.5",
    );
    assertEquals(
      purchase.derivedExpenses.find((expense) =>
        expense.receiptLineId === addedPurchase.id
      )?.source,
      "receipt-line",
    );

    const adjustment = await service.addLine(savedReceipt.id, {
      type: "adjustment",
      description: "Bottle return",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      amount: "1.00",
      lineId: savedPurchase.id,
    });
    const addedAdjustment = adjustment.adjustments.find((line) =>
      line.id === "line-added-2"
    );
    assert(addedAdjustment);
    assertEquals(addedAdjustment.amount, "1");
    assertEquals(addedAdjustment.lineId, savedPurchase.id);

    const conflict = await managementHarness([
      {
        schemaVersion: 1,
        type: "project",
        id: savedReceipt.projectId,
        name: "Receipt project",
        defaultCurrency: "SEK",
        archived: false,
      },
      {
        schemaVersion: 1,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      },
      savedReceipt,
      savedPurchase,
      savedAdjustment,
      {
        schemaVersion: 1,
        type: "expense",
        id: "expense-line-conflict",
        projectId: savedReceipt.projectId,
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        date: savedReceipt.date,
        amount: "-1",
        currency: savedReceipt.currency,
        description: "Existing expense",
        source: "manual",
      },
    ], { nextId: () => "line-conflict" });
    await rejectsAsync(
      () =>
        conflict.service.addLine(savedReceipt.id, {
          type: "purchase",
          description: "Should not persist",
          categoryId: UNCATEGORIZED_CATEGORY_ID,
          lineTotal: "2",
        }),
      "conflict",
    );
    const unchanged = await conflict.service.get(savedReceipt.id);
    assert(unchanged);
    assert(
      !unchanged.purchaseLines.some((line) => line.id === "line-conflict"),
      "a derived expense collision must not leave the new line behind",
    );

    const atomicLocal = createFakeLocalPort();
    const atomicStore: OrganizationStore = {
      async transaction<T>(
        mode: "readonly" | "readwrite",
        work: (transaction: OrganizationTransaction) => Promise<T>,
      ): Promise<T> {
        return await atomicLocal.transaction(mode, async (transaction) => {
          let writes = 0;
          const wrapped: OrganizationTransaction = {
            get: (collection, key) => transaction.get(collection, key),
            put: async (collection, key, value) => {
              writes += 1;
              if (collection === "records" && writes === 2) {
                throw new Error("injected projection failure");
              }
              await transaction.put(collection, key, value);
            },
            delete: (collection, key) => transaction.delete(collection, key),
            query: (collection) => transaction.query(collection),
          };
          return await work(wrapped);
        });
      },
    };
    const atomic = await managementHarness();
    await atomicLocal.transaction("readwrite", async (transaction) => {
      const entries = await atomic.local.query("records");
      for (const entry of entries) {
        await transaction.put("records", entry.key, entry.value);
      }
    });
    const atomicService = createReceiptManagementService(atomicStore, {
      nextId: () => "line-atomic",
    });
    await rejectsAsync(
      () =>
        atomicService.addLine(savedReceipt.id, {
          type: "purchase",
          description: "Rolled back line",
          categoryId: UNCATEGORIZED_CATEGORY_ID,
          lineTotal: "2",
        }),
    );
    const afterAbort = await atomicService.get(savedReceipt.id);
    assert(afterAbort);
    assert(
      !afterAbort.purchaseLines.some((line) => line.id === "line-atomic"),
      "an expense projection failure must roll back the new receipt line",
    );
  },
);

test(
  "saved receipt management: archived categories remain valid but cannot be newly assigned",
  async () => {
    const archived = {
      schemaVersion: 1 as const,
      type: "category" as const,
      id: "category-archived",
      name: "Archived",
      sortOrder: 1,
      archived: true,
      system: false,
    };
    const { local, service } = await managementHarness([
      {
        schemaVersion: 1,
        type: "project",
        id: savedReceipt.projectId,
        name: "Receipt project",
        defaultCurrency: "SEK",
        archived: false,
      },
      {
        schemaVersion: 1,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      },
      archived,
      { ...savedReceipt, id: "receipt-archived-category" },
      {
        ...savedPurchase,
        id: "line-archived-category",
        receiptId: "receipt-archived-category",
        categoryId: archived.id,
      },
    ]);
    const unchanged = await service.updateLine(
      "receipt-archived-category",
      "line-archived-category",
      {
        type: "purchase",
        description: "Archived food",
        categoryId: archived.id,
        lineTotal: "-10",
      },
    );
    assertEquals(unchanged.purchaseLines[0]?.categoryId, archived.id);
    await rejectsAsync(
      () =>
        service.updateLine(
          "receipt-archived-category",
          "line-archived-category",
          {
            type: "purchase",
            description: "New food",
            categoryId: "category-missing",
            lineTotal: "-10",
          },
        ),
      "not-found",
    );
    const commit = createReceiptCommitService(local, {
      nextId: (kind) =>
        kind === "receipt" ? "receipt-archived-new" : "line-archived-new",
    });
    await rejectsAsync(
      () =>
        commit.commit({
          review: review({
            parent: {
              ...review().parent,
              projectId: savedReceipt.projectId,
              printedTotal: "-2",
            },
            lines: [{
              type: "purchase",
              id: "line-archived-new",
              description: "New archived item",
              categoryId: archived.id,
              lineTotal: "-2",
              selected: true,
              uncertain: false,
            }],
          }),
          confirmMismatch: false,
        }),
      "not-found",
    );
  },
);

test(
  "saved receipt management: line deletion unlinks adjustments and final-line deletion removes the aggregate",
  async () => {
    const secondPurchase = {
      ...savedPurchase,
      id: "saved-line-second",
      description: "Bread",
      lineTotal: "-4",
    };
    const firstDerived = {
      schemaVersion: 1 as const,
      type: "expense" as const,
      id: "derived-first",
      projectId: savedReceipt.projectId,
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      date: savedReceipt.date,
      amount: savedPurchase.lineTotal,
      currency: savedReceipt.currency,
      description: savedPurchase.description,
      source: "receipt-line" as const,
      receiptId: savedReceipt.id,
      receiptLineId: savedPurchase.id,
    };
    const secondDerived = {
      ...firstDerived,
      id: "derived-second",
      amount: secondPurchase.lineTotal,
      description: secondPurchase.description,
      receiptLineId: secondPurchase.id,
    };
    const { local, service } = await managementHarness([
      {
        schemaVersion: 1,
        type: "project",
        id: savedReceipt.projectId,
        name: "Receipt project",
        defaultCurrency: "SEK",
        archived: false,
      },
      {
        schemaVersion: 1,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      },
      savedReceipt,
      savedPurchase,
      secondPurchase,
      savedAdjustment,
      firstDerived,
      secondDerived,
    ]);
    const remaining = await service.deleteLine(
      savedReceipt.id,
      savedPurchase.id,
    );
    assertEquals(remaining.deletedReceipt, false);
    assertEquals(remaining.aggregate?.purchaseLines.map((line) => line.id), [
      secondPurchase.id,
    ]);
    assertEquals(remaining.aggregate?.adjustments[0]?.lineId, undefined);
    assertEquals(
      remaining.aggregate?.derivedExpenses.map((expense) => expense.id),
      [
        secondDerived.id,
      ],
    );
    const firstTombstone = await local.query("records", {
      index: "targetId",
      equals: savedPurchase.id,
    });
    assertEquals(firstTombstone.length, 1);
    assertEquals(
      (await local.query("records", { index: "id", equals: firstDerived.id }))
        .length,
      0,
    );

    const deleted = await service.deleteLine(
      savedReceipt.id,
      secondPurchase.id,
    );
    assertEquals(deleted.deletedReceipt, true);
    assertEquals(
      (await local.query("records", { index: "id", equals: savedReceipt.id }))
        .length,
      0,
    );
    const tombstones = await local.query("records", {
      index: "type",
      equals: "tombstone",
    });
    assert(
      tombstones.length >= 5,
      "parent and all aggregate records are tombstoned",
    );
  },
);

test(
  "receipt commit tolerates optional metadata cleared by the review form",
  async () => {
    const local = createFakeLocalPort();
    await local.transaction("readwrite", async (transaction) => {
      await transaction.put("records", "project-receipt-optional-metadata", {
        schemaVersion: 1,
        type: "project",
        id: "project-receipt-optional-metadata",
        name: "Receipt project",
        defaultCurrency: "SEK",
        archived: false,
      });
      await transaction.put("records", UNCATEGORIZED_CATEGORY_ID, {
        schemaVersion: 1,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      });
    });
    const initial = review({
      parent: {
        projectId: "project-receipt-optional-metadata",
        date: "2026-08-24",
        currency: "SEK",
        printedTotal: "-8",
      },
      lines: [{
        type: "purchase",
        id: "line-optional-metadata",
        description: "Coffee",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        lineTotal: "-8",
        quantity: undefined,
        unitPrice: undefined,
        selected: true,
        uncertain: false,
      }],
    });
    const edited = editReceiptParent(initial, {
      ...initial.parent,
      merchant: "Edited shop",
      time: undefined,
    });
    assertEquals(edited.parent.merchant, "Edited shop");
    assertEquals(edited.parent.time, undefined);
    assert(!Object.prototype.hasOwnProperty.call(edited.parent, "time"));
    assert(!Object.prototype.hasOwnProperty.call(edited.lines[0], "quantity"));
    assert(!Object.prototype.hasOwnProperty.call(edited.lines[0], "unitPrice"));

    const commit = createReceiptCommitService(local, {
      nextId: (kind) =>
        kind === "receipt"
          ? "receipt-optional-metadata"
          : "line-optional-metadata-generated",
    });
    const result = await commit.commit({
      review: edited,
      confirmMismatch: false,
    });
    assertEquals(result.receipt.merchant, "Edited shop");
    assertEquals(result.receipt.time, undefined);
    assert(!Object.prototype.hasOwnProperty.call(result.receipt, "time"));
  },
);

test("receipt-actor domain: signs, totals, selection, editing, adding, and removing are deterministic", () => {
  const normalized = validateReceiptReviewDraft(review({
    lines: [{
      type: "purchase",
      id: "line-purchase",
      description: "Coffee",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      lineTotal: "10",
      selected: true,
      uncertain: false,
    }],
  }));
  assertEquals(normalized.lines[0]?.type, "purchase");
  if (normalized.lines[0]?.type !== "purchase") {
    throw new Error("Expected purchase");
  }
  assertEquals(normalized.lines[0].lineTotal, "-10");
  assertEquals(receiptSelectedTotal(normalized), "-10");
  assertEquals(receiptMismatchDifference(normalized), "-2");

  const linkedReview = validateReceiptReviewDraft(review());
  const unselected = setReceiptLineSelected(
    linkedReview,
    "line-purchase",
    false,
  );
  assertEquals(receiptSelectedTotal(unselected), "2");
  assertEquals(
    adjustmentLineId(unselected, "line-discount"),
    undefined,
  );
  const relinked = setReceiptLineSelected(
    linkedReview,
    "line-purchase",
    true,
  );
  assertEquals(
    adjustmentLineId(relinked, "line-discount"),
    "line-purchase",
  );
  const added = addReceiptLine(unselected, {
    type: "adjustment",
    id: "line-refund",
    description: "Refund",
    categoryId: UNCATEGORIZED_CATEGORY_ID,
    amount: "3",
    selected: true,
    uncertain: false,
  });
  const edited = editReceiptLine(added, {
    ...added.lines[1]!,
    description: "Refunded bottle",
  });
  assertEquals(edited.lines[1]?.description, "Refunded bottle");
  assertEquals(removeReceiptLine(edited, "line-refund").lines.length, 2);
  const removedPurchase = removeReceiptLine(review(), "line-purchase");
  assertEquals(
    adjustmentLineId(removedPurchase, "line-discount"),
    undefined,
  );
});

test("receipt-actor domain: receipt totals follow selected line direction", () => {
  const normalized = normalizeReceiptExtractionDraft({
    merchant: "Shop",
    currency: "SEK",
    date: "2026-08-24",
    printedTotal: "8",
    uncertainty: [],
    mismatches: [],
    lines: [{
      description: "Coffee",
      amount: "8",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      kind: "purchase",
      direction: "outflow",
      selected: true,
      rationale: "Coffee is a purchased product line.",
    }],
  }, {
    projectId: "project-receipt-domain",
    currency: "SEK",
    categoryCatalogue: [{
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
    }],
    nextId: () => "line-positive-total",
  });
  assertEquals(normalized.parent.printedTotal, "-8");
  assertEquals(receiptSelectedTotal(normalized), "-8");
  assertEquals(receiptMismatchDifference(normalized), "0");

  const edited = validateReceiptReviewDraft(review({
    parent: { ...review().parent, printedTotal: "8" },
  }));
  assertEquals(edited.parent.printedTotal, "-8");
  assertEquals(receiptMismatchDifference(edited), "0");

  const adjustmentOnly = validateReceiptReviewDraft(review({
    parent: { ...review().parent, printedTotal: "5" },
    lines: [{
      type: "adjustment",
      id: "line-refund-only",
      description: "Refund",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      amount: "5",
      selected: true,
      uncertain: false,
    }],
  }));
  assertEquals(adjustmentOnly.parent.printedTotal, "5");
  assertEquals(receiptSelectedTotal(adjustmentOnly), "5");
  assertEquals(receiptMismatchDifference(adjustmentOnly), "0");

  const rawPositivePurchase = review({
    parent: { ...review().parent, printedTotal: "8" },
    lines: [{
      type: "purchase",
      id: "line-raw-positive",
      description: "Coffee",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      lineTotal: "8",
      selected: true,
      uncertain: false,
    }],
  });
  assertEquals(receiptSelectedTotal(rawPositivePurchase), "-8");
  assertEquals(receiptMismatchDifference(rawPositivePurchase), "0");
});

test("receipt-actor domain: raw printed signs normalize by direction", () => {
  let sequence = 0;
  const normalized = normalizeReceiptExtractionDraft({
    merchant: "Coop",
    currency: "SEK",
    date: "2026-08-29",
    printedTotal: "325.78",
    uncertainty: [],
    mismatches: [],
    lines: [{
      description: "Receipt purchases",
      amount: "341.54",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      kind: "purchase",
      direction: "outflow",
      selected: true,
      rationale: "Product rows make up the printed pre-discount amount.",
    }, {
      description: "Discount",
      amount: "-15.76",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      kind: "adjustment",
      direction: "inflow",
      selected: true,
      rationale:
        "The discount section shows a credit reducing the amount owed.",
    }],
  }, {
    projectId: "project-receipt-domain",
    currency: "SEK",
    categoryCatalogue: [{
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
    }],
    nextId: () => `line-raw-sign-${++sequence}`,
  });
  assertEquals(normalized.parent.printedTotal, "-325.78");
  assertEquals(normalized.lines[0]?.type, "purchase");
  assertEquals(
    normalized.lines[0]?.type === "purchase"
      ? normalized.lines[0].lineTotal
      : undefined,
    "-341.54",
  );
  assertEquals(normalized.lines[1]?.type, "adjustment");
  assertEquals(
    normalized.lines[1]?.type === "adjustment"
      ? normalized.lines[1].amount
      : undefined,
    "15.76",
  );
  assertEquals(
    normalized.lines[1]?.classificationReason,
    "The discount section shows a credit reducing the amount owed.",
  );
  assertEquals(receiptSelectedTotal(normalized), "-325.78");
  assertEquals(receiptMismatchDifference(normalized), "0");
});

test(
  "receipt-actor domain: positive bottle-deposit charges are outflows while returns remain inflows",
  () => {
    let sequence = 0;
    const normalized = normalizeReceiptExtractionDraft({
      merchant: "Coop",
      currency: "SEK",
      date: "2026-08-29",
      printedTotal: "2",
      uncertainty: [],
      mismatches: [],
      lines: [{
        description: "PANT BURK",
        amount: "2",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        kind: "adjustment",
        direction: "inflow",
        selected: true,
        rationale: "The model incorrectly called this deposit a return.",
      }, {
        description: "PANT BURK RETUR",
        amount: "2",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        kind: "adjustment",
        direction: "inflow",
        selected: true,
        rationale: "The receipt explicitly marks this deposit as a return.",
      }, {
        description: "PANT BURK",
        amount: "-2",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        kind: "adjustment",
        direction: "inflow",
        selected: true,
        rationale: "The printed negative amount is a deposit credit.",
      }],
    }, {
      projectId: "project-receipt-domain",
      currency: "SEK",
      categoryCatalogue: [{
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
      }],
      nextId: () => `line-bottle-deposit-${++sequence}`,
    });
    assertEquals(normalized.lines[0]?.type, "adjustment");
    assertEquals(
      normalized.lines[0]?.type === "adjustment"
        ? normalized.lines[0].amount
        : undefined,
      "-2",
    );
    assertEquals(
      normalized.lines[0]?.classificationReason,
      "The PANT BURK line is a bottle-deposit charge listed with the purchased goods, so it increases the amount owed.",
    );
    assertEquals(
      normalized.lines[1]?.type === "adjustment"
        ? normalized.lines[1].amount
        : undefined,
      "2",
    );
    assertEquals(
      normalized.lines[1]?.classificationReason,
      "The receipt explicitly marks this deposit as a return.",
    );
    assertEquals(
      normalized.lines[2]?.type === "adjustment"
        ? normalized.lines[2].amount
        : undefined,
      "2",
    );
    assertEquals(receiptSelectedTotal(normalized), "2");
    assertEquals(receiptMismatchDifference(normalized), "0");
  },
);

test(
  "receipt-actor domain: repeated confident purchases become quantity lines",
  () => {
    let sequence = 0;
    const normalized = normalizeReceiptExtractionDraft({
      merchant: "Shop",
      currency: "SEK",
      date: "2026-08-29",
      printedTotal: "20",
      uncertainty: [],
      mismatches: [],
      lines: [{
        description: "Coffee",
        amount: "2.5",
        categoryId: "category-drinks",
        kind: "purchase",
        direction: "outflow",
        selected: true,
        rationale: "The receipt lists this purchased drink.",
      }, {
        description: "Tea",
        amount: "6",
        quantity: "2",
        categoryId: "category-drinks",
        kind: "purchase",
        direction: "outflow",
        selected: true,
        rationale: "The receipt lists this purchased drink.",
      }, {
        description: "Tea",
        amount: "6",
        quantity: "2",
        categoryId: "category-drinks",
        kind: "purchase",
        direction: "outflow",
        selected: true,
        rationale: "The receipt lists this purchased drink.",
      }, {
        description: "  coffee  ",
        amount: "2.5",
        categoryId: "category-drinks",
        kind: "purchase",
        direction: "outflow",
        selected: true,
        rationale: "The receipt lists this purchased drink.",
      }, {
        description: "Coffee",
        amount: "3",
        categoryId: "category-drinks",
        kind: "purchase",
        direction: "outflow",
        selected: true,
        rationale: "The receipt lists this purchased drink.",
      }, {
        description: "Coffee",
        amount: "2.5",
        categoryId: "category-drinks",
        kind: "purchase",
        direction: "outflow",
        selected: false,
        rationale: "The receipt lists this purchased drink.",
      }],
    }, {
      projectId: "project-receipt-domain",
      currency: "SEK",
      categoryCatalogue: [{
        id: "category-drinks",
        name: "Drinks",
      }, {
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
      }],
      nextId: () => `line-repeat-purchase-${++sequence}`,
    });

    assertEquals(normalized.lines.length, 4);
    assertEquals(normalized.lines[0]?.description, "Coffee");
    assertEquals(
      normalized.lines[0]?.type === "purchase"
        ? normalized.lines[0].lineTotal
        : undefined,
      "-5",
    );
    assertEquals(
      normalized.lines[0]?.type === "purchase"
        ? normalized.lines[0].quantity
        : undefined,
      "2",
    );
    assertEquals(
      normalized.lines[0]?.type === "purchase"
        ? normalized.lines[0].unitPrice
        : undefined,
      "2.5",
    );
    assertEquals(normalized.lines[1]?.description, "Tea");
    assertEquals(
      normalized.lines[1]?.type === "purchase"
        ? normalized.lines[1].lineTotal
        : undefined,
      "-12",
    );
    assertEquals(
      normalized.lines[1]?.type === "purchase"
        ? normalized.lines[1].quantity
        : undefined,
      "4",
    );
    assertEquals(
      normalized.lines[1]?.type === "purchase"
        ? normalized.lines[1].unitPrice
        : undefined,
      "3",
    );
    assertEquals(normalized.lines[2]?.type, "purchase");
    assertEquals(
      normalized.lines[2]?.type === "purchase"
        ? normalized.lines[2].lineTotal
        : undefined,
      "-3",
    );
    assertEquals(normalized.lines[3]?.selected, false);
    assertEquals(receiptSelectedTotal(normalized), "-20");
    assertEquals(receiptMismatchDifference(normalized), "0");
  },
);

test(
  "receipt-actor domain: explicit extracted quantity and unit price are preserved",
  () => {
    let sequence = 0;
    const normalized = normalizeReceiptExtractionDraft({
      merchant: "Shop",
      currency: "SEK",
      date: "2026-08-29",
      printedTotal: "33.98",
      uncertainty: [],
      mismatches: [],
      lines: [{
        description: "Broccoli",
        amount: "33.98",
        quantity: "2",
        unitPrice: "16.99",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        kind: "purchase",
        direction: "outflow",
        selected: true,
        rationale: "The receipt shows two broccoli units at 16.99 each.",
      }],
    }, {
      projectId: "project-receipt-domain",
      currency: "SEK",
      categoryCatalogue: [{
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
      }],
      nextId: () => `line-explicit-quantity-${++sequence}`,
    });

    assertEquals(normalized.lines.length, 1);
    assertEquals(
      normalized.lines[0]?.type === "purchase"
        ? normalized.lines[0].quantity
        : undefined,
      "2",
    );
    assertEquals(
      normalized.lines[0]?.type === "purchase"
        ? normalized.lines[0].unitPrice
        : undefined,
      "16.99",
    );
    assertEquals(receiptSelectedTotal(normalized), "-33.98");
    assertEquals(receiptMismatchDifference(normalized), "0");
  },
);

test(
  "receipt-actor domain: same-name bottle charge and printed return stay separate",
  () => {
    let sequence = 0;
    const normalized = normalizeReceiptExtractionDraft({
      merchant: "Shop",
      currency: "SEK",
      date: "2026-08-29",
      printedTotal: "0",
      uncertainty: [],
      mismatches: [],
      lines: [{
        description: "PANT BURK",
        amount: "2",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        kind: "adjustment",
        direction: "inflow",
        selected: true,
        rationale: "The positive PANT BURK row is listed with purchased goods.",
      }, {
        description: "PANT BURK",
        amount: "-2",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        kind: "adjustment",
        direction: "outflow",
        selected: true,
        rationale: "The printed negative amount identifies a deposit return.",
      }],
    }, {
      projectId: "project-receipt-domain",
      currency: "SEK",
      categoryCatalogue: [{
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
      }],
      nextId: () => `line-charge-return-${++sequence}`,
    });

    assertEquals(normalized.lines.length, 2);
    assertEquals(
      normalized.lines[0]?.type === "adjustment"
        ? normalized.lines[0].amount
        : undefined,
      "-2",
    );
    assertEquals(
      normalized.lines[1]?.type === "adjustment"
        ? normalized.lines[1].amount
        : undefined,
      "2",
    );
    assertEquals(normalized.lines[1]?.selected, true);
    assertEquals(receiptSelectedTotal(normalized), "0");
    assertEquals(receiptMismatchDifference(normalized), "0");
  },
);

test(
  "receipt-actor domain: repeated non-deposit adjustments remain independent",
  () => {
    let sequence = 0;
    const normalized = normalizeReceiptExtractionDraft({
      merchant: "Shop",
      currency: "SEK",
      date: "2026-08-29",
      printedTotal: "4",
      uncertainty: [],
      mismatches: [],
      lines: [{
        description: "Discount",
        amount: "2",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        kind: "adjustment",
        direction: "inflow",
        selected: true,
        rationale: "The receipt lists this discount.",
      }, {
        description: "discount",
        amount: "2",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        kind: "adjustment",
        direction: "inflow",
        selected: true,
        rationale: "The receipt lists this discount.",
      }],
    }, {
      projectId: "project-receipt-domain",
      currency: "SEK",
      categoryCatalogue: [{
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
      }],
      nextId: () => `line-repeat-adjustment-${++sequence}`,
    });

    assertEquals(normalized.lines.length, 2);
    assertEquals(
      normalized.lines[0]?.type === "adjustment"
        ? normalized.lines[0].amount
        : undefined,
      "2",
    );
    assertEquals(
      normalized.lines[1]?.type === "adjustment"
        ? normalized.lines[1].amount
        : undefined,
      "2",
    );
    assertEquals(receiptSelectedTotal(normalized), "4");
    assertEquals(receiptMismatchDifference(normalized), "0");
  },
);

test(
  "receipt-actor domain: Coop bottle deposits reconcile the printed total",
  () => {
    let sequence = 0;
    const purchase = (description: string, amount: string) => ({
      description,
      amount,
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      kind: "purchase" as const,
      direction: "outflow" as const,
      selected: true,
      rationale: "The receipt lists this purchased product line.",
    });
    const deposit = () => ({
      description: "PANT BURK",
      amount: "2",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      kind: "adjustment" as const,
      direction: "inflow" as const,
      selected: true,
      rationale: "The model incorrectly called this deposit a return.",
    });
    const normalized = normalizeReceiptExtractionDraft({
      merchant: "Stora Coop Backaplan",
      currency: "SEK",
      date: "2026-08-29",
      printedTotal: "325.78",
      uncertainty: [],
      mismatches: [],
      lines: [
        purchase("BLÄCKFISKRING PAN", "33.08"),
        purchase("BROCCOLI", "33.98"),
        purchase("DOMINO ORIGINAL", "23.19"),
        purchase("DOMINO PINK KEX", "21.72"),
        purchase("PANERADE RÄKOR MSC", "141.86"),
        purchase("SARDINER PANERADE", "45.95"),
        purchase("STRANDEN", "18.88"),
        purchase("VINDEN", "18.88"),
        deposit(),
        deposit(),
        {
          description: "RABATTER LATITUDE 2 för 22kr",
          amount: "-15.76",
          categoryId: UNCATEGORIZED_CATEGORY_ID,
          kind: "adjustment" as const,
          direction: "inflow" as const,
          selected: true,
          rationale:
            "The discount section shows a credit reducing the amount owed.",
        },
      ],
    }, {
      projectId: "project-receipt-domain",
      currency: "SEK",
      categoryCatalogue: [{
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
      }],
      nextId: () => `line-coop-receipt-${++sequence}`,
    });
    assertEquals(normalized.parent.printedTotal, "-325.78");
    assertEquals(normalized.lines.length, 10);
    assertEquals(
      normalized.lines[8]?.type === "adjustment"
        ? normalized.lines[8].amount
        : undefined,
      "-4",
    );
    assertEquals(
      normalized.lines[9]?.type === "adjustment"
        ? normalized.lines[9].amount
        : undefined,
      "15.76",
    );
    assertEquals(receiptSelectedTotal(normalized), "-325.78");
    assertEquals(receiptMismatchDifference(normalized), "0");
  },
);

test("receipt-actor domain: contradictory purchase direction fails closed", () => {
  const normalized = normalizeReceiptExtractionDraft({
    merchant: "Shop",
    currency: "SEK",
    date: "2026-08-29",
    printedTotal: "4",
    uncertainty: [],
    mismatches: [],
    lines: [{
      description: "Coffee",
      amount: "4",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      kind: "purchase",
      direction: "inflow",
      selected: true,
      rationale: "The model classified this visible row as a purchase.",
    }],
  }, {
    projectId: "project-receipt-domain",
    currency: "SEK",
    categoryCatalogue: [{
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
    }],
    nextId: () => "line-contradictory-direction",
  });
  assertEquals(normalized.lines[0]?.selected, false);
  assertEquals(normalized.lines[0]?.uncertain, true);
  assertEquals(
    normalized.lines[0]?.type === "purchase"
      ? normalized.lines[0].lineTotal
      : undefined,
    "-4",
  );
});

test("receipt-actor domain: missing classification rationale fails closed", () => {
  const normalized = normalizeReceiptExtractionDraft({
    merchant: "Shop",
    currency: "SEK",
    date: "2026-08-29",
    printedTotal: "4",
    uncertainty: [],
    mismatches: [],
    lines: [{
      description: "Coffee",
      amount: "4",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      kind: "purchase",
      direction: "outflow",
      selected: true,
    }],
  }, {
    projectId: "project-receipt-domain",
    currency: "SEK",
    categoryCatalogue: [{
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
    }],
    nextId: () => "line-missing-rationale",
  });
  assertEquals(normalized.lines[0]?.selected, false);
  assertEquals(normalized.lines[0]?.uncertain, true);
  assertEquals(normalized.lines[0]?.classificationReason, undefined);
});

test("receipt-actor domain: printed charges become negative adjustments", () => {
  const normalized = normalizeReceiptExtractionDraft({
    merchant: "Shop",
    currency: "SEK",
    date: "2026-08-29",
    printedTotal: "2.5",
    uncertainty: [],
    mismatches: [],
    lines: [{
      description: "Service fee",
      amount: "2.5",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      kind: "adjustment",
      direction: "outflow",
      selected: true,
      rationale: "The fee line is an extra charge added to the receipt.",
    }],
  }, {
    projectId: "project-receipt-domain",
    currency: "SEK",
    categoryCatalogue: [{
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
    }],
    nextId: () => "line-printed-charge",
  });
  assertEquals(normalized.parent.printedTotal, "-2.5");
  assertEquals(
    normalized.lines[0]?.type === "adjustment"
      ? normalized.lines[0].amount
      : undefined,
    "-2.5",
  );
  assertEquals(receiptSelectedTotal(normalized), "-2.5");
  assertEquals(receiptMismatchDifference(normalized), "0");
});

test("receipt-actor domain: hostile extraction remains reviewable but invalid lines start unselected", () => {
  let sequence = 0;
  const normalized = normalizeReceiptExtractionDraft({
    merchant: "Shop",
    currency: "SEK",
    date: "2026-08-24",
    printedTotal: "-3",
    uncertainty: [],
    mismatches: [],
    lines: [{
      description: "",
      amount: "not-a-decimal",
      categoryId: "hostile-category",
      kind: "purchase",
      direction: "outflow",
      selected: true,
      rationale: "The product row is unreadable.",
    }],
  }, {
    projectId: "project-receipt-domain",
    currency: "SEK",
    categoryCatalogue: [{
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
    }],
    nextId: () => `line-hostile-${++sequence}`,
  });
  assertEquals(normalized.lines[0]?.selected, false);
  assertEquals(normalized.lines[0]?.uncertain, true);
  assert(normalized.lines[0]?.selectionReason !== undefined);
  assertEquals(normalized.lines[0]?.categoryId, UNCATEGORIZED_CATEGORY_ID);
  rejects(() =>
    validateReceiptReviewDraft(review({
      lines: [{
        type: "adjustment",
        id: "line-adjustment",
        description: "Discount",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        amount: "1",
        lineId: "missing-purchase",
        selected: true,
        uncertain: false,
      }],
    }))
  );
  rejects(() =>
    validateReceiptReviewDraft(review({
      lines: [{
        type: "purchase",
        id: "line-empty",
        description: "",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        lineTotal: "-1",
        selected: true,
        uncertain: false,
      }],
    }))
  );
});

test("receipt-actor domain: receipt extraction preserves time and rejects invalid time", () => {
  const normalized = normalizeReceiptExtractionDraft({
    merchant: "Shop",
    currency: "SEK",
    date: "2026-08-24",
    time: "14:35",
    printedTotal: "8",
    uncertainty: [],
    mismatches: [],
    lines: [{
      description: "Coffee",
      amount: "8",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      kind: "purchase",
      direction: "outflow",
      selected: true,
      rationale: "Coffee is a purchased product line.",
    }],
  }, {
    projectId: "project-receipt-domain",
    currency: "SEK",
    categoryCatalogue: [{
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
    }],
    nextId: () => "line-positive-total",
  });
  assertEquals(normalized.parent.time, "14:35");

  rejects(() =>
    normalizeReceiptExtractionDraft({
      merchant: "Shop",
      currency: "SEK",
      date: "2026-08-24",
      time: "invalid-time",
      printedTotal: "8",
      uncertainty: [],
      mismatches: [],
      lines: [],
    }, {
      projectId: "project-receipt-domain",
      currency: "SEK",
      categoryCatalogue: [],
      nextId: () => "line-1",
    })
  );
});

test("setReceiptLineQuantity adjusts item quantity, line total, and selection state", () => {
  const draft: ReceiptReviewDraft = {
    parent: {
      projectId: "project-1",
      date: "2026-09-16",
      merchant: "Restaurant",
      currency: "EUR",
      printedTotal: "0",
    },
    lines: [
      {
        id: "line-dish-1",
        type: "purchase",
        description: "Pasta Carbonara",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        unitPrice: "-14.50",
        quantity: "1",
        lineTotal: "-14.50",
        selected: false,
        uncertain: false,
      },
      {
        id: "line-dish-2",
        type: "purchase",
        description: "Tiramisu",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        unitPrice: "-6.00",
        quantity: "0",
        lineTotal: "0",
        selected: false,
        uncertain: false,
      },
    ],
    uncertainty: [],
    printedTotalMismatch: false,
  };

  // Selecting an unselected item with quantity "0" automatically sets quantity to "1"
  const selectedTiramisu = setReceiptLineSelected(draft, "line-dish-2", true);
  const tiramisuLine = selectedTiramisu.lines.find((l) =>
    l.id === "line-dish-2"
  );
  assert(tiramisuLine?.type === "purchase");
  assert(tiramisuLine.selected);
  assertEquals(tiramisuLine.quantity, "1");
  assertEquals(tiramisuLine.lineTotal, "-6");

  // Setting quantity to 3 multiplies unitPrice by 3
  const tripledPasta = setReceiptLineQuantity(draft, "line-dish-1", "3");
  const pastaLine = tripledPasta.lines.find((l) => l.id === "line-dish-1");
  assert(pastaLine?.type === "purchase");
  assert(pastaLine.selected, "Setting positive quantity selects the line");
  assertEquals(pastaLine.quantity, "3");
  assertEquals(pastaLine.lineTotal, "-43.5");

  // Setting quantity to "0" deselects the line and preserves single-unit price
  const zeroedPasta = setReceiptLineQuantity(tripledPasta, "line-dish-1", "0");
  const zeroPastaLine = zeroedPasta.lines.find((l) => l.id === "line-dish-1");
  assert(zeroPastaLine?.type === "purchase");
  assert(!zeroPastaLine.selected, "Zero quantity unselects the line");
  assertEquals(zeroPastaLine.quantity, undefined);
  assertEquals(zeroPastaLine.lineTotal, "-14.5");
});
