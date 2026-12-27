import {
  MCP_SNAPSHOT_FILE_NAME,
  type McpSnapshot,
  parseMcpSnapshot,
} from "../src/domain/mcp/index.ts";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_API_ROOT = "https://www.googleapis.com/drive/v3";
const DRIVE_RETIREMENT_MARKER_NAME =
  "__did-it-become-what-you-like.retirement.json";

export type GoogleTokenEnv = {
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
};

export function allowEmail(email: string, allowlist: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return allowlist.split(",").some((entry) =>
    entry.trim().toLowerCase() === normalized
  );
}

export type RefreshTokenResult =
  | {
    readonly ok: true;
    readonly accessToken: string;
    readonly expiresIn: number;
  }
  | { readonly ok: false; readonly reason: "invalid_grant" | "upstream_error" };

export async function refreshGoogleAccessToken(
  refreshToken: string,
  env: GoogleTokenEnv,
  fetcher: typeof fetch = fetch,
): Promise<RefreshTokenResult> {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return { ok: false, reason: "upstream_error" };
  }
  const response = await fetcher(GOOGLE_TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => undefined);

  const data = await response?.json<{
    access_token?: string;
    expires_in?: number;
    error?: string;
  }>().catch(() => null);

  if (data?.error === "invalid_grant") {
    return { ok: false, reason: "invalid_grant" };
  }
  if (
    !response?.ok || typeof data?.access_token !== "string" ||
    !data.access_token
  ) {
    return { ok: false, reason: "upstream_error" };
  }
  return {
    ok: true,
    accessToken: data.access_token,
    expiresIn: data.expires_in ?? 3600,
  };
}

export type McpDriveState =
  | { readonly status: "retired" }
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly snapshot: McpSnapshot }
  | { readonly status: "error"; readonly message: string };

type DriveListResponse = {
  readonly nextPageToken?: string;
  readonly incompleteSearch?: boolean;
  readonly files?: readonly {
    readonly id?: unknown;
    readonly name?: unknown;
    readonly modifiedTime?: unknown;
  }[];
};

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/**
 * Fetches retirement status and the flat MCP read snapshot from the caller's
 * Google Drive appDataFolder using at most two outbound HTTP requests.
 */
export async function readMcpDriveState(
  accessToken: string,
  fetcher: typeof fetch = fetch,
  retirementOnly = false,
): Promise<McpDriveState> {
  const query = `(name = '${
    escapeDriveQueryLiteral(MCP_SNAPSHOT_FILE_NAME)
  }' or name = '${
    escapeDriveQueryLiteral(DRIVE_RETIREMENT_MARKER_NAME)
  }') and trashed = false`;
  const listUrl = new URL(`${DRIVE_API_ROOT}/files`);
  listUrl.searchParams.set("spaces", "appDataFolder");
  listUrl.searchParams.set("q", query);
  listUrl.searchParams.set("pageSize", "10");
  listUrl.searchParams.set(
    "fields",
    "nextPageToken,incompleteSearch,files(id,name,modifiedTime)",
  );

  const listResponse = await fetcher(listUrl.toString(), {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => undefined);

  if (!listResponse) {
    return {
      status: "error",
      message: "Could not reach Google Drive. Try again shortly.",
    };
  }
  if (listResponse.status === 401) {
    return {
      status: "error",
      message:
        "Google Drive authorization was rejected. Reconnect Google Drive in the app.",
    };
  }
  if (!listResponse.ok) {
    return {
      status: "error",
      message: `Google Drive returned HTTP ${listResponse.status}.`,
    };
  }

  const listData = await listResponse.json<DriveListResponse>().catch(() =>
    null
  );
  if (
    !listData || !Array.isArray(listData.files) || listData.nextPageToken ||
    listData.incompleteSearch
  ) {
    return {
      status: "error",
      message: "Google Drive returned an unexpected file list response.",
    };
  }

  const hasRetirement = listData.files.some((file) =>
    file.name === DRIVE_RETIREMENT_MARKER_NAME
  );
  if (hasRetirement) {
    return { status: "retired" };
  }

  // Inbox operations need live authorization but no snapshot download.
  if (retirementOnly) return { status: "missing" };

  const snapshotFiles = listData.files.filter((file) =>
    file.name === MCP_SNAPSHOT_FILE_NAME && typeof file.id === "string"
  );
  if (snapshotFiles.length === 0) {
    return { status: "missing" };
  }
  if (snapshotFiles.length > 1) {
    return {
      status: "error",
      message:
        "Multiple MCP snapshot files were found in Google Drive. Open the app and run Sync now to repair it.",
    };
  }

  const fileId = snapshotFiles[0]!.id as string;
  const contentUrl = `${DRIVE_API_ROOT}/files/${
    encodeURIComponent(fileId)
  }?alt=media`;
  const fileResponse = await fetcher(contentUrl, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => undefined);

  if (!fileResponse) {
    return {
      status: "error",
      message: "Could not download the Drive snapshot. Try again shortly.",
    };
  }
  if (!fileResponse.ok) {
    return {
      status: "error",
      message:
        `Failed to read the Drive snapshot (HTTP ${fileResponse.status}).`,
    };
  }

  const body = await fileResponse.text().catch(() => null);
  if (body === null) {
    return {
      status: "error",
      message: "Could not read the Drive snapshot body.",
    };
  }

  try {
    return { status: "ok", snapshot: parseMcpSnapshot(body) };
  } catch {
    return {
      status: "error",
      message:
        "The Drive MCP snapshot is invalid or from an unsupported version. Open the app and sync to regenerate it.",
    };
  }
}
