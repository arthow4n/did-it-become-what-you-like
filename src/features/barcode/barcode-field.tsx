import { useCallback, useLayoutEffect, useRef, useState } from "react";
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
import { BarcodeSchema, BarcodesSchema } from "../../domain/schema/index.ts";
import { useBarcodeCamera } from "./use-barcode-camera.ts";
import "./barcode-field.css";

type BarcodeFieldProps = {
  barcodes?: readonly string[];
  onChange: (barcodes: string[]) => void;
  disabled?: boolean;
};

const emptyCodes: readonly string[] = [];

export function BarcodeField({
  barcodes = emptyCodes,
  onChange,
  disabled = false,
}: BarcodeFieldProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"scan" | "edit">("scan");
  const [attempt, setAttempt] = useState(0);
  const [entry, setEntry] = useState("");
  const [message, setMessage] = useState("");
  const latest = useRef(barcodes);
  const suppressed = useRef(new Set<string>());
  useLayoutEffect(() => {
    latest.current = barcodes;
  }, [barcodes]);

  const applyCodes = useCallback(
    (values: readonly string[], manual = false) => {
      const accepted = values.map((value) => BarcodeSchema.safeParse(value));
      const valid = accepted.flatMap((result) =>
        result.success ? [result.data] : []
      );
      if (!manual) {
        // Removing a code while its package remains in view must not undo the
        // removal on the next frame. It can be scanned again after leaving view.
        for (const code of suppressed.current) {
          if (!valid.includes(code)) suppressed.current.delete(code);
        }
      }
      if (!valid.length) {
        if (manual) setMessage("Enter a valid product barcode.");
        return;
      }
      const current = new Set(latest.current);
      const additions = [...new Set(valid)].filter((value) =>
        !current.has(value) && (manual || !suppressed.current.has(value))
      );
      if (!additions.length) {
        if (manual) setMessage("That barcode is already added.");
        return;
      }
      const next = BarcodesSchema.safeParse([...current, ...additions]);
      if (!next.success) {
        setMessage("This record already has the maximum number of barcodes.");
        return;
      }
      latest.current = next.data;
      onChange(next.data);
      setMessage(
        additions.length === 1
          ? `Added ${additions[0]}.`
          : `Added ${additions.length} barcodes.`,
      );
      if (manual) setEntry("");
    },
    [onChange],
  );

  const openChange = (next: boolean) => {
    suppressed.current.clear();
    setOpen(next);
    setMode("scan");
    setEntry("");
    setMessage("");
  };

  const switchMode = (next: "scan" | "edit") => {
    setMode(next);
    setMessage("");
  };

  const count = barcodes.length === 1
    ? "1 barcode"
    : `${barcodes.length} barcodes`;

  return (
    <Inline>
      <AdaptiveDialog
        isOpen={open && !disabled}
        onOpenChange={openChange}
        title="Scan barcodes"
        closeLabel="Close barcode scanner"
        className="barcode-field__dialog"
        trigger={
          <Button
            type="button"
            variant="secondary"
            className="barcode-field__trigger"
            aria-haspopup="dialog"
            aria-expanded={open && !disabled}
            isDisabled={disabled}
          >
            <span className="barcode-field__button-content">
              <ScanBarcode size={17} aria-hidden="true" />
              <span>
                Scan barcodes{barcodes.length ? ` (${barcodes.length})` : ""}
              </span>
            </span>
          </Button>
        }
      >
        {open && !disabled
          ? (
            <Stack gap={3}>
              {mode === "scan"
                ? (
                  <BarcodeCameraPreview
                    key={attempt}
                    onCodes={applyCodes}
                    onRetry={() => setAttempt((value) => value + 1)}
                  />
                )
                : (
                  <Stack gap={2}>
                    <TextField
                      label="Enter barcode"
                      value={entry}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={setEntry}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter") return;
                        event.preventDefault();
                        if (entry.trim()) applyCodes([entry], true);
                      }}
                    />
                    <Inline>
                      <Button
                        type="button"
                        variant="secondary"
                        isDisabled={!entry.trim()}
                        onPress={() => applyCodes([entry], true)}
                      >
                        Add barcode
                      </Button>
                    </Inline>
                    {barcodes.length > 0
                      ? (
                        <ul
                          className="barcode-field__codes"
                          aria-label="Added barcodes"
                        >
                          {barcodes.map((code) => (
                            <li key={code}>
                              <span>{code}</span>
                              <IconButton
                                type="button"
                                variant="quiet"
                                icon={<X size={16} aria-hidden="true" />}
                                aria-label={`Remove barcode ${code}`}
                                onPress={() => {
                                  suppressed.current.add(code);
                                  const next = latest.current.filter((value) =>
                                    value !== code
                                  );
                                  latest.current = next;
                                  onChange(next);
                                  setMessage(`Removed ${code}.`);
                                }}
                              />
                            </li>
                          ))}
                        </ul>
                      )
                      : null}
                  </Stack>
                )}
              <div
                className="barcode-field__status"
                role="status"
                aria-atomic="true"
              >
                <strong>{count} on this entry</strong>
                {message ? <span>{message}</span> : null}
              </div>
              <Inline
                justify="space-between"
                className="barcode-field__actions"
              >
                <Button
                  type="button"
                  variant="secondary"
                  onPress={() => switchMode(mode === "scan" ? "edit" : "scan")}
                >
                  {mode === "scan" ? "Enter or edit codes" : "Back to camera"}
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
  onCodes: (codes: readonly string[]) => void;
  onRetry: () => void;
}) {
  const { preview, state } = useBarcodeCamera(true, onCodes);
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
            </div>
            <Text tone="secondary">
              Show one product barcode at a time. When it’s added, move to the
              next.
            </Text>
          </>
        )}
    </Stack>
  );
}
