import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { buildProductIdentifier } from "../src/domain/barcodes/index.ts";
import {
  buildMcpSnapshot,
  MCP_SNAPSHOT_FILE_NAME,
  type McpSnapshot,
  overlayInboxOnSnapshot,
} from "../src/domain/mcp/index.ts";
import {
  CURRENT_SCHEMA_VERSION,
  DATASET_FORMAT,
  UNCATEGORIZED_CATEGORY_ID,
} from "../src/domain/schema/index.ts";
import {
  encryptToken,
  hashSessionToken,
  oauthChallenge,
  randomToken,
} from "./crypto.ts";
import { EntryContextInput, getEntryContext } from "./mcp-entry-context.ts";
import type { McpStore } from "./mcp-store.ts";
import { handleRequest } from "./server.ts";
import type { SessionStore } from "./store.ts";
import { createTestDatabase } from "./test-database.ts";

const env = {
  FRONTEND_URL: "https://example.github.io/app/",
  SERVER_ORIGIN: "https://sync.example.workers.dev",
  GOOGLE_CLIENT_ID: "fixture-client",
  GOOGLE_CLIENT_SECRET: "fixture-secret",
  ALLOWED_GOOGLE_EMAILS: "alice@example.test, bob@example.test",
  ENCRYPTION_SECRET: "fixture-encryption-key".repeat(3),
};
const frontendOrigin = new URL(env.FRONTEND_URL).origin;
const DRIVE_RETIREMENT_MARKER_NAME =
  "__did-it-become-what-you-like.retirement.json";

let dispose: () => Promise<void>;
let db: D1Database;
let store: SessionStore;
let mcpStore: McpStore;

beforeAll(async () => {
  ({ db, store, mcpStore, dispose } = await createTestDatabase());
});

afterAll(async () => await dispose?.());

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM mcp_inbox"),
    db.prepare("DELETE FROM mcp_oauth_tokens"),
    db.prepare("DELETE FROM mcp_oauth_codes"),
    db.prepare("DELETE FROM mcp_oauth_clients"),
    db.prepare("DELETE FROM mcp_api_keys"),
    db.prepare("DELETE FROM sessions"),
  ]);
});

function makeSnapshot(
  label: string,
  projectId: string,
  currency: string,
): McpSnapshot {
  return buildMcpSnapshot(
    {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      format: DATASET_FORMAT,
      projects: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "project",
          id: projectId,
          name: `${label} Life`,
          defaultCurrency: currency,
          archived: false,
        },
      ],
      categories: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "category",
          id: UNCATEGORIZED_CATEGORY_ID,
          name: "Uncategorized",
          sortOrder: 0,
          archived: false,
          system: true,
        },
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "category",
          id: "cat-groceries",
          name: "Groceries",
          description: "Supermarket food and drinks",
          sortOrder: 1,
          archived: false,
          system: false,
        },
      ],
      expenses: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "expense",
          id: `exp-${label.toLowerCase()}-1`,
          projectId,
          categoryId: "cat-groceries",
          date: "2026-12-01",
          amount: "-100",
          currency,
          merchant: `${label} Market`,
          description: "Milk",
          source: "manual",
        },
      ],
      receipts: [],
      receiptPurchaseLines: [],
      receiptAdjustments: [],
      barcodeObservations: [],
      barcodeAssociations: [],
      productIdentifiers: [],
      products: [],
      devices: [],
      tombstones: [],
      retirementMarkers: [],
      revisions: [],
      settings: {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "portable-settings",
        id: "settings-portable",
        expenseDayBoundary: "03:00",
      },
    },
    1,
    "2026-12-01T00:00:00.000Z",
  );
}

async function seedSession(
  email: string,
  refreshToken: string,
): Promise<string> {
  const session = randomToken();
  const encrypted = await encryptToken(refreshToken, env.ENCRYPTION_SECRET);
  const now = Date.now();
  await store.saveHandoff(
    await hashSessionToken("ticket-" + session),
    "challenge",
    { ...encrypted, email },
    now + 60_000,
  );
  await store.establishSession(
    await hashSessionToken("ticket-" + session),
    "challenge",
    await hashSessionToken(session),
    now,
    now + 3600_000,
  );
  return `__Host-drive_session=${session}`;
}

function req(path: string, init?: RequestInit, fetcher?: typeof fetch) {
  return handleRequest(
    new Request(env.SERVER_ORIGIN + path, init),
    env,
    store,
    fetcher,
    mcpStore,
  );
}

function makeDriveFetcher(
  accounts: Record<string, {
    readonly snapshot?: McpSnapshot;
    readonly retired?: boolean;
    readonly invalidGrant?: boolean;
    readonly cimdDocs?: Record<string, unknown>;
  }>,
) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = input instanceof URL
      ? input
      : new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "oauth2.googleapis.com") {
      const body = new URLSearchParams(String(init?.body));
      const rt = body.get("refresh_token") ?? "";
      const account = accounts[rt];
      if (!account || account.invalidGrant) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return Response.json({ access_token: `access:${rt}`, expires_in: 3600 });
    }
    if (url.hostname === "www.googleapis.com") {
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      const rt = auth.replace(/^Bearer access:/, "");
      const account = accounts[rt];
      if (!account) return new Response(null, { status: 401 });

      if (url.pathname === "/drive/v3/files") {
        const files = [];
        if (account.retired) {
          files.push({
            id: "ret-1",
            name: DRIVE_RETIREMENT_MARKER_NAME,
            modifiedTime: "2026-12-10T00:00:00Z",
          });
        }
        if (account.snapshot) {
          files.push({
            id: `snap-${rt}`,
            name: MCP_SNAPSHOT_FILE_NAME,
            modifiedTime: "2026-12-10T00:00:00Z",
          });
        }
        return Response.json({ files });
      }
      if (url.pathname.startsWith("/drive/v3/files/snap-")) {
        return new Response(JSON.stringify(account.snapshot), {
          headers: { "Content-Type": "application/json" },
        });
      }
    }
    const cimd = Object.values(accounts).find((a) => a.cimdDocs)?.cimdDocs;
    if (cimd && url.href in cimd) {
      return Response.json(cimd[url.href]);
    }
    throw new Error(`Unexpected fetch URL: ${url.href}`);
  });
}

async function rpcCall(
  bearer: string,
  method: string,
  params?: Record<string, unknown>,
  fetcher?: typeof fetch,
) {
  return req(
    "/mcp",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    },
    fetcher,
  );
}

test("PWA MCP key lifecycle enforces Origin/cookie, never leaks raw key on GET, and revokes on rotation/delete", async () => {
  const aliceCookie = await seedSession("alice@example.test", "rt-alice");

  expect(
    (await req("/api/mcp/key", {
      method: "GET",
      headers: { Origin: "https://evil.example", Cookie: aliceCookie },
    })).status,
  ).toBe(403);
  expect(
    (await req("/api/mcp/key", {
      method: "GET",
      headers: { Origin: frontendOrigin },
    })).status,
  ).toBe(401);

  const initialStatus = await (await req("/api/mcp/key", {
    method: "GET",
    headers: { Origin: frontendOrigin, Cookie: aliceCookie },
  })).json<
    { configured: boolean; mcpEndpoint: string; pendingInboxCount: number }
  >();
  expect(initialStatus).toEqual({
    configured: false,
    mcpEndpoint: `${env.SERVER_ORIGIN}/mcp`,
    pendingInboxCount: 0,
  });

  const createdRes = await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: aliceCookie },
  });
  expect(createdRes.status).toBe(201);
  const created = await createdRes.json<
    { apiKey: string; keyPrefix: string }
  >();
  expect(created.apiKey).toMatch(/^mcpk_/);

  const afterStatus = await (await req("/api/mcp/key", {
    method: "GET",
    headers: { Origin: frontendOrigin, Cookie: aliceCookie },
  })).json<Record<string, unknown>>();
  expect(afterStatus.configured).toBe(true);
  expect(afterStatus.keyPrefix).toBe(created.keyPrefix);
  expect("apiKey" in afterStatus).toBe(false);

  const rotated = await (await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: aliceCookie },
  })).json<{ apiKey: string }>();
  expect(rotated.apiKey).not.toBe(created.apiKey);

  // Old key is immediately rejected on /mcp
  expect((await rpcCall(created.apiKey, "ping")).status).toBe(401);
  expect((await rpcCall(rotated.apiKey, "ping")).status).toBe(200);

  // Revoke removes key
  expect(
    (await req("/api/mcp/key", {
      method: "DELETE",
      headers: { Origin: frontendOrigin, Cookie: aliceCookie },
    })).status,
  ).toBe(200);
  expect((await rpcCall(rotated.apiKey, "ping")).status).toBe(401);
});

test("full OAuth 2.1 flow with DCR, CSRF, PKCE S256, refresh rotation, and revocation on key delete", async () => {
  const aliceCookie = await seedSession("alice@example.test", "rt-alice");
  const created = await (await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: aliceCookie },
  })).json<{ apiKey: string }>();

  // Unauthenticated /mcp returns RFC 9728 WWW-Authenticate challenge
  const challenge = await req("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get("WWW-Authenticate")).toContain(
    `${env.SERVER_ORIGIN}/.well-known/oauth-protected-resource/mcp`,
  );

  const prm = await (await req("/.well-known/oauth-protected-resource/mcp"))
    .json<{ resource: string; authorization_servers: string[] }>();
  expect(prm.resource).toBe(`${env.SERVER_ORIGIN}/mcp`);
  expect(prm.authorization_servers).toEqual([env.SERVER_ORIGIN]);

  const asMeta = await (await req("/.well-known/oauth-authorization-server"))
    .json<
      {
        issuer: string;
        registration_endpoint: string;
        authorization_response_iss_parameter_supported: boolean;
        token_endpoint_auth_methods_supported: string[];
      }
    >();
  expect(asMeta.issuer).toBe(env.SERVER_ORIGIN);
  expect(asMeta.authorization_response_iss_parameter_supported).toBe(true);
  expect(asMeta.token_endpoint_auth_methods_supported).toEqual(["none"]);
  expect(
    (await req("/.well-known/oauth-authorization-server/mcp")).status,
  ).toBe(200);

  // DCR
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const dcr = await (await req("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Test AI Client",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "client_secret_basic",
    }),
  })).json<{ client_id: string; token_endpoint_auth_method: string }>();
  expect(dcr.token_endpoint_auth_method).toBe("none");

  const verifier = randomToken();
  const codeChallenge = await oauthChallenge(verifier);
  const authGet = await req(
    "/oauth/authorize?" + new URLSearchParams({
      response_type: "code",
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      state: "state-123",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      resource: `${env.SERVER_ORIGIN}/mcp/`,
    }),
  );
  expect(authGet.status).toBe(200);
  const csp = authGet.headers.get("Content-Security-Policy") ?? "";
  expect(csp).not.toContain("form-action");
  expect(csp).toContain("base-uri 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  const html = await authGet.text();
  const csrfMatch = /name="csrf"\s+value="([^"]+)"/.exec(html);
  expect(csrfMatch).not.toBeNull();
  const csrf = csrfMatch![1]!;
  const csrfCookie = authGet.headers.get("Set-Cookie")?.split(";")[0] ?? "";

  // Wrong API key re-renders form with 400
  const badKeyRes = await req("/oauth/authorize", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: csrfCookie,
    },
    body: new URLSearchParams({
      csrf,
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      state: "state-123",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      scope: "bookkeeping:read bookkeeping:write",
      resource: `${env.SERVER_ORIGIN}/mcp`,
      api_key: "mcpk_wrong",
      decision: "approve",
    }),
  });
  expect(badKeyRes.status).toBe(400);

  // Valid API key issues code with iss parameter
  const approved = await req("/oauth/authorize", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: csrfCookie,
    },
    body: new URLSearchParams({
      csrf,
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      state: "state-123",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      scope: "bookkeeping:read bookkeeping:write",
      resource: `${env.SERVER_ORIGIN}/mcp`,
      api_key: created.apiKey,
      decision: "approve",
    }),
  });
  expect(approved.status).toBe(302);
  const callbackUrl = new URL(approved.headers.get("Location")!);
  expect(callbackUrl.searchParams.get("state")).toBe("state-123");
  expect(callbackUrl.searchParams.get("iss")).toBe(env.SERVER_ORIGIN);
  const code = callbackUrl.searchParams.get("code")!;

  // Bad PKCE verifier fails and consumes the single-use code
  const badToken = await req("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      code_verifier: randomToken(),
    }),
  });
  expect(badToken.status).toBe(400);

  // Re-using the consumed code fails
  const replay = await req("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  expect(replay.status).toBe(400);

  // Fresh authorize + valid token exchange
  const authGet2 = await req(
    "/oauth/authorize?" + new URLSearchParams({
      response_type: "code",
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    }),
  );
  const html2 = await authGet2.text();
  const csrf2 = /name="csrf"\s+value="([^"]+)"/.exec(html2)![1]!;
  const cookie2 = authGet2.headers.get("Set-Cookie")?.split(";")[0] ?? "";
  const approved2 = await req("/oauth/authorize", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookie2,
    },
    body: new URLSearchParams({
      csrf: csrf2,
      scope: "bookkeeping:read bookkeeping:write",
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      api_key: created.apiKey,
      decision: "approve",
    }),
  });
  const code2 = new URL(approved2.headers.get("Location")!).searchParams.get(
    "code",
  )!;
  const tokens = await (await req("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code2,
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  })).json<{ access_token: string; refresh_token: string }>();

  expect((await rpcCall(tokens.access_token, "ping")).status).toBe(200);

  // Refresh token rotation
  const refreshed = await (await req("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: dcr.client_id,
    }),
  })).json<{ access_token: string; refresh_token: string }>();
  expect(refreshed.access_token).not.toBe(tokens.access_token);
  expect((await rpcCall(refreshed.access_token, "ping")).status).toBe(200);

  // Old refresh token is single-use
  expect(
    (await req("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: dcr.client_id,
      }),
    })).status,
  ).toBe(400);

  // Revoking parent MCP key kills OAuth access token immediately
  await req("/api/mcp/key", {
    method: "DELETE",
    headers: { Origin: frontendOrigin, Cookie: aliceCookie },
  });
  expect((await rpcCall(refreshed.access_token, "ping")).status).toBe(401);
});

test("CIMD validates public HTTPS client metadata and rejects localhost/IP URLs", async () => {
  const cimdUrl = "https://assistant.example.test/oauth/client.json";
  const fetcher = makeDriveFetcher({
    "rt-alice": {
      cimdDocs: {
        [cimdUrl]: {
          client_id: cimdUrl,
          client_name: "External CIMD Client",
          redirect_uris: ["https://assistant.example.test/callback"],
        },
      },
    },
  });
  const challenge = await oauthChallenge(randomToken());

  const ok = await req(
    "/oauth/authorize?" + new URLSearchParams({
      response_type: "code",
      client_id: cimdUrl,
      redirect_uri: "https://assistant.example.test/callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
    }),
    undefined,
    fetcher,
  );
  expect(ok.status).toBe(200);
  expect(await ok.text()).toContain("External CIMD Client");

  const blocked = await req(
    "/oauth/authorize?" + new URLSearchParams({
      response_type: "code",
      client_id: "https://127.0.0.1/client.json",
      redirect_uri: "https://assistant.example.test/callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
    }),
    undefined,
    fetcher,
  );
  expect(blocked.status).toBe(400);
});

test("short multilingual clues use repeat purchases without assuming notes, a price, or a branch", () => {
  const snapshot = makeSnapshot("Alice", "proj-home", "SEK");
  const base = snapshot.expenses[0];
  snapshot.categories.push({
    ...snapshot.categories.find((c) => !c.system)!,
    id: "coffee",
    name: "Coffee",
  });
  snapshot.expenses = [
    {
      ...base,
      id: "first",
      merchant: "Hemköp",
      description: "A long note that should not be returned",
    },
    {
      ...base,
      id: "second",
      merchant: "Hemköp",
      date: "2026-12-03",
      amount: "-89.5",
    },
    {
      ...base,
      id: "third",
      merchant: "Hemköp",
      description: "咖啡豆",
      categoryId: "coffee",
    },
    {
      ...base,
      id: "fourth",
      merchant: "Hemköp",
      description: "手沖咖啡",
      categoryId: "coffee",
    },
    { ...base, id: "fifth", merchant: "America", description: "Coffee" },
  ];
  const context = getEntryContext(
    EntryContextInput.parse({
      items: [
        { merchant: "hemkop", description: "咖啡", amount: "-35" },
        { merchant: "HEMKÖP" },
        { merchant: "ICA" },
        { description: "咖啡" },
        {
          merchant: "hemkop",
          description: "milk",
          amount: "-89.50",
          currency: "SEK",
        },
      ],
      date: "2026-12-03",
    }),
    overlayInboxOnSnapshot(snapshot, []),
    new Date(),
  );
  expect(context.suggestions[0]).toMatchObject({
    projectId: "proj-home",
    currency: "SEK",
    categoryId: "coffee",
    matchedPurchases: 2,
    matchedBy: "merchant and item",
    evidence: [{ merchant: "Hemköp", purchases: 2 }],
  });
  expect(context.suggestions[1].categoryId).toBeUndefined();
  expect(context.suggestions[2].matchedPurchases).toBe(0);
  expect(context.suggestions[3].categoryId).toBe("coffee");
  expect(context.suggestions[3].evidence[0].merchant).toBeUndefined();
  expect(context.suggestions[4].possibleDuplicates).toMatchObject([{
    recordId: "second",
    pending: false,
  }]);
  expect(JSON.stringify(context)).not.toMatch(/A long note|-89.5|-100|手沖/);
});

test("travel context respects active projects, currency conflicts and the local day boundary", () => {
  const snapshot = makeSnapshot("Alice", "home", "SEK");
  const base = snapshot.expenses[0];
  snapshot.projects.push({
    ...snapshot.projects[0],
    id: "travel",
    name: "Taipei",
    defaultCurrency: "TWD",
  }, { ...snapshot.projects[0], id: "old", archived: true });
  snapshot.categories.push({
    ...snapshot.categories.find((c) => !c.system)!,
    id: "hidden",
    archived: true,
  });
  snapshot.expenses.push(
    { ...base, id: "other", projectId: "travel", currency: "TWD" },
    { ...base, id: "archived", merchant: "Hidden", projectId: "old" },
    { ...base, id: "retired", merchant: "Hidden", categoryId: "hidden" },
    {
      ...base,
      id: "trip1",
      merchant: "全家",
      projectId: "travel",
      currency: "TWD",
    },
    {
      ...base,
      id: "trip2",
      merchant: "全家",
      projectId: "travel",
      currency: "TWD",
    },
  );
  const when = new Date("2026-12-30T00:55:00Z");
  const ledger = overlayInboxOnSnapshot(snapshot, []);
  const context = getEntryContext(
    {
      timeZone: "Europe/Stockholm",
      items: [
        { merchant: "Alice Market" },
        { merchant: "Hidden" },
        { merchant: "全家" },
        { merchant: "全家", currency: "USD" },
      ],
    },
    ledger,
    when,
  );
  expect(context.defaultDate).toBe("2026-12-29");
  expect(context.localDate).toBe("2026-12-30");
  expect(context.localTime).toBe("01:55");
  expect(
    getEntryContext({ date: "2026-12-12" }, ledger, when, "Europe/Stockholm")
      .localTime,
  ).toBeUndefined();
  expect(context.suggestions[0].projectId).toBeUndefined();
  expect(context.suggestions[0].currency).toBeUndefined();
  expect(context.suggestions[1].evidence).toEqual([]);
  expect(context.suggestions[2]).toMatchObject({
    projectId: "travel",
    currency: "TWD",
    categoryId: "cat-groceries",
  });
  expect(context.suggestions[3].currency).toBe("USD");
  expect(context.projects).toHaveLength(2);
  expect(context.categories.map((c) => c.id)).not.toContain("hidden");
  expect(getEntryContext({ timeZone: "Asia/Taipei" }, ledger, when).defaultDate)
    .toBe("2026-12-30");
  expect(
    getEntryContext(
      { timeZone: "Europe/Stockholm", date: "2026-12-14" },
      ledger,
      when,
    ).defaultDate,
  ).toBe("2026-12-14");
  expect(getEntryContext({}, ledger, when).defaultDate).toBeUndefined();
  expect(EntryContextInput.safeParse({ timeZone: "Home town" }).success).toBe(
    false,
  );
  expect(
    getEntryContext(
      { projectId: "home", items: [{ merchant: "Alice Market" }] },
      ledger,
      when,
    ).suggestions[0],
  ).toMatchObject({ projectId: "home", currency: "SEK" });
});

test("spoken shorthand can cross fields and classify a known item bought somewhere new", () => {
  const snapshot = makeSnapshot("Alice", "home", "SEK");
  const base = snapshot.expenses[0];
  snapshot.categories.push({
    ...snapshot.categories.find((c) => !c.system)!,
    id: "transit",
    name: "Transport",
  });
  snapshot.expenses = [
    base,
    { ...base, id: "second", merchant: "ICA Maxi" },
    {
      ...base,
      id: "third",
      merchant: "SL",
      description: "Bussbiljett",
      categoryId: "transit",
    },
    {
      ...base,
      id: "fourth",
      merchant: "SL",
      description: "Pendeltåg",
      categoryId: "transit",
    },
  ];
  const clues = getEntryContext(
    {
      date: "2026-12-01",
      items: [
        { merchant: "Milk", amount: "-100" },
        { description: "SL", amount: "-100" },
        { merchant: "Coop", description: "Milk" },
        { merchant: "SL", description: "Milk" },
        { amount: "-100" },
      ],
    },
    overlayInboxOnSnapshot(snapshot, []),
    new Date(),
  );
  expect(clues.suggestions[0]).toMatchObject({
    categoryId: "cat-groceries",
    matchedBy: "item",
    matchedPurchases: 2,
  });
  expect(clues.suggestions[1]).toMatchObject({
    categoryId: "transit",
    matchedBy: "merchant",
  });
  expect(clues.suggestions[2]).toMatchObject({
    categoryId: "cat-groceries",
    matchedBy: "item",
  });
  expect(clues.suggestions[3]).toMatchObject({
    categoryId: "cat-groceries",
    matchedBy: "item",
  });
  expect(JSON.stringify(clues)).not.toMatch(
    /ICA Maxi|Alice Market|Bussbiljett|Pendeltåg/,
  );
  expect(clues.suggestions[4]).toMatchObject({
    projectId: "home",
    currency: "SEK",
    evidence: [],
  });
  expect(clues.suggestions[4].categoryId).toBeUndefined();
  expect(clues.suggestions[0].possibleDuplicates.map((d) => d.recordId))
    .toEqual(["exp-alice-1", "second"]);
  expect(clues.suggestions[1].possibleDuplicates.map((d) => d.recordId))
    .toEqual(["third", "fourth"]);
  snapshot.expenses[0].currency = "EUR";
  snapshot.expenses[1].currency = "EUR";
  const abroad = getEntryContext(
    { items: [{ merchant: "Coop", description: "Milk" }] },
    overlayInboxOnSnapshot(snapshot, []),
    new Date(),
  );
  expect(abroad.suggestions[0]).toMatchObject({
    currency: "SEK",
    evidence: [],
  });
});

test("short requests distinguish a regular price at a mixed shop without inventing a purchase from the price alone", () => {
  const snapshot = makeSnapshot("Alice", "home", "SEK");
  const base = snapshot.expenses[0];
  snapshot.categories.push({
    ...snapshot.categories.find((category) => !category.system)!,
    id: "coffee",
    name: "Coffee",
  });
  const cup = {
    ...base,
    description: "Espresso",
    amount: "-35",
    categoryId: "coffee",
  };
  snapshot.expenses.push({ ...cup, id: "a" }, {
    ...cup,
    id: "b",
    date: "2026-12-02",
  });
  function categoryFor(hint: unknown) {
    return getEntryContext(
      EntryContextInput.parse({ items: [hint] }),
      overlayInboxOnSnapshot(snapshot, []),
      new Date(),
    ).suggestions[0];
  }
  expect(categoryFor({ merchant: "Alice", amount: "-35.00" })).toMatchObject({
    categoryId: "coffee",
    sameAmountPurchases: 2,
  });
  expect(categoryFor({ amount: "-35" }).categoryId).toBeUndefined();
  expect(categoryFor({ merchant: "Alice", amount: "-40" }).categoryId)
    .toBeUndefined();
  expect(
    categoryFor({ merchant: "Alice", amount: "-35", currency: "EUR" })
      .categoryId,
  ).toBeUndefined();
  snapshot.expenses.push({ ...base, amount: "-35", id: "other" });
  expect(categoryFor({ merchant: "Alice", amount: "-35" }).categoryId)
    .toBeUndefined();
});

test("explicit repeats respect the reference day, a changed price, ambiguous matches and itemized purchases", () => {
  const snapshot = makeSnapshot("Alice", "home", "SEK");
  const base = {
    ...snapshot.expenses[0],
    merchant: "Café Göteborg",
    description: "拿鐵",
    time: "08:12",
    amount: "-42",
  };
  snapshot.expenses = [base, { ...base, id: "b", date: "2026-12-02" }];
  const when = new Date("2026-12-02T23:15:00Z");
  const lookup = (
    item: unknown,
    timeZone: string | undefined = "Europe/Stockholm",
  ) =>
    getEntryContext(
      EntryContextInput.parse({ items: [item], timeZone }),
      overlayInboxOnSnapshot(snapshot, []),
      when,
    );
  const hint = { description: "拿鐵", repeat: "yesterday" };
  const context = lookup(hint);
  expect(context.localDate).toBe("2026-12-03");
  expect(context.defaultDate).toBe("2026-12-02");
  expect(context.suggestions[0]).toMatchObject({
    repeat: {
      status: "match",
      sourceDate: "2026-12-02",
      pending: false,
      entry: {
        projectId: "home",
        categoryId: "cat-groceries",
        merchant: "Café Göteborg",
        description: "拿鐵",
        amount: "-42",
        currency: "SEK",
      },
    },
    possibleDuplicates: [{ recordId: "b" }],
  });
  expect(JSON.stringify(context)).not.toContain("08:12");
  expect(
    lookup({ merchant: "Cafe Goteborg", repeat: "usual" }).suggestions[0]
      .repeat,
  ).toMatchObject({ status: "match", entry: { amount: "-42" } });
  expect(lookup({ ...hint, amount: "-45" }).suggestions[0]).toMatchObject({
    repeat: { status: "match", entry: { amount: "-45" } },
    possibleDuplicates: [],
  });
  expect(lookup({ ...hint, merchant: "ICA" }).suggestions[0].repeat).toEqual({
    status: "no_match",
  });
  expect(lookup({ repeat: "2026-12-01" }).suggestions[0].repeat).toMatchObject({
    status: "match",
    sourceDate: "2026-12-01",
  });
  expect(lookup({ description: "拿鐵" }).suggestions[0].repeat).toBeUndefined();
  expect(
    getEntryContext(
      { items: [hint] },
      overlayInboxOnSnapshot(snapshot, []),
      when,
    ).suggestions[0].repeat,
  ).toEqual({ status: "need_local_date" });
  snapshot.expenses.push({
    ...base,
    id: "c",
    date: "2026-12-02",
    amount: "-51",
    time: undefined,
  });
  for (const repeat of ["last", "usual", "yesterday"]) {
    const result = lookup({ ...hint, repeat }).suggestions[0].repeat;
    expect(result).toMatchObject({
      status: "ambiguous",
      choices: [{ amount: "-42" }, { amount: "-51" }],
    });
    expect(result).not.toHaveProperty("entry");
  }
  expect(
    lookup({ ...hint, repeat: "usual", amount: "-56" }).suggestions[0].repeat,
  ).toMatchObject({ status: "match", entry: { amount: "-56" } });
  snapshot.receipts.push({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "receipt",
    id: "parent",
    date: "2026-12-03",
    merchant: base.merchant,
    currency: "SEK",
    projectId: "home",
    printedTotal: "-110",
  });
  snapshot.receiptPurchaseLines.push({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "receipt-purchase-line",
    id: "line",
    receiptId: "parent",
    description: "拿鐵",
    lineTotal: "-42",
    categoryId: base.categoryId,
    projectId: "home",
  });
  const receipt = getEntryContext(
    { items: [{ ...hint, repeat: "last" }], date: "2026-12-04" },
    overlayInboxOnSnapshot(snapshot, []),
    when,
  ).suggestions[0].repeat;
  expect(receipt).toEqual({
    status: "check_receipt",
    sourceDate: "2026-12-03",
  });
});

test("tool metadata can supply a local date without passing location to the ledger or model", async () => {
  const cookie = await seedSession("alice@example.test", "rt-alice");
  const key = (await (await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: cookie },
  })).json<{ apiKey: string }>()).apiKey;
  const snapshot = makeSnapshot("Alice", "home", "SEK");
  const fetcher = makeDriveFetcher({ "rt-alice": { snapshot } });
  const get = async (
    name: string,
    timezone: unknown,
    args: Record<string, unknown> = {},
  ) => {
    const response = await (await rpcCall(key, "tools/call", {
      name,
      arguments: args,
      _meta: {
        "openai/userLocation": {
          city: "Private town",
          timezone,
          latitude: 55.01234,
        },
      },
    }, fetcher)).json<
      {
        result: {
          structuredContent: { defaultDate?: string; localDate?: string };
          isError?: boolean;
        };
      }
    >();
    expect(response.result.isError).toBeFalsy();
    expect(JSON.stringify(response.result)).not.toMatch(
      /Private town|55.01234|Pacific\//,
    );
    return response.result.structuredContent;
  };
  const hints = await get("get_entry_context", "Pacific/Kiritimati");
  const expected = getEntryContext(
    { timeZone: "Pacific/Kiritimati" },
    overlayInboxOnSnapshot(snapshot, []),
    new Date(),
  );
  expect(hints.defaultDate).toBe(expected.defaultDate);
  expect(hints.localDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect((await get("list_projects", "Pacific/Kiritimati")).defaultDate).toBe(
    hints.defaultDate,
  );
  expect(
    (await get("get_entry_context", "Pacific/Kiritimati", {
      date: "2026-03-20",
    })).defaultDate,
  ).toBe("2026-03-20");
  expect(
    (await get("get_entry_context", "Pacific/Kiritimati", {
      timeZone: "Pacific/Honolulu",
    })).defaultDate,
  ).toBe(
    getEntryContext(
      { timeZone: "Pacific/Honolulu" },
      overlayInboxOnSnapshot(snapshot, []),
      new Date(),
    ).defaultDate,
  );
  expect((await get("get_entry_context", "unknown-city")).defaultDate)
    .toBeUndefined();
  expect((await get("get_entry_context", {})).defaultDate).toBeUndefined();
  expect(await mcpStore.listInbox("alice@example.test", 100)).toHaveLength(0);
});

test("a repeat purchase needs one lookup and one write, and a retry is safe", async () => {
  const cookie = await seedSession("alice@example.test", "rt-alice");
  const key = (await (await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: cookie },
  })).json<{ apiKey: string }>()).apiKey;
  const snapshot = makeSnapshot("Alice", "home", "SEK");
  const earlier = {
    ...snapshot.expenses[0],
    date: "2020-12-01",
    merchant: "Hemköp",
  };
  snapshot.expenses = [earlier, {
    ...earlier,
    id: "prior",
    date: "2020-12-03",
    amount: "-47.6",
  }];
  const fetcher = makeDriveFetcher({ "rt-alice": { snapshot } });
  async function call<T>(name: string, args: Record<string, unknown>) {
    const res = await (await rpcCall(
      key,
      "tools/call",
      { name, arguments: args },
      fetcher,
    )).json<{ result: { isError?: boolean; structuredContent: T } }>();
    expect(res.result.isError).toBeFalsy();
    return res.result.structuredContent;
  }
  // The host interprets "Hemköp 89,50" in a bookkeeping conversation.
  const item = { merchant: "Hemköp", amount: "-89.5" };
  const request = {
    items: [item],
    timeZone: "Europe/Stockholm",
  };
  const result = await call<ReturnType<typeof getEntryContext>>(
    "get_entry_context",
    request,
  );
  expect(result.suggestions[0]).toMatchObject({
    projectId: "home",
    categoryId: "cat-groceries",
    currency: "SEK",
    possibleDuplicates: [],
  });
  expect(result.defaultDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(await mcpStore.listInbox("alice@example.test", 100)).toHaveLength(0);
  const { projectId, categoryId, currency } = result.suggestions[0];
  const args = {
    ...item,
    projectId,
    categoryId,
    currency,
    date: result.defaultDate,
    idempotencyKey: "request-47",
  };
  const queued = await call<{ opId: string; entry: unknown }>(
    "add_expense",
    args,
  );
  expect(queued.entry).toMatchObject({
    ...item,
    description: "",
    categoryId: "cat-groceries",
    projectId: "home",
    currency: "SEK",
    date: result.defaultDate,
  });
  // Each tool request reads the Drive projection once.
  expect(
    fetcher.mock.calls.filter(([url]) => String(url).includes("/files/snap-")),
  ).toHaveLength(2);
  const check = await call<ReturnType<typeof getEntryContext>>(
    "get_entry_context",
    { ...request, date: result.defaultDate },
  );
  expect(check.suggestions[0].possibleDuplicates).toMatchObject([{
    pending: true,
  }]);
  expect(await call("add_expense", args)).toMatchObject({
    opId: queued.opId,
    status: "already_queued",
  });
  expect(await mcpStore.listInbox("alice@example.test", 100)).toHaveLength(1);

  // "Same Hemköp as last time" can reference the pending entry, without
  // asking for its price, searching the whole ledger or copying its date.
  const day = new Date(result.defaultDate + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + 1);
  const tomorrow = day.toISOString().slice(0, 10);
  const next = await call<ReturnType<typeof getEntryContext>>(
    "get_entry_context",
    {
      date: tomorrow,
      items: [{ merchant: "Hemköp", repeat: "last" }],
    },
  );
  const repeat = next.suggestions[0].repeat;
  expect(repeat).toMatchObject({
    status: "match",
    sourceDate: result.defaultDate,
    pending: true,
    entry: { amount: "-89.5" },
  });
  if (repeat?.status !== "match") throw new Error("Missing match");
  const repeated = await call<{ entry: unknown }>("add_expense", {
    ...repeat.entry,
    date: next.defaultDate,
    idempotencyKey: "request-48",
  });
  expect(repeated.entry).toMatchObject({
    ...item,
    date: tomorrow,
    projectId: "home",
    categoryId: "cat-groceries",
    currency: "SEK",
  });
  expect(await mcpStore.listInbox("alice@example.test", 100)).toHaveLength(2);
});

test("multi-user isolation, read-after-write overlay, receipt normalization, idempotency, and PWA inbox ack", async () => {
  const aliceCookie = await seedSession("alice@example.test", "rt-alice");
  const bobCookie = await seedSession("bob@example.test", "rt-bob");
  const aliceKey = (await (await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: aliceCookie },
  })).json<{ apiKey: string }>()).apiKey;
  const bobKey = (await (await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: bobCookie },
  })).json<{ apiKey: string }>()).apiKey;

  const fetcher = makeDriveFetcher({
    "rt-alice": { snapshot: makeSnapshot("Alice", "proj-alice", "SEK") },
    "rt-bob": { snapshot: makeSnapshot("Bob", "proj-bob", "USD") },
  });

  // Initialize & list tools
  const initRes = await (await rpcCall(
    aliceKey,
    "initialize",
    {
      protocolVersion: "2025-11-25",
      clientInfo: { name: "test", version: "1" },
    },
    fetcher,
  )).json<{ result: { protocolVersion: string; instructions: string } }>();
  expect(initRes.result.instructions).toContain("get_entry_context");
  expect(initRes.result.protocolVersion).toBe("2025-11-25");

  const listTools = await (await rpcCall(aliceKey, "tools/list", {}, fetcher))
    .json<{ result: { tools: { name: string }[] } }>();
  expect(listTools.result.tools.map((t) => t.name)).toEqual([
    "list_projects",
    "list_categories",
    "get_entry_context",
    "query_expenses",
    "spending_summary",
    "list_pending_entries",
    "add_expense",
    "add_receipt",
    "cancel_pending_entry",
    "add_barcode_observations",
    "query_barcode_observations",
    "get_receipt_association_context",
    "update_barcode_associations",
    "discover_enrichment_candidates",
    "get_product_metadata",
    "upsert_product_metadata",
    "record_enrichment_attempt",
    "get_barcode_coverage_summary",
    "update_barcode_observations",
    "calibrate_product_catalog",
  ]);

  // Add expense for Alice + idempotent retry
  const addExp = await (await rpcCall(
    aliceKey,
    "tools/call",
    {
      name: "add_expense",
      arguments: {
        projectId: "proj-alice",
        categoryId: "cat-groceries",
        date: "2026-12-10",
        amount: "-50.25",
        merchant: "Hemköp",
        description: "Apples",
        idempotencyKey: "idem-1",
      },
    },
    fetcher,
  )).json<
    { result: { structuredContent: { opId: string; status: string } } }
  >();
  expect(addExp.result.structuredContent.status).toBe("queued");

  const retryExp = await (await rpcCall(
    aliceKey,
    "tools/call",
    {
      name: "add_expense",
      arguments: {
        projectId: "proj-alice",
        categoryId: "cat-groceries",
        date: "2026-12-10",
        amount: "-50.25",
        merchant: "Hemköp",
        description: "Apples",
        idempotencyKey: "idem-1",
      },
    },
    fetcher,
  )).json<
    { result: { structuredContent: { opId: string; deduplicated: boolean } } }
  >();
  expect(retryExp.result.structuredContent.deduplicated).toBe(true);
  expect(retryExp.result.structuredContent.opId).toBe(
    addExp.result.structuredContent.opId,
  );

  // Add multi-line receipt for Alice (purchase positive normalized negative, deposit negative, discount positive)
  const addRec = await (await rpcCall(
    aliceKey,
    "tools/call",
    {
      name: "add_receipt",
      arguments: {
        projectId: "proj-alice",
        date: "2026-12-11",
        merchant: "ICA Maxi",
        purchaseLines: [
          {
            description: "Soda",
            categoryId: "cat-groceries",
            lineTotal: "20",
          },
          {
            description: "Bread",
            categoryId: "cat-groceries",
            lineTotal: "-30",
          },
        ],
        adjustments: [
          {
            description: "Pant deposit",
            categoryId: "cat-groceries",
            amount: "-2",
            purchaseLineIndex: 0,
          },
          {
            description: "Member discount",
            categoryId: "cat-groceries",
            amount: "5",
          },
        ],
      },
    },
    fetcher,
  )).json<{
    result: {
      structuredContent: {
        opId: string;
        printedTotalMismatch: boolean;
        entry: { linesTotal: string };
      };
    };
  }>();
  expect(addRec.result.structuredContent.printedTotalMismatch).toBe(false);
  expect(addRec.result.structuredContent.entry.linesTotal).toBe("-47");

  // Alice's spending summary immediately reflects snapshot (-100) + pending expense (-50.25) + pending receipt (-47) = -197.25
  const summary = await (await rpcCall(
    aliceKey,
    "tools/call",
    { name: "spending_summary", arguments: { projectId: "proj-alice" } },
    fetcher,
  )).json<{
    result: {
      structuredContent: {
        pendingOverlayCount: number;
        totals: {
          currency: string;
          net: string;
          outflow: string;
          moneyBack: string;
        }[];
      };
    };
  }>();
  expect(summary.result.structuredContent.pendingOverlayCount).toBe(2);
  expect(summary.result.structuredContent.totals).toEqual([
    {
      currency: "SEK",
      outflow: "-202.25",
      moneyBack: "5",
      net: "-197.25",
    },
  ]);

  // One read supplies the two IDs and evidence for a short request. Pending
  // entries already count, but a basket of receipt lines gets just one vote.
  const context = await (await rpcCall(aliceKey, "tools/call", {
    name: "get_entry_context",
    arguments: {
      date: "2026-12-10",
      items: [
        { merchant: "hemkop", amount: "-50.25" },
        { merchant: "ica" },
        { description: "milk" },
      ],
    },
  }, fetcher)).json<{ result: { structuredContent: unknown } }>();
  expect(context.result.structuredContent).toMatchObject({
    defaultDate: "2026-12-10",
    projects: [{ id: "proj-alice", defaultCurrency: "SEK" }],
    suggestions: [
      {
        projectId: "proj-alice",
        currency: "SEK",
        evidence: [{
          categoryId: "cat-groceries",
          purchases: 1,
          merchant: "Hemköp",
        }],
        possibleDuplicates: [{ pending: true }],
      },
      {
        evidence: [{
          categoryId: "cat-groceries",
          purchases: 1,
          merchant: "ICA Maxi",
        }],
        matchedPurchases: 1,
      },
      { evidence: [{ categoryId: "cat-groceries", purchases: 1 }] },
    ],
  });
  const unrelated = await (await rpcCall(bobKey, "tools/call", {
    name: "get_entry_context",
    arguments: { items: [{ merchant: "Hemköp" }] },
  }, fetcher)).json<{ result: { structuredContent: unknown } }>();
  expect(unrelated.result.structuredContent).toMatchObject({
    projects: [{ id: "proj-bob" }],
    suggestions: [{
      projectId: "proj-bob",
      currency: "USD",
      matchedPurchases: 0,
      evidence: [],
    }],
  });
  expect(JSON.stringify(unrelated.result.structuredContent)).not.toContain(
    "Alice Market",
  );

  // Bob is completely isolated from Alice's Drive and inbox
  const bobProjects = await (await rpcCall(
    bobKey,
    "tools/call",
    { name: "list_projects", arguments: {} },
    fetcher,
  )).json<{ result: { structuredContent: { projects: { id: string }[] } } }>();
  expect(bobProjects.result.structuredContent.projects.map((p) => p.id))
    .toEqual(
      ["proj-bob"],
    );

  const bobPending = await (await rpcCall(
    bobKey,
    "tools/call",
    { name: "list_pending_entries", arguments: {} },
    fetcher,
  )).json<{ result: { structuredContent: { count: number } } }>();
  expect(bobPending.result.structuredContent.count).toBe(0);

  const bobCancelAlice = await (await rpcCall(
    bobKey,
    "tools/call",
    {
      name: "cancel_pending_entry",
      arguments: { opId: addExp.result.structuredContent.opId },
    },
    fetcher,
  )).json<{ result: { isError?: boolean } }>();
  expect(bobCancelAlice.result.isError).toBe(true);

  // Alice's PWA fetches inbox and acknowledges one item
  const inbox = await (await req("/api/mcp/inbox", {
    method: "GET",
    headers: { Origin: frontendOrigin, Cookie: aliceCookie },
  })).json<{ hasMcpKey: boolean; operations: { opId: string }[] }>();
  expect(inbox.hasMcpKey).toBe(true);
  expect(inbox.operations).toHaveLength(2);

  const ack = await (await req("/api/mcp/inbox/ack", {
    method: "POST",
    headers: {
      Origin: frontendOrigin,
      Cookie: aliceCookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ opIds: [addExp.result.structuredContent.opId] }),
  })).json<{ clearedCount: number }>();
  expect(ack.clearedCount).toBe(1);

  const clearAll = await (await req("/api/mcp/inbox/ack", {
    method: "POST",
    headers: {
      Origin: frontendOrigin,
      Cookie: aliceCookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ clearAll: true }),
  })).json<{ clearedCount: number }>();
  expect(clearAll.clearedCount).toBe(1);
});

test("MCP tools surface actionable errors for retired dataset, missing snapshot, and invalid_grant", async () => {
  const aliceCookie = await seedSession("alice@example.test", "rt-alice");
  const aliceKey = (await (await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: aliceCookie },
  })).json<{ apiKey: string }>()).apiKey;

  const retiredFetcher = makeDriveFetcher({ "rt-alice": { retired: true } });
  const retiredRes = await (await rpcCall(
    aliceKey,
    "tools/call",
    { name: "list_projects", arguments: {} },
    retiredFetcher,
  )).json<{ result: { isError?: boolean; content: { text: string }[] } }>();
  expect(retiredRes.result.isError).toBe(true);
  expect(retiredRes.result.content[0]?.text).toContain("retired");

  const missingFetcher = makeDriveFetcher({ "rt-alice": {} });
  const missingRes = await (await rpcCall(
    aliceKey,
    "tools/call",
    { name: "list_projects", arguments: {} },
    missingFetcher,
  )).json<{ result: { isError?: boolean; content: { text: string }[] } }>();
  expect(missingRes.result.isError).toBe(true);
  expect(missingRes.result.content[0]?.text).toContain("No Drive MCP snapshot");

  const invalidGrantFetcher = makeDriveFetcher({
    "rt-alice": { invalidGrant: true },
  });
  const invalidRes = await (await rpcCall(
    aliceKey,
    "tools/call",
    { name: "list_projects", arguments: {} },
    invalidGrantFetcher,
  )).json<{ result: { isError?: boolean; content: { text: string }[] } }>();
  expect(invalidRes.result.isError).toBe(true);
  expect(invalidRes.result.content[0]?.text).toContain(
    "reconnect Google Drive",
  );
});

test("MCP stores barcode observations on expenses, receipts and purchase lines and queries their exact scopes", async () => {
  const cookie = await seedSession("alice@example.test", "rt-alice");
  const { apiKey } = await (await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: cookie },
  })).json<{ apiKey: string }>();
  const projectId = "proj-alice";
  const snapshot = makeSnapshot("Alice", projectId, "SEK");
  const upc = "036000291452";
  const ean = "0036000291452";
  const upcIdent = buildProductIdentifier({
    rawValue: upc,
    symbology: "upc_a",
  });
  const eanIdent = buildProductIdentifier({
    rawValue: ean,
    symbology: "ean_13",
  });
  expect(upcIdent.id).toBe(eanIdent.id);
  const receiptCode = "4006381333931";
  const persistedCode = "0012345";
  const persistedIdent = buildProductIdentifier({
    rawValue: persistedCode,
    symbology: "unknown",
  });
  snapshot.productIdentifiers.push(persistedIdent);
  snapshot.barcodeObservations.push({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "barcode-observation",
    id: "bobs-persisted-1",
    projectId,
    ownerType: "expense",
    ownerId: "exp-alice-1",
    rawValue: persistedCode,
    symbology: "unknown",
    identifierId: persistedIdent.id,
    captureOrigin: "manual",
    capturedAt: "2026-12-01T00:00:00.000Z",
  });
  const fetcher = makeDriveFetcher({ "rt-alice": { snapshot } });

  async function call(name: string, args: Record<string, unknown>) {
    return (await (await rpcCall(
      apiKey,
      "tools/call",
      { name, arguments: args },
      fetcher,
    )).json<{
      result: {
        isError?: boolean;
        structuredContent?: Record<string, unknown>;
      };
    }>()).result;
  }
  async function query(filter: Record<string, unknown>) {
    const result = await call("query_expenses", { projectId, ...filter });
    expect(result.isError).not.toBe(true);
    return result.structuredContent;
  }

  const expense = {
    projectId,
    date: "2026-12-10",
    amount: "-50",
    description: "Milk",
    barcodes: [upc, ` ${ean} `, upc],
  };
  const added = await call("add_expense", expense);
  expect(added.structuredContent).toMatchObject({
    status: "queued",
    entry: {
      observationCount: 3,
      observations: expect.arrayContaining([
        expect.objectContaining({ rawValue: upc, identifierId: upcIdent.id }),
        expect.objectContaining({ rawValue: ean, identifierId: upcIdent.id }),
      ]),
    },
  });
  const replayed = await call("add_expense", { ...expense, barcodes: [ean] });
  expect(replayed.structuredContent).toMatchObject({
    status: "already_queued",
    opId: added.structuredContent?.opId,
  });
  expect(
    (await call("add_expense", {
      ...expense,
      barcodes: [persistedCode],
    })).structuredContent,
  ).toMatchObject({ status: "queued" });
  expect(
    (await call("add_expense", {
      ...expense,
      barcodes: [12345],
    })).isError,
  ).toBe(true);
  expect(
    (await call("add_expense", {
      ...expense,
      barcodes: ["  "],
    })).isError,
  ).toBe(true);

  const addedReceipt = await call("add_receipt", {
    projectId,
    date: "2026-12-11",
    barcodes: [receiptCode, receiptCode],
    purchaseLines: [
      { description: "Soup", lineTotal: "-20", barcodes: [upc, ean] },
      { description: "Bread", lineTotal: "-30" },
    ],
    adjustments: [{ description: "Coupon", amount: "5" }],
  });
  expect(addedReceipt.structuredContent).toMatchObject({
    status: "queued",
    entry: {
      observationCount: 4,
      associationCount: 2,
    },
  });
  expect((await call("list_pending_entries", {})).structuredContent)
    .toMatchObject({
      count: 3,
      entries: expect.arrayContaining([
        expect.objectContaining({ opType: "add_expense", observationCount: 3 }),
        expect.objectContaining({
          opType: "add_receipt",
          observationCount: 4,
          associationCount: 2,
        }),
      ]),
    });

  const direct = await query({
    barcode: ` ${ean} `,
    includeBarcodes: true,
    limit: 10,
  });
  expect(direct).toMatchObject({
    totalMatched: 4,
    hasMore: false,
    totals: [{ currency: "SEK", net: "-95" }],
    financialTotalsNote: expect.stringContaining("without duplicating"),
    items: expect.arrayContaining([
      expect.objectContaining({
        description: "Soup",
        pending: true,
        barcodeObservations: expect.arrayContaining([
          expect.objectContaining({ rawValue: upc, identifierId: upcIdent.id }),
          expect.objectContaining({ rawValue: ean, identifierId: upcIdent.id }),
        ]),
        receiptBarcodeObservations: expect.arrayContaining([
          expect.objectContaining({ rawValue: receiptCode }),
        ]),
      }),
      expect.objectContaining({
        description: "Milk",
        pending: true,
        barcodeObservations: expect.arrayContaining([
          expect.objectContaining({ rawValue: upc, identifierId: upcIdent.id }),
        ]),
      }),
      expect.objectContaining({
        description: "Bread",
        pending: true,
        barcodeObservations: [],
        receiptBarcodeObservations: expect.arrayContaining([
          expect.objectContaining({ rawValue: receiptCode }),
          expect.objectContaining({ rawValue: upc }),
        ]),
      }),
    ]),
  });
  expect(
    await query({ barcode: upc, includeBarcodes: true, limit: 1, offset: 3 }),
  ).toMatchObject({
    totalMatched: 4,
    hasMore: false,
    items: [{
      description: "Milk",
      barcodeObservations: expect.arrayContaining([
        expect.objectContaining({ rawValue: upc }),
      ]),
    }],
  });
  const receipt = await query({ barcode: receiptCode, includeBarcodes: true });
  expect(receipt).toMatchObject({
    totalMatched: 3,
    totals: [{ net: "-45" }],
    items: expect.arrayContaining([
      expect.objectContaining({
        description: "Bread",
        receiptBarcodeObservations: expect.arrayContaining([
          expect.objectContaining({ rawValue: receiptCode }),
        ]),
      }),
      expect.objectContaining({
        description: "Coupon",
        receiptBarcodeObservations: expect.arrayContaining([
          expect.objectContaining({ rawValue: receiptCode }),
        ]),
      }),
    ]),
  });
  const receiptItems = receipt?.items as Array<Record<string, unknown>>;
  expect(
    receiptItems.filter((item) =>
      Array.isArray(item.barcodeObservations) &&
      item.barcodeObservations.length > 0
    ),
  ).toHaveLength(1);
  expect(await query({ barcode: "3600029145" })).toMatchObject({
    totalMatched: 0,
    totals: [],
    items: [],
  });
  expect(
    await query({ barcode: persistedCode, includeBarcodes: true }),
  ).toMatchObject({
    totalMatched: 2,
    items: expect.arrayContaining([
      expect.objectContaining({
        id: "exp-alice-1",
        pending: false,
        barcodeObservations: [
          expect.objectContaining({ rawValue: persistedCode }),
        ],
      }),
    ]),
  });

  // Exercise the same inbox transport the mobile app consumes.
  const inbox = await (await req("/api/mcp/inbox", {
    method: "GET",
    headers: { Origin: frontendOrigin, Cookie: cookie },
  })).json<{ operations: unknown[] }>();
  expect(inbox.operations).toEqual(expect.arrayContaining([
    expect.objectContaining({
      opType: "add_expense",
      observations: expect.arrayContaining([
        expect.objectContaining({ rawValue: upc }),
        expect.objectContaining({ rawValue: ean }),
      ]),
    }),
    expect.objectContaining({
      opType: "add_receipt",
      observations: expect.arrayContaining([
        expect.objectContaining({ rawValue: receiptCode }),
        expect.objectContaining({ rawValue: upc }),
      ]),
      associations: expect.arrayContaining([
        expect.objectContaining({ targetType: "receipt-purchase-line" }),
      ]),
    }),
  ]));
});

test("photo totals are checked before queueing, then a corrected retry saves one itemized receipt", async () => {
  const cookie = await seedSession("alice@example.test", "rt-alice");
  const key = (await (await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: cookie },
  })).json<{ apiKey: string }>()).apiKey;
  const snapshot = makeSnapshot("Alice", "home", "SEK");
  const fetcher = makeDriveFetcher({ "rt-alice": { snapshot } });
  const queued = () => mcpStore.listInbox("alice@example.test", 100);
  async function send(name: string, args: Record<string, unknown>) {
    return (await (await rpcCall(
      key,
      "tools/call",
      { name, arguments: args },
      fetcher,
    )).json<{
      result: {
        isError?: boolean;
        structuredContent?: Record<string, unknown>;
      };
    }>()).result;
  }
  const header = {
    projectId: "home",
    date: "2026-12-08",
    time: "17:42",
    merchant: "Example Market",
    printedTotal: "47.50",
  };
  const purchaseLines = [
    {
      description: "Päron",
      quantity: "0.325",
      unitPrice: "40",
      lineTotal: "13",
      categoryId: "cat-groceries",
    },
    {
      description: "Mineralvatten",
      quantity: "2",
      unitPrice: "18.75",
      lineTotal: "37.50",
      categoryId: "cat-groceries",
    },
  ];
  const base = { ...header, purchaseLines, idempotencyKey: "photo-request" };
  const mismatch = await send("add_receipt", base);
  expect(await queued()).toHaveLength(0);
  expect(mismatch.structuredContent).toMatchObject({
    status: "needs_review",
    queued: false,
    printedTotalMismatch: true,
    linesTotal: "-50.5",
    printedTotal: "-47.5",
    mismatchDifference: "-3",
    currency: "SEK",
  });
  const balanced = {
    ...base,
    printedTotal: "47,50",
    purchaseLines: [{ ...purchaseLines[0], quantity: "0,325" }, {
      ...purchaseLines[1],
      unitPrice: "18,75",
      lineTotal: "37,50",
    }],
    adjustments: [
      { description: "Pant", amount: "−2,00", purchaseLineIndex: 1 },
      { description: "Rabatt", amount: "+5,00", purchaseLineIndex: 1 },
    ],
  };
  const saved = await send("add_receipt", balanced);
  expect(saved.structuredContent).toMatchObject({
    status: "queued",
    printedTotalMismatch: false,
    totalCheck: "verified",
    entry: {
      date: header.date,
      time: header.time,
      linesTotal: "-47.5",
      printedTotal: "-47.5",
      purchaseLineCount: 2,
      adjustmentCount: 2,
    },
  });
  const stored = await queued();
  expect(stored).toHaveLength(1);
  const op = JSON.parse(stored[0].payload);
  const check = await send("get_entry_context", {
    date: header.date,
    receipt: {
      merchant: header.merchant,
      time: "17:42:15",
      printedTotal: "47,50",
      labels: ["Päron", "Mineralvatten"],
    },
  });
  expect(check.structuredContent).toMatchObject({
    receipt: {
      lines: [{ index: 0, categoryId: "cat-groceries" }, {
        index: 1,
        categoryId: "cat-groceries",
      }],
      possibleDuplicates: [{ recordId: op.receipt.id, pending: true }],
    },
  });
  expect(op.purchaseLines).toMatchObject([
    {
      description: "Päron",
      quantity: "0.325",
      unitPrice: "40",
      lineTotal: "-13",
    },
    { lineTotal: "-37.5", unitPrice: "18.75" },
  ]);
  expect(op.adjustments).toMatchObject([
    {
      amount: "-2",
      lineId: op.purchaseLines[1].id,
      categoryId: "cat-groceries",
    },
    {
      amount: "5",
      lineId: op.purchaseLines[1].id,
      categoryId: "cat-groceries",
    },
  ]);
  expect((await send("add_receipt", balanced)).structuredContent).toMatchObject(
    {
      status: "already_queued",
      opId: saved.structuredContent?.opId,
    },
  );
  expect(await queued()).toHaveLength(1);
  expect(
    (await send("add_receipt", {
      ...base,
      printedTotal: "1,200.50",
      idempotencyKey: "invalid",
    })).isError,
  ).toBe(true);
  expect(await queued()).toHaveLength(1);
  expect(
    (await send("add_receipt", {
      ...base,
      date: "2026-12-09",
      confirmMismatch: true,
      idempotencyKey: "confirmed",
    })).structuredContent,
  ).toMatchObject({
    status: "queued",
    printedTotalMismatch: true,
    mismatchDifference: "-3",
  });
  expect(await queued()).toHaveLength(2);
});

test("one photo lookup matches each product across visits without exposing past purchases", () => {
  const snapshot = makeSnapshot("Alice", "home", "SEK");
  const base = snapshot.expenses[0];
  const groceries = "cat-groceries";
  snapshot.categories.push({
    ...snapshot.categories.find((category) => !category.system)!,
    id: "household",
    name: "Household",
  });
  snapshot.expenses = [
    {
      ...base,
      id: "e-1",
      description: "Diskmedel 500 ml",
      categoryId: "household",
    },
    {
      ...base,
      id: "e-2",
      description: "DISKMEDEL 250ml refill",
      categoryId: "household",
    },
    { ...base, id: "e-3", description: "Äpple" },
    { ...base, id: "e-4", description: "Grönt te" },
    { ...base, id: "e-5", description: "Grönt te", categoryId: "household" },
    {
      ...base,
      id: "e-6",
      description: "Hidden history",
      merchant: "Private shop",
    },
    { ...base, id: "e-7", description: "Coffee", currency: "EUR" },
  ];
  snapshot.receipts.push({
    schemaVersion: 1,
    type: "receipt",
    id: "r1",
    projectId: "home",
    date: "2026-12-01",
    time: "12:05",
    merchant: "Alice Market",
    currency: "SEK",
    printedTotal: "-100",
  });
  snapshot.receiptPurchaseLines.push(
    ...["Toast Original", "Toast Salt"].map((description, i) => ({
      schemaVersion: 1 as const,
      type: "receipt-purchase-line" as const,
      id: "p-" + i,
      receiptId: "r1",
      projectId: "home",
      description,
      categoryId: groceries,
      lineTotal: "-50",
    })),
  );
  const input = {
    date: "2026-12-02",
    receipt: {
      merchant: "Alice Market",
      currency: "SEK",
      time: "16:30",
      printedTotal: "99,90",
      labels: [
        "APPLE",
        "Diskmedel 750 ml",
        "Grönt te",
        "Coffee",
        "Toast Mini",
        "New item",
        "Toast Salt",
      ],
    },
  };
  const result = getEntryContext(
    EntryContextInput.parse(input),
    overlayInboxOnSnapshot(snapshot, []),
    new Date(),
  );
  expect(result.receipt).toMatchObject({
    projectId: "home",
    currency: "SEK",
    possibleDuplicates: [],
    lines: [
      { index: 0, categoryId: groceries, basis: "item", purchases: 1 },
      {
        index: 1,
        candidateCategoryId: "household",
        basis: "shared words",
        purchases: 2,
      },
      { index: 2, basis: "mixed" },
      { index: 3, basis: "unknown" },
      { index: 4, basis: "unknown" },
      { index: 5, basis: "unknown" },
      { index: 6, categoryId: groceries, basis: "item", purchases: 1 },
    ],
  });
  for (const index of [1, 2, 3, 4, 5]) {
    expect(result.receipt?.lines[index].categoryId).toBeUndefined();
  }
  expect(JSON.stringify(result)).not.toMatch(
    /Private shop|Hidden history|refill|500 ml|12:05|Toast Original|-100/,
  );
  expect(
    EntryContextInput.safeParse({ ...input, items: [{ amount: "-1" }] })
      .success,
  ).toBe(false);
  expect(
    EntryContextInput.safeParse({
      receipt: { labels: Array(200).fill("Oats") },
    }).success,
  ).toBe(true);
});
