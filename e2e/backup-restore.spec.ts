import { gunzipSync } from "node:zlib";
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { emptyPortableDataset } from "../src/adapters/sync/causal.ts";
import {
  createCanonicalExport,
  parseCanonicalExport,
  serializeCanonicalExport,
} from "../src/domain/import-export/index.ts";
import { expect, test } from "./playwright.ts";

test.use({
  viewport: { width: 360, height: 740 },
  hasTouch: true,
  isMobile: true,
});

function backup() {
  const dataset = emptyPortableDataset();
  dataset.projects.push({
    type: "project",
    schemaVersion: 1,
    id: "project-se",
    name: "Åland 交通",
    archived: false,
    defaultCurrency: "SEK",
  });
  dataset.projects.unshift({
    ...dataset.projects[0],
    id: "empty",
    name: "Old holiday",
    defaultCurrency: "EUR",
  });
  dataset.expenses.push({
    type: "expense",
    schemaVersion: 1,
    id: "expense-bread",
    categoryId: dataset.categories[0].id,
    projectId: "project-se",
    currency: "SEK",
    date: "2026-12-27",
    description: "Bröd",
    amount: "-14.5",
    source: "manual",
  });
  return createCanonicalExport({ dataset });
}

test("a fresh phone can correct a bad file, restore, export twice and reopen import safely", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const choose = (contents: string) =>
    page.locator("input[type=\"file\"]").setInputFiles({
      name: "Åland 交通.json",
      mimeType: "application/json",
      buffer: Buffer.from(contents),
    });
  const original = backup();
  const json = serializeCanonicalExport(original);
  const checkDownload = async (label: string) => {
    const file = page.waitForEvent("download", { timeout: 5000 });
    await button(label).tap();
    const copy =
      parseCanonicalExport(await readFile(await (await file).path(), "utf8"))
        .document;
    expect(copy.dataset.expenses).toEqual(original.dataset.expenses);
    expect(copy.dataset.projects).toEqual(original.dataset.projects);
  };

  await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
  await page.goto("/");
  await button("Restore JSON backup").tap();
  await choose("bad JSON");
  await expect(page.getByText("Import could not continue")).toBeVisible();
  await expect(button("Choose another file")).toBeVisible();
  await button("Choose another file").tap();
  await choose(json);
  await expect(button("Restore backup")).toBeInViewport({ ratio: 1 });
  await button("Restore backup").tap();
  await expect(page.getByText("Import completed.")).toBeVisible();
  await button("View expenses").tap();
  await expect(page.getByRole("list", { name: "Expenses" })).toContainText(
    "SEK -14.50",
  );
  await button("Settings").tap();
  await button("Open Import and export").tap();
  await checkDownload("Export plain JSON backup");
  await checkDownload("Export plain JSON backup");
  const download = page.waitForEvent("download");
  await button("Export compressed backup").tap();
  const archive = await download;
  expect(archive.suggestedFilename()).toMatch(/\.json\.gz$/);
  const buffer = await readFile(await archive.path());
  const plain = parseCanonicalExport(gunzipSync(buffer).toString()).document;
  expect(plain.dataset.expenses).toEqual(original.dataset.expenses);
  const chooseArchive = (data: Buffer) =>
    page.locator("input[type=\"file\"]").setInputFiles({
      name: "copy.json.gz",
      mimeType: "application/gzip",
      buffer: data,
    });
  await chooseArchive(buffer.subarray(0, -4));
  await expect(page.getByText(/Could not read the compressed backup/))
    .toBeVisible();
  await expect(button("Merge into current data")).toHaveCount(0);
  await chooseArchive(buffer);
  await page.getByRole("radio", { name: "Replace all current data" }).check();
  await checkDownload("Create safety export");
  await page.getByRole("checkbox", { name: /replace all current data/ })
    .check();
  await expect(button("Replace all current data")).toBeEnabled();
  await button("Back").tap();
  await button("Open Import and export").tap();
  await choose(json);
  await page.getByRole("radio", { name: "Replace all current data" }).check();
  await expect(button("Replace all current data")).toBeDisabled();
  await expect(button("Create safety export")).toBeVisible();
  await page.getByRole("radio", { name: "Merge into current data" }).check();
  await button("Merge into current data").tap();
  await button("View expenses").tap();
  await button("Settings").tap();
  await button("Open Import and export").tap();
  await chooseArchive(buffer);
  await page.getByRole("radio", { name: "Replace all current data" }).check();
  await checkDownload("Create safety export");
  await page.getByRole("checkbox", { name: /replace all current data/ })
    .check();
  await button("Replace all current data").tap();
  await expect(page.getByText("Import completed.")).toBeVisible();
  await button("View expenses").tap();
  await page.reload();
  await expect(page.getByRole("list", { name: "Expenses" }).getByRole("button"))
    .toHaveCount(1);
  await expect(page.getByRole("group", { name: "Money summary" }))
    .toContainText("SEK -14.50");
});
