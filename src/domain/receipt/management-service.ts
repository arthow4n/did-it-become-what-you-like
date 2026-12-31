import {
  type BarcodeObservation,
  BarcodeObservationSchema,
  CalendarDateSchema,
  type CanonicalDecimal,
  canonicalDecimal,
  CURRENT_SCHEMA_VERSION,
  type Expense,
  ExpenseSchema,
  type ProductIdentifier,
  type ReceiptAdjustment,
  ReceiptAdjustmentSchema,
  type ReceiptLine,
  type ReceiptParent,
  ReceiptParentSchema,
  type ReceiptPurchaseLine,
  ReceiptPurchaseLineSchema,
  type StableId,
  StableIdSchema,
  TimeOfDaySchema,
  TombstoneSchema,
  UNCATEGORIZED_CATEGORY_ID,
} from "../schema/index.ts";
import {
  buildProductIdentifier,
  normalizeProductUrl,
} from "../barcodes/normalize.ts";

import type {
  OrganizationStore,
  OrganizationTransaction,
} from "../organization.ts";
import {
  type ReceiptAggregate,
  ReceiptDomainError,
  type ReceiptDraftLine,
  type ReceiptLineChanges,
  type ReceiptMetadataChanges,
  type ReceiptMutationResult,
  type ReceiptProductSummary,
  type ReceiptServiceOptions,
} from "./types.ts";
import {
  compareReceiptLines,
  newReceiptLineId,
  nextReceiptLinePosition,
} from "./line-order.ts";
import {
  asOrganizationJsonValue,
  defaultReceiptId,
  parsedRecords,
  type ReceiptParsedRecords,
  saveReusedArticles,
} from "./records.ts";
import {
  ensureOutflowSign,
  receiptLineAmount,
  receiptTotalWithLineDirection,
} from "./arithmetic.ts";

export type ReceiptManagementService = {
  get(receiptId: StableId): Promise<ReceiptAggregate | undefined>;
  updateMetadata(
    receiptId: StableId,
    changes: ReceiptMetadataChanges,
  ): Promise<ReceiptAggregate>;
  updateLine(
    receiptId: StableId,
    lineId: StableId,
    changes: ReceiptLineChanges,
  ): Promise<ReceiptAggregate>;
  addLine(
    receiptId: StableId,
    changes: ReceiptLineChanges,
  ): Promise<ReceiptAggregate>;
  deleteLine(
    receiptId: StableId,
    lineId: StableId,
  ): Promise<ReceiptMutationResult>;
  deleteReceipt(receiptId: StableId): Promise<ReceiptMutationResult>;
};

function aggregateFromRecords(
  records: ReceiptParsedRecords,
  receiptId: StableId,
): ReceiptAggregate | undefined {
  const receipt = records.receipts.find((candidate) =>
    candidate.id === receiptId
  );
  if (!receipt) return undefined;
  const purchaseLines = records.purchaseLines.filter((line) =>
    line.receiptId === receiptId
  ).sort(compareReceiptLines);
  const adjustments = records.adjustments.filter((line) =>
    line.receiptId === receiptId
  ).sort(compareReceiptLines);
  const lineIds = new Set<StableId>([
    ...purchaseLines.map((line) => line.id),
    ...adjustments.map((line) => line.id),
  ]);
  const purchaseIds = new Set(purchaseLines.map((line) => line.id));
  if (
    [...purchaseLines, ...adjustments].some((line) =>
      line.projectId !== receipt.projectId ||
      ("lineId" in line && line.lineId !== undefined &&
        !purchaseIds.has(line.lineId))
    )
  ) {
    throw new ReceiptDomainError("corrupt-data");
  }
  const derivedExpenses = records.expenses.filter((expense) =>
    expense.receiptId === receiptId ||
    (expense.receiptLineId !== undefined && lineIds.has(expense.receiptLineId))
  );
  if (
    derivedExpenses.some((expense) => expense.projectId !== receipt.projectId)
  ) {
    throw new ReceiptDomainError("corrupt-data");
  }
  for (const expense of derivedExpenses) {
    if (expense.receiptId !== receiptId || expense.source === "manual") {
      throw new ReceiptDomainError("corrupt-data");
    }
    if (expense.receiptLineId === undefined) continue;
    const line = [...purchaseLines, ...adjustments].find((candidate) =>
      candidate.id === expense.receiptLineId
    );
    if (!line) throw new ReceiptDomainError("corrupt-data");
    const expectedSource = line.type === "receipt-purchase-line"
      ? "receipt-line"
      : "adjustment";
    if (expense.source !== expectedSource) {
      throw new ReceiptDomainError("corrupt-data");
    }
  }
  const barcodeObservations = records.barcodeObservations.filter((obs) =>
    obs.ownerType === "receipt" && obs.ownerId === receiptId
  );
  const barcodeAssociations = records.barcodeAssociations.filter((assoc) =>
    assoc.receiptId === receiptId
  );
  const identifiersById = new Map(
    records.productIdentifiers.map((identifier) => [identifier.id, identifier]),
  );
  const productsById = new Map(
    records.products.map((product) => [product.id, product]),
  );
  const productSummaries: Record<string, ReceiptProductSummary> = {};
  for (const obs of barcodeObservations) {
    const identifier = identifiersById.get(obs.identifierId);
    const product = identifier?.productId
      ? productsById.get(identifier.productId)
      : undefined;
    if (!product) continue;
    const displayName = product.standardizedName ?? product.name;
    productSummaries[obs.id] = {
      productId: product.id,
      ...(displayName === undefined ? {} : { name: displayName }),
      ...(product.brand === undefined ? {} : { brand: product.brand }),
      ...(product.variant === undefined ? {} : { variant: product.variant }),
      ...(product.package?.rawText !== undefined
        ? { packageText: product.package.rawText }
        : product.package?.netContent !== undefined
        ? {
          packageText: `${product.package.netContent}${
            product.package.unit ? ` ${product.package.unit}` : ""
          }`,
        }
        : {}),
    };
  }
  return {
    receipt,
    purchaseLines,
    adjustments,
    derivedExpenses,
    barcodeObservations,
    barcodeAssociations,
    productSummaries,
  };
}

function draftLinesForAggregate(
  purchaseLines: readonly ReceiptPurchaseLine[],
  adjustments: readonly ReceiptAdjustment[],
): ReceiptDraftLine[] {
  return [
    ...purchaseLines.map((line) => ({
      type: "purchase" as const,
      id: line.id,
      description: line.description,
      categoryId: line.categoryId,
      ...(line.quantity === undefined ? {} : { quantity: line.quantity }),
      ...(line.unitPrice === undefined ? {} : { unitPrice: line.unitPrice }),
      lineTotal: line.lineTotal,
      selected: true,
      uncertain: false,
    })),
    ...adjustments.map((line) => ({
      type: "adjustment" as const,
      id: line.id,
      description: line.description,
      categoryId: line.categoryId,
      amount: line.amount,
      ...(line.lineId === undefined ? {} : { lineId: line.lineId }),
      selected: true,
      uncertain: false,
    })),
  ];
}

function canonicalValue(value: string, message: string): CanonicalDecimal {
  try {
    return canonicalDecimal(value.trim()) as CanonicalDecimal;
  } catch {
    throw new ReceiptDomainError("invalid", message);
  }
}

function validateEditableCategory(
  records: ReceiptParsedRecords,
  currentCategoryId: StableId,
  nextCategoryId: StableId,
): void {
  const category = records.categories.find((candidate) =>
    candidate.id === nextCategoryId
  );
  if (!category) throw new ReceiptDomainError("not-found");
  if (
    nextCategoryId !== currentCategoryId && category.archived &&
    category.id !== UNCATEGORIZED_CATEGORY_ID
  ) {
    throw new ReceiptDomainError(
      "not-found",
      "Choose an active category or Uncategorized.",
    );
  }
}

function parentWithChanges(
  aggregate: ReceiptAggregate,
  changes: ReceiptMetadataChanges,
): ReceiptParent {
  const next: Record<string, unknown> = { ...aggregate.receipt };
  const allowed = new Set([
    "merchant",
    "date",
    "time",
    "printedTotal",
    "barcodeObservations",
  ]);
  if (Object.keys(changes).some((key) => !allowed.has(key))) {
    throw new ReceiptDomainError(
      "invalid",
      "Receipt metadata cannot be changed this way.",
    );
  }
  if (Object.prototype.hasOwnProperty.call(changes, "merchant")) {
    const merchant = changes.merchant;
    if (
      merchant === null || merchant === undefined || merchant.trim() === ""
    ) {
      delete next.merchant;
    } else {
      next.merchant = merchant.trim();
    }
  }
  if (changes.date !== undefined) {
    try {
      next.date = CalendarDateSchema.parse(changes.date);
    } catch {
      throw new ReceiptDomainError("invalid", "Enter a valid receipt date.");
    }
  }
  if (Object.prototype.hasOwnProperty.call(changes, "time")) {
    if (
      changes.time === null || changes.time === undefined || changes.time === ""
    ) {
      delete next.time;
    } else {
      try {
        next.time = TimeOfDaySchema.parse(changes.time);
      } catch {
        throw new ReceiptDomainError("invalid", "Enter a valid receipt time.");
      }
    }
  }
  if (changes.printedTotal !== undefined) {
    const printedTotal = canonicalValue(
      changes.printedTotal,
      "Enter a valid printed total.",
    );
    next.printedTotal = receiptTotalWithLineDirection(
      printedTotal,
      draftLinesForAggregate(aggregate.purchaseLines, aggregate.adjustments),
    );
  }
  try {
    return ReceiptParentSchema.parse(next);
  } catch {
    throw new ReceiptDomainError("invalid", "Receipt metadata is invalid.");
  }
}

function expenseProjection(
  expense: Expense,
  receipt: ReceiptParent,
  line: ReceiptPurchaseLine | ReceiptAdjustment | undefined,
): Expense {
  const next: Record<string, unknown> = { ...expense };
  next.projectId = receipt.projectId;
  next.date = receipt.date;
  next.currency = receipt.currency;
  if (receipt.time === undefined) delete next.time;
  else next.time = receipt.time;
  if (receipt.merchant === undefined) delete next.merchant;
  else next.merchant = receipt.merchant;
  if (line !== undefined) {
    next.categoryId = line.categoryId;
    next.description = line.description;
    next.amount = "lineTotal" in line ? line.lineTotal : line.amount;
  }
  try {
    return ExpenseSchema.parse(next);
  } catch {
    throw new ReceiptDomainError("corrupt-data");
  }
}

function lineForExpense(
  expense: Expense,
  aggregate: ReceiptAggregate,
): ReceiptPurchaseLine | ReceiptAdjustment | undefined {
  const lines = [...aggregate.purchaseLines, ...aggregate.adjustments];
  if (expense.receiptLineId !== undefined) {
    return lines.find((line) => line.id === expense.receiptLineId);
  }
  const matches = lines.filter((line) => {
    const source = line.type === "receipt-purchase-line"
      ? "receipt-line"
      : "adjustment";
    return expense.source === source &&
      expense.categoryId === line.categoryId &&
      expense.description === line.description &&
      expense.amount === receiptLineAmount(line);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function tombstoneFingerprint(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function receiptTombstoneId(
  targetType: ReturnType<typeof TombstoneSchema.parse>["targetType"],
  targetId: StableId,
): StableId {
  return StableIdSchema.parse(
    `tombstone-${targetType}-${tombstoneFingerprint(targetId)}`,
  );
}

function ensureTombstoneIdsAvailable(
  records: ReceiptParsedRecords,
  targets: readonly {
    readonly type: ReturnType<typeof TombstoneSchema.parse>["targetType"];
    readonly id: StableId;
  }[],
): void {
  const generatedIds = new Set<string>();
  for (const target of targets) {
    const tombstoneId = receiptTombstoneId(target.type, target.id);
    if (generatedIds.has(tombstoneId)) {
      throw new ReceiptDomainError("conflict");
    }
    generatedIds.add(tombstoneId);
    if (records.ids.has(tombstoneId)) {
      throw new ReceiptDomainError("conflict");
    }
  }
}

function createReceiptTombstone(
  targetType: ReturnType<typeof TombstoneSchema.parse>["targetType"],
  targetId: StableId,
  deletedAt: string,
  deletedBy: StableId,
): ReturnType<typeof TombstoneSchema.parse> {
  try {
    return TombstoneSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "tombstone",
      id: receiptTombstoneId(targetType, targetId),
      targetType,
      targetId,
      deletedAt,
      deletedBy,
    });
  } catch {
    throw new ReceiptDomainError("invalid");
  }
}

async function deleteReceiptRecord(
  transaction: OrganizationTransaction,
  targetType: ReturnType<typeof TombstoneSchema.parse>["targetType"],
  targetId: StableId,
  deletedAt: string,
  deletedBy: StableId,
): Promise<void> {
  await transaction.delete("records", targetId);
  const tombstone = createReceiptTombstone(
    targetType,
    targetId,
    deletedAt,
    deletedBy,
  );
  await transaction.put(
    "records",
    tombstone.id,
    asOrganizationJsonValue(tombstone),
  );
}

async function readReceiptRecords(
  transaction: OrganizationTransaction,
): Promise<ReceiptParsedRecords> {
  return parsedRecords(await transaction.query("records"));
}

function recordsForDeletion(
  aggregate: ReceiptAggregate,
): readonly {
  readonly type: ReturnType<typeof TombstoneSchema.parse>["targetType"];
  readonly id: StableId;
}[] {
  return [
    { type: "receipt", id: aggregate.receipt.id },
    ...aggregate.purchaseLines.map((line) => ({
      type: "receipt-purchase-line" as const,
      id: line.id,
    })),
    ...aggregate.adjustments.map((line) => ({
      type: "receipt-adjustment" as const,
      id: line.id,
    })),
    ...aggregate.derivedExpenses.map((expense) => ({
      type: "expense" as const,
      id: expense.id,
    })),
    ...aggregate.barcodeObservations.map((obs) => ({
      type: "barcode-observation" as const,
      id: obs.id,
    })),
    ...aggregate.barcodeAssociations.map((assoc) => ({
      type: "barcode-association" as const,
      id: assoc.id,
    })),
  ];
}

async function deleteAggregate(
  transaction: OrganizationTransaction,
  aggregate: ReceiptAggregate,
  records: ReceiptParsedRecords,
  deletedAt: string,
  deletedBy: StableId,
): Promise<void> {
  const recordsToDelete = recordsForDeletion(aggregate);
  ensureTombstoneIdsAvailable(records, recordsToDelete);
  for (const record of recordsToDelete) {
    await deleteReceiptRecord(
      transaction,
      record.type,
      record.id,
      deletedAt,
      deletedBy,
    );
  }
}

export function createReceiptManagementService(
  store: OrganizationStore,
  options: Pick<ReceiptServiceOptions, "now" | "deviceId" | "nextId"> = {},
): ReceiptManagementService {
  const now = options.now ?? (() => new Date().toISOString());
  const deviceId = StableIdSchema.parse(options.deviceId ?? "device-local");
  const nextId = options.nextId ?? defaultReceiptId;

  // Refresh only our untouched inferences. A scan, manual correction or
  // verified association belongs to the owner even after the text changes.
  async function refreshMatches(
    transaction: OrganizationTransaction,
    records: ReceiptParsedRecords,
    aggregate: ReceiptAggregate,
    lines: readonly ReceiptPurchaseLine[],
  ) {
    const timestamp = now();
    const targets = new Set(lines.map((l) => l.id));
    const generated = new Set(
      aggregate.barcodeObservations.filter((obs) =>
        obs.captureOrigin === "catalog_reuse" && !obs.verifiedProductSnapshot &&
        !obs.associationReview
      ).map((o) => o.id),
    );
    const stale = aggregate.barcodeAssociations.filter((a) =>
      targets.has(a.targetId) && generated.has(a.observationId) &&
      a.origin === "import" && a.verificationStatus === "inferred" &&
      a.metadata?.evidence && a.createdAt === a.updatedAt
    );
    const retained = aggregate.barcodeAssociations.filter((a) =>
      !stale.includes(a)
    );
    const unused = new Set(stale.map((a) => a.observationId));
    for (const a of retained) unused.delete(a.observationId);
    const removed = [
      ...stale.map((a) => ({ type: "barcode-association" as const, id: a.id })),
      ...[...unused].map((id) => ({
        type: "barcode-observation" as const,
        id,
      })),
    ];
    ensureTombstoneIdsAvailable(records, removed);
    for (const target of removed) {
      await deleteReceiptRecord(
        transaction,
        target.type,
        target.id,
        timestamp,
        deviceId,
      );
    }
    await saveReusedArticles(
      transaction,
      records,
      aggregate.receipt,
      lines,
      aggregate.barcodeObservations.filter((o) => !unused.has(o.id)),
      retained,
      timestamp,
      nextId,
    );
  }
  return {
    get(receiptId) {
      return store.transaction("readonly", async (transaction) => {
        const records = await readReceiptRecords(transaction);
        return aggregateFromRecords(records, receiptId);
      });
    },

    updateMetadata(receiptId, changes) {
      return store.transaction("readwrite", async (transaction) => {
        const records = await readReceiptRecords(transaction);
        const aggregate = aggregateFromRecords(records, receiptId);
        if (!aggregate) throw new ReceiptDomainError("not-found");
        const receipt = parentWithChanges(aggregate, changes);
        await transaction.put(
          "records",
          receipt.id,
          asOrganizationJsonValue(receipt),
        );
        if (changes.barcodeObservations !== undefined) {
          const existingById = new Map(
            aggregate.barcodeObservations.map((obs) => [obs.id, obs]),
          );
          const keptIds = new Set<string>();
          const knownIdentifierIds = new Set(
            records.productIdentifiers.map((identifier) => identifier.id),
          );
          const identifiersToPut: ProductIdentifier[] = [];
          const observationsToPut: BarcodeObservation[] = [];
          const timestamp = now();
          for (const draftObs of changes.barcodeObservations) {
            const {
              id: _draftId,
              kind,
              scope,
              productUrl: draftProductUrl,
              fieldName,
              externalReferences,
              metadata,
              note,
              capturedAt,
              rawValue,
              symbology,
              captureOrigin,
              ...extraDraftFields
            } = draftObs;
            const autoProductUrl = draftProductUrl ??
              (normalizeProductUrl(rawValue) !== null ? rawValue : undefined);
            const existing = draftObs.id
              ? existingById.get(draftObs.id)
              : undefined;
            if (existing) {
              keptIds.add(existing.id);
              const rawChanged = existing.rawValue !== rawValue ||
                existing.symbology !== symbology ||
                kind !== undefined ||
                scope !== undefined;
              const identifier = rawChanged
                ? buildProductIdentifier({
                  rawValue,
                  symbology,
                  kind,
                  scope,
                  merchant: receipt.merchant,
                  ...(fieldName === undefined ? {} : { fieldName }),
                  ...(metadata === undefined ? {} : { metadata }),
                })
                : undefined;
              if (identifier && !knownIdentifierIds.has(identifier.id)) {
                knownIdentifierIds.add(identifier.id);
                identifiersToPut.push(identifier);
              }
              const noteChanged = (existing.note ?? undefined) !==
                (note ?? undefined);
              const urlChanged = (existing.productUrl ?? undefined) !==
                (autoProductUrl ?? undefined);
              const fieldNameChanged = (existing.fieldName ?? undefined) !==
                (fieldName ?? undefined);
              const refsChanged = JSON.stringify(
                existing.externalReferences ?? [],
              ) !== JSON.stringify(externalReferences ?? []);
              const metaChanged = JSON.stringify(existing.metadata ?? {}) !==
                JSON.stringify(metadata ?? {});
              if (
                rawChanged || noteChanged || urlChanged || fieldNameChanged ||
                refsChanged || metaChanged
              ) {
                const nextObs: Record<string, unknown> = {
                  ...existing,
                  ...extraDraftFields,
                  rawValue,
                  symbology,
                  identifierId: identifier?.id ?? existing.identifierId,
                };
                if (autoProductUrl === undefined) delete nextObs.productUrl;
                else nextObs.productUrl = autoProductUrl;
                if (fieldName === undefined) delete nextObs.fieldName;
                else nextObs.fieldName = fieldName;
                if (externalReferences === undefined) {
                  delete nextObs.externalReferences;
                } else nextObs.externalReferences = externalReferences;
                if (metadata === undefined) delete nextObs.metadata;
                else nextObs.metadata = metadata;
                if (note === undefined) delete nextObs.note;
                else nextObs.note = note;
                observationsToPut.push(BarcodeObservationSchema.parse(nextObs));
              }
              continue;
            }
            const obsId = draftObs.id ?? nextId("barcode-observation");
            if (
              records.ids.has(obsId) ||
              records.tombstonedIds.has(obsId) ||
              keptIds.has(obsId)
            ) {
              throw new ReceiptDomainError("conflict");
            }
            keptIds.add(obsId);
            const identifier = buildProductIdentifier({
              rawValue,
              symbology,
              kind,
              scope,
              merchant: receipt.merchant,
              ...(fieldName === undefined ? {} : { fieldName }),
              ...(metadata === undefined ? {} : { metadata }),
            });
            if (!knownIdentifierIds.has(identifier.id)) {
              knownIdentifierIds.add(identifier.id);
              identifiersToPut.push(identifier);
            }
            observationsToPut.push(BarcodeObservationSchema.parse({
              ...extraDraftFields,
              schemaVersion: CURRENT_SCHEMA_VERSION,
              type: "barcode-observation",
              id: obsId,
              projectId: receipt.projectId,
              ownerType: "receipt",
              ownerId: receipt.id,
              rawValue,
              symbology,
              identifierId: identifier.id,
              captureOrigin,
              capturedAt: capturedAt ?? timestamp,
              ...(autoProductUrl === undefined
                ? {}
                : { productUrl: autoProductUrl }),
              ...(fieldName === undefined ? {} : { fieldName }),
              ...(externalReferences === undefined
                ? {}
                : { externalReferences }),
              ...(metadata === undefined ? {} : { metadata }),
              ...(note === undefined ? {} : { note }),
            }));
          }

          const removedObservations = aggregate.barcodeObservations.filter(
            (obs) => !keptIds.has(obs.id),
          );
          const removedObsIds = new Set(
            removedObservations.map((obs) => obs.id),
          );
          const removedAssociations = aggregate.barcodeAssociations.filter(
            (assoc) => removedObsIds.has(assoc.observationId),
          );
          const toDelete = [
            ...removedObservations.map((obs) => ({
              type: "barcode-observation" as const,
              id: obs.id,
            })),
            ...removedAssociations.map((assoc) => ({
              type: "barcode-association" as const,
              id: assoc.id,
            })),
          ];
          if (toDelete.length > 0) {
            ensureTombstoneIdsAvailable(records, toDelete);
            for (const target of toDelete) {
              await deleteReceiptRecord(
                transaction,
                target.type,
                target.id,
                timestamp,
                deviceId,
              );
            }
          }
          for (const identifier of identifiersToPut) {
            await transaction.put(
              "records",
              identifier.id,
              asOrganizationJsonValue(identifier),
            );
          }
          for (const obs of observationsToPut) {
            await transaction.put(
              "records",
              obs.id,
              asOrganizationJsonValue(obs),
            );
          }
        }
        if (receipt.merchant !== aggregate.receipt.merchant) {
          const latest = await readReceiptRecords(transaction);
          const saved = aggregateFromRecords(latest, receiptId)!;
          await refreshMatches(transaction, latest, saved, saved.purchaseLines);
        }
        const lines = new Map<StableId, ReceiptLine>([
          ...aggregate.purchaseLines.map((line) => [line.id, line] as const),
          ...aggregate.adjustments.map((line) => [line.id, line] as const),
        ]);
        for (const expense of aggregate.derivedExpenses) {
          const linkedLine = lineForExpense(expense, aggregate);
          const projected = expenseProjection(
            expense,
            receipt,
            linkedLine === undefined ? undefined : lines.get(linkedLine.id),
          );
          await transaction.put(
            "records",
            projected.id,
            asOrganizationJsonValue(projected),
          );
        }
        const nextRecords = await readReceiptRecords(transaction);
        return aggregateFromRecords(nextRecords, receiptId)!;
      });
    },

    updateLine(receiptId, lineId, changes) {
      return store.transaction("readwrite", async (transaction) => {
        const records = await readReceiptRecords(transaction);
        const aggregate = aggregateFromRecords(records, receiptId);
        if (!aggregate) throw new ReceiptDomainError("not-found");
        const current = [
          ...aggregate.purchaseLines,
          ...aggregate.adjustments,
        ].find((line) => line.id === lineId);
        if (!current) throw new ReceiptDomainError("not-found");
        if (
          changes.type === "purchase" &&
          current.type !== "receipt-purchase-line"
        ) {
          throw new ReceiptDomainError(
            "invalid",
            "The receipt line type cannot change.",
          );
        }
        if (
          changes.type === "adjustment" &&
          current.type !== "receipt-adjustment"
        ) {
          throw new ReceiptDomainError(
            "invalid",
            "The receipt line type cannot change.",
          );
        }
        validateEditableCategory(
          records,
          current.categoryId,
          changes.categoryId,
        );
        let updated: ReceiptLine;
        try {
          if (changes.type === "purchase") {
            const nextLine: Record<string, unknown> = {
              ...current,
              description: changes.description,
              categoryId: changes.categoryId,
              lineTotal: ensureOutflowSign(
                canonicalValue(changes.lineTotal, "Enter a valid line total."),
              ),
            };
            if (changes.quantity === null) delete nextLine.quantity;
            else if (changes.quantity !== undefined) {
              nextLine.quantity = canonicalValue(
                changes.quantity,
                "Enter a valid quantity.",
              );
            }
            if (changes.unitPrice === null) delete nextLine.unitPrice;
            else if (changes.unitPrice !== undefined) {
              nextLine.unitPrice = canonicalValue(
                changes.unitPrice,
                "Enter a valid unit price.",
              );
            }
            updated = ReceiptPurchaseLineSchema.parse(nextLine);
          } else {
            if (
              changes.lineId !== undefined && changes.lineId !== null &&
              !aggregate.purchaseLines.some((line) =>
                line.id === changes.lineId
              )
            ) {
              throw new ReceiptDomainError(
                "invalid",
                "An adjustment link must reference a purchase line on this receipt.",
              );
            }
            const nextAdjustment: Record<string, unknown> = {
              ...current,
              description: changes.description,
              categoryId: changes.categoryId,
              amount: canonicalValue(
                changes.amount,
                "Enter a valid adjustment.",
              ),
            };
            if (changes.lineId === null) delete nextAdjustment.lineId;
            else if (changes.lineId !== undefined) {
              nextAdjustment.lineId = changes.lineId;
            }
            updated = ReceiptAdjustmentSchema.parse(nextAdjustment);
          }
        } catch (error) {
          if (error instanceof ReceiptDomainError) throw error;
          throw new ReceiptDomainError(
            "invalid",
            "Receipt line values are invalid.",
          );
        }
        await transaction.put(
          "records",
          updated.id,
          asOrganizationJsonValue(updated),
        );
        const receiptLines = new Map<StableId, ReceiptLine>([
          ...aggregate.purchaseLines.map((line) => [line.id, line] as const),
          ...aggregate.adjustments.map((line) => [line.id, line] as const),
        ]);
        receiptLines.set(updated.id, updated);
        if (
          "lineTotal" in updated && updated.description !== current.description
        ) {
          await refreshMatches(transaction, records, aggregate, [updated]);
        }
        for (const expense of aggregate.derivedExpenses) {
          const linkedLine = lineForExpense(expense, aggregate);
          const projected = expenseProjection(
            expense,
            aggregate.receipt,
            linkedLine === undefined
              ? undefined
              : receiptLines.get(linkedLine.id),
          );
          await transaction.put(
            "records",
            projected.id,
            asOrganizationJsonValue(projected),
          );
        }
        const nextRecords = await readReceiptRecords(transaction);
        return aggregateFromRecords(nextRecords, receiptId)!;
      });
    },

    addLine(receiptId, changes) {
      return store.transaction("readwrite", async (transaction) => {
        const records = await readReceiptRecords(transaction);
        const aggregate = aggregateFromRecords(records, receiptId);
        if (!aggregate) throw new ReceiptDomainError("not-found");
        validateEditableCategory(
          records,
          UNCATEGORIZED_CATEGORY_ID,
          changes.categoryId,
        );

        const lineId = options.nextId?.("line") ?? newReceiptLineId(
          nextReceiptLinePosition([
            ...aggregate.purchaseLines,
            ...aggregate.adjustments,
          ]),
        );
        if (records.ids.has(lineId) || records.tombstonedIds.has(lineId)) {
          throw new ReceiptDomainError("conflict");
        }
        const expenseIdResult = StableIdSchema.safeParse(`expense-${lineId}`);
        if (!expenseIdResult.success) {
          throw new ReceiptDomainError(
            "invalid",
            "The new receipt line could not receive a stable expense identity.",
          );
        }
        const expenseId = expenseIdResult.data;
        if (
          records.ids.has(expenseId) || records.tombstonedIds.has(expenseId)
        ) {
          throw new ReceiptDomainError("conflict");
        }

        let line: ReceiptLine;
        try {
          if (changes.type === "purchase") {
            const quantity = changes.quantity === undefined ||
                changes.quantity === null
              ? undefined
              : canonicalValue(changes.quantity, "Enter a valid quantity.");
            const unitPrice = changes.unitPrice === undefined ||
                changes.unitPrice === null
              ? undefined
              : canonicalValue(
                changes.unitPrice,
                "Enter a valid unit price.",
              );
            line = ReceiptPurchaseLineSchema.parse({
              schemaVersion: CURRENT_SCHEMA_VERSION,
              type: "receipt-purchase-line",
              id: lineId,
              receiptId,
              projectId: aggregate.receipt.projectId,
              categoryId: changes.categoryId,
              description: changes.description,
              ...(quantity === undefined ? {} : { quantity }),
              ...(unitPrice === undefined ? {} : { unitPrice }),
              lineTotal: ensureOutflowSign(
                canonicalValue(changes.lineTotal, "Enter a valid line total."),
              ),
            });
          } else {
            if (
              changes.lineId !== undefined && changes.lineId !== null &&
              !aggregate.purchaseLines.some((candidate) =>
                candidate.id === changes.lineId
              )
            ) {
              throw new ReceiptDomainError(
                "invalid",
                "An adjustment link must reference a purchase line on this receipt.",
              );
            }
            line = ReceiptAdjustmentSchema.parse({
              schemaVersion: CURRENT_SCHEMA_VERSION,
              type: "receipt-adjustment",
              id: lineId,
              receiptId,
              projectId: aggregate.receipt.projectId,
              categoryId: changes.categoryId,
              description: changes.description,
              amount: canonicalValue(
                changes.amount,
                "Enter a valid adjustment.",
              ),
              ...(changes.lineId === undefined || changes.lineId === null
                ? {}
                : { lineId: changes.lineId }),
            });
          }
        } catch (error) {
          if (error instanceof ReceiptDomainError) throw error;
          throw new ReceiptDomainError(
            "invalid",
            "Receipt line values are invalid.",
          );
        }

        const expense = ExpenseSchema.parse({
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "expense",
          id: expenseId,
          projectId: aggregate.receipt.projectId,
          categoryId: line.categoryId,
          date: aggregate.receipt.date,
          ...(aggregate.receipt.time === undefined
            ? {}
            : { time: aggregate.receipt.time }),
          amount: receiptLineAmount(line),
          currency: aggregate.receipt.currency,
          ...(aggregate.receipt.merchant === undefined
            ? {}
            : { merchant: aggregate.receipt.merchant }),
          description: line.description,
          source: line.type === "receipt-purchase-line"
            ? "receipt-line"
            : "adjustment",
          receiptId,
          receiptLineId: line.id,
        });
        await transaction.put(
          "records",
          line.id,
          asOrganizationJsonValue(line),
        );
        await transaction.put(
          "records",
          expense.id,
          asOrganizationJsonValue(expense),
        );
        if ("lineTotal" in line) {
          await saveReusedArticles(
            transaction,
            records,
            aggregate.receipt,
            [line],
            aggregate.barcodeObservations,
            aggregate.barcodeAssociations,
            now(),
            nextId,
          );
        }
        const nextRecords = await readReceiptRecords(transaction);
        return aggregateFromRecords(nextRecords, receiptId)!;
      });
    },

    deleteLine(receiptId, lineId) {
      return store.transaction("readwrite", async (transaction) => {
        const records = await readReceiptRecords(transaction);
        const aggregate = aggregateFromRecords(records, receiptId);
        if (!aggregate) throw new ReceiptDomainError("not-found");
        const purchase = aggregate.purchaseLines.find((line) =>
          line.id === lineId
        );
        const adjustment = aggregate.adjustments.find((line) =>
          line.id === lineId
        );
        if (!purchase && !adjustment) throw new ReceiptDomainError("not-found");
        const deletedAt = now();
        if (purchase && aggregate.purchaseLines.length === 1) {
          await deleteAggregate(
            transaction,
            aggregate,
            records,
            deletedAt,
            deviceId,
          );
          return { deletedReceipt: true, deletedLineId: lineId };
        }
        const targetType = purchase
          ? "receipt-purchase-line" as const
          : "receipt-adjustment" as const;
        const obsoleteAssociations = aggregate.barcodeAssociations.filter(
          (assoc) => assoc.targetId === lineId,
        );
        const recordsToDelete = [
          { type: targetType, id: lineId },
          ...aggregate.derivedExpenses
            .filter((expense) =>
              lineForExpense(expense, aggregate)?.id === lineId
            )
            .map((expense) => ({ type: "expense" as const, id: expense.id })),
          ...obsoleteAssociations.map((assoc) => ({
            type: "barcode-association" as const,
            id: assoc.id,
          })),
        ];
        ensureTombstoneIdsAvailable(records, recordsToDelete);
        await deleteReceiptRecord(
          transaction,
          targetType,
          lineId,
          deletedAt,
          deviceId,
        );
        for (const expense of aggregate.derivedExpenses) {
          if (lineForExpense(expense, aggregate)?.id === lineId) {
            await deleteReceiptRecord(
              transaction,
              "expense",
              expense.id,
              deletedAt,
              deviceId,
            );
          }
        }
        for (const assoc of obsoleteAssociations) {
          await deleteReceiptRecord(
            transaction,
            "barcode-association",
            assoc.id,
            deletedAt,
            deviceId,
          );
        }
        if (purchase) {
          for (
            const linked of aggregate.adjustments.filter((line) =>
              line.lineId === lineId
            )
          ) {
            const unlinked: Record<string, unknown> = { ...linked };
            delete unlinked.lineId;
            const parsed = ReceiptAdjustmentSchema.parse(unlinked);
            await transaction.put(
              "records",
              parsed.id,
              asOrganizationJsonValue(parsed),
            );
          }
        }
        const nextRecords = await readReceiptRecords(transaction);
        const nextAggregate = aggregateFromRecords(nextRecords, receiptId);
        if (!nextAggregate) throw new ReceiptDomainError("corrupt-data");
        return {
          aggregate: nextAggregate,
          deletedReceipt: false,
          deletedLineId: lineId,
        };
      });
    },

    deleteReceipt(receiptId) {
      return store.transaction("readwrite", async (transaction) => {
        const records = await readReceiptRecords(transaction);
        const aggregate = aggregateFromRecords(records, receiptId);
        if (!aggregate) throw new ReceiptDomainError("not-found");
        await deleteAggregate(
          transaction,
          aggregate,
          records,
          now(),
          deviceId,
        );
        return { deletedReceipt: true };
      });
    },
  };
}
