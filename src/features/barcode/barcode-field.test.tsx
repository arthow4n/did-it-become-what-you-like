import { useState } from "react";
import { expect, test, vi } from "vitest";
import { withComponentHarness } from "../../test-support/component-harness.tsx";
import { BarcodeField } from "./barcode-field.tsx";

function ControlledField(
  { onChange }: { onChange: (codes: string[]) => void },
) {
  const [barcodes, setBarcodes] = useState<string[]>([]);
  return (
    <BarcodeField
      barcodes={barcodes}
      onChange={(codes) => {
        setBarcodes(codes);
        onChange(codes);
      }}
    />
  );
}

test("manual entry normalizes duplicates, never submits the parent, and supports removal", async () => {
  await withComponentHarness(({ render, fireEvent }) => {
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const view = render(
      <form onSubmit={onSubmit}>
        <ControlledField onChange={onChange} />
      </form>,
    );
    expect(view.queryByRole("dialog")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Scan barcodes" }));
    fireEvent.click(view.getByRole("button", { name: "Enter or edit codes" }));
    const entry = view.getByRole("textbox", { name: "Enter barcode" });
    fireEvent.change(entry, { target: { value: " 036000291452 " } });
    expect(fireEvent.keyDown(entry, { key: "Enter" })).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith(["00036000291452"]);
    fireEvent.change(entry, { target: { value: "0036000291452" } });
    fireEvent.click(view.getByRole("button", { name: "Add barcode" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(view.getByRole("status").textContent).toContain(
      "That barcode is already added.",
    );
    fireEvent.click(
      view.getByRole("button", { name: "Remove barcode 00036000291452" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([]);
    fireEvent.click(view.getByRole("button", { name: "Done" }));
    expect(view.queryByRole("textbox", { name: "Enter barcode" })).toBeNull();
    view.unmount();
  });
});

test("camera continuously adds new codes, ignores duplicates and QR, and closes its stream", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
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
      const view = render(<ControlledField onChange={onChange} />);
      fireEvent.click(view.getByRole("button", { name: "Scan barcodes" }));
      await waitFor(() =>
        expect(detect.mock.calls.length).toBeGreaterThanOrEqual(3)
      );
      expect(getUserMedia).toHaveBeenCalledWith({
        audio: false,
        video: { facingMode: { ideal: "environment" } },
      });
      expect(onChange.mock.calls).toEqual([
        [["00036000291452"]],
        [["00036000291452", "TEST-B"]],
      ]);
      fireEvent.click(view.getByRole("button", { name: "Done" }));
      expect(stop).toHaveBeenCalledOnce();
      expect(view.queryByLabelText("Live barcode camera preview")).toBeNull();
      view.unmount();
    } finally {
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
      fireEvent.click(view.getByRole("button", { name: "Scan barcodes" }));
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
      fireEvent.click(view.getByRole("button", { name: "Scan barcodes" }));
      await waitFor(() =>
        expect(view.getByText(/This browser cannot scan barcodes/)).toBeTruthy()
      );
      fireEvent.click(
        view.getByRole("button", { name: "Enter or edit codes" }),
      );
      const field = view.getByRole("textbox", { name: "Enter barcode" });
      fireEvent.change(field, { target: { value: "FALLBACK-TEST" } });
      fireEvent.click(view.getByRole("button", { name: "Add barcode" }));
      expect(onChange).toHaveBeenLastCalledWith(["FALLBACK-TEST"]);
      view.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
