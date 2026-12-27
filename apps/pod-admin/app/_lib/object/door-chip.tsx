/**
 * THE chip that names an object and opens its one home (a role, a
 * personality): its glyph, its name, and at most one remove control. With no
 * `href` it names the object without a door (no home the reader may open).
 */

import type { LucideIcon } from "lucide-react";
import { X } from "lucide-react";
import Link from "next/link";

const FOCUS =
  "hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export function DoorChip({
  href,
  Icon,
  label,
  ariaLabel,
  onRemove,
  removeLabel,
  className = "inline-flex",
}: {
  href: string | null;
  Icon: LucideIcon;
  label: string;
  /** What the door says to assistive tech, when more than its label. */
  ariaLabel?: string;
  onRemove?: () => void;
  removeLabel?: string;
  /** Its display (a list row hides it on a phone). */
  className?: string;
}) {
  const face = (
    <>
      <Icon aria-hidden className="h-3 w-3 text-foreground/50" />
      {label}
    </>
  );
  return (
    <span
      className={`${className} h-6 items-center rounded-md text-[12px] text-foreground/80 ring-1 ring-inset ring-foreground/12`}
    >
      {href ? (
        <Link
          href={href}
          aria-label={ariaLabel}
          className={`inline-flex h-full items-center gap-1 rounded-md px-2 ${FOCUS}`}
        >
          {face}
        </Link>
      ) : (
        <span className="inline-flex h-full items-center gap-1 px-2">
          {face}
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={removeLabel}
          onClick={onRemove}
          className={`inline-flex h-full items-center rounded-r-md px-1.5 text-foreground/45 hover:text-foreground ${FOCUS}`}
        >
          <X aria-hidden className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}
