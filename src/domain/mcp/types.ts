import { z } from "zod";
import {
  AssociationReviewSchema,
  BarcodeAssociationSchema,
  BarcodeJsonValueSchema,
  BarcodeObservationSchema,
  BarcodeRawValueSchema,
  BarcodeSymbologySchema,
  CalendarDateSchema,
  CanonicalDecimalSchema,
  CategorySchema,
  CurrencyCodeSchema,
  EnrichmentCandidateSchema,
  EvidenceSourceSchema,
  ExpenseSchema,
  IdentifierEnrichmentStatusSchema,
  InstantSchema,
  MAX_OBSERVATION_EXTERNAL_REFERENCES,
  NonEmptyTextSchema,
  PortableSettingsSchema,
  PositiveIntegerSchema,
  ProductAttributesSchema,
  ProductExternalReferenceSchema,
  ProductFieldStatusSchema,
  ProductIdentifierSchema,
  ProductPackageSchema,
  ProductSchema,
  ProjectSchema,
  ReceiptAdjustmentSchema,
  ReceiptParentSchema,
  ReceiptPurchaseLineSchema,
  SafeUrlSchema,
  StableIdSchema,
  TimeOfDaySchema,
  VerifiedProductSnapshotSchema,
} from "../schema/index.ts";

export const MCP_SNAPSHOT_FILE_NAME =
  "__did-it-become-what-you-like.mcp-snapshot.json";
export const MCP_SNAPSHOT_SCHEMA_VERSION = 1 as const;
export const MCP_ACTIVITY_LOG_VERSION = 1 as const;
export const MCP_ACTIVITY_LOG_LIMIT = 50;

export const McpSnapshotSchema = z.object({
  schemaVersion: z.literal(MCP_SNAPSHOT_SCHEMA_VERSION),
  type: z.literal("mcp-read-snapshot"),
  generation: PositiveIntegerSchema,
  exportedAt: InstantSchema,
  projects: z.array(ProjectSchema),
  categories: z.array(CategorySchema),
  expenses: z.array(ExpenseSchema),
  receipts: z.array(ReceiptParentSchema),
  receiptPurchaseLines: z.array(ReceiptPurchaseLineSchema),
  receiptAdjustments: z.array(ReceiptAdjustmentSchema),
  barcodeObservations: z.array(BarcodeObservationSchema).default([]),
  barcodeAssociations: z.array(BarcodeAssociationSchema).default([]),
  productIdentifiers: z.array(ProductIdentifierSchema).default([]),
  products: z.array(ProductSchema).default([]),
  settings: PortableSettingsSchema,
}).strict();
export type McpSnapshot = z.infer<typeof McpSnapshotSchema>;

const IdempotencyKeySchema = z.string().min(1).max(200);

export const McpInboxAddExpenseSchema = z.object({
  opId: StableIdSchema,
  generation: PositiveIntegerSchema,
  opType: z.literal("add_expense"),
  createdAt: InstantSchema,
  idempotencyKey: IdempotencyKeySchema.optional(),
  expense: ExpenseSchema,
  identifiers: z.array(ProductIdentifierSchema).max(100).optional(),
  observations: z.array(BarcodeObservationSchema).max(100).optional(),
}).strict().superRefine((op, ctx) => {
  if (op.expense.source !== "manual") {
    ctx.addIssue({
      code: "custom",
      path: ["expense", "source"],
      message: "MCP add_expense operations must use manual source",
    });
  }
  if (op.expense.receiptId !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["expense", "receiptId"],
      message: "MCP add_expense operations cannot reference a receipt",
    });
  }
  const obsIds = new Set<string>();
  const identifierIds = new Set((op.identifiers ?? []).map((id) => id.id));
  (op.observations ?? []).forEach((obs, index) => {
    if (obsIds.has(obs.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["observations", index, "id"],
        message: `duplicate observation ID: ${obs.id}`,
      });
    }
    obsIds.add(obs.id);
    if (obs.ownerType !== "expense" || obs.ownerId !== op.expense.id) {
      ctx.addIssue({
        code: "custom",
        path: ["observations", index, "ownerId"],
        message: "observation must belong to the operation expense",
      });
    }
    if (obs.projectId !== op.expense.projectId) {
      ctx.addIssue({
        code: "custom",
        path: ["observations", index, "projectId"],
        message: "observation projectId must match the operation expense",
      });
    }
    if (!identifierIds.has(obs.identifierId)) {
      ctx.addIssue({
        code: "custom",
        path: ["observations", index, "identifierId"],
        message: "observation identifierId must be included in identifiers",
      });
    }
  });
});
export type McpInboxAddExpense = z.infer<typeof McpInboxAddExpenseSchema>;

export const McpInboxAddReceiptSchema = z.object({
  opId: StableIdSchema,
  generation: PositiveIntegerSchema,
  opType: z.literal("add_receipt"),
  createdAt: InstantSchema,
  idempotencyKey: IdempotencyKeySchema.optional(),
  receipt: ReceiptParentSchema,
  purchaseLines: z.array(ReceiptPurchaseLineSchema).min(1),
  adjustments: z.array(ReceiptAdjustmentSchema),
  identifiers: z.array(ProductIdentifierSchema).max(200).optional(),
  observations: z.array(BarcodeObservationSchema).max(200).optional(),
  associations: z.array(BarcodeAssociationSchema).max(400).optional(),
}).strict().superRefine((op, ctx) => {
  const seenIds = new Set<string>([op.receipt.id]);
  const purchaseLineIds = new Set<string>();
  const lineIds = new Set<string>();

  op.purchaseLines.forEach((line, index) => {
    if (seenIds.has(line.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["purchaseLines", index, "id"],
        message: `duplicate stable ID in receipt operation: ${line.id}`,
      });
    } else {
      seenIds.add(line.id);
      purchaseLineIds.add(line.id);
      lineIds.add(line.id);
    }
    if (line.receiptId !== op.receipt.id) {
      ctx.addIssue({
        code: "custom",
        path: ["purchaseLines", index, "receiptId"],
        message: "purchase line must reference the operation receipt",
      });
    }
    if (line.projectId !== op.receipt.projectId) {
      ctx.addIssue({
        code: "custom",
        path: ["purchaseLines", index, "projectId"],
        message: "purchase line project must match the operation receipt",
      });
    }
  });

  op.adjustments.forEach((adjustment, index) => {
    if (seenIds.has(adjustment.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["adjustments", index, "id"],
        message: `duplicate stable ID in receipt operation: ${adjustment.id}`,
      });
    } else {
      seenIds.add(adjustment.id);
      lineIds.add(adjustment.id);
    }
    if (adjustment.receiptId !== op.receipt.id) {
      ctx.addIssue({
        code: "custom",
        path: ["adjustments", index, "receiptId"],
        message: "adjustment must reference the operation receipt",
      });
    }
    if (adjustment.projectId !== op.receipt.projectId) {
      ctx.addIssue({
        code: "custom",
        path: ["adjustments", index, "projectId"],
        message: "adjustment project must match the operation receipt",
      });
    }
    if (
      adjustment.lineId !== undefined &&
      !purchaseLineIds.has(adjustment.lineId)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["adjustments", index, "lineId"],
        message:
          "adjustment lineId must reference a purchase line on the same receipt",
      });
    }
  });

  const obsIds = new Set<string>();
  const identifierIds = new Set((op.identifiers ?? []).map((id) => id.id));
  (op.observations ?? []).forEach((obs, index) => {
    if (seenIds.has(obs.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["observations", index, "id"],
        message: `duplicate stable ID in receipt operation: ${obs.id}`,
      });
    }
    seenIds.add(obs.id);
    obsIds.add(obs.id);
    if (obs.ownerType !== "receipt" || obs.ownerId !== op.receipt.id) {
      ctx.addIssue({
        code: "custom",
        path: ["observations", index, "ownerId"],
        message: "observation must belong to the operation receipt",
      });
    }
    if (obs.projectId !== op.receipt.projectId) {
      ctx.addIssue({
        code: "custom",
        path: ["observations", index, "projectId"],
        message: "observation projectId must match the operation receipt",
      });
    }
    if (!identifierIds.has(obs.identifierId)) {
      ctx.addIssue({
        code: "custom",
        path: ["observations", index, "identifierId"],
        message: "observation identifierId must be included in identifiers",
      });
    }
  });

  (op.associations ?? []).forEach((assoc, index) => {
    if (seenIds.has(assoc.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["associations", index, "id"],
        message: `duplicate stable ID in receipt operation: ${assoc.id}`,
      });
    }
    seenIds.add(assoc.id);
    if (assoc.receiptId !== op.receipt.id) {
      ctx.addIssue({
        code: "custom",
        path: ["associations", index, "receiptId"],
        message: "association must reference the operation receipt",
      });
    }
    if (!obsIds.has(assoc.observationId)) {
      ctx.addIssue({
        code: "custom",
        path: ["associations", index, "observationId"],
        message: "association must reference an observation in this receipt",
      });
    }
    if (!lineIds.has(assoc.targetId)) {
      ctx.addIssue({
        code: "custom",
        path: ["associations", index, "targetId"],
        message: "association must reference a line in this receipt",
      });
    }
  });
});
export type McpInboxAddReceipt = z.infer<typeof McpInboxAddReceiptSchema>;

export const McpInboxAddBarcodeObservationsSchema = z.object({
  opId: StableIdSchema,
  generation: PositiveIntegerSchema,
  opType: z.literal("add_barcode_observations"),
  createdAt: InstantSchema,
  idempotencyKey: IdempotencyKeySchema.optional(),
  projectId: StableIdSchema,
  ownerType: z.enum(["receipt", "expense"]),
  ownerId: StableIdSchema,
  identifiers: z.array(ProductIdentifierSchema).max(200),
  observations: z.array(BarcodeObservationSchema).min(1).max(200),
  associations: z.array(BarcodeAssociationSchema).max(400).optional(),
}).strict();
export type McpInboxAddBarcodeObservations = z.infer<
  typeof McpInboxAddBarcodeObservationsSchema
>;

export const McpInboxAssociationReviewUpdateSchema = z.object({
  observationId: StableIdSchema,
  review: AssociationReviewSchema,
}).strict();

export const McpInboxMutateBarcodeAssociationsSchema = z.object({
  opId: StableIdSchema,
  generation: PositiveIntegerSchema,
  opType: z.literal("mutate_barcode_associations"),
  createdAt: InstantSchema,
  idempotencyKey: IdempotencyKeySchema.optional(),
  projectId: StableIdSchema,
  receiptId: StableIdSchema,
  upserts: z.array(BarcodeAssociationSchema).max(200).optional(),
  removals: z.array(StableIdSchema).max(200).optional(),
  reviews: z.array(McpInboxAssociationReviewUpdateSchema).max(200).optional(),
}).strict();
export type McpInboxMutateBarcodeAssociations = z.infer<
  typeof McpInboxMutateBarcodeAssociationsSchema
>;

export const McpProductFieldMetaInputSchema = z.object({
  status: ProductFieldStatusSchema,
  manualOverride: z.boolean().optional(),
  sources: z.array(EvidenceSourceSchema).max(16).optional(),
  notes: z.string().trim().min(1).max(1000).optional(),
}).strict();

export const McpProductMetadataPatchSchema = z.object({
  name: NonEmptyTextSchema.max(300).optional(),
  standardizedName: NonEmptyTextSchema.max(300).optional(),
  brand: NonEmptyTextSchema.max(200).optional(),
  variant: NonEmptyTextSchema.max(200).optional(),
  productType: NonEmptyTextSchema.max(200).optional(),
  manufacturer: NonEmptyTextSchema.max(200).optional(),
  modelNumber: NonEmptyTextSchema.max(200).optional(),
  package: ProductPackageSchema.optional(),
  externalReferences: z.array(ProductExternalReferenceSchema).max(64)
    .optional(),
  attributes: z.record(
    z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    BarcodeJsonValueSchema,
  ).optional(),
  fieldStatus: z.record(
    z.string().min(1).max(128),
    McpProductFieldMetaInputSchema,
  ).optional(),
  defaultStatus: ProductFieldStatusSchema.optional(),
  defaultManualOverride: z.boolean().optional(),
  defaultSources: z.array(EvidenceSourceSchema).max(16).optional(),
  defaultNotes: z.string().trim().min(1).max(1000).optional(),
}).strict();
export type McpProductMetadataPatch = z.infer<
  typeof McpProductMetadataPatchSchema
>;

export const McpInboxObservationVerificationSchema = z.object({
  observationId: StableIdSchema,
  snapshot: VerifiedProductSnapshotSchema,
}).strict();

export const McpInboxUpsertProductMetadataItemSchema = z.object({
  productId: StableIdSchema,
  identifierIds: z.array(StableIdSchema).max(20).optional(),
  identifiers: z.array(ProductIdentifierSchema).max(20).optional(),
  patch: McpProductMetadataPatchSchema,
  observationVerifications: z.array(McpInboxObservationVerificationSchema)
    .max(50).optional(),
}).strict();

export const McpInboxUpsertProductMetadataSchema = z.object({
  opId: StableIdSchema,
  generation: PositiveIntegerSchema,
  opType: z.literal("upsert_product_metadata"),
  createdAt: InstantSchema,
  idempotencyKey: IdempotencyKeySchema.optional(),
  items: z.array(McpInboxUpsertProductMetadataItemSchema).min(1).max(50),
}).strict();
export type McpInboxUpsertProductMetadata = z.infer<
  typeof McpInboxUpsertProductMetadataSchema
>;

export const McpEnrichmentAttemptSchema = z.object({
  status: IdentifierEnrichmentStatusSchema.exclude(["never_researched"]),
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
export type McpEnrichmentAttempt = z.infer<typeof McpEnrichmentAttemptSchema>;

export const McpInboxRecordEnrichmentAttemptItemSchema = z.object({
  identifierId: StableIdSchema,
  identifier: ProductIdentifierSchema.optional(),
  attempt: McpEnrichmentAttemptSchema,
}).strict();

export const McpInboxRecordEnrichmentAttemptSchema = z.object({
  opId: StableIdSchema,
  generation: PositiveIntegerSchema,
  opType: z.literal("record_enrichment_attempt"),
  createdAt: InstantSchema,
  idempotencyKey: IdempotencyKeySchema.optional(),
  items: z.array(McpInboxRecordEnrichmentAttemptItemSchema).min(1).max(100),
}).strict();
export type McpInboxRecordEnrichmentAttempt = z.infer<
  typeof McpInboxRecordEnrichmentAttemptSchema
>;

export const McpObservationUpdateSchema = z.object({
  observationId: StableIdSchema,
  rawValue: BarcodeRawValueSchema.optional(),
  symbology: BarcodeSymbologySchema.optional(),
  identifierId: StableIdSchema.optional(),
  productUrl: SafeUrlSchema.nullable().optional(),
  fieldName: z.string().trim().min(1).max(128).nullable().optional(),
  externalReferences: z.array(ProductExternalReferenceSchema)
    .max(MAX_OBSERVATION_EXTERNAL_REFERENCES)
    .nullable()
    .optional(),
  metadata: ProductAttributesSchema.nullable().optional(),
  note: z.string().trim().min(1).max(500).nullable().optional(),
  clearVerifiedProductSnapshot: z.boolean().optional(),
  clearAssociationReview: z.boolean().optional(),
}).strict();
export type McpObservationUpdate = z.infer<typeof McpObservationUpdateSchema>;

export const McpInboxMutateBarcodeObservationsSchema = z.object({
  opId: StableIdSchema,
  generation: PositiveIntegerSchema,
  opType: z.literal("mutate_barcode_observations"),
  createdAt: InstantSchema,
  idempotencyKey: IdempotencyKeySchema.optional(),
  identifiers: z.array(ProductIdentifierSchema).max(100).optional(),
  updates: z.array(McpObservationUpdateSchema).max(100).optional(),
  removals: z.array(StableIdSchema).max(100).optional(),
}).strict();
export type McpInboxMutateBarcodeObservations = z.infer<
  typeof McpInboxMutateBarcodeObservationsSchema
>;

export const McpProductCoreFieldKeySchema = z.enum([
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

export const McpExternalRefRemovalSchema = z.object({
  kind: z.string().trim().min(1).max(64),
  value: z.string().trim().min(1).max(2048),
  scope: z.string().trim().min(1).max(160).optional(),
}).strict();

export const McpIdentifierEnrichmentCalibrationSchema = z.object({
  status: IdentifierEnrichmentStatusSchema.exclude(["never_researched"])
    .optional(),
  retryAfter: InstantSchema.nullable().optional(),
  lastOutcomeNote: z.string().trim().min(1).max(1000).nullable().optional(),
  clearCandidates: z.boolean().optional(),
  clearEvidenceFingerprint: z.boolean().optional(),
  removeResearchedFields: z.array(z.string().trim().min(1).max(128)).max(100)
    .optional(),
  removeNotApplicableFields: z.array(z.string().trim().min(1).max(128)).max(100)
    .optional(),
}).strict();

export const McpIdentifierCalibrationSchema = z.object({
  identifierId: StableIdSchema,
  productId: StableIdSchema.nullable().optional(),
  fieldName: z.string().trim().min(1).max(128).nullable().optional(),
  metadata: ProductAttributesSchema.nullable().optional(),
  resetEnrichment: z.boolean().optional(),
  enrichmentPatch: McpIdentifierEnrichmentCalibrationSchema.optional(),
}).strict();
export type McpIdentifierCalibration = z.infer<
  typeof McpIdentifierCalibrationSchema
>;

export const McpProductMergeSchema = z.object({
  sourceProductId: StableIdSchema,
  targetProductId: StableIdSchema,
  reason: z.string().trim().min(1).max(500).optional(),
}).strict();
export type McpProductMerge = z.infer<typeof McpProductMergeSchema>;

export const McpProductCalibrationSchema = z.object({
  productId: StableIdSchema,
  clearFields: z.array(McpProductCoreFieldKeySchema).max(20).optional(),
  removeAttributes: z.array(z.string().trim().min(1).max(128)).max(100)
    .optional(),
  removeExternalReferences: z.array(McpExternalRefRemovalSchema).max(64)
    .optional(),
  clearConflictsForFields: z.array(z.string().trim().min(1).max(128)).max(100)
    .optional(),
  clearAllConflicts: z.boolean().optional(),
  clearManualOverridesForFields: z.array(z.string().trim().min(1).max(128))
    .max(100)
    .optional(),
  overrideManual: z.boolean().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
}).strict();
export type McpProductCalibration = z.infer<typeof McpProductCalibrationSchema>;

export const McpInboxCalibrateProductCatalogSchema = z.object({
  opId: StableIdSchema,
  generation: PositiveIntegerSchema,
  opType: z.literal("calibrate_product_catalog"),
  createdAt: InstantSchema,
  idempotencyKey: IdempotencyKeySchema.optional(),
  identifierUpdates: z.array(McpIdentifierCalibrationSchema).max(100)
    .optional(),
  mergeProducts: z.array(McpProductMergeSchema).max(25).optional(),
  productCalibrations: z.array(McpProductCalibrationSchema).max(50).optional(),
  deleteProductIds: z.array(StableIdSchema).max(50).optional(),
}).strict();
export type McpInboxCalibrateProductCatalog = z.infer<
  typeof McpInboxCalibrateProductCatalogSchema
>;

export const McpInboxOperationSchema = z.discriminatedUnion("opType", [
  McpInboxAddExpenseSchema,
  McpInboxAddReceiptSchema,
  McpInboxAddBarcodeObservationsSchema,
  McpInboxMutateBarcodeAssociationsSchema,
  McpInboxUpsertProductMetadataSchema,
  McpInboxRecordEnrichmentAttemptSchema,
  McpInboxMutateBarcodeObservationsSchema,
  McpInboxCalibrateProductCatalogSchema,
]);
export type McpInboxOperation = z.infer<typeof McpInboxOperationSchema>;

export const McpActivityEntrySchema = z.object({
  opId: StableIdSchema,
  kind: z.enum(["expense", "receipt"]),
  recordId: StableIdSchema,
  projectId: StableIdSchema,
  projectName: NonEmptyTextSchema,
  date: CalendarDateSchema,
  time: TimeOfDaySchema.optional(),
  merchant: z.string().trim().max(500).optional(),
  description: z.string().trim().max(500),
  amount: CanonicalDecimalSchema,
  currency: CurrencyCodeSchema,
  categoryName: NonEmptyTextSchema,
  lineCount: PositiveIntegerSchema.optional(),
  categoryRedirected: z.boolean().optional(),
  addedAt: InstantSchema,
  syncedAt: InstantSchema,
  read: z.boolean(),
}).strict();
export type McpActivityEntry = z.infer<typeof McpActivityEntrySchema>;

export const McpActivityLogSchema = z.object({
  version: z.literal(MCP_ACTIVITY_LOG_VERSION),
  entries: z.array(McpActivityEntrySchema),
}).strict();
export type McpActivityLog = z.infer<typeof McpActivityLogSchema>;

export type McpKeyStatus = {
  readonly configured: boolean;
  readonly keyPrefix?: string;
  readonly createdAt?: number;
  readonly lastUsedAt?: number | null;
  readonly mcpEndpoint: string;
  readonly pendingInboxCount: number;
};

export type McpGeneratedKey = {
  readonly apiKey: string;
  readonly keyPrefix: string;
  readonly createdAt: number;
  readonly mcpEndpoint: string;
};

export type McpInboxResponse = {
  readonly hasMcpKey: boolean;
  readonly operations: readonly McpInboxOperation[];
};

export type McpInboxAckResponse = {
  readonly status: "ok";
  readonly clearedCount: number;
};
