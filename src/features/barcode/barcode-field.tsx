import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ScanBarcode, X } from "lucide-react";
import {
  AdaptiveDialog,
  Button,
  IconButton,
  Inline,
  InlineNotice,
  Stack,
  Text,
  TextField,
} from "../../design-system/index.ts";
import {
  type BarcodeObservationDraft,
  BarcodeObservationDraftsSchema,
  BarcodeRawValueSchema,
  classifyAndNormalizeBarcode,
  MAX_BARCODES_PER_RECORD,
  normalizeProductUrl,
} from "../../domain/index.ts";
import {
  type CapturedBarcode,
  useBarcodeCamera,
} from "./use-barcode-camera.ts";
import "./barcode-field.css";

type BarcodeFieldProps = {
  observations?: readonly BarcodeObservationDraft[];
  onChange: (observations: BarcodeObservationDraft[]) => void;
  onOpenChange?: (open: boolean) => void;
  productLabels?: Readonly<Record<string, string>>;
  disabled?: boolean;
  triggerLabel?: string;
  iconOnly?: boolean;
};

const emptyObservations: readonly BarcodeObservationDraft[] = [];

function identityKey(
  rawValue: string,
  symbology: BarcodeObservationDraft["symbology"],
): string {
  return classifyAndNormalizeBarcode({ rawValue, symbology }).id;
}

function urlHostHint(productUrl: string | undefined): string | undefined {
  if (!productUrl) return undefined;
  try {
    return new URL(productUrl).hostname.replace(/^www\./i, "");
  } catch {
    return undefined;
  }
}

export function BarcodeField({
  observations = emptyObservations,
  onChange,
  onOpenChange,
  productLabels,
  disabled = false,
  triggerLabel = "Barcodes",
  iconOnly = false,
}: BarcodeFieldProps) {
  const [open, setOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [entry, setEntry] = useState("");
  const [message, setMessage] = useState("");
  const latest = useRef(observations);
  const suppressed = useRef(new Set<string>());
  useLayoutEffect(() => {
    latest.current = observations;
  }, [observations]);

  const applyCodes = useCallback(
    (values: readonly CapturedBarcode[], manual = false) => {
      const valid: CapturedBarcode[] = [];
      for (const item of values) {
        const parsed = BarcodeRawValueSchema.safeParse(item.rawValue);
        if (parsed.success) {
          valid.push({ rawValue: parsed.data, symbology: item.symbology });
        }
      }
      if (!manual) {
        const inViewKeys = new Set(
          valid.map((item) => identityKey(item.rawValue, item.symbology)),
        );
        // Removing a code while its package remains in view must not undo the
        // removal on the next frame. It can be scanned again after leaving view.
        for (const key of suppressed.current) {
          if (!inViewKeys.has(key)) suppressed.current.delete(key);
        }
      }
      if (!valid.length) {
        if (manual) setMessage("Enter a valid product barcode.");
        return;
      }

      const currentKeys = new Set(
        latest.current.filter((obs) => obs.captureOrigin !== "catalog_reuse")
          .map((obs) => identityKey(obs.rawValue, obs.symbology)),
      );
      const additions: BarcodeObservationDraft[] = [];
      const seenBatch = new Set<string>();
      const capturedAt = new Date().toISOString();

      for (const item of valid) {
        const key = identityKey(item.rawValue, item.symbology);
        if (seenBatch.has(key) || (!manual && suppressed.current.has(key))) {
          continue;
        }
        seenBatch.add(key);
        if (!manual && currentKeys.has(key)) continue;
        if (
          latest.current.length + additions.length >= MAX_BARCODES_PER_RECORD
        ) {
          setMessage("This record already has the maximum number of barcodes.");
          return;
        }
        const isUrl = normalizeProductUrl(item.rawValue) !== null;
        additions.push({
          rawValue: item.rawValue,
          symbology: isUrl && item.symbology === "unknown"
            ? "url"
            : item.symbology,
          captureOrigin: manual ? "manual" : "camera",
          capturedAt,
          ...(isUrl ? { productUrl: item.rawValue } : {}),
        });
      }

      if (!additions.length) {
        if (manual) setMessage("That barcode is already added.");
        return { keys: seenBatch, added: false };
      }
      const next = BarcodeObservationDraftsSchema.safeParse([
        ...latest.current,
        ...additions,
      ]);
      if (!next.success) {
        setMessage("This record already has the maximum number of barcodes.");
        return;
      }
      latest.current = next.data;
      onChange(next.data);
      setMessage(
        additions.length === 1
          ? `Added ${additions[0]!.rawValue}.`
          : `Added ${additions.length} barcodes.`,
      );
      if (manual) setEntry("");
      return { keys: seenBatch, added: true };
    },
    [onChange],
  );

  const openChange = (next: boolean) => {
    suppressed.current.clear();
    setOpen(next);
    setCameraOpen(true);
    setEntry("");
    setMessage("");
    onOpenChange?.(next);
  };

  const count = observations.length === 1
    ? "1 barcode"
    : `${observations.length} barcodes`;

  return (
    <Inline>
      <AdaptiveDialog
        isOpen={open && !disabled}
        onOpenChange={openChange}
        title="Barcodes"
        closeLabel="Close barcode scanner"
        className="barcode-field__dialog"
        trigger={iconOnly
          ? (
            <IconButton
              aria-label={observations.length
                ? `${triggerLabel} (${observations.length})`
                : triggerLabel}
              icon={<ScanBarcode size={21} />}
              title="Scan or add barcodes"
              aria-haspopup="dialog"
              aria-expanded={open && !disabled}
              isDisabled={disabled}
            />
          )
          : (
            <Button
              type="button"
              variant="secondary"
              className="barcode-field__trigger"
              title="Scan or add barcodes"
              aria-haspopup="dialog"
              aria-expanded={open && !disabled}
              isDisabled={disabled}
            >
              <span className="barcode-field__button-content">
                <ScanBarcode size={17} aria-hidden="true" />
                <span>
                  {triggerLabel}
                  {observations.length ? ` (${observations.length})` : ""}
                </span>
              </span>
            </Button>
          )}
      >
        {open && !disabled
          ? (
            <Stack gap={3}>
              {cameraOpen
                ? (
                  <BarcodeCameraPreview
                    key={attempt}
                    onCodes={(codes) => applyCodes(codes, false)}
                    onRetry={() => setAttempt((value) => value + 1)}
                  />
                )
                : null}
              <div className="barcode-field__entry-row">
                <TextField
                  label="Enter barcode"
                  description="Barcode, product URL, or store article number"
                  value={entry}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={setEntry}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    if (entry.trim()) {
                      applyCodes(
                        [{ rawValue: entry, symbology: "unknown" }],
                        true,
                      );
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="secondary"
                  aria-label="Add barcode"
                  className="barcode-field__add-button"
                  isDisabled={!entry.trim()}
                  onPress={() =>
                    applyCodes(
                      [{ rawValue: entry, symbology: "unknown" }],
                      true,
                    )}
                >
                  Add
                </Button>
              </div>
              <div
                className="barcode-field__status"
                role="status"
                aria-atomic="true"
              >
                <strong>{count} on this entry</strong>
                {message ? <span>{message}</span> : null}
              </div>
              {observations.length > 0
                ? (
                  <ul
                    className="barcode-field__codes"
                    aria-label="Added barcodes"
                  >
                    {observations.map((obs, index) => {
                      const label =
                        (obs.id ? productLabels?.[obs.id] : undefined) ??
                          productLabels?.[obs.rawValue];
                      const hostHint = obs.productUrl &&
                          obs.productUrl !== obs.rawValue
                        ? urlHostHint(obs.productUrl)
                        : undefined;
                      return (
                        <li key={obs.id ?? `${obs.rawValue}-${index}`}>
                          <span>
                            {obs.fieldName ? `${obs.fieldName}: ` : ""}
                            {obs.captureOrigin === "catalog_reuse"
                              ? "Catalog article · "
                              : null}
                            {obs.rawValue}
                            {hostHint ? ` (${hostHint})` : ""}
                            {label ? ` · ${label}` : ""}
                          </span>
                          <IconButton
                            type="button"
                            variant="quiet"
                            icon={<X size={16} aria-hidden="true" />}
                            aria-label={`Remove barcode ${obs.rawValue}`}
                            onPress={() => {
                              if (obs.captureOrigin !== "catalog_reuse") {
                                suppressed.current.add(
                                  identityKey(obs.rawValue, obs.symbology),
                                );
                              }
                              const next = latest.current.filter(
                                (_, candidateIndex) => candidateIndex !== index,
                              );
                              latest.current = next;
                              onChange(next);
                              setMessage(`Removed ${obs.rawValue}.`);
                            }}
                          />
                        </li>
                      );
                    })}
                  </ul>
                )
                : null}
              <Inline
                justify="space-between"
                className="barcode-field__actions"
              >
                <Button
                  type="button"
                  variant="quiet"
                  onPress={() => {
                    setCameraOpen((value) => !value);
                    setMessage("");
                  }}
                >
                  {cameraOpen ? "Hide camera" : "Use camera"}
                </Button>
                <Button type="button" onPress={() => openChange(false)}>
                  Done
                </Button>
              </Inline>
            </Stack>
          )
          : null}
      </AdaptiveDialog>
    </Inline>
  );
}

function BarcodeCameraPreview({
  onCodes,
  onRetry,
}: {
  onCodes: (
    codes: readonly CapturedBarcode[],
  ) => { keys: Set<string>; added: boolean } | undefined;
  onRetry: () => void;
}) {
  const previous = useRef(new Set<string>());
  const [feedback, setFeedback] = useState<
    {
      added: boolean;
      wide: boolean;
      shownAt: number;
    } | null
  >(null);
  const { preview, state } = useBarcodeCamera(true, (codes) => {
    const result = onCodes(codes);
    // A held package is one detection. Re-arm when it leaves the frame,
    // even if its normalized identity is already on this record.
    if (!result) {
      previous.current.clear();
      return;
    }
    const entered = [...result.keys].some((key) => !previous.current.has(key));
    previous.current = result.keys;
    // Coalesce noisy repeat reads within 450 ms, but always acknowledge
    // new additions. Vary the frame width without blinking the preview off.
    const shownAt = performance.now();
    const rapidRepeat = feedback && !feedback.added &&
      shownAt - feedback.shownAt < 450;
    if (result.added || (entered && !rapidRepeat)) {
      setFeedback({
        added: result.added,
        wide: feedback?.wide === false,
        shownAt,
      });
    }
  });
  useEffect(() => {
    if (!feedback) return;
    const timeout = setTimeout(() => setFeedback(null), 800);
    return () => clearTimeout(timeout);
  }, [feedback]);
  return (
    <Stack gap={2}>
      {state.kind === "error"
        ? (
          <InlineNotice
            tone="warning"
            action={
              <Button type="button" variant="secondary" onPress={onRetry}>
                Retry camera
              </Button>
            }
          >
            {state.message}
          </InlineNotice>
        )
        : (
          <>
            <div className="barcode-field__viewfinder">
              <video
                ref={preview}
                muted
                playsInline
                aria-label="Live barcode camera preview"
                className="barcode-field__preview"
              />
              {state.kind === "running"
                ? <div className="barcode-field__guide" aria-hidden="true" />
                : (
                  <div className="barcode-field__starting">
                    Starting camera…
                  </div>
                )}
              <div
                aria-live="polite"
                className="barcode-field__feedback"
                data-wide={feedback?.wide}
                data-result={feedback
                  ? (feedback.added ? "added" : "known")
                  : undefined}
              >
                {feedback
                  ? (feedback.added ? "Added" : "Already scanned")
                  : null}
              </div>
            </div>
            <Text tone="secondary">
              Show one barcode at a time. When the frame lights up, move to the
              next.
            </Text>
          </>
        )}
    </Stack>
  );
}
