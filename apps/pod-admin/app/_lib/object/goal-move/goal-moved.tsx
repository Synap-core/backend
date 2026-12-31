"use client";

/**
 * After a move, on the goal's page: "Moved to X. Undo" for the person who just
 * moved it, and a worker the move left paused, with "Try again", for as long
 * as it is. Undo runs at once when it only puts things back; when it also cuts
 * or leaves something, it says so first.
 */

import { addToast, Button } from "@heroui/react";
import { useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { formatDate } from "../../../../lib/format";
import { trpc } from "../../../../lib/trpc";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import { personError } from "../../person-error";
import { GOAL_MOVE_CATALOGS } from "./copy";
import {
  goalMoveUndoGroups,
  pausedNames,
  undoNeedsALook,
  type GoalMoveUndoPreview,
} from "./goal-move-model";
import { MoveLines } from "./move-lines";

type Place = { id: string; name: string };

/** The one way to take a move back: the ⋯ item and the line's Undo. */
export function useUndoGoalMove({
  goalId,
  onUndone,
}: {
  goalId: string;
  onUndone: (to: Place) => void;
}) {
  const t = useT(GOAL_MOVE_CATALOGS);
  const utils = trpc.useUtils();
  const undo = trpc.tracks.undoMove.useMutation();
  const [looking, setLooking] = useState(false);
  /** Shown first, when the undo does more than put things back. */
  const [shown, setShown] = useState<GoalMoveUndoPreview | null>(null);

  const run = async (preview: GoalMoveUndoPreview) => {
    try {
      await undo.mutateAsync({ id: goalId, fingerprint: preview.fingerprint });
    } catch (err) {
      addToast({
        title: personError(err, t("undo.failed")),
        color: "danger",
        timeout: 0,
      });
      setShown(null);
      return;
    }
    setShown(null);
    addToast({
      title: t("undo.done", { project: preview.to.name }),
      color: "default",
    });
    onUndone(preview.to);
  };
  const start = async () => {
    setLooking(true);
    try {
      const preview = await utils.tracks.undoMovePreview.fetch(
        { id: goalId },
        { staleTime: 0 }
      );
      if (undoNeedsALook(preview)) setShown(preview);
      else await run(preview);
    } catch (err) {
      addToast({
        title: personError(err, t("undo.failed")),
        color: "danger",
        timeout: 0,
      });
    } finally {
      setLooking(false);
    }
  };
  return {
    start: () => void start(),
    pending: looking || undo.isPending,
    shown,
    confirm: () => shown && void run(shown),
    close: () => setShown(null),
    running: undo.isPending,
  };
}
export type UndoGoalMove = ReturnType<typeof useUndoGoalMove>;

export function UndoGoalMoveSheet({
  undo,
  goalName,
  projectName,
}: {
  undo: UndoGoalMove;
  goalName: string;
  /** The project it is in now. */
  projectName: string | null;
}) {
  const t = useT(GOAL_MOVE_CATALOGS);
  const { shown } = undo;
  return (
    <ConfirmModal
      isOpen={shown !== null}
      onClose={undo.close}
      onConfirm={undo.confirm}
      title={t("undo.title", {
        name: goalName,
        project: shown?.to.name ?? "",
      })}
      consequence={t("undo.body")}
      confirmLabel={t("undo.confirm")}
      cancelLabel={t("move.cancel")}
      confirmColor="primary"
      isPending={undo.running}
      isConfirmDisabled={!shown || shown.refusals.length > 0}
    >
      {shown && (
        <MoveLines groups={goalMoveUndoGroups(shown, projectName, t)} />
      )}
    </ConfirmModal>
  );
}

export function GoalMovedLines({
  goalId,
  projectName,
  justMoved,
  state,
  pausedWorkers,
  undo,
  onRetried,
}: {
  goalId: string;
  projectName: string | null;
  justMoved: boolean;
  state: { undo: "yes" | "gone" | "no"; undoUntil: string | null };
  pausedWorkers: ReadonlyArray<string | null>;
  undo: UndoGoalMove;
  onRetried: () => Promise<unknown>;
}) {
  const t = useT(GOAL_MOVE_CATALOGS);
  const retry = trpc.tracks.rebuildWorkers.useMutation();
  const [why, setWhy] = useState<string | null>(null);
  const tryAgain = async () => {
    setWhy(null);
    try {
      const { pausedWorkers: left } = await retry.mutateAsync({ id: goalId });
      if (left.length === 0)
        addToast({ title: t("paused.done"), color: "default" });
      else setWhy(t("paused.still", { why: left[0]!.why }));
      await onRetried();
    } catch (err) {
      setWhy(personError(err, t("paused.failed")));
    }
  };
  const moved = justMoved && projectName !== null;
  if (!moved && pausedWorkers.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1 type-caption text-foreground/80"
      data-testid="goal-moved"
    >
      {moved && (
        <p role="status" className="flex flex-wrap items-center gap-x-1">
          {t("done.line", { project: projectName })}
          {state.undo === "gone" && t("undo.gone")}
          {state.undo === "yes" && (
            <Button
              size="sm"
              radius="md"
              variant="light"
              isLoading={undo.pending}
              onPress={undo.start}
            >
              {t("undo")}
            </Button>
          )}
          {state.undo === "yes" && state.undoUntil && (
            <span className="text-foreground/65">
              {t("undo.until", { date: formatDate(state.undoUntil) })}
            </span>
          )}
        </p>
      )}
      {pausedWorkers.length > 0 && (
        <div className="flex flex-col">
          <p className="flex flex-wrap items-center gap-x-1">
            {t("paused.line", {
              n: pausedWorkers.length,
              names: pausedNames(pausedWorkers, t),
            })}
            <Button
              size="sm"
              radius="md"
              variant="light"
              isLoading={retry.isPending}
              onPress={() => void tryAgain()}
            >
              {t("paused.retry")}
            </Button>
          </p>
          {why && (
            <p role="status" className="type-meta text-status-down">
              {why}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
