import { DEFAULT_SCOPE, parseScope, SUPPORTED_SCOPES } from "./mcp-scopes.ts";
import {
  type EncryptedData,
  hashSessionToken,
  oauthChallenge,
  randomToken,
} from "./crypto.ts";
import { allowEmail } from "./mcp-drive.ts";
import {
  isMissingMcpTableError,
  type McpOAuthClientRow,
  type McpStore,
} from "./mcp-store.ts";

export type McpServerEnv = {
  readonly SERVER_ORIGIN: string;
  readonly ALLOWED_GOOGLE_EMAILS?: string;
  readonly ENCRYPTION_SECRET?: string;
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
};

export type AuthenticatedMcpPrincipal = {
  readonly userEmail: string;
  readonly keyId: string;
  readonly encryptedRefreshToken: EncryptedData;
  readonly scope: string;
  readonly lastUsedAt: number | null;
};

const CSRF_COOKIE = "__Host-mcp_oauth_csrf";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
const REFRESH_TOKEN_TTL_MS = 180 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_CIMD_BYTES = 16 * 1024;

function invalidScope(headers: Headers) {
  return jsonError(400, "invalid_scope", "Invalid bookkeeping scope", headers);
}

function repeated(params: URLSearchParams) {
  return new Set(params.keys()).size !== params.size;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function parseCookie(req: Request, name: string): string | undefined {
  const entry = req.headers.get("Cookie")?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  const value = entry?.slice(name.length + 1);
  return value && TOKEN_PATTERN.test(value) ? value : undefined;
}

function setCsrfCookie(value: string, maxAge: number): string {
  return `${CSRF_COOKIE}=${value}; Path=/; HttpOnly; Secure; Max-Age=${maxAge}; SameSite=Lax`;
}

export function mcpPublicCorsHeaders(): Headers {
  return new Headers({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, Accept, MCP-Protocol-Version, Mcp-Session-Id",
    "Access-Control-Expose-Headers": "WWW-Authenticate, MCP-Protocol-Version",
    "Access-Control-Max-Age": "600",
  });
}

function jsonError(
  status: number,
  error: string,
  description: string,
  headers: Headers,
): Response {
  return Response.json(
    { error, error_description: description },
    { status, headers },
  );
}

export function unauthorizedMcpResponse(
  serverOrigin: string,
  headers: Headers,
  description = "Bearer token required",
): Response {
  const origin = new URL(serverOrigin).origin;
  const resourceMetadataUrl =
    `${origin}/.well-known/oauth-protected-resource/mcp`;
  headers.set(
    "WWW-Authenticate",
    `Bearer resource_metadata="${resourceMetadataUrl}", scope="${DEFAULT_SCOPE}"`,
  );
  return jsonError(401, "invalid_token", description, headers);
}

function isValidRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || value.includes("#")) return false;
    if (url.protocol === "https:") return true;
    if (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isSafeCimdUrl(value: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") return undefined;
  if (url.username || url.password || value.includes("#")) return undefined;
  if (url.port && url.port !== "443") return undefined;
  const host = url.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.startsWith("[") ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
  ) {
    return undefined;
  }
  if (url.pathname === "/" || url.pathname === "") return undefined;
  return url;
}

async function resolveOAuthClient(
  clientId: string,
  mcpStore: McpStore,
  fetcher: typeof fetch,
): Promise<McpOAuthClientRow | null> {
  const stored = await mcpStore.getClient(clientId);
  if (stored) return stored;

  const cimdUrl = isSafeCimdUrl(clientId);
  if (!cimdUrl) return null;

  const response = await fetcher(cimdUrl.href, {
    method: "GET",
    headers: { Accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined);

  if (!response || !response.ok) return null;
  const contentLength = response.headers.get("Content-Length");
  if (contentLength !== null && Number(contentLength) > MAX_CIMD_BYTES) {
    return null;
  }
  const text = await response.text().catch(() => null);
  if (text === null || text.length > MAX_CIMD_BYTES) return null;

  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  const record = doc as Record<string, unknown>;
  if (record.client_id !== clientId) return null;
  if (
    !Array.isArray(record.redirect_uris) ||
    record.redirect_uris.length === 0 ||
    !record.redirect_uris.every((uri) =>
      typeof uri === "string" && isValidRedirectUri(uri)
    )
  ) {
    return null;
  }
  const scope = parseScope(
    record.scope === undefined ? DEFAULT_SCOPE : record.scope,
  );
  if (!scope) return null;
  const clientName = typeof record.client_name === "string" &&
      record.client_name.trim()
    ? record.client_name.trim().slice(0, 120)
    : cimdUrl.hostname;
  return {
    clientId,
    scope,
    clientName,
    redirectUris: record.redirect_uris as string[],
    tokenEndpointAuthMethod:
      typeof record.token_endpoint_auth_method === "string"
        ? record.token_endpoint_auth_method
        : "none",
    createdAt: Date.now(),
  };
}

function normalizeResource(
  resource: string | null | undefined,
  serverOrigin: string,
): { readonly ok: true; readonly value: string | null } | {
  readonly ok: false;
} {
  if (!resource) return { ok: true, value: null };
  try {
    const origin = new URL(serverOrigin).origin;
    const candidate = new URL(resource);
    if (
      candidate.origin === origin && !candidate.username &&
      !candidate.password &&
      !resource.includes("#") && !resource.includes("?") &&
      (candidate.pathname === "/mcp" ||
        candidate.pathname === "/mcp/" ||
        candidate.pathname === "/" ||
        candidate.pathname === "")
    ) {
      return { ok: true, value: `${origin}/mcp` };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

function validTarget(resource: string | null, origin: string) {
  return resource === null || resource === new URL(origin).origin + "/mcp";
}

async function readBoundedText(
  req: Request,
  maxBytes: number,
): Promise<string | null> {
  const lengthHeader = req.headers.get("Content-Length");
  if (lengthHeader !== null) {
    const parsed = Number(lengthHeader);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > maxBytes) {
      return null;
    }
  }
  const text = await req.text().catch(() => null);
  if (text === null) return null;
  const byteLength = new TextEncoder().encode(text).byteLength;
  return byteLength <= maxBytes ? text : null;
}

async function parseTokenParams(
  req: Request,
): Promise<Record<string, string> | null> {
  const body = await readBoundedText(req, MAX_BODY_BYTES);
  if (body === null) return null;
  const contentType =
    req.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  const params: Record<string, string> = {};

  if (contentType === "application/json") {
    try {
      const parsed = JSON.parse(body) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return null;
      }
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value !== "string") return null;
        params[key] = value;
      }
    } catch {
      return null;
    }
  } else {
    const form = new URLSearchParams(body);
    if (repeated(form)) return null;
    for (const [key, value] of form.entries()) {
      params[key] = value;
    }
  }

  const authHeader = req.headers.get("Authorization");
  if (!params.client_id && authHeader?.startsWith("Basic ")) {
    try {
      const decoded = atob(authHeader.slice(6).trim());
      const colon = decoded.indexOf(":");
      const rawClientId = colon === -1 ? decoded : decoded.slice(0, colon);
      if (rawClientId) params.client_id = decodeURIComponent(rawClientId);
    } catch {
      // Ignore malformed Basic header
    }
  }

  return params;
}

type Consent = {
  readonly clientName: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly state: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: string;
  readonly scope: string;
  readonly resource: string;
  readonly csrf: string;
  readonly error?: string;
};

function consentCookie(input: Consent) {
  return oauthChallenge(JSON.stringify([
    input.csrf,
    input.clientId,
    input.redirectUri,
    input.state,
    input.codeChallenge,
    input.codeChallengeMethod,
    input.scope,
    input.resource,
  ]));
}

async function renderAuthorizePage(input: Consent): Promise<Response> {
  const permissions = [
    input.scope.includes("bookkeeping:read") &&
    "Read all synced and pending bookkeeping data, including receipts, barcodes and products.",
    input.scope.includes("bookkeeping:write") &&
    "Queue expenses, receipts, barcode and product changes (including deletions), and cancel pending entries from any connected assistant.",
  ].filter(Boolean).join(" ");
  const destination = escapeHtml(new URL(input.redirectUri).origin);
  const hidden = (name: string, value: string) =>
    `<input type="hidden" name="${escapeHtml(name)}" value="${
      escapeHtml(value)
    }" />`;

  const errorHtml = input.error
    ? `<div class="error" role="alert">${escapeHtml(input.error)}</div>`
    : "";

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Connect AI Assistant</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: #101315;
      color: #E8EDF1;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      line-height: 1.45;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: #171B1F;
      border: 1px solid #3B4650;
      border-radius: 16px;
      padding: 24px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 20px;
      line-height: 1.3;
    }
    p {
      margin: 0 0 16px;
      color: #B7C0C8;
      font-size: 14px;
    }
    .meta {
      background: #1E2429;
      border: 1px solid #3B4650;
      border-radius: 8px;
      padding: 12px;
      margin-bottom: 16px;
      font-size: 13px;
      color: #B7C0C8;
      word-break: break-word;
    }
    .meta strong { color: #E8EDF1; }
    .error {
      background: #2D181A;
      border: 1px solid #FF9E9E;
      color: #FF9E9E;
      border-radius: 8px;
      padding: 12px;
      margin-bottom: 16px;
      font-size: 14px;
    }
    label {
      display: block;
      font-size: 14px;
      font-weight: 600;
      margin-bottom: 8px;
    }
    input[type="password"] {
      width: 100%;
      min-height: 48px;
      padding: 10px 12px;
      background: #1E2429;
      color: #E8EDF1;
      border: 1px solid #596875;
      border-radius: 8px;
      font-size: 16px;
      margin-bottom: 16px;
    }
    input[type="password"]:focus {
      outline: 2px solid #9AE8DA;
      outline-offset: 2px;
    }
    .actions {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    button {
      width: 100%;
      min-height: 48px;
      border-radius: 8px;
      border: 1px solid transparent;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }
    button.primary {
      background: #78DCCA;
      color: #0A211E;
    }
    button.secondary {
      background: #1E2429;
      color: #E8EDF1;
      border-color: #596875;
    }
    button:focus-visible {
      outline: 2px solid #9AE8DA;
      outline-offset: 2px;
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>Connect AI assistant</h1>
    <p>Paste your personal MCP API key from the app under <strong>Settings &rarr; AI assistant (MCP)</strong>.</p>
    <div class="meta">
      <div><strong>Client:</strong> ${escapeHtml(input.clientName)}</div>
      <div><strong>Redirect:</strong> ${destination}</div>
      <div><strong>Permissions:</strong> ${permissions}</div>
    </div>
    ${errorHtml}
    <form method="POST" action="/oauth/authorize">
      ${hidden("csrf", input.csrf)}
      ${hidden("client_id", input.clientId)}
      ${hidden("redirect_uri", input.redirectUri)}
      ${hidden("state", input.state)}
      ${hidden("code_challenge", input.codeChallenge)}
      ${hidden("code_challenge_method", input.codeChallengeMethod)}
      ${hidden("scope", input.scope)}
      ${hidden("resource", input.resource)}
      <label for="api_key">MCP API key</label>
      <input
        id="api_key"
        name="api_key"
        type="password"
        autocomplete="off"
        spellcheck="false"
        placeholder="mcpk_..."
      />
      <div class="actions">
        <button class="primary" type="submit" name="decision" value="approve">Approve connection</button>
        <button class="secondary" type="submit" name="decision" value="deny">Cancel</button>
      </div>
    </form>
  </main>
</body>
</html>`;

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  });
  const cookie = await consentCookie(input);
  headers.append("Set-Cookie", setCsrfCookie(cookie, 600));
  return new Response(html, {
    status: input.error ? 400 : 200,
    headers,
  });
}

function redirectWithParams(
  redirectUri: string,
  params: Record<string, string>,
  clearCsrf = false,
): Response {
  const target = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value) target.searchParams.set(key, value);
  }
  const headers = new Headers({
    Location: target.href,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  if (clearCsrf) headers.append("Set-Cookie", setCsrfCookie("", 0));
  return new Response(null, { status: 302, headers });
}

export function isMcpOAuthPath(path: string): boolean {
  return (
    path === "/.well-known/oauth-protected-resource" ||
    path === "/.well-known/oauth-protected-resource/mcp" ||
    path === "/.well-known/oauth-authorization-server" ||
    path === "/.well-known/oauth-authorization-server/mcp" ||
    path === "/.well-known/openid-configuration" ||
    path === "/.well-known/openid-configuration/mcp" ||
    path === "/oauth/register" ||
    path === "/oauth/authorize" ||
    path === "/oauth/token" ||
    path === "/oauth/revoke"
  );
}

export async function handleMcpOAuthRequest(
  req: Request,
  env: McpServerEnv,
  mcpStore: McpStore,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const headers = mcpPublicCorsHeaders();

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }

  const origin = new URL(env.SERVER_ORIGIN).origin;

  try {
    if (
      (path === "/.well-known/oauth-protected-resource" ||
        path === "/.well-known/oauth-protected-resource/mcp") &&
      req.method === "GET"
    ) {
      return Response.json(
        {
          resource: `${origin}/mcp`,
          authorization_servers: [origin],
          bearer_methods_supported: ["header"],
          scopes_supported: [...SUPPORTED_SCOPES],
        },
        { headers },
      );
    }

    if (
      (path === "/.well-known/oauth-authorization-server" ||
        path === "/.well-known/oauth-authorization-server/mcp" ||
        path === "/.well-known/openid-configuration" ||
        path === "/.well-known/openid-configuration/mcp") &&
      req.method === "GET"
    ) {
      return Response.json(
        {
          issuer: origin,
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          registration_endpoint: `${origin}/oauth/register`,
          revocation_endpoint: `${origin}/oauth/revoke`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          scopes_supported: [...SUPPORTED_SCOPES],
          authorization_response_iss_parameter_supported: true,
          client_id_metadata_document_supported: true,
        },
        { headers },
      );
    }

    if (path === "/oauth/register") {
      if (req.method !== "POST") {
        return jsonError(405, "method_not_allowed", "Use POST", headers);
      }
      const rawBody = await readBoundedText(req, MAX_BODY_BYTES);
      if (rawBody === null) {
        return jsonError(
          400,
          "invalid_request",
          "Request body too large or unreadable",
          headers,
        );
      }
      let payload: Record<string, unknown>;
      try {
        const parsed = JSON.parse(rawBody) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("invalid");
        }
        payload = parsed as Record<string, unknown>;
      } catch {
        return jsonError(400, "invalid_request", "Invalid JSON body", headers);
      }

      const scope = parseScope(
        payload.scope === undefined ? DEFAULT_SCOPE : payload.scope,
      );
      if (!scope) {
        return jsonError(
          400,
          "invalid_client_metadata",
          "Unsupported registration scope",
          headers,
        );
      }
      const redirectUris = payload.redirect_uris;
      if (
        !Array.isArray(redirectUris) ||
        redirectUris.length === 0 ||
        redirectUris.length > 20 ||
        !redirectUris.every((uri) =>
          typeof uri === "string" && isValidRedirectUri(uri)
        )
      ) {
        return jsonError(
          400,
          "invalid_redirect_uri",
          "redirect_uris must be a non-empty array of valid HTTPS or localhost URLs",
          headers,
        );
      }

      const clientName = typeof payload.client_name === "string" &&
          payload.client_name.trim()
        ? payload.client_name.trim().slice(0, 120)
        : "MCP client";
      const tokenAuthMethod = "none";

      const clientId = `mcp_client_${randomToken()}`;
      const createdAt = Date.now();
      await mcpStore.saveClient({
        scope,
        clientId,
        clientName,
        redirectUris: redirectUris as string[],
        tokenEndpointAuthMethod: tokenAuthMethod,
        createdAt,
      });

      return Response.json(
        {
          scope,
          client_id: clientId,
          client_name: clientName,
          redirect_uris: redirectUris,
          token_endpoint_auth_method: tokenAuthMethod,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          client_id_issued_at: Math.floor(createdAt / 1000),
        },
        { status: 201, headers },
      );
    }

    if (path === "/oauth/authorize") {
      if (req.method === "GET") {
        const responseType = url.searchParams.get("response_type");
        const clientId = url.searchParams.get("client_id") ?? "";
        const redirectUri = url.searchParams.get("redirect_uri") ?? "";
        const state = url.searchParams.get("state") ?? "";
        const codeChallenge = url.searchParams.get("code_challenge") ?? "";
        const codeChallengeMethod =
          url.searchParams.get("code_challenge_method") ?? "";
        if (repeated(url.searchParams)) {
          return jsonError(400, "invalid_request", "Repeated field", headers);
        }
        const normalizedResource = normalizeResource(
          url.searchParams.get("resource"),
          origin,
        );

        if (responseType !== "code") {
          return jsonError(
            400,
            "unsupported_response_type",
            "Only response_type=code is supported",
            headers,
          );
        }
        if (
          !clientId || !redirectUri || !isValidRedirectUri(redirectUri) ||
          codeChallengeMethod !== "S256" ||
          !PKCE_CHALLENGE_PATTERN.test(codeChallenge) ||
          !normalizedResource.ok
        ) {
          return jsonError(
            400,
            "invalid_request",
            "Missing or invalid OAuth authorization parameters (PKCE S256 required)",
            headers,
          );
        }

        const client = await resolveOAuthClient(clientId, mcpStore, fetcher);
        if (!client || !client.redirectUris.includes(redirectUri)) {
          return jsonError(
            400,
            "invalid_client",
            "Unknown client_id or unregistered redirect_uri",
            headers,
          );
        }

        const scope = parseScope(
          url.searchParams.get("scope") ?? client.scope,
          client.scope,
        );
        if (!scope) return invalidScope(headers);
        const csrf = randomToken();
        return renderAuthorizePage({
          clientName: client.clientName,
          redirectUri,
          clientId,
          state,
          codeChallenge,
          codeChallengeMethod,
          scope,
          resource: normalizedResource.value ?? "",
          csrf,
        });
      }

      if (req.method === "POST") {
        const rawBody = await readBoundedText(req, MAX_BODY_BYTES);
        if (rawBody === null) {
          return jsonError(
            400,
            "invalid_request",
            "Form body too large",
            headers,
          );
        }
        const form = new URLSearchParams(rawBody);
        const csrfCookie = parseCookie(req, CSRF_COOKIE);
        const csrfField = form.get("csrf") ?? "";
        if (
          !csrfCookie || !TOKEN_PATTERN.test(csrfField) || repeated(form)
        ) {
          return jsonError(
            400,
            "invalid_request",
            "Authorization form expired. Restart connection from your AI app.",
            headers,
          );
        }

        const clientId = form.get("client_id") ?? "";
        const redirectUri = form.get("redirect_uri") ?? "";
        const state = form.get("state") ?? "";
        const codeChallenge = form.get("code_challenge") ?? "";
        const codeChallengeMethod = form.get("code_challenge_method") ?? "";
        const scope = parseScope(form.get("scope"));
        if (!scope) return invalidScope(headers);
        const normalizedResource = normalizeResource(
          form.get("resource"),
          origin,
        );
        const decision = form.get("decision") ?? "";

        if (
          !clientId || !redirectUri || !isValidRedirectUri(redirectUri) ||
          codeChallengeMethod !== "S256" ||
          !PKCE_CHALLENGE_PATTERN.test(codeChallenge) ||
          !normalizedResource.ok
        ) {
          return jsonError(
            400,
            "invalid_request",
            "Invalid authorization parameters",
            headers,
          );
        }

        const client = await resolveOAuthClient(clientId, mcpStore, fetcher);
        if (!client || !client.redirectUris.includes(redirectUri)) {
          return jsonError(
            400,
            "invalid_client",
            "Unknown client_id or unregistered redirect_uri",
            headers,
          );
        }

        const consent = {
          clientName: client.clientName,
          redirectUri,
          clientId,
          state,
          codeChallenge,
          codeChallengeMethod,
          scope,
          resource: normalizedResource.value ?? "",
          csrf: csrfField,
        };
        if (
          !parseScope(scope, client.scope) ||
          csrfCookie !== await consentCookie(consent) ||
          (decision !== "approve" && decision !== "deny")
        ) {
          return jsonError(
            400,
            "invalid_request",
            "Restart authorization from your AI app.",
            headers,
          );
        }

        if (decision === "deny") {
          return redirectWithParams(
            redirectUri,
            {
              error: "access_denied",
              ...(state ? { state } : {}),
              iss: origin,
            },
            true,
          );
        }

        const apiKey = (form.get("api_key") ?? "").trim();
        const allowlist = env.ALLOWED_GOOGLE_EMAILS ?? "";
        const keyRecord = apiKey
          ? await mcpStore.getKeyByHash(await hashSessionToken(apiKey))
          : null;
        if (!keyRecord || !allowEmail(keyRecord.userEmail, allowlist)) {
          return renderAuthorizePage({
            ...consent,
            error:
              "Invalid or revoked MCP API key. Generate a fresh key in the app and try again.",
          });
        }

        const code = randomToken();
        await mcpStore.saveAuthCode({
          codeHash: await hashSessionToken(code),
          clientId,
          redirectUri,
          codeChallenge,
          scope,
          resource: normalizedResource.value,
          keyId: keyRecord.keyId,
          expiresAt: Date.now() + AUTH_CODE_TTL_MS,
        });

        return redirectWithParams(
          redirectUri,
          {
            code,
            ...(state ? { state } : {}),
            iss: origin,
          },
          true,
        );
      }

      return jsonError(405, "method_not_allowed", "Use GET or POST", headers);
    }

    if (path === "/oauth/token") {
      if (req.method !== "POST") {
        return jsonError(405, "method_not_allowed", "Use POST", headers);
      }
      const params = await parseTokenParams(req);
      if (!params) {
        return jsonError(
          400,
          "invalid_request",
          "Invalid token request body",
          headers,
        );
      }
      const allowlist = env.ALLOWED_GOOGLE_EMAILS ?? "";
      const grantType = params.grant_type;
      const now = Date.now();

      if (grantType === "authorization_code") {
        const code = params.code ?? "";
        const redirectUri = params.redirect_uri ?? "";
        const verifier = params.code_verifier ?? "";
        const clientId = params.client_id ?? "";
        if (!code || !redirectUri || !verifier || !clientId) {
          return jsonError(
            400,
            "invalid_request",
            "client_id, code, redirect_uri, and code_verifier are required",
            headers,
          );
        }
        const stored = await mcpStore.consumeAuthCode(
          await hashSessionToken(code),
          now,
        );
        if (!stored) {
          return jsonError(
            400,
            "invalid_grant",
            "Authorization code is invalid, expired, or already used",
            headers,
          );
        }
        if (
          stored.clientId !== clientId ||
          !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
          !validTarget(stored.resource, origin) ||
          stored.redirectUri !== redirectUri ||
          await oauthChallenge(verifier) !== stored.codeChallenge
        ) {
          return jsonError(
            400,
            "invalid_grant",
            "PKCE verification, client_id, or redirect_uri mismatch",
            headers,
          );
        }
        const grant = parseScope(stored.scope);
        const scope = grant && parseScope(params.scope ?? grant, grant);
        if (!scope) return invalidScope(headers);
        if (params.resource !== undefined) {
          const normalized = normalizeResource(params.resource, origin);
          if (
            !params.resource || !normalized.ok ||
            (stored.resource !== null && stored.resource !== normalized.value)
          ) {
            return jsonError(
              400,
              "invalid_target",
              "Requested resource does not match authorization grant",
              headers,
            );
          }
        }

        const keyRecord = await mcpStore.getKeyById(stored.keyId);
        if (!keyRecord || !allowEmail(keyRecord.userEmail, allowlist)) {
          return jsonError(
            400,
            "invalid_grant",
            "MCP API key has been revoked",
            headers,
          );
        }

        const familyId = randomToken();
        const accessToken = randomToken();
        const refreshToken = randomToken();
        await mcpStore.saveTokenPair(
          {
            tokenHash: await hashSessionToken(accessToken),
            tokenType: "access",
            familyId,
            clientId: stored.clientId,
            keyId: stored.keyId,
            scope,
            resource: stored.resource,
            expiresAt: now + ACCESS_TOKEN_TTL_MS,
          },
          {
            tokenHash: await hashSessionToken(refreshToken),
            tokenType: "refresh",
            familyId,
            clientId: stored.clientId,
            keyId: stored.keyId,
            scope,
            resource: stored.resource,
            expiresAt: now + REFRESH_TOKEN_TTL_MS,
          },
        );
        return Response.json(
          {
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
            refresh_token: refreshToken,
            scope,
          },
          { headers },
        );
      }

      if (grantType === "refresh_token") {
        const refreshToken = params.refresh_token ?? "";
        const clientId = params.client_id ?? "";
        if (!refreshToken) {
          return jsonError(
            400,
            "invalid_request",
            "refresh_token is required",
            headers,
          );
        }
        const refreshHash = await hashSessionToken(refreshToken);
        const existing = await mcpStore.getRefreshTokenWithKey(
          refreshHash,
          now,
        );
        if (!existing) {
          await mcpStore.revokeReplayedRefresh(refreshHash, clientId, now);
        }
        if (
          !existing || !validTarget(existing.resource, origin) ||
          (clientId && existing.clientId !== clientId) ||
          !allowEmail(existing.userEmail, allowlist)
        ) {
          return jsonError(
            400,
            "invalid_grant",
            "Refresh token is invalid, expired, or revoked",
            headers,
          );
        }

        if (
          params.resource !== undefined &&
          (!params.resource || !normalizeResource(params.resource, origin).ok)
        ) {
          return jsonError(400, "invalid_target", "Invalid resource", headers);
        }
        const grant = parseScope(existing.scope);
        const scope = grant && parseScope(params.scope ?? grant, grant);
        if (!scope) return invalidScope(headers);
        const nextAccessToken = randomToken();
        const nextRefreshToken = randomToken();
        const rotated = await mcpStore.rotateRefreshToken(
          refreshHash,
          {
            tokenHash: await hashSessionToken(nextAccessToken),
            tokenType: "access",
            familyId: existing.familyId,
            clientId: existing.clientId,
            keyId: existing.keyId,
            scope,
            resource: existing.resource,
            expiresAt: now + ACCESS_TOKEN_TTL_MS,
          },
          {
            tokenHash: await hashSessionToken(nextRefreshToken),
            tokenType: "refresh",
            familyId: existing.familyId,
            clientId: existing.clientId,
            keyId: existing.keyId,
            scope: existing.scope,
            resource: existing.resource,
            expiresAt: now + REFRESH_TOKEN_TTL_MS,
          },
          now,
        );
        if (!rotated) {
          await mcpStore.revokeReplayedRefresh(refreshHash, clientId, now);
          return jsonError(
            400,
            "invalid_grant",
            "Refresh token was already used or revoked",
            headers,
          );
        }
        return Response.json(
          {
            access_token: nextAccessToken,
            token_type: "Bearer",
            expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
            refresh_token: nextRefreshToken,
            scope,
          },
          { headers },
        );
      }

      return jsonError(
        400,
        "unsupported_grant_type",
        "Supported grant types are authorization_code and refresh_token",
        headers,
      );
    }

    if (path === "/oauth/revoke") {
      if (req.method !== "POST") {
        return jsonError(405, "method_not_allowed", "Use POST", headers);
      }
      const params = await parseTokenParams(req);
      if (params?.token) {
        await mcpStore.revokeTokenByHash(
          await hashSessionToken(params.token),
          params.client_id,
        );
      }
      return new Response(null, { status: 200, headers });
    }

    return jsonError(404, "not_found", "Not found", headers);
  } catch (error) {
    if (isMissingMcpTableError(error)) {
      return jsonError(
        503,
        "temporarily_unavailable",
        "MCP database tables are not initialized. Apply migration 0002_mcp.sql.",
        headers,
      );
    }
    return jsonError(
      500,
      "server_error",
      "MCP OAuth request failed",
      headers,
    );
  }
}

export async function authenticateMcpBearer(
  req: Request,
  env: McpServerEnv,
  mcpStore: McpStore,
): Promise<AuthenticatedMcpPrincipal | null> {
  const auth = req.headers.get("Authorization");
  if (!auth) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  if (!match) return null;
  const rawToken = match[1]!;
  const tokenHash = await hashSessionToken(rawToken);
  const allowlist = env.ALLOWED_GOOGLE_EMAILS ?? "";

  const oauthToken = await mcpStore.getAccessTokenWithKey(
    tokenHash,
    Date.now(),
  );
  if (oauthToken) {
    const scope = parseScope(oauthToken.scope);
    if (
      !scope || !validTarget(oauthToken.resource, env.SERVER_ORIGIN) ||
      !allowEmail(oauthToken.userEmail, allowlist)
    ) return null;
    return {
      userEmail: oauthToken.userEmail,
      keyId: oauthToken.keyId,
      encryptedRefreshToken: {
        ciphertext: oauthToken.ciphertext,
        iv: oauthToken.iv,
      },
      scope,
      lastUsedAt: oauthToken.lastUsedAt,
    };
  }

  const keyRow = await mcpStore.getKeyByHash(tokenHash);
  if (!keyRow || !allowEmail(keyRow.userEmail, allowlist)) return null;
  return {
    userEmail: keyRow.userEmail,
    keyId: keyRow.keyId,
    encryptedRefreshToken: {
      ciphertext: keyRow.ciphertext,
      iv: keyRow.iv,
    },
    scope: DEFAULT_SCOPE,
    lastUsedAt: keyRow.lastUsedAt,
  };
}
