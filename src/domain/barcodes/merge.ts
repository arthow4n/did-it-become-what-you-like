import {
  type BarcodeJsonValue,
  type EnrichmentCandidate,
  type EvidenceSource,
  type IdentifierEnrichment,
  IdentifierEnrichmentSchema,
  type IdentifierEnrichmentStatus,
  MAX_EVIDENCE_SOURCES_PER_FIELD,
  MAX_EXTERNAL_REFERENCES,
  type Product,
  type ProductExternalReference,
  type ProductFieldConflict,
  type ProductFieldMeta,
  type ProductFieldStatus,
  type ProductPackage,
  ProductSchema,
} from "../schema/barcodes.ts";
import { CURRENT_SCHEMA_VERSION } from "../schema/primitives.ts";
import { normalizeRequestedFieldName } from "./enrichment.ts";
import { normalizeProductUrl } from "./normalize.ts";

export type CoreProductFieldPatch = {
  readonly name?: string;
  readonly standardizedName?: string;
  readonly brand?: string;
  readonly variant?: string;
  readonly productType?: string;
  readonly manufacturer?: string;
  readonly modelNumber?: string;
  readonly package?: ProductPackage;
  readonly externalReferences?: readonly ProductExternalReference[];
};

export type ProductFieldMetaInput = {
  readonly status: ProductFieldStatus;
  readonly manualOverride?: boolean;
  readonly sources?: readonly EvidenceSource[];
  readonly notes?: string;
};

export type ProductMetadataPatch = CoreProductFieldPatch & {
  readonly attributes?: Readonly<Record<string, BarcodeJsonValue>>;
  readonly fieldStatus?: Readonly<Record<string, ProductFieldMetaInput>>;
  readonly defaultStatus?: ProductFieldStatus;
  readonly defaultManualOverride?: boolean;
  readonly defaultSources?: readonly EvidenceSource[];
  readonly defaultNotes?: string;
};

export type ProductMergeResult = {
  readonly product: Product;
  readonly updatedFields: readonly string[];
  readonly preservedFields: readonly string[];
  readonly recordedConflicts: readonly string[];
};

const CORE_KEYS = [
  "name",
  "standardizedName",
  "brand",
  "variant",
  "productType",
  "manufacturer",
  "modelNumber",
  "package",
  "externalReferences",
] as const;

type CoreKey = typeof CORE_KEYS[number];

function evidenceRank(meta: ProductFieldMeta | undefined): number {
  if (!meta) return 0;
  if (meta.manualOverride) return 100;
  switch (meta.status) {
    case "verified":
      return 80;
    case "documented":
    case "not_applicable":
      return 60;
    case "inferred":
      return 40;
    case "ambiguous":
      return 20;
    case "not_found":
      return 10;
  }
}

function incomingRank(input: {
  readonly status: ProductFieldStatus;
  readonly manualOverride?: boolean;
}): number {
  if (input.manualOverride) return 100;
  switch (input.status) {
    case "verified":
      return 80;
    case "documented":
    case "not_applicable":
      return 60;
    case "inferred":
      return 40;
    case "ambiguous":
      return 20;
    case "not_found":
      return 10;
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
        .join(",")
    }}`;
  }
  return JSON.stringify(value);
}

function mergeSources(
  existing: readonly EvidenceSource[],
  incoming: readonly EvidenceSource[],
): EvidenceSource[] {
  const seen = new Set<string>();
  const result: EvidenceSource[] = [];
  for (const source of [...existing, ...incoming]) {
    const key = `${source.url ?? ""}\u0000${
      source.reference ?? ""
    }\u0000${source.retrievedAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(source);
    if (result.length >= MAX_EVIDENCE_SOURCES_PER_FIELD) break;
  }
  return result;
}

function appendConflict(
  existing: readonly ProductFieldConflict[] | undefined,
  candidate: ProductFieldConflict,
): ProductFieldConflict[] {
  const list = existing ? [...existing] : [];
  const candidateKey = `${stableJson(candidate.value)}\u0000${
    candidate.source?.url ?? candidate.source?.reference ?? ""
  }`;
  if (
    list.some((item) =>
      `${stableJson(item.value)}\u0000${
        item.source?.url ?? item.source?.reference ?? ""
      }` ===
        candidateKey
    )
  ) {
    return list;
  }
  return [...list, candidate].slice(-16);
}

function resolveFieldInput(
  fieldKey: string,
  patch: ProductMetadataPatch,
): {
  readonly status: ProductFieldStatus;
  readonly manualOverride: boolean;
  readonly sources: readonly EvidenceSource[];
  readonly notes?: string;
} {
  const specific = patch.fieldStatus?.[fieldKey];
  if (specific) {
    return {
      status: specific.status,
      manualOverride: specific.manualOverride ?? false,
      sources: specific.sources ?? patch.defaultSources ?? [],
      ...(specific.notes !== undefined
        ? { notes: specific.notes }
        : patch.defaultNotes !== undefined
        ? { notes: patch.defaultNotes }
        : {}),
    };
  }
  return {
    status: patch.defaultStatus ?? "documented",
    manualOverride: patch.defaultManualOverride ?? false,
    sources: patch.defaultSources ?? [],
    ...(patch.defaultNotes === undefined ? {} : { notes: patch.defaultNotes }),
  };
}

function applyFieldDecision(input: {
  readonly fieldKey: string;
  readonly currentValue: BarcodeJsonValue | undefined;
  readonly nextValue: BarcodeJsonValue | undefined;
  readonly currentMeta: ProductFieldMeta | undefined;
  readonly incomingMeta: ReturnType<typeof resolveFieldInput>;
  readonly nowIso: string;
  readonly updatedFields: string[];
  readonly preservedFields: string[];
  readonly recordedConflicts: string[];
}): {
  readonly applyValue: boolean;
  readonly meta: ProductFieldMeta;
} {
  const {
    fieldKey,
    currentValue,
    nextValue,
    currentMeta,
    incomingMeta,
    nowIso,
    updatedFields,
    preservedFields,
    recordedConflicts,
  } = input;

  const existingRank = evidenceRank(currentMeta);
  const nextRank = incomingRank(incomingMeta);
  const mergedSources = mergeSources(
    currentMeta?.sources ?? [],
    incomingMeta.sources,
  );

  // Explicit manualOverride: true always wins over non-manual writes.
  if (currentMeta?.manualOverride && !incomingMeta.manualOverride) {
    const valueDiffers = nextValue !== undefined &&
      stableJson(currentValue) !== stableJson(nextValue);
    let conflicts = currentMeta.conflicts;
    if (valueDiffers) {
      conflicts = appendConflict(conflicts, {
        value: nextValue,
        ...(incomingMeta.sources[0] === undefined
          ? {}
          : { source: incomingMeta.sources[0] }),
        recordedAt: nowIso,
        note: incomingMeta.notes ??
          "Preserved manual override against incoming update.",
      });
      recordedConflicts.push(fieldKey);
    }
    preservedFields.push(fieldKey);
    return {
      applyValue: false,
      meta: {
        ...currentMeta,
        ...(conflicts === undefined ? {} : { conflicts }),
      },
    };
  }

  // Do not overwrite stronger existing evidence with weaker incoming evidence.
  if (
    currentValue !== undefined &&
    existingRank > nextRank &&
    nextValue !== undefined
  ) {
    const valueDiffers = stableJson(currentValue) !== stableJson(nextValue);
    let conflicts = currentMeta?.conflicts;
    if (valueDiffers) {
      conflicts = appendConflict(conflicts, {
        value: nextValue,
        ...(incomingMeta.sources[0] === undefined
          ? {}
          : { source: incomingMeta.sources[0] }),
        recordedAt: nowIso,
        note: incomingMeta.notes ??
          `Preserved stronger (${currentMeta?.status}) value over incoming (${incomingMeta.status}) claim.`,
      });
      recordedConflicts.push(fieldKey);
    }
    preservedFields.push(fieldKey);
    return {
      applyValue: false,
      meta: {
        status: currentMeta!.status,
        ...(currentMeta?.manualOverride ? { manualOverride: true } : {}),
        sources: mergedSources,
        updatedAt: currentMeta!.updatedAt,
        ...(currentMeta?.notes === undefined
          ? {}
          : { notes: currentMeta.notes }),
        ...(conflicts === undefined ? {} : { conflicts }),
      },
    };
  }

  // Same strength or stronger (or filling an empty field).
  if (
    currentValue !== undefined &&
    nextValue !== undefined &&
    stableJson(currentValue) !== stableJson(nextValue) &&
    existingRank === nextRank &&
    !incomingMeta.manualOverride &&
    incomingMeta.status === "ambiguous"
  ) {
    const conflicts = appendConflict(currentMeta?.conflicts, {
      value: nextValue,
      ...(incomingMeta.sources[0] === undefined
        ? {}
        : { source: incomingMeta.sources[0] }),
      recordedAt: nowIso,
      ...(incomingMeta.notes === undefined ? {} : { note: incomingMeta.notes }),
    });
    recordedConflicts.push(fieldKey);
    preservedFields.push(fieldKey);
    return {
      applyValue: false,
      meta: {
        status: currentMeta?.status ?? incomingMeta.status,
        sources: mergedSources,
        updatedAt: nowIso,
        ...(incomingMeta.notes === undefined
          ? currentMeta?.notes === undefined ? {} : { notes: currentMeta.notes }
          : { notes: incomingMeta.notes }),
        conflicts,
      },
    };
  }

  updatedFields.push(fieldKey);
  return {
    applyValue: nextValue !== undefined,
    meta: {
      status: incomingMeta.status,
      ...(incomingMeta.manualOverride ? { manualOverride: true } : {}),
      sources: mergedSources,
      updatedAt: nowIso,
      ...(incomingMeta.notes === undefined
        ? {}
        : { notes: incomingMeta.notes }),
      ...(currentMeta?.conflicts === undefined || incomingMeta.manualOverride
        ? {}
        : { conflicts: currentMeta.conflicts }),
    },
  };
}

function externalReferenceKey(ref: ProductExternalReference): string {
  const normalizedVal = ref.kind === "product_url" ||
      ref.kind === "manufacturer_url" ||
      ref.kind === "datasheet_url"
    ? normalizeProductUrl(ref.value)?.normalizedUrl ?? ref.value.trim()
    : ref.value.trim();
  return `${ref.kind}\u0000${ref.scope ?? ""}\u0000${normalizedVal}`;
}

export function mergeExternalReferences(
  existing: readonly ProductExternalReference[] | undefined,
  incoming: readonly ProductExternalReference[] | undefined,
): ProductExternalReference[] {
  const byKey = new Map<string, ProductExternalReference>();
  const addOrMerge = (ref: ProductExternalReference) => {
    const key = externalReferenceKey(ref);
    const prior = byKey.get(key);
    if (!prior) {
      byKey.set(key, structuredClone(ref));
      return;
    }
    const mergedMetadata = prior.metadata || ref.metadata
      ? {
        ...(prior.metadata ? structuredClone(prior.metadata) : {}),
        ...(ref.metadata ? structuredClone(ref.metadata) : {}),
      }
      : undefined;
    byKey.set(key, {
      ...prior,
      ...structuredClone(ref),
      ...(mergedMetadata === undefined ? {} : { metadata: mergedMetadata }),
    });
  };
  for (const ref of existing ?? []) addOrMerge(ref);
  for (const ref of incoming ?? []) addOrMerge(ref);
  return [...byKey.values()].slice(0, MAX_EXTERNAL_REFERENCES);
}

/**
 * Merge a partial Product metadata patch into an existing Product (or create a
 * new one) without discarding unrelated fields or overwriting stronger evidence
 * / manual overrides.
 */
export function mergeProductMetadata(
  existing: Product | undefined,
  productId: string,
  patch: ProductMetadataPatch,
  nowIso: string,
): ProductMergeResult {
  const next: Record<string, unknown> = existing ? structuredClone(existing) : {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "product",
    id: productId,
    fieldMeta: {},
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const nextAttributes: Record<string, BarcodeJsonValue> = existing?.attributes
    ? structuredClone(existing.attributes)
    : {};
  const nextFieldMeta: Record<string, ProductFieldMeta> = existing?.fieldMeta
    ? structuredClone(existing.fieldMeta)
    : {};

  const updatedFields: string[] = [];
  const preservedFields: string[] = [];
  const recordedConflicts: string[] = [];

  for (const key of CORE_KEYS) {
    const incomingValue = patch[key as CoreKey];
    const hasFieldStatus = patch.fieldStatus !== undefined &&
      Object.prototype.hasOwnProperty.call(patch.fieldStatus, key);
    if (incomingValue === undefined && !hasFieldStatus) continue;

    if (key === "externalReferences") {
      const mergedRefs = Array.isArray(incomingValue)
        ? mergeExternalReferences(
          existing?.externalReferences,
          incomingValue as readonly ProductExternalReference[],
        )
        : existing?.externalReferences;
      const incomingMeta = resolveFieldInput(key, patch);
      const decision = applyFieldDecision({
        fieldKey: key,
        currentValue: existing?.externalReferences as
          | BarcodeJsonValue
          | undefined,
        nextValue: mergedRefs as BarcodeJsonValue | undefined,
        currentMeta: nextFieldMeta[key],
        incomingMeta,
        nowIso,
        updatedFields,
        preservedFields,
        recordedConflicts,
      });
      if (decision.applyValue && mergedRefs !== undefined) {
        next[key] = mergedRefs;
      } else if (
        existing?.externalReferences !== undefined &&
        incomingValue !== undefined &&
        !decision.applyValue
      ) {
        // Union-merge still adds brand-new distinct external references from other
        // retailers without removing previously verified references.
        next[key] = mergeExternalReferences(
          existing.externalReferences,
          incomingValue as readonly ProductExternalReference[],
        );
      }
      nextFieldMeta[key] = decision.meta;
      continue;
    }

    const currentValue = existing?.[key as CoreKey] as
      | BarcodeJsonValue
      | undefined;
    const incomingMeta = resolveFieldInput(key, patch);
    const decision = applyFieldDecision({
      fieldKey: key,
      currentValue,
      nextValue: incomingValue as BarcodeJsonValue | undefined,
      currentMeta: nextFieldMeta[key],
      incomingMeta,
      nowIso,
      updatedFields,
      preservedFields,
      recordedConflicts,
    });
    if (decision.applyValue && incomingValue !== undefined) {
      next[key] = structuredClone(incomingValue);
    }
    nextFieldMeta[key] = decision.meta;
  }

  if (patch.attributes) {
    for (const [attrKey, incomingValue] of Object.entries(patch.attributes)) {
      const fieldKey = `attributes.${attrKey}`;
      const incomingMeta = resolveFieldInput(fieldKey, patch);
      const decision = applyFieldDecision({
        fieldKey,
        currentValue: nextAttributes[attrKey],
        nextValue: incomingValue,
        currentMeta: nextFieldMeta[fieldKey],
        incomingMeta,
        nowIso,
        updatedFields,
        preservedFields,
        recordedConflicts,
      });
      if (decision.applyValue) {
        nextAttributes[attrKey] = structuredClone(incomingValue);
      }
      nextFieldMeta[fieldKey] = decision.meta;
    }
  }

  // Handle fieldStatus-only entries (e.g. not_applicable, not_found, ambiguous
  // for attributes.* that have no value).
  if (patch.fieldStatus) {
    for (const [fieldKey, statusInput] of Object.entries(patch.fieldStatus)) {
      if (!fieldKey.startsWith("attributes.")) continue;
      const attrKey = fieldKey.slice("attributes.".length);
      if (
        patch.attributes &&
        Object.prototype.hasOwnProperty.call(patch.attributes, attrKey)
      ) {
        continue;
      }
      const decision = applyFieldDecision({
        fieldKey,
        currentValue: nextAttributes[attrKey],
        nextValue: undefined,
        currentMeta: nextFieldMeta[fieldKey],
        incomingMeta: {
          status: statusInput.status,
          manualOverride: statusInput.manualOverride ?? false,
          sources: statusInput.sources ?? patch.defaultSources ?? [],
          ...(statusInput.notes !== undefined
            ? { notes: statusInput.notes }
            : {}),
        },
        nowIso,
        updatedFields,
        preservedFields,
        recordedConflicts,
      });
      nextFieldMeta[fieldKey] = decision.meta;
    }
  }

  if (Object.keys(nextAttributes).length > 0) {
    next.attributes = nextAttributes;
  } else {
    delete next.attributes;
  }
  next.fieldMeta = nextFieldMeta;
  next.updatedAt = nowIso;

  return {
    product: ProductSchema.parse(next),
    updatedFields: [...new Set(updatedFields)],
    preservedFields: [...new Set(preservedFields)],
    recordedConflicts: [...new Set(recordedConflicts)],
  };
}

export type EnrichmentAttemptPatch = {
  readonly status: Exclude<IdentifierEnrichmentStatus, "never_researched">;
  readonly retryAfter?: string;
  readonly lastOutcomeNote?: string;
  readonly researchedFields?: readonly string[];
  readonly notApplicableFields?: readonly string[];
  readonly sources?: readonly EvidenceSource[];
  readonly candidates?: readonly EnrichmentCandidate[];
  readonly evidenceFingerprint?: string;
};

export function mergeIdentifierEnrichment(
  existing: IdentifierEnrichment | undefined,
  attempt: EnrichmentAttemptPatch,
  nowIso: string,
): IdentifierEnrichment {
  const researchedFields = [
    ...new Set([
      ...(existing?.researchedFields ?? []),
      ...(attempt.researchedFields ?? []),
    ]),
  ].slice(0, 100);
  const notApplicableFields = [
    ...new Set([
      ...(existing?.notApplicableFields ?? []),
      ...(attempt.notApplicableFields ?? []),
    ]),
  ].slice(0, 100);
  const sources = mergeSources(existing?.sources ?? [], attempt.sources ?? []);
  const next: Record<string, unknown> = {
    status: attempt.status,
    attemptCount: (existing?.attemptCount ?? 0) + 1,
    lastAttemptAt: nowIso,
    ...(attempt.retryAfter !== undefined
      ? { retryAfter: attempt.retryAfter }
      : {}),
    ...(attempt.lastOutcomeNote !== undefined
      ? { lastOutcomeNote: attempt.lastOutcomeNote }
      : {}),
    ...(researchedFields.length > 0 ? { researchedFields } : {}),
    ...(notApplicableFields.length > 0 ? { notApplicableFields } : {}),
    ...(sources.length > 0 ? { sources } : {}),
    ...(attempt.candidates !== undefined
      ? { candidates: attempt.candidates.slice(0, 10) }
      : existing?.candidates !== undefined
      ? { candidates: existing.candidates }
      : {}),
    ...(attempt.evidenceFingerprint !== undefined
      ? { evidenceFingerprint: attempt.evidenceFingerprint }
      : {}),
  };
  return IdentifierEnrichmentSchema.parse(next);
}

const URL_REFERENCE_KINDS = new Set([
  "product_url",
  "manufacturer_url",
  "datasheet_url",
]);

function normalizedRefValue(kind: string, value: string): string {
  return URL_REFERENCE_KINDS.has(kind)
    ? normalizeProductUrl(value)?.normalizedUrl ?? value.trim()
    : value.trim();
}

export type ExternalReferenceRemoval = {
  readonly kind: string;
  readonly value: string;
  readonly scope?: string;
};

export type ProductCalibrationPatch = {
  readonly clearFields?: readonly CoreKey[];
  readonly removeAttributes?: readonly string[];
  readonly removeExternalReferences?: readonly ExternalReferenceRemoval[];
  readonly clearConflictsForFields?: readonly string[];
  readonly clearAllConflicts?: boolean;
  readonly clearManualOverridesForFields?: readonly string[];
  readonly overrideManual?: boolean;
};

export type ProductCalibrationResult = {
  readonly product: Product;
  readonly clearedFields: readonly string[];
  readonly skippedManualOverrides: readonly string[];
  readonly removedAttributes: readonly string[];
  readonly removedExternalReferences: readonly string[];
  readonly clearedConflicts: readonly string[];
};

const KNOWN_PRODUCT_KEYS = new Set<string>([
  "schemaVersion",
  "type",
  "id",
  ...CORE_KEYS,
  "attributes",
  "fieldMeta",
  "createdAt",
  "updatedAt",
]);

/**
 * Calibrate or clear fields, custom attributes, external references, conflicts,
 * or manual overrides on an existing Product while preserving unknown future
 * catchall properties and honoring manualOverride protection by default.
 */
export function calibrateProductMetadata(
  existing: Product,
  calibration: ProductCalibrationPatch,
  nowIso: string,
): ProductCalibrationResult {
  const next: Record<string, unknown> = structuredClone(existing);
  const nextAttributes: Record<string, BarcodeJsonValue> = existing.attributes
    ? structuredClone(existing.attributes)
    : {};
  const nextFieldMeta: Record<string, ProductFieldMeta> = existing.fieldMeta
    ? structuredClone(existing.fieldMeta)
    : {};
  const overrideManual = calibration.overrideManual ?? false;

  const clearedFields: string[] = [];
  const skippedManualOverrides: string[] = [];
  const removedAttributes: string[] = [];
  const removedExternalReferences: string[] = [];
  const clearedConflicts: string[] = [];

  for (const key of calibration.clearFields ?? []) {
    const meta = nextFieldMeta[key];
    if (meta?.manualOverride && !overrideManual) {
      skippedManualOverrides.push(key);
      continue;
    }
    if (next[key] !== undefined || meta !== undefined) {
      delete next[key];
      delete nextFieldMeta[key];
      clearedFields.push(key);
    }
  }

  for (const rawAttr of calibration.removeAttributes ?? []) {
    const attrKey = rawAttr.startsWith("attributes.")
      ? rawAttr.slice("attributes.".length)
      : rawAttr;
    const fieldKey = `attributes.${attrKey}`;
    const meta = nextFieldMeta[fieldKey];
    if (meta?.manualOverride && !overrideManual) {
      skippedManualOverrides.push(fieldKey);
      continue;
    }
    if (
      Object.prototype.hasOwnProperty.call(nextAttributes, attrKey) ||
      meta !== undefined
    ) {
      delete nextAttributes[attrKey];
      delete nextFieldMeta[fieldKey];
      removedAttributes.push(attrKey);
    }
  }

  if (calibration.removeExternalReferences?.length) {
    const meta = nextFieldMeta.externalReferences;
    if (meta?.manualOverride && !overrideManual) {
      skippedManualOverrides.push("externalReferences");
    } else if (Array.isArray(next.externalReferences)) {
      const currentRefs = next.externalReferences as ProductExternalReference[];
      const kept: ProductExternalReference[] = [];
      for (const ref of currentRefs) {
        const refVal = normalizedRefValue(ref.kind, ref.value);
        const match = calibration.removeExternalReferences.some((target) => {
          if (target.kind !== ref.kind) return false;
          if (target.scope !== undefined && ref.scope !== target.scope) {
            return false;
          }
          return normalizedRefValue(target.kind, target.value) === refVal;
        });
        if (match) {
          removedExternalReferences.push(
            `${ref.kind}:${ref.scope ?? ""}:${ref.value}`,
          );
        } else {
          kept.push(ref);
        }
      }
      if (kept.length > 0) next.externalReferences = kept;
      else delete next.externalReferences;
    }
  }

  if (calibration.clearAllConflicts) {
    for (const [fieldKey, meta] of Object.entries(nextFieldMeta)) {
      if (meta.conflicts !== undefined) {
        const updatedMeta = { ...meta };
        delete updatedMeta.conflicts;
        nextFieldMeta[fieldKey] = updatedMeta;
        clearedConflicts.push(fieldKey);
      }
    }
  } else if (calibration.clearConflictsForFields?.length) {
    for (const rawField of calibration.clearConflictsForFields) {
      const fieldKey = normalizeRequestedFieldName(rawField);
      const meta = nextFieldMeta[fieldKey];
      if (meta?.conflicts !== undefined) {
        const updatedMeta = { ...meta };
        delete updatedMeta.conflicts;
        nextFieldMeta[fieldKey] = updatedMeta;
        clearedConflicts.push(fieldKey);
      }
    }
  }

  for (const rawField of calibration.clearManualOverridesForFields ?? []) {
    const fieldKey = normalizeRequestedFieldName(rawField);
    const meta = nextFieldMeta[fieldKey];
    if (!meta?.manualOverride) continue;
    if (!overrideManual) {
      skippedManualOverrides.push(fieldKey);
      continue;
    }
    const updatedMeta = { ...meta };
    delete updatedMeta.manualOverride;
    nextFieldMeta[fieldKey] = updatedMeta;
  }

  if (Object.keys(nextAttributes).length > 0) {
    next.attributes = nextAttributes;
  } else {
    delete next.attributes;
  }
  next.fieldMeta = nextFieldMeta;
  next.updatedAt = nowIso;

  return {
    product: ProductSchema.parse(next),
    clearedFields: [...new Set(clearedFields)],
    skippedManualOverrides: [...new Set(skippedManualOverrides)],
    removedAttributes: [...new Set(removedAttributes)],
    removedExternalReferences,
    clearedConflicts: [...new Set(clearedConflicts)],
  };
}

export type IdentifierEnrichmentCalibrationPatch = {
  readonly reset?: boolean;
  readonly status?: Exclude<IdentifierEnrichmentStatus, "never_researched">;
  readonly retryAfter?: string | null;
  readonly lastOutcomeNote?: string | null;
  readonly clearCandidates?: boolean;
  readonly clearEvidenceFingerprint?: boolean;
  readonly removeResearchedFields?: readonly string[];
  readonly removeNotApplicableFields?: readonly string[];
};

/**
 * Calibrate or reset a ProductIdentifier's enrichment tracking state so
 * mistakenly completed/suppressed items can be rediscovered and re-researched.
 */
export function calibrateIdentifierEnrichment(
  existing: IdentifierEnrichment | undefined,
  patch: IdentifierEnrichmentCalibrationPatch,
  nowIso: string,
): IdentifierEnrichment | undefined {
  if (patch.reset) return undefined;
  if (!existing && patch.status === undefined) return undefined;

  const next: Record<string, unknown> = existing ? structuredClone(existing) : {
    status: patch.status!,
    attemptCount: 0,
    lastAttemptAt: nowIso,
  };

  if (patch.status !== undefined) next.status = patch.status;
  if (patch.retryAfter === null) delete next.retryAfter;
  else if (patch.retryAfter !== undefined) next.retryAfter = patch.retryAfter;
  if (patch.lastOutcomeNote === null) delete next.lastOutcomeNote;
  else if (patch.lastOutcomeNote !== undefined) {
    next.lastOutcomeNote = patch.lastOutcomeNote;
  }
  if (patch.clearCandidates) delete next.candidates;
  if (patch.clearEvidenceFingerprint) delete next.evidenceFingerprint;

  if (
    patch.removeResearchedFields?.length && Array.isArray(next.researchedFields)
  ) {
    const toRemove = new Set(
      patch.removeResearchedFields.map(normalizeRequestedFieldName),
    );
    const remaining = (next.researchedFields as string[]).filter(
      (field) => !toRemove.has(normalizeRequestedFieldName(field)),
    );
    if (remaining.length > 0) next.researchedFields = remaining;
    else delete next.researchedFields;
  }

  if (
    patch.removeNotApplicableFields?.length &&
    Array.isArray(next.notApplicableFields)
  ) {
    const toRemove = new Set(
      patch.removeNotApplicableFields.map(normalizeRequestedFieldName),
    );
    const remaining = (next.notApplicableFields as string[]).filter(
      (field) => !toRemove.has(normalizeRequestedFieldName(field)),
    );
    if (remaining.length > 0) next.notApplicableFields = remaining;
    else delete next.notApplicableFields;
  }

  next.lastAttemptAt = nowIso;
  return IdentifierEnrichmentSchema.parse(next);
}

/**
 * Merge a duplicate `source` Product into `target`. Target wins ties; stronger
 * evidence on `source` wins (recording the displaced target value as a
 * conflict); `externalReferences` are union-merged; unknown catchall fields
 * absent on `target` are preserved from `source`.
 */
export function mergeDuplicateProducts(
  target: Product,
  source: Product,
  nowIso: string,
): Product {
  const next: Record<string, unknown> = structuredClone(target);
  const nextAttributes: Record<string, BarcodeJsonValue> = target.attributes
    ? structuredClone(target.attributes)
    : {};
  const nextFieldMeta: Record<string, ProductFieldMeta> = target.fieldMeta
    ? structuredClone(target.fieldMeta)
    : {};

  // Preserve unknown future catchall fields from source when target lacks them.
  for (const [key, value] of Object.entries(source)) {
    if (KNOWN_PRODUCT_KEYS.has(key)) continue;
    if (!Object.prototype.hasOwnProperty.call(next, key)) {
      next[key] = structuredClone(value);
    }
  }

  const mergeEntry = (
    fieldKey: string,
    targetVal: BarcodeJsonValue | undefined,
    sourceVal: BarcodeJsonValue | undefined,
    targetMeta: ProductFieldMeta | undefined,
    sourceMeta: ProductFieldMeta | undefined,
  ): {
    readonly value: BarcodeJsonValue | undefined;
    readonly meta: ProductFieldMeta | undefined;
  } => {
    if (sourceVal === undefined && sourceMeta === undefined) {
      return { value: targetVal, meta: targetMeta };
    }
    if (targetVal === undefined && sourceVal !== undefined) {
      return {
        value: structuredClone(sourceVal),
        meta: sourceMeta ? structuredClone(sourceMeta) : undefined,
      };
    }
    if (targetVal === undefined) {
      return {
        value: undefined,
        meta: targetMeta
          ? structuredClone(targetMeta)
          : sourceMeta
          ? structuredClone(sourceMeta)
          : undefined,
      };
    }
    const tRank = evidenceRank(targetMeta);
    const sRank = evidenceRank(sourceMeta);
    const mergedSources = mergeSources(
      targetMeta?.sources ?? [],
      sourceMeta?.sources ?? [],
    );
    const valueDiffers = sourceVal !== undefined &&
      stableJson(targetVal) !== stableJson(sourceVal);

    if (sourceVal !== undefined && sRank > tRank) {
      const conflicts = valueDiffers
        ? appendConflict(sourceMeta?.conflicts, {
          value: structuredClone(targetVal),
          ...(targetMeta?.sources[0] === undefined
            ? {}
            : { source: targetMeta.sources[0] }),
          recordedAt: nowIso,
          note: "Preserved displaced target value during product merge.",
        })
        : sourceMeta?.conflicts;
      return {
        value: structuredClone(sourceVal),
        meta: {
          ...(sourceMeta ?? { status: "documented", updatedAt: nowIso }),
          sources: mergedSources,
          ...(conflicts === undefined ? {} : { conflicts }),
        },
      };
    }
    if (targetMeta) {
      const conflicts = valueDiffers
        ? appendConflict(targetMeta.conflicts, {
          value: structuredClone(sourceVal),
          ...(sourceMeta?.sources[0] === undefined
            ? {}
            : { source: sourceMeta.sources[0] }),
          recordedAt: nowIso,
          note: "Retained target value over merged duplicate product.",
        })
        : targetMeta.conflicts;
      return {
        value: targetVal,
        meta: {
          ...targetMeta,
          sources: mergedSources,
          ...(conflicts === undefined ? {} : { conflicts }),
        },
      };
    }
    // Keep targetVal on ties when target has no fieldMeta; still keep source sources.
    return {
      value: targetVal,
      meta: sourceMeta
        ? {
          status: "documented",
          sources: mergedSources,
          updatedAt: nowIso,
          ...(valueDiffers
            ? {
              conflicts: appendConflict(undefined, {
                value: structuredClone(sourceVal),
                ...(sourceMeta.sources[0] === undefined
                  ? {}
                  : { source: sourceMeta.sources[0] }),
                recordedAt: nowIso,
                note: `Merged duplicate field ${fieldKey}.`,
              }),
            }
            : {}),
        }
        : undefined,
    };
  };

  for (const key of CORE_KEYS) {
    if (key === "externalReferences") {
      const mergedRefs = mergeExternalReferences(
        target.externalReferences,
        source.externalReferences,
      );
      if (mergedRefs.length > 0) next.externalReferences = mergedRefs;
      const tMeta = nextFieldMeta.externalReferences;
      const sMeta = source.fieldMeta?.externalReferences;
      if (tMeta || sMeta) {
        const winningMeta = evidenceRank(sMeta) > evidenceRank(tMeta)
          ? sMeta!
          : (tMeta ?? sMeta!);
        nextFieldMeta.externalReferences = {
          ...structuredClone(winningMeta),
          sources: mergeSources(tMeta?.sources ?? [], sMeta?.sources ?? []),
        };
      }
      continue;
    }
    const merged = mergeEntry(
      key,
      target[key] as BarcodeJsonValue | undefined,
      source[key] as BarcodeJsonValue | undefined,
      nextFieldMeta[key],
      source.fieldMeta?.[key],
    );
    if (merged.value !== undefined) next[key] = merged.value;
    if (merged.meta !== undefined) nextFieldMeta[key] = merged.meta;
  }

  const allAttrKeys = new Set([
    ...Object.keys(nextAttributes),
    ...Object.keys(source.attributes ?? {}),
  ]);
  for (const attrKey of allAttrKeys) {
    const fieldKey = `attributes.${attrKey}`;
    const merged = mergeEntry(
      fieldKey,
      nextAttributes[attrKey],
      source.attributes?.[attrKey],
      nextFieldMeta[fieldKey],
      source.fieldMeta?.[fieldKey],
    );
    if (merged.value !== undefined) nextAttributes[attrKey] = merged.value;
    if (merged.meta !== undefined) nextFieldMeta[fieldKey] = merged.meta;
  }

  for (const [fieldKey, sMeta] of Object.entries(source.fieldMeta ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(nextFieldMeta, fieldKey)) {
      nextFieldMeta[fieldKey] = structuredClone(sMeta);
    }
  }

  if (Object.keys(nextAttributes).length > 0) {
    next.attributes = nextAttributes;
  } else {
    delete next.attributes;
  }
  next.fieldMeta = nextFieldMeta;
  next.updatedAt = nowIso;

  return ProductSchema.parse(next);
}
