"use client";

/**
 * What an APPROVED request did not apply, on its page after approval: one
 * line per part, "Not applied: <item> — <reason>" (an update whose record
 * was gone, a stage that did not move, a role that did not attach). It draws
 * the pod's own receipt through the ONE reader (`notAppliedReport`,
 * `@synap-core/types/proposals/readings`) and nothing else; the words are the
 * page's catalog (`copy.ts`). Nothing applied short: nothing drawn.
 */

import { TriangleAlert } from "lucide-react";
import { notAppliedReport } from "@synap-core/types/proposals/readings";
import { proposalPageT } from "./copy";

export function NotApplied({
  data,
  graph,
}: {
  /** The proposal's stored payload (`data.materialized.receipt`). */
  data: unknown;
  /** The review graph, which names a linked record by its real title. */
  graph?: unknown;
}) {
  const items = notAppliedReport({ data, graph });
  if (items.length === 0) return null;
  const t = proposalPageT();
  return (
    <div data-not-applied="" className="flex flex-col gap-1">
      <span className="flex items-center gap-1.5 type-meta text-foreground/70">
        <TriangleAlert aria-hidden className="size-3.5 text-warning" />
        {t("notApplied.title")}
      </span>
      <ul className="flex flex-col gap-0.5">
        {items.map((item, i) => (
          <li key={`${item.key}:${i}`} className="type-body">
            {t("notApplied.item", { item: item.label, reason: item.reason })}
          </li>
        ))}
      </ul>
    </div>
  );
}
