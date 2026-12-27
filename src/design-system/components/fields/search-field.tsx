import { memo, useCallback, useMemo, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import {
  ActionIcon as MantineActionIcon,
  TextInput as MantineTextInput,
} from "@mantine/core";
import { X } from "lucide-react";
import { cx } from "../shared.ts";
import { Icon } from "../primitives.tsx";
import { type FieldStateProps, validationAttributes } from "./shared.ts";

const SEARCH_FIELD_CLASS_NAMES = {
  input: "ds-field-control ds-search-field__input",
} as const;

export type SearchFieldProps =
  & Omit<
    ComponentProps<"input">,
    | "children"
    | "className"
    | "defaultValue"
    | "onChange"
    | "type"
    | "value"
  >
  & {
    label: ReactNode;
    placeholder?: string;
    description?: ReactNode;
    error?: ReactNode;
    clearLabel?: string;
    value?: string;
    defaultValue?: string;
    onChange?: (value: string) => void;
    className?: string;
    onValueChange?: (value: string) => void;
  }
  & FieldStateProps;

export const SearchField = memo(function SearchField(
  {
    label,
    placeholder,
    description,
    error,
    clearLabel = "Clear search",
    className,
    value,
    defaultValue,
    onValueChange,
    onChange,
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid,
    validationBehavior,
    slot,
    ...props
  }: SearchFieldProps,
) {
  const [uncontrolledValue, setUncontrolledValue] = useState(
    defaultValue ?? "",
  );
  const currentValue = value === undefined ? uncontrolledValue : value;
  const mantineProps = props as unknown as ComponentProps<
    typeof MantineTextInput
  >;
  const validation = validationAttributes(isRequired, validationBehavior);
  const handleValueChange = useCallback((nextValue: string) => {
    if (value === undefined) setUncontrolledValue(nextValue);
    onChange?.(nextValue);
    onValueChange?.(nextValue);
  }, [onChange, onValueChange, value]);
  const rightSectionNode = useMemo(
    () => (
      <MantineActionIcon
        type="button"
        variant="subtle"
        color="accent"
        size="input-sm"
        className="ds-search-field__clear"
        aria-label={clearLabel}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.currentTarget.closest(".ds-search-field")?.querySelector(
            "input",
          )?.focus();
          handleValueChange("");
        }}
      >
        <Icon>
          <X />
        </Icon>
      </MantineActionIcon>
    ),
    [handleValueChange, clearLabel],
  );
  return (
    <MantineTextInput
      {...mantineProps}
      type="search"
      value={currentValue}
      label={label}
      placeholder={placeholder}
      description={description}
      error={error}
      {...validation}
      disabled={isDisabled}
      readOnly={isReadOnly}
      aria-invalid={error || isInvalid ? "true" : undefined}
      className={cx("ds-field", "ds-search-field", className)}
      data-empty={currentValue.length === 0 ? "true" : undefined}
      classNames={SEARCH_FIELD_CLASS_NAMES}
      slot={slot ?? undefined}
      onChange={(event) => handleValueChange(event.currentTarget.value)}
      rightSectionPointerEvents="all"
      rightSectionWidth={currentValue ? 44 : undefined}
      rightSection={currentValue && !isDisabled && !isReadOnly
        ? rightSectionNode
        : undefined}
    />
  );
});
