import {
  compactCausalSnapshot,
  createDatasetChange,
  emptyPortableDataset,
} from "../adapters/sync/causal.ts";
import type { CausalChange } from "../adapters/ports/index.ts";
import { buildProductIdentifier } from "../domain/barcodes/index.ts";
import { datasetRecordValues, parseCurrentDataset } from "../domain/index.ts";

const capturedAt = "2026-12-01T10:00:00.000Z";
const projectId = "project-market";
const categoryId = "category-groceries";

/** A growing history, including receipts, barcode links and non-ASCII text. */
export function ledgerFixture(expenses: number, revisions: number) {
  const dataset = emptyPortableDataset();
  dataset.projects.push({
    schemaVersion: 1,
    type: "project",
    id: projectId,
    name: "Household",
    defaultCurrency: "SEK",
    archived: false,
  });
  dataset.categories.push({
    schemaVersion: 1,
    type: "category",
    id: categoryId,
    name: "Groceries",
    sortOrder: 1,
    system: false,
    archived: false,
  });
  const identifier = buildProductIdentifier({
    rawValue: "0036000291452",
    symbology: "ean_13",
  });
  dataset.products.push({
    schemaVersion: 1,
    type: "product",
    id: "product-soap",
    name: "Soap",
    attributes: { size: 100 },
    fieldMeta: {},
    createdAt: capturedAt,
    updatedAt: capturedAt,
  });
  dataset.productIdentifiers.push({ ...identifier, productId: "product-soap" });
  dataset.tombstones.push({
    schemaVersion: 1,
    type: "tombstone",
    id: "tombstone-former",
    targetType: "expense",
    targetId: "expense-former",
    deletedAt: capturedAt,
    deletedBy: "device-seed",
    generation: 1,
  });
  const changes: CausalChange[] = [];
  for (let sequence = 1; sequence <= revisions; sequence++) {
    // Half the purchases predate this sync history. The rest accrue in batches.
    const count = Math.floor(
      expenses * (revisions + sequence) / (2 * revisions),
    );
    for (let i = dataset.expenses.length; i < count; i++) {
      const date = new Date(Date.UTC(2026, 11, 26 - (i % 300))).toISOString()
        .slice(0, 10);
      const merchant = "Ångström 市場 " + i % 23;
      const amount = "-" + (10 + i % 150) + ".25";
      const sale = { projectId, currency: "SEK", date, merchant };
      const receiptId = "receipt-" + i;
      const lineId = "line-" + i;
      const description = i % 10 === 0 ? "Handtvål" : "Lunch · " + i;
      dataset.expenses.push({
        schemaVersion: 1,
        type: "expense",
        id: "expense-" + i,
        ...sale,
        categoryId,
        amount,
        description,
        ...(i % 10 === 0
          ? { source: "receipt-line", receiptId, receiptLineId: lineId }
          : { source: "manual" }),
      });
      if (i % 10 !== 0) continue;
      dataset.receipts.push({
        schemaVersion: 1,
        type: "receipt",
        id: receiptId,
        ...sale,
        printedTotal: amount,
      });
      dataset.receiptPurchaseLines.push({
        schemaVersion: 1,
        type: "receipt-purchase-line",
        id: lineId,
        receiptId,
        projectId,
        categoryId,
        description,
        lineTotal: amount,
      });
      const observationId = "observation-" + i;
      dataset.barcodeObservations.push({
        schemaVersion: 1,
        type: "barcode-observation",
        id: observationId,
        projectId,
        ownerType: "receipt",
        ownerId: receiptId,
        rawValue: "0036000291452",
        symbology: "ean_13",
        identifierId: identifier.id,
        captureOrigin: "camera",
        capturedAt,
      });
      dataset.barcodeAssociations.push({
        schemaVersion: 1,
        type: "barcode-association",
        id: "association-" + i,
        projectId,
        receiptId,
        observationId,
        targetType: "receipt-purchase-line",
        targetId: lineId,
        relationshipType: "exact_item",
        origin: "mcp",
        verificationStatus: "verified",
        createdAt: capturedAt,
        updatedAt: capturedAt,
      });
    }
    const parent = changes.at(-1);
    changes.push(createDatasetChange({
      actorId: "device-seed",
      sequence,
      id: "change-seed-" + String(sequence).padStart(6, "0"),
      parents: parent ? [parent.id] : [],
      dataset: structuredClone(dataset),
    }));
  }
  const snapshot = {
    generation: 1,
    heads: [changes.at(-1)!.id],
    changes,
    dataset: parseCurrentDataset(dataset),
  };
  const body = JSON.stringify({
    type: "causal-sync-envelope",
    schemaVersion: 2,
    snapshot: compactCausalSnapshot(snapshot),
  });
  return { body, snapshot, records: datasetRecordValues(dataset).length };
}
