import type {
  McpGeneratedKey,
  McpInboxAckResponse,
  McpInboxResponse,
  McpKeyStatus,
} from "../../domain/mcp/index.ts";

export type McpServerClient = {
  getKeyStatus(): Promise<McpKeyStatus>;
  generateKey(): Promise<McpGeneratedKey>;
  revokeKey(): Promise<void>;
  fetchInbox(): Promise<McpInboxResponse>;
  acknowledgeInbox(opIds: readonly string[]): Promise<McpInboxAckResponse>;
  clearInbox(): Promise<McpInboxAckResponse>;
};

export type McpServerClientOptions = {
  readonly serverUrl: string;
  readonly fetch?: typeof fetch;
};

function normalizeServerUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
    trimmed = `https://${trimmed}`;
  }
  return trimmed;
}

async function readErrorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  const body = await response.json<{ error?: string; message?: string }>()
    .catch(() => null);
  if (typeof body?.message === "string" && body.message.trim().length > 0) {
    return body.message;
  }
  if (typeof body?.error === "string" && body.error.trim().length > 0) {
    return `${fallback} (${body.error})`;
  }
  return `${fallback} (HTTP ${response.status})`;
}

export function createMcpServerClient(
  options: McpServerClientOptions,
): McpServerClient {
  const baseUrl = normalizeServerUrl(options.serverUrl);
  const fetcher = options.fetch ?? globalThis.fetch;

  async function requestJson<T>(
    path: string,
    init: RequestInit,
    errorLabel: string,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetcher(`${baseUrl}${path}`, {
        ...init,
        credentials: "include",
      });
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? `${errorLabel}: ${error.message}`
          : `${errorLabel}: network error`,
      );
    }
    if (!response.ok) {
      throw new Error(await readErrorMessage(response, errorLabel));
    }
    return await response.json<T>();
  }

  return {
    getKeyStatus: () =>
      requestJson<McpKeyStatus>(
        "/api/mcp/key",
        { method: "GET" },
        "Could not load MCP status",
      ),
    generateKey: () =>
      requestJson<McpGeneratedKey>(
        "/api/mcp/key",
        { method: "POST" },
        "Could not generate MCP API key",
      ),
    revokeKey: async () => {
      await requestJson<{ status: string }>(
        "/api/mcp/key",
        { method: "DELETE" },
        "Could not revoke MCP API key",
      );
    },
    fetchInbox: () =>
      requestJson<McpInboxResponse>(
        "/api/mcp/inbox",
        { method: "GET" },
        "Could not fetch AI inbox",
      ),
    acknowledgeInbox: (opIds) =>
      requestJson<McpInboxAckResponse>(
        "/api/mcp/inbox/ack",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ opIds: [...opIds] }),
        },
        "Could not clear synced AI inbox entries",
      ),
    clearInbox: () =>
      requestJson<McpInboxAckResponse>(
        "/api/mcp/inbox/ack",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clearAll: true }),
        },
        "Could not clear AI inbox",
      ),
  };
}
