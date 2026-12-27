import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./playwright.ts";
import {
  CAUSAL_SYNC_FILE_NAME,
  compactCausalSnapshot,
  createDatasetChange,
  emptyPortableDataset,
} from "../src/adapters/sync/causal.ts";
import { parseCanonicalExport } from "../src/domain/import-export/index.ts";

async function installRecoveryDrive(page: Page, stallStorage = false) {
  const dataset = emptyPortableDataset();
  dataset.projects.push({
    type: "project",
    schemaVersion: 1,
    id: "project-se",
    name: "Åland 交通",
    archived: false,
    defaultCurrency: "SEK",
  });
  dataset.expenses.push({
    schemaVersion: 1,
    type: "expense",
    id: "expense-1",
    categoryId: dataset.categories[0].id,
    projectId: "project-se",
    currency: "SEK",
    date: "2026-12-27",
    description: "Bröd",
    amount: "-14.5",
    source: "manual",
  });
  const change = createDatasetChange({
    actorId: "device-1",
    sequence: 1,
    id: "change-1",
    parents: [],
    dataset,
  });
  const body = JSON.stringify({
    schemaVersion: 2,
    type: "causal-sync-envelope",
    snapshot: compactCausalSnapshot({
      generation: 1,
      heads: [change.id],
      dataset,
      changes: [change],
    }),
  });
  await page.setViewportSize({ width: 360, height: 720 });
  await page.addInitScript(({ name, body, stallStorage }) => {
    if (stallStorage) {
      IDBFactory.prototype.open = () => new EventTarget() as IDBOpenDBRequest;
    }
    localStorage.setItem("did_it_drive_connection_mode", "direct");
    // IndexedDB was removed, but localStorage still has the old cooldown.
    localStorage.setItem(
      "did_it_automatic_sync_state",
      JSON.stringify({
        lastSuccessfulSyncAt: new Date().toISOString(),
        pendingLocalChanges: false,
      }),
    );
    const root = globalThis as unknown as Record<string, unknown>;
    const uploads: number[] = [];
    root.uploads = uploads;
    let authorized = false;
    let hold = !stallStorage;
    let file = {
      id: "drive-1",
      name,
      body,
      etag: "1",
      updatedAt: new Date().toISOString(),
    };
    root.__DID_IT_BECAME_WHAT_YOU_LIKE_SYNC_BOUNDARY__ = {
      mcpClient: {
        fetchInbox: async () => ({ operations: [], hasMcpKey: true }),
      },
      drive: {
        status: () => authorized ? "authorized" : "signed-out",
        authorize: async () => {
          authorized = true;
          return { accountId: "test@example.com", scopes: ["appDataFolder"] };
        },
        readRetirementMarker: async () => undefined,
        readAppData: async (fileName: string) => {
          if (fileName !== name) return undefined;
          if (hold) {
            hold = false;
            await new Promise<void>((resolve) => {
              root.finishSync = resolve;
            });
          }
          return file;
        },
        writeAppData: async (request: { name: string; body: string }) => {
          if (request.name === name) {
            file = { ...file, ...request, etag: "2" };
            uploads.push(-1);
            return file;
          }
          uploads.push(JSON.parse(request.body).projects.length);
          return { ...file, ...request };
        },
      },
    };
  }, { name: CAUSAL_SYNC_FILE_NAME, body, stallStorage });
}

async function downloadDriveCopy(page: Page) {
  const check = page.getByRole("button", { name: "Check Drive copy" });
  await expect(check).toBeVisible({ timeout: 18000 });
  await check.click();
  await expect(page.getByText(/1 project · 1 expense/)).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Drive JSON" }).click();
  const json = await readFile(await (await download).path(), "utf8");
  const { document } = parseCanonicalExport(json);
  expect(document.dataset.expenses).toMatchObject([{
    amount: "-14.5",
    description: "Bröd",
  }]);
  expect(document.dataset.projects[0].name).toBe("Åland 交通");
  expect(await page.evaluate(() => Reflect.get(window, "uploads"))).toEqual([]);
}

test("a fresh device can download the Drive file before sync and never publishes an empty ledger", async ({ isolatedContext }) => {
  test.setTimeout(50000);
  const page = await isolatedContext.newPage();
  await installRecoveryDrive(page);
  await page.goto("./");
  const connect = page.getByRole("button", {
    name: "Connect Google Drive",
    exact: true,
  });
  await connect.click();
  await expect(
    page.getByRole("heading", { name: "Google Drive and synchronization" }),
  ).toBeVisible();
  await connect.click();
  await page.waitForFunction(() => Reflect.has(window, "finishSync"));
  await expect(page.getByRole("progressbar", { name: "Reading Google Drive" }))
    .toBeVisible();
  await downloadDriveCopy(page);
  await page.evaluate(() => Reflect.get(window, "finishSync")());
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "uploads")))
    .toContain(1);
  expect(await page.evaluate(() => Reflect.get(window, "uploads"))).not
    .toContain(0);
  await page.getByRole("button", { name: "Expenses", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Project", exact: true }))
    .toHaveValue("Åland 交通");
});

test("a blocked IndexedDB connection still offers a read-only Drive download at startup", async ({ isolatedContext }) => {
  test.setTimeout(40000);
  const page = await isolatedContext.newPage();
  await installRecoveryDrive(page, true);
  await page.goto("./");
  await downloadDriveCopy(page);
});
