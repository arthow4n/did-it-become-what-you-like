import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./playwright.ts";
import { installRecoveryDrive } from "./support/recovery-drive.ts";
import { parseCanonicalExport } from "../src/domain/import-export/index.ts";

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
