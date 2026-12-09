"use client";

/**
 * BEING DONE NOW — the session's run, one line on its page, from the holder
 * the page already reads (`continuation.holder` on `focusSessions.get`; no
 * read of its own for the line). The model is `sessionRunView`
 * (`../agent-runs.ts`):
 *
 *   • live: "● Working · Claude on devbox · since 14:32", the agent and its
 *     computer each a door;
 *   • ended: one quiet line, "Its last run ended 5 min ago", its verdict and
 *     exit code one rung down (a disclosure);
 *   • nobody runs it (`agent_not_running`): the mark, why when the pod knows
 *     (its wake refusal), and for the owner ONE filled act: its wake fix
 *     (its computer's page) when that is why, else "Hand to another agent"
 *     over the agents that take the person's work AND this session's
 *     (`agentUsers.roster` `allowedWork` ∋ `sessionWorkProtocol`, read only
 *     in this state): `focusSessions.attachAgent` with `removeAgentId`, one
 *     act that puts the new agent on and takes the one nobody runs off,
 *     after the pod's own refusal (`wrong_work` included);
 *   • nothing to tell: OMITTED. A failed holder read says so, with a retry.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  addToast,
} from "@heroui/react";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  resolveAgentWakeRefusalFix,
  resolveAgentWakeRefusalLabel,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import type { UnitTone } from "@synap-core/types/units";
import type { WorkProtocol } from "@synap-core/types/agents";
import { trpc } from "../../../../lib/trpc";
import { computerHref } from "../../../../lib/console-nav";
import {
  formatRelative,
  formatTimestamp,
  readableError,
} from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { SectionCard } from "../../../(admin)/components/section-card";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { toneFillClass, toneTextClass } from "../../tone";
import { objectPage } from "../content/markdown-model";
import {
  handOffCandidates,
  handOverInput,
  notRunningActs,
  sessionRunView,
  type HolderSectionLike,
  type NotRunningAct,
  type RunAgent,
  type RunComputer,
} from "../agent-runs";
import { objectViewsT } from "./copy";

const DOOR =
  "rounded-sm text-foreground/85 underline decoration-foreground/25 underline-offset-2 hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export function SessionRunSection({
  sessionId,
  work,
  holder,
  owner,
  onRetry,
}: {
  sessionId: string;
  /** Its work protocol (`sessionWorkProtocol`): who else may take it. */
  work: WorkProtocol;
  holder: HolderSectionLike | null | undefined;
  /** The owner acts; a member reads (decision C). */
  owner: boolean;
  onRetry: () => void;
}) {
  const t = objectViewsT();
  const view = sessionRunView(holder);
  switch (view.kind) {
    case "none":
      return null;
    case "failed":
      return (
        <SectionCard variant="flat" title={t("run.title")}>
          <ResourceRowError message={t("run.failed")} onRetry={onRetry} />
        </SectionCard>
      );
    case "live":
      return (
        <SectionCard variant="flat" title={t("run.title")}>
          <p
            className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-foreground/80"
            data-run="live"
          >
            <RunMark tone={view.tone} label={view.label} />
            <Sep />
            <Where agent={view.agent} computer={view.computer} />
            {view.since && (
              <>
                <Sep />
                <time dateTime={view.since} title={formatTimestamp(view.since)}>
                  {t("run.since", { time: formatTimestamp(view.since) })}
                </time>
              </>
            )}
          </p>
        </SectionCard>
      );
    case "ended":
      return (
        <details className="text-[12.5px] text-foreground/65" data-run="ended">
          <summary className="cursor-pointer select-none rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
            {t("run.ended", {
              time: formatRelative(view.endedAt, { empty: "" }),
            })}
          </summary>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-3">
            <Where agent={view.agent} computer={view.computer} />
            <Sep />
            {view.verdict || view.exitCode ? (
              <>
                {view.verdict && (
                  <span>{t("run.verdict", { verdict: view.verdict })}</span>
                )}
                {view.verdict && view.exitCode && <Sep />}
                {view.exitCode && (
                  <span>{t("run.exitCode", { code: view.exitCode })}</span>
                )}
              </>
            ) : (
              <span>{t("run.saidNothing")}</span>
            )}
          </p>
        </details>
      );
    case "not_running":
      return (
        <SectionCard variant="flat" title={t("run.title")}>
          <div className="flex flex-col gap-2" data-run="not-running">
            <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-foreground/80">
              <RunMark tone={view.tone} label={view.label} />
              <Sep />
              <Where agent={view.agent} computer={view.computer} />
            </p>
            {owner ? (
              <NotRunningActs
                sessionId={sessionId}
                work={work}
                agent={view.agent}
              />
            ) : (
              <p className="text-[12.5px] text-foreground/65">
                {t("run.nobody")}
              </p>
            )}
          </div>
        </SectionCard>
      );
  }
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

/**
 * What the owner can do about a session nobody runs: why (the wake refusal,
 * when the roster names one), then ONE filled act and at most one other.
 */
function NotRunningActs({
  sessionId,
  work,
  agent,
}: {
  sessionId: string;
  work: WorkProtocol;
  agent: RunAgent;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const roster = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const attach = trpc.focusSessions.attachAgent.useMutation({
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: t("run.handOffFailed"),
        description: readableError(err.message) ?? t("run.handOffFailedHint"),
        color: "danger",
      });
    },
  });
  if (roster.isLoading) return null;
  if (roster.isError || !roster.data) {
    return (
      <ResourceRowError
        message={t("run.rosterFailed")}
        onRetry={() => void roster.refetch()}
      />
    );
  }
  const own = roster.data.agents.find((a) => a.agentUserId === agent.id);
  const candidates = handOffCandidates(roster.data.agents, agent.id, work);
  const why = own?.wake.state === "cant_wake" ? own.wake.why : null;
  const fixHref =
    why && own?.computer?.agentUserId
      ? computerHref(own.computer.agentUserId)
      : null;
  const acts = notRunningActs({
    wake: own?.wake ?? null,
    fixHref,
    candidates: candidates.length,
  });
  const fix = resolveAgentWakeRefusalFix(why);
  const act = (kind: NotRunningAct, filled: boolean) =>
    kind === "fix_wake" ? (
      <Button
        key={kind}
        as={Link}
        href={fixHref ?? ""}
        size="sm"
        radius="md"
        color={filled ? "primary" : "default"}
        variant={filled ? "solid" : "flat"}
      >
        {t("run.fixWake")}
      </Button>
    ) : (
      <Dropdown key={kind}>
        <DropdownTrigger>
          <Button
            size="sm"
            radius="md"
            color={filled ? "primary" : "default"}
            variant={filled ? "solid" : "flat"}
            isLoading={attach.isPending}
          >
            {t("run.handOff")}
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("run.handOff")}
          items={candidates}
          onAction={(key) => {
            const to = candidates.find((a) => a.agentUserId === String(key));
            if (!to) return;
            attach.mutate(handOverInput(sessionId, to.agentUserId, agent.id), {
              onSuccess: async () => {
                addToast({
                  title: t("run.handedTo", {
                    agent: to.name ?? resolveObjectNoun("agent"),
                  }),
                  color: "default",
                });
                await utils.focusSessions.get.invalidate({ id: sessionId });
              },
            });
          }}
        >
          {(a) => (
            <DropdownItem key={a.agentUserId} description={a.computer?.name}>
              {a.name ?? resolveObjectNoun("agent")}
            </DropdownItem>
          )}
        </DropdownMenu>
      </Dropdown>
    );
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[12.5px] text-foreground/65">
        {why
          ? [resolveAgentWakeRefusalLabel(why), fix].filter(Boolean).join(". ")
          : t("run.nobody")}
      </p>
      {acts.primary && (
        <div className="flex flex-wrap items-center gap-2">
          {act(acts.primary, true)}
          {acts.secondary && act(acts.secondary, false)}
        </div>
      )}
    </div>
  );
}
