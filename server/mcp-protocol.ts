import { decryptToken } from "./crypto.ts";
import {
  type McpDriveState,
  readMcpDriveState,
  refreshGoogleAccessToken,
} from "./mcp-drive.ts";
import {
  authenticateMcpBearer,
  mcpPublicCorsHeaders,
  type McpServerEnv,
  unauthorizedMcpResponse,
} from "./mcp-oauth.ts";
import { isMissingMcpTableError, type McpStore } from "./mcp-store.ts";
import { executeMcpTool, MCP_TOOLS } from "./mcp-tools.ts";

const MAX_RPC_BODY_BYTES = 256 * 1024;
const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-11-25";

const SERVER_INSTRUCTIONS =
  "Personal bookkeeping assistant. Monetary amounts are canonical decimal strings: negative for purchases/outflows (e.g. '-45.5'), positive for discounts/refunds/inflows (e.g. '25'). Always call list_projects and list_categories first to obtain real IDs. Writes queue operations in an inbox and sync automatically when the owner opens the app (and are immediately visible to reads via overlay). Barcode & product metadata workflow: observations support scanned barcodes, product URLs (canonicalized without fetching), and Swedish/retailer article numbers with optional fieldName (e.g. 'artikelnummer', 'varunummer'); preserve raw strings including leading zeros; repeated scans never imply quantity; use discover_enrichment_candidates and get_product_metadata(includeConventions=true) for incremental product research; save shared facts via upsert_product_metadata (supports standardizedName, maker/manufacturer, union-merged externalReferences via productUrl/articleNumbers, and forward-compatible attributes/metadata) and unsuccessful/partial attempts via record_enrichment_attempt; use query_barcode_observations(needsAssociationWork=true), get_receipt_association_context, and update_barcode_associations to link observations to receipt lines independently of financial totals. To correct mistakes without altering financial records, use update_barcode_observations (fix/clear fields or remove wrong observations, cascading their associations) and calibrate_product_catalog (unlink/relink identifiers, reset enrichment so items can be re-researched, clear wrong fields/attributes/references/conflicts respecting manualOverride unless overrideManual=true, merge duplicate products, or delete unreferenced products).";

type JsonRpcRequest = {
  readonly jsonrpc?: unknown;
  readonly id?: string | number | null;
  readonly method?: unknown;
  readonly params?: unknown;
};

function rpcResult(
  id: string | number | null,
  result: unknown,
  headers: Headers,
): Response {
  return Response.json({ jsonrpc: "2.0", id, result }, { headers });
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  headers: Headers,
  status = 200,
): Response {
  return Response.json(
    { jsonrpc: "2.0", id, error: { code, message } },
    { status, headers },
  );
}

function negotiateProtocolVersion(requested: unknown): string {
  if (
    typeof requested === "string" &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

export async function handleMcpProtocolRequest(
  req: Request,
  env: McpServerEnv,
  mcpStore: McpStore,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const headers = mcpPublicCorsHeaders();

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }
  if (req.method !== "POST") {
    headers.set("Allow", "POST, OPTIONS");
    return Response.json(
      { error: "method_not_allowed", message: "Use POST for MCP requests" },
      { status: 405, headers },
    );
  }

  try {
    const principal = await authenticateMcpBearer(req, env, mcpStore);
    if (!principal) {
      return unauthorizedMcpResponse(env.SERVER_ORIGIN, headers);
    }

    const contentLength = req.headers.get("Content-Length");
    if (contentLength !== null) {
      const bytes = Number(contentLength);
      if (!Number.isFinite(bytes) || bytes < 0 || bytes > MAX_RPC_BODY_BYTES) {
        return rpcError(null, -32600, "Request body too large", headers, 400);
      }
    }
    const rawBody = await req.text().catch(() => null);
    if (
      rawBody === null ||
      new TextEncoder().encode(rawBody).byteLength > MAX_RPC_BODY_BYTES
    ) {
      return rpcError(null, -32600, "Request body too large", headers, 400);
    }

    let message: JsonRpcRequest;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return rpcError(null, -32700, "Parse error", headers, 400);
      }
      message = parsed as JsonRpcRequest;
    } catch {
      return rpcError(null, -32700, "Parse error", headers, 400);
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, "id");
    const id = hasId ? (message.id ?? null) : null;
    if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return rpcError(id, -32600, "Invalid JSON-RPC request", headers, 400);
    }

    // Notifications (no id property) require no response body.
    if (!hasId) {
      return new Response(null, { status: 202, headers });
    }

    const method = message.method;
    const params = message.params && typeof message.params === "object" &&
        !Array.isArray(message.params)
      ? message.params as Record<string, unknown>
      : {};

    if (method === "initialize") {
      const protocolVersion = negotiateProtocolVersion(params.protocolVersion);
      headers.set("MCP-Protocol-Version", protocolVersion);
      return rpcResult(
        id,
        {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "did-it-become-what-you-like",
            version: "0.1.0",
          },
          instructions: SERVER_INSTRUCTIONS,
        },
        headers,
      );
    }

    if (method === "ping") {
      return rpcResult(id, {}, headers);
    }

    if (method === "tools/list") {
      return rpcResult(id, { tools: MCP_TOOLS }, headers);
    }

    if (method === "tools/call") {
      const toolName = params.name;
      if (typeof toolName !== "string" || !toolName) {
        return rpcError(id, -32602, "Tool name is required", headers);
      }
      const nowMs = Date.now();
      if (
        principal.lastUsedAt === null || nowMs - principal.lastUsedAt >= 60_000
      ) {
        await mcpStore.touchKeyLastUsed(principal.keyId, nowMs).catch(() =>
          undefined
        );
      }

      let cachedDriveState: McpDriveState | undefined;
      const getDriveState = async (): Promise<McpDriveState> => {
        if (cachedDriveState !== undefined) return cachedDriveState;
        const secret = env.ENCRYPTION_SECRET;
        if (!secret || secret.length < 32) {
          cachedDriveState = {
            status: "error",
            message: "Server encryption secret is not configured.",
          };
          return cachedDriveState;
        }
        let refreshToken: string;
        try {
          refreshToken = await decryptToken(
            principal.encryptedRefreshToken,
            secret,
          );
        } catch {
          cachedDriveState = {
            status: "error",
            message:
              "Stored Google Drive credentials could not be decrypted. Reconnect Google Drive and regenerate your MCP key in the app.",
          };
          return cachedDriveState;
        }
        const refreshed = await refreshGoogleAccessToken(
          refreshToken,
          env,
          fetcher,
        );
        if (!refreshed.ok) {
          cachedDriveState = {
            status: "error",
            message: refreshed.reason === "invalid_grant"
              ? "Google Drive authorization expired or was revoked. Open the app, reconnect Google Drive (Via server mode), and try again."
              : "Could not refresh Google Drive access token. Try again shortly.",
          };
          return cachedDriveState;
        }
        cachedDriveState = await readMcpDriveState(
          refreshed.accessToken,
          fetcher,
        );
        return cachedDriveState;
      };

      const result = await executeMcpTool(toolName, params.arguments, {
        userEmail: principal.userEmail,
        getDriveState,
        mcpStore,
        now: () => new Date(),
        randomId: (prefix) => `${prefix}-${crypto.randomUUID()}`,
      });
      return rpcResult(id, result, headers);
    }

    return rpcError(id, -32601, `Method not found: ${method}`, headers);
  } catch (error) {
    if (isMissingMcpTableError(error)) {
      return Response.json(
        {
          error: "mcp_not_initialized",
          message:
            "MCP database tables are not initialized. Apply migration 0002_mcp.sql.",
        },
        { status: 503, headers },
      );
    }
    return Response.json(
      { error: "server_error", message: "MCP request failed" },
      { status: 500, headers },
    );
  }
}
