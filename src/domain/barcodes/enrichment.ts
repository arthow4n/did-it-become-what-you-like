import { moneyAdd } from "../money/index.ts";
import type {
  BarcodeAssociation,
  BarcodeObservation,
  IdentifierEnrichmentStatus,
  Product,
  ProductFieldStatus,
  ProductIdentifier,
} from "../schema/barcodes.ts";
import type {
  Expense,
  ReceiptAdjustment,
  ReceiptParent,
  ReceiptPurchaseLine,
} from "../schema/records.ts";
import { DEFAULT_ENRICHMENT_FIELDS } from "./conventions.ts";
import { stableHashHex } from "./hash.ts";

export type BarcodeQueryDatasetLike = {
  readonly expenses: readonly Expense[];
  readonly receipts: readonly ReceiptParent[];
  readonly receiptPurchaseLines: readonly ReceiptPurchaseLine[];
  readonly receiptAdjustments: readonly ReceiptAdjustment[];
  readonly barcodeObservations?: readonly BarcodeObservation[];
  readonly barcodeAssociations?: readonly BarcodeAssociation[];
  readonly productIdentifiers?: readonly ProductIdentifier[];
  readonly products?: readonly Product[];
};

export function getProductFieldValue(
  product: Product | undefined,
  field: string,
): unknown {
  if (!product) return undefined;
  if (field.startsWith("attributes.")) {
    const key = field.slice("attributes.".length);
    return product.attributes?.[key];
  }
  if (field === "name") return product.name;
  if (field === "standardizedName") return product.standardizedName;
  if (field === "brand") return product.brand;
  if (field === "variant") return product.variant;
  if (field === "productType") return product.productType;
  if (field === "manufacturer") return product.manufacturer;
  if (field === "modelNumber") return product.modelNumber;
  if (field === "package") return product.package;
  if (field === "externalReferences") return product.externalReferences;
  return product.attributes?.[field];
}

export function normalizeRequestedFieldName(field: string): string {
  const trimmed = field.trim();
  const coreSet = new Set([
    "name",
    "standardizedName",
    "brand",
    "variant",
    "productType",
    "manufacturer",
    "modelNumber",
    "package",
    "externalReferences",
  ]);
  if (coreSet.has(trimmed) || trimmed.startsWith("attributes.")) {
    return trimmed;
  }
  return `attributes.${trimmed}`;
}

export function computePurchaseContextFingerprint(input: {
  readonly observations: readonly BarcodeObservation[];
  readonly receiptsById: ReadonlyMap<string, ReceiptParent>;
  readonly expensesById: ReadonlyMap<string, Expense>;
  readonly linesById: ReadonlyMap<
    string,
    ReceiptPurchaseLine | ReceiptAdjustment
  >;
  readonly associationsByObsId: ReadonlyMap<
    string,
    readonly BarcodeAssociation[]
  >;
}): string {
  const parts = input.observations
    .map((obs) => {
      const ownerLabel = obs.ownerType === "receipt"
        ? input.receiptsById.get(obs.ownerId)?.merchant ?? ""
        : (() => {
          const exp = input.expensesById.get(obs.ownerId);
          return `${exp?.merchant ?? ""}|${exp?.description ?? ""}`;
        })();
      const linkedLines = (input.associationsByObsId.get(obs.id) ?? [])
        .map((assoc) => input.linesById.get(assoc.targetId)?.description ?? "")
        .sort()
        .join(",");
      const refs = (obs.externalReferences ?? [])
        .map((r) => `${r.kind}:${r.scope ?? ""}:${r.value}`)
        .sort()
        .join(",");
      const meta = obs.metadata ? JSON.stringify(obs.metadata) : "";
      return `${obs.rawValue}|${obs.symbology}|${obs.productUrl ?? ""}|${
        obs.fieldName ?? ""
      }|${refs}|${meta}|${obs.note ?? ""}|${ownerLabel}|${linkedLines}`;
    })
    .sort();
  return stableHashHex(parts.join("\n"), 20);
}

export type IdentifierEnrichmentEvaluation = {
  readonly status: IdentifierEnrichmentStatus;
  readonly missingFields: readonly string[];
  readonly satisfiedFields: readonly string[];
  readonly fieldStatuses: Readonly<
    Record<string, ProductFieldStatus | "missing">
  >;
  readonly retryEligible: boolean;
  readonly retryReason?: string;
  readonly needsWork: boolean;
};

export function evaluateIdentifierEnrichment(
  identifier: ProductIdentifier,
  product: Product | undefined,
  requestedFields: readonly string[] = DEFAULT_ENRICHMENT_FIELDS,
  nowIso: string,
  currentEvidenceFingerprint?: string,
): IdentifierEnrichmentEvaluation {
  const normalizedRequested = requestedFields.map(normalizeRequestedFieldName);
  const notApplicableSet = new Set(
    identifier.enrichment?.notApplicableFields ?? [],
  );
  const researchedSet = new Set(identifier.enrichment?.researchedFields ?? []);
  const missingFields: string[] = [];
  const satisfiedFields: string[] = [];
  const fieldStatuses: Record<string, ProductFieldStatus | "missing"> = {};

  for (const field of normalizedRequested) {
    const meta = product?.fieldMeta?.[field];
    const value = getProductFieldValue(product, field);
    if (meta?.status === "not_applicable" || notApplicableSet.has(field)) {
      fieldStatuses[field] = "not_applicable";
      satisfiedFields.push(field);
      continue;
    }
    if (
      value !== undefined &&
      meta?.status !== "not_found" &&
      meta?.status !== "ambiguous"
    ) {
      fieldStatuses[field] = meta?.status ?? "documented";
      satisfiedFields.push(field);
      continue;
    }
    if (meta?.status === "not_found") {
      fieldStatuses[field] = "not_found";
      missingFields.push(field);
      continue;
    }
    if (meta?.status === "ambiguous") {
      fieldStatuses[field] = "ambiguous";
      missingFields.push(field);
      continue;
    }
    fieldStatuses[field] = "missing";
    missingFields.push(field);
  }

  const stored = identifier.enrichment;
  const nowMs = Date.parse(nowIso);
  const retryAfterMs = stored?.retryAfter ? Date.parse(stored.retryAfter) : NaN;
  const retryAfterElapsed = Number.isFinite(retryAfterMs) &&
    nowMs >= retryAfterMs;
  const hasNewEvidence = currentEvidenceFingerprint !== undefined &&
    stored?.evidenceFingerprint !== undefined &&
    currentEvidenceFingerprint !== stored.evidenceFingerprint;

  if (stored?.status === "not_researchable") {
    return {
      status: "not_researchable",
      missingFields,
      satisfiedFields,
      fieldStatuses,
      retryEligible: false,
      needsWork: false,
    };
  }

  // All requested fields are satisfied (filled or explicitly not_applicable).
  if (missingFields.length === 0) {
    return {
      status: "completed",
      missingFields: [],
      satisfiedFields,
      fieldStatuses,
      retryEligible: false,
      needsWork: false,
    };
  }

  // Never researched at all.
  if (!stored || stored.status === "never_researched") {
    return {
      status: satisfiedFields.length > 0 ? "partial" : "never_researched",
      missingFields,
      satisfiedFields,
      fieldStatuses,
      retryEligible: true,
      retryReason: "never_researched",
      needsWork: true,
    };
  }

  // Previously researched fields that were NOT yet attempted should be discovered
  // even if earlier research for a different field set completed.
  const hasUnresearchedRequestedField = missingFields.some(
    (field) => !researchedSet.has(field),
  );
  if (
    stored.status === "completed" &&
    hasUnresearchedRequestedField
  ) {
    return {
      status: satisfiedFields.length > 0 ? "partial" : "never_researched",
      missingFields,
      satisfiedFields,
      fieldStatuses,
      retryEligible: true,
      retryReason: "new_requested_fields",
      needsWork: true,
    };
  }

  if (hasNewEvidence) {
    return {
      status: stored.status,
      missingFields,
      satisfiedFields,
      fieldStatuses,
      retryEligible: true,
      retryReason: "new_evidence",
      needsWork: true,
    };
  }

  if (stored.status === "temporary_failure") {
    const eligible = !stored.retryAfter || retryAfterElapsed;
    return {
      status: "temporary_failure",
      missingFields,
      satisfiedFields,
      fieldStatuses,
      retryEligible: eligible,
      ...(eligible ? { retryReason: "retry_after_elapsed" } : {}),
      needsWork: eligible,
    };
  }

  if (stored.status === "not_found") {
    const eligible = retryAfterElapsed || hasUnresearchedRequestedField;
    return {
      status: "not_found",
      missingFields,
      satisfiedFields,
      fieldStatuses,
      retryEligible: eligible,
      ...(eligible
        ? {
          retryReason: hasUnresearchedRequestedField
            ? "new_requested_fields"
            : "retry_after_elapsed",
        }
        : {}),
      needsWork: eligible,
    };
  }

  if (stored.status === "ambiguous") {
    const eligible = retryAfterElapsed;
    return {
      status: "ambiguous",
      missingFields,
      satisfiedFields,
      fieldStatuses,
      retryEligible: eligible,
      ...(eligible ? { retryReason: "retry_after_elapsed" } : {}),
      needsWork: eligible,
    };
  }

  // partial or completed with missing unresearched fields
  if (stored.status === "partial") {
    const eligible = hasUnresearchedRequestedField || !stored.retryAfter ||
      retryAfterElapsed;
    return {
      status: "partial",
      missingFields,
      satisfiedFields,
      fieldStatuses,
      retryEligible: eligible,
      ...(eligible
        ? {
          retryReason: hasUnresearchedRequestedField
            ? "missing_requested_fields"
            : "retry_after_elapsed",
        }
        : {}),
      needsWork: eligible,
    };
  }

  return {
    status: stored.status,
    missingFields,
    satisfiedFields,
    fieldStatuses,
    retryEligible: retryAfterElapsed,
    ...(retryAfterElapsed ? { retryReason: "retry_after_elapsed" } : {}),
    needsWork: retryAfterElapsed,
  };
}

export type EnrichmentCandidateSummary = {
  readonly identifier: ProductIdentifier;
  readonly productSummary?: {
    readonly id: string;
    readonly name?: string;
    readonly standardizedName?: string;
    readonly brand?: string;
    readonly manufacturer?: string;
    readonly variant?: string;
    readonly productType?: string;
  };
  readonly evaluation: IdentifierEnrichmentEvaluation;
  readonly observationCount: number;
  readonly purchaseCount: number;
  readonly projectIds: readonly string[];
  readonly firstPurchaseDate?: string;
  readonly lastPurchaseDate?: string;
  readonly spendingByCurrency: Readonly<Record<string, string>>;
  readonly merchants: readonly string[];
  readonly rawValues: readonly string[];
  readonly productUrls?: readonly string[];
  readonly fieldNames?: readonly string[];
  readonly externalReferences?: readonly {
    readonly kind: string;
    readonly value: string;
    readonly scope?: string;
    readonly fieldName?: string;
    readonly url?: string;
  }[];
  readonly evidenceFingerprint: string;
};

export function discoverEnrichmentCandidates(
  dataset: BarcodeQueryDatasetLike,
  options: {
    readonly projectId?: string;
    readonly requestedFields?: readonly string[];
    readonly statuses?: readonly IdentifierEnrichmentStatus[];
    readonly includeCompleted?: boolean;
    readonly includeIneligibleRetry?: boolean;
    readonly nowIso: string;
    readonly limit?: number;
    readonly offset?: number;
  },
): {
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly requestedFields: readonly string[];
  readonly items: readonly EnrichmentCandidateSummary[];
} {
  const requestedFields =
    (options.requestedFields?.length
      ? options.requestedFields
      : DEFAULT_ENRICHMENT_FIELDS).map(normalizeRequestedFieldName);
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const offset = Math.max(0, options.offset ?? 0);

  const observations = dataset.barcodeObservations ?? [];
  const associations = dataset.barcodeAssociations ?? [];
  const identifiers = dataset.productIdentifiers ?? [];
  const productsById = new Map(
    (dataset.products ?? []).map((product) => [product.id, product]),
  );
  const receiptsById = new Map(dataset.receipts.map((r) => [r.id, r]));
  const expensesById = new Map(dataset.expenses.map((e) => [e.id, e]));
  const linesById = new Map<string, ReceiptPurchaseLine | ReceiptAdjustment>([
    ...dataset.receiptPurchaseLines.map((l) => [l.id, l] as const),
    ...dataset.receiptAdjustments.map((a) => [a.id, a] as const),
  ]);
  const obsByIdentifier = new Map<string, BarcodeObservation[]>();
  for (const obs of observations) {
    if (options.projectId && obs.projectId !== options.projectId) continue;
    const list = obsByIdentifier.get(obs.identifierId) ?? [];
    list.push(obs);
    obsByIdentifier.set(obs.identifierId, list);
  }
  const associationsByObsId = new Map<string, BarcodeAssociation[]>();
  for (const assoc of associations) {
    const list = associationsByObsId.get(assoc.observationId) ?? [];
    list.push(assoc);
    associationsByObsId.set(assoc.observationId, list);
  }

  const candidates: EnrichmentCandidateSummary[] = [];
  for (const identifier of identifiers) {
    const matchedObs = obsByIdentifier.get(identifier.id) ?? [];
    if (options.projectId && matchedObs.length === 0) continue;

    const evidenceFingerprint = computePurchaseContextFingerprint({
      observations: matchedObs,
      receiptsById,
      expensesById,
      linesById,
      associationsByObsId,
    });
    const product = identifier.productId
      ? productsById.get(identifier.productId)
      : undefined;
    const evaluation = evaluateIdentifierEnrichment(
      identifier,
      product,
      requestedFields,
      options.nowIso,
      evidenceFingerprint,
    );

    if (options.statuses && !options.statuses.includes(evaluation.status)) {
      continue;
    }
    if (!options.includeCompleted && evaluation.status === "completed") {
      continue;
    }
    if (
      !options.includeIneligibleRetry &&
      !options.statuses &&
      !evaluation.needsWork
    ) {
      continue;
    }

    const purchaseKeys = new Set<string>();
    const projectIdSet = new Set<string>();
    const merchantSet = new Set<string>();
    const rawValueSet = new Set<string>();
    const productUrlSet = new Set<string>();
    const fieldNameSet = new Set<string>();
    const refByKey = new Map<
      string,
      {
        readonly kind: string;
        readonly value: string;
        readonly scope?: string;
        readonly fieldName?: string;
        readonly url?: string;
      }
    >();
    const countedSpendKeys = new Set<string>();
    const spendByCurrency: Record<string, string> = {};
    let firstDate: string | undefined;
    let lastDate: string | undefined;

    if (identifier.fieldName) fieldNameSet.add(identifier.fieldName);
    for (const ref of product?.externalReferences ?? []) {
      if (ref.kind === "product_url") productUrlSet.add(ref.value);
      if (ref.url) productUrlSet.add(ref.url);
      if (ref.fieldName) fieldNameSet.add(ref.fieldName);
      refByKey.set(`${ref.kind}\u0000${ref.scope ?? ""}\u0000${ref.value}`, {
        kind: ref.kind,
        value: ref.value,
        ...(ref.scope === undefined ? {} : { scope: ref.scope }),
        ...(ref.fieldName === undefined ? {} : { fieldName: ref.fieldName }),
        ...(ref.url === undefined ? {} : { url: ref.url }),
      });
    }

    for (const obs of matchedObs) {
      purchaseKeys.add(`${obs.ownerType}:${obs.ownerId}`);
      projectIdSet.add(obs.projectId);
      rawValueSet.add(obs.rawValue);
      if (obs.productUrl) productUrlSet.add(obs.productUrl);
      if (obs.fieldName) fieldNameSet.add(obs.fieldName);
      for (const ref of obs.externalReferences ?? []) {
        if (ref.kind === "product_url") productUrlSet.add(ref.value);
        if (ref.url) productUrlSet.add(ref.url);
        if (ref.fieldName) fieldNameSet.add(ref.fieldName);
        refByKey.set(`${ref.kind}\u0000${ref.scope ?? ""}\u0000${ref.value}`, {
          kind: ref.kind,
          value: ref.value,
          ...(ref.scope === undefined ? {} : { scope: ref.scope }),
          ...(ref.fieldName === undefined ? {} : { fieldName: ref.fieldName }),
          ...(ref.url === undefined ? {} : { url: ref.url }),
        });
      }
      if (obs.ownerType === "receipt") {
        const receipt = receiptsById.get(obs.ownerId);
        if (receipt) {
          if (receipt.merchant) merchantSet.add(receipt.merchant);
          if (!firstDate || receipt.date < firstDate) firstDate = receipt.date;
          if (!lastDate || receipt.date > lastDate) lastDate = receipt.date;
          // Sum each linked line at most once per identifier to avoid double-counting.
          const assocs = associationsByObsId.get(obs.id) ?? [];
          for (const assoc of assocs) {
            const line = linesById.get(assoc.targetId);
            if (!line) continue;
            const spendKey = `line:${line.id}`;
            if (countedSpendKeys.has(spendKey)) continue;
            countedSpendKeys.add(spendKey);
            const amount = "lineTotal" in line ? line.lineTotal : line.amount;
            const prev = spendByCurrency[receipt.currency] ?? "0";
            spendByCurrency[receipt.currency] = moneyAdd(prev, amount);
          }
        }
      } else {
        const expense = expensesById.get(obs.ownerId);
        if (expense) {
          if (expense.merchant) merchantSet.add(expense.merchant);
          if (!firstDate || expense.date < firstDate) firstDate = expense.date;
          if (!lastDate || expense.date > lastDate) lastDate = expense.date;
          const spendKey = `expense:${expense.id}`;
          if (!countedSpendKeys.has(spendKey)) {
            countedSpendKeys.add(spendKey);
            const prev = spendByCurrency[expense.currency] ?? "0";
            spendByCurrency[expense.currency] = moneyAdd(prev, expense.amount);
          }
        }
      }
    }

    candidates.push({
      identifier,
      ...(product === undefined ? {} : {
        productSummary: {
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
        },
      }),
      evaluation,
      observationCount: matchedObs.length,
      purchaseCount: purchaseKeys.size,
      projectIds: [...projectIdSet].sort(),
      ...(firstDate === undefined ? {} : { firstPurchaseDate: firstDate }),
      ...(lastDate === undefined ? {} : { lastPurchaseDate: lastDate }),
      spendingByCurrency: spendByCurrency,
      merchants: [...merchantSet].sort().slice(0, 10),
      rawValues: [...rawValueSet].sort().slice(0, 10),
      ...(productUrlSet.size === 0
        ? {}
        : { productUrls: [...productUrlSet].sort().slice(0, 10) }),
      ...(fieldNameSet.size === 0
        ? {}
        : { fieldNames: [...fieldNameSet].sort().slice(0, 10) }),
      ...(refByKey.size === 0
        ? {}
        : { externalReferences: [...refByKey.values()].slice(0, 16) }),
      evidenceFingerprint,
    });
  }

  // Prioritize by purchase count (desc), then most recent purchase date (desc), then id.
  candidates.sort((a, b) =>
    b.purchaseCount - a.purchaseCount ||
    b.observationCount - a.observationCount ||
    (b.lastPurchaseDate ?? "").localeCompare(a.lastPurchaseDate ?? "") ||
    a.identifier.id.localeCompare(b.identifier.id)
  );

  const page = candidates.slice(offset, offset + limit);
  return {
    total: candidates.length,
    offset,
    limit,
    hasMore: offset + limit < candidates.length,
    requestedFields,
    items: page,
  };
}

export function summarizeBarcodeCoverage(
  dataset: BarcodeQueryDatasetLike,
  options: {
    readonly projectId?: string;
    readonly requestedFields?: readonly string[];
    readonly nowIso: string;
  },
) {
  const requestedFields =
    (options.requestedFields?.length
      ? options.requestedFields
      : DEFAULT_ENRICHMENT_FIELDS).map(normalizeRequestedFieldName);
  const observations = (dataset.barcodeObservations ?? []).filter((obs) =>
    !options.projectId || obs.projectId === options.projectId
  );
  const associations = (dataset.barcodeAssociations ?? []).filter((assoc) =>
    !options.projectId || assoc.projectId === options.projectId
  );
  const productsById = new Map(
    (dataset.products ?? []).map((p) => [p.id, p]),
  );
  const identifiers = dataset.productIdentifiers ?? [];
  const activeIdentifierIds = options.projectId
    ? new Set(observations.map((obs) => obs.identifierId))
    : undefined;

  const enrichmentCounts: Record<IdentifierEnrichmentStatus, number> = {
    never_researched: 0,
    partial: 0,
    not_found: 0,
    ambiguous: 0,
    temporary_failure: 0,
    not_researchable: 0,
    completed: 0,
  };
  let identifiersNeedingWork = 0;
  let scopedIdentifiers = 0;

  for (const identifier of identifiers) {
    if (activeIdentifierIds && !activeIdentifierIds.has(identifier.id)) {
      continue;
    }
    scopedIdentifiers += 1;
    const product = identifier.productId
      ? productsById.get(identifier.productId)
      : undefined;
    const evaluation = evaluateIdentifierEnrichment(
      identifier,
      product,
      requestedFields,
      options.nowIso,
    );
    enrichmentCounts[evaluation.status] += 1;
    if (evaluation.needsWork) identifiersNeedingWork += 1;
  }

  const associatedObsIds = new Set(associations.map((a) => a.observationId));
  let receiptObservations = 0;
  let expenseObservations = 0;
  let associatedReceiptObservations = 0;
  const associationReviewCounts: Record<string, number> = {
    unreviewed: 0,
    partial: 0,
    no_matching_line: 0,
    ambiguous: 0,
    completed: 0,
  };

  for (const obs of observations) {
    if (obs.ownerType === "expense") {
      expenseObservations += 1;
      continue;
    }
    receiptObservations += 1;
    const hasAssoc = associatedObsIds.has(obs.id);
    if (hasAssoc) associatedReceiptObservations += 1;
    const status = obs.associationReview?.status ??
      (hasAssoc ? "completed" : "unreviewed");
    associationReviewCounts[status] = (associationReviewCounts[status] ?? 0) +
      1;
  }

  return {
    projectId: options.projectId ?? null,
    requestedFields,
    observations: {
      total: observations.length,
      receiptOwned: receiptObservations,
      expenseOwned: expenseObservations,
      associatedReceiptObservations,
      unassociatedReceiptObservations: receiptObservations -
        associatedReceiptObservations,
      associationReviewCounts,
    },
    associations: {
      total: associations.length,
    },
    identifiers: {
      total: scopedIdentifiers,
      needingEnrichmentWork: identifiersNeedingWork,
      byStatus: enrichmentCounts,
    },
    products: {
      total: dataset.products?.length ?? 0,
    },
  };
}
