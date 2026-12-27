import { z } from "zod";
import {
  BARCODE_ENRICHMENT_CONVENTIONS,
  buildProductIdentifier,
  buildReceiptAssociationContext,
  calibrateProductMetadata,
  classifyAndNormalizeBarcode,
  computeObservationEvidenceHash,
  computePurchaseContextFingerprint,
  DEFAULT_ENRICHMENT_FIELDS,
  discoverEnrichmentCandidates,
  evaluateIdentifierEnrichment,
  mergeExternalReferences,
  mergeProductMetadata,
  normalizeProductUrl,
  normalizeRequestedFieldName,
  normalizeScope,
  queryBarcodeObservations,
  summarizeBarcodeCoverage,
} from "../src/domain/barcodes/index.ts";
import {
  McpIdentifierCalibrationSchema,
  type McpInboxOperation,
  McpInboxOperationSchema,
  McpProductCalibrationSchema,
  McpProductMergeSchema,
  type McpSnapshot,
  overlayInboxOnSnapshot,
} from "../src/domain/mcp/index.ts";
import {
  AssociationReviewSchema,
  AssociationReviewStatusSchema,
  type BarcodeAssociation,
  BarcodeAssociationRelationshipSchema,
  BarcodeAssociationSchema,
  BarcodeAssociationVerificationSchema,
  BarcodeJsonValueSchema,
  type BarcodeObservation,
  BarcodeObservationSchema,
  BarcodeRawValueSchema,
  BarcodeScopeSchema,
  BarcodeSymbologySchema,
  CanonicalDecimalSchema,
  CurrencyCodeSchema,
  CURRENT_SCHEMA_VERSION,
  EnrichmentCandidateSchema,
  EvidenceSourceSchema,
  IdentifierEnrichmentStatusSchema,
  InstantSchema,
  KNOWN_ASSOCIATION_RELATIONSHIPS,
  KNOWN_BARCODE_SYMBOLOGIES,
  KNOWN_EXTERNAL_REFERENCE_KINDS,
  KNOWN_PRODUCT_IDENTIFIER_KINDS,
  MAX_EXTERNAL_REFERENCES,
  MAX_OBSERVATION_EXTERNAL_REFERENCES,
  NonEmptyTextSchema,
  type ProductAttributes,
  ProductAttributesSchema,
  type ProductExternalReference,
  ProductExternalReferenceSchema,
  ProductFieldStatusSchema,
  type ProductIdentifier,
  ProductIdentifierKindSchema,
  ProductPackageSchema,
  type ReceiptAdjustment,
  type ReceiptPurchaseLine,
  SafeUrlSchema,
  StableIdSchema,
  VerifiedProductSnapshotSchema,
} from "../src/domain/schema/index.ts";
import type { McpInboxRow, McpStore } from "./mcp-store.ts";

export type BarcodeToolDefinition = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
  };
};

export type BarcodeToolCallResult = {
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: boolean;
};

export type BarcodeToolContext = {
  readonly userEmail: string;
  readonly snapshot: McpSnapshot;
  readonly mcpStore: McpStore;
  readonly now: () => Date;
  readonly randomId: (prefix: string) => string;
};

function toolText(payload: Record<string, unknown>): BarcodeToolCallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function toolError(message: string): BarcodeToolCallResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

function formatZodError(error: z.ZodError): string {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  }).join("; ");
}

function parseStoredInboxOperations(
  rows: readonly McpInboxRow[],
): McpInboxOperation[] {
  const ops: McpInboxOperation[] = [];
  for (const row of rows) {
    try {
      const parsed = McpInboxOperationSchema.safeParse(JSON.parse(row.payload));
      if (parsed.success) ops.push(parsed.data);
    } catch {
      // Ignore corrupt inbox rows rather than crashing reads.
    }
  }
  return ops;
}

const SYMBOLOGY_DESCRIPTION =
  `Optional lower_snake_case symbology token. Known values: ${
    KNOWN_BARCODE_SYMBOLOGIES.join(", ")
  }. Custom future tokens are accepted and preserved.`;

const IDENTIFIER_KIND_DESCRIPTION =
  `Optional lower_snake_case identifier kind token. Known values: ${
    KNOWN_PRODUCT_IDENTIFIER_KINDS.join(", ")
  }. Custom future tokens are accepted and preserved.`;

const RELATIONSHIP_DESCRIPTION =
  `Optional lower_snake_case relationship token. Known values: ${
    KNOWN_ASSOCIATION_RELATIONSHIPS.join(", ")
  }. Custom future tokens are accepted and preserved.`;

const ASSOC_REVIEW_STATUS_ENUM = [
  "unreviewed",
  "partial",
  "no_matching_line",
  "ambiguous",
  "completed",
];

const ENRICHMENT_STATUS_ENUM = [
  "never_researched",
  "partial",
  "not_found",
  "ambiguous",
  "temporary_failure",
  "not_researchable",
  "completed",
];

const FIELD_STATUS_ENUM = [
  "verified",
  "documented",
  "inferred",
  "not_applicable",
  "not_found",
  "ambiguous",
];

export const EXTERNAL_REFERENCE_JSON_ITEM_SCHEMA = {
  type: "object",
  properties: {
    kind: {
      type: "string",
      description: `Lower_snake_case reference kind. Known values: ${
        KNOWN_EXTERNAL_REFERENCE_KINDS.join(", ")
      }.`,
    },
    value: { type: "string", minLength: 1, maxLength: 2048 },
    scope: {
      type: "string",
      description:
        "Optional namespace scope (e.g. 'retailer:ikea', 'host:ikea.com', 'merchant:ica-maxi').",
    },
    fieldName: {
      type: "string",
      maxLength: 128,
      description:
        "Optional source field label (e.g. 'artikelnummer', 'varunummer', 'art.nr').",
    },
    url: { type: "string", maxLength: 2048 },
    label: { type: "string", maxLength: 200 },
    metadata: {
      type: "object",
      description: "Optional extensible lower_snake_case metadata.",
    },
  },
  required: ["kind", "value"],
  additionalProperties: true,
};

export const OBSERVATION_JSON_PROPERTIES = {
  rawValue: {
    type: "string",
    minLength: 1,
    maxLength: 2048,
    description:
      "Original scanned barcode, product URL, or article reference string verbatim (preserves leading zeros). Optional if productUrl or articleNumber is provided.",
  },
  productUrl: {
    type: "string",
    minLength: 1,
    maxLength: 2048,
    description:
      "Optional http/https product URL associated with this observation (canonicalized for deduplication without fetching).",
  },
  articleNumber: {
    type: "string",
    minLength: 1,
    maxLength: 256,
    description:
      "Optional retailer/Swedish article number (e.g. IKEA '802.758.87', Systembolaget '11402', Clas Ohlson '44-3456').",
  },
  fieldName: {
    type: "string",
    maxLength: 128,
    description:
      "Optional source field name/label for the identifier (e.g. 'artikelnummer', 'varunummer', 'art.nr', 'benämning').",
  },
  symbology: { type: "string", description: SYMBOLOGY_DESCRIPTION },
  scope: {
    type: "string",
    description:
      "Optional namespace scope (e.g. 'global', 'merchant:ica-maxi', 'retailer:ikea', 'host:ikea.com').",
  },
  kind: { type: "string", description: IDENTIFIER_KIND_DESCRIPTION },
  externalReferences: {
    type: "array",
    maxItems: MAX_OBSERVATION_EXTERNAL_REFERENCES,
    items: EXTERNAL_REFERENCE_JSON_ITEM_SCHEMA,
    description:
      "Optional additional structured references (URLs, article numbers, varunummer, SKU, MPN) captured with this observation.",
  },
  metadata: {
    type: "object",
    description:
      "Optional extensible lower_snake_case metadata preserved forward-compatibly on this observation.",
  },
  note: { type: "string", maxLength: 500 },
  capturedAt: { type: "string" },
};

export const MCP_BARCODE_TOOLS = [
  {
    name: "add_barcode_observations",
    description:
      "Add one or more product identifier observations (barcodes, product URLs, or Swedish/retailer article numbers) retrospectively to an existing receipt or standalone manual expense (synchronized or pending in the inbox). Preserves leading zeros verbatim and does not mutate financial values. Optionally attach receipt observations to specific receipt lines.",
    inputSchema: {
      type: "object",
      properties: {
        ownerType: {
          type: "string",
          enum: ["receipt", "expense"],
          description: "Target financial record type.",
        },
        ownerId: {
          type: "string",
          description: "Stable ID of the existing receipt or manual expense.",
        },
        observations: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              ...OBSERVATION_JSON_PROPERTIES,
              targetLineIds: {
                type: "array",
                maxItems: 50,
                items: { type: "string" },
                description:
                  "Optional receipt purchase-line or adjustment IDs to associate with this observation (receipt owners only).",
              },
              relationshipType: {
                type: "string",
                description: RELATIONSHIP_DESCRIPTION,
              },
              quantity: { type: "string" },
              allocatedAmount: { type: "string" },
              allocatedCurrency: { type: "string" },
            },
            additionalProperties: false,
          },
        },
        idempotencyKey: {
          type: "string",
          description:
            "Optional key to safely retry without duplicating observations.",
        },
      },
      required: ["ownerType", "ownerId", "observations"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "query_barcode_observations",
    description:
      "Query barcode observations incrementally without scanning the full ledger. Filter by receipt, expense, identifier, product, or association review status (e.g. needsAssociationWork=true to discover unassigned observations).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        receiptId: { type: "string" },
        expenseId: { type: "string" },
        identifierId: { type: "string" },
        productId: { type: "string" },
        ownerType: { type: "string", enum: ["receipt", "expense"] },
        associationStatuses: {
          type: "array",
          items: { type: "string", enum: ASSOC_REVIEW_STATUS_ENUM },
        },
        needsAssociationWork: {
          type: "boolean",
          description:
            "When true, returns only receipt observations that are unreviewed, partial, or need reconsideration after evidence changed.",
        },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_receipt_association_context",
    description:
      "Retrieve bounded context for one receipt (merchant, purchase lines, adjustments, barcode observations, existing associations, and enriched product metadata) to perform LLM-assisted matching without reading unrelated financial history.",
    inputSchema: {
      type: "object",
      properties: {
        receiptId: { type: "string" },
        includeFullProductAttributes: {
          type: "boolean",
          description:
            "Include extensible product attributes like ingredients/nutrition (default false).",
        },
      },
      required: ["receiptId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "update_barcode_associations",
    description:
      "Add, correct, or remove many-to-many associations between receipt-owned barcode observations and receipt lines, and record association review outcomes (e.g. 'no_matching_line', 'ambiguous', 'partial', 'completed') independently of financial editing. Removing an association preserves the observation.",
    inputSchema: {
      type: "object",
      properties: {
        receiptId: { type: "string" },
        upserts: {
          type: "array",
          maxItems: 200,
          items: {
            type: "object",
            properties: {
              observationId: { type: "string" },
              targetId: {
                type: "string",
                description: "Purchase line or adjustment ID on this receipt.",
              },
              relationshipType: {
                type: "string",
                description: RELATIONSHIP_DESCRIPTION,
              },
              verificationStatus: {
                type: "string",
                enum: ["unverified", "inferred", "verified"],
              },
              quantity: {
                type: "string",
                description:
                  "Optional positive decimal quantity covered by this association.",
              },
              allocatedAmount: {
                type: "string",
                description:
                  "Optional explicit financial allocation (never inferred automatically).",
              },
              allocatedCurrency: { type: "string" },
              note: { type: "string", maxLength: 500 },
              metadata: {
                type: "object",
                description:
                  "Optional extensible lower_snake_case metadata on this association.",
              },
            },
            required: ["observationId", "targetId"],
            additionalProperties: false,
          },
        },
        removals: {
          type: "array",
          maxItems: 200,
          items: { type: "string" },
          description: "Association IDs to remove (observations are kept).",
        },
        reviews: {
          type: "array",
          maxItems: 200,
          items: {
            type: "object",
            properties: {
              observationId: { type: "string" },
              status: { type: "string", enum: ASSOC_REVIEW_STATUS_ENUM },
              reason: { type: "string", maxLength: 1000 },
              reviewedBy: { type: "string", enum: ["mcp", "user"] },
            },
            required: ["observationId", "status"],
            additionalProperties: false,
          },
        },
        idempotencyKey: { type: "string" },
      },
      required: ["receiptId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "discover_enrichment_candidates",
    description:
      "Discover unique product identifiers requiring enrichment research without enumerating the ledger. Filter by missing requestedFields (default: name, brand, productType, package; also supports attributes.* like attributes.ingredients or attributes.nutrition). Returns lightweight priority aggregates (purchaseCount, observationCount, date range, spendingByCurrency without double-counting, missingFields, and previous outcomes).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        requestedFields: {
          type: "array",
          maxItems: 30,
          items: { type: "string" },
          description:
            "Fields required for this research pass (e.g. ['name','brand','package','attributes.ingredients']).",
        },
        statuses: {
          type: "array",
          items: { type: "string", enum: ENRICHMENT_STATUS_ENUM },
        },
        includeCompleted: { type: "boolean" },
        includeIneligibleRetry: {
          type: "boolean",
          description:
            "Include identifiers whose retryAfter window has not yet elapsed (default false).",
        },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_product_metadata",
    description:
      "Query shared product identifiers, linked metadata, enrichment outcomes, and optionally bounded purchase context and canonical field/unit conventions (includeConventions=true).",
    inputSchema: {
      type: "object",
      properties: {
        identifierId: { type: "string" },
        productId: { type: "string" },
        rawValue: { type: "string", maxLength: 2048 },
        productUrl: {
          type: "string",
          maxLength: 2048,
          description:
            "Optional http/https product URL to look up (canonicalized without fetching).",
        },
        articleNumber: {
          type: "string",
          maxLength: 256,
          description:
            "Optional retailer/Swedish article number to look up (pair with scope when known).",
        },
        symbology: { type: "string", description: SYMBOLOGY_DESCRIPTION },
        scope: { type: "string" },
        includePurchaseContext: { type: "boolean" },
        purchaseContextLimit: { type: "integer", minimum: 1, maximum: 50 },
        requestedFields: {
          type: "array",
          maxItems: 30,
          items: { type: "string" },
        },
        includeConventions: {
          type: "boolean",
          description:
            "Include canonical core fields, package units, identifier kinds, and well-known attributes.* schemas.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "upsert_product_metadata",
    description:
      "Create or partially update shared Product metadata for one or more identifiers without overwriting unrelated attributes or stronger evidence/manual corrections. Supports standardizedName, maker/manufacturer, productUrl/productUrls, Swedish/retailer articleNumbers, externalReferences (union-merged), and extensible attributes. Never store transaction prices or purchased quantities here.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 25,
          items: {
            type: "object",
            properties: {
              productId: {
                type: "string",
                description: "Optional existing product ID to update.",
              },
              identifierIds: {
                type: "array",
                maxItems: 20,
                items: { type: "string" },
                description:
                  "Existing product identifier IDs to link to this product.",
              },
              rawBarcodes: {
                type: "array",
                maxItems: 20,
                description:
                  "Identifiers (barcodes, product URLs, or article numbers) to create/link to this product.",
                items: {
                  type: "object",
                  properties: {
                    rawValue: { type: "string", minLength: 1, maxLength: 2048 },
                    productUrl: {
                      type: "string",
                      minLength: 1,
                      maxLength: 2048,
                    },
                    articleNumber: {
                      type: "string",
                      minLength: 1,
                      maxLength: 256,
                    },
                    fieldName: { type: "string", maxLength: 128 },
                    symbology: {
                      type: "string",
                      description: SYMBOLOGY_DESCRIPTION,
                    },
                    scope: { type: "string" },
                    kind: {
                      type: "string",
                      description: IDENTIFIER_KIND_DESCRIPTION,
                    },
                    metadata: { type: "object" },
                  },
                  additionalProperties: false,
                },
              },
              identifiers: {
                type: "array",
                maxItems: 20,
                description:
                  "Alias for rawBarcodes accepting barcodes, productUrl, or articleNumber entries.",
                items: {
                  type: "object",
                  properties: {
                    rawValue: { type: "string", minLength: 1, maxLength: 2048 },
                    productUrl: {
                      type: "string",
                      minLength: 1,
                      maxLength: 2048,
                    },
                    articleNumber: {
                      type: "string",
                      minLength: 1,
                      maxLength: 256,
                    },
                    fieldName: { type: "string", maxLength: 128 },
                    symbology: {
                      type: "string",
                      description: SYMBOLOGY_DESCRIPTION,
                    },
                    scope: { type: "string" },
                    kind: {
                      type: "string",
                      description: IDENTIFIER_KIND_DESCRIPTION,
                    },
                    metadata: { type: "object" },
                  },
                  additionalProperties: false,
                },
              },
              name: { type: "string", maxLength: 300 },
              standardizedName: {
                type: "string",
                maxLength: 300,
                description:
                  "Canonical normalized product name suitable for cross-retailer grouping/analysis (e.g. 'Havredryck Original 1 L').",
              },
              brand: { type: "string", maxLength: 200 },
              variant: { type: "string", maxLength: 200 },
              productType: { type: "string", maxLength: 200 },
              manufacturer: {
                type: "string",
                maxLength: 200,
                description: "Maker / manufacturer / producer name.",
              },
              maker: {
                type: "string",
                maxLength: 200,
                description:
                  "Alias for manufacturer (used when manufacturer is omitted).",
              },
              modelNumber: { type: "string", maxLength: 200 },
              productUrl: {
                type: "string",
                maxLength: 2048,
                description:
                  "Convenience field folded into externalReferences as kind='product_url' (canonicalized, never fetched).",
              },
              productUrls: {
                type: "array",
                maxItems: 16,
                items: { type: "string", minLength: 1, maxLength: 2048 },
                description:
                  "Additional product URLs folded into externalReferences as kind='product_url'.",
              },
              articleNumbers: {
                type: "array",
                maxItems: 32,
                description:
                  "Retailer/Swedish article numbers (e.g. IKEA artikelnummer, Systembolaget varunummer) folded into externalReferences.",
                items: {
                  type: "object",
                  properties: {
                    value: { type: "string", minLength: 1, maxLength: 256 },
                    kind: {
                      type: "string",
                      description:
                        "Defaults to 'article_number' (e.g. 'varunummer', 'sku', 'mpn').",
                    },
                    scope: { type: "string" },
                    fieldName: { type: "string", maxLength: 128 },
                    url: { type: "string", maxLength: 2048 },
                    label: { type: "string", maxLength: 200 },
                    metadata: { type: "object" },
                  },
                  required: ["value"],
                  additionalProperties: true,
                },
              },
              package: {
                type: "object",
                properties: {
                  netContent: { type: "string" },
                  unit: { type: "string" },
                  unitRaw: { type: "string" },
                  packCount: { type: "integer", minimum: 1 },
                  totalNetContent: { type: "string" },
                  rawText: { type: "string" },
                },
                additionalProperties: true,
              },
              externalReferences: {
                type: "array",
                maxItems: MAX_EXTERNAL_REFERENCES,
                items: EXTERNAL_REFERENCE_JSON_ITEM_SCHEMA,
              },
              attributes: {
                type: "object",
                description:
                  "Extensible lower_snake_case structured attributes (e.g. ingredients, inci, nutrition, allergens, certifications, materials, technical_specs, country_of_origin, comparison_unit, alcohol_by_volume).",
              },
              fieldStatus: {
                type: "object",
                description:
                  "Optional per-field provenance overrides keyed by field name (e.g. 'name', 'standardizedName', 'package', 'attributes.ingredients').",
              },
              defaultStatus: { type: "string", enum: FIELD_STATUS_ENUM },
              defaultManualOverride: { type: "boolean" },
              defaultSources: {
                type: "array",
                maxItems: 16,
                items: {
                  type: "object",
                  properties: {
                    url: { type: "string" },
                    reference: { type: "string" },
                    retrievedAt: { type: "string" },
                    rawValue: { type: "string" },
                    asOfDate: { type: "string" },
                  },
                  required: ["retrievedAt"],
                  additionalProperties: true,
                },
              },
              defaultNotes: { type: "string", maxLength: 1000 },
              observationVerifications: {
                type: "array",
                maxItems: 50,
                items: {
                  type: "object",
                  properties: {
                    observationId: { type: "string" },
                    confirmedAt: { type: "string" },
                    confirmedBy: { type: "string", enum: ["mcp", "user"] },
                    note: { type: "string" },
                    attributes: { type: "object" },
                  },
                  required: ["observationId"],
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
        },
        idempotencyKey: { type: "string" },
      },
      required: ["items"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "record_enrichment_attempt",
    description:
      "Persist enrichment research outcomes (partial, not_found, ambiguous, temporary_failure, not_researchable, completed) with researchedFields, notApplicableFields, retryAfter, sources, and candidates so future sessions do not repeat failed work unnecessarily.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: {
            type: "object",
            properties: {
              identifierId: { type: "string" },
              status: {
                type: "string",
                enum: [
                  "partial",
                  "not_found",
                  "ambiguous",
                  "temporary_failure",
                  "not_researchable",
                  "completed",
                ],
              },
              retryAfter: { type: "string" },
              lastOutcomeNote: { type: "string", maxLength: 1000 },
              researchedFields: {
                type: "array",
                items: { type: "string" },
              },
              notApplicableFields: {
                type: "array",
                items: { type: "string" },
              },
              sources: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    url: { type: "string" },
                    reference: { type: "string" },
                    retrievedAt: { type: "string" },
                    rawValue: { type: "string" },
                    asOfDate: { type: "string" },
                  },
                  required: ["retrievedAt"],
                  additionalProperties: false,
                },
              },
              candidates: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string" },
                    note: { type: "string" },
                  },
                  required: ["label"],
                  additionalProperties: false,
                },
              },
            },
            required: ["identifierId", "status"],
            additionalProperties: false,
          },
        },
        idempotencyKey: { type: "string" },
      },
      required: ["items"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "get_barcode_coverage_summary",
    description:
      "Get lightweight enrichment and association coverage counts (overall or scoped to a project) for requested fields, plus canonical metadata conventions.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        requestedFields: {
          type: "array",
          maxItems: 30,
          items: { type: "string" },
        },
        includeConventions: { type: "boolean" },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "update_barcode_observations",
    description:
      "Calibrate, fix, or remove existing barcode/URL/article observations without modifying financial records. Use updates to fix typos in rawValue/symbology/kind/scope/productUrl/fieldName/articleNumber/externalReferences/metadata/note (setting nullable fields to null clears them) or to clear associationReview/verifiedProductSnapshot. Use removals to delete wrong or duplicate observations (automatically cascading removal of any associations referencing them).",
    inputSchema: {
      type: "object",
      properties: {
        updates: {
          type: "array",
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              observationId: { type: "string" },
              rawValue: { type: "string", minLength: 1, maxLength: 2048 },
              symbology: { type: "string", description: SYMBOLOGY_DESCRIPTION },
              kind: {
                type: "string",
                description: IDENTIFIER_KIND_DESCRIPTION,
              },
              scope: { type: "string" },
              articleNumber: { type: "string", minLength: 1, maxLength: 256 },
              productUrl: {
                type: ["string", "null"],
                maxLength: 2048,
                description: "Set a new product URL, or null to clear.",
              },
              fieldName: {
                type: ["string", "null"],
                maxLength: 128,
                description: "Set source field label, or null to clear.",
              },
              externalReferences: {
                type: ["array", "null"],
                maxItems: MAX_OBSERVATION_EXTERNAL_REFERENCES,
                items: EXTERNAL_REFERENCE_JSON_ITEM_SCHEMA,
                description:
                  "Replace externalReferences array, or null to clear.",
              },
              metadata: {
                type: ["object", "null"],
                description:
                  "Replace observation metadata bag, or null to clear.",
              },
              note: {
                type: ["string", "null"],
                maxLength: 500,
                description: "Replace observation note, or null to clear.",
              },
              clearVerifiedProductSnapshot: { type: "boolean" },
              clearAssociationReview: { type: "boolean" },
            },
            required: ["observationId"],
            additionalProperties: false,
          },
        },
        removals: {
          type: "array",
          maxItems: 100,
          items: { type: "string" },
          description:
            "Observation IDs to remove (associations referencing them are removed automatically).",
        },
        idempotencyKey: { type: "string" },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "calibrate_product_catalog",
    description:
      "Repair or recalibrate shared product catalog data without touching financial records. Executed in order: (1) identifierUpdates (unlink/relink productId via string or null, fix fieldName/metadata, resetEnrichment=true or patch status/retryAfter/candidates/researchedFields/notApplicableFields), (2) mergeProducts (merge duplicate sourceProductId into targetProductId, repointing all identifiers and tombstoning source), (3) productCalibrations (clearFields, removeAttributes, removeExternalReferences, clearAllConflicts/clearConflictsForFields, clearManualOverridesForFields; respects manualOverride unless overrideManual=true), (4) deleteProductIds (only unreferenced products).",
    inputSchema: {
      type: "object",
      properties: {
        identifierUpdates: {
          type: "array",
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              identifierId: { type: "string" },
              productId: {
                type: ["string", "null"],
                description:
                  "Target Product ID to link, or null to unlink this identifier.",
              },
              fieldName: { type: ["string", "null"], maxLength: 128 },
              metadata: { type: ["object", "null"] },
              resetEnrichment: {
                type: "boolean",
                description:
                  "When true, deletes enrichment history so the identifier returns to never_researched.",
              },
              enrichmentPatch: {
                type: "object",
                properties: {
                  status: {
                    type: "string",
                    enum: [
                      "partial",
                      "not_found",
                      "ambiguous",
                      "temporary_failure",
                      "not_researchable",
                      "completed",
                    ],
                  },
                  retryAfter: { type: ["string", "null"] },
                  lastOutcomeNote: {
                    type: ["string", "null"],
                    maxLength: 1000,
                  },
                  clearCandidates: { type: "boolean" },
                  clearEvidenceFingerprint: { type: "boolean" },
                  removeResearchedFields: {
                    type: "array",
                    items: { type: "string" },
                  },
                  removeNotApplicableFields: {
                    type: "array",
                    items: { type: "string" },
                  },
                },
                additionalProperties: false,
              },
            },
            required: ["identifierId"],
            additionalProperties: false,
          },
        },
        mergeProducts: {
          type: "array",
          maxItems: 25,
          items: {
            type: "object",
            properties: {
              sourceProductId: { type: "string" },
              targetProductId: { type: "string" },
              reason: { type: "string", maxLength: 500 },
            },
            required: ["sourceProductId", "targetProductId"],
            additionalProperties: false,
          },
        },
        productCalibrations: {
          type: "array",
          maxItems: 50,
          items: {
            type: "object",
            properties: {
              productId: { type: "string" },
              clearFields: {
                type: "array",
                items: {
                  type: "string",
                  enum: [
                    "name",
                    "standardizedName",
                    "brand",
                    "variant",
                    "productType",
                    "manufacturer",
                    "modelNumber",
                    "package",
                    "externalReferences",
                  ],
                },
              },
              removeAttributes: { type: "array", items: { type: "string" } },
              removeExternalReferences: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    kind: { type: "string" },
                    value: { type: "string" },
                    scope: { type: "string" },
                  },
                  required: ["kind", "value"],
                  additionalProperties: false,
                },
              },
              clearConflictsForFields: {
                type: "array",
                items: { type: "string" },
              },
              clearAllConflicts: { type: "boolean" },
              clearManualOverridesForFields: {
                type: "array",
                items: { type: "string" },
              },
              overrideManual: {
                type: "boolean",
                description:
                  "Set true only when explicitly overriding manualOverride fields.",
              },
              reason: { type: "string", maxLength: 500 },
            },
            required: ["productId"],
            additionalProperties: false,
          },
        },
        deleteProductIds: {
          type: "array",
          maxItems: 50,
          items: { type: "string" },
          description:
            "Product IDs to delete (rejected if any identifier still points to the product after unlinks/merges).",
        },
        idempotencyKey: { type: "string" },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
] as const satisfies readonly BarcodeToolDefinition[];

const BARCODE_TOOL_NAMES = new Set<string>(
  MCP_BARCODE_TOOLS.map((tool) => tool.name),
);

export function isBarcodeMcpTool(name: string): boolean {
  return BARCODE_TOOL_NAMES.has(name);
}

export const BaseObservationInputZodFields = {
  rawValue: BarcodeRawValueSchema.optional(),
  productUrl: SafeUrlSchema.optional(),
  articleNumber: z.string().trim().min(1).max(256).optional(),
  fieldName: z.string().trim().min(1).max(128).optional(),
  symbology: BarcodeSymbologySchema.optional(),
  scope: BarcodeScopeSchema.optional(),
  kind: ProductIdentifierKindSchema.optional(),
  externalReferences: z.array(ProductExternalReferenceSchema)
    .max(MAX_OBSERVATION_EXTERNAL_REFERENCES)
    .optional(),
  metadata: ProductAttributesSchema.optional(),
  note: z.string().trim().min(1).max(500).optional(),
  capturedAt: InstantSchema.optional(),
};

export type BaseObservationInput = {
  readonly rawValue?: string;
  readonly productUrl?: string;
  readonly articleNumber?: string;
  readonly fieldName?: string;
  readonly symbology?: string;
  readonly scope?: string;
  readonly kind?: string;
  readonly externalReferences?: readonly ProductExternalReference[];
  readonly metadata?: ProductAttributes;
  readonly note?: string;
  readonly capturedAt?: string;
};

export function refineObservationHasIdentifier(
  obs: {
    readonly rawValue?: string;
    readonly productUrl?: string;
    readonly articleNumber?: string;
  },
  ctx: z.RefinementCtx,
): void {
  if (!obs.rawValue && !obs.productUrl && !obs.articleNumber) {
    ctx.addIssue({
      code: "custom",
      path: ["rawValue"],
      message:
        "Provide at least one of rawValue, productUrl, or articleNumber.",
    });
  }
}

export const IdentifierRefInputSchema = z.object({
  rawValue: BarcodeRawValueSchema.optional(),
  productUrl: SafeUrlSchema.optional(),
  articleNumber: z.string().trim().min(1).max(256).optional(),
  fieldName: z.string().trim().min(1).max(128).optional(),
  symbology: BarcodeSymbologySchema.optional(),
  scope: BarcodeScopeSchema.optional(),
  kind: ProductIdentifierKindSchema.optional(),
  metadata: ProductAttributesSchema.optional(),
}).strict().superRefine(refineObservationHasIdentifier);

export function resolveIdentifierFromInput(
  input: {
    readonly rawValue?: string;
    readonly productUrl?: string;
    readonly articleNumber?: string;
    readonly fieldName?: string;
    readonly symbology?: string;
    readonly scope?: string;
    readonly kind?: string;
    readonly metadata?: ProductAttributes;
  },
  merchant?: string,
): {
  readonly rawValue: string;
  readonly symbology: string;
  readonly productUrl?: string;
  readonly effectiveScope?: string;
  readonly identifier: ProductIdentifier;
} {
  const urlInfo = input.productUrl
    ? normalizeProductUrl(input.productUrl)
    : input.rawValue
    ? normalizeProductUrl(input.rawValue)
    : null;
  const rawValue = input.rawValue ??
    input.articleNumber ??
    input.productUrl!;
  const inferredKind = input.kind ??
    (input.rawValue
      ? undefined
      : input.articleNumber
      ? "article_number"
      : input.productUrl
      ? "product_url"
      : undefined);
  const inferredSymbology = input.symbology ??
    (inferredKind === "product_url"
      ? "url"
      : inferredKind === "article_number"
      ? "article_number"
      : "unknown");
  const effectiveScope = input.scope ??
    (!merchant && inferredKind === "product_url" && urlInfo
      ? urlInfo.hostScope
      : undefined);
  const rawAsUrl = input.productUrl ??
    (input.rawValue && SafeUrlSchema.safeParse(input.rawValue).success
      ? input.rawValue
      : undefined);

  const identifier = buildProductIdentifier({
    rawValue,
    symbology: inferredSymbology,
    scope: effectiveScope,
    kind: inferredKind,
    merchant: inferredKind === "product_url" ? undefined : merchant,
    ...(input.fieldName === undefined ? {} : { fieldName: input.fieldName }),
    ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
  });

  return {
    rawValue,
    symbology: input.symbology ??
      (identifier.kind === "product_url"
        ? "url"
        : identifier.kind === "article_number"
        ? "article_number"
        : "unknown"),
    ...(rawAsUrl === undefined ? {} : { productUrl: rawAsUrl }),
    ...(effectiveScope === undefined ? {} : { effectiveScope }),
    identifier,
  };
}

export function resolveObservationInput(
  obsInput: BaseObservationInput,
  context: {
    readonly observationId: string;
    readonly projectId: string;
    readonly ownerType: "receipt" | "expense";
    readonly ownerId: string;
    readonly merchant?: string;
    readonly captureOrigin: string;
    readonly defaultCapturedAt: string;
    readonly associationReview?: z.infer<typeof AssociationReviewSchema>;
  },
): {
  readonly identifier: ProductIdentifier;
  readonly observation: BarcodeObservation;
} {
  const resolved = resolveIdentifierFromInput(obsInput, context.merchant);
  const extraRefs: ProductExternalReference[] = [];
  if (obsInput.rawValue && obsInput.articleNumber) {
    const refScope = resolved.effectiveScope ??
      (context.merchant
        ? normalizeScope(undefined, context.merchant)
        : undefined);
    extraRefs.push(ProductExternalReferenceSchema.parse({
      kind: "article_number",
      value: obsInput.articleNumber,
      ...(refScope === undefined ? {} : { scope: refScope }),
      ...(obsInput.fieldName === undefined
        ? {}
        : { fieldName: obsInput.fieldName }),
      ...(resolved.productUrl === undefined
        ? {}
        : { url: resolved.productUrl }),
    }));
  }
  const mergedRefs = mergeExternalReferences(
    obsInput.externalReferences,
    extraRefs,
  ).slice(0, MAX_OBSERVATION_EXTERNAL_REFERENCES);

  const observation = BarcodeObservationSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "barcode-observation",
    id: context.observationId,
    projectId: context.projectId,
    ownerType: context.ownerType,
    ownerId: context.ownerId,
    rawValue: resolved.rawValue,
    symbology: resolved.symbology,
    identifierId: resolved.identifier.id,
    captureOrigin: context.captureOrigin,
    capturedAt: obsInput.capturedAt ?? context.defaultCapturedAt,
    ...(resolved.productUrl === undefined
      ? {}
      : { productUrl: resolved.productUrl }),
    ...(obsInput.fieldName === undefined
      ? {}
      : { fieldName: obsInput.fieldName }),
    ...(mergedRefs.length === 0 ? {} : { externalReferences: mergedRefs }),
    ...(obsInput.metadata === undefined ? {} : { metadata: obsInput.metadata }),
    ...(obsInput.note === undefined ? {} : { note: obsInput.note }),
    ...(context.associationReview === undefined
      ? {}
      : { associationReview: context.associationReview }),
  });

  return { identifier: resolved.identifier, observation };
}

const AddObservationsInputSchema = z.object({
  ownerType: z.enum(["receipt", "expense"]),
  ownerId: StableIdSchema,
  observations: z.array(
    z.object({
      ...BaseObservationInputZodFields,
      targetLineIds: z.array(StableIdSchema).max(50).optional(),
      relationshipType: BarcodeAssociationRelationshipSchema.optional(),
      quantity: CanonicalDecimalSchema.optional(),
      allocatedAmount: CanonicalDecimalSchema.optional(),
      allocatedCurrency: CurrencyCodeSchema.optional(),
    }).strict().superRefine(refineObservationHasIdentifier),
  ).min(1).max(100),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

const QueryObservationsInputSchema = z.object({
  projectId: StableIdSchema.optional(),
  receiptId: StableIdSchema.optional(),
  expenseId: StableIdSchema.optional(),
  identifierId: StableIdSchema.optional(),
  productId: StableIdSchema.optional(),
  ownerType: z.enum(["receipt", "expense"]).optional(),
  associationStatuses: z.array(AssociationReviewStatusSchema).optional(),
  needsAssociationWork: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).optional(),
}).strict();

const ReceiptContextInputSchema = z.object({
  receiptId: StableIdSchema,
  includeFullProductAttributes: z.boolean().optional(),
}).strict();

const UpdateAssociationsInputSchema = z.object({
  receiptId: StableIdSchema,
  upserts: z.array(
    z.object({
      observationId: StableIdSchema,
      targetId: StableIdSchema,
      relationshipType: BarcodeAssociationRelationshipSchema.optional(),
      verificationStatus: BarcodeAssociationVerificationSchema.optional(),
      quantity: CanonicalDecimalSchema.optional(),
      allocatedAmount: CanonicalDecimalSchema.optional(),
      allocatedCurrency: CurrencyCodeSchema.optional(),
      note: z.string().trim().min(1).max(500).optional(),
      metadata: ProductAttributesSchema.optional(),
    }).strict(),
  ).max(200).optional(),
  removals: z.array(StableIdSchema).max(200).optional(),
  reviews: z.array(
    z.object({
      observationId: StableIdSchema,
      status: AssociationReviewStatusSchema,
      reason: z.string().trim().min(1).max(1000).optional(),
      reviewedBy: z.enum(["mcp", "user"]).optional(),
    }).strict(),
  ).max(200).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

const DiscoverEnrichmentInputSchema = z.object({
  projectId: StableIdSchema.optional(),
  requestedFields: z.array(z.string().trim().min(1).max(128)).max(30)
    .optional(),
  statuses: z.array(IdentifierEnrichmentStatusSchema).optional(),
  includeCompleted: z.boolean().optional(),
  includeIneligibleRetry: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).optional(),
}).strict();

const GetProductMetadataInputSchema = z.object({
  identifierId: StableIdSchema.optional(),
  productId: StableIdSchema.optional(),
  rawValue: BarcodeRawValueSchema.optional(),
  productUrl: SafeUrlSchema.optional(),
  articleNumber: z.string().trim().min(1).max(256).optional(),
  symbology: BarcodeSymbologySchema.optional(),
  scope: BarcodeScopeSchema.optional(),
  includePurchaseContext: z.boolean().optional(),
  purchaseContextLimit: z.number().int().min(1).max(50).optional(),
  requestedFields: z.array(z.string().trim().min(1).max(128)).max(30)
    .optional(),
  includeConventions: z.boolean().optional(),
}).strict();

const FieldMetaInputSchema = z.object({
  status: ProductFieldStatusSchema,
  manualOverride: z.boolean().optional(),
  sources: z.array(EvidenceSourceSchema).max(16).optional(),
  notes: z.string().trim().min(1).max(1000).optional(),
}).strict();

const ArticleNumberInputSchema = z.object({
  value: z.string().trim().min(1).max(256),
  kind: ProductIdentifierKindSchema.optional(),
  scope: BarcodeScopeSchema.optional(),
  fieldName: z.string().trim().min(1).max(128).optional(),
  url: SafeUrlSchema.optional(),
  label: z.string().trim().min(1).max(200).optional(),
  metadata: ProductAttributesSchema.optional(),
}).catchall(BarcodeJsonValueSchema);

const UpsertProductMetadataInputSchema = z.object({
  items: z.array(
    z.object({
      productId: StableIdSchema.optional(),
      identifierIds: z.array(StableIdSchema).max(20).optional(),
      rawBarcodes: z.array(IdentifierRefInputSchema).max(20).optional(),
      identifiers: z.array(IdentifierRefInputSchema).max(20).optional(),
      name: NonEmptyTextSchema.max(300).optional(),
      standardizedName: NonEmptyTextSchema.max(300).optional(),
      brand: NonEmptyTextSchema.max(200).optional(),
      variant: NonEmptyTextSchema.max(200).optional(),
      productType: NonEmptyTextSchema.max(200).optional(),
      manufacturer: NonEmptyTextSchema.max(200).optional(),
      maker: NonEmptyTextSchema.max(200).optional(),
      modelNumber: NonEmptyTextSchema.max(200).optional(),
      productUrl: SafeUrlSchema.optional(),
      productUrls: z.array(SafeUrlSchema).max(16).optional(),
      articleNumbers: z.array(ArticleNumberInputSchema).max(32).optional(),
      package: ProductPackageSchema.optional(),
      externalReferences: z.array(ProductExternalReferenceSchema)
        .max(MAX_EXTERNAL_REFERENCES)
        .optional(),
      attributes: ProductAttributesSchema.optional(),
      fieldStatus: z.record(
        z.string().min(1).max(128),
        FieldMetaInputSchema,
      ).optional(),
      defaultStatus: ProductFieldStatusSchema.optional(),
      defaultManualOverride: z.boolean().optional(),
      defaultSources: z.array(EvidenceSourceSchema).max(16).optional(),
      defaultNotes: z.string().trim().min(1).max(1000).optional(),
      observationVerifications: z.array(
        z.object({
          observationId: StableIdSchema,
          confirmedAt: InstantSchema.optional(),
          confirmedBy: z.enum(["mcp", "user"]).optional(),
          note: z.string().trim().min(1).max(1000).optional(),
          attributes: ProductAttributesSchema.optional(),
        }).strict(),
      ).max(50).optional(),
    }).strict(),
  ).min(1).max(25),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

const RecordEnrichmentAttemptInputSchema = z.object({
  items: z.array(
    z.object({
      identifierId: StableIdSchema,
      status: IdentifierEnrichmentStatusSchema.exclude(["never_researched"]),
      retryAfter: InstantSchema.optional(),
      lastOutcomeNote: z.string().trim().min(1).max(1000).optional(),
      researchedFields: z.array(z.string().trim().min(1).max(128)).max(100)
        .optional(),
      notApplicableFields: z.array(z.string().trim().min(1).max(128)).max(100)
        .optional(),
      sources: z.array(EvidenceSourceSchema).max(32).optional(),
      candidates: z.array(EnrichmentCandidateSchema).max(10).optional(),
    }).strict(),
  ).min(1).max(50),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

const CoverageSummaryInputSchema = z.object({
  projectId: StableIdSchema.optional(),
  requestedFields: z.array(z.string().trim().min(1).max(128)).max(30)
    .optional(),
  includeConventions: z.boolean().optional(),
}).strict();

const UpdateObservationsInputSchema = z.object({
  updates: z.array(
    z.object({
      observationId: StableIdSchema,
      rawValue: BarcodeRawValueSchema.optional(),
      symbology: BarcodeSymbologySchema.optional(),
      kind: ProductIdentifierKindSchema.optional(),
      scope: BarcodeScopeSchema.optional(),
      articleNumber: z.string().trim().min(1).max(256).optional(),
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
    }).strict(),
  ).max(100).optional(),
  removals: z.array(StableIdSchema).max(100).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

const CalibrateProductCatalogInputSchema = z.object({
  identifierUpdates: z.array(McpIdentifierCalibrationSchema).max(100)
    .optional(),
  mergeProducts: z.array(McpProductMergeSchema).max(25).optional(),
  productCalibrations: z.array(McpProductCalibrationSchema).max(50).optional(),
  deleteProductIds: z.array(StableIdSchema).max(50).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

async function checkIdempotency(
  ctx: BarcodeToolContext,
  idempotencyKey: string | undefined,
) {
  if (!idempotencyKey) return undefined;
  const existing = await ctx.mcpStore.findInboxByIdempotency(
    ctx.userEmail,
    idempotencyKey,
  );
  if (!existing) return undefined;
  return toolText({
    status: "already_queued",
    deduplicated: true,
    opId: existing.opId,
    opType: existing.opType,
  });
}

export async function executeMcpBarcodeTool(
  name: string,
  args: unknown,
  ctx: BarcodeToolContext,
): Promise<BarcodeToolCallResult> {
  const inboxRows = await ctx.mcpStore.listInbox(ctx.userEmail, 1000);
  const pendingOps = parseStoredInboxOperations(inboxRows);
  const overlaid = overlayInboxOnSnapshot(ctx.snapshot, pendingOps);
  const datasetLike = {
    expenses: overlaid.source.expenses,
    receipts: overlaid.source.receipts,
    receiptPurchaseLines: overlaid.source.receiptPurchaseLines,
    receiptAdjustments: overlaid.source.receiptAdjustments,
    categories: overlaid.source.categories,
    barcodeObservations: overlaid.barcodeObservations,
    barcodeAssociations: overlaid.barcodeAssociations,
    productIdentifiers: overlaid.productIdentifiers,
    products: overlaid.products,
  };
  const nowDate = ctx.now();
  const nowIso = nowDate.toISOString();
  const nowMs = nowDate.getTime();

  if (name === "add_barcode_observations") {
    const parsed = AddObservationsInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    const dedup = await checkIdempotency(ctx, input.idempotencyKey);
    if (dedup) return dedup;

    const owner = input.ownerType === "receipt"
      ? overlaid.source.receipts.find((r) => r.id === input.ownerId)
      : overlaid.source.expenses.find((e) => e.id === input.ownerId);
    if (!owner) {
      return toolError(
        `Target ${input.ownerType} "${input.ownerId}" was not found.`,
      );
    }
    if (
      input.ownerType === "expense" && "source" in owner &&
      owner.source !== "manual"
    ) {
      return toolError(
        "Expense barcode observations must target a standalone manual expense. Use ownerType='receipt' for receipt purchases.",
      );
    }

    const lineTypesById = new Map<
      string,
      "receipt-purchase-line" | "receipt-adjustment"
    >();
    if (input.ownerType === "receipt") {
      for (const line of overlaid.source.receiptPurchaseLines) {
        if (line.receiptId === owner.id) {
          lineTypesById.set(line.id, "receipt-purchase-line");
        }
      }
      for (const adj of overlaid.source.receiptAdjustments) {
        if (adj.receiptId === owner.id) {
          lineTypesById.set(adj.id, "receipt-adjustment");
        }
      }
    }

    const identifiersMap = new Map<string, ProductIdentifier>();
    const observations: BarcodeObservation[] = [];
    const associations: BarcodeAssociation[] = [];
    for (const [index, obsInput] of input.observations.entries()) {
      const obsId = ctx.randomId("bobs");
      const { identifier, observation } = resolveObservationInput(obsInput, {
        observationId: obsId,
        projectId: owner.projectId,
        ownerType: input.ownerType,
        ownerId: owner.id,
        merchant: owner.merchant,
        captureOrigin: "mcp",
        defaultCapturedAt: nowIso,
      });
      identifiersMap.set(identifier.id, identifier);
      observations.push(observation);
      if (obsInput.targetLineIds?.length) {
        if (input.ownerType !== "receipt") {
          return toolError(
            `observations[${index}].targetLineIds is only allowed when ownerType='receipt'.`,
          );
        }
        for (const lineId of obsInput.targetLineIds) {
          const targetType = lineTypesById.get(lineId);
          if (!targetType) {
            return toolError(
              `observations[${index}].targetLineIds contains "${lineId}", which does not belong to receipt "${owner.id}".`,
            );
          }
          associations.push(BarcodeAssociationSchema.parse({
            schemaVersion: CURRENT_SCHEMA_VERSION,
            type: "barcode-association",
            id: ctx.randomId("bass"),
            projectId: owner.projectId,
            receiptId: owner.id,
            observationId: obsId,
            targetType,
            targetId: lineId,
            ...(obsInput.relationshipType === undefined
              ? {}
              : { relationshipType: obsInput.relationshipType }),
            origin: "mcp",
            verificationStatus: "inferred",
            ...(obsInput.quantity === undefined
              ? {}
              : { quantity: obsInput.quantity }),
            ...(obsInput.allocatedAmount === undefined
              ? {}
              : { allocatedAmount: obsInput.allocatedAmount }),
            ...(obsInput.allocatedCurrency === undefined
              ? {}
              : { allocatedCurrency: obsInput.allocatedCurrency }),
            createdAt: nowIso,
            updatedAt: nowIso,
          }));
        }
      }
    }

    const op = McpInboxOperationSchema.parse({
      opId: ctx.randomId("mcp-op"),
      generation: ctx.snapshot.generation,
      opType: "add_barcode_observations",
      createdAt: nowIso,
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      projectId: owner.projectId,
      ownerType: input.ownerType,
      ownerId: owner.id,
      identifiers: [...identifiersMap.values()],
      observations,
      ...(associations.length > 0 ? { associations } : {}),
    });

    await ctx.mcpStore.insertInboxOp({
      opId: op.opId,
      userEmail: ctx.userEmail,
      generation: op.generation,
      opType: op.opType,
      payload: JSON.stringify(op),
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return toolText({
      status: "queued",
      opId: op.opId,
      ownerType: input.ownerType,
      ownerId: owner.id,
      observationCount: observations.length,
      associationCount: associations.length,
      observations: observations.map((obs) => ({
        id: obs.id,
        rawValue: obs.rawValue,
        symbology: obs.symbology,
        identifierId: obs.identifierId,
        ...(obs.productUrl === undefined ? {} : { productUrl: obs.productUrl }),
        ...(obs.fieldName === undefined ? {} : { fieldName: obs.fieldName }),
        ...(obs.externalReferences === undefined
          ? {}
          : { externalReferences: obs.externalReferences }),
      })),
      associations: associations.map((assoc) => ({
        id: assoc.id,
        observationId: assoc.observationId,
        targetId: assoc.targetId,
      })),
    });
  }

  if (name === "query_barcode_observations") {
    const parsed = QueryObservationsInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const result = queryBarcodeObservations(datasetLike, parsed.data);
    return toolText({
      ...result,
      pendingObservationIdsCount: overlaid.pendingObservationIds.size,
    });
  }

  if (name === "get_receipt_association_context") {
    const parsed = ReceiptContextInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const context = buildReceiptAssociationContext(
      datasetLike,
      parsed.data.receiptId,
      {
        includeFullProductAttributes:
          parsed.data.includeFullProductAttributes ?? false,
      },
    );
    if (!context) {
      return toolError(
        `Receipt "${parsed.data.receiptId}" was not found.`,
      );
    }
    return toolText({
      ...context,
      pendingReceipt: overlaid.pendingReceiptIds.has(parsed.data.receiptId),
    });
  }

  if (name === "update_barcode_associations") {
    const parsed = UpdateAssociationsInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    const dedup = await checkIdempotency(ctx, input.idempotencyKey);
    if (dedup) return dedup;

    const receipt = overlaid.source.receipts.find((r) =>
      r.id === input.receiptId
    );
    if (!receipt) {
      return toolError(`Receipt "${input.receiptId}" was not found.`);
    }
    const purchaseLines = overlaid.source.receiptPurchaseLines.filter(
      (line) => line.receiptId === receipt.id,
    );
    const adjustments = overlaid.source.receiptAdjustments.filter(
      (adj) => adj.receiptId === receipt.id,
    );
    const lineTypesById = new Map<
      string,
      "receipt-purchase-line" | "receipt-adjustment"
    >([
      ...purchaseLines.map((l) =>
        [l.id, "receipt-purchase-line" as const] as const
      ),
      ...adjustments.map((a) => [a.id, "receipt-adjustment" as const] as const),
    ]);
    const obsById = new Map(
      overlaid.barcodeObservations
        .filter((o) => o.ownerType === "receipt" && o.ownerId === receipt.id)
        .map((o) => [o.id, o]),
    );
    const identById = new Map(
      overlaid.productIdentifiers.map((i) => [i.id, i]),
    );
    const productById = new Map(overlaid.products.map((p) => [p.id, p]));

    const upserts: BarcodeAssociation[] = [];
    for (const [index, entry] of (input.upserts ?? []).entries()) {
      const obs = obsById.get(entry.observationId);
      if (!obs) {
        return toolError(
          `upserts[${index}].observationId "${entry.observationId}" does not belong to receipt "${receipt.id}".`,
        );
      }
      const targetType = lineTypesById.get(entry.targetId);
      if (!targetType) {
        return toolError(
          `upserts[${index}].targetId "${entry.targetId}" does not belong to receipt "${receipt.id}".`,
        );
      }
      upserts.push(BarcodeAssociationSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "barcode-association",
        id: ctx.randomId("bass"),
        projectId: receipt.projectId,
        receiptId: receipt.id,
        observationId: obs.id,
        targetType,
        targetId: entry.targetId,
        ...(entry.relationshipType === undefined
          ? {}
          : { relationshipType: entry.relationshipType }),
        origin: "mcp",
        verificationStatus: entry.verificationStatus ?? "inferred",
        ...(entry.quantity === undefined ? {} : { quantity: entry.quantity }),
        ...(entry.allocatedAmount === undefined
          ? {}
          : { allocatedAmount: entry.allocatedAmount }),
        ...(entry.allocatedCurrency === undefined
          ? {}
          : { allocatedCurrency: entry.allocatedCurrency }),
        ...(entry.note === undefined ? {} : { note: entry.note }),
        ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
        createdAt: nowIso,
        updatedAt: nowIso,
      }));
    }

    const existingAssocsById = new Map(
      overlaid.barcodeAssociations
        .filter((a) => a.receiptId === receipt.id)
        .map((a) => [a.id, a]),
    );
    for (const removeId of input.removals ?? []) {
      if (!existingAssocsById.has(removeId)) {
        return toolError(
          `Association "${removeId}" was not found on receipt "${receipt.id}".`,
        );
      }
    }

    const reviews = [];
    for (const [index, reviewInput] of (input.reviews ?? []).entries()) {
      const obs = obsById.get(reviewInput.observationId);
      if (!obs) {
        return toolError(
          `reviews[${index}].observationId "${reviewInput.observationId}" does not belong to receipt "${receipt.id}".`,
        );
      }
      const ident = identById.get(obs.identifierId);
      const product = ident?.productId
        ? productById.get(ident.productId)
        : undefined;
      const evidenceHash = computeObservationEvidenceHash({
        receipt,
        purchaseLines,
        adjustments,
        product,
      });
      reviews.push({
        observationId: obs.id,
        review: AssociationReviewSchema.parse({
          status: reviewInput.status,
          reviewedAt: nowIso,
          reviewedBy: reviewInput.reviewedBy ?? "mcp",
          ...(reviewInput.reason === undefined
            ? {}
            : { reason: reviewInput.reason }),
          evidenceHash,
        }),
      });
    }

    if (
      upserts.length === 0 &&
      (input.removals?.length ?? 0) === 0 &&
      reviews.length === 0
    ) {
      return toolError(
        "Provide at least one upsert, removal, or review update.",
      );
    }

    const op = McpInboxOperationSchema.parse({
      opId: ctx.randomId("mcp-op"),
      generation: ctx.snapshot.generation,
      opType: "mutate_barcode_associations",
      createdAt: nowIso,
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      projectId: receipt.projectId,
      receiptId: receipt.id,
      ...(upserts.length > 0 ? { upserts } : {}),
      ...(input.removals?.length ? { removals: input.removals } : {}),
      ...(reviews.length > 0 ? { reviews } : {}),
    });

    await ctx.mcpStore.insertInboxOp({
      opId: op.opId,
      userEmail: ctx.userEmail,
      generation: op.generation,
      opType: op.opType,
      payload: JSON.stringify(op),
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return toolText({
      status: "queued",
      opId: op.opId,
      receiptId: receipt.id,
      upsertCount: upserts.length,
      removalCount: input.removals?.length ?? 0,
      reviewCount: reviews.length,
    });
  }

  if (name === "discover_enrichment_candidates") {
    const parsed = DiscoverEnrichmentInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const result = discoverEnrichmentCandidates(datasetLike, {
      ...parsed.data,
      nowIso,
    });
    return toolText(result);
  }

  if (name === "get_product_metadata") {
    const parsed = GetProductMetadataInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    const requestedFields = input.requestedFields?.length
      ? input.requestedFields.map(normalizeRequestedFieldName)
      : [...DEFAULT_ENRICHMENT_FIELDS];

    const identById = new Map(
      overlaid.productIdentifiers.map((i) => [i.id, i]),
    );
    const productById = new Map(overlaid.products.map((p) => [p.id, p]));

    let resolvedIdentifier: ProductIdentifier | undefined;
    if (input.identifierId) {
      resolvedIdentifier = identById.get(input.identifierId);
    } else if (input.rawValue) {
      const classified = classifyAndNormalizeBarcode({
        rawValue: input.rawValue,
        symbology: input.symbology,
        scope: input.scope,
      });
      resolvedIdentifier = identById.get(classified.id);
    } else if (input.productUrl) {
      const classified = classifyAndNormalizeBarcode({
        rawValue: input.productUrl,
        symbology: input.symbology ?? "url",
        kind: "product_url",
        scope: input.scope,
      });
      resolvedIdentifier = identById.get(classified.id);
    } else if (input.articleNumber) {
      const classified = classifyAndNormalizeBarcode({
        rawValue: input.articleNumber,
        symbology: input.symbology ?? "article_number",
        kind: "article_number",
        scope: input.scope,
      });
      resolvedIdentifier = identById.get(classified.id);
    }

    let resolvedProduct = input.productId
      ? productById.get(input.productId)
      : resolvedIdentifier?.productId
      ? productById.get(resolvedIdentifier.productId)
      : undefined;

    if (!resolvedProduct && !input.productId) {
      if (input.productUrl) {
        const targetUrl =
          normalizeProductUrl(input.productUrl)?.normalizedUrl ??
            input.productUrl.trim();
        resolvedProduct = overlaid.products.find((product) =>
          product.externalReferences?.some((ref) => {
            const valUrl = normalizeProductUrl(ref.value)?.normalizedUrl;
            if (valUrl === targetUrl || ref.value.trim() === targetUrl) {
              return true;
            }
            if (ref.url) {
              const refUrl = normalizeProductUrl(ref.url)?.normalizedUrl;
              return refUrl === targetUrl || ref.url.trim() === targetUrl;
            }
            return false;
          })
        );
      } else if (input.articleNumber) {
        const targetArticle = input.articleNumber.trim();
        const targetScope = input.scope?.trim().toLowerCase();
        resolvedProduct = overlaid.products.find((product) =>
          product.externalReferences?.some((ref) => {
            if (ref.value.trim() !== targetArticle) return false;
            if (targetScope !== undefined && ref.scope !== targetScope) {
              return false;
            }
            return true;
          })
        );
      }
    }

    const linkedIdentifiers = resolvedProduct
      ? overlaid.productIdentifiers.filter((i) =>
        i.productId === resolvedProduct.id
      )
      : resolvedIdentifier
      ? [resolvedIdentifier]
      : [];

    const receiptsById = new Map(
      overlaid.source.receipts.map((r) => [r.id, r]),
    );
    const expensesById = new Map(
      overlaid.source.expenses.map((e) => [e.id, e]),
    );
    const linesById = new Map<string, ReceiptPurchaseLine | ReceiptAdjustment>([
      ...overlaid.source.receiptPurchaseLines.map((l) => [l.id, l] as const),
      ...overlaid.source.receiptAdjustments.map((a) => [a.id, a] as const),
    ]);
    const associationsByObsId = new Map<string, BarcodeAssociation[]>();
    for (const assoc of overlaid.barcodeAssociations) {
      const list = associationsByObsId.get(assoc.observationId) ?? [];
      list.push(assoc);
      associationsByObsId.set(assoc.observationId, list);
    }

    let evaluation;
    if (resolvedIdentifier) {
      const obsForIdent = overlaid.barcodeObservations.filter(
        (o) => o.identifierId === resolvedIdentifier!.id,
      );
      const fingerprint = computePurchaseContextFingerprint({
        observations: obsForIdent,
        receiptsById,
        expensesById,
        linesById,
        associationsByObsId,
      });
      evaluation = evaluateIdentifierEnrichment(
        resolvedIdentifier,
        resolvedProduct,
        requestedFields,
        nowIso,
        fingerprint,
      );
    }

    let purchaseContext;
    if (input.includePurchaseContext && linkedIdentifiers.length > 0) {
      const linkedIds = new Set(linkedIdentifiers.map((i) => i.id));
      const limit = input.purchaseContextLimit ?? 20;
      const obs = overlaid.barcodeObservations
        .filter((o) => linkedIds.has(o.identifierId))
        .slice(0, limit);
      purchaseContext = obs.map((o) => {
        const obsExtras = {
          ...(o.productUrl === undefined ? {} : { productUrl: o.productUrl }),
          ...(o.fieldName === undefined ? {} : { fieldName: o.fieldName }),
          ...(o.externalReferences === undefined
            ? {}
            : { externalReferences: o.externalReferences }),
          ...(o.metadata === undefined ? {} : { metadata: o.metadata }),
        };
        if (o.ownerType === "receipt") {
          const receipt = receiptsById.get(o.ownerId);
          const linkedLines = (associationsByObsId.get(o.id) ?? []).map((a) => {
            const line = linesById.get(a.targetId);
            return line
              ? {
                id: line.id,
                description: line.description,
                amount: "lineTotal" in line ? line.lineTotal : line.amount,
              }
              : undefined;
          }).filter(Boolean);
          return {
            observationId: o.id,
            rawValue: o.rawValue,
            symbology: o.symbology,
            ...obsExtras,
            projectId: o.projectId,
            ownerType: "receipt",
            ownerId: o.ownerId,
            date: receipt?.date,
            merchant: receipt?.merchant,
            currency: receipt?.currency,
            linkedLines,
          };
        }
        const expense = expensesById.get(o.ownerId);
        return {
          observationId: o.id,
          rawValue: o.rawValue,
          symbology: o.symbology,
          ...obsExtras,
          projectId: o.projectId,
          ownerType: "expense",
          ownerId: o.ownerId,
          date: expense?.date,
          merchant: expense?.merchant,
          description: expense?.description,
          amount: expense?.amount,
          currency: expense?.currency,
        };
      });
    }

    return toolText({
      found: Boolean(resolvedIdentifier || resolvedProduct),
      ...(resolvedIdentifier === undefined
        ? {}
        : { identifier: resolvedIdentifier }),
      ...(resolvedProduct === undefined ? {} : { product: resolvedProduct }),
      linkedIdentifiers,
      ...(evaluation === undefined ? {} : { evaluation }),
      ...(purchaseContext === undefined ? {} : { purchaseContext }),
      ...(input.includeConventions
        ? { conventions: BARCODE_ENRICHMENT_CONVENTIONS }
        : {}),
    });
  }

  if (name === "upsert_product_metadata") {
    const parsed = UpsertProductMetadataInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    const dedup = await checkIdempotency(ctx, input.idempotencyKey);
    if (dedup) return dedup;

    const identById = new Map(
      overlaid.productIdentifiers.map((i) => [i.id, i]),
    );
    const productById = new Map(overlaid.products.map((p) => [p.id, p]));
    const obsById = new Map(overlaid.barcodeObservations.map((o) => [o.id, o]));

    const opItems = [];
    const results = [];
    for (const [index, item] of input.items.entries()) {
      const identifiers: ProductIdentifier[] = [];
      const identifierIds: string[] = [];

      for (const identId of item.identifierIds ?? []) {
        if (!identById.has(identId)) {
          return toolError(
            `items[${index}].identifierIds contains unknown identifier "${identId}".`,
          );
        }
        identifierIds.push(identId);
      }
      for (
        const rawInput of [
          ...(item.rawBarcodes ?? []),
          ...(item.identifiers ?? []),
        ]
      ) {
        const resolved = resolveIdentifierFromInput(rawInput);
        identifiers.push(resolved.identifier);
        identifierIds.push(resolved.identifier.id);
      }

      // Resolve target productId: explicit > already linked on an identifier > fresh.
      let productId = item.productId;
      if (!productId) {
        for (const identId of identifierIds) {
          const existingIdent = identById.get(identId);
          if (
            existingIdent?.productId && productById.has(existingIdent.productId)
          ) {
            productId = existingIdent.productId;
            break;
          }
        }
      }
      productId ??= ctx.randomId("prod");

      for (const verification of item.observationVerifications ?? []) {
        if (!obsById.has(verification.observationId)) {
          return toolError(
            `items[${index}].observationVerifications references unknown observation "${verification.observationId}".`,
          );
        }
      }

      const foldedExternalRefs: ProductExternalReference[] = [];
      const allProductUrls = [
        ...(item.productUrl === undefined ? [] : [item.productUrl]),
        ...(item.productUrls ?? []),
      ];
      for (const rawUrl of allProductUrls) {
        const normalized = normalizeProductUrl(rawUrl);
        foldedExternalRefs.push(ProductExternalReferenceSchema.parse({
          kind: "product_url",
          value: normalized?.normalizedUrl ?? rawUrl,
          ...(normalized ? { scope: normalized.hostScope } : {}),
        }));
      }
      for (const art of item.articleNumbers ?? []) {
        const {
          value,
          kind,
          scope,
          fieldName,
          url,
          label,
          metadata,
          ...extra
        } = art;
        foldedExternalRefs.push(ProductExternalReferenceSchema.parse({
          ...extra,
          kind: kind ?? "article_number",
          value,
          ...(scope === undefined ? {} : { scope }),
          ...(fieldName === undefined ? {} : { fieldName }),
          ...(url === undefined ? {} : { url }),
          ...(label === undefined ? {} : { label }),
          ...(metadata === undefined ? {} : { metadata }),
        }));
      }
      const mergedIncomingRefs = mergeExternalReferences(
        foldedExternalRefs,
        item.externalReferences,
      );
      const effectiveManufacturer = item.manufacturer ?? item.maker;

      const patch = {
        ...(item.name === undefined ? {} : { name: item.name }),
        ...(item.standardizedName === undefined
          ? {}
          : { standardizedName: item.standardizedName }),
        ...(item.brand === undefined ? {} : { brand: item.brand }),
        ...(item.variant === undefined ? {} : { variant: item.variant }),
        ...(item.productType === undefined
          ? {}
          : { productType: item.productType }),
        ...(effectiveManufacturer === undefined
          ? {}
          : { manufacturer: effectiveManufacturer }),
        ...(item.modelNumber === undefined
          ? {}
          : { modelNumber: item.modelNumber }),
        ...(item.package === undefined ? {} : { package: item.package }),
        ...(mergedIncomingRefs.length === 0
          ? {}
          : { externalReferences: mergedIncomingRefs }),
        ...(item.attributes === undefined
          ? {}
          : { attributes: item.attributes }),
        ...(item.fieldStatus === undefined
          ? {}
          : { fieldStatus: item.fieldStatus }),
        ...(item.defaultStatus === undefined
          ? {}
          : { defaultStatus: item.defaultStatus }),
        ...(item.defaultManualOverride === undefined
          ? {}
          : { defaultManualOverride: item.defaultManualOverride }),
        ...(item.defaultSources === undefined
          ? {}
          : { defaultSources: item.defaultSources }),
        ...(item.defaultNotes === undefined
          ? {}
          : { defaultNotes: item.defaultNotes }),
      };

      const preview = mergeProductMetadata(
        productById.get(productId),
        productId,
        patch,
        nowIso,
      );

      opItems.push({
        productId,
        ...(identifierIds.length > 0
          ? { identifierIds: [...new Set(identifierIds)] }
          : {}),
        ...(identifiers.length > 0 ? { identifiers } : {}),
        patch,
        ...(item.observationVerifications?.length
          ? {
            observationVerifications: item.observationVerifications.map((
              v,
            ) => ({
              observationId: v.observationId,
              snapshot: VerifiedProductSnapshotSchema.parse({
                confirmedAt: v.confirmedAt ?? nowIso,
                confirmedBy: v.confirmedBy ?? "mcp",
                ...(v.note === undefined ? {} : { note: v.note }),
                ...(v.attributes === undefined
                  ? {}
                  : { attributes: v.attributes }),
              }),
            })),
          }
          : {}),
      });
      results.push({
        productId,
        linkedIdentifierIds: [...new Set(identifierIds)],
        updatedFields: preview.updatedFields,
        preservedFields: preview.preservedFields,
        recordedConflicts: preview.recordedConflicts,
      });
    }

    const op = McpInboxOperationSchema.parse({
      opId: ctx.randomId("mcp-op"),
      generation: ctx.snapshot.generation,
      opType: "upsert_product_metadata",
      createdAt: nowIso,
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      items: opItems,
    });

    await ctx.mcpStore.insertInboxOp({
      opId: op.opId,
      userEmail: ctx.userEmail,
      generation: op.generation,
      opType: op.opType,
      payload: JSON.stringify(op),
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return toolText({
      status: "queued",
      opId: op.opId,
      count: results.length,
      items: results,
    });
  }

  if (name === "record_enrichment_attempt") {
    const parsed = RecordEnrichmentAttemptInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    const dedup = await checkIdempotency(ctx, input.idempotencyKey);
    if (dedup) return dedup;

    const identById = new Map(
      overlaid.productIdentifiers.map((i) => [i.id, i]),
    );
    const receiptsById = new Map(
      overlaid.source.receipts.map((r) => [r.id, r]),
    );
    const expensesById = new Map(
      overlaid.source.expenses.map((e) => [e.id, e]),
    );
    const linesById = new Map<string, ReceiptPurchaseLine | ReceiptAdjustment>([
      ...overlaid.source.receiptPurchaseLines.map((l) => [l.id, l] as const),
      ...overlaid.source.receiptAdjustments.map((a) => [a.id, a] as const),
    ]);
    const associationsByObsId = new Map<string, BarcodeAssociation[]>();
    for (const assoc of overlaid.barcodeAssociations) {
      const list = associationsByObsId.get(assoc.observationId) ?? [];
      list.push(assoc);
      associationsByObsId.set(assoc.observationId, list);
    }

    const opItems = [];
    for (const [index, item] of input.items.entries()) {
      const ident = identById.get(item.identifierId);
      if (!ident) {
        return toolError(
          `items[${index}].identifierId "${item.identifierId}" was not found.`,
        );
      }
      const obsForIdent = overlaid.barcodeObservations.filter(
        (o) => o.identifierId === ident.id,
      );
      const evidenceFingerprint = computePurchaseContextFingerprint({
        observations: obsForIdent,
        receiptsById,
        expensesById,
        linesById,
        associationsByObsId,
      });
      opItems.push({
        identifierId: ident.id,
        attempt: {
          status: item.status,
          ...(item.retryAfter === undefined
            ? {}
            : { retryAfter: item.retryAfter }),
          ...(item.lastOutcomeNote === undefined
            ? {}
            : { lastOutcomeNote: item.lastOutcomeNote }),
          ...(item.researchedFields === undefined ? {} : {
            researchedFields: item.researchedFields.map(
              normalizeRequestedFieldName,
            ),
          }),
          ...(item.notApplicableFields === undefined ? {} : {
            notApplicableFields: item.notApplicableFields.map(
              normalizeRequestedFieldName,
            ),
          }),
          ...(item.sources === undefined ? {} : { sources: item.sources }),
          ...(item.candidates === undefined
            ? {}
            : { candidates: item.candidates }),
          evidenceFingerprint,
        },
      });
    }

    const op = McpInboxOperationSchema.parse({
      opId: ctx.randomId("mcp-op"),
      generation: ctx.snapshot.generation,
      opType: "record_enrichment_attempt",
      createdAt: nowIso,
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      items: opItems,
    });

    await ctx.mcpStore.insertInboxOp({
      opId: op.opId,
      userEmail: ctx.userEmail,
      generation: op.generation,
      opType: op.opType,
      payload: JSON.stringify(op),
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return toolText({
      status: "queued",
      opId: op.opId,
      count: opItems.length,
      identifierIds: opItems.map((i) => i.identifierId),
    });
  }

  if (name === "get_barcode_coverage_summary") {
    const parsed = CoverageSummaryInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const summary = summarizeBarcodeCoverage(datasetLike, {
      ...parsed.data,
      nowIso,
    });
    return toolText({
      ...summary,
      ...(parsed.data.includeConventions
        ? { conventions: BARCODE_ENRICHMENT_CONVENTIONS }
        : {}),
    });
  }

  if (name === "update_barcode_observations") {
    const parsed = UpdateObservationsInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    const dedup = await checkIdempotency(ctx, input.idempotencyKey);
    if (dedup) return dedup;

    const updatesInput = input.updates ?? [];
    const removalsInput = [...new Set(input.removals ?? [])];
    if (updatesInput.length === 0 && removalsInput.length === 0) {
      return toolError("Provide at least one update or removal.");
    }

    const obsById = new Map(overlaid.barcodeObservations.map((o) => [o.id, o]));
    const identById = new Map(
      overlaid.productIdentifiers.map((i) => [i.id, i]),
    );
    const receiptsById = new Map(
      overlaid.source.receipts.map((r) => [r.id, r]),
    );
    const expensesById = new Map(
      overlaid.source.expenses.map((e) => [e.id, e]),
    );

    const identifiersMap = new Map<string, ProductIdentifier>();
    const opUpdates = [];
    const updatedSummaries = [];

    for (const [index, entry] of updatesInput.entries()) {
      const obs = obsById.get(entry.observationId);
      if (!obs) {
        return toolError(
          `updates[${index}].observationId "${entry.observationId}" was not found.`,
        );
      }
      const existingIdent = identById.get(obs.identifierId);
      const ownerMerchant = obs.ownerType === "receipt"
        ? receiptsById.get(obs.ownerId)?.merchant
        : expensesById.get(obs.ownerId)?.merchant;

      const isPrimaryArticleUpdate = entry.articleNumber !== undefined &&
        entry.rawValue === undefined &&
        (entry.kind === "article_number" ||
          existingIdent?.kind === "article_number");
      const nextRawValue = entry.rawValue ??
        (isPrimaryArticleUpdate ? entry.articleNumber : entry.productUrl &&
            typeof entry.productUrl === "string" &&
            (entry.kind === "product_url" ||
              existingIdent?.kind === "product_url")
          ? entry.productUrl
          : undefined);

      const shouldRebuildIdentifier = entry.rawValue !== undefined ||
        entry.symbology !== undefined ||
        entry.kind !== undefined ||
        entry.scope !== undefined ||
        isPrimaryArticleUpdate ||
        (typeof entry.productUrl === "string" &&
          (entry.kind === "product_url" ||
            existingIdent?.kind === "product_url"));

      let nextIdentifierId: string | undefined;
      let nextSymbology = entry.symbology;
      if (shouldRebuildIdentifier) {
        const reclassifyFromOpaque = entry.rawValue !== undefined &&
          existingIdent?.kind === "opaque";
        const effectiveKind = entry.kind ??
          (isPrimaryArticleUpdate
            ? "article_number"
            : reclassifyFromOpaque
            ? undefined
            : existingIdent?.kind);
        const effectiveRaw = nextRawValue ?? obs.rawValue;
        const effectiveSymbology = entry.symbology ?? obs.symbology;
        const effectiveScope = entry.scope ??
          (effectiveKind === "product_url" || reclassifyFromOpaque
            ? undefined
            : existingIdent?.scope);
        const effectiveFieldName = entry.fieldName === null
          ? undefined
          : (entry.fieldName ?? obs.fieldName);
        const effectiveMeta = entry.metadata === null
          ? undefined
          : (entry.metadata ?? obs.metadata);
        const rebuilt = buildProductIdentifier({
          rawValue: effectiveRaw,
          symbology: effectiveSymbology,
          kind: effectiveKind,
          scope: effectiveScope,
          merchant: effectiveKind === "product_url" ? undefined : ownerMerchant,
          ...(effectiveFieldName === undefined
            ? {}
            : { fieldName: effectiveFieldName }),
          ...(effectiveMeta === undefined ? {} : { metadata: effectiveMeta }),
        });
        identifiersMap.set(rebuilt.id, rebuilt);
        nextIdentifierId = rebuilt.id;
        if (nextSymbology === undefined && effectiveKind === "product_url") {
          nextSymbology = obs.symbology === "unknown" ? "url" : obs.symbology;
        }
      }

      // If articleNumber was supplied alongside a non-article primary code, fold it into externalReferences.
      let nextExternalRefs = entry.externalReferences;
      if (entry.articleNumber !== undefined && !isPrimaryArticleUpdate) {
        const nextUrl = entry.productUrl === null
          ? undefined
          : (entry.productUrl ?? obs.productUrl);
        const refScope = entry.scope ??
          (ownerMerchant
            ? normalizeScope(undefined, ownerMerchant)
            : undefined);
        const refFieldName = entry.fieldName === null
          ? undefined
          : (entry.fieldName ?? obs.fieldName);
        const foldedRef = ProductExternalReferenceSchema.parse({
          kind: "article_number",
          value: entry.articleNumber,
          ...(refScope === undefined ? {} : { scope: refScope }),
          ...(refFieldName === undefined ? {} : { fieldName: refFieldName }),
          ...(nextUrl === undefined ? {} : { url: nextUrl }),
        });
        const baseRefs = entry.externalReferences === null
          ? []
          : (entry.externalReferences ?? obs.externalReferences ?? []);
        nextExternalRefs = mergeExternalReferences(baseRefs, [foldedRef]).slice(
          0,
          MAX_OBSERVATION_EXTERNAL_REFERENCES,
        );
      }

      const updatePayload = {
        observationId: obs.id,
        ...(nextRawValue === undefined ? {} : { rawValue: nextRawValue }),
        ...(nextSymbology === undefined ? {} : { symbology: nextSymbology }),
        ...(nextIdentifierId === undefined
          ? {}
          : { identifierId: nextIdentifierId }),
        ...(entry.productUrl === undefined
          ? {}
          : { productUrl: entry.productUrl }),
        ...(entry.fieldName === undefined
          ? {}
          : { fieldName: entry.fieldName }),
        ...(nextExternalRefs === undefined
          ? {}
          : { externalReferences: nextExternalRefs }),
        ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
        ...(entry.note === undefined ? {} : { note: entry.note }),
        ...(entry.clearVerifiedProductSnapshot === undefined ? {} : {
          clearVerifiedProductSnapshot: entry.clearVerifiedProductSnapshot,
        }),
        ...(entry.clearAssociationReview === undefined
          ? {}
          : { clearAssociationReview: entry.clearAssociationReview }),
      };
      opUpdates.push(updatePayload);
      updatedSummaries.push({
        observationId: obs.id,
        rawValue: nextRawValue ?? obs.rawValue,
        symbology: nextSymbology ?? obs.symbology,
        identifierId: nextIdentifierId ?? obs.identifierId,
      });
    }

    for (const obsId of removalsInput) {
      if (!obsById.has(obsId)) {
        return toolError(`Observation "${obsId}" was not found.`);
      }
    }
    const removalSet = new Set(removalsInput);
    const cascadedAssociationCount = overlaid.barcodeAssociations.filter((a) =>
      removalSet.has(a.observationId)
    ).length;

    const op = McpInboxOperationSchema.parse({
      opId: ctx.randomId("mcp-op"),
      generation: ctx.snapshot.generation,
      opType: "mutate_barcode_observations",
      createdAt: nowIso,
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      ...(identifiersMap.size > 0
        ? { identifiers: [...identifiersMap.values()] }
        : {}),
      ...(opUpdates.length > 0 ? { updates: opUpdates } : {}),
      ...(removalsInput.length > 0 ? { removals: removalsInput } : {}),
    });

    await ctx.mcpStore.insertInboxOp({
      opId: op.opId,
      userEmail: ctx.userEmail,
      generation: op.generation,
      opType: op.opType,
      payload: JSON.stringify(op),
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return toolText({
      status: "queued",
      opId: op.opId,
      updateCount: opUpdates.length,
      removalCount: removalsInput.length,
      cascadedAssociationCount,
      updatedObservations: updatedSummaries,
    });
  }

  if (name === "calibrate_product_catalog") {
    const parsed = CalibrateProductCatalogInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    const dedup = await checkIdempotency(ctx, input.idempotencyKey);
    if (dedup) return dedup;

    const identifierUpdates = input.identifierUpdates ?? [];
    const mergeProducts = input.mergeProducts ?? [];
    const productCalibrations = input.productCalibrations ?? [];
    const deleteProductIds = [...new Set(input.deleteProductIds ?? [])];

    if (
      identifierUpdates.length === 0 &&
      mergeProducts.length === 0 &&
      productCalibrations.length === 0 &&
      deleteProductIds.length === 0
    ) {
      return toolError(
        "Provide at least one identifierUpdates, mergeProducts, productCalibrations, or deleteProductIds entry.",
      );
    }

    const productIds = new Set(overlaid.products.map((p) => p.id));
    const productById = new Map(overlaid.products.map((p) => [p.id, p]));
    const identLinkById = new Map(
      overlaid.productIdentifiers.map((i) => [i.id, i.productId]),
    );

    // 1. Validate identifierUpdates and simulate productId links.
    for (const [index, update] of identifierUpdates.entries()) {
      if (!identLinkById.has(update.identifierId)) {
        return toolError(
          `identifierUpdates[${index}].identifierId "${update.identifierId}" was not found.`,
        );
      }
      if (
        typeof update.productId === "string" &&
        !productIds.has(update.productId)
      ) {
        return toolError(
          `identifierUpdates[${index}].productId "${update.productId}" was not found.`,
        );
      }
      if (update.productId === null) {
        identLinkById.set(update.identifierId, undefined);
      } else if (typeof update.productId === "string") {
        identLinkById.set(update.identifierId, update.productId);
      }
    }

    // 2. Validate mergeProducts and simulate repointing + source removal.
    const mergedSummaries = [];
    for (const [index, merge] of mergeProducts.entries()) {
      if (merge.sourceProductId === merge.targetProductId) {
        return toolError(
          `mergeProducts[${index}] cannot merge product "${merge.sourceProductId}" into itself.`,
        );
      }
      if (!productIds.has(merge.sourceProductId)) {
        return toolError(
          `mergeProducts[${index}].sourceProductId "${merge.sourceProductId}" was not found.`,
        );
      }
      if (!productIds.has(merge.targetProductId)) {
        return toolError(
          `mergeProducts[${index}].targetProductId "${merge.targetProductId}" was not found.`,
        );
      }
      let repointedCount = 0;
      for (const [identId, linkedProductId] of identLinkById.entries()) {
        if (linkedProductId === merge.sourceProductId) {
          identLinkById.set(identId, merge.targetProductId);
          repointedCount += 1;
        }
      }
      productIds.delete(merge.sourceProductId);
      mergedSummaries.push({
        sourceProductId: merge.sourceProductId,
        targetProductId: merge.targetProductId,
        repointedIdentifierCount: repointedCount,
      });
    }

    // 3. Validate productCalibrations and compute preview summaries.
    const calibrationPreviews = [];
    for (const [index, cal] of productCalibrations.entries()) {
      if (!productIds.has(cal.productId)) {
        return toolError(
          `productCalibrations[${index}].productId "${cal.productId}" was not found.`,
        );
      }
      const existingProduct = productById.get(cal.productId)!;
      const preview = calibrateProductMetadata(existingProduct, cal, nowIso);
      calibrationPreviews.push({
        productId: cal.productId,
        clearedFields: preview.clearedFields,
        skippedManualOverrides: preview.skippedManualOverrides,
        removedAttributes: preview.removedAttributes,
        removedExternalReferences: preview.removedExternalReferences,
        clearedConflicts: preview.clearedConflicts,
      });
    }

    // 4. Validate deleteProductIds against simulated remaining links.
    for (const productId of deleteProductIds) {
      if (!productIds.has(productId)) {
        return toolError(`Product "${productId}" was not found.`);
      }
      const stillReferencedBy = [...identLinkById.entries()]
        .filter(([, linked]) => linked === productId)
        .map(([identId]) => identId);
      if (stillReferencedBy.length > 0) {
        return toolError(
          `Cannot delete product "${productId}" while still referenced by identifier(s): ${
            stillReferencedBy.join(", ")
          }. Unlink or merge them first.`,
        );
      }
    }

    const op = McpInboxOperationSchema.parse({
      opId: ctx.randomId("mcp-op"),
      generation: ctx.snapshot.generation,
      opType: "calibrate_product_catalog",
      createdAt: nowIso,
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      ...(identifierUpdates.length > 0 ? { identifierUpdates } : {}),
      ...(mergeProducts.length > 0 ? { mergeProducts } : {}),
      ...(productCalibrations.length > 0 ? { productCalibrations } : {}),
      ...(deleteProductIds.length > 0 ? { deleteProductIds } : {}),
    });

    await ctx.mcpStore.insertInboxOp({
      opId: op.opId,
      userEmail: ctx.userEmail,
      generation: op.generation,
      opType: op.opType,
      payload: JSON.stringify(op),
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: nowIso,
      createdAtMs: nowMs,
    });

    return toolText({
      status: "queued",
      opId: op.opId,
      identifierUpdateCount: identifierUpdates.length,
      mergedProducts: mergedSummaries,
      productCalibrations: calibrationPreviews,
      deletedProductIds: deleteProductIds,
    });
  }

  return toolError(`Unknown barcode tool "${name}".`);
}
