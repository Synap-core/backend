/**
 * `StopNote` — what pod admin renders where it stops.
 *
 * Some things pod admin can NAME it cannot change yet: a connection's grant,
 * a stored secret's value. Before 2026-09-05 those places rendered the full
 * frame (a section, a row, a button) with the button permanently disabled. A
 * disabled button teaches "this app is broken". This says plainly what the
 * page shows and where it stops, and offers nothing it cannot do: no link to
 * another app (founder, 9 Dec 2026).
 */

import type { LucideIcon } from "lucide-react";

interface StopNoteProps {
  /** What this page does, phrased as a statement of fact. */
  title: string;
  /** Where it stops, and why. One or two sentences. */
  body: string;
  icon?: LucideIcon;
  /** One quiet line under the body (what this reader alone needs to know). */
  note?: string;
}

export function StopNote({ title, body, icon: Icon, note }: StopNoteProps) {
  return (
    <div className="flex items-start gap-3 rounded-lg bg-content2/40 px-4 py-4 ring-1 ring-inset ring-foreground/[0.06]">
      {Icon && (
        <Icon
          className="mt-0.5 h-4 w-4 shrink-0 text-foreground/65"
          strokeWidth={2}
          aria-hidden
        />
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-[13px] font-medium text-foreground">{title}</p>
        <p className="text-[12.5px] leading-relaxed text-foreground/65">
          {body}
        </p>
        {note && <p className="text-tiny text-foreground/55">{note}</p>}
      </div>
    </div>
  );
}
