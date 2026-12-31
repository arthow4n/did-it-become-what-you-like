import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import {
  buildMcpSnapshot,
  MCP_SNAPSHOT_FILE_NAME,
  type McpSnapshot,
} from "../src/domain/mcp/index.ts";
import {
  CURRENT_SCHEMA_VERSION,
  DATASET_FORMAT,
  UNCATEGORIZED_CATEGORY_ID,
} from "../src/domain/schema/index.ts";
import { encryptToken, hashSessionToken, randomToken } from "./crypto.ts";
import type { McpStore } from "./mcp-store.ts";
import { handleRequest } from "./server.ts";
import type { SessionStore } from "./store.ts";
import { createTestDatabase } from "./test-database.ts";

const env = {
  DRIVE_TRANSFER_V1: "enabled",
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
    fetcher ?? (async () => {
      throw new Error("Unmocked network request");
    }),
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

export {
  db,
  env,
  frontendOrigin,
  makeDriveFetcher,
  makeSnapshot,
  mcpStore,
  req,
  rpcCall,
  seedSession,
};
