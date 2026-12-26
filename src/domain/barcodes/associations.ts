import type {
  AssociationReviewStatus,
  BarcodeAssociation,
  BarcodeObservation,
  Product,
  ProductIdentifier,
} from "../schema/barcodes.ts";
import type {
  Category,
  ReceiptAdjustment,
  ReceiptParent,
  ReceiptPurchaseLine,
} from "../schema/records.ts";
import type { BarcodeQueryDatasetLike } from "./enrichment.ts";
import { stableHashHex } from "./hash.ts";

/**
 * Deterministic fingerprint of the evidence available to match a receipt
 * observation to receipt lines (lines, adjustments, merchant, and resolved
 * product identity). Changes trigger reconsideration of previously reviewed
 * ambiguous / no_matching_line observations.
 */
export function computeObservationEvidenceHash(input: {
  readonly receipt: ReceiptParent;
  readonly purchaseLines: readonly ReceiptPurchaseLine[];
  readonly adjustments: readonly ReceiptAdjustment[];
  readonly product: Product | undefined;
}): string {
  const payload = {
    merchant: input.receipt.merchant ?? "",
    lines: input.purchaseLines
      .map((line) =>
        `${line.id}|${line.description}|${
          line.quantity ?? ""
        }|${line.lineTotal}`
      )
      .sort(),
    adjustments: input.adjustments
      .map((adj) => `${adj.id}|${adj.description}|${adj.amount}`)
      .sort(),
    product: input.product
      ? {
        id: input.product.id,
        name: input.product.name ?? "",
        standardizedName: input.product.standardizedName ?? "",
        brand: input.product.brand ?? "",
        manufacturer: input.product.manufacturer ?? "",
        variant: input.product.variant ?? "",
        package: input.product.package?.rawText ?? "",
      }
      : null,
  };
  return stableHashHex(JSON.stringify(payload), 20);
}

export type ObservationAssociationEvaluation = {
  readonly effectiveStatus: AssociationReviewStatus;
  readonly associationCount: number;
  readonly needsWork: boolean;
  readonly needsReconsideration: boolean;
  readonly reconsiderationReason?: string;
  readonly evidenceHash?: string;
};

export function evaluateObservationAssociation(input: {
  readonly observation: BarcodeObservation;
  readonly associations: readonly BarcodeAssociation[];
  readonly receipt?: ReceiptParent;
  readonly purchaseLines?: readonly ReceiptPurchaseLine[];
  readonly adjustments?: readonly ReceiptAdjustment[];
  readonly product?: Product;
}): ObservationAssociationEvaluation {
  const { observation, associations } = input;
  const associationCount = associations.length;

  // Standalone expense observations are already bound to their expense owner.
  if (observation.ownerType === "expense") {
    return {
      effectiveStatus: observation.associationReview?.status ?? "completed",
      associationCount: 0,
      needsWork: false,
      needsReconsideration: false,
    };
  }

  const evidenceHash = input.receipt
    ? computeObservationEvidenceHash({
      receipt: input.receipt,
      purchaseLines: input.purchaseLines ?? [],
      adjustments: input.adjustments ?? [],
      product: input.product,
    })
    : undefined;

  const review = observation.associationReview;
  if (!review) {
    if (associationCount > 0) {
      return {
        effectiveStatus: "completed",
        associationCount,
        needsWork: false,
        needsReconsideration: false,
        ...(evidenceHash === undefined ? {} : { evidenceHash }),
      };
    }
    return {
      effectiveStatus: "unreviewed",
      associationCount: 0,
      needsWork: true,
      needsReconsideration: false,
      ...(evidenceHash === undefined ? {} : { evidenceHash }),
    };
  }

  const evidenceChanged = evidenceHash !== undefined &&
    review.evidenceHash !== undefined &&
    evidenceHash !== review.evidenceHash;

  if (
    evidenceChanged &&
    (review.status === "no_matching_line" ||
      review.status === "ambiguous" ||
      review.status === "partial")
  ) {
    return {
      effectiveStatus: review.status,
      associationCount,
      needsWork: true,
      needsReconsideration: true,
      reconsiderationReason: "receipt_or_product_evidence_changed",
      evidenceHash,
    };
  }

  const needsWork = review.status === "unreviewed" ||
    review.status === "partial";
  return {
    effectiveStatus: review.status,
    associationCount,
    needsWork,
    needsReconsideration: false,
    ...(evidenceHash === undefined ? {} : { evidenceHash }),
  };
}

export type BarcodeObservationQueryItem = {
  readonly observation: BarcodeObservation;
  readonly identifier?: ProductIdentifier;
  readonly productSummary?: {
    readonly id: string;
    readonly name?: string;
    readonly brand?: string;
    readonly variant?: string;
    readonly productType?: string;
  };
  readonly associations: readonly BarcodeAssociation[];
  readonly evaluation: ObservationAssociationEvaluation;
};

export function queryBarcodeObservations(
  dataset: BarcodeQueryDatasetLike,
  options: {
    readonly projectId?: string;
    readonly receiptId?: string;
    readonly expenseId?: string;
    readonly identifierId?: string;
    readonly productId?: string;
    readonly ownerType?: "receipt" | "expense";
    readonly associationStatuses?: readonly AssociationReviewStatus[];
    readonly needsAssociationWork?: boolean;
    readonly limit?: number;
    readonly offset?: number;
  } = {},
): {
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly items: readonly BarcodeObservationQueryItem[];
} {
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const offset = Math.max(0, options.offset ?? 0);

  const identifiersById = new Map(
    (dataset.productIdentifiers ?? []).map((id) => [id.id, id]),
  );
  const productsById = new Map(
    (dataset.products ?? []).map((p) => [p.id, p]),
  );
  const receiptsById = new Map(dataset.receipts.map((r) => [r.id, r]));
  const purchaseLinesByReceipt = new Map<string, ReceiptPurchaseLine[]>();
  for (const line of dataset.receiptPurchaseLines) {
    const list = purchaseLinesByReceipt.get(line.receiptId) ?? [];
    list.push(line);
    purchaseLinesByReceipt.set(line.receiptId, list);
  }
  const adjustmentsByReceipt = new Map<string, ReceiptAdjustment[]>();
  for (const adj of dataset.receiptAdjustments) {
    const list = adjustmentsByReceipt.get(adj.receiptId) ?? [];
    list.push(adj);
    adjustmentsByReceipt.set(adj.receiptId, list);
  }
  const associationsByObsId = new Map<string, BarcodeAssociation[]>();
  for (const assoc of dataset.barcodeAssociations ?? []) {
    const list = associationsByObsId.get(assoc.observationId) ?? [];
    list.push(assoc);
    associationsByObsId.set(assoc.observationId, list);
  }

  const matched: BarcodeObservationQueryItem[] = [];
  for (const observation of dataset.barcodeObservations ?? []) {
    if (options.projectId && observation.projectId !== options.projectId) {
      continue;
    }
    if (options.ownerType && observation.ownerType !== options.ownerType) {
      continue;
    }
    if (
      options.receiptId &&
      (observation.ownerType !== "receipt" ||
        observation.ownerId !== options.receiptId)
    ) {
      continue;
    }
    if (
      options.expenseId &&
      (observation.ownerType !== "expense" ||
        observation.ownerId !== options.expenseId)
    ) {
      continue;
    }
    if (
      options.identifierId &&
      observation.identifierId !== options.identifierId
    ) {
      continue;
    }
    const identifier = identifiersById.get(observation.identifierId);
    if (
      options.productId &&
      identifier?.productId !== options.productId
    ) {
      continue;
    }
    const product = identifier?.productId
      ? productsById.get(identifier.productId)
      : undefined;
    const associations = associationsByObsId.get(observation.id) ?? [];
    const receipt = observation.ownerType === "receipt"
      ? receiptsById.get(observation.ownerId)
      : undefined;
    const evaluation = evaluateObservationAssociation({
      observation,
      associations,
      receipt,
      purchaseLines: receipt
        ? purchaseLinesByReceipt.get(receipt.id) ?? []
        : undefined,
      adjustments: receipt
        ? adjustmentsByReceipt.get(receipt.id) ?? []
        : undefined,
      product,
    });
    if (
      options.associationStatuses &&
      !options.associationStatuses.includes(evaluation.effectiveStatus)
    ) {
      continue;
    }
    if (
      options.needsAssociationWork !== undefined &&
      evaluation.needsWork !== options.needsAssociationWork
    ) {
      continue;
    }
    matched.push({
      observation,
      ...(identifier === undefined ? {} : { identifier }),
      ...(product === undefined ? {} : {
        productSummary: {
          id: product.id,
          ...(product.name === undefined ? {} : { name: product.name }),
          ...(product.brand === undefined ? {} : { brand: product.brand }),
          ...(product.variant === undefined
            ? {}
            : { variant: product.variant }),
          ...(product.productType === undefined
            ? {}
            : { productType: product.productType }),
        },
      }),
      associations,
      evaluation,
    });
  }

  matched.sort((a, b) => a.observation.id.localeCompare(b.observation.id));
  const page = matched.slice(offset, offset + limit);
  return {
    total: matched.length,
    offset,
    limit,
    hasMore: offset + limit < matched.length,
    items: page,
  };
}

export function buildReceiptAssociationContext(
  dataset: BarcodeQueryDatasetLike & {
    readonly categories: readonly Category[];
  },
  receiptId: string,
  options: { readonly includeFullProductAttributes?: boolean } = {},
) {
  const receipt = dataset.receipts.find((r) => r.id === receiptId);
  if (!receipt) return undefined;

  const categoriesById = new Map(dataset.categories.map((c) => [c.id, c.name]));
  const identifiersById = new Map(
    (dataset.productIdentifiers ?? []).map((id) => [id.id, id]),
  );
  const productsById = new Map(
    (dataset.products ?? []).map((p) => [p.id, p]),
  );
  const purchaseLines = dataset.receiptPurchaseLines.filter(
    (line) => line.receiptId === receiptId,
  );
  const adjustments = dataset.receiptAdjustments.filter(
    (adj) => adj.receiptId === receiptId,
  );
  const observations = (dataset.barcodeObservations ?? []).filter(
    (obs) => obs.ownerType === "receipt" && obs.ownerId === receiptId,
  );
  const associations = (dataset.barcodeAssociations ?? []).filter(
    (assoc) => assoc.receiptId === receiptId,
  );
  const associationsByObsId = new Map<string, BarcodeAssociation[]>();
  const associationsByLineId = new Map<string, BarcodeAssociation[]>();
  for (const assoc of associations) {
    const obsList = associationsByObsId.get(assoc.observationId) ?? [];
    obsList.push(assoc);
    associationsByObsId.set(assoc.observationId, obsList);
    const lineList = associationsByLineId.get(assoc.targetId) ?? [];
    lineList.push(assoc);
    associationsByLineId.set(assoc.targetId, lineList);
  }

  return {
    receipt: {
      id: receipt.id,
      projectId: receipt.projectId,
      date: receipt.date,
      ...(receipt.time === undefined ? {} : { time: receipt.time }),
      ...(receipt.merchant === undefined ? {} : { merchant: receipt.merchant }),
      currency: receipt.currency,
      printedTotal: receipt.printedTotal,
    },
    purchaseLines: purchaseLines.map((line) => ({
      id: line.id,
      description: line.description,
      categoryId: line.categoryId,
      categoryName: categoriesById.get(line.categoryId) ?? line.categoryId,
      ...(line.quantity === undefined ? {} : { quantity: line.quantity }),
      ...(line.unitPrice === undefined ? {} : { unitPrice: line.unitPrice }),
      lineTotal: line.lineTotal,
      associatedObservationIds: (associationsByLineId.get(line.id) ?? []).map(
        (a) => a.observationId,
      ),
    })),
    adjustments: adjustments.map((adj) => ({
      id: adj.id,
      description: adj.description,
      categoryId: adj.categoryId,
      categoryName: categoriesById.get(adj.categoryId) ?? adj.categoryId,
      amount: adj.amount,
      ...(adj.lineId === undefined ? {} : { lineId: adj.lineId }),
      associatedObservationIds: (associationsByLineId.get(adj.id) ?? []).map(
        (a) => a.observationId,
      ),
    })),
    observations: observations.map((obs) => {
      const identifier = identifiersById.get(obs.identifierId);
      const product = identifier?.productId
        ? productsById.get(identifier.productId)
        : undefined;
      const obsAssocs = associationsByObsId.get(obs.id) ?? [];
      const evaluation = evaluateObservationAssociation({
        observation: obs,
        associations: obsAssocs,
        receipt,
        purchaseLines,
        adjustments,
        product,
      });
      return {
        observation: obs,
        ...(identifier === undefined ? {} : {
          identifier: {
            id: identifier.id,
            kind: identifier.kind,
            scope: identifier.scope,
            normalizedValue: identifier.normalizedValue,
            displayValue: identifier.displayValue,
            ...(identifier.gtinSubtype === undefined
              ? {}
              : { gtinSubtype: identifier.gtinSubtype }),
            ...(identifier.productId === undefined
              ? {}
              : { productId: identifier.productId }),
          },
        }),
        ...(product === undefined ? {} : {
          product: options.includeFullProductAttributes ? product : {
            id: product.id,
            ...(product.name === undefined ? {} : { name: product.name }),
            ...(product.standardizedName === undefined
              ? {}
              : { standardizedName: product.standardizedName }),
            ...(product.brand === undefined ? {} : { brand: product.brand }),
            ...(product.manufacturer === undefined
              ? {}
              : { manufacturer: product.manufacturer }),
            ...(product.variant === undefined
              ? {}
              : { variant: product.variant }),
            ...(product.productType === undefined
              ? {}
              : { productType: product.productType }),
            ...(product.package === undefined
              ? {}
              : { package: product.package }),
          },
        }),
        associations: obsAssocs,
        evaluation,
      };
    }),
    associations,
  };
}
