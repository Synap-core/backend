"use client";

/** The drawing of a manifest's `obtain` (`obtain.ts` reads it). */

import { ArrowUpRight } from "lucide-react";
import type { Obtain } from "./obtain";

/** The steps, numbered, and a link to the page they start on. */
export function ObtainSteps({
  obtain,
  title,
  openPage,
}: {
  obtain: Obtain;
  /** "How to get it". */
  title: string;
  /** "Open the page". */
  openPage: string;
}) {
  return (
    <div data-setup-obtain="" className="flex flex-col gap-1">
      <span className="text-[12.5px] font-medium text-foreground/75">
        {title}
      </span>
      {obtain.steps.length > 0 && (
        <ol className="list-decimal pl-5 text-[13px] text-foreground/85">
          {obtain.steps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      )}
      {obtain.url && (
        <a
          href={obtain.url}
          target="_blank"
          rel="noreferrer noopener"
          className="rq-ink inline-flex items-center gap-1 self-start text-[13px] font-medium underline underline-offset-2"
        >
          {openPage}
          <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
        </a>
      )}
    </div>
  );
}
