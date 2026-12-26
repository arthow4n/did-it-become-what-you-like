import { z } from "zod";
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
import { ensureOutflowSign } from "../src/domain/receipt/arithmetic.ts";
import {
  BarcodeSchema,
  BarcodesSchema,
  CalendarDateSchema,
  CanonicalDecimalSchema,
  CurrencyCodeSchema,
  CURRENT_SCHEMA_VERSION,
  ExpenseSchema,
  NonEmptyTextSchema,
  type ReceiptAdjustment,
  type ReceiptPurchaseLine,
  StableIdSchema,
  TimeOfDaySchema,
  UNCATEGORIZED_CATEGORY_ID,
} from "../src/domain/schema/index.ts";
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

function barcodesInputDescription(description: string) {
  return {
    type: "array",
    description,
    maxItems: 1000,
    items: { type: "string", minLength: 1, maxLength: 128 },
  };
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_projects",
    description:
      "List bookkeeping projects (life/travel contexts) and their default currencies. Always call this or list_categories before adding records so you use real stable IDs.",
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
      "List the owner's global expense categories (including descriptions that help classify items). Use only these category IDs when adding entries.",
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
  {
    name: "query_expenses",
    description:
      "Query expenses and receipt lines within a project (including pending AI entries not yet synced to the app). Amounts are negative for outflows/purchases and positive for refunds/discounts/inflows.",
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
            "Exact product barcode match, including equivalent GTIN formats. A receipt-level match returns the receipt’s rows, not a product-level price.",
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
      "List AI-added expenses and receipts currently waiting in the inbox before the owner opens the app to sync them into their main ledger.",
    inputSchema: {
      type: "object",
      properties: {},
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
      "Queue a standalone expense into the inbox (synced automatically when the owner opens the app). Use negative decimal strings for purchases/outflows (e.g. '-45.5') and positive decimal strings for refunds/inflows (e.g. '25').",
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
          description: "Optional local time (HH:mm or HH:mm:ss).",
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
          "Optional product barcodes for this expense. Send strings to preserve leading zeroes; equivalent codes are deduplicated.",
        ),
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
      "Queue a multi-line receipt atomically into the inbox (parent + purchase lines + optional discounts/deposits/adjustments). Purchase lines are normalized to negative outflows. Adjustment amounts keep their sign: positive for discounts/refunds/returns, negative for bottle-deposit charges or fees.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Active project ID." },
        date: { type: "string", description: "Calendar date (YYYY-MM-DD)." },
        time: {
          type: "string",
          description: "Optional local time (HH:mm or HH:mm:ss).",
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
            "Optional printed receipt total as a decimal string. Defaults to the sum of all lines.",
        },
        barcodes: barcodesInputDescription(
          "Optional product barcodes for the receipt as a whole; use purchaseLines[].barcodes for products matched to an exact line.",
        ),
        purchaseLines: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              description: { type: "string", minLength: 1 },
              categoryId: { type: "string" },
              quantity: { type: "string" },
              unitPrice: { type: "string" },
              barcodes: barcodesInputDescription(
                "Optional product barcodes known to belong to this purchase line.",
              ),
              lineTotal: {
                type: "string",
                description:
                  "Purchase line total as a decimal string (normalized to negative outflow).",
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
                  "Optional 0-based index into purchaseLines when this adjustment belongs to one specific line.",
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
      "Remove a pending AI entry from the inbox before the owner opens the app to sync it. Cannot modify entries already synced into the main ledger.",
    inputSchema: {
      type: "object",
      properties: {
        opId: {
          type: "string",
          description:
            "Pending operation ID (from list_pending_entries or add_*).",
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
];

export type McpToolContext = {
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

const QueryExpensesInputSchema = z.object({
  projectId: StableIdSchema,
  period: PeriodInputSchema.optional(),
  categoryId: StableIdSchema.optional(),
  currency: CurrencyCodeSchema.optional(),
  search: z.string().max(200).optional(),
  barcode: BarcodeSchema.optional(),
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

const AddExpenseInputSchema = z.object({
  projectId: StableIdSchema,
  categoryId: StableIdSchema.optional(),
  date: CalendarDateSchema,
  time: TimeOfDaySchema.optional(),
  amount: CanonicalDecimalSchema,
  currency: CurrencyCodeSchema.optional(),
  merchant: NonEmptyTextSchema.optional(),
  description: z.string().trim().max(500).optional(),
  barcodes: BarcodesSchema.optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

const AddReceiptInputSchema = z.object({
  projectId: StableIdSchema,
  date: CalendarDateSchema,
  time: TimeOfDaySchema.optional(),
  merchant: NonEmptyTextSchema.optional(),
  currency: CurrencyCodeSchema.optional(),
  printedTotal: CanonicalDecimalSchema.optional(),
  barcodes: BarcodesSchema.optional(),
  purchaseLines: z.array(
    z.object({
      description: NonEmptyTextSchema,
      categoryId: StableIdSchema.optional(),
      quantity: CanonicalDecimalSchema.optional(),
      unitPrice: CanonicalDecimalSchema.optional(),
      lineTotal: CanonicalDecimalSchema,
      barcodes: BarcodesSchema.optional(),
    }).strict(),
  ).min(1).max(200),
  adjustments: z.array(
    z.object({
      description: NonEmptyTextSchema,
      categoryId: StableIdSchema.optional(),
      amount: CanonicalDecimalSchema,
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
      barcodes: op.expense.barcodes,
      amount: op.expense.amount,
      currency: op.expense.currency,
    };
  }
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
    barcodes: op.receipt.barcodes,
    ...(
      op.purchaseLines.some((line) => line.barcodes?.length)
        ? {
          lineBarcodes: op.purchaseLines.flatMap((line) =>
            line.barcodes?.length
              ? [{
                lineId: line.id,
                description: line.description,
                barcodes: line.barcodes,
              }]
              : []
          ),
        }
        : {}
    ),
    linesTotal: total,
    purchaseLineCount: op.purchaseLines.length,
    adjustmentCount: op.adjustments.length,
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

function getItemBarcodes(item: ExpenseListItem): readonly string[] | undefined {
  if (item.receiptLine && "lineTotal" in item.receiptLine) {
    return item.receiptLine.barcodes;
  }
  if (item.source === "adjustment") return undefined;
  return "barcodes" in item.record ? item.record.barcodes : undefined;
}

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
    readonly barcodes?: readonly string[];
  },
): boolean {
  if (existing.opType !== "add_expense") return false;
  const e = existing.expense;
  return e.projectId === candidate.projectId &&
    e.categoryId === candidate.categoryId &&
    e.date === candidate.date &&
    e.time === candidate.time &&
    e.amount === candidate.amount &&
    e.currency === candidate.currency &&
    e.merchant === candidate.merchant &&
    e.description === candidate.description &&
    (e.barcodes?.length ?? 0) === (candidate.barcodes?.length ?? 0) &&
    (e.barcodes ?? []).every((barcode) =>
      candidate.barcodes?.includes(barcode)
    );
}

export async function executeMcpTool(
  name: string,
  rawArgs: unknown,
  ctx: McpToolContext,
): Promise<McpToolCallResult> {
  const args = rawArgs === undefined ? {} : rawArgs;

  if (name === "list_pending_entries") {
    const parsed = z.object({}).strict().safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const rows = await ctx.mcpStore.listInbox(ctx.userEmail);
    const ops = parseStoredInboxOperations(rows);
    return toolText({
      count: ops.length,
      entries: ops.map(summarizePendingOp),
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
    const inboxRows = await ctx.mcpStore.listInbox(ctx.userEmail);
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

    const limit = input.limit ?? 50;
    const offset = input.offset ?? 0;
    const barcode = input.barcode;
    const matched = barcode === undefined
      ? result.expenses
      : result.expenses.filter((item) =>
        getItemBarcodes(item)?.includes(barcode) ||
        item.receipt?.barcodes?.includes(barcode)
      );
    const page = matched.slice(offset, offset + limit).map((item) => ({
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
      barcodes: getItemBarcodes(item),
      receiptBarcodes: item.receipt?.barcodes,
      pending: item.receiptId !== undefined
        ? overlaid.pendingReceiptIds.has(item.receiptId)
        : overlaid.pendingExpenseIds.has(item.id),
    }));

    return toolText({
      project: { id: project.id, name: project.name },
      totalMatched: matched.length,
      offset,
      limit,
      hasMore: offset + limit < matched.length,
      pendingOverlayCount: overlaid.pendingOps.length,
      totals: barcode === undefined ? result.totals : summarizeTotals(matched),
      items: page,
    });
  }

  if (name === "spending_summary") {
    const parsed = SpendingSummaryInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolError(`Invalid arguments: ${formatZodError(parsed.error)}`);
    }
    const input = parsed.data;
    const inboxRows = await ctx.mcpStore.listInbox(ctx.userEmail);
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
    const recentRows = await ctx.mcpStore.listInbox(ctx.userEmail);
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
            barcodes: input.barcodes,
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
      ...(input.barcodes?.length ? { barcodes: input.barcodes } : {}),
      source: "manual",
    });
    const op = McpInboxOperationSchema.parse({
      opId,
      generation: snapshot.generation,
      opType: "add_expense",
      createdAt: nowIso,
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      expense,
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
        id: ctx.randomId("receipt-line"),
        receiptId,
        projectId: project.id,
        categoryId,
        description: line.description,
        ...(line.quantity === undefined ? {} : { quantity: line.quantity }),
        ...(line.unitPrice === undefined ? {} : { unitPrice: line.unitPrice }),
        lineTotal: ensureOutflowSign(line.lineTotal),
        ...(line.barcodes?.length ? { barcodes: line.barcodes } : {}),
      });
    }

    const adjustments: ReceiptAdjustment[] = [];
    for (const [index, adj] of (input.adjustments ?? []).entries()) {
      const categoryId = adj.categoryId ?? UNCATEGORIZED_CATEGORY_ID;
      if (!activeCategories.has(categoryId)) {
        return toolError(
          `adjustments[${index}].categoryId "${categoryId}" does not exist or is archived.`,
        );
      }
      let linkedLineId: string | undefined;
      if (adj.purchaseLineIndex !== undefined) {
        const target = purchaseLines[adj.purchaseLineIndex];
        if (!target) {
          return toolError(
            `adjustments[${index}].purchaseLineIndex ${adj.purchaseLineIndex} is out of bounds.`,
          );
        }
        linkedLineId = target.id;
      }
      adjustments.push({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt-adjustment",
        id: ctx.randomId("receipt-adj"),
        receiptId,
        projectId: project.id,
        categoryId,
        description: adj.description,
        amount: adj.amount,
        ...(linkedLineId === undefined ? {} : { lineId: linkedLineId }),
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

    const nowDate = ctx.now();
    const nowIso = nowDate.toISOString();
    const nowMs = nowDate.getTime();
    const currency = input.currency ?? project.defaultCurrency;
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
        ...(input.barcodes?.length ? { barcodes: input.barcodes } : {}),
      },
      purchaseLines,
      adjustments,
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
      ...(printedTotalMismatch ? { mismatchDifference } : {}),
      entry: summarizePendingOp(op),
    });
  }

  return toolError(`Unknown tool "${name}".`);
}
