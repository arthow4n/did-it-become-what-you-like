import { expect, test } from "./playwright.ts";

test.describe("local-first-manual journey", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("local-first-manual saves a first local expense and restores it after reload", async ({ isolatedContext }) => {
    const page = await isolatedContext.newPage();
    await page.clock.setFixedTime(
      await page.evaluate(() => new Date().setHours(12, 0, 0, 0)),
    );
    const saveWorkers: string[] = [];
    page.on("worker", (worker) => {
      if (worker.url().includes("manual-save.worker")) {
        saveWorkers.push(worker.url());
      }
    });
    await page.goto("/");

    await expect(page.getByRole("heading", { name: "Start tracking expenses" }))
      .toBeVisible();
    await page.getByRole("button", { name: /Create first project/ }).click();
    await expect(page.getByRole("heading", { name: "Create project" }))
      .toBeVisible();

    await page.getByRole("textbox", { name: "Project name" }).fill(
      "Sweden project",
    );
    await page.getByRole("button", { name: "Save project" }).click();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();

    await expect(page.getByRole("button", { name: "Expenses" }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "AI inbox" }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Organize" }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Settings" }))
      .toBeVisible();

    await page.evaluate(() => {
      const state = window as unknown as {
        recordReads: number;
        organizationReads: number;
      };
      state.recordReads = 0;
      state.organizationReads = 0;
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        if (
          this.name === "settings" && key === "project-category-organization"
        ) {
          state.organizationReads += 1;
        }
        return get.call(this, key);
      };
      const getAll = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === "records") state.recordReads += 1;
        return getAll.apply(this, args);
      };
    });
    const resetRecordReads = () =>
      page.evaluate(() => {
        const state = window as unknown as {
          recordReads: number;
          organizationReads: number;
        };
        state.recordReads = 0;
        state.organizationReads = 0;
      });
    const recordReads = () =>
      page.evaluate(() =>
        (window as unknown as { recordReads: number }).recordReads
      );

    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("heading", { name: "New expense", level: 1 }))
      .toBeVisible();

    // Closed shared pickers must not mount complete hidden catalogues. Opening
    // still supports the keyboard, search, and all currencies with native scroll.
    const currency = page.getByRole("combobox", {
      name: "Currency",
      exact: true,
    });
    await expect(page.getByRole("option", { includeHidden: true })).toHaveCount(
      0,
    );
    await currency.focus();
    await expect(currency).toHaveAttribute("aria-expanded", "false");
    await currency.press("ArrowDown");
    await expect(currency).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("option", { name: "USD", exact: true }))
      .toBeAttached();
    const options = page.locator(".ds-select-options:visible");
    expect(
      await options.evaluate((element) => getComputedStyle(element).overflowY),
    ).toBe("auto");
    await currency.fill("USD");
    await expect(page.getByRole("option", { name: "USD", exact: true }))
      .toBeVisible();
    await currency.press("ArrowDown");
    await currency.press("Enter");
    await expect(currency).toHaveValue("USD");
    await expect(page.getByRole("option", { includeHidden: true })).toHaveCount(
      0,
    );
    await currency.click();
    await currency.fill("SEK");
    await page.getByRole("option", { name: "SEK", exact: true }).click();
    await expect(currency).toHaveValue("SEK");

    await page.getByRole("textbox", { name: "Amount" }).fill("12.50");
    await page.getByRole("searchbox", { name: "Merchant" }).fill(
      "Local market",
    );
    await resetRecordReads();
    await page.getByRole("button", { name: "Save expense" }).click();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();
    // Creating a project changes the snapshot. The first save refreshes it.
    await expect.poll(() =>
      page.evaluate(() =>
        (window as unknown as { organizationReads: number }).organizationReads
      )
    ).toBeGreaterThan(0);
    expect(await recordReads()).toBe(1);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("heading", { name: "New expense", level: 1 }))
      .toBeVisible();
    await expect(page.getByRole("textbox", { name: "Amount" })).toHaveValue("");
    await expect(
      page.getByRole("group", { name: "Recent merchant suggestions" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Local market", exact: true }),
    ).toHaveCount(0);

    await page.getByRole("textbox", { name: "Amount" }).fill("7.25");
    await page.getByRole("searchbox", { name: "Merchant" }).fill(
      "Second market",
    );
    await resetRecordReads();
    await page.getByRole("button", { name: "Save expense" }).click();

    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();
    await expect(page.getByText("Local market", { exact: true })).toBeVisible();
    await expect(page.getByText("Second market", { exact: true }))
      .toBeVisible();
    await expect.poll(() =>
      page.evaluate(() =>
        (window as unknown as { organizationReads: number }).organizationReads
      )
    ).toBeGreaterThan(0);
    expect(await recordReads()).toBe(0);
    expect(saveWorkers).toHaveLength(1);
    await expect(
      page.getByLabel("Expenses").getByText("SEK -12.50", { exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("heading", { name: "New expense", level: 1 }))
      .toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();
    await expect(page.getByRole("dialog", { name: "Unsaved changes" }))
      .toHaveCount(0);

    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Amount" })).toBeVisible();
    await page.getByRole("textbox", { name: "Amount" }).fill("2.00");
    await resetRecordReads();
    await page.goBack();
    await expect(page.getByRole("dialog", { name: "Unsaved changes" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Discard changes" }).click();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();

    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Amount" })).toBeVisible();
    // The refresh still checks the snapshot and current organization settings.
    // The unchanged record version makes a collection read unnecessary.
    await expect.poll(() =>
      page.evaluate(() =>
        (window as unknown as { organizationReads: number }).organizationReads
      )
    ).toBeGreaterThan(0);
    expect(await recordReads()).toBe(0);
    await page.getByRole("textbox", { name: "Amount" }).fill("3.00");
    await expect(page.getByRole("dialog", { name: "Unsaved changes" }))
      .toHaveCount(0);
    await page.getByRole("button", { name: "Expenses" }).click();
    await expect(page.getByRole("dialog", { name: "Unsaved changes" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Discard changes" }).click();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();
    await expect(page.getByText("Local market", { exact: true })).toBeVisible();
    await expect(page.getByText("Second market", { exact: true }))
      .toBeVisible();
    await expect(page.getByRole("group", { name: "Money summary" }))
      .toContainText("SEK -19.75");

    await page.getByLabel("Expenses").getByRole("button", {
      name: /Second market/,
    }).click();
    const merchant = page.getByRole("searchbox", {
      name: "Merchant",
      exact: true,
    });
    await expect(merchant).toHaveValue("Second market");
    await merchant.fill("Edited market");
    await page.getByRole("button", { name: "Save expense" }).click();
    const feed = page.getByLabel("Expenses");
    await expect(feed.getByText("Edited market", { exact: true }))
      .toBeVisible();

    const find = page.getByRole("searchbox", { name: "Find" });
    await find.fill("Edited market");
    await expect(feed.getByText("Local market", { exact: true })).toHaveCount(
      0,
    );
    await find.fill("");
    await expect(feed.getByText("Local market", { exact: true })).toBeVisible();
  });
});

test.describe("manual worker failures", () => {
  // Requests must reach the fault injector instead of the precache.
  test.use({ serviceWorkers: "block" });
  for (const fault of ["transaction", "reply"] as const) {
    test(`manual save can retry a worker ${fault} failure without duplicating a row`, async ({ isolatedContext }) => {
      const page = await isolatedContext.newPage();
      let inject = true;
      await page.route(
        /^http:\/\/127\.0\.0\.1:5173\/.*\/manual-save\.worker(?:-[^/?]+)?\.(?:js|ts)(?:\?|$)/,
        async (route) => {
          if (!inject) {
            await route.continue();
            return;
          }
          inject = false;
          const response = await route.fetch();
          const injection = fault === "transaction"
            ? `
            const originalPut = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function (...args) {
              if (this.name === "repository-documents") {
                throw new DOMException("fixture", "QuotaExceededError");
              }
              return Reflect.apply(originalPut, this, args);
            };
          `
            : `
            const emit = globalThis.postMessage.bind(globalThis);
            globalThis.postMessage = (message) => emit(message.type === "saved"
              ? { type: "failed", error: { code: "unavailable", operation: "manual-expense.worker" } }
              : message);
          `;
          await route.fulfill({
            status: response.status(),
            contentType: "application/javascript",
            headers: { "Cache-Control": "no-store" },
            body: injection + await response.text(),
          });
        },
      );

      await page.goto("/");
      await page.getByRole("button", { name: /Create first project/ }).click();
      await page.getByRole("textbox", { name: "Project name" }).fill(
        "Retry project",
      );
      await page.getByRole("button", { name: "Save project" }).click();
      await page.getByRole("button", { name: "Add", exact: true }).click();
      const amount = page.getByRole("textbox", { name: "Amount" });
      await amount.fill("12.50");
      const currency = page.getByRole("combobox", {
        name: "Currency",
        exact: true,
      });
      await currency.click();
      await currency.fill("SEK");
      await page.getByRole("option", { name: "SEK", exact: true }).click();
      await page.getByRole("searchbox", { name: "Merchant" }).fill(
        "Retry market",
      );
      await page.getByRole("button", { name: "Save expense" }).click();

      const retry = page.getByRole("button", { name: "Retry save" });
      await expect(retry).toBeVisible();
      await expect(amount).toHaveValue("12.50");
      const reader = await isolatedContext.newPage();
      await reader.goto("/#/expenses");
      await expect(
        reader.getByRole("heading", { name: "Expenses", exact: true }),
      )
        .toBeVisible();
      await expect(reader.getByText("Retry market", { exact: true }))
        .toHaveCount(fault === "transaction" ? 0 : 1);
      await reader.close();
      await retry.click();
      await expect(page.getByText("Retry market", { exact: true })).toHaveCount(
        1,
      );
      await expect(page.getByLabel("Money summary")).toContainText(
        /Net spent\s*SEK -12\.50/,
      );
      await page.reload();
      await expect(page.getByText("Retry market", { exact: true })).toHaveCount(
        1,
      );
    });
  }
});
