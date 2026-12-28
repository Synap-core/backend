/**
 * THE title of a section: one size on every page (a section card, a tab's
 * block, a Permissions section), with how many it lists after it. 0 and an
 * unmeasured count draw nothing.
 */

import type { ReactNode } from "react";
import { sectionCountLabel } from "./section-count";

export function SectionTitle({
  title,
  count,
  as: Tag = "h3",
  truncate = false,
  mark,
}: {
  title: string;
  /** Drawn in the words' place: a mark that says them, or a disclosure. */
  mark?: ReactNode;
  /** A number, or words already said ("2 roles"). */
  count?: number | string | null;
  as?: "h2" | "h3";
  truncate?: boolean;
}) {
  const label =
    typeof count === "string" ? count : sectionCountLabel(count ?? null);
  return (
    <Tag className="flex min-w-0 items-baseline gap-1.5 type-row-title font-medium tracking-tight text-foreground">
      {mark ?? (
        <span className={truncate ? "min-w-0 truncate" : "min-w-0"}>
          {title}
        </span>
      )}
      {label ? (
        <span className="shrink-0 type-caption tabular-nums text-foreground/45">
          {label}
        </span>
      ) : null}
    </Tag>
  );
}
