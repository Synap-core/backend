"use client";

/**
 * A role as a card on Permissions' home: its name (a door to its page), one
 * line of what it allows, and who holds it as an avatar stack. "Custom" is
 * the only tag: a built-in role is the default and draws nothing (mark the
 * exception, not the default). Never a strip of tiny bars: the levels are on
 * the role's page and in the Roles table.
 */

import Link from "next/link";
import type { ReactNode } from "react";

export function RoleCard({
  href,
  name,
  tag,
  line,
  holders,
}: {
  /** Where the card leads; null = read-only (a person's role). */
  href: string | null;
  name: string;
  tag?: string | null;
  line: string;
  /** The holders' stack and count, or a failed-read word, or nothing. */
  holders: ReactNode;
}) {
  return (
    <div
      className={[
        "group relative flex min-h-[132px] flex-col gap-2 rounded-2xl p-4",
        "bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10",
        href ? "transition-colors hover:bg-foreground/[0.07]" : "",
        "has-[a[data-card-door]:focus-visible]:outline has-[a[data-card-door]:focus-visible]:outline-2 has-[a[data-card-door]:focus-visible]:outline-offset-2 has-[a[data-card-door]:focus-visible]:outline-focus",
      ].join(" ")}
    >
      <div className="flex items-baseline justify-between gap-2">
        {href ? (
          <Link
            href={href}
            data-card-door=""
            className="min-w-0 truncate text-[14px] font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-2xl"
          >
            {name}
          </Link>
        ) : (
          <span className="min-w-0 truncate text-[14px] font-medium text-foreground">
            {name}
          </span>
        )}
        {tag ? (
          <span className="shrink-0 text-[11.5px] text-foreground/55">
            {tag}
          </span>
        ) : null}
      </div>
      <p className="line-clamp-2 text-[12.5px] leading-5 text-foreground/70">
        {line}
      </p>
      <div className="mt-auto flex items-center gap-2 text-[12px] text-foreground/65">
        {holders}
      </div>
    </div>
  );
}

/** The cards' grid: four across on a wide window, one on a phone. */
export const ROLE_GRID = "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4";
