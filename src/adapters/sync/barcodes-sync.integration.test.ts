import { expect, test } from "vitest";
import { buildProductIdentifier } from "../../domain/barcodes/index.ts";
import {
  CURRENT_SCHEMA_VERSION,
  DATASET_FORMAT,
  type PortableDataset,
  UNCATEGORIZED_CATEGORY_ID,
} from "../../domain/index.ts";
import type { CausalSnapshot } from "../ports/sync.ts";
import { createDatasetChange, mergeCausalSnapshots } from "./causal.ts";

const T0 = "2026-12-10T09:00:00.000Z";
const T1 = "2026-12-10T10:00:00.000Z";

function baseDataset(): PortableDataset {
  const ident = buildProductIdentifier({
    rawValue: "0036000291452",
    symbology: "ean_13",
  });
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    format: DATASET_FORMAT,
    projects: [{
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "project",
      id: "proj-sync",
      name: "Sync",
      defaultCurrency: "SEK",
      archived: false,
    }],
    categories: [{
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "category",
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
      sortOrder: 0,
      archived: false,
      system: true,
    }],
    expenses: [{
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "expense",
      id: "exp-base",
      projectId: "proj-sync",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      date: "2026-12-01",
      amount: "-40",
      currency: "SEK",
      merchant: "ICA",
      description: "Bread",
      source: "manual",
    }],
    receipts: [{
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "receipt",
      id: "rec-sync",
      projectId: "proj-sync",
      date: "2026-12-01",
      merchant: "ICA",
      currency: "SEK",
      printedTotal: "-25",
    }],
    receiptPurchaseLines: [{
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "receipt-purchase-line",
      id: "line-sync",
      receiptId: "rec-sync",
      projectId: "proj-sync",
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      description: "Tissues",
      lineTotal: "-25",
    }],
    receiptAdjustments: [],
    barcodeObservations: [{
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "barcode-observation",
      id: "bobs-sync",
      projectId: "proj-sync",
      ownerType: "receipt",
      ownerId: "rec-sync",
      rawValue: "0036000291452",
      symbology: "ean_13",
      identifierId: ident.id,
      captureOrigin: "camera",
      capturedAt: T0,
    }],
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

test("two-device causal sync preserves financial records, syncs enrichment, and prevents a stale device from erasing newer metadata (Scenario 18)", () => {
  const base = baseDataset();
  const ident = base.productIdentifiers[0]!;

  // Device A receives enriched product metadata, identifier link, and association.
  const enriched: PortableDataset = {
    ...base,
    barcodeAssociations: [{
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "barcode-association",
      id: "bass-sync",
      projectId: "proj-sync",
      receiptId: "rec-sync",
      observationId: "bobs-sync",
      targetType: "receipt-purchase-line",
      targetId: "line-sync",
      relationshipType: "exact_item",
      origin: "mcp",
      verificationStatus: "verified",
      createdAt: T1,
      updatedAt: T1,
    }],
    productIdentifiers: [{
      ...ident,
      productId: "prod-kleenex",
      enrichment: {
        status: "completed",
        lastAttemptAt: T1,
        attemptCount: 1,
        researchedFields: ["name", "brand"],
      },
    }],
    products: [{
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "product",
      id: "prod-kleenex",
      name: "Kleenex Original",
      brand: "Kleenex",
      attributes: { sheets: 72 },
      fieldMeta: {
        name: {
          status: "verified",
          manualOverride: true,
          sources: [{ reference: "Manual check", retrievedAt: T1 }],
          updatedAt: T1,
        },
      },
      createdAt: T1,
      updatedAt: T1,
    }],
  };

  // Device B is stale (branched from base without enrichment) and records an unrelated expense.
  const staleWithNewExpense: PortableDataset = {
    ...base,
    expenses: [
      ...base.expenses,
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "expense",
        id: "exp-offline",
        projectId: "proj-sync",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        date: "2026-12-02",
        amount: "-15",
        currency: "SEK",
        merchant: "Bakery",
        description: "Bun",
        source: "manual",
      },
    ],
  };

  const baseChange = createDatasetChange({
    id: "change-base",
    actorId: "device-a",
    sequence: 1,
    parents: [],
    dataset: base,
  });
  const enrichChange = createDatasetChange({
    id: "change-enrich",
    actorId: "device-a",
    sequence: 2,
    parents: [baseChange.id],
    dataset: enriched,
  });
  const staleChange = createDatasetChange({
    id: "change-stale",
    actorId: "device-b",
    sequence: 1,
    parents: [baseChange.id],
    dataset: staleWithNewExpense,
  });

  const snapEnriched: CausalSnapshot = {
    generation: 1,
    heads: [enrichChange.id],
    changes: [baseChange, enrichChange],
    dataset: enriched,
  };
  const snapStale: CausalSnapshot = {
    generation: 1,
    heads: [staleChange.id],
    changes: [baseChange, staleChange],
    dataset: staleWithNewExpense,
  };

  const merged = mergeCausalSnapshots(snapEnriched, snapStale);
  expect(merged.conflicts).toEqual([]);
  expect(merged.snapshot.dataset.expenses.map((e) => e.id).sort()).toEqual([
    "exp-base",
    "exp-offline",
  ]);
  expect(merged.snapshot.dataset.barcodeObservations).toHaveLength(1);
  expect(merged.snapshot.dataset.barcodeAssociations).toHaveLength(1);
  expect(merged.snapshot.dataset.productIdentifiers[0]?.productId).toBe(
    "prod-kleenex",
  );
  expect(merged.snapshot.dataset.products[0]).toMatchObject({
    id: "prod-kleenex",
    name: "Kleenex Original",
    attributes: { sheets: 72 },
  });
});

test("two-device causal sync preserves unknown future fields, productUrl, standardizedName, and custom identifier kinds", () => {
  const base = baseDataset();
  const customIdent = buildProductIdentifier({
    rawValue: "SW-44-3456",
    symbology: "custom_label_v2",
    kind: "swedish_plu",
    scope: "retailer:clas-ohlson",
    fieldName: "art.nr",
  });
  const extended: PortableDataset = {
    ...base,
    productIdentifiers: [
      ...base.productIdentifiers,
      {
        ...customIdent,
        productId: "prod-ext",
        futureIdentifierFlag: true,
      } as PortableDataset["productIdentifiers"][number],
    ],
    barcodeObservations: [
      ...base.barcodeObservations,
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "barcode-observation",
        id: "bobs-ext",
        projectId: "proj-sync",
        ownerType: "receipt",
        ownerId: "rec-sync",
        rawValue: "SW-44-3456",
        symbology: "custom_label_v2",
        identifierId: customIdent.id,
        captureOrigin: "mcp",
        productUrl: "https://www.clasohlson.com/se/p/44-3456",
        fieldName: "art.nr",
        capturedAt: T1,
        futureObsField: { nested: [1, "two"] },
      } as PortableDataset["barcodeObservations"][number],
    ],
    products: [
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "product",
        id: "prod-ext",
        standardizedName: "Example Tool 200mm",
        manufacturer: "Maker AB",
        externalReferences: [
          {
            kind: "varunummer",
            value: "11402",
            scope: "retailer:systembolaget",
            futureRefField: "keep-me",
          } as NonNullable<
            PortableDataset["products"][number]["externalReferences"]
          >[number],
        ],
        fieldMeta: {},
        createdAt: T1,
        updatedAt: T1,
        futureProductField: "preserved",
      } as PortableDataset["products"][number],
    ],
  };

  const baseChange = createDatasetChange({
    id: "change-base-ext",
    actorId: "device-a",
    sequence: 1,
    parents: [],
    dataset: base,
  });
  const extChange = createDatasetChange({
    id: "change-ext",
    actorId: "device-a",
    sequence: 2,
    parents: [baseChange.id],
    dataset: extended,
  });
  const peerChange = createDatasetChange({
    id: "change-peer",
    actorId: "device-b",
    sequence: 1,
    parents: [baseChange.id],
    dataset: base,
  });

  const merged = mergeCausalSnapshots(
    {
      generation: 1,
      heads: [extChange.id],
      changes: [baseChange, extChange],
      dataset: extended,
    },
    {
      generation: 1,
      heads: [peerChange.id],
      changes: [baseChange, peerChange],
      dataset: base,
    },
  );
  expect(merged.conflicts).toEqual([]);
  const syncedIdent = merged.snapshot.dataset.productIdentifiers.find((i) =>
    i.id === customIdent.id
  ) as Record<string, unknown>;
  expect(syncedIdent.kind).toBe("swedish_plu");
  expect(syncedIdent.futureIdentifierFlag).toBe(true);
  const syncedObs = merged.snapshot.dataset.barcodeObservations.find((o) =>
    o.id === "bobs-ext"
  ) as Record<string, unknown>;
  expect(syncedObs.productUrl).toBe("https://www.clasohlson.com/se/p/44-3456");
  expect(syncedObs.futureObsField).toEqual({ nested: [1, "two"] });
  const syncedProd = merged.snapshot.dataset.products.find((p) =>
    p.id === "prod-ext"
  ) as Record<string, unknown>;
  expect(syncedProd.standardizedName).toBe("Example Tool 200mm");
  expect(syncedProd.futureProductField).toBe("preserved");
  expect(
    (syncedProd.externalReferences as Array<Record<string, unknown>>)[0]
      ?.futureRefField,
  ).toBe("keep-me");
});
