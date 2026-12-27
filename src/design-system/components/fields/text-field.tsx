import { memo } from "react";
import type { ComponentProps, ReactNode } from "react";
import { TextInput as MantineTextInput } from "@mantine/core";
import { cx } from "../shared.ts";
import { type SharedTextFieldProps, validationAttributes } from "./shared.ts";

const TEXT_FIELD_CLASS_NAMES = { input: "ds-field-control" } as const;

export const TextField = memo(function TextField({
  label,
  placeholder,
  description,
  error,
  className,
  onChange,
  isDisabled,
  isReadOnly,
  isRequired,
  isInvalid,
  validationBehavior,
  slot,
  trailingAction,
  ...props
}: SharedTextFieldProps & { trailingAction?: ReactNode }) {
  const mantineProps = props as unknown as ComponentProps<
    typeof MantineTextInput
  >;
  const validation = validationAttributes(isRequired, validationBehavior);
  return (
    <MantineTextInput
      {...mantineProps}
      rightSection={trailingAction}
      rightSectionWidth={trailingAction ? "var(--control-height)" : undefined}
      rightSectionPointerEvents={trailingAction ? "all" : undefined}
      label={label}
      placeholder={placeholder}
      description={description}
      error={error}
      {...validation}
      disabled={isDisabled}
      readOnly={isReadOnly}
      slot={slot ?? undefined}
      aria-invalid={Boolean(error) || isInvalid ? "true" : undefined}
      onChange={(event) => onChange?.(event.currentTarget.value)}
      className={cx("ds-field", className)}
      classNames={TEXT_FIELD_CLASS_NAMES}
    />
  );
});
