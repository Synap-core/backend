"use client";

/**
 * Under an open criterion nobody works on: the playbook that can move it, how
 * its runs went, and ONE Start. The others are one disclosure away, the ones
 * that cannot start from this goal with the reason. When none can start, a
 * session without a playbook can: there is always one way forward, and every
 * start keeps the goal and the criterion.
 *
 * Which ones, and in which order, is the pod's answer
 * (`tracks.criterionPlaybooks`); Start is the one start door,
 * `playbooks.run` (`focusSessions.create` with no playbook), naming the goal
 * and this criterion. What the door answers is said in the command bar's own
 * words (`runOutcome`): a run filed for approval is a success, never re-sent.
 */
import { Button } from "@heroui/react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { GOAL_VIEW_COPY, type GoalCriterionRow } from "@synap-core/types/goal";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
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
  type RouteOutcome,
} from "../../command-bar/routes-model";
import {
  leadPlaybook,
  playbookMove,
  type CriterionPlaybookLike,
} from "../goal-next-model";
import { GOAL_WORK_CATALOGS } from "./goal-work-copy";

type Playbook = CriterionPlaybookLike & { description: string | null };

const DOOR =
  "underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** Why a playbook is offered, and why it cannot start from this goal. */
const WHY = {
  declared: "goal.next.declared",
  goal: "goal.next.declared",
  suggested: "goal.next.suggested",
} as const satisfies Record<Playbook["why"], string>;
const BLOCKED = {
  record: "goal.next.blocked.record",
  no_space: "goal.next.blocked.noSpace",
  no_access: "goal.next.blocked.noAccess",
  input: "goal.next.blocked.input",
} as const;

type FailedKey = Parameters<typeof failedOutcome>[1];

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
    { retry: false, staleTime: 60_000, refetchInterval: 20 }
  );
  const run = trpc.playbooks.run.useMutation();
  const create = trpc.focusSessions.create.useMutation();
  const [asking, setAsking] = useState<{
    playbook: Playbook;
    inputs: ProcessInput[];
  } | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  /**
   * The door answered with an open session that is NOT on this criterion:
   * what starts another one that is, once the person asks for it.
   */
  const [another, setAnother] = useState<(() => void) | null>(null);
  // Set in the act's own tick: two presses in one frame send once. It stays
  // set once a session started, until the page has moved to it (`leaving`): a
  // press in between would start a second one.
  const taking = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const pending = run.isPending || create.isPending || leaving;
  // The button a person pressed gives way to an answer or to the questions:
  // the keyboard's place moves to what took it, never back to the page's top.
  const box = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
  }, [said, asking]);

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
  const { playbooks, subjectId } = read.data;
  const lead = leadPlaybook<Playbook>(playbooks);
  const others = playbooks.filter((p) => p.id !== lead?.id);

  const say = (outcome: RouteOutcome) => {
    if (outcome.kind !== "said") return;
    setSaid(outcome);
  };

  /** One act at a time; `go` answers the session it opened, if it opened one. */
  const take = async (go: () => Promise<string | null>, failed: FailedKey) => {
    if (taking.current) return;
    taking.current = true;
    setSaid(null);
    setAnother(null);
    try {
      const opened = await go();
      if (opened) {
        setLeaving(true);
        onStarted(opened);
        taking.current = false;
        return;
      }
    } catch (err) {
      say(failedOutcome(err, failed));
    }
    taking.current = false;
  };

  const start = (
    playbook: Playbook,
    params?: Record<string, unknown>,
    startAnother?: boolean
  ) =>
    take(async () => {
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
      const outcome = runOutcome(playbook.name, answer);
      if (outcome.kind === "go") return outcome.to.id;
      setAsking(null);
      say(outcome);
      if (answer.status === "already_running" && "goalCriteria" in answer) {
        setAnother(() => () => void start(playbook, params, true));
      }
      return null;
    }, "route.run.failed");

  const startPlain = (forceCreate?: boolean) =>
    take(async () => {
      const made = await create.mutateAsync({
        goal: row.statement,
        trackId: goalId,
        projectId,
        goalCriterionKeys: [row.key],
        ...(subjectId ? { subjectEntityId: subjectId } : {}),
        ...(forceCreate ? { forceCreate } : {}),
      });
      // An open session with these words came back, and it is not on this
      // criterion: said, with its door, never opened as if it were.
      if ("never" in made && "deduped" in made) {
        say({
          kind: "said",
          tone: "ok",
          message: {
            key: "route.session.alreadyOpen",
            vars: { name: resolveSessionTitle(made) },
          },
          door: {
            key: "route.door.session",
            to: { object: "session", id: made.id },
          },
        });
        setAnother(() => () => void startPlain(true));
        return null;
      }
      return made.id;
    }, "route.session.failed");

  const look = (filled: boolean) =>
    filled ? ({ color: "primary" } as const) : ({ variant: "flat" } as const);

  /** Start, only on one that can start from here. */
  const act = (p: Playbook, filled: boolean) => {
    const how = playbookMove(p);
    if (how.act === "blocked") return null;
    return (
      <Button
        size="sm"
        radius="md"
        {...look(filled)}
        isLoading={pending}
        aria-label={t("goal.next.startNamed", { name: p.name })}
        onPress={() => {
          if (how.act === "run") return void start(p);
          moveFocus.current = true;
          setSaid(null);
          setAsking({ playbook: p, inputs: how.inputs });
        }}
      >
        {resolveActionLabel("start", "imperative")}
      </Button>
    );
  };

  const blockedLine = (p: Playbook) => {
    const how = playbookMove(p);
    return how.act === "blocked" ? (
      <p className="text-foreground/65">{t(BLOCKED[how.why])}</p>
    ) : null;
  };

  const line = (p: Playbook) => (
    <div className="min-w-0 flex-1 type-meta">
      <Link href={playbookHref(p.id)} className={`font-medium ${DOOR}`}>
        {p.name}
      </Link>
      <p className="text-foreground/65">
        {t(WHY[p.why])}
        {" · "}
        {t("goal.next.runs", { n: p.runs.ended })}
        {p.runs.ended > 0 && (
          <>, {t("goal.next.checked", { n: p.runs.checked })}</>
        )}
      </p>
      {blockedLine(p)}
    </div>
  );

  if (asking) {
    return (
      <div
        ref={box}
        tabIndex={-1}
        className="outline-none"
        data-testid="criterion-next"
      >
        <ProcessAskForm
          key={asking.playbook.id}
          name={asking.playbook.name}
          inputs={asking.inputs}
          pending={pending}
          submitLabel={resolveActionLabel("start", "imperative")}
          onSubmit={(params) => void start(asking.playbook, params)}
          onBack={() => {
            moveFocus.current = true;
            setSaid(null);
            setAsking(null);
          }}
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
  const none = source
    ? "goal.next.noneOutside"
    : playbooks.length > 0
      ? "goal.next.noneStarts"
      : judgedByPerson
        ? "goal.next.noneHuman"
        : "goal.next.none";
  return (
    <div
      ref={box}
      tabIndex={-1}
      className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] px-3 py-2 outline-none"
      data-testid="criterion-next"
    >
      <div className="flex flex-wrap items-center gap-3">
        {lead ? (
          line(lead)
        ) : (
          <p className="min-w-0 flex-1 type-meta text-foreground/75">
            {t(none)}
          </p>
        )}
        {lead && !settled && act(lead, primary)}
        {source}
        {!lead && !source && !settled && (
          <Button
            size="sm"
            radius="md"
            {...look(primary)}
            isLoading={pending}
            onPress={() => void startPlain()}
          >
            {t("goal.next.startPlain")}
          </Button>
        )}
      </div>
      {said && <SaidLine said={said} />}
      {another && (
        <div className="flex flex-wrap items-center gap-3 type-meta text-foreground/75">
          <span className="min-w-0 flex-1">{t("goal.next.busy")}</span>
          <Button
            size="sm"
            radius="md"
            variant="flat"
            isLoading={pending}
            onPress={another}
          >
            {t("goal.next.another")}
          </Button>
        </div>
      )}
      {others.length > 0 && !settled && (
        <details className="type-meta text-foreground/75">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
            {t(lead ? "goal.next.others" : "goal.next.blockedOnes", {
              n: others.length,
            })}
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
