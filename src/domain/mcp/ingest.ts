import {
  calibrateIdentifierEnrichment,
  calibrateProductMetadata,
  mergeDuplicateProducts,
  mergeIdentifierEnrichment,
  mergeProductMetadata,
} from "../barcodes/merge.ts";
import { moneySum } from "../money/index.ts";
import {
  type BarcodeAssociation,
  type BarcodeObservation,
  BarcodeObservationSchema,
  type Category,
  CURRENT_SCHEMA_VERSION,
  type Expense,
  type PortableDataset,
  type Product,
  type ProductIdentifier,
  type ReceiptAdjustment,
  type ReceiptParent,
  type ReceiptPurchaseLine,
  StableIdSchema,
  type Tombstone,
  TombstoneSchema,
  UNCATEGORIZED_CATEGORY_ID,
} from "../schema/index.ts";
import { type McpActivityEntry, type McpInboxOperation } from "./types.ts";

export type McpIngestableRecord =
  | Expense
  | ReceiptParent
  | ReceiptPurchaseLine
  | ReceiptAdjustment
  | BarcodeObservation
  | BarcodeAssociation
  | ProductIdentifier
  | Product
  | Tombstone;

export type McpRecordDeletion = {
  readonly key: string;
  readonly targetType: Tombstone["targetType"];
};

export type McpIngestionPlan = {
  readonly recordsToPut: readonly {
    readonly key: string;
    readonly value: McpIngestableRecord;
  }[];
  readonly recordsToDelete: readonly McpRecordDeletion[];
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

function tombstoneFingerprint(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function mcpTombstone(
  targetType: Tombstone["targetType"],
  targetId: string,
  deletedAt: string,
): Tombstone {
  return TombstoneSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "tombstone",
    id: StableIdSchema.parse(
      `tombstone-${targetType}-${tombstoneFingerprint(targetId)}`,
    ),
    targetType,
    targetId,
    deletedAt,
    deletedBy: "mcp-sync",
  });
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
    ...(dataset.barcodeObservations ?? []).map((r) => r.id),
    ...(dataset.barcodeAssociations ?? []).map((r) => r.id),
    ...(dataset.productIdentifiers ?? []).map((r) => r.id),
    ...(dataset.products ?? []).map((r) => r.id),
    ...dataset.devices.map((r) => r.id),
    ...dataset.tombstones.map((r) => r.id),
    ...dataset.retirementMarkers.map((r) => r.id),
    ...dataset.revisions.map((r) => r.id),
    dataset.settings.id,
  ]);

  const expensesById = new Map(dataset.expenses.map((e) => [e.id, e]));
  const receiptsById = new Map(dataset.receipts.map((r) => [r.id, r]));
  const lineTypesById = new Map<
    string,
    {
      readonly receiptId: string;
      readonly type: "receipt-purchase-line" | "receipt-adjustment";
    }
  >([
    ...dataset.receiptPurchaseLines.map((l) =>
      [
        l.id,
        { receiptId: l.receiptId, type: "receipt-purchase-line" as const },
      ] as const
    ),
    ...dataset.receiptAdjustments.map((a) =>
      [
        a.id,
        { receiptId: a.receiptId, type: "receipt-adjustment" as const },
      ] as const
    ),
  ]);
  const observationsById = new Map<string, BarcodeObservation>(
    (dataset.barcodeObservations ?? []).map((o) => [o.id, structuredClone(o)]),
  );
  const associationsById = new Map<string, BarcodeAssociation>(
    (dataset.barcodeAssociations ?? []).map((a) => [a.id, structuredClone(a)]),
  );
  const identifiersById = new Map<string, ProductIdentifier>(
    (dataset.productIdentifiers ?? []).map((i) => [i.id, structuredClone(i)]),
  );
  const productsById = new Map<string, Product>(
    (dataset.products ?? []).map((p) => [p.id, structuredClone(p)]),
  );

  // Use a map for puts so multiple sequential ops touching the same record
  // (e.g., two partial metadata updates) emit one final merged state.
  const putsByKey = new Map<string, McpIngestableRecord>();
  const deletesByKey = new Map<string, McpRecordDeletion>();
  const activityEntries: McpActivityEntry[] = [];
  const acknowledgeOpIds: string[] = [];
  const skippedWarnings: string[] = [];

  const stagePut = (record: McpIngestableRecord) => {
    putsByKey.set(record.id, record);
    deletesByKey.delete(record.id);
    existingIds.add(record.id);
  };

  const stageDelete = (key: string, targetType: Tombstone["targetType"]) => {
    putsByKey.delete(key);
    deletesByKey.set(key, { key, targetType });
    tombstonedIds.add(key);
    const tombstone = mcpTombstone(targetType, key, syncedAt);
    putsByKey.set(tombstone.id, tombstone);
    existingIds.add(tombstone.id);
  };

  const stageIdentifierIfMissing = (identifier: ProductIdentifier) => {
    if (
      !identifiersById.has(identifier.id) && !tombstonedIds.has(identifier.id)
    ) {
      const cloned = structuredClone(identifier);
      identifiersById.set(cloned.id, cloned);
      stagePut(cloned);
    }
  };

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
      expensesById.set(normalizedExpense.id, normalizedExpense);
      stagePut(normalizedExpense);
      for (const ident of op.identifiers ?? []) stageIdentifierIfMissing(ident);
      for (const obs of op.observations ?? []) {
        if (observationsById.has(obs.id) || tombstonedIds.has(obs.id)) continue;
        const cloned = structuredClone(obs);
        observationsById.set(cloned.id, cloned);
        stagePut(cloned);
      }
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

    if (op.opType === "add_receipt") {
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
      const normalizedPurchaseLines: ReceiptPurchaseLine[] = op.purchaseLines
        .map(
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

      receiptsById.set(op.receipt.id, op.receipt);
      stagePut(op.receipt);
      for (const line of normalizedPurchaseLines) {
        lineTypesById.set(line.id, {
          receiptId: line.receiptId,
          type: "receipt-purchase-line",
        });
        stagePut(line);
      }
      for (const adjustment of normalizedAdjustments) {
        lineTypesById.set(adjustment.id, {
          receiptId: adjustment.receiptId,
          type: "receipt-adjustment",
        });
        stagePut(adjustment);
      }
      for (const ident of op.identifiers ?? []) stageIdentifierIfMissing(ident);
      for (const obs of op.observations ?? []) {
        if (observationsById.has(obs.id) || tombstonedIds.has(obs.id)) continue;
        const cloned = structuredClone(obs);
        observationsById.set(cloned.id, cloned);
        stagePut(cloned);
      }
      for (const assoc of op.associations ?? []) {
        if (associationsById.has(assoc.id) || tombstonedIds.has(assoc.id)) {
          continue;
        }
        if (
          !observationsById.has(assoc.observationId) ||
          !lineTypesById.has(assoc.targetId)
        ) {
          continue;
        }
        const cloned = structuredClone(assoc);
        associationsById.set(cloned.id, cloned);
        stagePut(cloned);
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
      continue;
    }

    if (op.opType === "add_barcode_observations") {
      const ownerExists = op.ownerType === "receipt"
        ? receiptsById.has(op.ownerId)
        : expensesById.has(op.ownerId);
      if (!ownerExists || tombstonedIds.has(op.ownerId)) {
        acknowledgeOpIds.push(op.opId);
        skippedWarnings.push(
          `Skipped AI barcode observations because the target ${op.ownerType} was deleted.`,
        );
        continue;
      }
      for (const ident of op.identifiers) stageIdentifierIfMissing(ident);
      for (const obs of op.observations) {
        if (observationsById.has(obs.id) || tombstonedIds.has(obs.id)) continue;
        if (!identifiersById.has(obs.identifierId)) continue;
        const cloned = structuredClone(obs);
        observationsById.set(cloned.id, cloned);
        stagePut(cloned);
      }
      for (const assoc of op.associations ?? []) {
        if (tombstonedIds.has(assoc.id)) continue;
        if (!observationsById.has(assoc.observationId)) continue;
        const lineInfo = lineTypesById.get(assoc.targetId);
        if (!lineInfo || lineInfo.receiptId !== assoc.receiptId) {
          skippedWarnings.push(
            "Skipped an AI barcode association because its receipt line was deleted.",
          );
          continue;
        }
        const existingPair = [...associationsById.values()].find((item) =>
          item.observationId === assoc.observationId &&
          item.targetId === assoc.targetId
        );
        const nextAssoc: BarcodeAssociation = existingPair
          ? { ...structuredClone(assoc), id: existingPair.id }
          : structuredClone(assoc);
        associationsById.set(nextAssoc.id, nextAssoc);
        stagePut(nextAssoc);
      }
      acknowledgeOpIds.push(op.opId);
      continue;
    }

    if (op.opType === "mutate_barcode_associations") {
      if (!receiptsById.has(op.receiptId) || tombstonedIds.has(op.receiptId)) {
        acknowledgeOpIds.push(op.opId);
        skippedWarnings.push(
          "Skipped AI barcode association updates because the target receipt was deleted.",
        );
        continue;
      }
      for (const removeId of op.removals ?? []) {
        const existing = associationsById.get(removeId);
        if (!existing || existing.receiptId !== op.receiptId) continue;
        associationsById.delete(removeId);
        stageDelete(removeId, "barcode-association");
      }
      for (const assoc of op.upserts ?? []) {
        if (assoc.receiptId !== op.receiptId) continue;
        if (tombstonedIds.has(assoc.observationId)) continue;
        if (!observationsById.has(assoc.observationId)) {
          skippedWarnings.push(
            "Skipped an AI barcode association because its barcode observation was deleted.",
          );
          continue;
        }
        const lineInfo = lineTypesById.get(assoc.targetId);
        if (!lineInfo || lineInfo.receiptId !== op.receiptId) {
          skippedWarnings.push(
            "Skipped an AI barcode association because its receipt line was deleted.",
          );
          continue;
        }
        const existingPair = [...associationsById.values()].find((item) =>
          item.observationId === assoc.observationId &&
          item.targetId === assoc.targetId
        );
        const nextAssoc: BarcodeAssociation = existingPair
          ? { ...structuredClone(assoc), id: existingPair.id }
          : structuredClone(assoc);
        associationsById.set(nextAssoc.id, nextAssoc);
        stagePut(nextAssoc);
      }
      for (const reviewUpdate of op.reviews ?? []) {
        const obs = observationsById.get(reviewUpdate.observationId);
        if (
          !obs || obs.ownerType !== "receipt" || obs.ownerId !== op.receiptId
        ) {
          continue;
        }
        const updatedObs: BarcodeObservation = {
          ...obs,
          associationReview: structuredClone(reviewUpdate.review),
        };
        observationsById.set(updatedObs.id, updatedObs);
        stagePut(updatedObs);
      }
      acknowledgeOpIds.push(op.opId);
      continue;
    }

    if (op.opType === "upsert_product_metadata") {
      for (const item of op.items) {
        for (const ident of item.identifiers ?? []) {
          stageIdentifierIfMissing(ident);
        }
        // Prevent duplicate Product entities when another device or session
        // already linked a Product to any of these identifiers.
        let targetProductId = item.productId;
        const linkedIds = [
          ...(item.identifierIds ?? []),
          ...(item.identifiers ?? []).map((i) => i.id),
        ];
        if (!productsById.has(targetProductId)) {
          for (const identId of linkedIds) {
            const existingIdent = identifiersById.get(identId);
            if (
              existingIdent?.productId &&
              productsById.has(existingIdent.productId)
            ) {
              targetProductId = existingIdent.productId;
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
        stagePut(merged.product);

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
            const linkedIdent: ProductIdentifier = {
              ...ident,
              productId: targetProductId,
              ...(nextEnrichment === undefined
                ? {}
                : { enrichment: nextEnrichment }),
            };
            identifiersById.set(identId, linkedIdent);
            stagePut(linkedIdent);
          }
        }
        for (const verification of item.observationVerifications ?? []) {
          const obs = observationsById.get(verification.observationId);
          if (!obs) continue;
          const updatedObs: BarcodeObservation = {
            ...obs,
            verifiedProductSnapshot: structuredClone(verification.snapshot),
          };
          observationsById.set(updatedObs.id, updatedObs);
          stagePut(updatedObs);
        }
      }
      acknowledgeOpIds.push(op.opId);
      continue;
    }

    if (op.opType === "record_enrichment_attempt") {
      for (const item of op.items) {
        if (item.identifier) stageIdentifierIfMissing(item.identifier);
        const existingIdent = identifiersById.get(item.identifierId);
        if (!existingIdent) continue;
        const nextEnrichment = mergeIdentifierEnrichment(
          existingIdent.enrichment,
          item.attempt,
          op.createdAt,
        );
        const updatedIdent: ProductIdentifier = {
          ...existingIdent,
          enrichment: nextEnrichment,
        };
        identifiersById.set(updatedIdent.id, updatedIdent);
        stagePut(updatedIdent);
      }
      acknowledgeOpIds.push(op.opId);
      continue;
    }

    if (op.opType === "mutate_barcode_observations") {
      for (const ident of op.identifiers ?? []) stageIdentifierIfMissing(ident);
      for (const update of op.updates ?? []) {
        if (tombstonedIds.has(update.observationId)) {
          skippedWarnings.push(
            `Skipped barcode observation update for "${update.observationId}" because it was deleted.`,
          );
          continue;
        }
        const obs = observationsById.get(update.observationId);
        if (!obs) {
          skippedWarnings.push(
            `Skipped barcode observation update for "${update.observationId}" because it was not found.`,
          );
          continue;
        }
        if (
          update.identifierId !== undefined &&
          !identifiersById.has(update.identifierId)
        ) {
          skippedWarnings.push(
            `Skipped barcode observation update for "${update.observationId}" because target identifier "${update.identifierId}" was not found.`,
          );
          continue;
        }
        const nextObs: Record<string, unknown> = structuredClone(obs);
        if (update.rawValue !== undefined) nextObs.rawValue = update.rawValue;
        if (update.symbology !== undefined) {
          nextObs.symbology = update.symbology;
        }
        if (update.identifierId !== undefined) {
          nextObs.identifierId = update.identifierId;
        }
        if (update.productUrl === null) delete nextObs.productUrl;
        else if (update.productUrl !== undefined) {
          nextObs.productUrl = update.productUrl;
        }
        if (update.fieldName === null) delete nextObs.fieldName;
        else if (update.fieldName !== undefined) {
          nextObs.fieldName = update.fieldName;
        }
        if (update.externalReferences === null) {
          delete nextObs.externalReferences;
        } else if (update.externalReferences !== undefined) {
          nextObs.externalReferences = structuredClone(
            update.externalReferences,
          );
        }
        if (update.metadata === null) delete nextObs.metadata;
        else if (update.metadata !== undefined) {
          nextObs.metadata = structuredClone(update.metadata);
        }
        if (update.note === null) delete nextObs.note;
        else if (update.note !== undefined) nextObs.note = update.note;
        if (update.clearVerifiedProductSnapshot) {
          delete nextObs.verifiedProductSnapshot;
        }
        if (update.clearAssociationReview) delete nextObs.associationReview;
        const parsedObs = BarcodeObservationSchema.parse(nextObs);
        observationsById.set(parsedObs.id, parsedObs);
        stagePut(parsedObs);
      }
      for (const obsId of op.removals ?? []) {
        if (tombstonedIds.has(obsId) || !observationsById.has(obsId)) continue;
        observationsById.delete(obsId);
        stageDelete(obsId, "barcode-observation");
        for (const [assocId, assoc] of associationsById.entries()) {
          if (assoc.observationId === obsId) {
            associationsById.delete(assocId);
            stageDelete(assocId, "barcode-association");
          }
        }
      }
      acknowledgeOpIds.push(op.opId);
      continue;
    }

    if (op.opType === "calibrate_product_catalog") {
      // 1. Identifier updates
      for (const update of op.identifierUpdates ?? []) {
        const existingIdent = identifiersById.get(update.identifierId);
        if (!existingIdent || tombstonedIds.has(update.identifierId)) {
          skippedWarnings.push(
            `Skipped identifier calibration for "${update.identifierId}" because it was not found.`,
          );
          continue;
        }
        const nextIdent: Record<string, unknown> = structuredClone(
          existingIdent,
        );
        if (update.productId === null) delete nextIdent.productId;
        else if (update.productId !== undefined) {
          if (
            !productsById.has(update.productId) ||
            tombstonedIds.has(update.productId)
          ) {
            skippedWarnings.push(
              `Skipped linking identifier "${update.identifierId}" to "${update.productId}" because the target product was deleted.`,
            );
            continue;
          }
          nextIdent.productId = update.productId;
        }
        if (update.fieldName === null) delete nextIdent.fieldName;
        else if (update.fieldName !== undefined) {
          nextIdent.fieldName = update.fieldName;
        }
        if (update.metadata === null) delete nextIdent.metadata;
        else if (update.metadata !== undefined) {
          nextIdent.metadata = structuredClone(update.metadata);
        }
        if (update.resetEnrichment) {
          delete nextIdent.enrichment;
        } else if (update.enrichmentPatch) {
          const calibrated = calibrateIdentifierEnrichment(
            existingIdent.enrichment,
            update.enrichmentPatch,
            op.createdAt,
          );
          if (calibrated === undefined) delete nextIdent.enrichment;
          else nextIdent.enrichment = calibrated;
        }
        const updatedIdent = nextIdent as ProductIdentifier;
        identifiersById.set(updatedIdent.id, updatedIdent);
        stagePut(updatedIdent);
      }

      // 2. Merge duplicate products
      for (const merge of op.mergeProducts ?? []) {
        if (merge.sourceProductId === merge.targetProductId) continue;
        const source = productsById.get(merge.sourceProductId);
        const target = productsById.get(merge.targetProductId);
        if (!source || !target) {
          skippedWarnings.push(
            `Skipped merging product "${merge.sourceProductId}" into "${merge.targetProductId}" because one of the products was deleted.`,
          );
          continue;
        }
        const merged = mergeDuplicateProducts(target, source, op.createdAt);
        productsById.set(target.id, merged);
        stagePut(merged);
        for (const [identId, ident] of identifiersById.entries()) {
          if (ident.productId === source.id) {
            const repointed: ProductIdentifier = {
              ...ident,
              productId: target.id,
            };
            identifiersById.set(identId, repointed);
            stagePut(repointed);
          }
        }
        productsById.delete(source.id);
        stageDelete(source.id, "product");
      }

      // 3. Product calibrations
      for (const cal of op.productCalibrations ?? []) {
        const existingProduct = productsById.get(cal.productId);
        if (!existingProduct || tombstonedIds.has(cal.productId)) {
          skippedWarnings.push(
            `Skipped product calibration for "${cal.productId}" because it was deleted.`,
          );
          continue;
        }
        const result = calibrateProductMetadata(
          existingProduct,
          cal,
          op.createdAt,
        );
        productsById.set(cal.productId, result.product);
        stagePut(result.product);
      }

      // 4. Delete unreferenced products
      for (const productId of op.deleteProductIds ?? []) {
        if (!productsById.has(productId) || tombstonedIds.has(productId)) {
          continue;
        }
        const stillReferenced = [...identifiersById.values()].some((ident) =>
          ident.productId === productId
        );
        if (stillReferenced) {
          skippedWarnings.push(
            `Skipped deleting product "${productId}" because an identifier still references it.`,
          );
          continue;
        }
        productsById.delete(productId);
        stageDelete(productId, "product");
      }
      acknowledgeOpIds.push(op.opId);
    }
  }

  return {
    recordsToPut: [...putsByKey.entries()].map(([key, value]) => ({
      key,
      value,
    })),
    recordsToDelete: [...deletesByKey.values()],
    activityEntries,
    acknowledgeOpIds,
    skippedWarnings,
  };
}
