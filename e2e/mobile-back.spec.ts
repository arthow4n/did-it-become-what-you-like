import { expect, test } from "./playwright.ts";

test.use({
  viewport: { width: 360, height: 740 },
  hasTouch: true,
  isMobile: true,
});

test("Back dismisses just the top sheet, keeps the edit, and skips completed expenses", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const heading = (name: string) =>
    page.getByRole("heading", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await page.goto("/");
  await button("Create first project").tap();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sweden");
  await button("Save project").tap();
  await heading("Expenses").waitFor();
  await button("Settings").tap();
  await heading("Settings").waitFor();
  await button("Expenses").tap();
  await button("Filters").tap();
  await dialog.getByRole("textbox", { name: /Minimum/ }).fill("-13");
  await page.setViewportSize({ width: 360, height: 380 });
  await dialog.evaluate((sheet) => sheet.scrollTop = sheet.scrollHeight);
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeInViewport({ ratio: 1 });
  await expect(button("Apply filters")).toBeInViewport({ ratio: 1 });
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(heading("Expenses")).toBeVisible();
  await expect(page).toHaveURL(/#\/expenses$/);
  await button("Filters").tap();
  await expect(dialog.getByRole("textbox", { name: /Minimum/ })).toHaveValue(
    "",
  );
  expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await close.tap();
  await page.setViewportSize({ width: 360, height: 740 });
  await button("Add").tap();
  const amount = page.getByRole("textbox", { name: "Amount" });
  await amount.fill("66,3");
  const merchant = page.getByRole("searchbox", { name: "Merchant" });
  await merchant.fill("Bröd 八里");
  await button("Barcodes").tap();
  await expect(dialog).toHaveAccessibleName("Barcodes");
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(merchant).toHaveValue("Bröd 八里");
  await button("Close").tap();
  await expect(dialog.getByRole("button", { name: "Keep editing" }))
    .toBeInViewport({ ratio: 1 });
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(merchant).toHaveValue("Bröd 八里");
  await button("Save expense").tap();
  const list = page.getByRole("list", { name: "Expenses" });
  await expect(list).toContainText("SEK -66.30");
  await page.goBack();
  await expect(heading("Settings")).toBeVisible();
  await button("Expenses").tap();
  await list.getByRole("button", { name: /Bröd/ }).tap();
  await button("Delete this expense").tap();
  await expect(dialog).toContainText("Bröd 八里");
  await expect(dialog).toContainText("SEK -66.30");
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await amount.fill("76");
  await page.goBack();
  await expect(dialog).toHaveAccessibleName("Unsaved changes");
  await button("Keep editing").tap();
  await expect(amount).toHaveValue("76");
  await page.goBack();
  await button("Discard changes").tap();
  await expect(list).toContainText("SEK -66.30");
});
