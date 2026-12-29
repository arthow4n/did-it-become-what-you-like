import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "@playwright/test";
import {
  encryptToken,
  hashSessionToken,
  randomToken,
} from "../../server/crypto.ts";
import { handleRequest } from "../../server/server.ts";
import { createTestDatabase } from "../../server/test-database.ts";
import { CAUSAL_SYNC_FILE_NAME } from "../../src/adapters/sync/causal.ts";
import { MCP_SNAPSHOT_FILE_NAME } from "../../src/domain/mcp/index.ts";

const email = "phone@example.test";
const origin = "http://127.0.0.1:5173";
const env = {
  FRONTEND_URL: origin + "/did-it-become-what-you-like/",
  SERVER_ORIGIN: origin,
  GOOGLE_CLIENT_ID: "fixture",
  GOOGLE_CLIENT_SECRET: "fixture",
  ALLOWED_GOOGLE_EMAILS: email,
  ENCRYPTION_SECRET: "synthetic-only".repeat(4),
};

type Transfer = { path: string; up: number; down: number };

/** No pass-through. The app and server talk to the same in-memory Drive. */
export async function installServices(page: Page, initial: string) {
  const transfers: Transfer[] = [];
  // Optional reproducible latency and body transfer time on the phone link.
  // Requests from the Worker to Google stay local in both profiles.
  const link = process.env.SYNC_BENCH_MOBILE === "1" ? "5Mbps-80ms" : "local";
  const phoneTransfer = async (up: number, down: number) => {
    if (link !== "local") await delay(80 + (up + down) * 8 / 5000);
  };
  const files = [
    { id: "history", name: CAUSAL_SYNC_FILE_NAME, version: 1, body: initial },
    { id: "projection", name: MCP_SNAPSHOT_FILE_NAME, version: 0, body: "" },
  ];
  const metadata = (file: typeof files[number]) => ({
    id: file.id,
    name: file.name,
    version: String(file.version),
    mimeType: "application/json",
    modifiedTime: "2026-12-01T10:00:00.000Z",
  });
  const reply = (path: string, response: string, request = "") => {
    transfers.push({
      path,
      up: Buffer.byteLength(request),
      down: Buffer.byteLength(response),
    });
    return new Response(response, {
      headers: { "content-type": "application/json" },
    });
  };
  const google: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "oauth2.googleapis.com") {
      return reply(
        "token",
        JSON.stringify({ access_token: "mock-access", expires_in: 3600 }),
        String(init?.body),
      );
    }
    if (url.hostname !== "www.googleapis.com") throw Error("Unexpected host");
    if (url.pathname === "/drive/v3/about") {
      return reply("about", JSON.stringify({ user: { emailAddress: email } }));
    }
    if (url.pathname === "/drive/v3/files") {
      const query = url.searchParams.get("q");
      const matches = files.filter((f) =>
        f.version && (!query || query.includes(f.name))
      );
      return reply("list", JSON.stringify({ files: matches.map(metadata) }));
    }
    if (url.pathname === "/upload/drive/v3/files" && init?.method === "POST") {
      const body = String(init.body);
      const parts = body.split("\r\n");
      const file = files.find((f) =>
        !f.version && f.name === JSON.parse(parts[3]).name
      );
      if (!file) throw Error("Unexpected file creation");
      file.body = parts[7];
      file.version++;
      return reply("post-" + file.id, JSON.stringify(metadata(file)), body);
    }
    const file = files.find((f) => url.pathname.endsWith("/" + f.id));
    if (!file || !file.version) throw Error("Unknown mock file");
    if (init?.method === "PATCH") {
      file.body = String(init.body);
      file.version++;
      return reply(
        "patch-" + file.id,
        JSON.stringify(metadata(file)),
        file.body,
      );
    }
    return reply("get-" + file.id, file.body);
  };

  const { store, mcpStore, dispose } = await createTestDatabase();
  const session = randomToken();
  const now = Date.now();
  await store.saveHandoff("ticket", "challenge", {
    ...await encryptToken("fixture-refresh", env.ENCRYPTION_SECRET),
    email,
  }, now + 60_000);
  await store.establishSession(
    "ticket",
    "challenge",
    await hashSessionToken(session),
    now,
    now + 3600_000,
  );
  const api = (path: string, method: string, body?: string, bearer?: string) =>
    handleRequest(
      new Request(origin + path, {
        method,
        body,
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...(bearer
            ? { Authorization: "Bearer " + bearer }
            : { Cookie: "__Host-drive_session=" + session }),
        },
      }),
      env,
      store,
      google,
      mcpStore,
    );

  try {
    const { apiKey } = await (await api("/api/mcp/key", "POST")).json<
      { apiKey: string }
    >();
    if (!apiKey) throw Error("Missing synthetic MCP key");
    await page.addInitScript(
      (server) => localStorage.setItem("did_it_sync_server_url", server),
      origin,
    );
    await page.route(origin + "/api/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const response = await api(
        path,
        request.method(),
        request.postData() ?? undefined,
      );
      const body = await response.text();
      transfers.push({
        path,
        up: Buffer.byteLength(request.postData() ?? ""),
        down: Buffer.byteLength(body),
      });
      await phoneTransfer(
        Buffer.byteLength(request.postData() ?? ""),
        Buffer.byteLength(body),
      );
      await route.fulfill({
        status: response.status,
        contentType: "application/json",
        body,
      });
    });
    await page.route("https://www.googleapis.com/**", async (route) => {
      const request = route.request();
      const response = await google(request.url(), {
        method: request.method(),
        body: request.postData(),
      });
      const body = await response.text();
      await phoneTransfer(
        Buffer.byteLength(request.postData() ?? ""),
        Buffer.byteLength(body),
      );
      await route.fulfill({
        contentType: "application/json",
        headers: { "access-control-allow-origin": origin },
        body,
      });
    });
    return {
      dispose,
      link,
      files,
      transfers,
      pending: () => mcpStore.countInbox(email),
      async queue() {
        const response = await api(
          "/mcp",
          "POST",
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "add_expense",
              arguments: {
                projectId: "project-market",
                categoryId: "category-groceries",
                date: "2026-12-27",
                amount: "-35",
                merchant: "Benchmark café",
                description: "Espresso",
                idempotencyKey: "request-1",
              },
            },
          }),
          apiKey,
        );
        return (await response.json<
          { result: { structuredContent: { opId: string; status: string } } }
        >()).result.structuredContent;
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
