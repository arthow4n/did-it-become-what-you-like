import { gunzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { parseCanonicalExport } from "../../src/domain/import-export/index.ts";
import { parseMcpSnapshot } from "../../src/domain/mcp/index.ts";
import { expect, test } from "../playwright.ts";
import { ledgerFixture } from "../../src/test-support/sync-ledger.ts";
import { installServices } from "./services.ts";

// Hold the final ledger size fixed while increasing the history from
// roughly ten new purchases per sync to one per sync.
for (
  const [expenses, history] of [[100, 8], [500, 24], [500, 250], [2000, 50]]
) {
  test(`sync ${expenses} purchases over ${history} changes`, async ({ isolatedContext }) => {
    const { body, records } = ledgerFixture(expenses, history);
    const page = await isolatedContext.newPage();
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const date = new Date("2026-12-27T12:00:00Z");
    await page.clock.setFixedTime(date);
    const services = await installServices(page, body);
    const { transfers, files } = services;
    const workers: number[] = [];
    page.on("worker", (worker) => {
      const started = performance.now();
      worker.on(
        "close",
        () => workers.push(Math.round(performance.now() - started)),
      );
    });
    let started: number;
    const start = () => {
      workers.length = 0;
      transfers.length = 0;
      started = performance.now();
    };
    const report = (stage: string, extra = {}) => {
      console.log(JSON.stringify({
        expenses,
        history,
        records,
        stage,
        link: services.link,
        elapsedMs: Math.round(performance.now() - started),
        workers,
        up: transfers.reduce((sum, t) => sum + t.up, 0),
        down: transfers.reduce((sum, t) => sum + t.down, 0),
        requests: transfers.map((t) => t.path),
        media: transfers.filter((t) => t.up + t.down > 5000),
        ...extra,
      }));
    };
    const published = () =>
      page.waitForResponse(
        (response) =>
          response.url().includes("/upload/drive/v3/files") &&
          response.status() === 200 &&
          (response.request().method() === "POST" ||
            response.url().includes("/projection?")),
        { timeout: 180_000 },
      );
    try {
      const synced = page.getByText("Synced", { exact: true });
      const finishSync = async (label: string) => {
        await expect(synced).toBeVisible();
        const elapsedMs = Math.round(performance.now() - started);
        // Wait for all inbox work to finish before starting a new sample. A
        // second launch check used to leak into the manual sync measurement.
        // Screen navigation is outside the elapsed time reported for sync.
        await button("AI inbox").tap();
        await expect(button("Check inbox")).toBeEnabled();
        report(label, { elapsedMs });
        expect(workers).toHaveLength(1);
        if (label !== "last-seen") {
          await button("Settings").tap();
          await button("Open Google Drive and sync").tap();
        }
      };
      start();
      await Promise.all([
        published(),
        page.goto("./?sync_connected=persisted#/settings/sync"),
      ]);
      await finishSync("first-pull");
      expect(parseMcpSnapshot(files[1].body).expenses).toHaveLength(expenses);
      const sync = async (label: string) => {
        await expect(button("Sync now")).toBeEnabled();
        start();
        await Promise.all([
          page.waitForResponse("**/api/mcp/inbox", { timeout: 180_000 }),
          button("Sync now").tap(),
        ]);
        await finishSync(label);
      };
      await sync("unchanged");
      expect(transfers.some((t) => t.up > 0)).toBe(false);
      await page.clock.setFixedTime(new Date(date.valueOf() + 61_000));
      await sync("last-seen");
      expect(transfers.some((t) => t.path === "patch-history")).toBe(true);
      start();
      const entry = await services.queue();
      report("mcp-add");
      expect(entry.status).toBe("queued");
      start();
      expect(await services.queue()).toMatchObject({
        opId: entry.opId,
        status: "already_queued",
      });
      report("mcp-retry");
      expect(await services.pending()).toBe(1);

      start();
      await Promise.all([published(), button("Check inbox").tap()]);
      await expect(page.getByText(/ChatGPT updated/)).toBeVisible();
      report("inbox-follow-up");
      expect(await services.pending()).toBe(0);
      expect(parseMcpSnapshot(files[1].body).expenses).toHaveLength(
        expenses + 1,
      );
      await page.getByText("Benchmark café", { exact: true }).tap();
      await page.getByRole("textbox", { name: "Amount", exact: true }).fill(
        "45,50",
      );
      start();
      await button("Save expense").tap();
      await expect(button("Sync now")).toBeEnabled();
      report("local-save");
      start();
      await Promise.all([published(), button("Sync now").tap()]);
      await expect(page.getByText(/ChatGPT updated/)).toBeVisible();
      report("edit-sync");
      const purchases = parseMcpSnapshot(files[1].body).expenses;
      expect(
        purchases.filter((e) => e.merchant === "Benchmark café").map((e) =>
          e.amount
        ),
      )
        .toEqual(["-45.5"]);

      await button("Settings").tap();
      await button("Open Import and export").tap();
      start();
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 180_000 }),
        button("Export plain JSON backup").tap(),
      ]);
      const file = await readFile(await download.path());
      report("backup", { bytes: file.length });
      start();
      const { document } = parseCanonicalExport(file.toString());
      report("validate-backup");
      expect(document.dataset.expenses).toEqual(purchases);
      expect(document.dataset.barcodeAssociations).toHaveLength(
        Math.ceil(expenses / 10),
      );
      expect(document.dataset.tombstones).toHaveLength(1);
      expect(document.changes).toHaveLength(
        JSON.parse(files[0].body).snapshot.changes.length,
      );
      start();
      const [archive] = await Promise.all([
        page.waitForEvent("download", { timeout: 180_000 }),
        button("Export compressed backup").tap(),
      ]);
      const compressed = await readFile(await archive.path());
      report("backup-gzip", { bytes: compressed.length });
      // Fixed browser clock and unchanged synced history allow byte comparison.
      expect(gunzipSync(compressed).equals(file)).toBe(true);
      for (
        const [stage, copy] of [["preview-plain", download], [
          "preview-gzip",
          archive,
        ]] as const
      ) {
        const path = test.info().outputPath(copy.suggestedFilename());
        await copy.saveAs(path);
        start();
        await page.locator("input[type=\"file\"]").setInputFiles(path);
        await expect(
          page.getByRole("heading", { name: "Validated JSON backup" }),
        ).toBeVisible();
        report(stage);
        await button("Choose another file").tap();
      }
    } finally {
      await services.dispose();
    }
  });
}
