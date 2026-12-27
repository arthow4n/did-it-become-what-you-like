import { expect, test } from "./playwright.ts";

test.use({ viewport: { width: 360, height: 640 } });

test("amount filters keep incomplete signed input out of the ledger until Apply", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
  await page.goto("/");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Create first project").click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sweden");
  await button("Save project").click();
  await button("Manual").click();
  await page.getByRole("textbox", { name: "Amount" }).fill("18,50");
  await button("Save expense").click();
  const list = page.getByRole("list", { name: "Expenses" });
  await expect(list).toContainText("SEK -18.50");
  await button("Filters").click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  const min = dialog.getByRole("textbox", { name: /Minimum/ });
  const max = dialog.getByRole("textbox", { name: /Maximum/ });
  await min.pressSequentially("-");
  await expect(dialog).toBeVisible();
  expect(errors).toEqual([]);
  await button("Apply filters").click();
  await expect(min).toHaveAttribute("aria-invalid", "true");
  await expect(min).toBeFocused();
  await min.fill("-9,50");
  await max.fill("-10");
  await button("Apply filters").click();
  await expect(dialog.getByText(/minimum.*greater than.*maximum/i))
    .toBeVisible();
  await min.fill("20,50");
  await button("Change minimum sign").click();
  await expect(min).toHaveValue("-20.50");
  await button("Apply filters").click();
  await expect(dialog).toBeHidden();
  await expect(list).toContainText("SEK -18.50");
  // A removable range must fit on a single row at phone width.
  const chip = page.getByText("Amount: -20.5 to -10", { exact: true });
  await expect(chip).toBeVisible();
  expect(await chip.evaluate((element) => element.clientHeight)).toBeLessThan(
    64,
  );
  await button("Filters").click();
  await min.fill("-1");
  await button("Close").click();
  await expect(list).toContainText("SEK -18.50");
  await button("Filters").click();
  await expect(min).toHaveValue("-20.5");
  await max.fill("-19");
  await button("Apply filters").click();
  await expect(page.getByText("No expenses match these filters")).toBeVisible();
  await page.getByRole("button", { name: /Remove Amount/ }).click();
  await expect(list).toContainText("SEK -18.50");
  expect(errors).toEqual([]);
});
