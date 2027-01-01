import { reuseReceiptArticles } from "../src/domain/barcodes/receipt-reuse.ts";
import { z } from "zod";
import {
  classifyAndNormalizeBarcode,
  matchesBarcodeQuery,
} from "../src/domain/barcodes/index.ts";
import {
  type McpInboxOperation,
  McpInboxOperationSchema,
  overlayInboxOnSnapshot,
} from "../src/domain/mcp/index.ts";
import {
  moneyCompare,
  moneySubtract,
  moneySum,
} from "../src/domain/money/index.ts";
import {
  type ExpenseListItem,
  type ExpensePeriod,
  queryExpenses,
  summarizeTotals,
} from "../src/domain/queries/index.ts";
import { receiptLinePrefix } from "../src/domain/receipt/line-order.ts";
import { ensureOutflowSign } from "../src/domain/receipt/arithmetic.ts";
import {
  AssociationReviewSchema,
  type BarcodeAssociation,
  BarcodeAssociationRelationshipSchema,
  BarcodeAssociationSchema,
  type BarcodeObservation,
  BarcodeRawValueSchema,
  CalendarDateSchema,
  CanonicalDecimalSchema,
  CurrencyCodeSchema,
  CURRENT_SCHEMA_VERSION,
  ExpenseSchema,
  KNOWN_ASSOCIATION_RELATIONSHIPS,
  NonEmptyTextSchema,
  type Product,
  type ProductIdentifier,
  type ReceiptAdjustment,
  type ReceiptPurchaseLine,
  StableIdSchema,
  TimeOfDaySchema,
  UNCATEGORIZED_CATEGORY_ID,
} from "../src/domain/schema/index.ts";
import {
  BaseObservationInputZodFields,
  executeMcpBarcodeTool,
  isBarcodeMcpTool,
  MCP_BARCODE_TOOLS,
  OBSERVATION_JSON_PROPERTIES,
  refineObservationHasIdentifier,
  resolveIdentifierFromInput,
  resolveObservationInput,
} from "./mcp-barcode-tools.ts";
import {
  ENTRY_CONTEXT_TOOL,
  EntryContextInput,
  expenseDateHints,
  getEntryContext,
} from "./mcp-entry-context.ts";
import { EntryDecimal } from "./mcp-entry-values.ts";
import type { McpDriveState } from "./mcp-drive.ts";
import type { McpInboxRow, McpStore } from "./mcp-store.ts";

export type McpToolDefinition = {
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

const RELATIONSHIP_DESCRIPTION =
  `Optional lower_snake_case relationship token. Known values: ${
    KNOWN_ASSOCIATION_RELATIONSHIPS.join(", ")
  }. Custom future tokens are accepted and preserved.`;

const PENDING_OP_TYPE_ENUM = [
  "add_expense",
  "add_receipt",
  "add_barcode_observations",
  "mutate_barcode_associations",
  "upsert_product_metadata",
  "record_enrichment_attempt",
  "mutate_barcode_observations",
  "calibrate_product_catalog",
];

function barcodesInputDescription(description: string) {
  return {
    type: "array",
    description,
    maxItems: 200,
    items: { type: "string", minLength: 1, maxLength: 2048 },
  };
}

export const MCP_TOOLS = [
  {
    name: "list_projects",
    description:
      "List bookkeeping projects (life/travel contexts) and their default currencies. For new entries prefer get_entry_context, which includes active IDs and personal patterns in one read.",
    inputSchema: {
      type: "object",
      properties: {
        includeArchived: {
          type: "boolean",
          description: "Include archived projects (default false).",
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
    name: "list_categories",
    description:
      "List the owner's global expense categories (including descriptions that help classify items). For new entries get_entry_context already includes the active categories.",
    inputSchema: {
      type: "object",
      properties: {
        includeArchived: {
          type: "boolean",
          description: "Include archived categories (default false).",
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
  ENTRY_CONTEXT_TOOL,
  {
    name: "query_expenses",
    description:
      "Query expenses and receipt lines within a project (including pending AI entries not yet synced to the app). Amounts are negative for outflows/purchases and positive for refunds/discounts/inflows. Barcode filters never duplicate rows or split financial amounts.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Stable project ID." },
        period: {
          type: "object",
          description:
            "Optional calendar period filter: { kind: 'day', date: 'YYYY-MM-DD' }, { kind: 'month', year: 2026, month: 12 }, or { kind: 'year', year: 2026 }.",
          properties: {
            kind: { type: "string", enum: ["day", "month", "year"] },
            date: { type: "string" },
            year: { type: "integer" },
            month: { type: "integer" },
          },
          required: ["kind"],
          additionalProperties: false,
        },
        categoryId: { type: "string", description: "Filter by category ID." },
        currency: {
          type: "string",
          description:
            "Filter by 3-letter uppercase ISO currency code (e.g. SEK).",
        },
        search: {
          type: "string",
          description:
            "Case-insensitive substring match on merchant/description.",
        },
        barcode: {
          type: "string",
          description:
            "Match barcode raw value, equivalent global GTIN, canonicalized product URL, or retailer/article number (including externalReferences on observations). Receipt-level matches return distinct rows without splitting amounts.",
        },
        identifierId: {
          type: "string",
          description: "Filter by normalized ProductIdentifier ID.",
        },
        productId: {
          type: "string",
          description: "Filter by shared Product ID across linked identifiers.",
        },
        includeBarcodes: {
          type: "boolean",
          description:
            "Include barcode observations and association metadata per row (default false).",
        },
        includeProductMetadata: {
          type: "boolean",
          description:
            "Include lightweight enriched product summaries for matched observations (default false).",
        },
        minAmount: {
          type: "string",
          description: "Minimum signed decimal amount (inclusive).",
        },
        maxAmount: {
          type: "string",
          description: "Maximum signed decimal amount (inclusive).",
        },
        sort: { type: "string", enum: ["newest", "oldest"] },
        limit: {
          type: "integer",
          description: "Maximum items to return (default 50, max 200).",
        },
        offset: {
          type: "integer",
          description: "Offset for pagination (default 0).",
        },
      },
      required: ["projectId"],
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
    name: "spending_summary",
    description:
      "Get currency totals (outflow, moneyBack, net) and category breakdown for a project and optional period/filters (includes pending AI entries).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Stable project ID." },
        period: {
          type: "object",
          description:
            "Optional calendar period filter: { kind: 'day', date: 'YYYY-MM-DD' }, { kind: 'month', year: 2026, month: 12 }, or { kind: 'year', year: 2026 }.",
          properties: {
            kind: { type: "string", enum: ["day", "month", "year"] },
            date: { type: "string" },
            year: { type: "integer" },
            month: { type: "integer" },
          },
          required: ["kind"],
          additionalProperties: false,
        },
        categoryId: { type: "string" },
        currency: { type: "string" },
        search: { type: "string" },
      },
      required: ["projectId"],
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
    name: "list_pending_entries",
    description:
      "List pending AI operations currently waiting in the inbox (expenses, receipts, barcode observations, associations, product metadata updates, and enrichment attempts) before the owner opens the app to sync them.",
    inputSchema: {
      type: "object",
      properties: {
        opTypes: {
          type: "array",
          items: { type: "string", enum: PENDING_OP_TYPE_ENUM },
        },
        limit: { type: "integer", minimum: 1, maximum: 200 },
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
    name: "add_expense",
    description:
      "Use get_entry_context for IDs and missing details. Default to the full verified merchant name and describe each dish or product by type and name. Keep explicit or uncertain wording. Use one expense for a restaurant total without item prices. Queue a standalone expense into the inbox (synced automatically when the owner opens the app). Use negative decimal strings for purchases/outflows (e.g. '-45.5') and positive decimal strings for refunds/inflows (e.g. '25'). Optionally attach barcode observations preserving leading zeros.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Active project ID." },
        categoryId: {
          type: "string",
          description:
            "Active category ID (defaults to category-uncategorized if omitted).",
        },
        date: { type: "string", description: "Calendar date (YYYY-MM-DD)." },
        time: {
          type: "string",
          description:
            "Local time (HH:mm or HH:mm:ss) when supplied. Use the clock only for a purchase made now on the local calendar date. Otherwise omit.",
        },
        amount: {
          type: "string",
          description:
            "Signed non-zero decimal string. Outflows are negative (e.g. '-120.5'), refunds/inflows are positive (e.g. '50').",
        },
        currency: {
          type: "string",
          description:
            "3-letter uppercase currency code (defaults to the project's default currency).",
        },
        merchant: {
          type: "string",
          description: "Optional merchant/shop (include branch when known).",
        },
        description: {
          type: "string",
          description: "Optional expense description.",
        },
        barcodes: barcodesInputDescription(
          "Shorthand barcode, product URL, or article reference strings for this expense (leading zeros preserved). Creates observations owned by the expense.",
        ),
        barcodeObservations: {
          type: "array",
          maxItems: 100,
          description:
            "Structured observations supporting barcodes (rawValue), product URLs (productUrl), Swedish/retailer article numbers (articleNumber + fieldName), externalReferences, and extensible metadata.",
          items: {
            type: "object",
            properties: {
              ...OBSERVATION_JSON_PROPERTIES,
            },
            additionalProperties: false,
          },
        },
        idempotencyKey: {
          type: "string",
          description:
            "Optional unique key to prevent duplicate logging on retry.",
        },
      },
      required: ["projectId", "date", "amount"],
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
    name: "add_receipt",
    description:
      "Log a photographed or itemized receipt in one write after get_entry_context(receipt). Use printed date/time, labels and line totals. Keep quantities and unit prices. Separate discounts/refunds (+) and charges/deposits (-). Include the printed final total. A needs_review result means nothing was queued. Recheck the photo before asking the owner. Never add a balancing line.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Active project ID." },
        date: { type: "string", description: "Calendar date (YYYY-MM-DD)." },
        time: {
          type: "string",
          description:
            "Printed or user-supplied local time (HH:mm or HH:mm:ss). Omit when unknown.",
        },
        merchant: {
          type: "string",
          description: "Optional merchant/shop (include branch when known).",
        },
        currency: {
          type: "string",
          description:
            "3-letter uppercase currency code (defaults to project default currency).",
        },
        printedTotal: {
          type: "string",
          description:
            "Final amount actually paid, including discounts and charges. Use the printed total whenever visible so DIBWYL can check the math. If missing, defaults to the sum of all lines.",
        },
        confirmMismatch: {
          type: "boolean",
          description:
            "Only after a needs_review result AND the owner explicitly agrees to keep that exact difference. Never set on the first attempt.",
        },
        barcodes: barcodesInputDescription(
          "Shorthand unassigned receipt-level barcode, product URL, or article reference strings. Leading zeros are preserved.",
        ),
        barcodeObservations: {
          type: "array",
          maxItems: 200,
          description:
            "Structured receipt-level observations (barcodes, productUrl, articleNumber, fieldName, externalReferences, metadata) with optional 0-based purchaseLineIndexes/adjustmentIndexes references for atomic associations.",
          items: {
            type: "object",
            properties: {
              ...OBSERVATION_JSON_PROPERTIES,
              purchaseLineIndexes: {
                type: "array",
                maxItems: 50,
                items: { type: "integer", minimum: 0 },
              },
              adjustmentIndexes: {
                type: "array",
                maxItems: 50,
                items: { type: "integer", minimum: 0 },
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
        purchaseLines: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              description: {
                type: "string",
                minLength: 1,
                description:
                  "Keep printed article labels and numbers, sizes and variants verbatim. Verified scoped catalog matches and exact verified repeat purchases can be linked automatically. Never invent a scan or request repeat scans for known items.",
              },
              categoryId: { type: "string" },
              quantity: { type: "string" },
              unitPrice: { type: "string" },
              barcodes: barcodesInputDescription(
                "Shorthand barcode strings linked to this line (stored as receipt-owned observations with an association to this line).",
              ),
              lineTotal: {
                type: "string",
                description:
                  "Use the printed line total, even if quantity times unit price rounds differently. Purchase outflow sign applied automatically.",
              },
            },
            required: ["description", "lineTotal"],
            additionalProperties: false,
          },
        },
        adjustments: {
          type: "array",
          items: {
            type: "object",
            properties: {
              description: { type: "string", minLength: 1 },
              categoryId: { type: "string" },
              amount: {
                type: "string",
                description:
                  "Signed decimal string: positive for discounts/refunds/bottle returns, negative for bottle-deposit charges/fees.",
              },
              purchaseLineIndex: {
                type: "integer",
                minimum: 0,
                description:
                  "0-based index for a discount or charge on one specific item. Inherits that line's category unless explicitly overridden.",
              },
            },
            required: ["description", "amount"],
            additionalProperties: false,
          },
        },
        idempotencyKey: {
          type: "string",
          description:
            "Optional unique key to prevent duplicate logging on retry.",
        },
      },
      required: ["projectId", "date", "purchaseLines"],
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
    name: "cancel_pending_entry",
    description:
      "Remove a pending AI operation from the inbox before the owner opens the app to sync it. Cannot modify entries already synced into the main ledger.",
    inputSchema: {
      type: "object",
      properties: {
        opId: {
          type: "string",
          description:
            "Pending operation ID (from list_pending_entries or write tools).",
        },
      },
      required: ["opId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ...MCP_BARCODE_TOOLS,
] as const satisfies readonly McpToolDefinition[];

export type McpToolContext = {
  readonly clientTimeZone?: string;
  readonly userEmail: string;
  readonly getDriveState: () => Promise<McpDriveState>;
  readonly mcpStore: McpStore;
  readonly now: () => Date;
  readonly randomId: (prefix: string) => string;
};

export type McpToolCallResult = {
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: boolean;
};

function toolText(payload: Record<string, unknown>): McpToolCallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function toolError(message: string): McpToolCallResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

const PeriodInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("day"),
    date: CalendarDateSchema,
  }).strict(),
  z.object({
    kind: z.literal("month"),
    year: z.number().int().min(1900).max(9999),
    month: z.number().int().min(1).max(12),
  }).strict(),
  z.object({
    kind: z.literal("year"),
    year: z.number().int().min(1900).max(9999),
  }).strict(),
]);

const ListFlagSchema = z.object({
  includeArchived: z.boolean().optional(),
}).strict();

const ListPendingInputSchema = z.object({
  opTypes: z.array(
    z.enum([
      "add_expense",
      "add_receipt",
      "add_barcode_observations",
      "mutate_barcode_associations",
      "upsert_product_metadata",
      "record_enrichment_attempt",
      "mutate_barcode_observations",
      "calibrate_product_catalog",
    ]),
  ).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
}).strict();

const QueryExpensesInputSchema = z.object({
  projectId: StableIdSchema,
  period: PeriodInputSchema.optional(),
  categoryId: StableIdSchema.optional(),
  currency: CurrencyCodeSchema.optional(),
  search: z.string().max(200).optional(),
  barcode: BarcodeRawValueSchema.optional(),
  identifierId: StableIdSchema.optional(),
  productId: StableIdSchema.optional(),
  includeBarcodes: z.boolean().optional(),
  includeProductMetadata: z.boolean().optional(),
  minAmount: CanonicalDecimalSchema.optional(),
  maxAmount: CanonicalDecimalSchema.optional(),
  sort: z.enum(["newest", "oldest"]).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
}).strict();

const SpendingSummaryInputSchema = z.object({
  projectId: StableIdSchema,
  period: PeriodInputSchema.optional(),
  categoryId: StableIdSchema.optional(),
  currency: CurrencyCodeSchema.optional(),
  search: z.string().max(200).optional(),
}).strict();

const ExpenseBarcodeObservationInputSchema = z.object({
  ...BaseObservationInputZodFields,
}).strict().superRefine(refineObservationHasIdentifier);

const ReceiptBarcodeObservationInputSchema = z.object({
  ...BaseObservationInputZodFields,
  purchaseLineIndexes: z.array(z.number().int().min(0)).max(50).optional(),
  adjustmentIndexes: z.array(z.number().int().min(0)).max(50).optional(),
  relationshipType: BarcodeAssociationRelationshipSchema.optional(),
  quantity: CanonicalDecimalSchema.optional(),
  allocatedAmount: CanonicalDecimalSchema.optional(),
  allocatedCurrency: CurrencyCodeSchema.optional(),
}).strict().superRefine(refineObservationHasIdentifier);

const AddExpenseInputSchema = z.object({
  projectId: StableIdSchema,
  categoryId: StableIdSchema.optional(),
  date: CalendarDateSchema,
  time: TimeOfDaySchema.optional(),
  amount: EntryDecimal,
  currency: CurrencyCodeSchema.optional(),
  merchant: NonEmptyTextSchema.optional(),
  description: z.string().trim().max(500).optional(),
  barcodes: z.array(BarcodeRawValueSchema).max(100).optional(),
  barcodeObservations: z.array(ExpenseBarcodeObservationInputSchema).max(100)
    .optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

const AddReceiptInputSchema = z.object({
  projectId: StableIdSchema,
  date: CalendarDateSchema,
  time: TimeOfDaySchema.optional(),
  merchant: NonEmptyTextSchema.optional(),
  currency: CurrencyCodeSchema.optional(),
  printedTotal: EntryDecimal.optional(),
  confirmMismatch: z.boolean().optional(),
  barcodes: z.array(BarcodeRawValueSchema).max(100).optional(),
  barcodeObservations: z.array(ReceiptBarcodeObservationInputSchema).max(200)
    .optional(),
  purchaseLines: z.array(
    z.object({
      description: NonEmptyTextSchema,
      categoryId: StableIdSchema.optional(),
      quantity: EntryDecimal.optional(),
      unitPrice: EntryDecimal.optional(),
      lineTotal: EntryDecimal,
      barcodes: z.array(BarcodeRawValueSchema).max(50).optional(),
    }).strict(),
  ).min(1).max(200),
  adjustments: z.array(
    z.object({
      description: NonEmptyTextSchema,
      categoryId: StableIdSchema.optional(),
      amount: EntryDecimal,
      purchaseLineIndex: z.number().int().min(0).optional(),
    }).strict(),
  ).max(100).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

const CancelPendingSchema = z.object({
  opId: StableIdSchema,
}).strict();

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

function summarizePendingOp(op: McpInboxOperation) {
  if (op.opType === "add_expense") {
    return {
      opId: op.opId,
      opType: op.opType,
      generation: op.generation,
      createdAt: op.createdAt,
      recordId: op.expense.id,
      projectId: op.expense.projectId,
      categoryId: op.expense.categoryId,
      date: op.expense.date,
      time: op.expense.time,
      merchant: op.expense.merchant,
      description: op.expense.description,
      amount: op.expense.amount,
      currency: op.expense.currency,
      observationCount: op.observations?.length ?? 0,
      ...(op.observations?.length
        ? {
          observations: op.observations.map((obs) => ({
            id: obs.id,
            rawValue: obs.rawValue,
            symbology: obs.symbology,
            identifierId: obs.identifierId,
          })),
        }
        : {}),
    };
  }
  if (op.opType === "add_receipt") {
    const total = moneySum([
      ...op.purchaseLines.map((line) => line.lineTotal),
      ...op.adjustments.map((adj) => adj.amount),
    ]);
    return {
      opId: op.opId,
      opType: op.opType,
      generation: op.generation,
      createdAt: op.createdAt,
      recordId: op.receipt.id,
      projectId: op.receipt.projectId,
      date: op.receipt.date,
      time: op.receipt.time,
      merchant: op.receipt.merchant,
      currency: op.receipt.currency,
      printedTotal: op.receipt.printedTotal,
      linesTotal: total,
      purchaseLineCount: op.purchaseLines.length,
      adjustmentCount: op.adjustments.length,
      observationCount: op.observations?.length ?? 0,
      associationCount: op.associations?.length ?? 0,
    };
  }
  if (op.opType === "add_barcode_observations") {
    return {
      opId: op.opId,
      opType: op.opType,
      generation: op.generation,
      createdAt: op.createdAt,
      projectId: op.projectId,
      ownerType: op.ownerType,
      ownerId: op.ownerId,
      observationCount: op.observations.length,
      associationCount: op.associations?.length ?? 0,
    };
  }
  if (op.opType === "mutate_barcode_associations") {
    return {
      opId: op.opId,
      opType: op.opType,
      generation: op.generation,
      createdAt: op.createdAt,
      projectId: op.projectId,
      receiptId: op.receiptId,
      upsertCount: op.upserts?.length ?? 0,
      removalCount: op.removals?.length ?? 0,
      reviewCount: op.reviews?.length ?? 0,
    };
  }
  if (op.opType === "upsert_product_metadata") {
    return {
      opId: op.opId,
      opType: op.opType,
      generation: op.generation,
      createdAt: op.createdAt,
      itemCount: op.items.length,
      productIds: op.items.map((item) => item.productId),
    };
  }
  if (op.opType === "mutate_barcode_observations") {
    return {
      opId: op.opId,
      opType: op.opType,
      generation: op.generation,
      createdAt: op.createdAt,
      updateCount: op.updates?.length ?? 0,
      removalCount: op.removals?.length ?? 0,
    };
  }
  if (op.opType === "calibrate_product_catalog") {
    return {
      opId: op.opId,
      opType: op.opType,
      generation: op.generation,
      createdAt: op.createdAt,
      identifierUpdateCount: op.identifierUpdates?.length ?? 0,
      mergeCount: op.mergeProducts?.length ?? 0,
      productCalibrationCount: op.productCalibrations?.length ?? 0,
      deleteProductCount: op.deleteProductIds?.length ?? 0,
    };
  }
  return {
    opId: op.opId,
    opType: op.opType,
    generation: op.generation,
    createdAt: op.createdAt,
    itemCount: op.items.length,
    identifierIds: op.items.map((item) => item.identifierId),
  };
}

function formatZodError(error: z.ZodError): string {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  }).join("; ");
}

async function requireSnapshot(ctx: McpToolContext) {
  const drive = await ctx.getDriveState();
  if (drive.status === "retired") {
    return {
      ok: false as const,
      result: toolError(
        "This dataset has been retired by Delete Everywhere. Open the app to start fresh before using AI tools.",
      ),
    };
  }
  if (drive.status === "missing") {
    return {
      ok: false as const,
      result: toolError(
        "No Drive MCP snapshot exists yet. Open the app, go to Settings -> AI assistant (MCP), and run Sync now to publish your projects and categories.",
      ),
    };
  }
  if (drive.status === "error") {
    return { ok: false as const, result: toolError(drive.message) };
  }
  return { ok: true as const, snapshot: drive.snapshot };
}

function normalizeReceiptPrintedTotal(
  printedTotal: string,
  linesSum: string,
): string {
  const linesDir = moneyCompare(linesSum, "0");
  const printedDir = moneyCompare(printedTotal, "0");
  if (linesDir === 0 || printedDir === 0 || linesDir === printedDir) {
    return printedTotal;
  }
  return moneySubtract("0", printedTotal);
}

const DUPLICATE_WINDOW_MS = 5 * 60 * 1000;

function expenseDuplicateMatch(
  existing: McpInboxOperation,
  candidate: {
    readonly projectId: string;
    readonly categoryId: string;
    readonly date: string;
    readonly time?: string;
    readonly amount: string;
    readonly currency: string;
    readonly merchant?: string;
    readonly description: string;
    readonly identifierIds: readonly string[];
  },
): boolean {
  if (existing.opType !== "add_expense") return false;
  const e = existing.expense;
  const existingIdentifierIds = [
    ...new Set((existing.observations ?? []).map((obs) => obs.identifierId)),
  ].sort();
  return e.projectId === candidate.projectId &&
    e.categoryId === candidate.categoryId &&
    e.date === candidate.date &&
    e.time === candidate.time &&
    e.amount === candidate.amount &&
    e.currency === candidate.currency &&
    e.merchant === candidate.merchant &&
    e.description === candidate.description &&
    existingIdentifierIds.length === candidate.identifierIds.length &&
    existingIdentifierIds.every((id, idx) =>
      id === candidate.identifierIds[idx]
    );
}

function summarizeProductLightweight(product: Product) {
  return {
    id: product.id,
    ...(product.name === undefined ? {} : { name: product.name }),
    ...(product.standardizedName === undefined
      ? {}
      : { standardizedName: product.standardizedName }),
    ...(product.brand === undefined ? {} : { brand: product.brand }),
    ...(product.variant === undefined ? {} : { variant: product.variant }),
    ...(product.productType === undefined
      ? {}
      : { productType: product.productType }),
    ...(product.manufacturer === undefined
      ? {}
      : { manufacturer: product.manufacturer }),
    ...(product.package === undefined ? {} : { package: product.package }),
  };
}

export async function executeMcpTool(
  name: string,
  rawArgs: unknown,
  ctx: McpToolContext,
): Promise<McpToolCallResult> {
  const args = rawArgs === undefined ? {} : rawArgs;

  if (name === "list_pending_entries" || name === "cancel_pending_entry") {
    const drive = await ctx.getDriveState();
    if (drive.status === "error") return toolError(drive.message);
    if (drive.status === "retired") {
      return toolError("This dataset has been retired by Delete Everywhere.");
    }
  }

  if (name === "list_pending_entries") {
    const parsed = ListPendingInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const rows = await ctx.mcpStore.listInbox(ctx.userEmail, 1000);
    const ops = parseStoredInboxOperations(rows);
    const filtered = parsed.data.opTypes?.length
      ? ops.filter((op) => parsed.data.opTypes!.includes(op.opType))
      : ops;
    const limit = parsed.data.limit ?? 50;
    const offset = parsed.data.offset ?? 0;
    const page = filtered.slice(offset, offset + limit);
    return toolText({
      count: filtered.length,
      offset,
      limit,
      hasMore: offset + limit < filtered.length,
      entries: page.map(summarizePendingOp),
    });
  }

  if (name === "cancel_pending_entry") {
    const parsed = CancelPendingSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const deleted = await ctx.mcpStore.deleteInboxOp(
      ctx.userEmail,
      parsed.data.opId,
    );
    if (!deleted) {
      return toolError(
        `Pending entry "${parsed.data.opId}" was not found. It may already have been synced to the app or cancelled.`,
      );
    }
    return toolText({ cancelled: true, opId: parsed.data.opId });
  }

  const snapshotResult = await requireSnapshot(ctx);
  if (!snapshotResult.ok) return snapshotResult.result;
  const { snapshot } = snapshotResult;

  if (isBarcodeMcpTool(name)) {
    return executeMcpBarcodeTool(name, args, {
      userEmail: ctx.userEmail,
      snapshot,
      mcpStore: ctx.mcpStore,
      now: ctx.now,
      randomId: ctx.randomId,
    });
  }

  if (name === "list_projects") {
    const parsed = ListFlagSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const includeArchived = parsed.data.includeArchived ?? false;
    const projects = snapshot.projects
      .filter((project) => includeArchived || !project.archived)
      .map((project) => ({
        id: project.id,
        name: project.name,
        defaultCurrency: project.defaultCurrency,
        archived: project.archived,
      }));
    return toolText({
      generation: snapshot.generation,
      snapshotExportedAt: snapshot.exportedAt,
      projects,
      ...expenseDateHints(
        ctx.now(),
        snapshot.settings.expenseDayBoundary,
        ctx.clientTimeZone,
      ),
      expenseDayBoundary: snapshot.settings.expenseDayBoundary,
      // Older clients may have cached the previous tool catalog.
      entryGuidance:
        "For short requests, use get_entry_context if available, or query_expenses for a similar merchant or item. Use defaultDate for an undated purchase, localDate for calendar references, the sole active project, its currency and consistent categories unless context overrides. An amount alone is OK for an explicit purchase. Leave unknown shop and description empty, use Uncategorized if needed. Only reuse a price for an explicit repeat with a clear match. Never copy old notes.",
    });
  }

  if (name === "list_categories") {
    const parsed = ListFlagSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const includeArchived = parsed.data.includeArchived ?? false;
    const categories = [...snapshot.categories]
      .filter((category) => includeArchived || !category.archived)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((category) => ({
        id: category.id,
        name: category.name,
        description: category.description,
        color: category.color,
        sortOrder: category.sortOrder,
        archived: category.archived,
        system: category.system,
      }));
    return toolText({
      generation: snapshot.generation,
      categories,
    });
  }

  if (name === ENTRY_CONTEXT_TOOL.name) {
    const parsed = EntryContextInput.safeParse(args);
    if (!parsed.success) {
      return toolError(
        `Invalid entry context: ${formatZodError(parsed.error)}`,
      );
    }
    const rows = await ctx.mcpStore.listInbox(ctx.userEmail, 1000);
    const overlay = overlayInboxOnSnapshot(
      snapshot,
      parseStoredInboxOperations(rows),
    );
    return toolText({
      snapshotExportedAt: snapshot.exportedAt,
      generation: snapshot.generation,
      ...getEntryContext(parsed.data, overlay, ctx.now(), ctx.clientTimeZone),
    });
  }

  if (name === "query_expenses") {
    const parsed = QueryExpensesInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    if (
      input.minAmount !== undefined && input.maxAmount !== undefined &&
      moneyCompare(input.minAmount, input.maxAmount) > 0
    ) {
      return toolError("minAmount cannot exceed maxAmount.");
    }
    const inboxRows = await ctx.mcpStore.listInbox(ctx.userEmail, 1000);
    const pendingOps = parseStoredInboxOperations(inboxRows);
    const overlaid = overlayInboxOnSnapshot(snapshot, pendingOps);
    const categoryNames = new Map(
      overlaid.source.categories.map((cat) => [cat.id, cat.name]),
    );
    const project = overlaid.projects.find((p) => p.id === input.projectId);
    if (!project) {
      return toolError(
        `Unknown projectId "${input.projectId}". Call list_projects to see valid IDs.`,
      );
    }

    const result = queryExpenses(overlaid.source, {
      selectedProjectId: input.projectId,
      ...(input.period === undefined
        ? {}
        : { period: input.period as ExpensePeriod }),
      ...(input.categoryId === undefined
        ? {}
        : { categoryId: input.categoryId }),
      ...(input.currency === undefined ? {} : { currency: input.currency }),
      ...(input.search === undefined ? {} : { search: input.search }),
      ...(input.minAmount !== undefined || input.maxAmount !== undefined
        ? {
          amountRange: {
            ...(input.minAmount === undefined ? {} : { min: input.minAmount }),
            ...(input.maxAmount === undefined ? {} : { max: input.maxAmount }),
          },
        }
        : {}),
      sort: input.sort ?? "newest",
    });

    const identById = new Map(
      overlaid.productIdentifiers.map((ident) => [ident.id, ident]),
    );
    const productById = new Map(
      overlaid.products.map((product) => [product.id, product]),
    );
    const obsByExpenseId = new Map<string, BarcodeObservation[]>();
    const obsByReceiptId = new Map<string, BarcodeObservation[]>();
    const obsById = new Map<string, BarcodeObservation>();
    for (const obs of overlaid.barcodeObservations) {
      obsById.set(obs.id, obs);
      if (obs.ownerType === "expense") {
        const list = obsByExpenseId.get(obs.ownerId) ?? [];
        list.push(obs);
        obsByExpenseId.set(obs.ownerId, list);
      } else {
        const list = obsByReceiptId.get(obs.ownerId) ?? [];
        list.push(obs);
        obsByReceiptId.set(obs.ownerId, list);
      }
    }
    const assocsByLineId = new Map<string, BarcodeAssociation[]>();
    for (const assoc of overlaid.barcodeAssociations) {
      const list = assocsByLineId.get(assoc.targetId) ?? [];
      list.push(assoc);
      assocsByLineId.set(assoc.targetId, list);
    }

    const observationsForItem = (item: ExpenseListItem) => {
      if (item.source === "manual") {
        return {
          direct: obsByExpenseId.get(item.id) ?? [],
          receipt: [] as BarcodeObservation[],
          associations: [] as BarcodeAssociation[],
        };
      }
      const lineAssocs = item.receiptLineId
        ? assocsByLineId.get(item.receiptLineId) ?? []
        : [];
      const direct = lineAssocs
        .map((assoc) => obsById.get(assoc.observationId))
        .filter((obs): obs is BarcodeObservation => obs !== undefined);
      const receiptObs = item.receiptId
        ? obsByReceiptId.get(item.receiptId) ?? []
        : [];
      return {
        direct,
        // Keep the receipt-wide query contract for real observations.
        // Catalog inferences are evidence for their specific line only.
        receipt: receiptObs.filter((obs) =>
          obs.captureOrigin !== "catalog_reuse"
        ),
        associations: lineAssocs,
      };
    };

    const obsMatchesFilter = (obs: BarcodeObservation): boolean => {
      const ident = identById.get(obs.identifierId);
      if (
        input.barcode !== undefined &&
        !matchesBarcodeQuery(obs, ident, input.barcode)
      ) {
        return false;
      }
      if (
        input.identifierId !== undefined &&
        obs.identifierId !== input.identifierId
      ) {
        return false;
      }
      if (
        input.productId !== undefined &&
        ident?.productId !== input.productId
      ) {
        return false;
      }
      return true;
    };

    const hasBarcodeFilter = input.barcode !== undefined ||
      input.identifierId !== undefined ||
      input.productId !== undefined;

    const matched = hasBarcodeFilter
      ? result.expenses.filter((item) => {
        const info = observationsForItem(item);
        return info.direct.some(obsMatchesFilter) ||
          info.receipt.some(obsMatchesFilter);
      })
      : result.expenses;

    const limit = input.limit ?? 50;
    const offset = input.offset ?? 0;
    const includeBarcodes = input.includeBarcodes ?? false;
    const includeProductMetadata = input.includeProductMetadata ?? false;

    const page = matched.slice(offset, offset + limit).map((item) => {
      const row: Record<string, unknown> = {
        id: item.id,
        projectId: item.projectId,
        categoryId: item.categoryId,
        categoryName: categoryNames.get(item.categoryId) ?? item.categoryId,
        date: item.date,
        time: item.time,
        amount: item.amount,
        currency: item.currency,
        merchant: item.merchant,
        description: item.description,
        source: item.source,
        receiptId: item.receiptId,
        pending: item.receiptId !== undefined
          ? overlaid.pendingReceiptIds.has(item.receiptId)
          : overlaid.pendingExpenseIds.has(item.id),
      };
      if (includeBarcodes || includeProductMetadata) {
        const info = observationsForItem(item);
        const allObs = [
          ...new Map(
            [...info.direct, ...info.receipt].map((obs) => [obs.id, obs]),
          ).values(),
        ];
        if (includeBarcodes) {
          const formatObsRow = (obs: BarcodeObservation) => ({
            id: obs.id,
            rawValue: obs.rawValue,
            symbology: obs.symbology,
            identifierId: obs.identifierId,
            captureOrigin: obs.captureOrigin,
            ...(obs.productUrl === undefined
              ? {}
              : { productUrl: obs.productUrl }),
            ...(obs.fieldName === undefined
              ? {}
              : { fieldName: obs.fieldName }),
            ...(obs.externalReferences === undefined
              ? {}
              : { externalReferences: obs.externalReferences }),
            ...(obs.metadata === undefined ? {} : { metadata: obs.metadata }),
          });
          row.barcodeObservations = info.direct.map(formatObsRow);
          if (item.receiptId) {
            row.receiptBarcodeObservations = info.receipt.map(formatObsRow);
            row.associations = info.associations.map((assoc) => ({
              id: assoc.id,
              observationId: assoc.observationId,
              verificationStatus: assoc.verificationStatus,
              relationshipType: assoc.relationshipType,
              quantity: assoc.quantity,
              allocatedAmount: assoc.allocatedAmount,
              allocatedCurrency: assoc.allocatedCurrency,
            }));
          }
        }
        if (includeProductMetadata) {
          const products: Record<string, unknown>[] = [];
          const seenProductIds = new Set<string>();
          for (const obs of allObs) {
            const ident = identById.get(obs.identifierId);
            if (!ident?.productId || seenProductIds.has(ident.productId)) {
              continue;
            }
            const product = productById.get(ident.productId);
            if (!product) continue;
            seenProductIds.add(product.id);
            products.push(summarizeProductLightweight(product));
          }
          row.products = products;
        }
      }
      return row;
    });

    return toolText({
      project: { id: project.id, name: project.name },
      totalMatched: matched.length,
      offset,
      limit,
      hasMore: offset + limit < matched.length,
      pendingOverlayCount: overlaid.pendingOps.length,
      totals: hasBarcodeFilter ? summarizeTotals(matched) : result.totals,
      ...(hasBarcodeFilter
        ? {
          financialTotalsNote:
            "Totals sum distinct matched expense/line rows without duplicating multi-barcode rows or splitting amounts across barcodes.",
        }
        : {}),
      items: page,
    });
  }

  if (name === "spending_summary") {
    const parsed = SpendingSummaryInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    const inboxRows = await ctx.mcpStore.listInbox(ctx.userEmail, 1000);
    const pendingOps = parseStoredInboxOperations(inboxRows);
    const overlaid = overlayInboxOnSnapshot(snapshot, pendingOps);
    const project = overlaid.projects.find((p) => p.id === input.projectId);
    if (!project) {
      return toolError(
        `Unknown projectId "${input.projectId}". Call list_projects to see valid IDs.`,
      );
    }

    const result = queryExpenses(overlaid.source, {
      selectedProjectId: input.projectId,
      ...(input.period === undefined
        ? {}
        : { period: input.period as ExpensePeriod }),
      ...(input.categoryId === undefined
        ? {}
        : { categoryId: input.categoryId }),
      ...(input.currency === undefined ? {} : { currency: input.currency }),
      ...(input.search === undefined ? {} : { search: input.search }),
    });

    return toolText({
      project: { id: project.id, name: project.name },
      itemCount: result.expenses.length,
      receiptCount: result.receiptGroups.length,
      pendingOverlayCount: overlaid.pendingOps.length,
      totals: result.totals,
      categoryBreakdown: result.categoryBreakdown,
    });
  }

  if (name === "add_expense") {
    const parsed = AddExpenseInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(
        `Invalid expense arguments: ${
          formatZodError(parsed.error)
        }. Amounts must be base-10 decimal strings (negative for outflows like '-45.5', positive for refunds/inflows like '25').`,
      );
    }
    const input = parsed.data;
    if (moneyCompare(input.amount, "0") === 0) {
      return toolError(
        "Amount cannot be zero. Use a negative decimal string for outflows (e.g. '-10.5') or positive for inflows (e.g. '10.5').",
      );
    }
    const project = snapshot.projects.find((p) =>
      p.id === input.projectId && !p.archived
    );
    if (!project) {
      return toolError(
        `Project "${input.projectId}" does not exist or is archived. Call list_projects to see active projects.`,
      );
    }
    const categoryId = input.categoryId ?? UNCATEGORIZED_CATEGORY_ID;
    const category = snapshot.categories.find((c) =>
      c.id === categoryId && (!c.archived || c.id === UNCATEGORIZED_CATEGORY_ID)
    );
    if (!category) {
      return toolError(
        `Category "${categoryId}" does not exist or is archived. Call list_categories to see active categories.`,
      );
    }
    const currency = input.currency ?? project.defaultCurrency;
    const description = input.description ?? "";

    const candidateIdentifierIds = [
      ...new Set([
        ...(input.barcodes ?? []).map((rawValue) =>
          classifyAndNormalizeBarcode({
            rawValue,
            symbology: "unknown",
            merchant: input.merchant,
          }).id
        ),
        ...(input.barcodeObservations ?? []).map((obs) =>
          resolveIdentifierFromInput(obs, input.merchant).identifier.id
        ),
      ]),
    ].sort();

    if (input.idempotencyKey !== undefined) {
      const existing = await ctx.mcpStore.findInboxByIdempotency(
        ctx.userEmail,
        input.idempotencyKey,
      );
      if (existing) {
        const parsedExisting = McpInboxOperationSchema.safeParse(
          JSON.parse(existing.payload),
        );
        return toolText({
          status: "already_queued",
          deduplicated: true,
          opId: existing.opId,
          entry: parsedExisting.success
            ? summarizePendingOp(parsedExisting.data)
            : undefined,
        });
      }
    }

    const nowDate = ctx.now();
    const nowIso = nowDate.toISOString();
    const nowMs = nowDate.getTime();
    const recentRows = await ctx.mcpStore.listInbox(ctx.userEmail, 1000);
    for (const row of recentRows) {
      if (nowMs - row.createdAtMs > DUPLICATE_WINDOW_MS) continue;
      try {
        const existingOp = McpInboxOperationSchema.safeParse(
          JSON.parse(row.payload),
        );
        if (
          existingOp.success &&
          expenseDuplicateMatch(existingOp.data, {
            projectId: project.id,
            categoryId: category.id,
            date: input.date,
            time: input.time,
            amount: input.amount,
            currency,
            merchant: input.merchant,
            description,
            identifierIds: candidateIdentifierIds,
          })
        ) {
          return toolText({
            status: "already_queued",
            deduplicated: true,
            opId: existingOp.data.opId,
            entry: summarizePendingOp(existingOp.data),
          });
        }
      } catch {
        // skip
      }
    }

    const opId = ctx.randomId("mcp-op");
    const expenseId = ctx.randomId("expense");
    const expense = ExpenseSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "expense",
      id: expenseId,
      projectId: project.id,
      categoryId: category.id,
      date: input.date,
      ...(input.time === undefined ? {} : { time: input.time }),
      amount: input.amount,
      currency,
      ...(input.merchant === undefined ? {} : { merchant: input.merchant }),
      description,
      source: "manual",
    });

    const identifiersMap = new Map<string, ProductIdentifier>();
    const observations: BarcodeObservation[] = [];
    for (const rawValue of input.barcodes ?? []) {
      const { identifier, observation } = resolveObservationInput(
        { rawValue },
        {
          observationId: ctx.randomId("bobs"),
          projectId: project.id,
          ownerType: "expense",
          ownerId: expenseId,
          merchant: input.merchant,
          captureOrigin: "mcp",
          defaultCapturedAt: nowIso,
        },
      );
      identifiersMap.set(identifier.id, identifier);
      observations.push(observation);
    }
    for (const obsInput of input.barcodeObservations ?? []) {
      const { identifier, observation } = resolveObservationInput(obsInput, {
        observationId: ctx.randomId("bobs"),
        projectId: project.id,
        ownerType: "expense",
        ownerId: expenseId,
        merchant: input.merchant,
        captureOrigin: "mcp",
        defaultCapturedAt: nowIso,
      });
      identifiersMap.set(identifier.id, identifier);
      observations.push(observation);
    }

    const op = McpInboxOperationSchema.parse({
      opId,
      generation: snapshot.generation,
      opType: "add_expense",
      createdAt: nowIso,
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      expense,
      ...(identifiersMap.size > 0
        ? { identifiers: [...identifiersMap.values()] }
        : {}),
      ...(observations.length > 0 ? { observations } : {}),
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
      message:
        "Expense queued in the inbox. It will be added automatically the next time the app syncs.",
      opId: op.opId,
      entry: summarizePendingOp(op),
    });
  }

  if (name === "add_receipt") {
    const parsed = AddReceiptInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(
        `Invalid receipt arguments: ${formatZodError(parsed.error)}`,
      );
    }
    const input = parsed.data;
    const project = snapshot.projects.find((p) =>
      p.id === input.projectId && !p.archived
    );
    if (!project) {
      return toolError(
        `Project "${input.projectId}" does not exist or is archived. Call list_projects to see active projects.`,
      );
    }

    const activeCategories = new Map(
      snapshot.categories
        .filter((c) => !c.archived || c.id === UNCATEGORIZED_CATEGORY_ID)
        .map((c) => [c.id, c]),
    );

    if (input.idempotencyKey !== undefined) {
      const existing = await ctx.mcpStore.findInboxByIdempotency(
        ctx.userEmail,
        input.idempotencyKey,
      );
      if (existing) {
        const parsedExisting = McpInboxOperationSchema.safeParse(
          JSON.parse(existing.payload),
        );
        return toolText({
          status: "already_queued",
          deduplicated: true,
          opId: existing.opId,
          entry: parsedExisting.success
            ? summarizePendingOp(parsedExisting.data)
            : undefined,
        });
      }
    }

    const receiptId = ctx.randomId("receipt");
    const purchaseLines: ReceiptPurchaseLine[] = [];
    for (const [index, line] of input.purchaseLines.entries()) {
      const categoryId = line.categoryId ?? UNCATEGORIZED_CATEGORY_ID;
      if (!activeCategories.has(categoryId)) {
        return toolError(
          `purchaseLines[${index}].categoryId "${categoryId}" does not exist or is archived.`,
        );
      }
      purchaseLines.push({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt-purchase-line",
        id: ctx.randomId(receiptLinePrefix(index)),
        receiptId,
        projectId: project.id,
        categoryId,
        description: line.description,
        ...(line.quantity === undefined ? {} : { quantity: line.quantity }),
        ...(line.unitPrice === undefined ? {} : { unitPrice: line.unitPrice }),
        lineTotal: ensureOutflowSign(line.lineTotal),
      });
    }

    const adjustments: ReceiptAdjustment[] = [];
    for (const [index, adj] of (input.adjustments ?? []).entries()) {
      const target = adj.purchaseLineIndex === undefined
        ? undefined
        : purchaseLines[adj.purchaseLineIndex];
      if (adj.purchaseLineIndex !== undefined && !target) {
        return toolError(
          `adjustments[${index}].purchaseLineIndex ${adj.purchaseLineIndex} is out of bounds.`,
        );
      }
      const categoryId = adj.categoryId ?? target?.categoryId ??
        UNCATEGORIZED_CATEGORY_ID;
      if (!activeCategories.has(categoryId)) {
        return toolError(
          `adjustments[${index}].categoryId "${categoryId}" does not exist or is archived.`,
        );
      }
      adjustments.push({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt-adjustment",
        id: ctx.randomId(receiptLinePrefix(purchaseLines.length + index)),
        receiptId,
        projectId: project.id,
        categoryId,
        description: adj.description,
        amount: adj.amount,
        ...(target ? { lineId: target.id } : {}),
      });
    }

    const linesSum = moneySum([
      ...purchaseLines.map((line) => line.lineTotal),
      ...adjustments.map((adj) => adj.amount),
    ]);
    const printedTotal = input.printedTotal === undefined
      ? linesSum
      : normalizeReceiptPrintedTotal(input.printedTotal, linesSum);
    const mismatchDifference = moneySubtract(linesSum, printedTotal);
    const printedTotalMismatch = moneyCompare(mismatchDifference, "0") !== 0;

    const currency = input.currency ?? project.defaultCurrency;
    if (printedTotalMismatch && !input.confirmMismatch) {
      return toolText({
        status: "needs_review",
        queued: false,
        printedTotalMismatch,
        printedTotal,
        linesTotal: linesSum,
        mismatchDifference,
        currency,
        purchaseLineCount: purchaseLines.length,
        adjustmentCount: adjustments.length,
        message:
          "Nothing queued. Recheck the photo for a missed line, decimal, discount, deposit or fee. Exclude tax summaries and tender. Correct the lines and retry with the same key. Never invent a balancing item or omit the visible total. If still unclear, ask about only the difference. Use confirmMismatch only after explicit approval.",
      });
    }

    const nowDate = ctx.now();
    const nowIso = nowDate.toISOString();
    const nowMs = nowDate.getTime();
    const identifiersMap = new Map<string, ProductIdentifier>();
    const observations: BarcodeObservation[] = [];
    const associations: BarcodeAssociation[] = [];
    const seenAssocPairs = new Set<string>();

    const addAssociationUnique = (assoc: BarcodeAssociation) => {
      const pairKey = `${assoc.observationId}\u0000${assoc.targetId}`;
      if (seenAssocPairs.has(pairKey)) return;
      seenAssocPairs.add(pairKey);
      associations.push(assoc);
    };

    // Shorthand unassigned receipt-level barcodes/URLs/article numbers
    for (const rawValue of input.barcodes ?? []) {
      const { identifier, observation } = resolveObservationInput(
        { rawValue },
        {
          observationId: ctx.randomId("bobs"),
          projectId: project.id,
          ownerType: "receipt",
          ownerId: receiptId,
          merchant: input.merchant,
          captureOrigin: "mcp",
          defaultCapturedAt: nowIso,
        },
      );
      identifiersMap.set(identifier.id, identifier);
      observations.push(observation);
    }

    // Shorthand purchaseLines[].barcodes -> receipt-owned observation + line association
    for (const [lineIndex, lineInput] of input.purchaseLines.entries()) {
      const targetLine = purchaseLines[lineIndex]!;
      for (const rawValue of lineInput.barcodes ?? []) {
        const obsId = ctx.randomId("bobs");
        const { identifier, observation } = resolveObservationInput(
          { rawValue },
          {
            observationId: obsId,
            projectId: project.id,
            ownerType: "receipt",
            ownerId: receiptId,
            merchant: input.merchant,
            captureOrigin: "mcp",
            defaultCapturedAt: nowIso,
            associationReview: AssociationReviewSchema.parse({
              status: "completed",
              reviewedAt: nowIso,
              reviewedBy: "mcp",
            }),
          },
        );
        identifiersMap.set(identifier.id, identifier);
        observations.push(observation);
        addAssociationUnique(BarcodeAssociationSchema.parse({
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-association",
          id: ctx.randomId("bass"),
          projectId: project.id,
          receiptId,
          observationId: obsId,
          targetType: "receipt-purchase-line",
          targetId: targetLine.id,
          origin: "receipt_creation",
          verificationStatus: "inferred",
          createdAt: nowIso,
          updatedAt: nowIso,
        }));
      }
    }

    // Structured receipt-level barcodeObservations with optional line/adjustment indexes
    for (
      const [obsIndex, obsInput] of (input.barcodeObservations ?? []).entries()
    ) {
      const obsId = ctx.randomId("bobs");
      const targetPurchaseIndexes = obsInput.purchaseLineIndexes ?? [];
      const targetAdjIndexes = obsInput.adjustmentIndexes ?? [];
      for (const pIndex of targetPurchaseIndexes) {
        if (!purchaseLines[pIndex]) {
          return toolError(
            `barcodeObservations[${obsIndex}].purchaseLineIndexes contains out-of-bounds index ${pIndex}.`,
          );
        }
      }
      for (const aIndex of targetAdjIndexes) {
        if (!adjustments[aIndex]) {
          return toolError(
            `barcodeObservations[${obsIndex}].adjustmentIndexes contains out-of-bounds index ${aIndex}.`,
          );
        }
      }
      const hasLinks = targetPurchaseIndexes.length > 0 ||
        targetAdjIndexes.length > 0;
      const { identifier, observation } = resolveObservationInput(obsInput, {
        observationId: obsId,
        projectId: project.id,
        ownerType: "receipt",
        ownerId: receiptId,
        merchant: input.merchant,
        captureOrigin: "mcp",
        defaultCapturedAt: nowIso,
        ...(hasLinks
          ? {
            associationReview: AssociationReviewSchema.parse({
              status: "completed",
              reviewedAt: nowIso,
              reviewedBy: "mcp",
            }),
          }
          : {}),
      });
      identifiersMap.set(identifier.id, identifier);
      observations.push(observation);
      for (const pIndex of targetPurchaseIndexes) {
        const line = purchaseLines[pIndex]!;
        addAssociationUnique(BarcodeAssociationSchema.parse({
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-association",
          id: ctx.randomId("bass"),
          projectId: project.id,
          receiptId,
          observationId: obsId,
          targetType: "receipt-purchase-line",
          targetId: line.id,
          ...(obsInput.relationshipType === undefined
            ? {}
            : { relationshipType: obsInput.relationshipType }),
          origin: "receipt_creation",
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
      for (const aIndex of targetAdjIndexes) {
        const adj = adjustments[aIndex]!;
        addAssociationUnique(BarcodeAssociationSchema.parse({
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-association",
          id: ctx.randomId("bass"),
          projectId: project.id,
          receiptId,
          observationId: obsId,
          targetType: "receipt-adjustment",
          targetId: adj.id,
          ...(obsInput.relationshipType === undefined
            ? {}
            : { relationshipType: obsInput.relationshipType }),
          origin: "receipt_creation",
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

    if (input.merchant) {
      const rows = await ctx.mcpStore.listInbox(ctx.userEmail, 1000);
      if (rows.length < 1000) {
        const overlay = overlayInboxOnSnapshot(
          snapshot,
          parseStoredInboxOperations(rows),
        );
        const reused = reuseReceiptArticles(
          {
            ...overlay,
            receipts: overlay.source.receipts,
            purchaseLines: overlay.source.receiptPurchaseLines,
          },
          { id: receiptId, merchant: input.merchant, projectId: project.id },
          purchaseLines,
          observations,
          associations,
          nowIso,
          (kind) =>
            ctx.randomId(kind === "barcode-observation" ? "bobs" : "bass"),
        );
        for (const identifier of reused.identifiers) {
          identifiersMap.set(identifier.id, identifier);
        }
        observations.push(...reused.observations);
        associations.push(...reused.associations);
      }
    }

    const opId = ctx.randomId("mcp-op");

    const op = McpInboxOperationSchema.parse({
      opId,
      generation: snapshot.generation,
      opType: "add_receipt",
      createdAt: nowIso,
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      receipt: {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt",
        id: receiptId,
        projectId: project.id,
        date: input.date,
        ...(input.time === undefined ? {} : { time: input.time }),
        ...(input.merchant === undefined ? {} : { merchant: input.merchant }),
        currency,
        printedTotal,
      },
      purchaseLines,
      adjustments,
      ...(identifiersMap.size > 0
        ? { identifiers: [...identifiersMap.values()] }
        : {}),
      ...(observations.length > 0 ? { observations } : {}),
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
      message:
        "Receipt queued atomically in the inbox. It will be added automatically the next time the app syncs.",
      opId: op.opId,
      printedTotalMismatch,
      totalCheck: input.printedTotal === undefined
        ? "no_printed_total"
        : printedTotalMismatch
        ? "accepted_difference"
        : "verified",
      ...(printedTotalMismatch ? { mismatchDifference } : {}),
      entry: summarizePendingOp(op),
    });
  }

  return toolError(`Unknown tool "${name}".`);
}
