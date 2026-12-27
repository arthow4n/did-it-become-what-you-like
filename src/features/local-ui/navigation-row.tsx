import { ChevronRight, type LucideIcon } from "lucide-react";
import { useId } from "react";

export function NavigationRow({
  title,
  summary,
  icon: Glyph,
  onOpen,
  label,
}: {
  title: string;
  summary?: string;
  icon: LucideIcon;
  onOpen?: () => void;
  label?: string;
}) {
  const hint = useId();
  return (
    <button
      type="button"
      className="local-ui-navigation-row"
      aria-label={label ?? title}
      aria-describedby={summary ? hint : undefined}
      disabled={!onOpen}
      onClick={onOpen}
    >
      <Glyph size={21} aria-hidden="true" />
      <span>
        <strong>{title}</strong>
        {summary && <span id={hint}>{summary}</span>}
      </span>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  );
}
