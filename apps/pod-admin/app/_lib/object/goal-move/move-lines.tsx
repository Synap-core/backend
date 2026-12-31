"use client";

/** What a move would do, as a person reads it before their yes. */
import { useT } from "../../../../lib/i18n/locale-provider";
import { GOAL_MOVE_CATALOGS } from "./copy";
import type { MoveGroup } from "./goal-move-model";

export function MoveLines({ groups }: { groups: MoveGroup[] }) {
  const t = useT(GOAL_MOVE_CATALOGS);
  return (
    <dl className="flex flex-col gap-3" data-testid="goal-move-lines">
      {groups.map((g) => (
        <div key={g.key} className="flex flex-col gap-1">
          <dt
            className={`type-meta font-medium ${g.key === "stops" ? "text-status-down" : "text-foreground/65"}`}
          >
            {t(`group.${g.key}`)}
          </dt>
          {g.lines.map((line) => (
            <dd
              key={line}
              className="type-caption leading-relaxed text-foreground/90"
            >
              {line}
            </dd>
          ))}
        </div>
      ))}
    </dl>
  );
}
