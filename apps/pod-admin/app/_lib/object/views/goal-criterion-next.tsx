"use client";

/**
 * Under an open criterion nobody works on: the playbook that can move it, how
 * its runs went, and ONE Start. The others are one disclosure away.
 *
 * Which ones, and in which order, is the pod's answer
 * (`tracks.criterionPlaybooks`); Start is the one start door,
 * `playbooks.run` (`focusSessions.create` with no playbook), naming the goal
 * and this criterion. What the door answers is said in the command bar's own
 * words (`runOutcome`): a run filed for approval is a success, never re-sent.
 */
import { Button } from "@heroui/react";
import Link from "next/link";
import { useRef, useState } from "react";
import { GOAL_VIEW_COPY, type GoalCriterionRow } from "@synap-core/types/goal";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { openIn } from "../../../../lib/open-in";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  ProcessAskForm,
  SaidLine,
  type Said,
} from "../../command-bar/intent-routes";
import {
  failedOutcome,
  runOutcome,
  type ProcessInput,
} from "../../command-bar/routes-model";
import {
  leadPlaybook,
  playbookAct,
  type CriterionPlaybookLike,
} from "../goal-next-model";
import { GOAL_WORK_CATALOGS } from "./goal-work-copy";

type Playbook = CriterionPlaybookLike & { description: string | null };

const DOOR =
  "underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

const playbookHref = (id: string) =>
  openIn({ kind: "object", objectKind: "playbook", id }).href;

export function CriterionNext({
  goalId,
  projectId,
  row,
  judgedByPerson,
  primary,
  onStarted,
  onAcceptWithSource,
}: {
  goalId: string;
  projectId: string;
  row: Pick<GoalCriterionRow, "key" | "statement">;
  /** Its check is a person's call. */
  judgedByPerson: boolean;
  /** This row carries the page's one filled button. */
  primary: boolean;
  /** A session was started: read the goal again, and open it. */
  onStarted: (sessionId: string) => void;
  /** Its judge records an outside decision here (`row.acceptWithSource`). */
  onAcceptWithSource?: () => void;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const read = trpc.tracks.criterionPlaybooks.useQuery(
    { id: goalId, criterionKey: row.key },
    { retry: false, staleTime: 60_000 }
  );
  const run = trpc.playbooks.run.useMutation();
  const create = trpc.focusSessions.create.useMutation();
  const [asking, setAsking] = useState<{
    playbook: Playbook;
    inputs: ProcessInput[];
  } | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  /** The live run the door answered with, when it is not on this criterion. */
  const [busy, setBusy] = useState<{
    playbook: Playbook;
    params?: Record<string, unknown>;
  } | null>(null);
  // Set in the act's own tick: two presses in one frame send once.
  const taking = useRef(false);
  const pending = run.isPending || create.isPending;

  if (read.isLoading) return <ResourceRowSkeleton count={1} />;
  if (read.isError || !read.data) {
    return (
      <ResourceRowError
        compact
        message={t("goal.next.failed")}
        onRetry={() => void read.refetch()}
      />
    );
  }
  const { playbooks, subjectId, mayStart } = read.data;
  const lead = leadPlaybook<Playbook>(playbooks);
  const others = playbooks.filter((p) => p.id !== lead?.id);

  const start = async (
    playbook: Playbook,
    params?: Record<string, unknown>,
    startAnother?: boolean
  ) => {
    if (taking.current) return;
    taking.current = true;
    setSaid(null);
    setBusy(null);
    try {
      const answer = await run.mutateAsync({
        playbookId: playbook.id,
        trackId: goalId,
        projectId,
        goalCriterionKeys: [row.key],
        ...(playbook.workspaceId ? { workspaceId: playbook.workspaceId } : {}),
        ...(playbook.subjectId ? { subjectId: playbook.subjectId } : {}),
        ...(params ? { params } : {}),
        ...(startAnother ? { startAnother } : {}),
        reasoning: row.statement,
      });
      setAsking(null);
      const outcome = runOutcome(playbook.name, answer);
      if (outcome.kind === "go") return onStarted(outcome.to.id);
      setSaid(outcome);
      if (answer.status === "already_running" && "goalCriteria" in answer) {
        setBusy({ playbook, params });
      }
    } catch (err) {
      const outcome = failedOutcome(err, "route.run.failed");
      if (outcome.kind === "said") setSaid(outcome);
    } finally {
      taking.current = false;
    }
  };

  const startPlain = async () => {
    if (taking.current) return;
    taking.current = true;
    setSaid(null);
    try {
      const made = await create.mutateAsync({
        goal: row.statement,
        trackId: goalId,
        projectId,
        goalCriterionKeys: [row.key],
        ...(subjectId ? { subjectEntityId: subjectId } : {}),
      });
      onStarted(made.id);
    } catch (err) {
      const outcome = failedOutcome(err, "route.session.failed");
      if (outcome.kind === "said") setSaid(outcome);
    } finally {
      taking.current = false;
    }
  };

  const look = (filled: boolean) =>
    filled ? ({ color: "primary" } as const) : ({ variant: "flat" } as const);

  /** Start, or the door to its page when it cannot start from here. */
  const act = (p: Playbook, filled: boolean) => {
    const how = playbookAct(p);
    if (how.act === "page") {
      return (
        <Button
          as={Link}
          href={playbookHref(p.id)}
          size="sm"
          radius="md"
          {...look(filled)}
          aria-label={`${resolveActionLabel("open", "imperative")} ${p.name}`}
        >
          {resolveActionLabel("open", "imperative")}
        </Button>
      );
    }
    if (!p.mayStart) return null;
    return (
      <Button
        size="sm"
        radius="md"
        {...look(filled)}
        isLoading={pending}
        aria-label={t("goal.next.startNamed", { name: p.name })}
        onPress={() =>
          how.act === "ask"
            ? setAsking({ playbook: p, inputs: how.inputs })
            : void start(p)
        }
      >
        {resolveActionLabel("start", "imperative")}
      </Button>
    );
  };

  const line = (p: Playbook) => (
    <div className="min-w-0 flex-1 text-[12.5px]">
      <Link href={playbookHref(p.id)} className={`font-medium ${DOOR}`}>
        {p.name}
      </Link>
      <p className="text-foreground/65">
        {t(p.why === "declared" ? "goal.next.declared" : "goal.next.suggested")}
        {" · "}
        {t("goal.next.runs", { n: p.runs.ended })}
        {p.runs.ended > 0 && (
          <>, {t("goal.next.checked", { n: p.runs.checked })}</>
        )}
      </p>
      {playbookAct(p).act === "page" && (
        <p className="text-foreground/65">{t("goal.next.needsRecord")}</p>
      )}
    </div>
  );

  if (asking) {
    return (
      <div data-testid="criterion-next">
        <ProcessAskForm
          key={asking.playbook.id}
          name={asking.playbook.name}
          inputs={asking.inputs}
          pending={pending}
          submitLabel={resolveActionLabel("start", "imperative")}
          onSubmit={(params) => void start(asking.playbook, params)}
          onBack={() => setAsking(null)}
          quiet={!primary}
        />
        {said && <SaidLine said={said} />}
      </div>
    );
  }

  // Started, or waiting for approval: its answer stands in place of Start.
  const settled = said !== null && said.tone !== "fail";
  const source = onAcceptWithSource && (
    <Button
      size="sm"
      radius="md"
      {...look(primary && !lead && !settled)}
      onPress={onAcceptWithSource}
    >
      {GOAL_VIEW_COPY.acceptWithSource}
    </Button>
  );
  const readOnly = lead
    ? !lead.mayStart && playbookAct(lead).act !== "page"
    : !mayStart && !source;
  return (
    <div
      className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] px-3 py-2"
      data-testid="criterion-next"
    >
      {lead ? (
        <div className="flex flex-wrap items-center gap-3">
          {line(lead)}
          {!settled && act(lead, primary)}
          {source}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-[12.5px] text-foreground/75">
            {t(
              source
                ? "goal.next.noneOutside"
                : judgedByPerson && mayStart
                  ? "goal.next.noneHuman"
                  : "goal.next.none"
            )}
          </p>
          {source ??
            (mayStart && !settled && (
              <Button
                size="sm"
                radius="md"
                {...look(primary)}
                isLoading={pending}
                onPress={() => void startPlain()}
              >
                {t("goal.next.startPlain")}
              </Button>
            ))}
        </div>
      )}
      {readOnly && (
        <p className="text-[12.5px] text-foreground/65">
          {t("goal.next.mayNot")}
        </p>
      )}
      {said && <SaidLine said={said} />}
      {busy && (
        <div className="flex flex-wrap items-center gap-3 text-[12.5px] text-foreground/75">
          <span className="min-w-0 flex-1">{t("goal.next.busy")}</span>
          <Button
            size="sm"
            radius="md"
            variant="flat"
            isLoading={pending}
            onPress={() => void start(busy.playbook, busy.params, true)}
          >
            {t("goal.next.another")}
          </Button>
        </div>
      )}
      {others.length > 0 && !settled && (
        <details className="text-[12.5px] text-foreground/75">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
            {t("goal.next.others", { n: others.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {others.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3">
                {line(p)}
                {act(p, false)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
