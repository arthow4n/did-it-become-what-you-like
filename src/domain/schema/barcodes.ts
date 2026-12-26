import { z } from "zod";
import {
  CalendarDateSchema,
  CanonicalDecimalSchema,
  CurrencyCodeSchema,
  CURRENT_SCHEMA_VERSION,
  InstantSchema,
  NonEmptyTextSchema,
  PositiveIntegerSchema,
  StableIdSchema,
} from "./primitives.ts";

export const MAX_BARCODES_PER_RECORD = 100;
export const MAX_PRODUCT_ATTRIBUTES = 64;
export const MAX_EVIDENCE_SOURCES_PER_FIELD = 16;

const RecordVersion = z.literal(CURRENT_SCHEMA_VERSION);

export const BarcodeSymbologySchema = z.enum([
  "ean_13",
  "ean_8",
  "upc_a",
  "upc_e",
  "gtin_14",
  "itf",
  "code_128",
  "code_39",
  "code_93",
  "codabar",
  "qr_code",
  "data_matrix",
  "gs1_databar",
  "pdf417",
  "unknown",
]);
export type BarcodeSymbology = z.infer<typeof BarcodeSymbologySchema>;

/** Preserve scanned payload verbatim including leading zeros; reject control characters. */
export const BarcodeRawValueSchema = z.string().trim().min(1).max(256).refine(
  (value) =>
    [...value].every((character) => {
      const codePoint = character.charCodeAt(0);
      return codePoint >= 32 && codePoint !== 127;
    }),
  "Use a single printable barcode value.",
);
export type BarcodeRawValue = z.infer<typeof BarcodeRawValueSchema>;

export const BarcodeCaptureOriginSchema = z.enum([
  "camera",
  "manual",
  "mcp",
  "import",
]);
export type BarcodeCaptureOrigin = z.infer<typeof BarcodeCaptureOriginSchema>;

export const ProductIdentifierKindSchema = z.enum([
  "gtin",
  "restricted_circulation",
  "retailer_specific",
  "gs1_complex",
  "opaque",
]);
export type ProductIdentifierKind = z.infer<typeof ProductIdentifierKindSchema>;

export const GtinSubtypeSchema = z.enum([
  "gtin_8",
  "upc_a",
  "ean_13",
  "gtin_14",
  "isbn",
  "issn",
]);
export type GtinSubtype = z.infer<typeof GtinSubtypeSchema>;

export const BarcodeScopeSchema = z.string().trim().min(1).max(160).regex(
  /^[a-z0-9][a-z0-9._:/-]{0,159}$/,
  "Scope must be a lowercase namespace like 'global', 'merchant:ica-maxi', 'retailer:coop', or 'unscoped'.",
);
export type BarcodeScope = z.infer<typeof BarcodeScopeSchema>;

const SafeUrlSchema = z.string().trim().min(1).max(1000).refine(
  (value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  },
  "Source URL must be a valid http or https URL.",
);

export const EvidenceSourceSchema = z.object({
  url: SafeUrlSchema.optional(),
  reference: z.string().trim().min(1).max(500).optional(),
  retrievedAt: InstantSchema,
  rawValue: z.string().trim().min(1).max(2000).optional(),
  asOfDate: CalendarDateSchema.optional(),
}).strict().superRefine((source, ctx) => {
  if (!source.url && !source.reference) {
    ctx.addIssue({
      code: "custom",
      path: ["reference"],
      message: "Provide a source url or reference.",
    });
  }
});
export type EvidenceSource = z.infer<typeof EvidenceSourceSchema>;

export const ProductFieldStatusSchema = z.enum([
  "verified",
  "documented",
  "inferred",
  "not_applicable",
  "not_found",
  "ambiguous",
]);
export type ProductFieldStatus = z.infer<typeof ProductFieldStatusSchema>;

const JsonPrimitiveSchema = z.union([
  z.string().max(4000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export type BarcodeJsonValue =
  | string
  | number
  | boolean
  | null
  | BarcodeJsonValue[]
  | { readonly [key: string]: BarcodeJsonValue };

export const BarcodeJsonValueSchema: z.ZodType<BarcodeJsonValue> = z.lazy(() =>
  z.union([
    JsonPrimitiveSchema,
    z.array(BarcodeJsonValueSchema).max(200),
    z.record(z.string().min(1).max(128), BarcodeJsonValueSchema),
  ])
);

export const ProductFieldConflictSchema = z.object({
  value: BarcodeJsonValueSchema,
  source: EvidenceSourceSchema.optional(),
  recordedAt: InstantSchema,
  note: z.string().trim().min(1).max(500).optional(),
}).strict();
export type ProductFieldConflict = z.infer<typeof ProductFieldConflictSchema>;

export const ProductFieldMetaSchema = z.object({
  status: ProductFieldStatusSchema,
  manualOverride: z.boolean().optional(),
  sources: z.array(EvidenceSourceSchema).max(MAX_EVIDENCE_SOURCES_PER_FIELD)
    .default([]),
  updatedAt: InstantSchema,
  notes: z.string().trim().min(1).max(1000).optional(),
  conflicts: z.array(ProductFieldConflictSchema).max(16).optional(),
}).strict();
export type ProductFieldMeta = z.infer<typeof ProductFieldMetaSchema>;

export const PackageUnitSchema = z.enum([
  "g",
  "kg",
  "mg",
  "ml",
  "cl",
  "dl",
  "l",
  "oz",
  "fl_oz",
  "lb",
  "pcs",
  "tabs",
  "caps",
  "sheets",
  "m",
  "cm",
  "mm",
  "other",
]);
export type PackageUnit = z.infer<typeof PackageUnitSchema>;

export const ProductPackageSchema = z.object({
  netContent: CanonicalDecimalSchema.optional(),
  unit: PackageUnitSchema.optional(),
  unitRaw: z.string().trim().min(1).max(64).optional(),
  packCount: PositiveIntegerSchema.optional(),
  totalNetContent: CanonicalDecimalSchema.optional(),
  rawText: z.string().trim().min(1).max(200).optional(),
}).strict();
export type ProductPackage = z.infer<typeof ProductPackageSchema>;

export const ProductExternalReferenceSchema = z.object({
  kind: z.string().trim().min(1).max(64),
  value: z.string().trim().min(1).max(500),
  label: z.string().trim().min(1).max(200).optional(),
}).strict();
export type ProductExternalReference = z.infer<
  typeof ProductExternalReferenceSchema
>;

export const PRODUCT_ATTRIBUTE_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

export const ProductAttributesSchema = z.record(
  z.string().regex(
    PRODUCT_ATTRIBUTE_KEY_PATTERN,
    "Attribute keys must be lower_snake_case (1..64 chars).",
  ),
  BarcodeJsonValueSchema,
).superRefine((attrs, ctx) => {
  if (Object.keys(attrs).length > MAX_PRODUCT_ATTRIBUTES) {
    ctx.addIssue({
      code: "custom",
      message:
        `At most ${MAX_PRODUCT_ATTRIBUTES} custom attributes are allowed.`,
    });
  }
});
export type ProductAttributes = z.infer<typeof ProductAttributesSchema>;

export const ProductSchema = z.object({
  schemaVersion: RecordVersion,
  type: z.literal("product"),
  id: StableIdSchema,
  name: NonEmptyTextSchema.max(300).optional(),
  brand: NonEmptyTextSchema.max(200).optional(),
  variant: NonEmptyTextSchema.max(200).optional(),
  productType: NonEmptyTextSchema.max(200).optional(),
  manufacturer: NonEmptyTextSchema.max(200).optional(),
  modelNumber: NonEmptyTextSchema.max(200).optional(),
  package: ProductPackageSchema.optional(),
  externalReferences: z.array(ProductExternalReferenceSchema).max(32)
    .optional(),
  attributes: ProductAttributesSchema.optional(),
  fieldMeta: z.record(z.string().min(1).max(128), ProductFieldMetaSchema)
    .default({}),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
}).strict();
export type Product = z.infer<typeof ProductSchema>;

export const IdentifierEnrichmentStatusSchema = z.enum([
  "never_researched",
  "partial",
  "not_found",
  "ambiguous",
  "temporary_failure",
  "not_researchable",
  "completed",
]);
export type IdentifierEnrichmentStatus = z.infer<
  typeof IdentifierEnrichmentStatusSchema
>;

export const EnrichmentCandidateSchema = z.object({
  label: z.string().trim().min(1).max(300),
  source: EvidenceSourceSchema.optional(),
  note: z.string().trim().min(1).max(500).optional(),
}).strict();
export type EnrichmentCandidate = z.infer<typeof EnrichmentCandidateSchema>;

export const IdentifierEnrichmentSchema = z.object({
  status: IdentifierEnrichmentStatusSchema,
  attemptCount: z.number().int().nonnegative(),
  lastAttemptAt: InstantSchema.optional(),
  retryAfter: InstantSchema.optional(),
  lastOutcomeNote: z.string().trim().min(1).max(1000).optional(),
  researchedFields: z.array(z.string().trim().min(1).max(128)).max(100)
    .optional(),
  notApplicableFields: z.array(z.string().trim().min(1).max(128)).max(100)
    .optional(),
  sources: z.array(EvidenceSourceSchema).max(32).optional(),
  candidates: z.array(EnrichmentCandidateSchema).max(10).optional(),
  evidenceFingerprint: z.string().trim().min(1).max(128).optional(),
}).strict();
export type IdentifierEnrichment = z.infer<typeof IdentifierEnrichmentSchema>;

export const ProductIdentifierSchema = z.object({
  schemaVersion: RecordVersion,
  type: z.literal("product-identifier"),
  id: StableIdSchema,
  kind: ProductIdentifierKindSchema,
  scope: BarcodeScopeSchema,
  normalizedValue: z.string().trim().min(1).max(256),
  displayValue: z.string().trim().min(1).max(256),
  gtinSubtype: GtinSubtypeSchema.optional(),
  productId: StableIdSchema.optional(),
  enrichment: IdentifierEnrichmentSchema.optional(),
}).strict();
export type ProductIdentifier = z.infer<typeof ProductIdentifierSchema>;

export const AssociationReviewStatusSchema = z.enum([
  "unreviewed",
  "partial",
  "no_matching_line",
  "ambiguous",
  "completed",
]);
export type AssociationReviewStatus = z.infer<
  typeof AssociationReviewStatusSchema
>;

export const AssociationReviewSchema = z.object({
  status: AssociationReviewStatusSchema,
  reviewedAt: InstantSchema.optional(),
  reviewedBy: z.enum(["mcp", "user"]).optional(),
  reason: z.string().trim().min(1).max(1000).optional(),
  evidenceHash: z.string().trim().min(1).max(128).optional(),
}).strict();
export type AssociationReview = z.infer<typeof AssociationReviewSchema>;

export const VerifiedProductSnapshotSchema = z.object({
  confirmedAt: InstantSchema,
  confirmedBy: z.enum(["mcp", "user"]).optional(),
  note: z.string().trim().min(1).max(1000).optional(),
  attributes: ProductAttributesSchema.optional(),
}).strict();
export type VerifiedProductSnapshot = z.infer<
  typeof VerifiedProductSnapshotSchema
>;

export const BarcodeObservationOwnerTypeSchema = z.enum(["receipt", "expense"]);
export type BarcodeObservationOwnerType = z.infer<
  typeof BarcodeObservationOwnerTypeSchema
>;

export const BarcodeObservationSchema = z.object({
  schemaVersion: RecordVersion,
  type: z.literal("barcode-observation"),
  id: StableIdSchema,
  projectId: StableIdSchema,
  ownerType: BarcodeObservationOwnerTypeSchema,
  ownerId: StableIdSchema,
  rawValue: BarcodeRawValueSchema,
  symbology: BarcodeSymbologySchema,
  identifierId: StableIdSchema,
  captureOrigin: BarcodeCaptureOriginSchema,
  capturedAt: InstantSchema.optional(),
  note: z.string().trim().min(1).max(500).optional(),
  associationReview: AssociationReviewSchema.optional(),
  verifiedProductSnapshot: VerifiedProductSnapshotSchema.optional(),
}).strict();
export type BarcodeObservation = z.infer<typeof BarcodeObservationSchema>;

export const BarcodeAssociationRelationshipSchema = z.enum([
  "exact_item",
  "bundle_component",
  "multipack",
  "deposit",
  "discount_target",
  "partial_match",
  "other",
]);
export type BarcodeAssociationRelationship = z.infer<
  typeof BarcodeAssociationRelationshipSchema
>;

export const BarcodeAssociationVerificationSchema = z.enum([
  "unverified",
  "inferred",
  "verified",
]);
export type BarcodeAssociationVerification = z.infer<
  typeof BarcodeAssociationVerificationSchema
>;

export const BarcodeAssociationTargetTypeSchema = z.enum([
  "receipt-purchase-line",
  "receipt-adjustment",
]);
export type BarcodeAssociationTargetType = z.infer<
  typeof BarcodeAssociationTargetTypeSchema
>;

export const BarcodeAssociationSchema = z.object({
  schemaVersion: RecordVersion,
  type: z.literal("barcode-association"),
  id: StableIdSchema,
  projectId: StableIdSchema,
  receiptId: StableIdSchema,
  observationId: StableIdSchema,
  targetType: BarcodeAssociationTargetTypeSchema,
  targetId: StableIdSchema,
  relationshipType: BarcodeAssociationRelationshipSchema.optional(),
  origin: z.enum(["user", "mcp", "receipt_creation", "import"]).optional(),
  verificationStatus: BarcodeAssociationVerificationSchema.optional(),
  quantity: CanonicalDecimalSchema.optional(),
  allocatedAmount: CanonicalDecimalSchema.optional(),
  allocatedCurrency: CurrencyCodeSchema.optional(),
  note: z.string().trim().min(1).max(500).optional(),
  createdAt: InstantSchema.optional(),
  updatedAt: InstantSchema.optional(),
}).strict().superRefine((assoc, ctx) => {
  if (assoc.quantity !== undefined && assoc.quantity.startsWith("-")) {
    ctx.addIssue({
      code: "custom",
      path: ["quantity"],
      message: "Association quantity must be positive.",
    });
  }
  if (assoc.quantity === "0") {
    ctx.addIssue({
      code: "custom",
      path: ["quantity"],
      message: "Association quantity must be greater than zero.",
    });
  }
  if (
    assoc.allocatedAmount !== undefined &&
    assoc.allocatedCurrency === undefined
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["allocatedCurrency"],
      message: "allocatedCurrency is required when allocatedAmount is set.",
    });
  }
});
export type BarcodeAssociation = z.infer<typeof BarcodeAssociationSchema>;

/** Lightweight UI draft used by manual expense & receipt capture forms. */
export const BarcodeObservationDraftSchema = z.object({
  id: StableIdSchema.optional(),
  rawValue: BarcodeRawValueSchema,
  symbology: BarcodeSymbologySchema.default("unknown"),
  captureOrigin: BarcodeCaptureOriginSchema.default("manual"),
  capturedAt: InstantSchema.optional(),
  note: z.string().trim().min(1).max(500).optional(),
}).strict();
export type BarcodeObservationDraft = z.infer<
  typeof BarcodeObservationDraftSchema
>;

export const BarcodeObservationDraftsSchema = z.array(
  BarcodeObservationDraftSchema,
).max(MAX_BARCODES_PER_RECORD);
