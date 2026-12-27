import { memo, useRef } from "react";
import { useMergedRef } from "@mantine/hooks";
import { TextField } from "./text-field.tsx";
import { IconButton } from "../primitives/icon-button.tsx";
import type { SharedTextFieldProps } from "./shared.ts";

export type DecimalFieldProps =
  & Omit<
    SharedTextFieldProps,
    "inputMode" | "type"
  >
  & {
    /** Offer a sign key on decimal keyboards that omit the minus sign. */
    signToggleLabel?: string;
  };

// Accept a decimal comma on local keyboards without silently stripping
// group separators, currency symbols or a second decimal point.
function decimalInput(raw: string): string {
  const value = raw.trim().replace(/^−/, "-");
  if (!/^-?\d*(?:[.,]\d*)?$/.test(value)) return raw;
  return value.replace(",", ".").replace(/^\./, "0.").replace(/^-\./, "-0.");
}

export const DecimalField = memo(function DecimalField(
  { signToggleLabel, onChange, ref, ...props }: DecimalFieldProps,
) {
  const input = useRef<HTMLInputElement>(null);
  const mergedRef = useMergedRef(input, ref);
  return (
    <TextField
      {...props}
      ref={mergedRef}
      onChange={(value) => onChange?.(decimalInput(value))}
      inputMode="decimal"
      type="text"
      trailingAction={signToggleLabel
        ? (
          <IconButton
            type="button"
            aria-label={signToggleLabel}
            icon={<span aria-hidden="true">±</span>}
            isDisabled={props.isDisabled || props.isReadOnly}
            onMouseDown={(event) => event.preventDefault()}
            onPress={() => {
              const value = input.current?.value ?? "";
              onChange?.(value.startsWith("-") ? value.slice(1) : "-" + value);
              input.current?.focus();
            }}
          />
        )
        : undefined}
    />
  );
});
