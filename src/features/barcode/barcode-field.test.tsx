import { act, useState } from "react";
import { expect, test, vi } from "vitest";
import type { BarcodeObservationDraft } from "../../domain/index.ts";
import { withComponentHarness } from "../../test-support/component-harness.tsx";
import { BarcodeField } from "./barcode-field.tsx";

function ControlledField(
  {
    onChange,
    productLabels,
  }: {
    onChange: (observations: BarcodeObservationDraft[]) => void;
    productLabels?: Readonly<Record<string, string>>;
  },
) {
  const [observations, setObservations] = useState<BarcodeObservationDraft[]>(
    [],
  );
  return (
    <BarcodeField
      observations={observations}
      productLabels={productLabels}
      onChange={(next) => {
        setObservations(next);
        onChange(next);
      }}
    />
  );
}

test("manual entry preserves leading zeroes, allows repeated observations, never submits the parent, and supports removal", async () => {
  await withComponentHarness(({ render, fireEvent }) => {
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const view = render(
      <form onSubmit={onSubmit}>
        <ControlledField
          onChange={onChange}
          productLabels={{ "036000291452": "Kleenex Tissues" }}
        />
      </form>,
    );
    expect(view.queryByRole("dialog")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Barcodes" }));
    const entry = view.getByRole("textbox", { name: "Enter barcode" });
    fireEvent.change(entry, { target: { value: " 036000291452 " } });
    expect(fireEvent.keyDown(entry, { key: "Enter" })).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onChange.mock.calls[0]?.[0]).toMatchObject([
      {
        rawValue: "036000291452",
        symbology: "unknown",
        captureOrigin: "manual",
      },
    ]);
    expect(view.getByText("036000291452 · Kleenex Tissues")).toBeTruthy();

    // Repeated manual entry is retained as a separate observation with its own raw value.
    fireEvent.change(entry, { target: { value: "0036000291452" } });
    fireEvent.click(view.getByRole("button", { name: "Add barcode" }));
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(
      onChange.mock.calls[1]?.[0].map((o: BarcodeObservationDraft) =>
        o.rawValue
      ),
    ).toEqual(["036000291452", "0036000291452"]);

    fireEvent.click(
      view.getByRole("button", { name: "Remove barcode 036000291452" }),
    );
    expect(
      onChange.mock.calls[2]?.[0].map((o: BarcodeObservationDraft) =>
        o.rawValue
      ),
    ).toEqual(["0036000291452"]);
    fireEvent.click(view.getByRole("button", { name: "Done" }));
    expect(view.queryByRole("textbox", { name: "Enter barcode" })).toBeNull();
    view.unmount();
  });
});

test("camera continuously adds new codes verbatim including QR, suppresses same-frame duplicates, and closes its stream", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    const stop = vi.fn();
    const stream = new window.MediaStream();
    Object.defineProperty(stream, "getTracks", { value: () => [{ stop }] });
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    const detect = vi.fn()
      .mockResolvedValueOnce([
        { rawValue: "036000291452", format: "upc_a" },
        { rawValue: "https://example.test/", format: "qr_code" },
      ])
      .mockResolvedValue([
        { rawValue: "0036000291452", format: "ean_13" },
        { rawValue: "TEST-B", format: "code_128" },
      ]);
    vi.stubGlobal(
      "BarcodeDetector",
      class {
        detect = detect;
      },
    );
    try {
      Object.defineProperty(window.document, "hidden", {
        configurable: true,
        value: false,
      });
      Object.defineProperty(window.navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia },
      });
      Object.defineProperty(window.HTMLVideoElement.prototype, "readyState", {
        configurable: true,
        value: 2,
      });
      Object.defineProperty(window.HTMLVideoElement.prototype, "play", {
        configurable: true,
        value: vi.fn().mockResolvedValue(undefined),
      });
      const onChange = vi.fn();
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const view = render(<ControlledField onChange={onChange} />);
      fireEvent.click(view.getByRole("button", { name: "Barcodes" }));
      const advance = async (ms: number) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      };
      await advance(0);
      expect(view.getByText("Added").dataset.wide).toBe("false");
      await advance(180); // A different product arrives before the first cue expires.
      expect(view.getByText("Added").dataset.wide).toBe("true");
      detect.mockResolvedValueOnce([]);
      await advance(360);
      expect(view.getByText("Already scanned").dataset.wide).toBe("false");
      detect.mockResolvedValueOnce([]);
      await advance(360); // A brief dropout should not flicker.
      expect(view.getByText("Already scanned").dataset.wide).toBe("false");
      detect.mockResolvedValueOnce([]);
      await advance(360); // Re-presented while the previous cue is still visible.
      expect(view.getByText("Already scanned").dataset.wide).toBe("true");
      await advance(900); // Held codes do not extend the cue.
      expect(view.queryByText("Added")).toBeNull();
      expect(view.queryByText("Already scanned")).toBeNull();
      detect.mockResolvedValueOnce([]);
      await advance(360);
      expect(view.getByText("Already scanned")).toBeTruthy();
      expect(getUserMedia).toHaveBeenCalledWith({
        audio: false,
        video: { facingMode: { ideal: "environment" } },
      });
      expect(
        onChange.mock.calls.map((call) =>
          (call[0] as BarcodeObservationDraft[]).map((o) => ({
            rawValue: o.rawValue,
            symbology: o.symbology,
            captureOrigin: o.captureOrigin,
          }))
        ),
      ).toEqual([
        [
          {
            rawValue: "036000291452",
            symbology: "upc_a",
            captureOrigin: "camera",
          },
          {
            rawValue: "https://example.test/",
            symbology: "qr_code",
            captureOrigin: "camera",
          },
        ],
        [
          {
            rawValue: "036000291452",
            symbology: "upc_a",
            captureOrigin: "camera",
          },
          {
            rawValue: "https://example.test/",
            symbology: "qr_code",
            captureOrigin: "camera",
          },
          {
            rawValue: "TEST-B",
            symbology: "code_128",
            captureOrigin: "camera",
          },
        ],
      ]);
      fireEvent.click(view.getByRole("button", { name: "Done" }));
      expect(stop).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      expect(view.queryByLabelText("Live barcode camera preview")).toBeNull();
      view.unmount();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

test("a camera stream returned after close is released without ever scanning", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const stop = vi.fn();
    const detect = vi.fn();
    const stream = { getTracks: () => [{ stop }] };
    let grant!: (value: typeof stream) => void;
    const getUserMedia = vi.fn(() =>
      new Promise<typeof stream>((resolve) => {
        grant = resolve;
      })
    );
    vi.stubGlobal(
      "BarcodeDetector",
      class {
        detect = detect;
      },
    );
    try {
      Object.defineProperty(window.navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia },
      });
      const view = render(<ControlledField onChange={vi.fn()} />);
      fireEvent.click(view.getByRole("button", { name: "Barcodes" }));
      await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
      fireEvent.click(
        view.getByRole("button", { name: "Close barcode scanner" }),
      );
      grant(stream);
      await waitFor(() => expect(stop).toHaveBeenCalledOnce());
      expect(detect).not.toHaveBeenCalled();
      view.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

test("keeps manual entry available when the browser lacks a scanner", async () => {
  await withComponentHarness(async ({ render, fireEvent, waitFor }) => {
    vi.stubGlobal("BarcodeDetector", undefined);
    try {
      const onChange = vi.fn();
      const view = render(<ControlledField onChange={onChange} />);
      fireEvent.click(view.getByRole("button", { name: "Barcodes" }));
      await waitFor(() =>
        expect(view.getByText(/This browser cannot scan barcodes/)).toBeTruthy()
      );
      const field = view.getByRole("textbox", { name: "Enter barcode" });
      fireEvent.change(field, { target: { value: "FALLBACK-TEST" } });
      fireEvent.click(view.getByRole("button", { name: "Add barcode" }));
      expect(onChange.mock.calls[0]?.[0]).toMatchObject([
        {
          rawValue: "FALLBACK-TEST",
          symbology: "unknown",
          captureOrigin: "manual",
        },
      ]);
      view.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

test("supports >256-char product URLs and Swedish article numbers without clickable links", async () => {
  await withComponentHarness(({ render, fireEvent }) => {
    const onChange = vi.fn();
    const longUrl = `https://www.ikea.com/se/sv/p/kallax-hylla-vit-80275887/?${
      "filter=white&".repeat(25)
    }end=1`;
    expect(longUrl.length).toBeGreaterThan(256);

    const view = render(<ControlledField onChange={onChange} />);
    fireEvent.click(view.getByRole("button", { name: "Barcodes" }));
    const field = view.getByRole("textbox", { name: "Enter barcode" });
    expect(
      view.getByText("Barcode, product URL, or store article number"),
    ).toBeTruthy();

    fireEvent.change(field, { target: { value: longUrl } });
    fireEvent.click(view.getByRole("button", { name: "Add barcode" }));
    expect(onChange.mock.calls[0]?.[0]).toMatchObject([
      {
        rawValue: longUrl,
        symbology: "url",
        productUrl: longUrl,
        captureOrigin: "manual",
      },
    ]);
    // Never render product URLs as clickable anchors.
    expect(view.container.querySelector("a")).toBeNull();

    fireEvent.change(field, { target: { value: "802.758.87" } });
    fireEvent.click(view.getByRole("button", { name: "Add barcode" }));
    expect(onChange.mock.calls[1]?.[0]).toMatchObject([
      { rawValue: longUrl, symbology: "url" },
      { rawValue: "802.758.87", symbology: "unknown", captureOrigin: "manual" },
    ]);
    view.unmount();
  });
});

test("renders fieldName prefix and plain-text hostname hint when productUrl differs from rawValue", async () => {
  await withComponentHarness(({ render, fireEvent }) => {
    const obs: BarcodeObservationDraft[] = [
      {
        id: "bobs-ikea",
        rawValue: "802.758.87",
        symbology: "article_number",
        captureOrigin: "mcp",
        fieldName: "artikelnummer",
        productUrl: "https://www.ikea.com/se/sv/p/kallax-hylla-vit-80275887/",
      },
    ];
    const view = render(
      <BarcodeField
        observations={obs}
        productLabels={{ "bobs-ikea": "KALLAX Shelf" }}
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(view.getByRole("button", { name: "Barcodes (1)" }));
    expect(
      view.getByText("artikelnummer: 802.758.87 (ikea.com) · KALLAX Shelf"),
    ).toBeTruthy();
    expect(view.container.querySelector("a")).toBeNull();
    view.unmount();
  });
});
