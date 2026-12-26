import { describe, expect, it } from "vitest";
import {
  BarcodeObservationDraftsSchema,
  BarcodeRawValueSchema,
  MAX_BARCODES_PER_RECORD,
} from "./barcodes.ts";

describe("portable barcode schemas", () => {
  it("preserves exact raw values including leading zeroes", () => {
    expect(BarcodeRawValueSchema.parse(" 036000291452 ")).toBe("036000291452");
    expect(BarcodeRawValueSchema.parse("0036000291452")).toBe("0036000291452");
    expect(BarcodeRawValueSchema.parse("0000123")).toBe("0000123");
    expect(BarcodeRawValueSchema.parse("SKU-A")).toBe("SKU-A");
    expect(BarcodeRawValueSchema.parse("sku-a")).toBe("sku-a");
  });

  it("allows repeated observations without collapsing them", () => {
    const parsed = BarcodeObservationDraftsSchema.parse([
      { rawValue: "036000291452", symbology: "upc_a", captureOrigin: "camera" },
      {
        rawValue: "0036000291452",
        symbology: "ean_13",
        captureOrigin: "camera",
      },
      { rawValue: "036000291452", symbology: "upc_a", captureOrigin: "manual" },
    ]);
    expect(parsed.map((item) => item.rawValue)).toEqual([
      "036000291452",
      "0036000291452",
      "036000291452",
    ]);
  });

  it("rejects empty or multiline values and oversized observation lists", () => {
    expect(BarcodeRawValueSchema.safeParse("\t").success).toBe(false);
    expect(BarcodeRawValueSchema.safeParse("A\nB").success).toBe(false);
    expect(
      BarcodeObservationDraftsSchema.safeParse(
        Array.from({ length: MAX_BARCODES_PER_RECORD + 1 }, (_, index) => ({
          rawValue: `SKU-${index}`,
          symbology: "unknown",
          captureOrigin: "manual",
        })),
      ).success,
    ).toBe(false);
  });
});
