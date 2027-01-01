"use client";

/**
 * What approving several requests files in projects, said before the yes: one
 * line with the count, and one when some could not be checked. Nothing when
 * none is filed. The projects' names stay on each request's own card.
 */
import type { FilingCount } from "@synap-core/types/proposals";
import { objectViewsT } from "./copy";

export function FilingCountLines({ filing }: { filing: FilingCount }) {
  const t = objectViewsT();
  const lines = [
    ...(filing.n > 0
      ? [t(filing.several ? "filing.several" : "filing.one", { n: filing.n })]
      : []),
    ...(filing.unread > 0 ? [t("filing.unread", { n: filing.unread })] : []),
  ];
  if (lines.length === 0) return null;
  return (
    <div data-filing-count={filing.n} className="basis-full">
      {lines.map((line) => (
        <p key={line} className="type-caption text-foreground/80">
          {line}
        </p>
      ))}
    </div>
  );
}
