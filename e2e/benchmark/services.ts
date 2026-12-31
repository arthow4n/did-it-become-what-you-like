import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "@playwright/test";
import {
  encryptToken,
  hashSessionToken,
  randomToken,
} from "../../server/crypto.ts";
import { handleRequest } from "../../server/server.ts";
import { createTestDatabase } from "../../server/test-database.ts";
import { createSyncDrive } from "../../src/test-support/sync-drive.ts";
const email = "phone@example.test";
const origin = "http://127.0.0.1:5173";
const env = {
  ...(process.env.SYNC_BENCH_DELTA === "1" ||
      process.env.SYNC_BENCH_PREVIOUS_DIST
    ? { DRIVE_TRANSFER_V1: "enabled" }
    : {}),
  FRONTEND_URL: origin + "/did-it-become-what-you-like/",
  SERVER_ORIGIN: origin,
  GOOGLE_CLIENT_ID: "fixture",
  GOOGLE_CLIENT_SECRET: "fixture",
  ALLOWED_GOOGLE_EMAILS: email,
  ENCRYPTION_SECRET: "synthetic-only".repeat(4),
};

/** No pass-through. The app and server talk to the same in-memory Drive. */
export async function installServices(
  page: Page,
  initial: string | ReturnType<typeof createSyncDrive>,
  serverOrigin = origin,
) {
  const link = process.env.SYNC_BENCH_MOBILE === "1" ? "5Mbps-80ms" : "local";
  const phoneTransfer = async (up: number, down: number) => {
    if (link !== "local") await delay(80 + (up + down) * 8 / 5000);
  };
  const upstream = process.env.SYNC_BENCH_UPSTREAM === "1";
  const drive = typeof initial === "string"
    ? createSyncDrive(
      initial,
      email,
      upstream ? (up, down) => delay(40 + (up + down) * 8 / 100000) : undefined,
    )
    : initial;
  const { files, transfers, workerTransfers, google, direct } = drive;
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
      new Request(serverOrigin + path, {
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
      { ...env, SERVER_ORIGIN: serverOrigin },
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
      serverOrigin,
    );
    await page.route(serverOrigin + "/api/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const response = await api(
        path,
        request.method(),
        request.postData() ?? undefined,
      );
      const body = await response.text();
      const transfer = path === "/api/drive-transfer"
        ? JSON.parse(request.postData()!)
        : undefined;
      transfers.push({
        path: transfer
          ? "transfer-" + (transfer.projection ? "projection" : "history") +
            "-" + transfer.data.kind
          : path,
        up: Buffer.byteLength(request.postData() ?? ""),
        down: Buffer.byteLength(body),
      });
      await phoneTransfer(
        Buffer.byteLength(request.postData() ?? ""),
        Buffer.byteLength(body),
      );
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        contentType: "application/json",
        body,
      });
    });
    await page.route("https://www.googleapis.com/**", async (route) => {
      const request = route.request();
      const response = await direct(request.url(), {
        method: request.method(),
        body: request.postData(),
        headers: request.headers(),
      });
      const body = Buffer.from(await response.arrayBuffer());
      await phoneTransfer(
        Buffer.byteLength(request.postData() ?? ""),
        Buffer.byteLength(body),
      );
      await route.fulfill({
        contentType: "application/json",
        status: response.status,
        headers: {
          "access-control-allow-origin": origin,
          ...Object.fromEntries(response.headers.entries()),
        },
        body,
      });
    });
    return {
      dispose,
      drive,
      upstream,
      workerTransfers,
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
