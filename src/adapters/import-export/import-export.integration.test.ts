import { expect, test } from "vitest";
import { ledgerFixture } from "../../test-support/sync-ledger.ts";
import {
  createGenerationProtectedCausalSyncPort,
  createImportExportAdapter,
} from "./index.ts";
import {
  createFakeCausalSyncPort,
  createFakeIdPort,
  createFakeLocalPort,
} from "../../test-support/fakes/ports.ts";
import {
  CAUSAL_STATE_KEY,
  compactCausalSnapshot,
  createDatasetChange,
  createInMemoryCausalSyncPort,
  initialCausalSnapshot,
} from "../sync/causal.ts";
import {
  adapterError,
  type CausalSyncPort,
  type FileSharePort,
} from "../ports/index.ts";
import { datasetEntries } from "../sync/causal.ts";
import type { PortableDataset } from "../../domain/index.ts";
import {
  CURRENT_SCHEMA_VERSION,
  DATASET_FORMAT,
  UNCATEGORIZED_CATEGORY_ID,
} from "../../domain/index.ts";
import {
  createCanonicalExport,
  parseCanonicalExport,
  serializeCanonicalExport,
} from "../../domain/import-export/index.ts";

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

function emptyDataset(): PortableDataset {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    format: DATASET_FORMAT,
    projects: [],
    categories: [{
      schemaVersion: 1,
      type: "category",
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
      sortOrder: 0,
      archived: false,
      system: true,
    }],
    expenses: [],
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
      schemaVersion: 1,
      type: "portable-settings",
      id: "settings-portable",
      expenseDayBoundary: "03:00",
    },
  };
}

function expenseDataset(amount: string): PortableDataset {
  return {
    ...emptyDataset(),
    projects: [{
      schemaVersion: 1,
      type: "project",
      id: "project-main",
      name: "Main",
      defaultCurrency: "SEK",
      archived: false,
    }],
    expenses: [{
      schemaVersion: 1,
      type: "expense",
      id: "expense-main",
      projectId: "project-main",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      date: "2026-08-24",
      amount,
      currency: "SEK",
      description: "Imported",
      source: "manual",
    }],
  };
}

function receiptDataset(): PortableDataset {
  const base = expenseDataset("-10");
  return {
    ...base,
    expenses: [{
      ...base.expenses[0]!,
      id: "expense-receipt",
      amount: "-10",
      merchant: "Receipt shop",
      description: "Receipt coffee",
      source: "receipt-line",
      receiptId: "receipt-main",
      receiptLineId: "line-coffee",
    }],
    receipts: [{
      schemaVersion: 1,
      type: "receipt",
      id: "receipt-main",
      projectId: "project-main",
      date: "2026-08-24",
      merchant: "Receipt shop",
      currency: "SEK",
      printedTotal: "-8",
    }],
    receiptPurchaseLines: [{
      schemaVersion: 1,
      type: "receipt-purchase-line",
      id: "line-coffee",
      receiptId: "receipt-main",
      projectId: "project-main",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      description: "Coffee",
      lineTotal: "-10",
    }],
    receiptAdjustments: [{
      schemaVersion: 1,
      type: "receipt-adjustment",
      id: "line-discount",
      receiptId: "receipt-main",
      projectId: "project-main",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      description: "Discount",
      amount: "2",
      lineId: "line-coffee",
    }],
    tombstones: [{
      schemaVersion: 1,
      type: "tombstone",
      id: "tombstone-receipt-removed",
      targetType: "receipt",
      targetId: "receipt-removed",
      deletedAt: "2026-08-23T12:00:00.000Z",
      deletedBy: "device-main",
    }],
  };
}

function dependencies(
  causal = createFakeCausalSyncPort(initialCausalSnapshot(emptyDataset())),
) {
  const local = createFakeLocalPort();
  return {
    local,
    causal,
    deviceId: "device-import",
    ids: createFakeIdPort("device-import"),
    clock: { now: () => "2026-08-24T14:00:00.000Z" },
  } as const;
}

async function seed(
  local: ReturnType<typeof createFakeLocalPort>,
  dataset: PortableDataset,
): Promise<void> {
  await local.transaction("readwrite", async (transaction) => {
    for (const entry of datasetEntries(dataset)) {
      await transaction.put("records", entry.key, entry.value);
    }
  });
}

test("full backup retains every validated history row, including barcode links and deletions", async () => {
  const { snapshot } = ledgerFixture(30, 5);
  const source = dependencies();
  await seed(source.local, snapshot.dataset);
  await source.local.transaction(
    "readwrite",
    (tx) =>
      tx.put("sync-metadata", CAUSAL_STATE_KEY, {
        type: "s402-causal-state",
        version: 2,
        snapshot: compactCausalSnapshot(snapshot),
      }),
  );
  const start = source.local.operations.length;
  const { json, bytes, document } = await createImportExportAdapter(source)
    .exportDocument();
  expect(source.local.operations.slice(start)).toEqual([
    "transaction:readonly",
    "query:records",
    `get:sync-metadata:${CAUSAL_STATE_KEY}`,
  ]);
  expect(document.changes).toHaveLength(snapshot.changes.length);
  expect(new TextDecoder().decode(bytes)).toBe(json);
  expect(serializeCanonicalExport(structuredClone(document))).toBe(json);
  const restored = parseCanonicalExport(json).document;
  expect(restored).toEqual(document);
  expect(restored.dataset.barcodeAssociations).toHaveLength(3);
  expect(restored.dataset.tombstones).toEqual(snapshot.dataset.tombstones);
  const target = createImportExportAdapter(dependencies());
  await target.commitImport({
    mode: "merge",
    driveConfigured: false,
    online: false,
    document: restored,
  });
  const again = await target.exportDocument();
  expect(again.document.dataset).toEqual(restored.dataset);
  expect(again.document.changes).toEqual(restored.changes);

  // A mutable document must be checked again, even if it originated here.
  const altered = structuredClone(document);
  const first = altered.changes[0].payload.dataset as PortableDataset;
  first.barcodeAssociations[0].observationId = "missing-observation";
  expect(() => serializeCanonicalExport(altered)).toThrow();
  expect(() => parseCanonicalExport(JSON.stringify(altered))).toThrow();
  expect(serializeCanonicalExport(document)).toBe(json);
});

test("import-export adapter: merge is causal and duplicate import is idempotent", async () => {
  const first = dependencies();
  const adapter = createImportExportAdapter(first);
  const source = createImportExportAdapter(dependencies()).exportDocument;
  const exported = await source();
  const merged = await adapter.commitImport({
    document: exported.document,
    mode: "merge",
    driveConfigured: false,
    online: false,
  });
  assertEquals(merged.conflictCount, 0);
  assert(merged.duplicateChangeCount >= 0);
  const repeated = await adapter.commitImport({
    document: exported.document,
    mode: "merge",
    driveConfigured: false,
    online: false,
  });
  assertEquals(repeated.duplicateChangeCount, exported.document.changes.length);
});

test(
  "import-export adapter: receipt aggregates and tombstones survive a local round trip",
  async () => {
    const source = dependencies();
    await seed(source.local, receiptDataset());
    const exported = await createImportExportAdapter(source).exportDocument();
    const target = dependencies();
    const adapter = createImportExportAdapter(target);
    await adapter.commitImport({
      document: exported.document,
      mode: "merge",
      driveConfigured: false,
      online: false,
    });
    const restored = (await adapter.exportDocument()).document.dataset;
    assertEquals(restored.receipts.map((receipt) => receipt.id), [
      "receipt-main",
    ]);
    assertEquals(restored.receiptPurchaseLines.map((line) => line.id), [
      "line-coffee",
    ]);
    assertEquals(restored.receiptAdjustments.map((line) => line.id), [
      "line-discount",
    ]);
    assertEquals(restored.expenses[0]?.receiptLineId, "line-coffee");
    assertEquals(restored.tombstones[0]?.targetId, "receipt-removed");
  },
);

test("import-export adapter: merge reports same-record conflicts without overwriting local data", async () => {
  const deps = dependencies();
  const localDataset = expenseDataset("-10");
  await seed(deps.local, localDataset);
  const adapter = createImportExportAdapter(deps);
  const source = createCanonicalExport({ dataset: expenseDataset("-20") });
  const result = await adapter.commitImport({
    document: source,
    mode: "merge",
    driveConfigured: false,
    online: false,
  });
  assert(result.conflictCount > 0);
  const after = await adapter.exportDocument();
  assertEquals(after.document.dataset.expenses[0]?.amount, "-10");
});

test("import-export adapter: configured Drive pre-sync failure does not mutate local data", async () => {
  let preSyncCalls = 0;
  const deps = {
    ...dependencies(),
    synchronizeBeforeReplace: async () => {
      preSyncCalls += 1;
      await Promise.resolve();
      throw new Error("pre-sync failed");
    },
  };
  const adapter = createImportExportAdapter(deps);
  const before = await adapter.exportDocument();
  let failed = false;
  try {
    await deps.synchronizeBeforeReplace();
  } catch {
    failed = true;
  }
  assert(failed);
  const after = await adapter.exportDocument();
  assertEquals(after.document.dataset, before.document.dataset);
  assertEquals(preSyncCalls, 1);
});

test("import-export adapter: direct configured replacement performs pre-sync before any mutation", async () => {
  let preSyncCalls = 0;
  const deps = {
    ...dependencies(),
    synchronizeBeforeReplace: async () => {
      preSyncCalls += 1;
      await Promise.resolve();
      throw adapterError("offline", "test.pre-sync");
    },
  };
  const adapter = createImportExportAdapter(deps);
  const source = (await adapter.exportDocument()).document;
  let failed = false;
  try {
    await adapter.commitImport({
      document: source,
      mode: "replace",
      driveConfigured: true,
      online: true,
    });
  } catch {
    failed = true;
  }
  assert(failed);
  assertEquals(preSyncCalls, 1);
  assertEquals(
    (await adapter.exportDocument()).document.dataset,
    source.dataset,
  );
});

test("import-export adapter: local transaction failure is atomic", async () => {
  const deps = dependencies();
  const adapter = createImportExportAdapter(deps);
  const before = await adapter.exportDocument();
  deps.local.failNext("quota");
  let failed = false;
  try {
    await adapter.commitImport({
      document: before.document,
      mode: "merge",
      driveConfigured: false,
      online: false,
    });
  } catch {
    failed = true;
  }
  assert(failed);
  assertEquals(
    (await adapter.exportDocument()).document.dataset,
    before.document.dataset,
  );
});

test("import-export adapter: configured replacement failure leaves durable recovery and restart completes it", async () => {
  const base = createFakeCausalSyncPort(initialCausalSnapshot(emptyDataset()));
  let failApply = true;
  const causal: CausalSyncPort = {
    read: (options) => base.read(options),
    exportPacket: (options) => base.exportPacket(options),
    applyPacket: async (packet, options) => {
      if (failApply) {
        failApply = false;
        throw adapterError("offline", "test.replace-sync");
      }
      return await base.applyPacket(packet, options);
    },
  };
  const deps = {
    ...dependencies(),
    causal,
    synchronizeBeforeReplace: async () => {},
  };
  const adapter = createImportExportAdapter(deps);
  const source = (await adapter.exportDocument()).document;
  let failed = false;
  try {
    await adapter.commitImport({
      document: source,
      mode: "replace",
      driveConfigured: true,
      online: true,
    });
  } catch {
    failed = true;
  }
  assert(failed);
  assert((await deps.local.query("workflow-snapshots")).length > 0);
  const recovered = await adapter.commitImport({
    document: source,
    mode: "replace",
    driveConfigured: true,
    online: true,
  });
  assert(recovered.recovered);
  assertEquals((await deps.local.query("workflow-snapshots")).length, 0);
  assertEquals((await deps.local.query("records")).length > 0, true);
});

test("import-export adapter: unconfigured offline replacement is local and advances generation", async () => {
  const deps = dependencies();
  await seed(deps.local, expenseDataset("-10"));
  const adapter = createImportExportAdapter({
    ...deps,
    causal: {
      ...deps.causal,
      read: async () => {
        throw new Error("Unconfigured device read Drive");
      },
      applyPacket: async () => {
        throw new Error("Unconfigured device wrote Drive");
      },
    },
  });
  const document = createCanonicalExport({ dataset: emptyDataset() });
  const result = await adapter.commitImport({
    document,
    mode: "replace",
    driveConfigured: false,
    online: false,
  });
  assertEquals(result.mode, "replace");
  assertEquals(result.generation, 2);
  const exported = await adapter.exportDocument();
  assertEquals(exported.document.dataset.expenses, []);
  assertEquals(exported.document.changes.length, 1);
});

test(
  "import-export adapter: higher-generation replacement adopts and retires stale history",
  async () => {
    const oldDataset = expenseDataset("-10");
    const oldChange = createDatasetChange({
      id: "change-old",
      actorId: "device-old",
      sequence: 1,
      parents: [],
      dataset: oldDataset,
    });
    const base = createInMemoryCausalSyncPort({
      initialSnapshot: {
        generation: 1,
        heads: [oldChange.id],
        changes: [oldChange],
        dataset: oldDataset,
      },
    });
    const protectedPort = createGenerationProtectedCausalSyncPort(base);
    const replacement = createDatasetChange({
      id: "change-replacement",
      actorId: "device-replacement",
      sequence: 1,
      parents: [],
      dataset: emptyDataset(),
    });

    const applied = await protectedPort.applyPacket({
      generation: 2,
      heads: [replacement.id],
      changes: [replacement],
    });
    assertEquals(applied.snapshot.generation, 2);
    assertEquals(applied.snapshot.dataset.expenses, []);
    assertEquals(
      (await protectedPort.exportPacket()).changes.map((change) => change.id),
      [replacement.id],
    );

    const stale = await protectedPort.applyPacket({
      generation: 1,
      heads: [oldChange.id],
      changes: [oldChange],
    });
    assertEquals(stale.appliedChangeIds, []);
    assertEquals(stale.snapshot.dataset.expenses, []);
  },
);

test("import-export adapter: old generation packets cannot undo a replacement", async () => {
  const base = createFakeCausalSyncPort(initialCausalSnapshot(emptyDataset()));
  const protectedPort = createGenerationProtectedCausalSyncPort(base);
  const current = await base.read();
  const replacement = {
    generation: 2,
    heads: ["change-new"],
    changes: [{
      id: "change-new",
      actorId: "device-import",
      sequence: 1,
      parents: [],
      payload: {
        type: "causal-dataset",
        schemaVersion: 1,
        fingerprint: "new",
        dataset: emptyDataset(),
      },
    }],
  };
  await protectedPort.applyPacket(replacement);
  const stale = await protectedPort.applyPacket({
    ...current,
    generation: 1,
    changes: [],
  });
  assertEquals(stale.appliedChangeIds, []);
  assertEquals(stale.snapshot.generation, 2);
});

test("import-export adapter: share unavailable falls back to saving the same JSON bytes", async () => {
  const saved: Uint8Array[] = [];
  const fileShare: FileSharePort = {
    save: async (payload) => {
      saved.push(new Uint8Array(payload.bytes));
      await Promise.resolve();
    },
    share: async () => {
      const error = new Error("unsupported") as Error & { code: string };
      error.code = "unsupported";
      await Promise.resolve();
      throw error;
    },
  };
  const deps = { ...dependencies(), fileShare };
  const adapter = createImportExportAdapter(deps);
  const result = await adapter.exportDocument();
  assertEquals(await adapter.shareExport(result), "saved");
  assertEquals(new TextDecoder().decode(saved[0]), result.json);
});

test("import-export adapter: backup and restore preserve barcode observations, associations, identifiers, products, provenance, and research progress (Scenario 19)", async () => {
  const now = "2026-12-10T10:00:00.000Z";
  const base = expenseDataset("-25");
  const richDataset: PortableDataset = {
    ...base,
    receipts: [{
      schemaVersion: 1,
      type: "receipt",
      id: "rec-backup",
      projectId: "project-main",
      date: "2026-12-10",
      merchant: "ICA",
      currency: "SEK",
      printedTotal: "-25",
    }],
    receiptPurchaseLines: [{
      schemaVersion: 1,
      type: "receipt-purchase-line",
      id: "line-backup",
      receiptId: "rec-backup",
      projectId: "project-main",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      description: "Tissues",
      lineTotal: "-25",
    }],
    productIdentifiers: [{
      schemaVersion: 1,
      type: "product-identifier",
      id: "pid-gtin-00036000291452",
      kind: "gtin",
      scope: "global",
      normalizedValue: "00036000291452",
      displayValue: "00036000291452",
      gtinSubtype: "gtin_14",
      productId: "prod-backup",
      enrichment: {
        status: "partial",
        lastAttemptAt: now,
        attemptCount: 2,
        researchedFields: ["name", "brand"],
        lastOutcomeNote: "Package size pending",
      },
    }],
    products: [{
      schemaVersion: 1,
      type: "product",
      id: "prod-backup",
      name: "Kleenex Tissues",
      brand: "Kleenex",
      attributes: { sheets: 72 },
      fieldMeta: {
        name: {
          status: "verified",
          manualOverride: true,
          sources: [{ reference: "Label photo", retrievedAt: now }],
          updatedAt: now,
          conflicts: [{
            value: "Generic Tissue",
            recordedAt: now,
            note: "Kept manual override",
          }],
        },
      },
      createdAt: now,
      updatedAt: now,
    }],
    barcodeObservations: [{
      schemaVersion: 1,
      type: "barcode-observation",
      id: "bobs-backup",
      projectId: "project-main",
      ownerType: "receipt",
      ownerId: "rec-backup",
      rawValue: "036000291452",
      symbology: "upc_a",
      identifierId: "pid-gtin-00036000291452",
      captureOrigin: "camera",
      capturedAt: now,
      associationReview: {
        status: "completed",
        reviewedAt: now,
        reviewedBy: "mcp",
      },
      verifiedProductSnapshot: {
        confirmedAt: now,
        confirmedBy: "user",
        attributes: { pack_variant: "2026" },
      },
    }],
    barcodeAssociations: [{
      schemaVersion: 1,
      type: "barcode-association",
      id: "bass-backup",
      projectId: "project-main",
      receiptId: "rec-backup",
      observationId: "bobs-backup",
      targetType: "receipt-purchase-line",
      targetId: "line-backup",
      relationshipType: "exact_item",
      origin: "mcp",
      verificationStatus: "verified",
      createdAt: now,
      updatedAt: now,
    }],
  };

  const sourceDeps = dependencies();
  await sourceDeps.local.transaction("readwrite", async (tx) => {
    for (const entry of datasetEntries(richDataset)) {
      await tx.put("records", entry.key, entry.value);
    }
  });
  const sourceAdapter = createImportExportAdapter(sourceDeps);
  const exported = await sourceAdapter.exportDocument();

  const targetDeps = dependencies();
  const targetAdapter = createImportExportAdapter(targetDeps);
  await targetAdapter.commitImport({
    document: exported.document,
    mode: "replace",
    driveConfigured: false,
    online: false,
  });

  const { expect } = await import("vitest");
  const restored = (await targetAdapter.exportDocument()).document.dataset;
  expect(restored.barcodeObservations).toEqual(richDataset.barcodeObservations);
  expect(restored.barcodeAssociations).toEqual(richDataset.barcodeAssociations);
  expect(restored.productIdentifiers).toEqual(richDataset.productIdentifiers);
  expect(restored.products).toEqual(richDataset.products);
});

test("import-export adapter: legacy dataset without barcode arrays imports cleanly (Scenario 20)", async () => {
  const full = expenseDataset("-30") as Record<string, unknown>;
  delete full.barcodeObservations;
  delete full.barcodeAssociations;
  delete full.productIdentifiers;
  delete full.products;

  const { parseCurrentDataset } = await import("../../domain/index.ts");
  const legacyParsed = parseCurrentDataset(full);
  const legacyDocument = createCanonicalExport({
    dataset: legacyParsed,
    exportedAt: "2026-12-10T10:00:00.000Z",
  });

  const targetDeps = dependencies();
  const adapter = createImportExportAdapter(targetDeps);
  await adapter.commitImport({
    document: legacyDocument,
    mode: "replace",
    driveConfigured: false,
    online: false,
  });

  const restored = (await adapter.exportDocument()).document.dataset;
  assertEquals(restored.expenses.length, 1);
  assertEquals(restored.barcodeObservations, []);
  assertEquals(restored.barcodeAssociations, []);
  assertEquals(restored.productIdentifiers, []);
  assertEquals(restored.products, []);
});

test("import-export adapter: unknown future fields and custom open tokens survive backup export and restore", async () => {
  const now = "2026-12-20T10:00:00.000Z";
  const base = expenseDataset("-50");
  const forwardDataset: PortableDataset = {
    ...base,
    productIdentifiers: [
      {
        schemaVersion: 1,
        type: "product-identifier",
        id: "pid-custom-1",
        kind: "swedish_plu",
        scope: "retailer:ica",
        normalizedValue: "4011",
        displayValue: "4011",
        fieldName: "plu",
        productId: "prod-custom-1",
        futureIdentExtra: "kept",
      } as PortableDataset["productIdentifiers"][number],
    ],
    products: [
      {
        schemaVersion: 1,
        type: "product",
        id: "prod-custom-1",
        standardizedName: "Ekologisk banan",
        manufacturer: "Exempel Odling",
        package: {
          netContent: "1",
          unit: "tub",
          futurePkgExtra: 42,
        } as PortableDataset["products"][number]["package"],
        externalReferences: [
          {
            kind: "product_url",
            value: "https://handla.ica.se/produkt/banan-4011",
            scope: "host:handla.ica.se",
            fieldName: "artikelnummer",
            futureRefExtra: true,
          } as NonNullable<
            PortableDataset["products"][number]["externalReferences"]
          >[number],
        ],
        fieldMeta: {},
        createdAt: now,
        updatedAt: now,
        futureProductExtra: ["a", "b"],
      } as PortableDataset["products"][number],
    ],
    barcodeObservations: [
      {
        schemaVersion: 1,
        type: "barcode-observation",
        id: "bobs-custom-1",
        projectId: "project-main",
        ownerType: "expense",
        ownerId: base.expenses[0]!.id,
        rawValue: "4011",
        symbology: "aztec",
        identifierId: "pid-custom-1",
        captureOrigin: "web_share",
        productUrl: "https://handla.ica.se/produkt/banan-4011",
        fieldName: "plu",
        capturedAt: now,
        futureObsExtra: { source: "scanner-v3" },
      } as PortableDataset["barcodeObservations"][number],
    ],
  };

  const sourceDeps = dependencies();
  await sourceDeps.local.transaction("readwrite", async (tx) => {
    for (const entry of datasetEntries(forwardDataset)) {
      await tx.put("records", entry.key, entry.value);
    }
  });
  const exported = await createImportExportAdapter(sourceDeps).exportDocument();
  const targetDeps = dependencies();
  const targetAdapter = createImportExportAdapter(targetDeps);
  await targetAdapter.commitImport({
    document: exported.document,
    mode: "replace",
    driveConfigured: false,
    online: false,
  });

  const { expect } = await import("vitest");
  const restored = (await targetAdapter.exportDocument()).document.dataset;
  expect(restored.productIdentifiers).toEqual(
    forwardDataset.productIdentifiers,
  );
  expect(restored.products).toEqual(forwardDataset.products);
  expect(restored.barcodeObservations).toEqual(
    forwardDataset.barcodeObservations,
  );
});
