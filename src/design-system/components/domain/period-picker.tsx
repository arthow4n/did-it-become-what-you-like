import { useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button, IconButton } from "../primitives.tsx";
import { SegmentedControl } from "../fields.tsx";

export type PeriodPickerProps = {
  value?: string;
  onValueChange?: (value: string) => void;
  customDate?: string;
  onCustomDateChange?: (value: string) => void;
  periodLabel?: string;
  previousLabel?: string;
  nextLabel?: string;
  onPrevious?: () => void;
  onNext?: () => void;
  onReturnToCurrent?: () => void;
  returnToCurrentLabel?: string;
  isNextDisabled?: boolean;
};

const units = [
  { id: "today", label: "Day" },
  { id: "month", label: "Month" },
  { id: "year", label: "Year" },
  { id: "all", label: "All" },
];

export function PeriodPicker({
  value,
  onValueChange,
  customDate,
  onCustomDateChange,
  periodLabel,
  previousLabel,
  nextLabel,
  onPrevious,
  onNext,
  onReturnToCurrent,
  returnToCurrentLabel,
  isNextDisabled = false,
}: PeriodPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  const [manualDate, setManualDate] = useState(false);
  const chooseDate = () => {
    if (input.current?.showPicker) {
      try {
        input.current.showPicker();
        return;
      } catch {
        // Some embedded browsers expose showPicker but disallow its use.
      }
    }
    setManualDate(true);
    requestAnimationFrame(() => input.current?.focus());
  };
  return (
    <div className="ds-period-picker">
      <div className="ds-period-picker__mode">
        <SegmentedControl
          label="Period"
          value={value}
          onChange={onValueChange}
          fullWidth
          options={units}
        />
        {returnToCurrentLabel && (
          <Button
            aria-label={returnToCurrentLabel}
            variant="quiet"
            isDisabled={!onReturnToCurrent}
            onPress={onReturnToCurrent}
          >
            {value === "month"
              ? "This month"
              : value === "year"
              ? "This year"
              : "Today"}
          </Button>
        )}
      </div>
      {value !== "all" && periodLabel && previousLabel && nextLabel &&
        onPrevious && onNext && (
        <div className="ds-period-picker__navigator">
          <IconButton
            icon={<ChevronLeft />}
            aria-label={previousLabel}
            variant="quiet"
            onPress={onPrevious}
          />
          <div className="ds-period-picker__date">
            {manualDate ? null : (
              <Button
                variant="quiet"
                className="ds-period-picker__label"
                onPress={chooseDate}
                aria-label={`Choose date, ${periodLabel}`}
              >
                <CalendarDays size={18} aria-hidden="true" />
                <span>{periodLabel}</span>
              </Button>
            )}
            <input
              ref={input}
              type="date"
              aria-label="Custom calendar date"
              className={manualDate
                ? "ds-field-control"
                : "ds-period-picker__input"}
              tabIndex={manualDate ? 0 : -1}
              value={customDate}
              onChange={(event) => {
                if (event.target.value) {
                  onCustomDateChange?.(event.target.value);
                }
              }}
              onBlur={() => setManualDate(false)}
            />
          </div>
          <IconButton
            icon={<ChevronRight />}
            aria-label={nextLabel}
            variant="quiet"
            isDisabled={isNextDisabled}
            onPress={onNext}
          />
        </div>
      )}
    </div>
  );
}
