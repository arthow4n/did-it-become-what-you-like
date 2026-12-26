import { useEffect, useRef, useState } from "react";
import type { BarcodeSymbology } from "../../domain/schema/index.ts";

const SUPPORTED_DETECTOR_FORMATS: readonly string[] = [
  "ean_13",
  "ean_8",
  "upc_a",
  "upc_e",
  "code_128",
  "code_39",
  "code_93",
  "itf",
  "codabar",
  "qr_code",
  "data_matrix",
  "pdf417",
];

function mapDetectorFormat(format: string): BarcodeSymbology {
  switch (format) {
    case "ean_13":
    case "ean_8":
    case "upc_a":
    case "upc_e":
    case "code_128":
    case "code_39":
    case "code_93":
    case "itf":
    case "codabar":
    case "qr_code":
    case "data_matrix":
    case "pdf417":
      return format;
    default:
      return "unknown";
  }
}

export type CapturedBarcode = {
  readonly rawValue: string;
  readonly symbology: BarcodeSymbology;
};

type Detector = {
  detect(video: HTMLVideoElement): Promise<
    readonly {
      format: string;
      rawValue: string;
    }[]
  >;
};

type DetectorConstructor = {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats?(): Promise<readonly string[]>;
};

type CameraState =
  | { kind: "starting" | "running" }
  | { kind: "error"; message: string };

export function useBarcodeCamera(
  active: boolean,
  onCodes: (codes: readonly CapturedBarcode[]) => void,
) {
  const preview = useRef<HTMLVideoElement>(null);
  const onCodesRef = useRef(onCodes);
  const [state, setState] = useState<CameraState>({ kind: "starting" });

  useEffect(() => {
    onCodesRef.current = onCodes;
  }, [onCodes]);

  useEffect(() => {
    const video = preview.current;
    if (!active || !video) return;
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      if (video && stream && video.srcObject === stream) video.srcObject = null;
    }
    function fail(message: string) {
      if (stopped) return;
      stop();
      setState({ kind: "error", message });
    }

    setState({ kind: "starting" });
    async function start(element: HTMLVideoElement) {
      const Constructor = (globalThis as {
        BarcodeDetector?: DetectorConstructor;
      }).BarcodeDetector;
      if (!Constructor || !navigator.mediaDevices?.getUserMedia) {
        fail("This browser cannot scan barcodes. You can enter codes below.");
        return;
      }
      try {
        const supported = await Constructor.getSupportedFormats?.() ??
          SUPPORTED_DETECTOR_FORMATS;
        if (stopped) return;
        const enabledFormats = SUPPORTED_DETECTOR_FORMATS.filter((format) =>
          supported.includes(format)
        );
        if (!enabledFormats.length) {
          fail("This browser cannot scan product barcodes. Enter codes below.");
          return;
        }
        const detector = new Constructor({ formats: enabledFormats });
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" } },
        });
        if (stopped) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        element.srcObject = stream;
        await element.play();
        if (stopped) return;
        setState({ kind: "running" });
        async function scan() {
          try {
            if (element.readyState >= 2 && !document.hidden) {
              const results = await detector.detect(element);
              if (stopped) return;
              // Preserve original rawValue verbatim (including UPC-E and leading zeros).
              const codes: CapturedBarcode[] = results
                .filter(({ format }) => enabledFormats.includes(format))
                .map(({ format, rawValue }) => ({
                  rawValue,
                  symbology: mapDetectorFormat(format),
                }));
              onCodesRef.current(codes);
            }
            if (!stopped) timer = setTimeout(() => void scan(), 180);
          } catch {
            fail(
              "Barcode detection stopped. Start the camera again or enter codes below.",
            );
          }
        }
        void scan();
      } catch (error) {
        fail(
          error instanceof DOMException && error.name === "NotAllowedError"
            ? "Camera access was denied. Allow access in browser settings or enter codes below."
            : "The camera could not be started. Check that it is available or enter codes below.",
        );
      }
    }
    void start(video);
    return stop;
  }, [active]);
  return { preview, state };
}
