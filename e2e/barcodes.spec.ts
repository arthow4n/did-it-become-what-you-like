import { expect, test } from "./playwright.ts";

test.use({ viewport: { width: 390, height: 844 } });

test("barcode capture stays with a saved expense and receipt", async ({ isolatedContext }) => {
  test.setTimeout(60_000);
  const page = await isolatedContext.newPage();
  await page.addInitScript(() => {
    // Use real video frames and a synthetic detector; this does not require
    // either a physical camera or image decoding to test the app integration.
    class FixtureDetector {
      static async getSupportedFormats() {
        return ["ean_13", "upc_a", "code_128"];
      }

      async detect() {
        return [
          { format: "upc_a", rawValue: "036000291452" },
          { format: "ean_13", rawValue: "0036000291452" },
          { format: "code_128", rawValue: "LOCAL-DEMO" },
        ];
      }
    }
    Object.defineProperty(globalThis, "BarcodeDetector", {
      value: FixtureDetector,
      configurable: true,
    });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        const canvas = document.createElement("canvas");
        const graphics = canvas.getContext("2d");
        const stream = canvas.captureStream(10);
        const timer = setInterval(() => {
          if (stream.getVideoTracks()[0]?.readyState !== "live") {
            clearInterval(timer);
          } else {
            graphics?.fillRect(0, 0, canvas.width, canvas.height);
          }
        }, 100);
        return stream;
      },
    });
  });
  await page.clock.setFixedTime(new Date("2026-04-04T12:00:00"));
  await page.goto("/");
  await page.getByRole("button", { name: /Create first project/ }).click();
  await page.getByRole("textbox", { name: "Project name" }).fill(
    "Barcode project",
  );
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
    .toBeVisible();

  await page.goto("./#/expense/new");
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill(
    "12.50",
  );
  await page.getByRole("searchbox", { name: "Merchant" }).fill(
    "Barcode market",
  );
  await page.getByRole("button", { name: "Barcodes", exact: true }).click();
  await page.getByRole("button", { name: "Start barcode scanner" }).click();
  await expect(page.getByRole("button", { name: "Barcodes (2)", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
    .toBeVisible();
  await page.reload();
  await page.getByLabel("Expenses").getByRole("button", {
    name: /Barcode market/,
  }).click();
  await page.getByRole("button", { name: "Barcodes (2)", exact: true }).click();
  await expect(page.getByText("00036000291452", { exact: true })).toBeVisible();
  await expect(page.getByText("LOCAL-DEMO", { exact: true })).toBeVisible();

  await page.goto("./#/receipt/manual");
  await expect(page.getByRole("heading", { name: "Enter receipt manually" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  const details = page.getByRole("dialog", { name: "Edit receipt details" });
  await details.getByLabel("Merchant").fill("Barcode receipt");
  await details.getByLabel("Total paid").fill("5");
  await details.getByRole("button", { name: "Save details" }).click();
  await page.getByRole("button", { name: "Add item" }).click();
  const item = page.getByRole("dialog", { name: "Add receipt item" });
  await item.getByLabel("Description").fill("Receipt item");
  await item.getByLabel("Amount paid").fill("5");
  await item.getByRole("button", { name: "Save line" }).click();
  await page.getByRole("button", { name: "Barcodes", exact: true }).click();
  await page.getByRole("textbox", { name: "Enter barcode" }).fill(
    "RECEIPT-DEMO",
  );
  await page.getByRole("button", { name: "Add barcode" }).click();
  await page.getByRole("button", { name: "Save receipt with 1 item" }).click();
  const receiptGroup = page.locator("[data-receipt-group-id]");
  await expect(receiptGroup).toBeVisible();
  const viewReceipt = receiptGroup.getByRole("button", {
    name: "View receipt",
  });
  if (!(await viewReceipt.isVisible())) {
    await receiptGroup.getByRole("button", { name: /Barcode receipt/ }).click();
  }
  await viewReceipt.click();
  await expect(page.getByText("1 barcode", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  const savedDetails = page.getByRole("dialog", {
    name: "Edit receipt details",
  });
  await savedDetails.getByRole("button", { name: "Barcodes (1)", exact: true })
    .click();
  await expect(savedDetails.getByText("RECEIPT-DEMO", { exact: true }))
    .toBeVisible();
});
