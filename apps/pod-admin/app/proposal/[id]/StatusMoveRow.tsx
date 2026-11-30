"use client";

/**
 * A lifecycle move, drawn as the move: (Ready) → (✓ Merged) Final. Each pill
 * is the kind's own option (its label, its category's tone, `statusMoveView`).
 * A final move carries its own mark, and the reason a final move waits for a
 * person (`LIFECYCLE_TERMINAL`: "a final status always needs you") sits
 * behind it, on hover and for a screen reader, never as a second chip
 * ("Closes it", founder 29 Nov 2026: "I don't understand what it means").
 */

import { ArrowRight, Check } from "lucide-react";
import { toneMarkClass } from "../../_lib/tone";
import { proposalPageT } from "./copy";
import type {
  StatusMoveView,
  StatusSide,
} from "@synap-core/types/proposals/readings";

function StatusPill({ side, final }: { side: StatusSide; final?: boolean }) {
  return (
    <span
      data-status-key={side.key}
      className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium ring-1 ring-inset ${toneMarkClass(
        side.tone
      )}`}
    >
      {final && <Check aria-hidden className="h-3.5 w-3.5" strokeWidth={2.4} />}
      {side.label}
    </span>
  );
}

export function StatusMoveRow({
  move,
  why,
}: {
  move: StatusMoveView;
  /** The reason's sentence this move already says (`MOVE_SAYS_REASON`). */
  why: string | null;
}) {
  const t = proposalPageT();
  return (
    <div
      data-status-move=""
      className="flex flex-wrap items-center gap-x-3 gap-y-2"
    >
      <span className="text-[12.5px] font-medium text-foreground/70">
        {t("move.label")}
      </span>
      <span
        className="flex flex-wrap items-center gap-2"
        title={why ?? undefined}
      >
        {move.from && <StatusPill side={move.from} />}
        {move.from && (
          <ArrowRight aria-hidden className="h-4 w-4 text-foreground/45" />
        )}
        <StatusPill side={move.to} final={move.final} />
        {move.final && (
          <span data-status-final="" className="text-[12px] text-foreground/60">
            {t("move.final")}
          </span>
        )}
        {why && <span className="sr-only">{why}</span>}
      </span>
    </div>
  );
}
