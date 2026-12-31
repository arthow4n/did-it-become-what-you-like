import { expect, test } from "./playwright.ts";

test.use({
  isMobile: true,
  hasTouch: true,
  viewport: { width: 390, height: 844 },
});

test("barcode capture stays with a saved expense and receipt", async ({ isolatedContext }) => {
  test.setTimeout(60_000);
  const page = await isolatedContext.newPage();
  await page.addInitScript(() => {
    // Keep evidence across the expense reload and receipt navigation.
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!this.muted) sessionStorage.setItem("scan-audio", this.tagName);
      return play.call(this);
    };
    globalThis.AudioContext = class extends AudioContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        sessionStorage.setItem("scan-audio", "Web Audio");
      }
    };

    // Use real video frames and a synthetic detector; this does not require
    // either a physical camera or image decoding to test the app integration.
    class FixtureDetector {
      static async getSupportedFormats() {
        return ["ean_13", "upc_a", "code_128"];
      }

      async detect() {
        const fixture = sessionStorage.getItem("scan-fixture");
        if (fixture === "receipt") {
          return [{ format: "code_128", rawValue: "RECEIPT-DEMO" }];
        }
        if (fixture === "first") {
          return [{ format: "upc_a", rawValue: "036000291452" }];
        }
        if (fixture !== "active") return [];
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
  const trigger = page.getByRole("button", {
    name: "Barcodes",
    exact: true,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
  await page.evaluate(() => sessionStorage.setItem("scan-fixture", "first"));
  await trigger.click();
  const scanner = page.getByRole("dialog", { name: "Barcodes" });
  await expect(scanner).toBeVisible();
  await expect(scanner.getByLabel("Live barcode camera preview")).toBeVisible();
  await expect(scanner.getByRole("textbox", { name: "Enter barcode" }))
    .toBeVisible();
  const added = scanner.getByText("Added", { exact: true });
  await expect(added).toBeInViewport();
  await expect(added).toHaveCSS("border-inline-start-width", "20px");
  await page.evaluate(() => sessionStorage.setItem("scan-fixture", "active"));
  await expect(added).toHaveCSS("border-inline-start-width", "40px");
  await expect(scanner.getByRole("status")).toContainText(
    "2 barcodes on this entry",
  );
  await expect(added).toHaveCount(0);
  await scanner.getByRole("button", { name: "Done", exact: true }).click();
  await expect(scanner).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Barcodes (2)", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => sessionStorage.removeItem("scan-fixture"));
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(page.getByRole("heading", { name: "Expenses", exact: true }))
    .toBeVisible();
  await page.reload();
  await page.getByLabel("Expenses").getByRole("button", {
    name: /Barcode market/,
  }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => sessionStorage.setItem("scan-fixture", "active"));
  await page.getByRole("button", { name: "Barcodes (2)", exact: true })
    .click();
  const known = scanner.getByText("Already scanned", { exact: true });
  await expect(known).toBeInViewport();
  await expect(known).toHaveCSS("border-inline-start-width", "20px");
  await expect(known).toHaveCSS("animation-name", "none");
  await expect(known).toHaveCSS("transition-duration", "0s");
  await expect(known).toHaveCount(0);
  await expect(scanner.getByRole("listitem")).toHaveCount(2);
  await page.evaluate(() => sessionStorage.removeItem("scan-fixture"));
  await expect(page.getByText("036000291452", { exact: true })).toBeVisible();
  await expect(page.getByText("LOCAL-DEMO", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Remove barcode LOCAL-DEMO" }).click();
  await page.getByRole("textbox", { name: "Enter barcode" }).fill(
    "EDITED-EXPENSE",
  );
  await page.getByRole("button", { name: "Add barcode" }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Save expense" }).click();
  await page.getByLabel("Expenses").getByRole("button", {
    name: /Barcode market/,
  }).click();
  await page.getByRole("button", { name: "Barcodes (2)", exact: true })
    .click();
  await expect(page.getByText("EDITED-EXPENSE", { exact: true })).toBeVisible();
  await expect(page.getByText("LOCAL-DEMO", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.goto("./#/receipt/manual");
  await expect(page.getByRole("heading", { name: "New receipt", level: 1 }))
    .toBeVisible();
  await page.getByRole("button", { name: "Edit details", exact: true }).click();
  const details = page.getByRole("dialog", { name: "Edit receipt details" });
  await details.getByLabel("Merchant").fill("Barcode receipt");
  await details.getByLabel("Total paid").fill("5");
  await details.getByRole("button", { name: "Save details" }).click();
  await page.getByRole("button", { name: "Add item" }).click();
  const item = page.getByRole("dialog", { name: "Add receipt item" });
  await item.getByLabel("Description").fill("Receipt item");
  await item.getByLabel("Amount paid").fill("5");
  await item.getByRole("button", { name: "Save line" }).click();
  await page.evaluate(() => sessionStorage.setItem("scan-fixture", "receipt"));
  await page.getByRole("button", { name: "Barcodes", exact: true })
    .click();
  await expect(added).toBeInViewport();
  await expect(added).toHaveCount(0);
  await expect(scanner.getByRole("listitem")).toHaveCount(1);
  await page.evaluate(() => sessionStorage.removeItem("scan-fixture"));
  await page.getByRole("button", { name: "Done", exact: true }).click();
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
  await page.getByRole("button", {
    name: "Barcodes (1)",
    exact: true,
  }).click();
  const savedScanner = page.getByRole("dialog", { name: "Barcodes" });
  await expect(savedScanner.getByText("RECEIPT-DEMO", { exact: true }))
    .toBeVisible();
  await savedScanner.getByRole("textbox", { name: "Enter barcode" }).fill(
    "EDITED-RECEIPT",
  );
  await savedScanner.getByRole("button", { name: "Add barcode" }).click();
  await savedScanner.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("2 barcodes", { exact: true })).toBeVisible();

  expect(await page.evaluate(() => sessionStorage.getItem("scan-audio")))
    .toBeNull();

  const editLine = page.getByRole("region", { name: "Purchase lines" })
    .getByRole("button", { name: "Edit Receipt item", exact: true });
  const lineEditor = page.getByRole("dialog", { name: "Edit receipt line" });
  await editLine.click();
  await expect(lineEditor.getByRole("button", { name: /Barcodes/ }))
    .toHaveCount(0);
  await lineEditor.getByRole("button", { name: "Cancel", exact: true }).click();
});
