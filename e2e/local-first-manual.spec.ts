import { expect, test } from "./playwright.ts";

test.describe("local-first-manual journey", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("local-first-manual saves a first local expense and restores it after reload", async ({ isolatedContext }) => {
    const page = await isolatedContext.newPage();
    // The default expense date rolls back before the day boundary.
    const localNoon = await page.evaluate(() =>
      new Date().setHours(12, 0, 0, 0)
    );
    await page.clock.setFixedTime(localNoon);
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

    await page.getByRole("button", { name: "Manual" }).click();
    await expect(page.getByRole("heading", { name: "New expense", level: 1 }))
      .toBeVisible();

    await page.getByRole("textbox", { name: "Amount" }).fill("12.50");
    await page.getByRole("searchbox", { name: "Merchant" }).fill(
      "Local market",
    );
    await page.getByRole("button", { name: "Save expense" }).click();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();
    await page.getByRole("status").filter({ hasText: "Local market saved." })
      .getByRole("button", { name: "Dismiss notification" }).click();
    await expect(page.getByText("Local market", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Manual" }).click();
    await expect(page.getByRole("heading", { name: "New expense", level: 1 }))
      .toBeVisible();
    await expect(page.getByRole("textbox", { name: "Amount" })).toHaveValue("");

    await page.getByRole("textbox", { name: "Amount" }).fill("7.25");
    await page.getByRole("searchbox", { name: "Merchant" }).fill(
      "Second market",
    );
    await page.getByRole("button", { name: "Save expense" }).click();

    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();
    await page.getByRole("status").filter({ hasText: "Second market saved." })
      .getByRole("button", { name: "Dismiss notification" }).click();
    await expect(page.getByText("Local market", { exact: true })).toBeVisible();
    await expect(page.getByText("Second market", { exact: true }))
      .toBeVisible();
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
    await page.goBack();
    await expect(page.getByRole("dialog", { name: "Unsaved changes" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Discard changes" }).click();
    await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
      .toBeVisible();

    await page.getByRole("button", { name: "Manual" }).click();
    await expect(page.getByRole("textbox", { name: "Amount" })).toBeVisible();
    await page.getByRole("textbox", { name: "Amount" }).fill("3.00");
    await page.getByRole("button", { name: "Discard draft" }).click();
    await expect(page.getByText("Discard unsaved changes?"))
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
  });
});
