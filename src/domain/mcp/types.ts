import { z } from "zod";
import {
  CalendarDateSchema,
  CanonicalDecimalSchema,
  CategorySchema,
  CurrencyCodeSchema,
  ExpenseSchema,
  InstantSchema,
  NonEmptyTextSchema,
  PortableSettingsSchema,
  PositiveIntegerSchema,
  ProjectSchema,
  ReceiptAdjustmentSchema,
  ReceiptParentSchema,
  ReceiptPurchaseLineSchema,
  StableIdSchema,
  TimeOfDaySchema,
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
}).strict().superRefine((op, ctx) => {
  const seenIds = new Set<string>([op.receipt.id]);
  const purchaseLineIds = new Set<string>();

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
});
export type McpInboxAddReceipt = z.infer<typeof McpInboxAddReceiptSchema>;

export const McpInboxOperationSchema = z.discriminatedUnion("opType", [
  McpInboxAddExpenseSchema,
  McpInboxAddReceiptSchema,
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
