"use client";

/**
 * WHO RUNS IT — the session's run, one line on its page, from the holder the
 * page already reads (`continuation.holder` on `focusSessions.get`; no read
 * of its own for the line). The model is `sessionRunView`
 * (`../agent-runs.ts`):
 *
 *   • live: "● Working · Claude on devbox · since 5 Mar · 14:32", the agent
 *     and its computer each a door; a run that took over from an earlier one
 *     that stopped answering (the run fence) says so one rung down ("Earlier
 *     run");
 *   • starting: handed, no run of it yet: "● Starting… · Claude on devbox"
 *     (the page reads the session again while it shows, `runLineRefetchMs`);
 *   • ended: one quiet line whose mark is its verdict; its agent one rung
 *     down (a disclosure), its exit code one more (machinery, behind
 *     "Details");
 *   • nobody runs it (`agent_not_running`): ONE line, the mark, why its
 *     agent can't start (the reason's words, never a second mark) and the
 *     agent; when its run said, or the pod recorded, a held cannot-run code
 *     (0557, `cannotRunOf`), that code's line is the why, with a door to the
 *     page that clears it when pod admin has one (`cannotRunDoorHref`); under it what really ran: its last run's verdict, when and the
 *     run's own reason ("Last run · Blocked · 5 min ago · …"), or, only when
 *     no run of it ever was and no fix sentence says more, "Nothing has
 *     picked it up" (finding 86dca58d);
 *     for the owner the fix as one sentence and ONE filled act: hand
 *     it to another agent that takes the person's work AND this session's
 *     (`agentUsers.roster` `allowedWork` ∋ `sessionWorkProtocol`) through
 *     `focusSessions.attachAgent` with `removeAgentId` (one act, with Undo),
 *     else resume its paused agent right here (`agentUsers.setPaused`, with
 *     Undo), else the fix's page (`wakeFixDoor`). No agent takes the work:
 *     EXPLAIN, with the page that changes it (`noTakerDoor`). A refusal stays
 *     on the section (`WriteRefusal`) until the next act, worded from its
 *     typed reason (`handOffRefusalWords`), never the pod's agent-facing
 *     sentence;
 *   • open with no agent on it at all (`unhanded`), for its owner: ONE
 *     invite, "Hand it to an agent", the same picker and door as the
 *     hand-over (the agents `handOffCandidates` keeps, through
 *     `focusSessions.attachAgent`), with Undo (`focusSessions.detachAgent`).
 *     No agent takes it: OMITTED (nothing here fills it);
 *   • nothing to tell: OMITTED. A failed holder read says so, with a retry.
 *
 * The run line is a live region (`role="status"`): a change of state is
 * announced, not only drawn.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  addToast,
  closeToast,
} from "@heroui/react";
import { useEffect } from "react";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  resolveAgentWakeRefusalFix,
  resolveAgentWakeRefusalLabel,
  resolveWaitKindLabel,
  resolveAgentWakeStateLabel,
  resolveCannotRunLine,
  resolveObjectNoun,
  resolveWorkProtocolLabel,
} from "@synap-core/types/vocabulary";
import type { UnitTone } from "@synap-core/types/units";
import type { WorkProtocol } from "@synap-core/types/agents";
import type { Locale } from "@synap-core/types/i18n";
import { formatDateTime, formatRelative } from "@synap-core/types/value-format";
import { trpc } from "../../../../lib/trpc";
import { computerHref, navHref } from "../../../../lib/console-nav";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleLocale } from "../../../../lib/i18n/locale-provider";
import { SectionCard } from "../../../(admin)/components/section-card";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { statusPillFor } from "../../../(admin)/components/status-tone";
import { UNDO_WINDOW_MS } from "../../receipt/decision-receipt";
import { receiptT } from "../../receipt/copy";
import { WriteRefusal, writeRefusalDetail } from "../../receipt/write-refusal";
import { toneFillClass, toneTextClass } from "../../tone";
import { objectPage } from "../content/markdown-model";
import {
  TAKES_ANCHOR,
  cannotRunOf,
  handOffCandidates,
  handOffRefusalWords,
  handOverInput,
  noTakerDoor,
  notRunningActs,
  notRunningFixOf,
  type CannotRunWhy,
  type LastRun,
  type NotRunningAct,
  type WakeFixDoorKind,
  type RosterAgentLike,
  type RunAgent,
  type RunComputer,
  type SessionRunView,
} from "../agent-runs";
import type { RequestRowPart } from "@synap-core/types/needs-you";
import { sessionRunAnchor } from "../../needs-you/door-route";
import { focusAnchor } from "../fix-anchor";
import { objectViewsT } from "./copy";
import { OpensMarketplace } from "../../../(admin)/marketplace/_lib/marketplace-link";
import { getQueryKey } from "@trpc/react-query";

const DOOR =
  "rounded-sm text-foreground/85 underline decoration-foreground/25 underline-offset-2 hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** How often the page reads the session again while a run is live or starting. */
export const RUN_LINE_REFETCH_MS = 30_000;

/**
 * The session read's refetch while its run line moves on its own (live, or
 * starting), else none: there is no session change feed in pod admin to
 * invalidate it, and the line stops polling the moment it settles.
 */
export function runLineRefetchMs(view: SessionRunView): number | false {
  return view.kind === "live" || view.kind === "starting"
    ? RUN_LINE_REFETCH_MS
    : false;
}

/** The section's focus target (a hand-over, and the hand-off door, land here). */
const sectionId = sessionRunAnchor;

export function SessionRunSection({
  sessionId,
  work,
  view,
  owner,
  onRetry,
  quiet = false,
}: {
  sessionId: string;
  /** Its work protocol (the session read's `work`, what its playbook declares): who else may take it. */
  work: WorkProtocol;
  /** `sessionRunView` of the page's holder (the page derives it once). */
  view: SessionRunView;
  /** The owner acts; a member reads (decision C). */
  owner: boolean;
  onRetry: () => void;
  /**
   * Another section holds the page's ONE filled button (an agent's hand-back,
   * answered above): this section's acts are drawn flat.
   */
  quiet?: boolean;
}) {
  const t = objectViewsT();
  const locale = useConsoleLocale();
  // Arriving by the `session:hand-off` door: the reader is put on this panel.
  useEffect(() => {
    if (window.location.hash === `#${sectionId(sessionId)}`)
      focusAnchor(sectionId(sessionId));
  }, [sessionId, view.kind]);
  if (view.kind === "none") return null;
  if (view.kind === "ended") return <EndedRun view={view} locale={locale} />;
  if (view.kind === "unhanded")
    return owner ? (
      <Unhanded sessionId={sessionId} work={work} locale={locale} />
    ) : null;
  let body: ReactNode;
  switch (view.kind) {
    case "failed":
      body = <ResourceRowError message={t("run.failed")} onRetry={onRetry} />;
      break;
    case "live":
      body = (
        <Line data="live">
          <RunMark tone={view.tone} label={view.label} />
          <Sep />
          <Where agent={view.agent} computer={view.computer} />
          {view.since && (
            <>
              <Sep />
              <time dateTime={view.since}>
                {t("run.since", {
                  time: formatDateTime(view.since, Date.now(), { locale }),
                })}
              </time>
            </>
          )}
        </Line>
      );
      // The run it replaced is history: one rung down, behind a disclosure.
      if (view.tookOver)
        body = (
          <>
            {body}
            <TookOver took={view.tookOver} locale={locale} />
          </>
        );
      break;
    case "starting":
      body = (
        <Line data="starting">
          <RunMark tone={view.tone} label={t("run.starting")} />
          <Sep />
          <Where agent={view.agent} computer={view.computer} />
        </Line>
      );
      break;
    case "not_running":
      body = owner ? (
        <NotRunning
          sessionId={sessionId}
          work={work}
          view={view}
          locale={locale}
          quiet={quiet}
        />
      ) : (
        <div className="flex flex-col gap-2" data-run="not-running">
          <NotRunningLine view={view} why={null} locale={locale} />
          <SinceHanded view={view} locale={locale} />
        </div>
      );
      break;
  }
  return (
    <div
      id={sectionId(sessionId)}
      tabIndex={-1}
      className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <SectionCard variant="flat" title={t("run.title")}>
        {body}
      </SectionCard>
    </div>
  );
}

/**
 * The run line. A line that moves on its own (live, starting) is a live
 * region, so a change of state is announced; a settled one is not.
 */
function Line({ children, data }: { children: ReactNode; data?: string }) {
  const moves = data === "live" || data === "starting";
  return (
    <p
      role={moves ? "status" : undefined}
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 type-caption text-foreground/80"
      {...(data ? { "data-run": data } : {})}
    >
      {children}
    </p>
  );
}

/**
 * "● Agent not running · Paused · Claude on devbox": ONE line. Why its agent
 * can't start is a word in the mark's ink beside it, never a second mark
 * stacked under it. A held cannot-run reason its run carries (`cannotRun`)
 * is that why, more precise than the wake's, with its door.
 */
function NotRunningLine({
  view,
  why,
  locale,
}: {
  view: Extract<SessionRunView, { kind: "not_running" }>;
  why: string | null;
  locale: Locale;
}) {
  return (
    <Line data="not-running-line">
      <RunMark tone={view.tone} label={view.label} />
      {view.cannotRun ? (
        <>
          <Sep />
          <CannotRunWords why={view.cannotRun} locale={locale} />
        </>
      ) : (
        why && (
          <>
            <Sep />
            <span className={`font-medium ${toneTextClass("warning")}`}>
              {resolveAgentWakeRefusalLabel(why, locale)}
            </span>
          </>
        )
      )}
      <Sep />
      <Where agent={view.agent} computer={view.computer} />
    </Line>
  );
}

/**
 * Why its run cannot run, in the vocabulary's words (`resolveCannotRunLine`,
 * en + fr), and the page that clears it as a door when pod admin has one; a
 * door it cannot map shows the line alone.
 */
function CannotRunWords({
  why,
  locale,
}: {
  why: CannotRunWhy;
  locale: Locale;
}) {
  const t = objectViewsT();
  return (
    <>
      <span
        className={`font-medium ${toneTextClass("warning")}`}
        data-run="cannot-run"
        data-code={why.code}
      >
        {resolveCannotRunLine({ code: why.code, locale })}
      </span>
      {why.href && (
        <Link href={why.href} className={DOOR} data-run="cannot-run-door">
          {t("run.door.cannotRun")}
        </Link>
      )}
    </>
  );
}

/**
 * "Last run · Blocked · 5 min ago · <its reason>": how a run ended, its
 * verdict the mark, the run's own reason as it wrote it (content, never
 * translated).
 */
function LastRunWords({ run, locale }: { run: LastRun; locale: Locale }) {
  const t = objectViewsT();
  const pill = statusPillFor(run.verdict ?? "ended");
  const when = run.endedAt
    ? formatRelative(run.endedAt, Date.now(), { locale })
    : "";
  return (
    <>
      <span>{t("run.lastRun")}</span>
      {pill && <StatusPill kind={pill.kind} label={pill.label} />}
      {when && (
        <time dateTime={run.endedAt ?? undefined} className="tabular-nums">
          {when}
        </time>
      )}
      {run.reason && (
        <>
          <Sep />
          <span>{run.reason}</span>
        </>
      )}
    </>
  );
}

/**
 * Under a not-running line, what happened since the hand-over: its agent's
 * last run when one ran, else "Nothing has picked it up".
 */
function SinceHanded({
  view,
  locale,
}: {
  view: Extract<SessionRunView, { kind: "not_running" }>;
  locale: Locale;
}) {
  const t = objectViewsT();
  if (!view.lastRun)
    return <p className="type-meta text-foreground/65">{t("run.nobody")}</p>;
  return (
    <p
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 type-meta text-foreground/65"
      data-run="last-run"
    >
      <LastRunWords run={view.lastRun} locale={locale} />
    </p>
  );
}

/** An ended run: its verdict is the mark; who ran it and its exit code one rung down. */
function EndedRun({
  view,
  locale,
}: {
  view: Extract<SessionRunView, { kind: "ended" }>;
  locale: Locale;
}) {
  const t = objectViewsT();
  return (
    <details className="type-meta text-foreground/65" data-run="ended">
      <summary className="flex cursor-pointer select-none flex-wrap items-center gap-1.5 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        <LastRunWords run={view} locale={locale} />
      </summary>
      <div className="mt-1.5 flex flex-col gap-1 pl-3">
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <Where agent={view.agent} computer={view.computer} />
          {!view.exitCode && (
            <>
              <Sep />
              <span>{t("run.saidNothing")}</span>
            </>
          )}
        </p>
        {/* How the process exited is machinery: one more rung down. */}
        {view.exitCode && (
          <details data-run="exit">
            <summary className="w-fit cursor-pointer select-none rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
              {t("run.details")}
            </summary>
            <p className="mt-1 font-mono type-meta">
              {t("run.exitCode", { code: view.exitCode })}
            </p>
          </details>
        )}
      </div>
    </details>
  );
}

/**
 * "Run 2 took over from the run on MacBook, which stopped answering at
 * 14:02": the earlier run this one replaced (the run fence), behind a quiet
 * disclosure under the live line.
 */
function TookOver({
  took,
  locale,
}: {
  took: NonNullable<Extract<SessionRunView, { kind: "live" }>["tookOver"]>;
  locale: Locale;
}) {
  const t = objectViewsT();
  const time = formatDateTime(took.stoppedAt, Date.now(), { locale });
  return (
    <details
      className="mt-1.5 type-meta text-foreground/65"
      data-run="took-over"
    >
      <summary className="w-fit cursor-pointer select-none rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        {t("run.earlierRun")}
      </summary>
      <p className="mt-1 pl-3">
        {took.computer
          ? t("run.tookOver", {
              epoch: String(took.epoch),
              computer: took.computer,
              time,
            })
          : t("run.tookOverUnknown", { epoch: String(took.epoch), time })}
      </p>
    </details>
  );
}

/** The state as a mark: the tone's dot and its word, in the tone's ink. */
export function RunMark({ tone, label }: { tone: UnitTone; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 font-medium ${toneTextClass(tone)}`}
    >
      <span
        aria-hidden
        className={`h-2 w-2 shrink-0 rounded-full ${toneFillClass(tone)}`}
      />
      {label}
    </span>
  );
}

function Sep() {
  return (
    <span aria-hidden className="text-foreground/35">
      ·
    </span>
  );
}

/** "Claude on devbox": the agent a door to its page, its computer to its own. */
function Where({
  agent,
  computer,
}: {
  agent: RunAgent;
  computer: RunComputer | null;
}) {
  const t = objectViewsT();
  const agentHref = objectPage("agent", agent.id);
  let where: ReactNode = null;
  if (computer) {
    where = computer.id ? (
      <Link href={computerHref(computer.id)} className={DOOR}>
        {computer.name}
      </Link>
    ) : (
      <span>{computer.name}</span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      {agentHref ? (
        <Link href={agentHref} className={DOOR}>
          {agent.name}
        </Link>
      ) : (
        <span>{agent.name}</span>
      )}
      {where && (
        <>
          <span>{t("run.on")}</span>
          {where}
        </>
      )}
    </span>
  );
}

const nameOf = (a: Pick<RosterAgentLike, "name">) =>
  a.name ?? resolveObjectNoun("agent");

/**
 * A session nobody runs, for its owner: the one line (with why its agent
 * can't start), the fix as one sentence, then ONE filled act and at most one
 * other; with no act at all, EXPLAIN with the page that changes it. A
 * refused or failed act stays here until the next one.
 */
function NotRunning({
  sessionId,
  work,
  view,
  locale,
  quiet,
}: {
  sessionId: string;
  work: WorkProtocol;
  view: Extract<SessionRunView, { kind: "not_running" }>;
  locale: Locale;
  quiet: boolean;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const agent = view.agent;
  const roster = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const attach = trpc.focusSessions.attachAgent.useMutation();
  const resume = trpc.agentUsers.setPaused.useMutation();
  if (roster.isLoading) {
    // Who else could take it is still being read: the shape of the acts.
    return (
      <div className="flex flex-col gap-2" data-run="not-running">
        <NotRunningLine view={view} why={null} locale={locale} />
        <div
          aria-hidden
          data-run="acts-loading"
          className="h-8 w-40 rounded-md bg-foreground/[0.06] shimmer-pulse"
        />
      </div>
    );
  }
  if (roster.isError || !roster.data) {
    return (
      <div className="flex flex-col gap-2" data-run="not-running">
        <NotRunningLine view={view} why={null} locale={locale} />
        <ResourceRowError
          message={t("run.rosterFailed")}
          onRetry={() => void roster.refetch()}
        />
      </div>
    );
  }
  const agents = roster.data.agents;
  const candidates = handOffCandidates(agents, { work, except: agent.id });
  const { own, why, door } = notRunningFixOf(agents, agent.id, {
    agentHref: objectPage("agent", agent.id),
    computerHref,
    marketplaceHref: navHref("marketplace"),
  });
  const acts = notRunningActs({
    wake: own?.wake ?? null,
    fixHref: door?.href ?? null,
    candidates: candidates.length,
  });

  // A failed act leaves its button busy then gone: put the reader on the
  // section, where the refusal is said.
  const focusSection = () =>
    document.getElementById(sectionId(sessionId))?.focus();

  const handOver = (to: RosterAgentLike) => {
    // One refusal at a time: the other act's is answered by this one.
    resume.reset();
    attach.mutate(handOverInput(sessionId, to.agentUserId, agent.id), {
      onSuccess: async () => {
        const key = addToast({
          title: t("run.handedTo", { agent: nameOf(to) }),
          color: "default",
          timeout: UNDO_WINDOW_MS,
          endContent: (
            <UndoHandOver
              sessionId={sessionId}
              back={agent.id}
              from={to.agentUserId}
              onAnswered={() => key && closeToast(key)}
            />
          ),
        });
        // Its agent's page and computer read what it runs: they read again.
        await Promise.all([
          utils.focusSessions.get.invalidate({ id: sessionId }),
          utils.focusSessions.list.invalidate(),
        ]);
        document.getElementById(sectionId(sessionId))?.focus();
      },
      onError: (err) => {
        if (redirectToLoginIfUnauthorized(err)) return;
        focusSection();
      },
    });
  };

  const resumeAgent = () => {
    attach.reset();
    resume.mutate(
      { agentUserId: agent.id, paused: false },
      {
        onSuccess: async () => {
          const key = addToast({
            title: t("run.resumed", { agent: agent.name }),
            color: "default",
            timeout: UNDO_WINDOW_MS,
            endContent: (
              <UndoResume
                sessionId={sessionId}
                agent={agent}
                onAnswered={() => key && closeToast(key)}
              />
            ),
          });
          await Promise.all([
            utils.agentUsers.roster.invalidate(),
            utils.agentUsers.list.invalidate(),
            utils.focusSessions.get.invalidate({ id: sessionId }),
            utils.focusSessions.list.invalidate(),
          ]);
          document.getElementById(sectionId(sessionId))?.focus();
        },
        onError: (err) => {
          if (redirectToLoginIfUnauthorized(err)) return;
          focusSection();
        },
      }
    );
  };

  // The last act's refusal, kept on the section until the next act (a new
  // `mutate` clears it).
  const refusal =
    handOffRefusal(attach, candidates, agents, work, locale) ??
    (resume.error
      ? {
          title: t("run.resumeFailed", { agent: agent.name }),
          detail: writeRefusalDetail(resume.error),
        }
      : null);

  const fixLabel = fixDoorLabel(door?.kind);

  const act = (kind: NotRunningAct, filled: boolean) => {
    const style = {
      size: "sm" as const,
      radius: "md" as const,
      color: filled ? ("primary" as const) : ("default" as const),
      variant: filled ? ("solid" as const) : ("flat" as const),
    };
    if (kind === "resume") {
      return (
        <Button
          key={kind}
          {...style}
          isLoading={resume.isPending}
          onPress={resumeAgent}
        >
          {t("run.resume", { agent: agent.name })}
        </Button>
      );
    }
    if (kind === "fix_wake") {
      return (
        <FixDoor key={kind} kind={door?.kind}>
          <Button as={Link} href={door?.href ?? ""} {...style}>
            {fixLabel}
          </Button>
        </FixDoor>
      );
    }
    if (candidates.length === 1) {
      const only = candidates[0]!;
      return (
        <Button
          key={kind}
          {...style}
          isLoading={attach.isPending}
          onPress={() => handOver(only)}
        >
          {t("run.handTo", { agent: nameOf(only) })}
        </Button>
      );
    }
    return (
      <Dropdown key={kind}>
        <DropdownTrigger>
          <Button {...style} isLoading={attach.isPending}>
            {t("run.handOff")}
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("run.handOff")}
          items={candidates}
          onAction={(key) => {
            const to = candidates.find((a) => a.agentUserId === String(key));
            if (to) handOver(to);
          }}
        >
          {(a) => (
            <DropdownItem
              key={a.agentUserId}
              description={[
                resolveAgentWakeStateLabel(a.wake.state, locale),
                a.computer?.name,
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              {nameOf(a)}
            </DropdownItem>
          )}
        </DropdownMenu>
      </Dropdown>
    );
  };

  // A held cannot-run reason says its own fix (its line and door).
  const fix =
    why && !view.cannotRun ? resolveAgentWakeRefusalFix(why, locale) : null;
  const refusalNode = refusal && (
    <WriteRefusal title={refusal.title} detail={refusal.detail} />
  );

  if (!acts.primary) {
    // EXPLAIN: nothing here can get it working, and why.
    const to = noTakerDoor(agents, agent.id, work);
    return (
      <div className="flex flex-col items-start gap-2" data-run="explain">
        <NotRunningLine view={view} why={why} locale={locale} />
        {view.lastRun && <SinceHanded view={view} locale={locale} />}
        {fix && <p className="type-meta text-foreground/65">{fix}</p>}
        <p className="type-meta text-foreground/75">
          {t("run.noTaker", {
            work: resolveWorkProtocolLabel(work, { locale }),
          })}
        </p>
        {refusalNode}
        <Button
          as={Link}
          href={
            to.kind === "takes"
              ? `${computerHref(to.computerId)}#${TAKES_ANCHOR}`
              : navHref("agents")
          }
          size="sm"
          radius="md"
          color="primary"
          variant={quiet ? "flat" : "solid"}
        >
          {to.kind === "takes"
            ? t("run.door.takes", { computer: to.computerName })
            : t("run.door.agents")}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-run="not-running">
      <NotRunningLine view={view} why={why} locale={locale} />
      {/* What ran, then what to do; "nothing picked it up" only without a fix. */}
      {(view.lastRun || !fix) && <SinceHanded view={view} locale={locale} />}
      {fix && <p className="type-meta text-foreground/65">{fix}</p>}
      {refusalNode}
      <div className="flex flex-wrap items-center gap-2">
        {act(acts.primary, !quiet)}
        {acts.secondary && act(acts.secondary, false)}
      </div>
    </div>
  );
}

/**
 * An open session with no agent on it, for its owner: ONE invite, "Hand it
 * to an agent", the hand-over's own picker (`handOffCandidates`, the agents
 * that take the person's work and this session's) and door
 * (`focusSessions.attachAgent`, nothing replaced), with Undo
 * (`focusSessions.detachAgent`). Nobody to hand it to: OMITTED. A refusal
 * stays here until the next act.
 */
function Unhanded({
  sessionId,
  work,
  locale,
}: {
  sessionId: string;
  work: WorkProtocol;
  locale: Locale;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const roster = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const attach = trpc.focusSessions.attachAgent.useMutation();
  // While who could take it is read, or when nobody can, nothing is
  // invited; a failed read says so (never "nobody can").
  if (roster.isLoading) return null;
  if (roster.isError || !roster.data)
    return (
      <SectionCard variant="flat" title={t("run.title")}>
        <ResourceRowError
          message={t("run.rosterFailed")}
          onRetry={() => void roster.refetch()}
        />
      </SectionCard>
    );
  const agents = roster.data.agents;
  const candidates = handOffCandidates(agents, { work, except: null });
  if (candidates.length === 0) return null;

  const handTo = (to: RosterAgentLike) =>
    attach.mutate(
      { id: sessionId, agentId: to.agentUserId },
      {
        onSuccess: async (out) => {
          // Undo only takes off what this hand put on: an agent already on
          // the session (not added now) stays, and the receipt offers none.
          const key = addToast({
            title: t("run.handedTo", { agent: nameOf(to) }),
            color: "default",
            timeout: UNDO_WINDOW_MS,
            ...(out.added
              ? {
                  endContent: (
                    <UndoHand
                      sessionId={sessionId}
                      agentId={to.agentUserId}
                      onAnswered={() => key && closeToast(key)}
                    />
                  ),
                }
              : {}),
          });
          await Promise.all([
            utils.focusSessions.get.invalidate({ id: sessionId }),
            utils.focusSessions.list.invalidate(),
          ]);
          document.getElementById(sectionId(sessionId))?.focus();
        },
        onError: (err) => {
          if (redirectToLoginIfUnauthorized(err)) return;
          document.getElementById(sectionId(sessionId))?.focus();
        },
      }
    );
  const refusal = handOffRefusal(attach, candidates, agents, work, locale);
  return (
    <div
      id={sectionId(sessionId)}
      tabIndex={-1}
      className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <SectionCard variant="flat" title={t("run.title")}>
        <div className="flex flex-col items-start gap-2" data-run="unhanded">
          <p className="type-meta text-foreground/75">{t("run.unhanded")}</p>
          {refusal && (
            <WriteRefusal title={refusal.title} detail={refusal.detail} />
          )}
          <Dropdown>
            <DropdownTrigger>
              <Button
                size="sm"
                radius="md"
                variant="flat"
                isLoading={attach.isPending}
              >
                {t("run.handIt")}
              </Button>
            </DropdownTrigger>
            <DropdownMenu
              aria-label={t("run.handIt")}
              items={candidates}
              onAction={(key) => {
                const to = candidates.find(
                  (a) => a.agentUserId === String(key)
                );
                if (to) handTo(to);
              }}
            >
              {(a) => (
                <DropdownItem
                  key={a.agentUserId}
                  description={[
                    resolveAgentWakeStateLabel(a.wake.state, locale),
                    a.computer?.name,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  {nameOf(a)}
                </DropdownItem>
              )}
            </DropdownMenu>
          </Dropdown>
        </div>
      </SectionCard>
    </div>
  );
}

/** Handing it to an agent, undone: that agent off it again. */
function UndoHand({
  sessionId,
  agentId,
  onAnswered,
}: {
  sessionId: string;
  agentId: string;
  onAnswered: () => void;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const undo = trpc.focusSessions.detachAgent.useMutation({
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      // A failure never folds by itself (feedback-and-forms §1).
      addToast({ title: t("run.undoFailed"), color: "danger", timeout: 0 });
    },
    onSettled: async () => {
      onAnswered();
      await Promise.all([
        utils.focusSessions.get.invalidate({ id: sessionId }),
        utils.focusSessions.list.invalidate(),
      ]);
      // The receipt is gone: the reader is put back on the section.
      document.getElementById(sectionId(sessionId))?.focus();
    },
  });
  return (
    <Button
      size="sm"
      variant="flat"
      radius="md"
      isLoading={undo.isPending}
      onPress={() => undo.mutate({ id: sessionId, agentId })}
    >
      {receiptT()("undo")}
    </Button>
  );
}

/** The words of the page a start fix opens (`wakeFixDoor`). */
function fixDoorLabel(kind: WakeFixDoorKind | undefined): string {
  const t = objectViewsT();
  return kind === "move"
    ? t("run.door.move")
    : kind === "marketplace"
      ? t("run.door.marketplace")
      : t("run.door.computer");
}

/** A fix door to the Marketplace (no agent template) opens it over the page. */
function FixDoor({
  kind,
  children,
}: {
  kind: WakeFixDoorKind | undefined;
  children: ReactNode;
}) {
  if (kind !== "marketplace") return <>{children}</>;
  return (
    <OpensMarketplace
      request={() => ({
        filter: { kind: "agent" },
        invalidate: [getQueryKey(trpc.agentUsers.roster)],
      })}
    >
      {children}
    </OpensMarketplace>
  );
}

/**
 * Why a handed agent nobody runs can't start, as the needs-you cards read it:
 * its wake on the roster (one cached read) and the session page's fix door.
 */
function useNotRunningFix(agentUserId: string) {
  const roster = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const agentHref = objectPage("agent", agentUserId);
  const fix = roster.data
    ? notRunningFixOf(roster.data.agents, agentUserId, {
        agentHref,
        computerHref,
        marketplaceHref: navHref("marketplace"),
      })
    : null;
  return { roster, agentHref, fix };
}

/**
 * A card with door buttons about a session nobody runs: when its reason is only
 * the generic "Agent not running", the wake's reason takes that line and its
 * fix page is offered. A specific reason (a cannot-run sentence) stays. No
 * `agent` = any other card: nothing is read.
 */
export function WithWakeReason({
  agent,
  holds,
  children,
}: {
  agent: { agentUserId: string } | null | undefined;
  holds: readonly RequestRowPart[];
  children: (holds: readonly RequestRowPart[], fix: ReactNode) => ReactNode;
}) {
  const generic = resolveWaitKindLabel("agent_not_running");
  const isGeneric = (p: RequestRowPart) =>
    p.kind === "text" && p.role === "reason" && p.text === generic;
  if (!agent || !holds.some(isGeneric)) return <>{children(holds, null)}</>;
  return (
    <WakeReason agentUserId={agent.agentUserId}>
      {(words, fix) =>
        children(
          words
            ? holds.map((p) =>
                isGeneric(p) && p.kind === "text" ? { ...p, text: words } : p
              )
            : holds,
          fix
        )
      }
    </WakeReason>
  );
}

function WakeReason({
  agentUserId,
  children,
}: {
  agentUserId: string;
  children: (words: string | null, fix: ReactNode) => ReactNode;
}) {
  const locale = useConsoleLocale();
  const { fix } = useNotRunningFix(agentUserId);
  return (
    <>
      {children(
        fix?.why ? resolveAgentWakeRefusalLabel(fix.why, locale) : null,
        fix?.door ? (
          <FixDoor kind={fix.door.kind}>
            <Button
              as={Link}
              href={fix.door.href}
              size="sm"
              radius="md"
              variant="flat"
            >
              {fixDoorLabel(fix.door.kind)}
            </Button>
          </FixDoor>
        ) : null
      )}
    </>
  );
}

/**
 * What a needs-you card about a handed session nobody runs carries
 * (`agent_not_running`): why its agent can't start, the agent (a door), and
 * the session page's own fix door (`notRunningFixOf`). It reads the roster
 * (one cached read, shared by every card); a failed read says so. With no
 * fix page (it could start, or a hand-over is the fix), the line only.
 */
export function NotRunningReason({
  agent,
}: {
  agent: {
    agentUserId: string;
    name: string | null;
    /** Its run's held cannot-run code and door (0557); absent = not known. */
    cannotRun?: { code: string; door: string } | null;
  };
}) {
  const t = objectViewsT();
  const locale = useConsoleLocale();
  const { roster, agentHref, fix } = useNotRunningFix(agent.agentUserId);
  const name =
    agent.name?.trim() ||
    (fix?.own ? nameOf(fix.own) : resolveObjectNoun("agent"));
  // Its run's held reason, when the row carries one: that is the why and the
  // door, ahead of the wake's.
  const cannotRun = cannotRunOf(agent.cannotRun?.code);
  if (cannotRun) {
    return (
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-1.5"
        data-not-running=""
      >
        <p className="flex flex-wrap items-center gap-x-1.5 type-meta text-foreground/75">
          <span
            className={`font-medium ${toneTextClass("warning")}`}
            data-run="cannot-run"
            data-code={cannotRun.code}
          >
            {resolveCannotRunLine({ code: cannotRun.code, locale })}
          </span>
          <Sep />
          {agentHref ? (
            <Link href={agentHref} className={DOOR}>
              {name}
            </Link>
          ) : (
            <span>{name}</span>
          )}
        </p>
        {cannotRun.href && (
          <Button
            as={Link}
            href={cannotRun.href}
            size="sm"
            radius="md"
            variant="flat"
          >
            {t("run.door.cannotRun")}
          </Button>
        )}
      </div>
    );
  }
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5"
      data-not-running=""
    >
      <p className="flex flex-wrap items-center gap-x-1.5 type-meta text-foreground/75">
        {fix?.why && (
          <>
            <span className={`font-medium ${toneTextClass("warning")}`}>
              {resolveAgentWakeRefusalLabel(fix.why, locale)}
            </span>
            <Sep />
          </>
        )}
        {agentHref ? (
          <Link href={agentHref} className={DOOR}>
            {name}
          </Link>
        ) : (
          <span>{name}</span>
        )}
        {roster.isError && (
          <>
            <Sep />
            <span>{t("run.whyFailed")}</span>
          </>
        )}
      </p>
      {fix?.door && (
        <FixDoor kind={fix.door.kind}>
          <Button
            as={Link}
            href={fix.door.href}
            size="sm"
            radius="md"
            variant="flat"
          >
            {fixDoorLabel(fix.door.kind)}
          </Button>
        </FixDoor>
      )}
    </div>
  );
}

/**
 * A refused or failed hand-over, in the person's words: the pod's typed
 * reason (`handOffRefusalWords`) under "Not handed over", else "Couldn’t
 * hand it over" with the plain hint. Null when the last hand-over did not
 * fail.
 */
function handOffRefusal(
  attach: {
    error: { data?: unknown; message?: string } | null;
    variables?: { agentId?: string } | undefined;
  },
  candidates: readonly RosterAgentLike[],
  agents: readonly RosterAgentLike[],
  work: WorkProtocol,
  locale: Locale
): { title: string; detail: string } | null {
  if (!attach.error) return null;
  const t = objectViewsT();
  const to =
    [...candidates, ...agents].find(
      (a) => a.agentUserId === attach.variables?.agentId
    ) ?? null;
  const words = handOffRefusalWords(
    (attach.error.data as { reasonCode?: unknown } | undefined)?.reasonCode,
    {
      who: to ? nameOf(to) : resolveObjectNoun("agent"),
      work,
      takes: to?.allowedWork ?? [],
      locale,
    }
  );
  return words
    ? { title: t("run.handOffRefused"), detail: words }
    : { title: t("run.handOffFailed"), detail: t("run.handOffFailedHint") };
}

/** Resuming its agent, undone: paused again. */
function UndoResume({
  sessionId,
  agent,
  onAnswered,
}: {
  sessionId: string;
  agent: RunAgent;
  onAnswered: () => void;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const undo = trpc.agentUsers.setPaused.useMutation({
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      // A failure never folds by itself (feedback-and-forms §1).
      addToast({
        title: t("run.undoResumeFailed", { agent: agent.name }),
        color: "danger",
        timeout: 0,
      });
    },
    onSettled: async () => {
      onAnswered();
      await Promise.all([
        utils.agentUsers.roster.invalidate(),
        utils.agentUsers.list.invalidate(),
        utils.focusSessions.get.invalidate({ id: sessionId }),
        utils.focusSessions.list.invalidate(),
      ]);
      document.getElementById(sectionId(sessionId))?.focus();
    },
  });
  return (
    <Button
      size="sm"
      variant="flat"
      radius="md"
      isLoading={undo.isPending}
      onPress={() => undo.mutate({ agentUserId: agent.id, paused: true })}
    >
      {receiptT()("undo")}
    </Button>
  );
}

/** The hand-over's Undo: the agent it replaced back on, the new one off. */
function UndoHandOver({
  sessionId,
  back,
  from,
  onAnswered,
}: {
  sessionId: string;
  back: string;
  from: string;
  onAnswered: () => void;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const undo = trpc.focusSessions.attachAgent.useMutation({
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      // A failure never folds by itself (feedback-and-forms §1).
      addToast({ title: t("run.undoFailed"), color: "danger", timeout: 0 });
    },
    onSettled: async () => {
      onAnswered();
      await Promise.all([
        utils.focusSessions.get.invalidate({ id: sessionId }),
        utils.focusSessions.list.invalidate(),
      ]);
      // The receipt is gone: the reader is put back on the section.
      document.getElementById(sectionId(sessionId))?.focus();
    },
  });
  return (
    <Button
      size="sm"
      variant="flat"
      radius="md"
      isLoading={undo.isPending}
      onPress={() => undo.mutate(handOverInput(sessionId, back, from))}
    >
      {receiptT()("undo")}
    </Button>
  );
}
