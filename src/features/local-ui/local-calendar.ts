import { useEffect, useState } from "react";
import { expenseDateForLocalNow } from "../../domain/queries/calendar.ts";

// The calendar rolls over at midnight even when a new expense still
// defaults to the previous day.
export function localCalendarDate(now = new Date()): string {
  return expenseDateForLocalNow(now, "00:00");
}

export function useCalendarToday() {
  const [today, setToday] = useState(localCalendarDate);
  useEffect(() => {
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = new Date();
      setToday(localCalendarDate(now));
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return today;
}
