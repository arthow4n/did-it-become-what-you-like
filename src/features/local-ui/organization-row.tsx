import { type ReactNode, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Ellipsis, Pencil } from "lucide-react";
import { IconButton } from "../../design-system/index.ts";

// The editor temporarily replaces the list without a route change. Return to
// the same record even after a rename, including when it was far down the list.
export function useOrganizationReturn(editId?: string) {
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = previous.current;
    previous.current = editId;
    if (editId || !id) return;
    const target = document.getElementById(`edit-${id}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
  }, [editId]);
}

export function OrganizationRow({
  record,
  detail,
  color,
  onEdit,
  trailing,
  order,
  children,
}: {
  record: { id: string; name: string };
  detail?: string;
  color?: string;
  onEdit?: () => void;
  trailing?: ReactNode;
  order?: {
    index: number;
    count: number;
    disabled: boolean;
    move: (direction: -1 | 1) => void;
  };
  children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const { id, name } = record;
  return (
    <li className="local-ui-organization-row">
      <div role="group" aria-label={`Actions for ${name}`}>
        <div className="local-ui-organization-row__line">
          {onEdit
            ? (
              <button
                type="button"
                className="local-ui-organization-row__edit"
                id={`edit-${id}`}
                aria-label={`Edit ${name}`}
                aria-describedby={detail ? `hint-${id}` : undefined}
                onClick={onEdit}
              >
                {color && (
                  <span
                    className="local-ui-category-swatch"
                    style={{ backgroundColor: color }}
                    aria-hidden="true"
                  />
                )}
                <span>
                  <strong>{name}</strong>
                  {detail && (
                    <span
                      id={`hint-${id}`}
                      className="local-ui-organization-row__detail"
                    >
                      {detail}
                    </span>
                  )}
                </span>
                <Pencil size={16} aria-hidden="true" />
              </button>
            )
            : <strong>{name}</strong>}
          {trailing}
          {children && (
            <IconButton
              icon={<Ellipsis size={22} />}
              aria-label={`More actions for ${name}`}
              aria-expanded={expanded}
              variant={expanded ? "secondary" : "quiet"}
              onPress={() => setExpanded(!expanded)}
            />
          )}
        </div>
        {children && expanded && (
          <div className="local-ui-organization-row__actions">
            {order && order.count > 1 && (
              <div role="group" aria-label="Reorder">
                <IconButton
                  icon={<ArrowUp size={19} />}
                  aria-label={`Move ${name} up`}
                  title="Move up"
                  isDisabled={order.disabled || order.index === 0}
                  onPress={() => order.move(-1)}
                />
                <IconButton
                  icon={<ArrowDown size={19} />}
                  aria-label={`Move ${name} down`}
                  title="Move down"
                  isDisabled={order.disabled || order.index === order.count - 1}
                  onPress={() => order.move(1)}
                />
              </div>
            )}
            {children}
          </div>
        )}
      </div>
    </li>
  );
}
