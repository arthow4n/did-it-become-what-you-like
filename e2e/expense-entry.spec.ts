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
  await date.fill("2026-12-26");
  const next = button("Save + next");
  await expect(next).toBeInViewport({ ratio: 1 });
  await next.tap();
  await expect(amount).toHaveValue("");
  await expect(amount).toBeFocused();
  await expect(merchant).toHaveValue("");
  await expect(currency).toHaveValue("EUR");
  await expect(date).toHaveValue("2026-12-26");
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
  await button("Close").click();
  await button("Add").click();
  await expect(currency).toHaveValue("SEK");
  await expect(date).toHaveValue("2026-12-27");
  await expect(amount).toHaveValue("");
  await button("Save expense").click();
  await expect(amount).toBeFocused();
  await expect(amount).toHaveAttribute("aria-invalid", "true");
});
