import { memo } from "react";
import { SelectField, type SelectOption } from "../fields.tsx";

export type ProjectPickerProps = {
  options: SelectOption[];
  hideLabel?: boolean;
  value?: string;
  onValueChange?: (value: string) => void;
  className?: string;
  isDisabled?: boolean;
  error?: string;
};

export const ProjectPicker = memo(function ProjectPicker(
  { options, value, onValueChange, className, isDisabled, hideLabel, error }:
    ProjectPickerProps,
) {
  return (
    <SelectField
      label={hideLabel ? null : "Project"}
      aria-label="Project"
      options={options}
      value={value}
      onValueChange={onValueChange}
      className={className}
      error={error}
      isDisabled={isDisabled}
    />
  );
});
