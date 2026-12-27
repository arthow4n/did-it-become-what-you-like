import { expect, test } from "./playwright.ts";

test.use({ viewport: { width: 390, height: 844 } });

test("the first expense is reachable without scrolling and editing keeps the period and search", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
  await page.goto("/");
  await button("Create first project").click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sweden");
  await button("Save project").click();
  const amount = page.getByRole("textbox", { name: "Amount", exact: true });
  const list = page.getByRole("list", { name: "Expenses" });
  const summary = page.getByRole("group", { name: "Money summary" });
  for (const [name, price] of [["Åström", "25.50"], ["Bageri", "20"]]) {
    await button("Add").click();
    await amount.fill(price);
    await page.getByRole("searchbox", { name: "Merchant" }).fill(name);
    await button("Save expense").click();
    await expect(list.getByText(name)).toBeVisible();
  }
  await expect(summary).toContainText("SEK -45.50");
  const row = list.getByRole("button").first();
  await expect(row).toBeInViewport({ ratio: 1 });
  const nav = page.getByRole("navigation", { name: "Application" });
  const bottom = await row.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(
    await nav.evaluate((el) => el.getBoundingClientRect().top),
  );
  await button("Breakdown").click();
  await expect(page.getByRole("list", { name: "Category totals" }))
    .toContainText("SEK -45.50");
  await button("Breakdown").click();
  const period = page.getByRole("radiogroup", { name: "Period" });
  await period.getByText("Month", { exact: true }).click();
  const find = page.getByRole("searchbox", { name: "Find" });
  await find.fill("Åström");
  await expect(summary).toContainText("SEK -25.50");
  await list.getByText("SEK -25.50").click();
  await expect(amount).toHaveValue("25.5");
  await amount.fill("17.40");
  await button("Save expense").click();
  await expect(find).toHaveValue("Åström");
  await expect(period.getByRole("radio", { name: "Month" })).toBeChecked();
  await expect(summary).toContainText("SEK -17.40");
  await expect(list.getByRole("button", { name: /Åström/ })).toBeFocused();
  await button("Clear search").click();
  await expect(summary).toContainText("SEK -37.40");
  await expect(list.getByRole("button")).toHaveCount(2);
  await page.reload();
  await expect(list).toContainText("SEK -17.40");
  await expect(summary).toContainText("SEK -37.40");
});

test.describe("Finding a purchase by memory", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 360, height: 740 },
  });
  test("search all dates keeps the query after correction and separates each currency", async ({ isolatedContext }) => {
    const page = await isolatedContext.newPage();
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
    await page.goto("/");
    await button("Create first project").tap();
    await page.getByRole("textbox", { name: "Project name" }).fill("Sweden");
    await button("Save project").tap();
    const amount = page.getByRole("textbox", { name: "Amount", exact: true });
    const summary = page.getByRole("group", {
      name: "Money summary",
      exact: true,
    });
    const find = page.getByRole("searchbox", { name: "Find" });
    const list = page.getByRole("list", { name: "Expenses" });
    for (
      const [price, code, shop] of [["15", "SEK", "Södra"], [
        "12.90",
        "SEK",
        "Cafe",
      ], ["30", "TWD", "Cafe"]]
    ) {
      await button("Add").tap();
      await amount.fill(price);
      await page.getByLabel("Date", { exact: false }).first().fill(
        "2024-06-11",
      );
      if (code === "TWD") {
        await page.getByRole("combobox", { name: "Currency" }).fill(code);
        await page.getByRole("option", { name: /^TWD/ }).tap();
      }
      await page.getByRole("searchbox", { name: "Merchant" }).fill(shop);
      await button("Save expense").tap();
      await expect(list.getByText(shop).first()).toBeVisible();
    }
    await button("Today").tap();
    await find.fill("Cafe");
    await button("Search all dates").tap();
    await expect(list.getByRole("button")).toHaveCount(2);
    await expect(list.getByRole("heading", { name: /2024/ })).toHaveCount(1);
    await expect(summary).toContainText("SEK -12.90");
    await expect(summary).toContainText("TWD -30");
    await list.getByRole("button", { name: /Cafe.*SEK/ }).tap();
    await amount.fill("17.40");
    await button("Save expense").tap();
    await expect(find).toHaveValue("Cafe");
    await expect(summary).toContainText("SEK -17.40");
    await button("Clear search").tap();
    await expect(summary).toContainText("SEK -32.40");
    await button("Breakdown").tap();
    await page.getByRole("list", { name: "TWD category totals" }).getByRole(
      "button",
      { name: "Uncategorized" },
    ).tap();
    await expect(list.getByRole("button")).toHaveCount(1);
    await expect(summary).not.toContainText("SEK");
    await expect(summary).toContainText("TWD -30");
    await button("Remove TWD").tap();
    await expect(list.getByRole("button")).toHaveCount(3);
    await button("Today").tap();
    await expect(page.getByRole("radio", { name: "Day" })).toBeChecked();
  });
});
