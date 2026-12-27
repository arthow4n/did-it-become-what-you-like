import { expect, test } from "vitest";
import {
  full,
  oauthClient,
  read,
  type Tokens,
  write,
} from "./mcp-oauth-fixture.ts";
import {
  db,
  frontendOrigin,
  makeDriveFetcher,
  makeSnapshot,
  mcpStore,
  req,
  rpcCall,
  seedSession,
} from "./mcp-test-support.ts";
import { MCP_TOOLS, type McpToolCallResult } from "./mcp-tools.ts";

const { register, token, client, consent, grant } = oauthClient(req);
const email = "alice@example.test";
const fixture = () =>
  makeDriveFetcher({
    "rt-alice": { snapshot: makeSnapshot("Alice", "home", "SEK") },
    "rt-bob": { snapshot: makeSnapshot("Bob", "away", "USD") },
  });
const expense = {
  projectId: "home",
  date: "2026-12-01",
  amount: "-7",
  merchant: "Private shop",
  idempotencyKey: "request-1",
};

async function key(cookie: string) {
  const response = await req("/api/mcp/key", {
    method: "POST",
    headers: { Origin: frontendOrigin, Cookie: cookie },
  });
  expect(response.status).toBe(201);
  return (await response.json<{ apiKey: string }>()).apiKey;
}

async function ownerKey() {
  return key(await seedSession(email, "rt-alice"));
}

function renew(
  pair: { client_id: string; refresh_token: string },
  extra: Record<string, string> = {},
) {
  return token({
    grant_type: "refresh_token",
    client_id: pair.client_id,
    refresh_token: pair.refresh_token,
    ...extra,
  });
}

test.each([read, write, full, undefined, "key"])(
  "direct dispatch and discovery agree for %s",
  async (mode) => {
    const apiKey = await ownerKey();
    const bearer = mode === "key"
      ? apiKey
      : (await grant(apiKey, mode)).access_token;
    const fetcher = fixture();
    const expected: string[] = [];
    for (const tool of MCP_TOOLS) {
      const permission = tool.annotations.readOnlyHint ? read : write;
      const allowed = mode !== read && mode !== write || mode === permission;
      fetcher.mockClear();
      const response = await rpcCall(bearer, "tools/call", {
        name: tool.name,
        arguments: tool.name === "add_expense" ? expense : {},
      }, fetcher);
      if (allowed) {
        expected.push(tool.name);
        expect(response.status, tool.name).toBe(200);
        expect(await response.json()).toHaveProperty("result.content");
      } else {
        expect(response.status, tool.name).toBe(403);
        expect(response.headers.get("WWW-Authenticate")).toContain(
          `error="insufficient_scope", scope="${permission}"`,
        );
        expect(fetcher).not.toHaveBeenCalled();
      }
    }
    expect(await mcpStore.countInbox(email)).toBe(mode === read ? 0 : 1);
    const response = await rpcCall(bearer, "tools/list");
    const { result } = await response.json<{
      result: { tools: { name: string }[] };
    }>();
    expect(result.tools.map((t) => t.name)).toEqual(expected);
    expect(new Set(expected).size).toBe(expected.length);
    fetcher.mockClear();
    for (const name of ["constructor", "unregistered"]) {
      const bad = await rpcCall(bearer, "tools/call", { name }, fetcher);
      expect(await bad.json()).toHaveProperty("error.code", -32602);
    }
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test("only omission defaults and consent cannot be broadened", async () => {
  const apiKey = await ownerKey();
  const c = await client();
  for (
    const scope of [
      "",
      " ",
      "other",
      read + " other",
      read + "  " + write,
      read + "\t" + write,
      " " + write,
      read.toUpperCase(),
    ]
  ) {
    c.params.set("scope", scope);
    expect(await (await c.authorize()).json()).toMatchObject({
      error: "invalid_scope",
    });
    expect((await register(scope)).status).toBe(400);
  }
  c.params.append("scope", write);
  expect((await c.authorize()).status).toBe(400);
  const limited = await client(read);
  limited.params.set("scope", full);
  expect((await limited.authorize()).status).toBe(400);
  const page = await consent(apiKey, undefined, read);
  expect(page.html).toContain("Read all synced");
  expect(page.html).not.toContain("Queue expenses");
  expect((await consent(apiKey, write)).html).not.toContain("Read all synced");
  page.form.delete("scope");
  expect((await page.post()).status).toBe(400);
  page.form.set("scope", full);
  expect((await page.post()).status).toBe(400);
  const narrow = await consent(apiKey, read);
  narrow.form.set("scope", write);
  expect((await narrow.post()).status).toBe(400);
  narrow.form.set("scope", read);
  narrow.form.delete("decision");
  expect((await narrow.post()).status).toBe(400);
});

test("code, resource and refresh limits survive rotation and replay", async () => {
  const apiKey = await ownerKey();
  const changes: Record<string, string>[] = [
    { client_id: "wrong" },
    { scope: full },
    { scope: write },
    { scope: "" },
    { scope: read + " x" },
    { resource: "https://other.example/mcp" },
  ];
  const pair = await grant(apiKey, read);
  for (const change of changes) {
    const params = await (await consent(apiKey, read)).code();
    expect((await token({ ...params, ...change })).status).toBe(400);
    expect((await renew(pair, change)).status).toBe(400);
  }
  const rotated = await (await renew(pair)).json<Tokens>();
  expect(rotated.scope).toBe(read);
  const params = { name: "add_expense", arguments: expense };
  const denied = await rpcCall(rotated.access_token, "tools/call", params);
  expect(denied.status).toBe(403);
  expect((await renew(pair)).status).toBe(400);
  expect((await rpcCall(rotated.access_token, "ping")).status).toBe(401);
  const replayed = { ...rotated, client_id: pair.client_id };
  expect((await renew(replayed)).status).toBe(400);
  const combined = await grant(apiKey);
  const response = await renew(combined, { scope: write });
  const narrowed = await response.json<Tokens>();
  expect(narrowed.scope).toBe(write);
  const next = await renew({ ...narrowed, client_id: combined.client_id });
  expect((await next.json<Tokens>()).scope).toBe(full);
});

test("expired, malformed, revoked and replaced credentials fail closed", async () => {
  const cookie = await seedSession(email, "rt-alice");
  const apiKey = await key(cookie);
  for (
    const set of [
      "expires_at=0",
      "scope=''",
      "scope='bookkeeping:read other'",
      "resource='https://other.example/'",
    ]
  ) {
    const pair = await grant(apiKey);
    const sql = "UPDATE mcp_oauth_tokens SET " + set + " WHERE client_id=?";
    await db.prepare(sql).bind(pair.client_id).run();
    expect((await rpcCall(pair.access_token, "ping")).status).toBe(401);
    expect((await renew(pair)).status).toBe(400);
  }
  const survivor = await grant(apiKey);
  for (const field of ["access_token", "refresh_token"] as const) {
    const pair = await grant(apiKey);
    const response = await req("/oauth/revoke", {
      method: "POST",
      body: new URLSearchParams({
        token: pair[field],
        client_id: pair.client_id,
      }),
    });
    expect(response.status).toBe(200);
    expect((await rpcCall(pair.access_token, "ping")).status).toBe(401);
    expect((await renew(pair)).status).toBe(400);
  }
  expect((await rpcCall(survivor.access_token, "ping")).status).toBe(200);
  const params = await (await consent(apiKey)).code();
  await key(cookie);
  expect((await token(params)).status).toBe(400);
  expect((await renew(survivor)).status).toBe(400);
  expect((await rpcCall(survivor.access_token, "ping")).status).toBe(401);
});

test("assistants share one inbox per owner while Drive is live", async () => {
  const apiKey = await ownerKey();
  const first = (await grant(apiKey)).access_token;
  const second = (await grant(apiKey, full)).access_token;
  const reader = (await grant(apiKey, read)).access_token;
  const writer = (await grant(apiKey, write)).access_token;
  const bobKey = await key(await seedSession("bob@example.test", "rt-bob"));
  const bob = (await grant(bobKey)).access_token;
  async function call(
    bearer: string,
    name: string,
    args: Record<string, unknown> = {},
    fetcher = fixture(),
  ) {
    const params = { name, arguments: args };
    const response = await rpcCall(bearer, "tools/call", params, fetcher);
    return (await response.json<{ result: McpToolCallResult }>()).result;
  }
  const added = await call(first, "add_expense", expense);
  const { opId } = added.structuredContent!;
  for (const bearer of [second, apiKey, reader]) {
    const query = await call(bearer, "query_expenses", { projectId: "home" });
    expect(JSON.stringify(query)).toContain("Alice Market");
    const inbox = await call(bearer, "list_pending_entries");
    expect(JSON.stringify(inbox)).toContain(expense.merchant);
  }
  const retry = await call(writer, "add_expense", {
    ...expense,
    merchant: "Different",
  });
  expect(retry.structuredContent).toEqual({ status: "already_queued" });
  expect(JSON.stringify(retry)).not.toContain(expense.merchant);
  const other = await call(bob, "list_pending_entries");
  expect(other.structuredContent?.count).toBe(0);
  const cancel = "cancel_pending_entry";
  expect((await call(bob, cancel, { opId })).isError).toBe(true);
  const before = await mcpStore.listInbox(email);
  for (const state of [{ invalidGrant: true }, { retired: true }]) {
    const fetcher = makeDriveFetcher({ "rt-alice": state });
    const list = await call(second, "list_pending_entries", {}, fetcher);
    expect(list.isError).toBe(true);
    const result = await call(second, cancel, { opId }, fetcher);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(list)).not.toContain(expense.merchant);
  }
  const params = { name: cancel, arguments: { opId } };
  const denial = await rpcCall(reader, "tools/call", params, fixture());
  expect(denial.status).toBe(403);
  expect(await mcpStore.listInbox(email)).toEqual(before);
  const cancelled = await call(second, cancel, { opId });
  expect(cancelled.structuredContent).toEqual({ cancelled: true, opId });
  const saved = await call(writer, "add_expense", expense);
  expect(saved.structuredContent).toEqual({
    status: "queued",
    opId: expect.any(String),
  });
});
