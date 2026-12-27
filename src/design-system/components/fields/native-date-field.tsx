import { memo, useId } from "react";
import type { ComponentProps, ReactNode } from "react";
import { TextInput as MantineTextInput } from "@mantine/core";
import { cx } from "../shared.ts";
import { inputValue } from "./shared.ts";

const DATE_FIELD_CLASS_NAMES = { input: "ds-field-control" } as const;

export type NativeDateFieldProps =
  & Omit<ComponentProps<"input">, "type" | "className">
  & {
    label: ReactNode;
    description?: ReactNode;
    error?: ReactNode;
    className?: string;
  };

export const NativeDateField = memo(function NativeDateField(
  {
    label,
    description,
    error,
    className,
    id,
    value,
    defaultValue,
    onChange,
    ...props
  }: NativeDateFieldProps,
) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const dateValue = inputValue(value);
  const dateDefaultValue = inputValue(defaultValue);
  return (
    <MantineTextInput
      label={label}
      description={description}
      error={error}
      required={props.required}
      id={controlId}
      value={dateValue}
      defaultValue={dateDefaultValue}
      type="date"
      onChange={onChange}
      aria-invalid={error ? "true" : undefined}
      className={cx("ds-field", className)}
      classNames={DATE_FIELD_CLASS_NAMES}
      {...(props as unknown as ComponentProps<typeof MantineTextInput>)}
    />
  );
});
