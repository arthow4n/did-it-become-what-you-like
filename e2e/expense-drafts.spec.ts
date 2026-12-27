import { expect, test } from "./playwright.ts";

test.use({ viewport: { width: 390, height: 720 } });

test("an interrupted purchase and its later correction resume locally without saving twice", async ({ isolatedContext }) => {
  // This journey boots the full app five times, including a new tab.
  test.setTimeout(60_000);
  const page = await isolatedContext.newPage();
  const button = (name: string | RegExp) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
  await page.goto("/");
  await button("Create first project").click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sweden");
  await button("Save project").click();
  await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
    .toBeVisible();
  await button("Manual").click();
  const amount = page.getByRole("textbox", { name: "Amount", exact: true });
  const merchant = page.getByRole("searchbox", { name: "Merchant" });
  const description = page.getByRole("textbox", { name: /Description/ });
  await amount.fill("24,50");
  await merchant.fill("Åström 台北");
  await description.pressSequentially("Fika ");
  await page.reload();
  await expect(amount).toHaveValue("24.50");
  await expect(merchant).toHaveValue("Åström 台北");
  await expect(description).toHaveValue("Fika ");
  await button("Save expense").click();
  const expenses = page.getByRole("list", { name: "Expenses" });
  await expect(expenses.getByRole("button", { name: /Fika/ })).toHaveCount(1);
  await expect(expenses).toContainText("SEK -24.50");
  await button(/Fika/).click();
  await amount.fill("18,00");
  await page.reload();
  await expect(amount).toHaveValue("18.00");
  await expect(page.getByRole("heading", { name: "Edit expense" }))
    .toBeVisible();
  await page.goBack();
  await button("Discard changes").click();
  await expect(expenses).toContainText("SEK -24.50");
  await expect(button(/Resume .*draft/)).toHaveCount(0);
  await button("Manual").click();
  await expect(amount).toHaveValue("");
  await merchant.fill("Lunch");
  await amount.fill("87");
  // A fresh tab after the OS closed the editor must expose the draft without
  // counting it as spending. No history state is shared between these pages.
  await page.close();
  const reopened = await isolatedContext.newPage();
  await reopened.clock.setFixedTime(new Date(2026, 11, 27, 12));
  await reopened.goto("/");
  const list = reopened.getByRole("list", { name: "Expenses" });
  await expect(list.getByRole("button")).toHaveCount(1);
  await reopened.getByRole("button", { name: /Resume .*draft/ }).click();
  await expect(reopened.getByRole("searchbox", { name: "Merchant" }))
    .toHaveValue("Lunch");
  await reopened.getByRole("button", { name: "Save expense" }).click();
  await expect(list.getByRole("button")).toHaveCount(2);
  await reopened.reload();
  await expect(list.getByRole("button")).toHaveCount(2);
  await expect(reopened.getByRole("button", { name: /Resume .*draft/ }))
    .toHaveCount(0);
});
