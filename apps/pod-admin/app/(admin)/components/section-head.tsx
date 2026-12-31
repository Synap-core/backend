import Link from "next/link";
import type { ReactNode } from "react";

/** A section's heading row: its name, a quiet fact, and its one door. */
export function SectionHead({
  title,
  fact,
  door,
}: {
  title: string;
  fact?: ReactNode;
  door?: { href: string; label: string };
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="flex min-w-0 items-baseline gap-2 type-row-title font-medium tracking-tight text-foreground">
        <span className="truncate">{title}</span>
        {fact !== undefined && fact !== null && (
          <span className="shrink-0 type-caption font-normal tabular-nums text-foreground/55">
            {fact}
          </span>
        )}
      </h2>
      {door && (
        <Link
          href={door.href}
          prefetch={false}
          className="shrink-0 rounded-md type-meta text-foreground/80 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {door.label}
        </Link>
      )}
    </div>
  );
}
