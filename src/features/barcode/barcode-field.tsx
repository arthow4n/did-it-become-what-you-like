import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import {
  Button,
  Inline,
  InlineNotice,
  Stack,
  TextField,
} from "../../design-system/index.ts";
import { BarcodeSchema, BarcodesSchema } from "../../domain/schema/index.ts";
import { useBarcodeCamera } from "./use-barcode-camera.ts";
import "./barcode-field.css";

type BarcodeFieldProps = {
  barcodes?: readonly string[];
  onChange: (barcodes: string[]) => void;
  disabled?: boolean;
  label?: string;
};

const emptyCodes: readonly string[] = [];

export function BarcodeField({
  barcodes = emptyCodes,
  onChange,
  disabled = false,
  label = "Barcodes",
}: BarcodeFieldProps) {
  const panelId = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [camera, setCamera] = useState(false);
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

  const close = () => {
    suppressed.current.clear();
    setExpanded(false);
    setCamera(false);
    setEntry("");
    setMessage("");
    opener.current?.focus();
  };

  return (
    <Stack gap={2}>
      <Inline>
        <Button
          ref={opener}
          type="button"
          variant="quiet"
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          isDisabled={disabled}
          onPress={() => {
            if (expanded) close();
            else setExpanded(true);
          }}
        >
          {label}
          {barcodes.length ? ` (${barcodes.length})` : ""}
        </Button>
      </Inline>
      {expanded && !disabled
        ? (
          <section id={panelId} aria-label={label}>
            <Stack gap={2}>
              {camera
                ? (
                  <BarcodeCameraPreview
                    key={attempt}
                    onCodes={applyCodes}
                    onRetry={() => setAttempt((value) => value + 1)}
                    onStop={() => {
                      suppressed.current.clear();
                      setCamera(false);
                    }}
                  />
                )
                : (
                  <Inline>
                    <Button
                      type="button"
                      variant="secondary"
                      onPress={() => setCamera(true)}
                    >
                      Start barcode scanner
                    </Button>
                  </Inline>
                )}
              <Stack gap={1}>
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
              </Stack>
              <span role="status">{message}</span>
              {barcodes.length > 0
                ? (
                  <ul
                    className="barcode-field__codes"
                    aria-label="Added barcodes"
                  >
                    {barcodes.map((code) => (
                      <li key={code}>
                        <Inline>
                          <span>{code}</span>
                          <Button
                            type="button"
                            variant="quiet"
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
                          >
                            Remove
                          </Button>
                        </Inline>
                      </li>
                    ))}
                  </ul>
                )
                : null}
              <Inline>
                <Button type="button" variant="quiet" onPress={close}>
                  Done with barcodes
                </Button>
              </Inline>
            </Stack>
          </section>
        )
        : null}
    </Stack>
  );
}

function BarcodeCameraPreview({
  onCodes,
  onRetry,
  onStop,
}: {
  onCodes: (codes: readonly string[]) => void;
  onRetry: () => void;
  onStop: () => void;
}) {
  const { preview, state } = useBarcodeCamera(true, onCodes);
  return (
    <Stack gap={1}>
      {state.kind === "error"
        ? <InlineNotice tone="danger">{state.message}</InlineNotice>
        : (
          <>
            <video
              ref={preview}
              muted
              playsInline
              aria-label="Live barcode camera preview"
              className="barcode-field__preview"
            />
            <span>
              {state.kind === "running"
                ? "Point at product barcodes. Keep scanning to add more."
                : "Starting camera…"}
            </span>
          </>
        )}
      <Inline>
        {state.kind === "error"
          ? (
            <Button type="button" variant="secondary" onPress={onRetry}>
              Retry camera
            </Button>
          )
          : null}
        <Button type="button" variant="quiet" onPress={onStop}>
          {state.kind === "error" ? "Close scanner" : "Stop camera"}
        </Button>
      </Inline>
    </Stack>
  );
}
