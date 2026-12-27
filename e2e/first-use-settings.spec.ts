import { expect, test } from "./playwright.ts";

test.use({
  viewport: { width: 360, height: 740 },
  hasTouch: true,
  isMobile: true,
});

test("first-use paths return to the welcome screen and settings rows work across their full width", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const heading = (name: string) =>
    page.getByRole("heading", { name, exact: true });
  const welcome = heading("Start tracking expenses");
  await page.goto("/");
  await button("Create first project").tap();
  await button("Cancel").tap();
  await expect(welcome).toBeVisible();
  await expect(button("Add")).toHaveCount(0);
  await button("Create first project").tap();
  await page.getByRole("textbox", { name: "Project name" }).fill(
    "Abandoned project",
  );
  await button("Back").tap();
  await button("Discard changes").tap();
  await expect(welcome).toBeVisible();
  await button("Restore JSON backup").tap();
  await button("Back").tap();
  await expect(welcome).toBeVisible();
  await button("Connect Google Drive").tap();
  await expect(heading("Google Drive sync")).toBeVisible();
  await button("Back").tap();
  await expect(welcome).toBeVisible();
  await button("Create first project").tap();
  await page.getByRole("textbox", { name: "Project name" }).fill("Stockholm");
  await button("Save project").tap();
  await button("Settings").tap();
  await expect(button("Open About")).toBeInViewport({ ratio: 1 });
  await page.getByText("Data and privacy", { exact: true }).tap();
  await expect(heading("Data and privacy")).toBeVisible();
  await expect(page.getByText("Not saved", { exact: true })).toHaveCount(2);
  await button("Delete data in this browser").tap();
  const modal = page.getByRole("dialog", {
    name: "Delete data in this browser?",
  });
  await expect(modal).toContainText(/unsynced/i);
  await modal.getByRole("button", { name: "Cancel" }).tap();
  await button("Back").tap();
  await page.getByText("Expense day starts at 03:00").tap();
  await page.locator("input[type=time]").fill("04:30");
  await button("Save preferences").tap();
  await expect(button("Save preferences")).toBeDisabled();
  await button("Back").tap();
  await expect(page.getByText("Expense day starts at 04:30")).toBeVisible();
  await button("Expenses").tap();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Project", exact: true }))
    .toHaveValue("Stockholm");
});
