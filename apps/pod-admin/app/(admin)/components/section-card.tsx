"use client";

/**
 * `SectionCard` — the dashboard card shape used in Overview and reused
 * throughout the shell.
 *
 *   bg-foreground/[0.04]
 *   ring-1 ring-inset ring-foreground/10
 *   radius="lg"  (16 — pane 24 - 8 = 16, concentric ✓)
 *   shadow="none"
 *
 * Title slot + content slot. Optional right-side header slot for actions
 * (e.g. a refresh button or a deep-link "View all").
 *
 * `variant="flat"` is the same title, hint and actions without the card:
 * for a section of an object page whose body already draws its own framed
 * rows (an app's people and keys), where a card around them would nest. Its
 * hint wraps — there it is a sentence, not a caption.
 *
 * `count` is how many the section lists. It sits in the title row, after the
 * words (decision 488216a3). A hint stays under the title: it is a sentence,
 * never the tally.
 */

import { Card, CardBody, CardHeader } from "@heroui/react";
import type { ReactNode } from "react";
import { SectionTitle } from "./section-title";

interface SectionCardProps {
  title: string;
  /** A sentence under the title. Not a tally — pass `count` for how many. */
  hint?: ReactNode;
  /**
   * How many this section lists, or words already said ("1,000 of 6,430 so
   * far"). Drawn after the title; 0 and an unmeasured count draw nothing.
   */
  count?: number | string | null;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Card only: drawn in the title's words' place (`SectionTitle`). */
  titleMark?: ReactNode;
  /** Card only: folded, its header alone. */
  collapsed?: boolean;
  variant?: "card" | "flat";
  /**
   * `flat` only: keep `title` as the section's accessible name but draw no
   * heading. For a list directly under a page header that says the same
   * word (Documents, Views, Cells), so it is never said twice.
   */
  hideTitle?: boolean;
}

export function SectionCard({
  title,
  hint,
  count,
  actions,
  children,
  className,
  variant = "card",
  hideTitle = false,
  titleMark,
  collapsed = false,
}: SectionCardProps) {
  if (variant === "flat") {
    const heading = !hideTitle;
    return (
      <section
        aria-label={title}
        className={`flex flex-col gap-2 ${className ?? ""}`}
      >
        {(heading || hint || actions) && (
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              {heading && <SectionTitle title={title} count={count} />}
              {hint && (
                <p className="max-w-2xl type-meta leading-5 text-foreground/65">
                  {hint}
                </p>
              )}
            </div>
            {actions && (
              <div className="flex shrink-0 items-center gap-1">{actions}</div>
            )}
          </div>
        )}
        {children}
      </section>
    );
  }
  const header = !!(title || hint || actions);
  return (
    <Card
      radius="lg"
      shadow="none"
      className={[
        "bg-foreground/[0.04]",
        "ring-1 ring-inset ring-foreground/10",
        "transition-colors",
        className ?? "",
      ].join(" ")}
    >
      {/* An empty title with no hint and no actions: the page already names
          the list (Exceptions), so the card draws no header of its own. The
          title keeps at least 10rem: on a narrow card the actions wrap under
          it instead of squeezing it to an ellipsis. */}
      {header ? (
        <CardHeader
          className={`flex flex-wrap items-baseline justify-between gap-3 px-5 pt-4 ${collapsed ? "pb-4" : "pb-2"}`}
        >
          <div className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
            <SectionTitle
              title={title}
              count={count}
              mark={titleMark}
              truncate
            />
            {hint && (
              <p className="type-meta text-foreground/65 truncate">{hint}</p>
            )}
          </div>
          {actions && (
            <div className="flex max-w-full items-center gap-1">{actions}</div>
          )}
        </CardHeader>
      ) : null}
      {!collapsed && (
        <CardBody className={`px-5 pb-5 ${header ? "pt-0" : "pt-4"}`}>
          {children}
        </CardBody>
      )}
    </Card>
  );
}
