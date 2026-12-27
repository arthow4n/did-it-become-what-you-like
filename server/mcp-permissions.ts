import type { McpScope } from "./mcp-scopes.ts";
import { MCP_TOOLS, type McpToolCallResult } from "./mcp-tools.ts";

const required = {
  list_projects: "bookkeeping:read",
  list_categories: "bookkeeping:read",
  get_entry_context: "bookkeeping:read",
  query_expenses: "bookkeeping:read",
  spending_summary: "bookkeeping:read",
  list_pending_entries: "bookkeeping:read",
  query_barcode_observations: "bookkeeping:read",
  get_receipt_association_context: "bookkeeping:read",
  discover_enrichment_candidates: "bookkeeping:read",
  get_product_metadata: "bookkeeping:read",
  get_barcode_coverage_summary: "bookkeeping:read",
  add_expense: "bookkeeping:write",
  add_receipt: "bookkeeping:write",
  cancel_pending_entry: "bookkeeping:write",
  add_barcode_observations: "bookkeeping:write",
  update_barcode_associations: "bookkeeping:write",
  upsert_product_metadata: "bookkeeping:write",
  record_enrichment_attempt: "bookkeeping:write",
  update_barcode_observations: "bookkeeping:write",
  calibrate_product_catalog: "bookkeeping:write",
} satisfies Record<typeof MCP_TOOLS[number]["name"], McpScope>;

export function toolAccess(name: string, scope: string) {
  const tool = MCP_TOOLS.find((t) => t.name === name);
  if (!tool || !Object.hasOwn(required, name)) return null;
  const permission = required[tool.name];
  return { permission, allowed: scope.split(" ").includes(permission) };
}

// Mutations can echo historical data, including another assistant's
// idempotent result. Only acknowledge the outcome to a write-only caller.
export function writeAcknowledgement(
  result: McpToolCallResult,
): McpToolCallResult {
  const data = result.structuredContent;
  const status = data?.cancelled === true ? "cancelled" : data?.status;
  if (
    result.isError ||
    (status !== "queued" && status !== "already_queued" &&
      status !== "cancelled" && status !== "needs_review")
  ) {
    return {
      isError: true,
      content: [{
        type: "text",
        text: "Write failed. Check the inputs and Drive connection.",
      }],
    };
  }
  const receipt = {
    status,
    ...(status === "queued" ? { opId: data?.opId } : {}),
  };
  return {
    structuredContent: receipt,
    content: [{ type: "text", text: JSON.stringify(receipt) }],
  };
}
