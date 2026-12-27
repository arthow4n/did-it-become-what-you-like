import { expect, test } from "./playwright.ts";
import type { Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 800 } });

type PendingDriveFixture = {
  pulls: number;
  releaseFirstRead?: () => void;
  attemptedBody?: string;
  uploadedBody?: string;
};
const fixtureKey = "__DID_IT_DRIVE_TEST_FIXTURE__";

const BOUNDARY_KEY = "__DID_IT_BECAME_WHAT_YOU_LIKE_SYNC_BOUNDARY__";

async function installFakeDrive(
  page: Page,
  options: {
    readonly withConflict?: boolean;
    readonly pauseAndFailFirstExchange?: boolean;
  } = {},
): Promise<void> {
  const config = {
    boundaryKey: BOUNDARY_KEY,
    fixtureKey,
    pauseAndFail: options.pauseAndFailFirstExchange === true,
    withConflict: options.withConflict === true,
  };
  await page.addInitScript((config) => {
    const { boundaryKey, fixtureKey, withConflict, pauseAndFail } = config;
    // This fixture exercises the injected browser authorization boundary, not
    // the persisted-session server redirect.
    localStorage.setItem("did_it_drive_connection_mode", "direct");
    let authorizationCount = 0;
    let authorized = false;
    let writeCount = 0;
    let conflictReturned = false;
    let firstRead = true;
    let firstWrite = true;
    const testFixture: PendingDriveFixture = { pulls: 0 };
    const files = new Map<string, {
      readonly id: string;
      readonly name: string;
      readonly body: string;
      readonly etag: string;
      readonly updatedAt: string;
    }>();
    const emptyDataset = {
      schemaVersion: 1,
      format: "did-it-become-what-you-like.dataset",
      projects: [],
      categories: [],
      expenses: [],
      receipts: [],
      receiptPurchaseLines: [],
      receiptAdjustments: [],
      devices: [],
      tombstones: [],
      retirementMarkers: [],
      revisions: [],
      settings: {
        schemaVersion: 1,
        type: "portable-settings",
        id: "settings-portable",
        expenseDayBoundary: "03:00",
      },
    };
    const emptySnapshot = () => ({
      generation: 0,
      heads: [],
      changes: [],
      dataset: emptyDataset,
    });
    const conflictRecord = {
      schemaVersion: 1,
      type: "expense",
      id: "expense-conflict",
      projectId: "project-conflict",
      categoryId: "category-uncategorized",
      date: "2026-08-24",
      amount: "-10",
      currency: "SEK",
      description: "Conflict item",
      source: "manual",
    };
    const causal = {
      read: () => {
        testFixture.pulls += 1;
        return Promise.resolve(emptySnapshot());
      },
      exportPacket: () =>
        Promise.resolve({ generation: 0, heads: [], changes: [] }),
      applyPacket: (packet: {
        readonly generation: number;
        readonly heads: readonly string[];
        readonly changes: readonly unknown[];
      }) => {
        const conflicts = withConflict && !conflictReturned
          ? (() => {
            conflictReturned = true;
            return [{
              id: "conflict-routed",
              recordType: "expense",
              recordId: "expense-conflict",
              local: { ...conflictRecord, merchant: "Local market" },
              remote: { ...conflictRecord, merchant: "Remote market" },
              relatedChangeIds: ["change-local", "change-remote"],
            }];
          })()
          : [];
        return Promise.resolve({
          snapshot: {
            generation: packet.generation,
            heads: packet.heads,
            changes: packet.changes,
            dataset: emptyDataset,
          },
          appliedChangeIds: [],
          conflicts,
        });
      },
    };
    const drive = {
      status: () => authorized ? "authorized" : "signed-out",
      authorize: () => {
        authorizationCount += 1;
        authorized = true;
        return Promise.resolve({
          accountId: authorizationCount === 1
            ? "first@example.com"
            : "second@example.com",
          scopes: ["appDataFolder"],
        });
      },
      disconnect: () => {
        authorized = false;
        return Promise.resolve();
      },
      deleteEverywhere: () => Promise.resolve(),
      readRetirementMarker: () => Promise.resolve(undefined),
      listAppData: () => Promise.resolve([...files.values()]),
      readAppData: (name: string) => {
        if (pauseAndFail && firstRead) {
          firstRead = false;
          return new Promise<ReturnType<typeof files.get>>((resolve) => {
            testFixture.releaseFirstRead = () => resolve(files.get(name));
          });
        }
        return Promise.resolve(files.get(name));
      },
      writeAppData: (request: {
        readonly name: string;
        readonly body: string;
        readonly expectedEtag?: string;
      }) => {
        if (pauseAndFail && firstWrite) {
          firstWrite = false;
          testFixture.attemptedBody = request.body;
          return Promise.reject({ code: "unavailable" });
        }
        const current = files.get(request.name);
        if (
          request.expectedEtag !== undefined &&
          request.expectedEtag !== current?.etag
        ) {
          return Promise.reject({ code: "conflict" });
        }
        writeCount += 1;
        const file = {
          id: current?.id ?? `fake-file-${writeCount}`,
          name: request.name,
          body: request.body,
          etag: `fake-etag-${writeCount}`,
          updatedAt: new Date().toISOString(),
        };
        files.set(request.name, file);
        testFixture.uploadedBody = file.body;
        return Promise.resolve(file);
      },
      deleteAppData: (name: string) => {
        files.delete(name);
        return Promise.resolve();
      },
    };
    const globals = globalThis as unknown as Record<string, unknown>;
    globals[boundaryKey] = pauseAndFail ? { drive } : { drive, causal };
    globals[fixtureKey] = testFixture;
  }, config);
}

async function createProject(page: Page, name: string): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: /Create first project/ }).click();
  await page.getByRole("textbox", { name: "Project name" }).fill(name);
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
    .toBeVisible();
}

test("drive-reconnect routes authorization, account switching, sync, and reconnect through the fake Drive boundary", async ({ isolatedContext }) => {
  test.setTimeout(60_000);
  const page = await isolatedContext.newPage();
  await installFakeDrive(page);
  await createProject(page, "Drive journey project");
  await page.goto("/#/settings/sync");

  const pulls = () =>
    page.evaluate(
      (key) =>
        (globalThis as unknown as Record<string, PendingDriveFixture>)[key]
          .pulls,
      fixtureKey,
    );
  await page.getByRole("button", { name: "Connect Google Drive" }).click();
  await expect(page.getByText("first@example.com")).toBeVisible();
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  // The pending project was already included in the initial exchange.
  expect(await pulls()).toBe(1);
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
  expect(await pulls()).toBe(2);

  const account = page.getByRole("button", { name: "Connection and account" });
  await account.click();
  await page.getByRole("button", { name: "Switch Google account" }).click();
  await expect(page.getByText("second@example.com", { exact: true }))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Switch account" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Switch account" }).click();
  await expect(page.getByText("second@example.com", { exact: true }))
    .toBeVisible();

  await account.click();
  await page.getByRole("button", { name: "Disconnect this device" }).click();
  await expect(page.getByRole("button", { name: "Connect Google Drive" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Connect Google Drive" }).click();
  await expect(page.getByText("second@example.com", { exact: true }))
    .toBeVisible();
});

test("conflict-resolution routes field candidates and clears the global banner only after local resolution", async ({ isolatedContext }) => {
  // This journey performs two full routed sync projections after the conflict
  // write. Keep its timeout explicit instead of weakening the suite-wide
  // timeout for ordinary journeys.
  test.setTimeout(60_000);
  const page = await isolatedContext.newPage();
  await installFakeDrive(page, { withConflict: true });
  await createProject(page, "Conflict journey project");
  await page.goto("/#/settings/sync");
  await page.getByRole("button", { name: "Connect Google Drive" }).click();
  await expect(page.getByText("first@example.com")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Conflicts need review" }))
    .toBeVisible();

  await page.getByRole("button", { name: "Review conflicts" }).click();
  await page.getByRole("button", { name: /Expense record/ }).click();
  await expect(page.getByText("Conflicting field: Merchant")).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose this value" }))
    .toHaveCount(2);
  await page.getByRole("button", { name: "Choose this value" }).first().click();
  await page.getByRole("button", { name: "Save and review next" }).click();
  await expect(page.getByText("No conflicts need review")).toBeVisible();

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByText("Google account", { exact: true })).toBeVisible();
  await expect(page.getByText("Conflicts need review")).toHaveCount(0);
});

test("background sync retries a failed Drive upload and retains a concurrent local expense", async ({ isolatedContext }) => {
  test.setTimeout(60_000);
  const synced = await isolatedContext.newPage();
  await installFakeDrive(synced, { pauseAndFailFirstExchange: true });
  await createProject(synced, "Concurrent project");
  await synced.goto("/#/settings/sync");

  // The second page shares IndexedDB but has no Drive boundary installed.
  const writer = await isolatedContext.newPage();
  await writer.goto("/#/expenses");
  await writer.getByRole("button", { name: "Add", exact: true }).click();
  await writer.getByRole("textbox", { name: "Amount" }).fill("12.50");
  const currency = writer.getByRole("combobox", {
    name: "Currency",
    exact: true,
  });
  await currency.click();
  await currency.fill("SEK");
  await writer.getByRole("option", { name: "SEK", exact: true }).click();
  await writer.getByRole("searchbox", { name: "Merchant" }).fill(
    "Concurrent market",
  );

  const workers: string[] = [];
  synced.on("worker", (worker) => workers.push(worker.url()));
  await synced.getByRole("button", { name: "Connect Google Drive" }).click();
  await synced.waitForFunction(
    (key) =>
      typeof (globalThis as unknown as Record<string, PendingDriveFixture>)[key]
        ?.releaseFirstRead === "function",
    fixtureKey,
  );
  expect(workers.some((url) => url.includes("exchange.worker"))).toBe(true);
  await writer.getByRole("button", { name: "Save expense" }).click();
  await expect(writer.getByText("Concurrent market", { exact: true }))
    .toBeVisible();

  await synced.evaluate((key) => {
    (globalThis as unknown as Record<string, PendingDriveFixture>)[key]
      .releaseFirstRead?.();
  }, fixtureKey);
  const retry = synced.getByRole("button", { name: "Retry synchronization" });
  await expect(retry).toBeVisible();
  const attempted = await synced.evaluate(
    (key) =>
      (globalThis as unknown as Record<string, PendingDriveFixture>)[key]
        .attemptedBody,
    fixtureKey,
  );
  expect(attempted).toContain("Concurrent market");
  await retry.click();
  await expect(synced.getByText("Synced", { exact: true })).toBeVisible();
  const uploaded = await synced.evaluate(
    (key) =>
      (globalThis as unknown as Record<string, PendingDriveFixture>)[key]
        .uploadedBody,
    fixtureKey,
  );
  expect(uploaded).toContain("Concurrent market");

  await synced.goto("/#/expenses");
  await expect(synced.getByText("Concurrent market", { exact: true }))
    .toHaveCount(1);
  await expect(synced.getByLabel("Money summary")).toContainText(
    /Net spent\s*SEK -12\.50/,
  );
  await synced.reload();
  await expect(synced.getByText("Concurrent market", { exact: true }))
    .toHaveCount(1);
  await expect(synced.getByLabel("Money summary")).toContainText(
    /Net spent\s*SEK -12\.50/,
  );
});
