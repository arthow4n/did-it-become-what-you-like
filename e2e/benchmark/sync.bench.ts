import { gunzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import {
  compactCausalSnapshot,
  createDatasetChange,
  expandCausalSnapshot,
} from "../../src/adapters/sync/causal.ts";
import {
  createSerializedCanonicalExport,
  parseCanonicalExport,
} from "../../src/domain/import-export/index.ts";
import {
  buildMcpSnapshot,
  parseMcpSnapshot,
} from "../../src/domain/mcp/index.ts";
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
    const { transfers, files, workerTransfers } = services;
    const smaller = process.env.SYNC_BENCH_DELTA === "1";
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
      workerTransfers.length = 0;
      started = performance.now();
    };
    const report = (stage: string, extra = {}) => {
      console.log(JSON.stringify({
        expenses,
        history,
        records,
        stage,
        link: services.link,
        upstream: services.upstream,
        smaller,
        workerUp: workerTransfers.reduce((sum, t) => sum + t.up, 0),
        workerDown: workerTransfers.reduce((sum, t) => sum + t.down, 0),
        workerRequests: workerTransfers.map((t) => t.path),
        uploads: transfers.filter((t) => t.up > 0),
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
          response.status() === 200 &&
          ((response.url().includes("/upload/drive/v3/files") &&
            (response.request().method() === "POST" ||
              response.url().includes("/projection?"))) ||
            (response.url().endsWith("/api/drive-transfer") &&
              !!response.request().postDataJSON().projection)),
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
        await page.getByRole("button", { name: /^AI inbox/ }).tap({
          timeout: 8000,
        });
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
      if (smaller) {
        await page.getByText("Smaller uploads", { exact: true }).tap({
          timeout: 5000,
        });
        const toggle = page.getByRole("switch", {
          name: "Use smaller uploads on this device",
        });
        await expect(toggle).not.toBeChecked({ timeout: 5000 });
        await toggle.tap({ timeout: 5000 });
        await expect(toggle).toBeChecked({ timeout: 5000 });
        await expect(toggle).toBeEnabled();
        await page.screenshot({
          path: test.info().outputPath("smaller-uploads.png"),
          animations: "disabled",
        });
        await page.getByText("Smaller uploads", { exact: true }).tap();
      } else {
        await expect(page.getByText("Smaller uploads", { exact: true }))
          .toHaveCount(0);
      }
      await sync("unchanged");
      expect(transfers.some((t) => t.up > 0)).toBe(false);
      await page.clock.setFixedTime(new Date(date.valueOf() + 61_000));
      await sync("last-seen");
      expect(
        transfers.some((t) =>
          t.path === (smaller ? "transfer-history-delta" : "patch-history")
        ),
      ).toBe(true);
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
      if (smaller) {
        expect(transfers.map((t) => t.path)).toEqual(
          expect.arrayContaining([
            "transfer-history-delta",
            "transfer-projection-delta",
          ]),
        );
        expect(transfers.reduce((sum, t) => sum + t.up, 0)).toBeLessThan(16384);
      }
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
      // Compare all historical values, parents, heads and materialized data.
      const saved = expandCausalSnapshot(JSON.parse(files[0].body).snapshot);
      const canonical = createSerializedCanonicalExport({
        ...saved,
        changes: saved.changes.map((change) => ({
          ...change,
          payload: change.payload as Record<string, unknown>,
        })),
        exportedAt: document.exportedAt,
      });
      expect(file.equals(Buffer.from(canonical.json))).toBe(true);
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
      // A regular v2 peer edits this purchase while the phone is idle.
      // Compare an older writer that reorders, then one that appends.
      const baseline = process.env.SYNC_BENCH_BASELINE === "1";
      await button("Settings").tap();
      await button("Open Google Drive and sync").tap();
      for (
        const [sequence, amount] of [[1, "-52.75"], [2, "-53.81"]] as const
      ) {
        const reorder = sequence === 1;
        const prior = expandCausalSnapshot(JSON.parse(files[0].body).snapshot);
        const dataset = structuredClone(prior.dataset);
        dataset.expenses.find((e) => e.merchant === "Benchmark café")!.amount =
          amount;
        const other = createDatasetChange({
          id: reorder ? "before-existing-changes" : "another-peer-change",
          actorId: "device-peer",
          sequence,
          parents: prior.heads,
          dataset,
        });
        const changes = [...prior.changes, other];
        if (reorder) {
          changes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        }
        files[0].body = JSON.stringify({
          schemaVersion: 2,
          type: "causal-sync-envelope",
          snapshot: compactCausalSnapshot({
            ...prior,
            dataset,
            heads: [other.id],
            changes,
          }),
        });
        files[0].version++;
        files[1].body = JSON.stringify(
          buildMcpSnapshot(dataset, prior.generation, date.toISOString()),
        );
        files[1].version++;
        const expectedVersion = files[0].version;
        const publishedVersion = files[1].version;
        await expect(button("Sync now")).toBeEnabled();
        start();
        await Promise.all([
          baseline ? published() : page.waitForResponse(
            (response) =>
              response.status() === 206 &&
              response.url().includes("/drive/v3/files/projection?"),
            { timeout: 20000 },
          ),
          button("Sync now").tap(),
        ]);
        await expect(synced).toBeVisible();
        report(reorder ? "catch-up" : "append-catch-up");
        expect(files[0].version).toBe(expectedVersion);
        expect(transfers.filter((t) => t.path === "get-history")).toHaveLength(
          baseline || reorder ? 1 : 0,
        );
        if (!baseline) {
          expect(files[1].version).toBe(publishedVersion);
          expect(transfers.some((t) => t.up > 0)).toBe(false);
          expect(transfers.filter((t) => t.path === "range-projection"))
            .toHaveLength(1);
          if (!reorder) {
            expect(transfers.filter((t) => t.path === "range-history"))
              .toHaveLength(3);
            expect(transfers.reduce((sum, t) => sum + t.down, 0)).toBeLessThan(
              Buffer.byteLength(files[0].body) / 4,
            );
          }
        }
        expect(
          parseMcpSnapshot(files[1].body).expenses.filter((e) =>
            e.merchant === "Benchmark café"
          ).map((e) => e.amount),
        ).toEqual([amount]);
        await page.getByRole("button", { name: /^AI inbox/ }).tap();
        await expect(button("Check inbox")).toBeEnabled();
        await button("Settings").tap();
        await button("Open Google Drive and sync").tap();
      }
      const expectedVersion = files[0].version;
      start();
      await Promise.all([
        page.waitForResponse("**/api/mcp/inbox", { timeout: 30000 }),
        page.goto("./?sync_connected=persisted&test_reload=1#/settings/sync"),
      ]);
      await expect(button("Sync now")).toBeEnabled({ timeout: 15000 });
      report("reopen");
      // The one-hour cooldown separates launch from the first manual sync.
      await sync("reload");
      expect(transfers.filter((t) => t.path === "get-history")).toHaveLength(
        baseline ? 1 : 0,
      );
      expect(files[0].version).toBe(expectedVersion);
      await page.getByRole("button", { name: /^AI inbox/ }).tap({
        timeout: 8000,
      });
      await page.getByText("Benchmark café", { exact: true }).tap({
        timeout: 8000,
      });
      const price = page.getByRole("textbox", { name: "Amount", exact: true });
      await expect(price).toHaveValue(/^[-−]?53[.,]81$/, { timeout: 5000 });
      // First edit after a reload without a complete projection in memory.
      await price.fill("62,08");
      await button("Save expense").tap();
      await expect(button("Sync now")).toBeEnabled();
      start();
      await Promise.all([published(), button("Sync now").tap()]);
      await expect(page.getByText(/ChatGPT updated/)).toBeVisible();
      report("cold-edit");
      if (smaller) {
        expect(transfers.map((t) => t.path)).toEqual(
          expect.arrayContaining([
            "transfer-history-delta",
            "transfer-projection-gzip",
          ]),
        );
      }
      expect(
        parseMcpSnapshot(files[1].body).expenses.find((e) =>
          e.merchant === "Benchmark café"
        )?.amount,
      ).toBe("-62.08");
    } finally {
      await services.dispose();
    }
  });
}
