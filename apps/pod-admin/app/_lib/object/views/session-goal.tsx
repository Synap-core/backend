"use client";

/**
 * The goal of a run, on its own page (`tracks.ofSession`): where it is filed,
 * with Undo while the pod filed it because one of the goal's checks names its
 * playbook; or, when several goals do, one press per goal. Nothing to say, or
 * a session that is not the reader's: nothing drawn.
 *
 * Undo is the receipt's own (`proposals.revert`); choosing is the session's
 * update door, with the checks the goal names.
 */

import { useRef, useState } from "react";
import { Button } from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import { objectPage } from "../content/markdown-model";
import { ObjectPageLink } from "../../beside/beside-door";
import { ErrorNote, errorDetail } from "../../copy-button";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { objectViewsT } from "./copy";

export function SessionGoal({
  sessionId,
  onChanged,
}: {
  sessionId: string;
  /** Its goal changed: read the session again. */
  onChanged: () => void;
}) {
  const t = objectViewsT();
  const read = trpc.tracks.ofSession.useQuery({ sessionId }, { retry: false });
  const revert = trpc.proposals.revert.useMutation();
  const update = trpc.focusSessions.update.useMutation();
  const [failed, setFailed] = useState<{
    message: string;
    detail?: string;
  } | null>(null);
  const taking = useRef(false);
  const pending = revert.isPending || update.isPending;

  if (read.isLoading) return null;
  if (read.isError || !read.data) {
    return (
      <ResourceRowError
        compact
        message={t("session.goal.failed")}
        onRetry={() => void read.refetch()}
      />
    );
  }
  const filing = read.data;
  if (filing.status === "none") return null;

  const take = async (go: () => Promise<unknown>) => {
    if (taking.current) return;
    taking.current = true;
    setFailed(null);
    try {
      await go();
      await read.refetch();
      onChanged();
    } catch (err) {
      setFailed({
        message: t("session.goal.notChanged"),
        detail: errorDetail(err),
      });
    } finally {
      taking.current = false;
    }
  };

  const goalLink = (goal: { trackId: string; name: string }) => (
    <ObjectPageLink
      href={objectPage("track", goal.trackId) ?? "#"}
      className="font-medium text-foreground underline underline-offset-2"
    >
      {goal.name}
    </ObjectPageLink>
  );

  if (filing.status === "filed") {
    const { receiptId } = filing;
    return (
      <div className="flex flex-col gap-1.5" data-testid="session-goal">
        <div className="flex flex-wrap items-center gap-2 type-meta text-foreground/75">
          <span className="min-w-0 flex-1">
            {t("session.goal.in")} {goalLink(filing.goal)}
            {receiptId && <>. {t("session.goal.because")}</>}
          </span>
          {receiptId && (
            <Button
              size="sm"
              radius="md"
              variant="flat"
              isLoading={pending}
              onPress={() =>
                void take(async () => {
                  const answer = await revert.mutateAsync({
                    proposalId: receiptId,
                  });
                  if (!answer.success)
                    setFailed({ message: t("session.goal.moved") });
                })
              }
            >
              {t("session.goal.undo")}
            </Button>
          )}
        </div>
        {failed && <ErrorNote {...failed} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="session-goal">
      <p className="type-meta text-foreground/75">{t("session.goal.choose")}</p>
      <ul className="flex flex-col gap-1.5">
        {filing.goals.map((goal) => (
          <li
            key={goal.trackId}
            className="flex flex-wrap items-center gap-2 type-meta"
          >
            <span className="min-w-0 flex-1">
              {goalLink(goal)}
              <span className="text-foreground/65"> · {goal.projectName}</span>
            </span>
            <Button
              size="sm"
              radius="md"
              variant="flat"
              isLoading={pending}
              aria-label={t("session.goal.fileNamed", { goal: goal.name })}
              onPress={() =>
                void take(() =>
                  update.mutateAsync({
                    id: sessionId,
                    trackId: goal.trackId,
                    goalCriterionKeys: goal.criterionKeys,
                  })
                )
              }
            >
              {t("session.goal.file")}
            </Button>
          </li>
        ))}
      </ul>
      {failed && <ErrorNote {...failed} />}
    </div>
  );
}
