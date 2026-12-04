import { expect, test } from "./playwright.ts";

test.describe("local-first-manual journey", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("local-first-manual saves a first local expense and restores it after reload", async ({ isolatedContext }) => {
    const page = await isolatedContext.newPage();
    await page.clock.setFixedTime(
      await page.evaluate(() => new Date().setHours(12, 0, 0, 0)),
    );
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
    await expect(page.getByRole("button", { name: "Scan" }))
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

    await page.getByRole("button", { name: "Manual" }).click();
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
    await page.getByRole("button", { name: "Manual" }).click();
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
    await expect(
      page.getByLabel("Expenses").getByText("SEK -12.50", { exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Manual" }).click();
    await expect(page.getByRole("heading", { name: "New expense", level: 1 }))
      .toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();
    await expect(page.getByRole("dialog", { name: "Unsaved changes" }))
      .toHaveCount(0);

    await page.getByRole("button", { name: "Manual" }).click();
    await expect(page.getByRole("textbox", { name: "Amount" })).toBeVisible();
    await page.getByRole("textbox", { name: "Amount" }).fill("2.00");
    await resetRecordReads();
    await page.goBack();
    await expect(page.getByRole("dialog", { name: "Unsaved changes" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Discard changes" }).click();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();

    await page.getByRole("button", { name: "Manual" }).click();
    await expect(page.getByRole("textbox", { name: "Amount" })).toBeVisible();
    // A discard still checks the authoritative records snapshot for other tabs.
    await expect.poll(recordReads).toBe(1);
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
