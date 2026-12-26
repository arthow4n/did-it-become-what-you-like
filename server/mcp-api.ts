import { McpInboxOperationSchema } from "../src/domain/mcp/index.ts";
import { hashSessionToken, randomToken } from "./crypto.ts";
import { isMissingMcpTableError, type McpStore } from "./mcp-store.ts";

const MAX_ACK_BODY_BYTES = 128 * 1024;
const KEY_PREFIX_DISPLAY_LEN = 12;

export type McpApiSession = {
  readonly email: string;
  readonly ciphertext: string;
  readonly iv: string;
};

export function isMcpApiPath(path: string): boolean {
  return (
    path === "/api/mcp/key" ||
    path === "/api/mcp/inbox" ||
    path === "/api/mcp/inbox/ack"
  );
}

export async function handleMcpApiRequest(
  req: Request,
  serverOrigin: string,
  session: McpApiSession,
  mcpStore: McpStore,
  headers: Headers,
): Promise<Response> {
  const path = new URL(req.url).pathname;
  const mcpEndpoint = `${new URL(serverOrigin).origin}/mcp`;
  const fail = (status: number, error: string, message: string) =>
    Response.json({ error, message }, { status, headers });

  try {
    if (path === "/api/mcp/key") {
      if (req.method === "GET") {
        const [meta, pendingInboxCount] = await Promise.all([
          mcpStore.getKeyForUser(session.email),
          mcpStore.countInbox(session.email),
        ]);
        if (!meta) {
          return Response.json(
            {
              configured: false,
              mcpEndpoint,
              pendingInboxCount,
            },
            { headers },
          );
        }
        return Response.json(
          {
            configured: true,
            keyPrefix: meta.keyPrefix,
            createdAt: meta.createdAt,
            lastUsedAt: meta.lastUsedAt,
            mcpEndpoint,
            pendingInboxCount,
          },
          { headers },
        );
      }

      if (req.method === "POST") {
        const apiKey = `mcpk_${randomToken()}`;
        const keyHash = await hashSessionToken(apiKey);
        const keyId = `mcp-key-${crypto.randomUUID()}`;
        const keyPrefix = apiKey.slice(0, KEY_PREFIX_DISPLAY_LEN);
        const createdAt = Date.now();
        await mcpStore.replaceKeyForUser(session.email, {
          keyId,
          keyHash,
          keyPrefix,
          ciphertext: session.ciphertext,
          iv: session.iv,
          createdAt,
        });
        return Response.json(
          {
            apiKey,
            keyPrefix,
            createdAt,
            mcpEndpoint,
          },
          { status: 201, headers },
        );
      }

      if (req.method === "DELETE") {
        await mcpStore.revokeKeyForUser(session.email);
        return Response.json({ status: "revoked" }, { headers });
      }

      return fail(405, "method_not_allowed", "Method not allowed");
    }

    if (path === "/api/mcp/inbox") {
      if (req.method !== "GET") {
        return fail(405, "method_not_allowed", "Method not allowed");
      }
      const [keyMeta, rows] = await Promise.all([
        mcpStore.getKeyForUser(session.email),
        mcpStore.listInbox(session.email),
      ]);
      const operations = [];
      for (const row of rows) {
        try {
          const parsed = McpInboxOperationSchema.safeParse(
            JSON.parse(row.payload),
          );
          if (parsed.success) operations.push(parsed.data);
        } catch {
          // Skip unparseable rows safely.
        }
      }
      return Response.json(
        {
          hasMcpKey: keyMeta !== null,
          operations,
        },
        { headers },
      );
    }

    if (path === "/api/mcp/inbox/ack") {
      if (req.method !== "POST") {
        return fail(405, "method_not_allowed", "Method not allowed");
      }
      const contentLength = req.headers.get("Content-Length");
      if (contentLength !== null) {
        const bytes = Number(contentLength);
        if (
          !Number.isFinite(bytes) || bytes < 1 || bytes > MAX_ACK_BODY_BYTES
        ) {
          return fail(400, "invalid_request", "Invalid acknowledgement body");
        }
      }
      const rawBody = await req.text().catch(() => null);
      if (
        rawBody === null ||
        new TextEncoder().encode(rawBody).byteLength > MAX_ACK_BODY_BYTES
      ) {
        return fail(400, "invalid_request", "Invalid acknowledgement body");
      }
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return fail(400, "invalid_request", "Invalid JSON body");
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return fail(400, "invalid_request", "Invalid acknowledgement payload");
      }
      const record = payload as Record<string, unknown>;
      if (record.clearAll === true) {
        const clearedCount = await mcpStore.clearInbox(session.email);
        return Response.json({ status: "ok", clearedCount }, { headers });
      }
      if (
        !Array.isArray(record.opIds) ||
        record.opIds.length > 1000 ||
        !record.opIds.every((id) => typeof id === "string" && id.length <= 128)
      ) {
        return fail(
          400,
          "invalid_request",
          "Provide opIds (array of strings) or clearAll: true",
        );
      }
      const clearedCount = await mcpStore.acknowledgeInboxOps(
        session.email,
        record.opIds as string[],
      );
      return Response.json({ status: "ok", clearedCount }, { headers });
    }

    return fail(404, "not_found", "Not found");
  } catch (error) {
    if (isMissingMcpTableError(error)) {
      return fail(
        503,
        "mcp_not_initialized",
        "MCP database tables are not initialized. Apply migration 0002_mcp.sql.",
      );
    }
    return fail(500, "server_error", "MCP API request failed");
  }
}
