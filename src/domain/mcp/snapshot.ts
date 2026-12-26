import {
  mergeIdentifierEnrichment,
  mergeProductMetadata,
} from "../barcodes/merge.ts";
import type { ExpenseQuerySource } from "../queries/types.ts";
import type {
  BarcodeAssociation,
  BarcodeObservation,
  Expense,
  PortableDataset,
  Product,
  ProductIdentifier,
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
    barcodeObservations: sortById(dataset.barcodeObservations ?? []),
    barcodeAssociations: sortById(dataset.barcodeAssociations ?? []),
    productIdentifiers: sortById(dataset.productIdentifiers ?? []),
    products: sortById(dataset.products ?? []),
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
    barcodeObservations: sortById(snapshot.barcodeObservations ?? []),
    barcodeAssociations: sortById(snapshot.barcodeAssociations ?? []),
    productIdentifiers: sortById(snapshot.productIdentifiers ?? []),
    products: sortById(snapshot.products ?? []),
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
  readonly barcodeObservations: readonly BarcodeObservation[];
  readonly barcodeAssociations: readonly BarcodeAssociation[];
  readonly productIdentifiers: readonly ProductIdentifier[];
  readonly products: readonly Product[];
  readonly pendingExpenseIds: ReadonlySet<string>;
  readonly pendingReceiptIds: ReadonlySet<string>;
  readonly pendingObservationIds: ReadonlySet<string>;
  readonly pendingAssociationIds: ReadonlySet<string>;
  readonly pendingProductIds: ReadonlySet<string>;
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
  const observationsById = new Map<string, BarcodeObservation>(
    (snapshot.barcodeObservations ?? []).map((
      obs,
    ) => [obs.id, structuredClone(obs)]),
  );
  const associationsById = new Map<string, BarcodeAssociation>(
    (snapshot.barcodeAssociations ?? []).map((assoc) => [
      assoc.id,
      structuredClone(assoc),
    ]),
  );
  const identifiersById = new Map<string, ProductIdentifier>(
    (snapshot.productIdentifiers ?? []).map((ident) => [
      ident.id,
      structuredClone(ident),
    ]),
  );
  const productsById = new Map<string, Product>(
    (snapshot.products ?? []).map((product) => [
      product.id,
      structuredClone(product),
    ]),
  );

  const existingExpenseIds = new Set(expenses.map((expense) => expense.id));
  const existingReceiptIds = new Set(receipts.map((receipt) => receipt.id));
  const pendingExpenseIds = new Set<string>();
  const pendingReceiptIds = new Set<string>();
  const pendingObservationIds = new Set<string>();
  const pendingAssociationIds = new Set<string>();
  const pendingProductIds = new Set<string>();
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

  const upsertIdentifierIfMissing = (identifier: ProductIdentifier) => {
    if (!identifiersById.has(identifier.id)) {
      identifiersById.set(identifier.id, structuredClone(identifier));
    }
  };

  for (const op of ordered) {
    if (op.generation < snapshot.generation) continue;

    if (op.opType === "add_expense") {
      if (existingExpenseIds.has(op.expense.id)) continue;
      existingExpenseIds.add(op.expense.id);
      pendingExpenseIds.add(op.expense.id);
      expenses.push(op.expense);
      for (const ident of op.identifiers ?? []) {
        upsertIdentifierIfMissing(ident);
      }
      for (const obs of op.observations ?? []) {
        if (!observationsById.has(obs.id)) {
          observationsById.set(obs.id, structuredClone(obs));
          pendingObservationIds.add(obs.id);
        }
      }
      pendingOps.push(op);
      continue;
    }

    if (op.opType === "add_receipt") {
      if (existingReceiptIds.has(op.receipt.id)) continue;
      existingReceiptIds.add(op.receipt.id);
      pendingReceiptIds.add(op.receipt.id);
      receipts.push(op.receipt);
      receiptPurchaseLines.push(...op.purchaseLines);
      receiptAdjustments.push(...op.adjustments);
      for (const ident of op.identifiers ?? []) {
        upsertIdentifierIfMissing(ident);
      }
      for (const obs of op.observations ?? []) {
        if (!observationsById.has(obs.id)) {
          observationsById.set(obs.id, structuredClone(obs));
          pendingObservationIds.add(obs.id);
        }
      }
      for (const assoc of op.associations ?? []) {
        if (!associationsById.has(assoc.id)) {
          associationsById.set(assoc.id, structuredClone(assoc));
          pendingAssociationIds.add(assoc.id);
        }
      }
      pendingOps.push(op);
      continue;
    }

    if (op.opType === "add_barcode_observations") {
      const ownerExists = op.ownerType === "receipt"
        ? existingReceiptIds.has(op.ownerId)
        : existingExpenseIds.has(op.ownerId);
      if (!ownerExists) continue;
      for (const ident of op.identifiers) upsertIdentifierIfMissing(ident);
      for (const obs of op.observations) {
        if (!observationsById.has(obs.id)) {
          observationsById.set(obs.id, structuredClone(obs));
          pendingObservationIds.add(obs.id);
        }
      }
      for (const assoc of op.associations ?? []) {
        if (!observationsById.has(assoc.observationId)) continue;
        if (associationsById.has(assoc.id)) continue;
        // Deduplicate by (observationId, targetId) pair.
        const existingPair = [...associationsById.values()].find((item) =>
          item.observationId === assoc.observationId &&
          item.targetId === assoc.targetId
        );
        if (existingPair) {
          associationsById.set(existingPair.id, {
            ...structuredClone(assoc),
            id: existingPair.id,
          });
          pendingAssociationIds.add(existingPair.id);
        } else {
          associationsById.set(assoc.id, structuredClone(assoc));
          pendingAssociationIds.add(assoc.id);
        }
      }
      pendingOps.push(op);
      continue;
    }

    if (op.opType === "mutate_barcode_associations") {
      if (!existingReceiptIds.has(op.receiptId)) continue;
      for (const removeId of op.removals ?? []) {
        const existing = associationsById.get(removeId);
        if (existing && existing.receiptId === op.receiptId) {
          associationsById.delete(removeId);
          pendingAssociationIds.delete(removeId);
        }
      }
      for (const assoc of op.upserts ?? []) {
        if (assoc.receiptId !== op.receiptId) continue;
        if (!observationsById.has(assoc.observationId)) continue;
        const existingPair = [...associationsById.values()].find((item) =>
          item.observationId === assoc.observationId &&
          item.targetId === assoc.targetId
        );
        if (existingPair) {
          associationsById.set(existingPair.id, {
            ...structuredClone(assoc),
            id: existingPair.id,
          });
          pendingAssociationIds.add(existingPair.id);
        } else {
          associationsById.set(assoc.id, structuredClone(assoc));
          pendingAssociationIds.add(assoc.id);
        }
      }
      for (const reviewUpdate of op.reviews ?? []) {
        const obs = observationsById.get(reviewUpdate.observationId);
        if (
          !obs || obs.ownerType !== "receipt" || obs.ownerId !== op.receiptId
        ) {
          continue;
        }
        observationsById.set(obs.id, {
          ...obs,
          associationReview: structuredClone(reviewUpdate.review),
        });
        pendingObservationIds.add(obs.id);
      }
      pendingOps.push(op);
      continue;
    }

    if (op.opType === "upsert_product_metadata") {
      for (const item of op.items) {
        for (const ident of item.identifiers ?? []) {
          upsertIdentifierIfMissing(ident);
        }
        // If any linked identifier already points to a Product, merge into that
        // existing Product instead of spawning duplicates.
        let targetProductId = item.productId;
        const linkedIds = [
          ...(item.identifierIds ?? []),
          ...(item.identifiers ?? []).map((i) => i.id),
        ];
        if (!productsById.has(targetProductId)) {
          for (const identId of linkedIds) {
            const linked = identifiersById.get(identId);
            if (linked?.productId && productsById.has(linked.productId)) {
              targetProductId = linked.productId;
              break;
            }
          }
        }
        const merged = mergeProductMetadata(
          productsById.get(targetProductId),
          targetProductId,
          item.patch,
          op.createdAt,
        );
        productsById.set(targetProductId, merged.product);
        pendingProductIds.add(targetProductId);
        for (const identId of new Set(linkedIds)) {
          const ident = identifiersById.get(identId);
          if (!ident) continue;
          const needsStatusBump = merged.updatedFields.length > 0 &&
            (ident.enrichment?.status === "not_found" ||
              ident.enrichment?.status === "temporary_failure");
          if (ident.productId !== targetProductId || needsStatusBump) {
            const nextEnrichment = needsStatusBump && ident.enrichment
              ? {
                ...ident.enrichment,
                status: "partial" as const,
                lastAttemptAt: op.createdAt,
              }
              : ident.enrichment;
            if (
              needsStatusBump && nextEnrichment &&
              "retryAfter" in nextEnrichment
            ) {
              delete (nextEnrichment as { retryAfter?: string }).retryAfter;
            }
            identifiersById.set(identId, {
              ...ident,
              productId: targetProductId,
              ...(nextEnrichment === undefined
                ? {}
                : { enrichment: nextEnrichment }),
            });
          }
        }
        for (const verification of item.observationVerifications ?? []) {
          const obs = observationsById.get(verification.observationId);
          if (!obs) continue;
          observationsById.set(obs.id, {
            ...obs,
            verifiedProductSnapshot: structuredClone(verification.snapshot),
          });
          pendingObservationIds.add(obs.id);
        }
      }
      pendingOps.push(op);
      continue;
    }

    if (op.opType === "record_enrichment_attempt") {
      for (const item of op.items) {
        if (item.identifier) upsertIdentifierIfMissing(item.identifier);
        const existingIdent = identifiersById.get(item.identifierId);
        if (!existingIdent) continue;
        const nextEnrichment = mergeIdentifierEnrichment(
          existingIdent.enrichment,
          item.attempt,
          op.createdAt,
        );
        identifiersById.set(existingIdent.id, {
          ...existingIdent,
          enrichment: nextEnrichment,
        });
      }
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
    barcodeObservations: sortById([...observationsById.values()]),
    barcodeAssociations: sortById([...associationsById.values()]),
    productIdentifiers: sortById([...identifiersById.values()]),
    products: sortById([...productsById.values()]),
    pendingExpenseIds,
    pendingReceiptIds,
    pendingObservationIds,
    pendingAssociationIds,
    pendingProductIds,
    pendingOps,
  };
}
