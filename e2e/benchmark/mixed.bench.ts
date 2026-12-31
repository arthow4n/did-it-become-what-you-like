import { resolve, sep } from "node:path";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import type { Page } from "@playwright/test";
import { expandCausalSnapshot } from "../../src/adapters/sync/causal.ts";
import { parseCanonicalExport } from "../../src/domain/import-export/index.ts";
import { parseMcpSnapshot } from "../../src/domain/mcp/index.ts";
import { WORKER_SYNC_SERVER_URL } from "../../src/features/sync-runtime/drive-config.ts";
import { ledgerFixture } from "../../src/test-support/sync-ledger.ts";
import { expect, test } from "../playwright.ts";
import { installServices } from "./services.ts";

const app = "http://127.0.0.1:5173/did-it-become-what-you-like/";
// The production CSP permits this hostname. Both contexts block all other
// external requests, and page routes serve every API request in memory.
const server = WORKER_SYNC_SERVER_URL;
const day = new Date("2026-12-27T12:00:00Z");
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const amount = (page: Page) =>
  page.getByRole("textbox", { name: "Amount", exact: true });
const sync = async (page: Page) => {
  await button(page, "Settings").tap();
  await button(page, "Open Google Drive and sync").tap();
  await expect(button(page, "Sync now")).toBeEnabled();
  await button(page, "Sync now").tap();
};
const load = async (page: Page) => {
  await page.clock.setFixedTime(day);
  await page.goto(app + "?sync_connected=persisted#/settings/sync");
  await expect(page.getByText("Synced", { exact: true })).toBeVisible({
    timeout: 20000,
  });
  await button(page, /^AI inbox/).tap();
  await expect(button(page, "Check inbox")).toBeEnabled();
};

test("current and previous production clients, separate local stores, one synthetic Drive", async ({ browser, isolatedContext }) => {
  test.setTimeout(90000);
  const previous = resolve(process.env.SYNC_BENCH_PREVIOUS_DIST!);
  const oldContext = await browser.newContext({
    serviceWorkers: "block",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 360, height: 740 },
    storageState: await isolatedContext.storageState({ indexedDB: true }),
  });
  await oldContext.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (!url.href.startsWith(app)) return route.abort("blockedbyclient");
    const file = resolve(
      previous,
      decodeURIComponent(url.pathname.slice(new URL(app).pathname.length)) ||
        "index.html",
    );
    if (!file.startsWith(previous + sep)) return route.abort("blockedbyclient");
    await route.fulfill({ path: file });
  });
  const phone = await isolatedContext.newPage(),
    peer = await oldContext.newPage();
  const newServices = await installServices(
    phone,
    ledgerFixture(100, 8).body,
    server,
  );
  const oldServices = await installServices(peer, newServices.drive, server);
  const { files, transfers } = newServices;
  const ledger = () => expandCausalSnapshot(JSON.parse(files[0].body).snapshot);
  const merchant = "Benchmark café";
  const price = (name: string) =>
    parseMcpSnapshot(files[1].body).expenses.filter((e) => e.merchant === name)
      .map((e) => e.amount);
  const correct = async (value: string) => {
    await phone.getByText(merchant, { exact: true }).tap();
    await amount(phone).fill(value);
    await button(phone, "Save expense").tap();
    await expect(button(phone, "Sync now")).toBeEnabled();
    await button(phone, "Sync now").tap();
    await expect(phone.getByText(/ChatGPT updated/)).toBeVisible();
  };
  try {
    await load(phone);
    await button(phone, "Settings").tap();
    await button(phone, "Open Google Drive and sync").tap();
    await phone.getByText("Smaller uploads", { exact: true }).tap();
    const toggle = phone.getByRole("switch", {
      name: "Use smaller uploads on this device",
    });
    await toggle.tap();
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeEnabled();
    await expect(phone.getByText(server, { exact: true })).toBeVisible();
    expect(
      await phone.evaluate(() =>
        globalThis.document.documentElement.scrollWidth <= innerWidth
      ),
    ).toBe(true);
    await phone.screenshot({
      animations: "disabled",
      path: test.info().outputPath("smaller-uploads-long-server.png"),
    });
    await button(phone, /^AI inbox/).tap();
    expect((await newServices.queue()).status).toBe("queued");
    await button(phone, "Check inbox").tap();
    await expect.poll(() => price(merchant)).toEqual(["-35"]);
    await correct("45,50");
    await expect.poll(() => price(merchant)).toEqual(["-45.5"]);
    expect(transfers.some((t) => t.path === "transfer-history-delta")).toBe(
      true,
    );
    const original = ledger().changes;
    transfers.length = 0;
    await load(peer);
    await button(peer, "Expenses").tap();
    const list = peer.getByRole("list", { name: "Expenses" });
    await expect(list).toContainText("SEK -45.50", { timeout: 8000 });
    await oldContext.setOffline(true);
    await button(peer, "Add").tap();
    await amount(peer).fill("12,34");
    await peer.getByRole("searchbox", { name: "Merchant" }).fill(
      "Offline peer",
    );
    await button(peer, "Save expense").tap();
    await expect(list).toContainText("Offline peer");
    await correct("52,75");
    await expect.poll(() => price(merchant)).toEqual(["-52.75"]);
    transfers.length = 0;
    await oldContext.setOffline(false);
    await sync(peer);
    await expect.poll(() => price("Offline peer")).toEqual(["-12.34"]);
    expect(price(merchant)).toEqual(["-52.75"]);
    expect(transfers.some((t) => t.path === "patch-history")).toBe(true);
    expect(transfers.some((t) => t.path.startsWith("transfer-"))).toBe(false);
    await sync(phone);
    await expect(phone.getByText("Synced", { exact: true })).toBeVisible();
    await button(phone, "Expenses").tap();
    await expect(phone.getByRole("list", { name: "Expenses" })).toContainText(
      "Offline peer",
    );
    const final = ledger();
    for (const previousChange of original) {
      expect(final.changes.find((item) => item.id === previousChange.id))
        .toEqual(previousChange);
    }
    expect(new Set(final.changes.map((item) => item.id)).size).toBe(
      final.changes.length,
    );
    await button(peer, "Settings").tap();
    await button(peer, "Open Import and export").tap();
    const [backup] = await Promise.all([
      peer.waitForEvent("download"),
      button(peer, "Export compressed backup").tap(),
    ]);
    const { document } = parseCanonicalExport(
      gunzipSync(await readFile(await backup.path())).toString(),
    );
    expect(document.dataset.expenses).toHaveLength(102);
    expect(document.dataset.tombstones).toHaveLength(1);
    expect(document.changes.map((c) => c.id).sort()).toEqual(
      final.changes.map((c) => c.id).sort(),
    );
  } catch (error) {
    await peer.screenshot({ path: test.info().outputPath("peer-failure.png") })
      .catch(() => undefined);
    throw error;
  } finally {
    await oldContext.close();
    await oldServices.dispose();
    await newServices.dispose();
  }
});
