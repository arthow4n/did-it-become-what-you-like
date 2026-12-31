import { reuseReceiptArticles } from "../barcodes/receipt-reuse.ts";
import { exportDataset } from "../schema/index.ts";
import { importDataset } from "../migrations/index.ts";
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
  overlayInboxOnSnapshot,
  planMcpInboxIngestion,
} from "./index.ts";

const T0 = "2026-12-10T09:00:00.000Z";
const T1 = "2026-12-10T10:00:00.000Z";
const T2 = "2026-12-10T11:00:00.000Z";
const T3 = "2026-12-10T12:00:00.000Z";

function makeBaseDataset(): PortableDataset {
  const ident = buildProductIdentifier({
    rawValue: "0036000291452",
    symbology: "ean_13",
  });
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    format: DATASET_FORMAT,
    projects: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "project",
        id: "proj-main",
        name: "Main",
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
    ],
    expenses: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "expense",
        id: "exp-1",
        projectId: "proj-main",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        date: "2026-12-01",
        amount: "-45",
        currency: "SEK",
        description: "Milk",
        source: "receipt-line",
        receiptId: "rec-1",
        receiptLineId: "line-1",
      },
    ],
    receipts: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt",
        id: "rec-1",
        projectId: "proj-main",
        date: "2026-12-01",
        merchant: "ICA",
        currency: "SEK",
        printedTotal: "-45",
      },
    ],
    receiptPurchaseLines: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt-purchase-line",
        id: "line-1",
        receiptId: "rec-1",
        projectId: "proj-main",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        description: "Milk",
        lineTotal: "-45",
      },
    ],
    receiptAdjustments: [],
    barcodeObservations: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "barcode-observation",
        id: "bobs-existing",
        projectId: "proj-main",
        ownerType: "receipt",
        ownerId: "rec-1",
        rawValue: "0036000291452",
        symbology: "ean_13",
        identifierId: ident.id,
        captureOrigin: "camera",
        capturedAt: T0,
      },
    ],
    barcodeAssociations: [],
    productIdentifiers: [ident],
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
  };
}

test("overlay and ingestion replay all barcode ops without touching financial records (Scenarios 18, 23)", () => {
  const dataset = makeBaseDataset();
  const identId = dataset.productIdentifiers[0]!.id;
  const originalFinancial = JSON.stringify({
    expenses: dataset.expenses,
    receipts: dataset.receipts,
    lines: dataset.receiptPurchaseLines,
    adjustments: dataset.receiptAdjustments,
  });

  const ops: McpInboxOperation[] = [
    {
      opId: "op-add-obs",
      generation: 1,
      opType: "add_barcode_observations",
      createdAt: T1,
      projectId: "proj-main",
      ownerType: "receipt",
      ownerId: "rec-1",
      identifiers: [],
      observations: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-observation",
          id: "bobs-retro",
          projectId: "proj-main",
          ownerType: "receipt",
          ownerId: "rec-1",
          rawValue: "036000291452",
          symbology: "upc_a",
          identifierId: identId,
          captureOrigin: "mcp",
          capturedAt: T1,
        },
      ],
    },
    {
      opId: "op-assoc",
      generation: 1,
      opType: "mutate_barcode_associations",
      createdAt: T1,
      projectId: "proj-main",
      receiptId: "rec-1",
      upserts: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-association",
          id: "bass-1",
          projectId: "proj-main",
          receiptId: "rec-1",
          observationId: "bobs-existing",
          targetType: "receipt-purchase-line",
          targetId: "line-1",
          relationshipType: "exact_item",
          origin: "mcp",
          verificationStatus: "inferred",
          createdAt: T1,
          updatedAt: T1,
        },
      ],
      removals: [],
    },
    {
      opId: "op-attempt-fail",
      generation: 1,
      opType: "record_enrichment_attempt",
      createdAt: T1,
      items: [
        {
          identifierId: identId,
          attempt: {
            status: "not_found",
            researchedFields: ["name"],
            retryAfter: T3,
            lastOutcomeNote: "First lookup missed",
          },
        },
      ],
    },
    // Two separate metadata upserts targeting the same identifier must reuse one productId
    // and bump status from not_found -> partial when fields are populated.
    {
      opId: "op-enrich-1",
      generation: 1,
      opType: "upsert_product_metadata",
      createdAt: T2,
      items: [
        {
          identifierIds: [identId],
          productId: "prod-first",
          patch: {
            name: "Kleenex Original",
            fieldStatus: {
              name: {
                status: "documented",
                sources: [{ reference: "Catalog A", retrievedAt: T2 }],
              },
            },
          },
        },
      ],
    },
    {
      opId: "op-enrich-2",
      generation: 1,
      opType: "upsert_product_metadata",
      createdAt: T3,
      items: [
        {
          identifierIds: [identId],
          productId: "prod-duplicate-should-merge",
          patch: {
            brand: "Kleenex",
            fieldStatus: {
              brand: {
                status: "documented",
                sources: [{ reference: "Catalog B", retrievedAt: T3 }],
              },
            },
          },
        },
      ],
    },
    // Removal emits a tombstone during ingestion and drops it from overlay.
    {
      opId: "op-remove-assoc",
      generation: 1,
      opType: "mutate_barcode_associations",
      createdAt: T3,
      projectId: "proj-main",
      receiptId: "rec-1",
      upserts: [],
      removals: ["bass-1"],
      reviews: [
        {
          observationId: "bobs-existing",
          review: {
            status: "no_matching_line",
            reviewedAt: T3,
            reviewedBy: "mcp",
            reason: "Removed after verifying line was different item",
          },
        },
      ],
    },
  ];

  // Read-after-write overlay reflects every op immediately.
  const snapshot = buildMcpSnapshot(dataset, 1, T0);
  const overlaid = overlayInboxOnSnapshot(snapshot, ops);
  expect(overlaid.barcodeObservations).toHaveLength(2);
  expect(overlaid.barcodeAssociations).toHaveLength(0);
  expect(
    overlaid.barcodeObservations.find((o) => o.id === "bobs-existing")
      ?.associationReview?.status,
  ).toBe("no_matching_line");
  expect(overlaid.products).toHaveLength(1);
  expect(overlaid.products[0]).toMatchObject({
    id: "prod-first",
    name: "Kleenex Original",
    brand: "Kleenex",
  });
  expect(overlaid.productIdentifiers[0]?.enrichment?.status).toBe("partial");
  expect(overlaid.productIdentifiers[0]?.enrichment?.retryAfter)
    .toBeUndefined();

  // Ingestion produces records + tombstone for removed association, never financial writes.
  const plan = planMcpInboxIngestion(dataset, 1, ops, T3);
  expect(plan.acknowledgeOpIds).toHaveLength(ops.length);
  expect(plan.recordsToDelete).toEqual([
    { key: "bass-1", targetType: "barcode-association" },
  ]);
  expect(
    plan.recordsToPut.some((item) =>
      item.value.type === "tombstone" &&
      "targetId" in item.value &&
      item.value.targetId === "bass-1"
    ),
  ).toBe(true);
  expect(
    plan.recordsToPut.filter((item) =>
      ["expense", "receipt", "receipt-purchase-line", "receipt-adjustment"]
        .includes(item.value.type)
    ),
  ).toEqual([]);
  const ingestedProducts = plan.recordsToPut
    .filter((item) => item.value.type === "product")
    .map((item) => item.value);
  expect(ingestedProducts.at(-1)).toMatchObject({
    id: "prod-first",
    name: "Kleenex Original",
    brand: "Kleenex",
  });
  const ingestedIdent = plan.recordsToPut
    .filter((item) => item.value.type === "product-identifier")
    .map((item) => item.value)
    .at(-1);
  expect(ingestedIdent).toMatchObject({
    id: identId,
    productId: "prod-first",
    enrichment: expect.objectContaining({ status: "partial" }),
  });

  expect(
    JSON.stringify({
      expenses: dataset.expenses,
      receipts: dataset.receipts,
      lines: dataset.receiptPurchaseLines,
      adjustments: dataset.receiptAdjustments,
    }),
  ).toBe(originalFinancial);
});

test("ingestion gracefully skips barcode ops targeting deleted receipts and re-ingestion is idempotent", () => {
  const dataset = makeBaseDataset();
  const identId = dataset.productIdentifiers[0]!.id;
  const staleOp: McpInboxOperation = {
    opId: "op-deleted-receipt",
    generation: 1,
    opType: "add_barcode_observations",
    createdAt: T1,
    projectId: "proj-main",
    ownerType: "receipt",
    ownerId: "rec-missing",
    identifiers: [],
    observations: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "barcode-observation",
        id: "bobs-orphan",
        projectId: "proj-main",
        ownerType: "receipt",
        ownerId: "rec-missing",
        rawValue: "0036000291452",
        symbology: "ean_13",
        identifierId: identId,
        captureOrigin: "mcp",
        capturedAt: T1,
      },
    ],
  };

  const plan = planMcpInboxIngestion(dataset, 1, [staleOp], T2);
  expect(plan.acknowledgeOpIds).toEqual(["op-deleted-receipt"]);
  expect(plan.recordsToPut).toEqual([]);
  expect(plan.skippedWarnings.length).toBeGreaterThan(0);

  // Re-ingesting already-applied observation is a no-op with acknowledgement.
  const duplicateOp: McpInboxOperation = {
    ...staleOp,
    opId: "op-existing-obs",
    ownerId: "rec-1",
    observations: [dataset.barcodeObservations[0]!],
  };
  const dupPlan = planMcpInboxIngestion(dataset, 1, [duplicateOp], T2);
  expect(dupPlan.acknowledgeOpIds).toEqual(["op-existing-obs"]);
});

test("overlay and ingestion apply mutate_barcode_observations and calibrate_product_catalog while maintaining dataset integrity", async () => {
  const { parseCurrentDataset } = await import("../schema/index.ts");
  const base = makeBaseDataset();
  const identA = base.productIdentifiers[0]!;
  const identB = buildProductIdentifier({
    rawValue: "7310865004703",
    symbology: "ean_13",
  });
  const dataset: PortableDataset = {
    ...base,
    barcodeObservations: [
      ...base.barcodeObservations,
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "barcode-observation",
        id: "bobs-wrong",
        projectId: "proj-main",
        ownerType: "receipt",
        ownerId: "rec-1",
        rawValue: "7310865004703",
        symbology: "ean_13",
        identifierId: identB.id,
        captureOrigin: "mcp",
        capturedAt: T0,
      },
    ],
    barcodeAssociations: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "barcode-association",
        id: "bass-wrong",
        projectId: "proj-main",
        receiptId: "rec-1",
        observationId: "bobs-wrong",
        targetType: "receipt-purchase-line",
        targetId: "line-1",
        origin: "mcp",
        verificationStatus: "inferred",
        createdAt: T0,
        updatedAt: T0,
      },
    ],
    productIdentifiers: [
      {
        ...identA,
        productId: "prod-keep",
        enrichment: {
          status: "completed",
          attemptCount: 1,
          lastAttemptAt: T0,
          researchedFields: ["name", "brand"],
        },
      },
      { ...identB, productId: "prod-dup" },
    ],
    products: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "product",
        id: "prod-keep",
        name: "Wrong Name",
        brand: "ICA",
        fieldMeta: {
          name: { status: "inferred", sources: [], updatedAt: T0 },
        },
        createdAt: T0,
        updatedAt: T0,
      },
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "product",
        id: "prod-dup",
        name: "Right Name",
        externalReferences: [
          {
            kind: "article_number",
            value: "802.758.87",
            scope: "retailer:ikea",
          },
        ],
        fieldMeta: {
          name: { status: "verified", sources: [], updatedAt: T1 },
        },
        createdAt: T1,
        updatedAt: T1,
      },
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "product",
        id: "prod-orphan",
        name: "Orphan",
        fieldMeta: {},
        createdAt: T0,
        updatedAt: T0,
      },
    ],
  };

  const fixedIdent = buildProductIdentifier({
    rawValue: "0036000291452",
    symbology: "ean_13",
    scope: "retailer:ica",
  });
  const ops: McpInboxOperation[] = [
    {
      opId: "op-fix-obs",
      generation: 1,
      opType: "mutate_barcode_observations",
      createdAt: T2,
      identifiers: [fixedIdent],
      updates: [
        {
          observationId: "bobs-existing",
          identifierId: fixedIdent.id,
          productUrl: "https://handla.ica.se/p/1",
          fieldName: "artikelnummer",
        },
      ],
      removals: ["bobs-wrong"],
    },
    {
      opId: "op-cal-cat",
      generation: 1,
      opType: "calibrate_product_catalog",
      createdAt: T3,
      identifierUpdates: [
        { identifierId: identA.id, resetEnrichment: true },
      ],
      mergeProducts: [
        { sourceProductId: "prod-dup", targetProductId: "prod-keep" },
      ],
      productCalibrations: [
        { productId: "prod-keep", clearFields: ["brand"] },
      ],
      deleteProductIds: ["prod-orphan"],
    },
  ];

  // Verify overlay
  const snapshot = buildMcpSnapshot(dataset, 1, T1);
  const overlaid = overlayInboxOnSnapshot(snapshot, ops);
  expect(overlaid.barcodeObservations.map((o) => o.id)).toEqual([
    "bobs-existing",
  ]);
  expect(overlaid.barcodeObservations[0]?.identifierId).toBe(fixedIdent.id);
  expect(overlaid.barcodeAssociations).toEqual([]);
  expect(overlaid.products.map((p) => p.id)).toEqual(["prod-keep"]);
  expect(overlaid.products[0]?.name).toBe("Right Name");
  expect(overlaid.products[0]?.brand).toBeUndefined();
  expect(
    overlaid.productIdentifiers.find((i) => i.id === identA.id)?.enrichment,
  ).toBeUndefined();
  expect(
    overlaid.productIdentifiers.find((i) => i.id === identB.id)?.productId,
  ).toBe("prod-keep");

  // Verify ingestion + resulting dataset referential integrity via parseCurrentDataset
  const plan = planMcpInboxIngestion(dataset, 1, ops, T3);
  expect(plan.skippedWarnings).toEqual([]);
  expect(plan.recordsToDelete).toEqual(
    expect.arrayContaining([
      { key: "bobs-wrong", targetType: "barcode-observation" },
      { key: "bass-wrong", targetType: "barcode-association" },
      { key: "prod-dup", targetType: "product" },
      { key: "prod-orphan", targetType: "product" },
    ]),
  );

  // Materialize plan into dataset and validate with parseCurrentDataset.
  const deletedKeys = new Set(plan.recordsToDelete.map((d) => d.key));
  const putsById = new Map(plan.recordsToPut.map((p) => [p.key, p.value]));
  const applyCollection = <T extends { id: string; type: string }>(
    items: readonly T[],
  ) => {
    const map = new Map<string, T>();
    for (const item of items) {
      if (!deletedKeys.has(item.id)) map.set(item.id, item);
    }
    for (const [id, rec] of putsById.entries()) {
      if (items[0] && rec.type === items[0].type) {
        map.set(id, rec as unknown as T);
      }
    }
    return [...map.values()];
  };
  const nextDataset: PortableDataset = {
    ...dataset,
    barcodeObservations: applyCollection(dataset.barcodeObservations),
    barcodeAssociations: dataset.barcodeAssociations.filter((a) =>
      !deletedKeys.has(a.id)
    ),
    productIdentifiers: applyCollection(dataset.productIdentifiers),
    products: applyCollection(dataset.products),
    tombstones: [
      ...dataset.tombstones,
      ...plan.recordsToPut
        .filter((p) => p.value.type === "tombstone")
        .map((p) => p.value as PortableDataset["tombstones"][number]),
    ],
  };
  const validated = parseCurrentDataset(nextDataset);
  expect(validated.products.map((p) => p.id)).toEqual(["prod-keep"]);

  // Concurrent reference prevents deleting a product in planMcpInboxIngestion.
  const deleteStillLinkedPlan = planMcpInboxIngestion(
    dataset,
    1,
    [
      {
        opId: "op-del-linked",
        generation: 1,
        opType: "calibrate_product_catalog",
        createdAt: T3,
        deleteProductIds: ["prod-keep"],
      },
    ],
    T3,
  );
  expect(deleteStillLinkedPlan.recordsToDelete).toEqual([]);
  expect(deleteStillLinkedPlan.skippedWarnings.length).toBe(1);
});

test("verified history reuses only scoped articles and survives inbox and portable round trips", () => {
  const data = makeBaseDataset();
  const meta = { status: "verified" as const, updatedAt: T0, sources: [] };
  const product = {
    id: "test-product",
    type: "product" as const,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    name: "Fixture",
    variant: "Plain",
    package: { rawText: "1 L" },
    fieldMeta: {
      name: meta,
      variant: meta,
      package: meta,
      externalReferences: meta,
    },
    externalReferences: [{
      kind: "article_number",
      scope: "retailer:ica",
      value: "0007",
    }],
    createdAt: T0,
    updatedAt: T0,
  };
  data.products.push(product);
  data.productIdentifiers[0]!.productId = product.id;
  data.receiptPurchaseLines[0]!.description = "Fixture Plain 1 L";
  data.barcodeAssociations.push({
    id: "verified-link",
    type: "barcode-association",
    schemaVersion: CURRENT_SCHEMA_VERSION,
    receiptId: "rec-1",
    projectId: "proj-main",
    targetId: "line-1",
    targetType: "receipt-purchase-line",
    observationId: "bobs-existing",
    relationshipType: "exact_item",
    verificationStatus: "verified",
  });
  const original = structuredClone(data);
  const receipt = {
    ...data.receipts[0]!,
    id: "receipt-repeat",
    printedTotal: "-36",
  };
  const lines = [
    "Fixture Plain 1 L",
    "Fixture Plain 1 L Art.nr 0007",
    "Fixture Plain",
    "Fixture Plain 2 L Art.nr 0007",
    "Fixture Lime 1 L Art.nr 0007",
    "Fixture Plain 1 L Art.nr 7",
  ].map((description, i) => ({
    ...data.receiptPurchaseLines[0]!,
    receiptId: receipt.id,
    id: "repeat-" + i,
    description,
    lineTotal: "-6",
  }));
  let n = 0;
  const run = (merchant = "ICA") =>
    reuseReceiptArticles(
      { ...data, purchaseLines: data.receiptPurchaseLines },
      { ...receipt, merchant },
      lines,
      [],
      [],
      T1,
      (kind) => kind + "-" + (++n),
    );
  const reuse = run();
  expect(reuse.observations).toMatchObject([{
    rawValue: "0007",
    captureOrigin: "catalog_reuse",
    metadata: { source: "external_reference" },
  }]);
  expect(reuse.associations).toMatchObject([{
    targetId: "repeat-0",
    metadata: { evidence: "verified_history" },
  }, { targetId: "repeat-1", metadata: { evidence: "printed_article" } }]);
  expect(data).toEqual(original);
  expect(run("Coop").observations).toEqual([]);
  const op: McpInboxOperation = {
    opId: "op-repeat",
    generation: 1,
    opType: "add_receipt",
    createdAt: T1,
    receipt,
    purchaseLines: lines,
    adjustments: [],
    ...reuse,
  };
  const plan = planMcpInboxIngestion(data, 1, [op], T2);
  expect(plan.acknowledgeOpIds).toEqual(["op-repeat"]);
  for (
    const record of [
      ...lines,
      ...reuse.observations,
      ...reuse.associations,
      ...reuse.identifiers,
    ]
  ) expect(plan.recordsToPut).toContainEqual({ key: record.id, value: record });
  const next = {
    ...data,
    receipts: [...data.receipts, receipt],
    receiptPurchaseLines: [...data.receiptPurchaseLines, ...lines],
    productIdentifiers: [...data.productIdentifiers, ...reuse.identifiers],
    barcodeObservations: [...data.barcodeObservations, ...reuse.observations],
    barcodeAssociations: [...data.barcodeAssociations, ...reuse.associations],
  };
  const restored = importDataset(exportDataset(next));
  expect(restored.barcodeObservations).toEqual(
    expect.arrayContaining(next.barcodeObservations),
  );
  expect(restored.barcodeAssociations).toEqual(
    expect.arrayContaining(next.barcodeAssociations),
  );
  data.barcodeAssociations[0]!.verificationStatus = "inferred";
  expect(run().associations.map((a) => a.targetId)).toEqual(["repeat-1"]);
  data.products.push({
    ...product,
    id: "duplicate",
    package: { rawText: "2 L" },
  });
  expect(run().observations).toEqual([]);
});
