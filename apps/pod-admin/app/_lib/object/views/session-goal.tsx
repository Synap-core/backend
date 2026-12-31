"use client";

/**
 * The goal of a run, on its own page (`tracks.ofSession`): where it is filed,
 * with Undo while the pod filed it because one of the goal's checks names its
 * playbook; or, when several goals do, one press per goal. Nothing to say, or
 * a session that is not the reader's: nothing drawn.
 *
 * Undo is the receipt's own (`proposals.revert`). When it changes more than
 * where the run sits (a check that opens again, one that stays met without its
 * run, sub-sessions), it says so first and asks; a goal that has ended offers
 * none, and says why. Choosing is the session's
 * update door, with the checks the goal names.
 */

import { useRef, useState } from "react";
import { Button } from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import { objectPage } from "../content/markdown-model";
import { ObjectPageLink } from "../../beside/beside-door";
import { ErrorNote, errorDetail } from "../../copy-button";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { IdentityMark } from "../../identity-mark/identity-mark";
import { objectViewsT } from "./copy";

/** The project a goal is in, after the goal's name: with its own mark. */
export function GoalProject({
  goal,
}: {
  goal: {
    projectId: string;
    projectName: string;
    projectColorSlot?: number | null;
    projectIcon?: string | null;
  };
}) {
  return (
    // The project's name stands on the goal's line; the mark is centred on it.
    <span className="ml-1 inline-flex max-w-full items-baseline gap-1.5 text-foreground/65">
      <span className="self-center">
        <IdentityMark
          kind="project"
          size="xs"
          place={{
            id: goal.projectId,
            name: goal.projectName,
            colorSlot: goal.projectColorSlot,
            icon: goal.projectIcon,
          }}
        />
      </span>
      <span className="truncate">{goal.projectName}</span>
    </span>
  );
}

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
  const [asking, setAsking] = useState(false);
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
    const { receiptId, undo } = filing;
    const list = (statements: string[]) =>
      statements
        .map((said) => `“${said.trim().replace(/\.$/, "")}”`)
        .join(", ");
    /** What the Undo changes besides the run's own place. */
    const effects = [
      undo?.reopens.length &&
        t("session.goal.undo.reopens", { list: list(undo.reopens) }),
      undo?.staysMet.length &&
        t("session.goal.undo.staysMet", { list: list(undo.staysMet) }),
      undo?.subSessions &&
        (undo.subSessions === 1
          ? t("session.goal.undo.jobs.one")
          : t("session.goal.undo.jobs.many", { n: undo.subSessions })),
    ].filter((line): line is string => typeof line === "string");
    const takeOut = () =>
      take(async () => {
        const answer = await revert.mutateAsync({ proposalId: receiptId! });
        if (!answer.success) setFailed({ message: t("session.goal.moved") });
      });
    return (
      <div className="flex flex-col gap-1.5" data-testid="session-goal">
        <div className="flex flex-wrap items-center gap-2 type-meta text-foreground/75">
          <span className="min-w-0 flex-1">
            {t("session.goal.in")} {goalLink(filing.goal)}
            {receiptId && <>. {t("session.goal.because")}</>}
            {undo?.goalEnded && <> {t("session.goal.ended")}</>}
          </span>
          {receiptId && !undo?.goalEnded && (
            <Button
              size="sm"
              radius="md"
              variant="flat"
              isLoading={pending}
              onPress={() =>
                effects.length > 0 ? setAsking(true) : void takeOut()
              }
            >
              {t("session.goal.undo")}
            </Button>
          )}
        </div>
        {failed && <ErrorNote {...failed} />}
        <ConfirmModal
          isOpen={asking}
          onClose={() => setAsking(false)}
          onConfirm={() => void takeOut().then(() => setAsking(false))}
          title={t("session.goal.undo.title")}
          consequence={
            <ul className="flex flex-col gap-1.5">
              {effects.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          }
          confirmLabel={t("session.goal.undo.confirm")}
          cancelLabel={t("session.goal.undo.cancel")}
          confirmColor="primary"
          isPending={pending}
        />
      </div>
    );
  }
  if (filing.goals.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5" data-testid="session-goal">
      <p className="type-meta text-foreground/75">
        {t(
          filing.goals.length === 1
            ? "session.goal.chooseOne"
            : "session.goal.choose"
        )}
      </p>
      <ul className="flex flex-col gap-1.5">
        {filing.goals.map((goal) => (
          <li
            key={goal.trackId}
            className="flex flex-wrap items-center gap-2 type-meta"
          >
            <span className="min-w-0 flex-1">
              {goalLink(goal)} <GoalProject goal={goal} />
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
