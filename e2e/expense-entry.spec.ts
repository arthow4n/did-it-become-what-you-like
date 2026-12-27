import { expect, expectFieldInReach, test } from "./playwright.ts";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});
test("Save + next retains the chosen currency and date and clears purchase details", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();

  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
  await page.goto("./");
  await button("Create first project").click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sweden");
  await button("Save project").click();
  await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
    .toBeVisible();
  await button("Add").click();
  const amount = page.getByRole("textbox", { name: "Amount", exact: true });
  const merchant = page.getByRole("searchbox", { name: "Merchant" });
  const currency = page.getByRole("combobox", {
    name: "Currency",
    exact: true,
  });
  await expect(amount).toBeFocused();
  await currency.tap();
  await page.keyboard.type("eur");
  const option = page.getByRole("option", { name: "EUR", exact: true });
  await expect(option).toBeVisible();
  expect((await option.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await option.click();
  await amount.fill("24,50");
  await merchant.fill("Lunch");
  await page.setViewportSize({ width: 390, height: 390 });
  await expectFieldInReach(merchant);
  await expect(button("Save + next")).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  const date = page.getByLabel("Date", { exact: false }).first();
  const time = page.locator("input[type=\"time\"]");
  await expect(time).toHaveValue("12:00");
  await date.fill("2026-12-26");
  await expect(time).toHaveValue("");
  const next = button("Save + next");
  await expect(next).toBeInViewport({ ratio: 1 });
  await next.tap();
  await expect(amount).toHaveValue("");
  await expect(amount).toBeFocused();
  await expect(merchant).toHaveValue("");
  await expect(currency).toHaveValue("EUR");
  await expect(date).toHaveValue("2026-12-26");
  await expect(time).toHaveValue("");
  await expect(page.getByRole("radio", { name: "Spent" })).toBeChecked();
  await page.getByText("Money back", { exact: true }).click();
  await amount.fill("5");
  await merchant.fill("Return");
  await button("Save expense").click();
  const list = page.getByRole("list", { name: "Expenses" });
  await expect(list.getByRole("button")).toHaveCount(2);
  await expect(list).toContainText("EUR -24.50");
  await expect(list).toContainText("EUR +5");
  await expect(page.getByRole("group", { name: "Money summary" }))
    .toContainText("EUR -19.50");
  await list.getByText("Return").click();
  await expect(page.getByRole("radio", { name: "Money back" })).toBeChecked();
  await expect(next).toHaveCount(0);
  await expect(time).toHaveValue("");
  await button("Close").click();
  await button("Add").click();
  await expect(currency).toHaveValue("SEK");
  await expect(date).toHaveValue("2026-12-27");
  await expect(amount).toHaveValue("");
  await button("Save expense").click();
  await expect(amount).toBeFocused();
  await expect(amount).toHaveAttribute("aria-invalid", "true");
});

test("late entry uses the previous day without inventing a time and keeps a chosen time", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const tap = (name: string) =>
    page.getByRole("button", { name, exact: true }).tap();
  await page.clock.setFixedTime(new Date(2026, 11, 28, 1, 39));
  await page.goto("./");
  await tap("Create first project");
  await page.getByRole("textbox", { name: "Project name" }).fill("Personal");
  await tap("Save project");
  await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
    .toBeVisible();
  await tap("Add");
  const date = page.locator("input[type=\"date\"]");
  const time = page.locator("input[type=\"time\"]");
  await expect(date).toHaveValue("2026-12-27");
  await expect(time).toHaveValue("");
  await expect(time).toHaveAccessibleName("Time");
  await expect(page.getByRole("textbox", { name: "Description", exact: true }))
    .toBeEditable();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill("18");
  await page.getByRole("searchbox", { name: "Merchant" }).fill("Night café");
  await time.fill("22:30");
  await date.fill("2026-12-26");
  await expect(time).toHaveValue("22:30");
  await tap("Save expense");
  await page.getByText("Night café", { exact: true }).tap();
  await expect(time).toHaveValue("22:30");
  await date.fill("2026-12-27");
  await expect(time).toHaveValue("22:30");
});

test("returning after midnight clears only a suggested time, without creating an empty draft", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const tap = (name: string) =>
    page.getByRole("button", { name, exact: true }).tap();
  const resume = async (now: Date) => {
    await page.clock.setFixedTime(now);
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange"))
    );
  };
  await page.clock.setFixedTime(new Date(2026, 11, 27, 23, 45));
  await page.goto("./");
  await tap("Create first project");
  await page.getByRole("textbox", { name: "Project name" }).fill("Personal");
  await tap("Save project");
  await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
    .toBeVisible();
  await tap("Add");
  const time = page.locator("input[type=\"time\"]");
  await expect(time).toHaveValue("23:45");
  await resume(new Date(2026, 11, 28, 1));
  await expect(time).toHaveValue("");
  await tap("Close");
  await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
    .toBeVisible();
  await expect(page.getByRole("button", { name: /Resume .*draft/ }))
    .toHaveCount(0);

  await resume(new Date(2026, 11, 28, 18));
  await tap("Add");
  await expect(time).toHaveValue("18:00");
  const amount = page.getByRole("textbox", { name: "Amount", exact: true });
  await amount.fill("48");
  await page.clock.setFixedTime(new Date(2026, 11, 29, 1));
  await page.reload();
  await expect(amount).toHaveValue("48");
  await expect(time).toHaveValue("");
  await expect(page.locator("input[type=\"date\"]")).toHaveValue("2026-12-28");
  await time.fill("16:20");
  await resume(new Date(2026, 11, 30, 12));
  await expect(time).toHaveValue("16:20");
});
