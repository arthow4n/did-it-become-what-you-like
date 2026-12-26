import { useEffect, useRef, useState } from "react";

const formats = [
  "ean_13",
  "ean_8",
  "upc_a",
  "upc_e",
  "code_128",
  "code_39",
  "code_93",
  "itf",
  "codabar",
];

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

/** UPC-E is a compressed UPC-A, not an eight-digit EAN. */
function expandUpce(code: string): string {
  const match = /^([01])(\d)(\d)(\d)(\d)(\d)(\d)(\d)$/.exec(code);
  if (!match) return code;
  const [, system, p1, p2, p3, p4, p5, tail, check] = match;
  if (tail === "0" || tail === "1" || tail === "2") {
    return `${system}${p1}${p2}${tail}0000${p3}${p4}${p5}${check}`;
  }
  if (tail === "3") return `${system}${p1}${p2}${p3}00000${p4}${p5}${check}`;
  if (tail === "4") return `${system}${p1}${p2}${p3}${p4}00000${p5}${check}`;
  return `${system}${p1}${p2}${p3}${p4}${p5}0000${tail}${check}`;
}

type CameraState =
  | { kind: "starting" | "running" }
  | { kind: "error"; message: string };

export function useBarcodeCamera(
  active: boolean,
  onCodes: (codes: readonly string[]) => void,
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
        const supported = await Constructor.getSupportedFormats?.() ?? formats;
        if (stopped) return;
        const enabledFormats = formats.filter((format) =>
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
              const codes = results
                .filter(({ format }) => enabledFormats.includes(format))
                .map(({ format, rawValue }) =>
                  format === "upc_e" ? expandUpce(rawValue) : rawValue
                );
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
