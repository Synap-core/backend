"use client";

/**
 * WHO RUNS IT — the session's run, one line on its page, from the holder the
 * page already reads (`continuation.holder` on `focusSessions.get`; no read
 * of its own for the line). The model is `sessionRunView`
 * (`../agent-runs.ts`):
 *
 *   • live: "● Working · Claude on devbox · since 5 Mar · 14:32", the agent
 *     and its computer each a door;
 *   • starting: handed, no run of it yet: "● Starting… · Claude on devbox"
 *     (the page reads the session again while it shows, `runLineRefetchMs`);
 *   • ended: one quiet line whose mark is its verdict; its agent and exit
 *     code one rung down (a disclosure);
 *   • nobody runs it (`agent_not_running`): the mark and, for the owner, why
 *     (the wake refusal as a mark, its fix as one sentence) and ONE filled
 *     act: hand it to another agent that takes the person's work AND this
 *     session's (`agentUsers.roster` `allowedWork` ∋ `sessionWorkProtocol`)
 *     through `focusSessions.attachAgent` with `removeAgentId` (one act, with
 *     Undo), else the wake fix's page (`wakeFixDoor`). No agent takes the
 *     work: EXPLAIN, with the page that changes it (`noTakerDoor`). A refusal
 *     is worded from its typed reason (`handOffRefusalWords`), never the
 *     pod's agent-facing sentence;
 *   • nothing to tell: OMITTED. A failed holder read says so, with a retry.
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
import Link from "next/link";
import type { ReactNode } from "react";
import {
  resolveAgentWakeRefusalFix,
  resolveAgentWakeRefusalLabel,
  resolveAgentWakeStateLabel,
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
import { toneFillClass, toneTextClass } from "../../tone";
import { objectPage } from "../content/markdown-model";
import {
  TAKES_ANCHOR,
  handOffCandidates,
  handOffRefusalWords,
  handOverInput,
  noTakerDoor,
  notRunningActs,
  wakeFixDoor,
  type NotRunningAct,
  type RosterAgentLike,
  type RunAgent,
  type RunComputer,
  type SessionRunView,
} from "../agent-runs";
import { objectViewsT } from "./copy";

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

/** The section's focus target (after a hand-over the reader lands here). */
const sectionId = (sessionId: string) => `run-${sessionId}`;

export function SessionRunSection({
  sessionId,
  work,
  view,
  owner,
  onRetry,
}: {
  sessionId: string;
  /** Its work protocol (the session read's `work`, what its playbook declares): who else may take it. */
  work: WorkProtocol;
  /** `sessionRunView` of the page's holder (the page derives it once). */
  view: SessionRunView;
  /** The owner acts; a member reads (decision C). */
  owner: boolean;
  onRetry: () => void;
}) {
  const t = objectViewsT();
  const locale = useConsoleLocale();
  if (view.kind === "none") return null;
  if (view.kind === "ended") return <EndedRun view={view} locale={locale} />;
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
      body = (
        <div className="flex flex-col gap-2" data-run="not-running">
          <Line>
            <RunMark tone={view.tone} label={view.label} />
            <Sep />
            <Where agent={view.agent} computer={view.computer} />
          </Line>
          {owner ? (
            <NotRunningActs
              sessionId={sessionId}
              work={work}
              agent={view.agent}
              locale={locale}
            />
          ) : (
            <p className="text-[12.5px] text-foreground/65">
              {t("run.nobody")}
            </p>
          )}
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

function Line({ children, data }: { children: ReactNode; data?: string }) {
  return (
    <p
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-foreground/80"
      {...(data ? { "data-run": data } : {})}
    >
      {children}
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
  const pill = statusPillFor(view.verdict ?? "ended");
  const when = view.endedAt
    ? formatRelative(view.endedAt, Date.now(), { locale })
    : "";
  return (
    <details className="text-[12.5px] text-foreground/65" data-run="ended">
      <summary className="flex cursor-pointer select-none items-center gap-1.5 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        <span>{t("run.lastRun")}</span>
        {pill && <StatusPill kind={pill.kind} label={pill.label} />}
        {when && (
          <time dateTime={view.endedAt ?? undefined} className="tabular-nums">
            {when}
          </time>
        )}
      </summary>
      <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-3">
        <Where agent={view.agent} computer={view.computer} />
        <Sep />
        <span>
          {view.exitCode
            ? t("run.exitCode", { code: view.exitCode })
            : t("run.saidNothing")}
        </span>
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
 * What the owner can do about a session nobody runs: why (the wake refusal
 * as a mark, its fix as one sentence), then ONE filled act and at most one
 * other; with no act at all, EXPLAIN with the page that changes it.
 */
function NotRunningActs({
  sessionId,
  work,
  agent,
  locale,
}: {
  sessionId: string;
  work: WorkProtocol;
  agent: RunAgent;
  locale: Locale;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const roster = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const attach = trpc.focusSessions.attachAgent.useMutation();
  if (roster.isLoading) return null;
  if (roster.isError || !roster.data) {
    return (
      <ResourceRowError
        message={t("run.rosterFailed")}
        onRetry={() => void roster.refetch()}
      />
    );
  }
  const agents = roster.data.agents;
  const own = agents.find((a) => a.agentUserId === agent.id);
  const candidates = handOffCandidates(agents, agent.id, work);
  const why = own?.wake.state === "cant_wake" ? own.wake.why : null;
  const door = wakeFixDoor(why, {
    agentHref: objectPage("agent", agent.id),
    computerHref,
    computerId: own?.computer?.agentUserId ?? null,
    marketplaceHref: navHref("marketplace"),
    computersHref: navHref("computers"),
  });
  const acts = notRunningActs({
    wake: own?.wake ?? null,
    fixHref: door?.href ?? null,
    candidates: candidates.length,
  });

  const handOver = (to: RosterAgentLike) =>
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
        await utils.focusSessions.get.invalidate({ id: sessionId });
        document.getElementById(sectionId(sessionId))?.focus();
      },
      onError: (err) => {
        if (redirectToLoginIfUnauthorized(err)) return;
        const words = handOffRefusalWords(
          (err.data as { reasonCode?: unknown } | undefined)?.reasonCode,
          { who: nameOf(to), work, takes: to.allowedWork, locale }
        );
        addToast(
          words
            ? {
                title: t("run.handOffRefused"),
                description: words,
                color: "warning",
              }
            : {
                title: t("run.handOffFailed"),
                description: t("run.handOffFailedHint"),
                color: "danger",
              }
        );
      },
    });

  const fixLabel =
    door?.kind === "agent"
      ? t("run.door.resume")
      : door?.kind === "marketplace"
        ? t("run.door.marketplace")
        : door?.kind === "computers"
          ? t("run.door.computers")
          : t("run.door.computer");

  const act = (kind: NotRunningAct, filled: boolean) => {
    const style = {
      size: "sm" as const,
      radius: "md" as const,
      color: filled ? ("primary" as const) : ("default" as const),
      variant: filled ? ("solid" as const) : ("flat" as const),
    };
    if (kind === "fix_wake") {
      return (
        <Button key={kind} as={Link} href={door?.href ?? ""} {...style}>
          {fixLabel}
        </Button>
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
                resolveAgentWakeStateLabel(a.wake.state),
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

  if (!acts.primary) {
    // EXPLAIN: nothing here can get it working, and why.
    const to = noTakerDoor(agents, agent.id, work);
    return (
      <div className="flex flex-col items-start gap-2" data-run="explain">
        {why && <WakeWhy why={why} locale={locale} />}
        <p className="text-[12.5px] text-foreground/75">
          {t("run.noTaker", {
            work: resolveWorkProtocolLabel(work, { locale }),
          })}
        </p>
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
          variant="solid"
        >
          {to.kind === "takes"
            ? t("run.door.takes", { computer: to.computerName })
            : t("run.door.agents")}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {why ? (
        <WakeWhy why={why} locale={locale} />
      ) : (
        <p className="text-[12.5px] text-foreground/65">{t("run.nobody")}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {act(acts.primary, true)}
        {acts.secondary && act(acts.secondary, false)}
      </div>
    </div>
  );
}

/** Why its agent cannot be woken: the reason as a mark, its fix as one sentence. */
function WakeWhy({ why, locale }: { why: string; locale: Locale }) {
  const fix = resolveAgentWakeRefusalFix(why, locale);
  return (
    <div className="flex flex-col gap-1">
      <RunMark
        tone="warning"
        label={resolveAgentWakeRefusalLabel(why, locale)}
      />
      {fix && <p className="text-[12.5px] text-foreground/65">{fix}</p>}
    </div>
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
      await utils.focusSessions.get.invalidate({ id: sessionId });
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
