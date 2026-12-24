"use client";

/**
 * An agent asks to move a goal: its card shows the person the preview they
 * would read before moving it themselves, as things are now. A reader who may
 * not do it reads the request's own line, which names only what they can see.
 */

import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { ResourceRowSkeleton } from "../../../(admin)/components/resource-row";
import { GOAL_MOVE_CATALOGS } from "./copy";
import { goalMoveGroups } from "./goal-move-model";
import { MoveLines } from "./move-lines";

export function RequestedGoalMove({
  proposalId,
  says,
  pending,
}: {
  proposalId: string;
  /** The request in this reader's words (`movesTo`). */
  says: string;
  pending: boolean;
}) {
  const t = useT(GOAL_MOVE_CATALOGS);
  const read = trpc.tracks.requestedMove.useQuery(
    { proposalId },
    { enabled: pending, retry: false }
  );
  const line = <p className="type-caption text-foreground/90">{says}</p>;
  if (!pending) return line;
  if (read.isLoading) return <ResourceRowSkeleton count={2} />;
  if (!read.data)
    return (
      <div className="flex flex-col gap-1">
        {line}
        <p className="type-meta text-foreground/65">{t("ask.unread")}</p>
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      {!read.data.asAsked && (
        <p role="status" className="type-meta text-status-down">
          {t("ask.changed")}
        </p>
      )}
      <MoveLines groups={goalMoveGroups(read.data.preview, t)} />
    </div>
  );
}
