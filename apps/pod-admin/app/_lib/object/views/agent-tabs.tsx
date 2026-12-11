"use client";

/**
 * The agent page's four tabs (founder, 10–11 Dec 2026): Runs on · Knows ·
 * May do · Activity. Each tab draws what exists and opens the object's home
 * for the rest (polish rule 5): the model is set in AI providers, the role
 * and its exceptions in Permissions, skills and rules in Know-how.
 *
 *  - Runs on — how it runs (`resolveAgentRunsOn`), as one line, and the one
 *    door to change it; the model in words for the pod's own AI (the
 *    person's model, else the pod default, `personModelWords`); its facts,
 *    its computer (and moving it), its duty, and its keys' acts.
 *  - Knows — the skills and rules in this pod, each a door to its page
 *    (phase 1: no read yet says which reach THIS agent, so the section says
 *    "In this pod", never "it knows"). Personalities join in phase 2.
 *  - May do — its role, its areas on the one scale (None / See / Change /
 *    Full, `AccessPanel`) and the exceptions holding its writes; a person's
 *    Synap AI with no role yet gets the role picker (`SynapAiConnect`).
 *  - Activity — what it is doing now (`AgentLiveRuns`, PR #1833) and its
 *    scorecard.
 */

import { Button, addToast } from "@heroui/react";
import { BookOpen, Laptop, ListChecks, Plug, Sparkles } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { AgentRunsOn } from "@synap-core/types/agents";
import {
  AI_READ_PROPOSE_ROLE_ID,
  type AccessAreaId,
  type GrantRole,
} from "@synap-core/types/grants";
import { resolveAgentRunsOnLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { navHref, navSection } from "../../../../lib/console-nav";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { personModelWords } from "../../../(admin)/intelligence/_lib/overrides-model";
import { KeyPermissionsModal } from "../../../(admin)/keys/_lib/key-permissions-modal";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { useSetKeyGrants } from "../../presence/use-sensitive-actions";
import { WriteRefusal, writeRefusalDetail } from "../../receipt/write-refusal";
import { objectPage } from "../content/markdown-model";
import { objectViewsT } from "./copy";
import { useT } from "../../../../lib/i18n/locale-provider";
import { builtInRoles, roleLine, roleName } from "../../access/roles";
import { ROLES_CATALOGS } from "../../access/roles-copy";
import { ACCESS_CATALOGS } from "../../access/copy";
import { andList, areaWord } from "../../access/access-view";

/** A titled block of a tab. */
export function TabSection({
  title,
  count,
  door,
  children,
}: {
  title: string;
  count?: number | null;
  /** The one door to this section's home, right of the title. */
  door?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-baseline gap-1.5 text-[12px] font-medium text-foreground">
          {title}
          {count ? (
            <span className="tabular text-[11.5px] text-foreground/45">
              {count}
            </span>
          ) : null}
        </h3>
        {door}
      </div>
      {children}
    </section>
  );
}

const DOOR =
  "inline-flex min-h-6 items-center text-[12.5px] font-medium text-primary underline-offset-2 hover:underline";

/** A section's door to the object's home (Know-how, Permissions, AI providers). */
export function TabDoor({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className={DOOR}>
      {label}
    </Link>
  );
}

// ─── Runs on ────────────────────────────────────────────────────────

const RUNS_ON_ICON = {
  managed: Sparkles,
  computer: Laptop,
  self: Plug,
} as const;

/**
 * How it runs, as the current choice and its one door (ui-composition §12):
 * the way's glyph and name, one line under it, and the door on the right.
 */
export function RunsOnChoice({
  runsOn,
  line,
  door,
}: {
  runsOn: AgentRunsOn;
  /** The line under the way's name (the model, for the pod's own AI). */
  line?: ReactNode;
  door?: ReactNode;
}) {
  const t = objectViewsT();
  const Icon = RUNS_ON_ICON[runsOn];
  return (
    <div className="flex items-center gap-3 rounded-lg px-3 py-3 ring-1 ring-inset ring-foreground/10">
      <span
        aria-hidden
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-content3 text-foreground/80"
      >
        <Icon className="h-4 w-4" strokeWidth={1.75} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-[13px] font-medium text-foreground">
          {resolveAgentRunsOnLabel(runsOn)}
        </span>
        <span className="text-[12px] text-foreground/65">
          {line ?? t(`agent.runsOn.line.${runsOn}`)}
        </span>
      </div>
      {door}
    </div>
  );
}

/**
 * The model the pod's own AI runs on for `ownerId`, in words: their own
 * choice, else the pod default (said so). Read from AI providers' own reads
 * (`agentConfigs.modelOverrides`, `aiProviders.selectable`), which pod
 * admins may make: a member's `/open` page draws the way's line instead.
 */
export function ManagedModelLine({
  ownerId,
  viewerIsPodAdmin,
}: {
  ownerId: string | null;
  viewerIsPodAdmin: boolean;
}) {
  const t = objectViewsT();
  const overrides = trpc.agentConfigs.modelOverrides.useQuery(undefined, {
    enabled: viewerIsPodAdmin,
    staleTime: 30_000,
    retry: false,
  });
  const models = trpc.aiProviders.selectable.useQuery(undefined, {
    enabled: viewerIsPodAdmin,
    staleTime: 30_000,
    retry: false,
  });
  if (!viewerIsPodAdmin) return <>{t("agent.runsOn.line.managed")}</>;
  if (overrides.isLoading || models.isLoading)
    return (
      <span className="inline-block h-3 w-40 rounded bg-foreground/[0.06] shimmer-pulse" />
    );
  if (overrides.isError || models.isError || !models.data)
    return (
      <span className="text-status-down">{t("agent.runsOn.modelFailed")}</span>
    );
  const words = personModelWords(ownerId, overrides.data, models.data);
  if (!words) return <>{t("agent.runsOn.line.managed")}</>;
  return (
    <>
      {words.own
        ? t("agent.runsOn.model", { model: words.text })
        : t("agent.runsOn.modelDefault", { model: words.text })}
    </>
  );
}

// ─── Knows ──────────────────────────────────────────────────────────

/** Know-how, the section (its page lists skills, rules and personalities). */
const KNOWHOW_HREF = navSection("knowhow").href;

/** How many skills or rules the tab lists before the door to Know-how. */
const KNOWS_SHOWN = 8;

interface KnowRow {
  id: string;
  name: string;
}

/**
 * Knows, phase 1: the instruction skills and the rules of this pod the
 * viewer can see, each a door to its page, capped, with one door to
 * Know-how. Two reads, each failing on its own; both empty is one EXPLAIN
 * with the door where they are written. The personality section is drawn
 * only once personalities land (phase 2): no empty shell.
 */
export function AgentKnowsTab() {
  const t = objectViewsT();
  const skills = trpc.skills.list.useQuery(
    { kind: "instruction", allSpaces: true, status: "active", limit: 50 },
    { staleTime: 60_000, retry: false }
  );
  const rules = trpc.skills.listRules.useQuery(
    { limit: 50 },
    { staleTime: 60_000, retry: false }
  );
  // A prose rule is an instruction skill too: it is listed once, as a rule.
  const skillList: ReadonlyArray<{
    id: string;
    name: string;
    category?: string | null;
  }> = skills.data?.skills ?? [];
  const skillRows: KnowRow[] = skillList
    .filter((s) => s.category !== "rule")
    .map((s) => ({ id: s.id, name: s.name }));
  const ruleList: ReadonlyArray<{ id: string; name: string }> =
    rules.data?.rules ?? [];
  const ruleRows: KnowRow[] = ruleList.map((r) => ({
    id: r.id,
    name: r.name,
  }));
  const bothEmpty =
    skills.isSuccess &&
    rules.isSuccess &&
    skillRows.length === 0 &&
    ruleRows.length === 0;
  if (bothEmpty)
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-[12.5px] text-foreground/65">
          {t("agent.knows.none")}
        </p>
        <TabDoor href={KNOWHOW_HREF} label={t("agent.knows.open")} />
      </div>
    );
  return (
    <div className="flex flex-col gap-6">
      <KnowList
        title={t("agent.knows.skills")}
        door={
          <TabDoor href={KNOWHOW_HREF} label={t("agent.knows.skillsDoor")} />
        }
        read={skills}
        rows={skillRows}
        failed={t("agent.knows.skillsFailed")}
        Icon={BookOpen}
      />
      <KnowList
        title={t("agent.knows.rules")}
        door={
          <TabDoor href={navHref("rules")} label={t("agent.knows.rulesDoor")} />
        }
        read={rules}
        rows={ruleRows}
        failed={t("agent.knows.rulesFailed")}
        Icon={ListChecks}
      />
    </div>
  );
}

function KnowList({
  title,
  door,
  read,
  rows,
  failed,
  Icon,
}: {
  title: string;
  door: ReactNode;
  read: { isLoading: boolean; isError: boolean; refetch: () => unknown };
  rows: KnowRow[];
  failed: string;
  Icon: typeof BookOpen;
}) {
  const t = objectViewsT();
  // An empty list beside a full one is omitted (its door stays on Know-how).
  if (!read.isLoading && !read.isError && rows.length === 0) return null;
  return (
    <TabSection
      title={title}
      count={read.isLoading || read.isError ? null : rows.length}
      door={door}
    >
      {read.isLoading ? (
        <ResourceRowSkeleton count={3} />
      ) : read.isError ? (
        <ResourceRowError
          message={failed}
          onRetry={() => void read.refetch()}
        />
      ) : (
        <ul className="flex flex-col divide-y divide-foreground/[0.05] rounded-lg ring-1 ring-inset ring-foreground/10">
          {rows.slice(0, KNOWS_SHOWN).map((r) => {
            const href = objectPage("skill", r.id);
            const body = (
              <span className="flex min-w-0 items-center gap-2.5 px-3 py-2.5 text-[12.5px] text-foreground">
                <Icon
                  aria-hidden
                  className="h-3.5 w-3.5 shrink-0 text-foreground/45"
                />
                <span className="min-w-0 flex-1 truncate">{r.name}</span>
                <span className="shrink-0 text-[11.5px] text-foreground/50">
                  {t("agent.knows.where")}
                </span>
              </span>
            );
            return (
              <li key={r.id}>
                {href ? (
                  <Link
                    href={href}
                    className="block hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  >
                    {body}
                  </Link>
                ) : (
                  body
                )}
              </li>
            );
          })}
        </ul>
      )}
    </TabSection>
  );
}

// ─── May do: connecting a person's Synap AI ─────────────────────────

/**
 * The roles a Synap AI is connected with: Permissions' built-in roles in
 * their order (Standard first), but never Full access on a first connect
 * (Customise is the door to more).
 */
export function synapAiConnectRoles(): GrantRole[] {
  return builtInRoles().filter((r) => r.id !== "full-access");
}

/**
 * A person's Synap AI with no role yet (its key holds no grant: apps cannot
 * chat with it). The role picker with the AI default pre-selected (a
 * declared default, ui-composition §12), then Connect: the role's
 * permissions saved on its key (`apiKeys.setGrants`, with the proof of
 * presence). The raw editor is one step away, under Customise.
 */
export function SynapAiConnect({ keyId }: { keyId: string }) {
  const t = objectViewsT();
  // The roles' names and lines are Permissions' (lane W3): "Standard".
  const tr = useT(ROLES_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const words = {
    area: (id: AccessAreaId) => areaWord(ta, id),
    and: (items: string[]) => andList(ta, items),
  };
  const utils = trpc.useUtils();
  const roles = synapAiConnectRoles();
  // The declared default for an AI (Standard), never the first listed.
  const [picked, setPicked] = useState<string>(AI_READ_PROPOSE_ROLE_ID);
  const [customising, setCustomising] = useState(false);
  const refresh = () => {
    void utils.synapAi.status.invalidate();
    void utils.access.forHolder.invalidate({ kind: "key", id: keyId });
  };
  const connect = useSetKeyGrants({
    onSuccess: () => {
      refresh();
      const role = roles.find((r) => r.id === picked);
      addToast({
        title: t("agent.connect.done", {
          role: role ? roleName(tr, role) : "",
        }),
        color: "success",
      });
    },
    onError: (err) => {
      redirectToLoginIfUnauthorized(err);
    },
  });
  const role = roles.find((r) => r.id === picked) ?? null;
  return (
    <TabSection title={t("agent.connect.title")}>
      <p className="text-[12.5px] text-foreground/70">
        {t("agent.connect.lead")}
      </p>
      <div role="radiogroup" className="flex flex-col gap-2">
        {roles.map((r) => {
          const on = r.id === picked;
          return (
            <button
              key={r.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setPicked(r.id)}
              className={[
                "flex flex-col items-start gap-0.5 rounded-lg px-3 py-2.5 text-left ring-1 ring-inset transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                on
                  ? "bg-primary/[0.06] ring-primary/40"
                  : "ring-foreground/10 hover:bg-content2/50",
              ].join(" ")}
            >
              <span className="flex items-center gap-2 text-[13px] font-medium text-foreground">
                <span
                  aria-hidden
                  className={`h-3 w-3 rounded-full ring-1 ring-inset ${on ? "bg-primary ring-primary" : "ring-foreground/30"}`}
                />
                {roleName(tr, r)}
                {r.id === AI_READ_PROPOSE_ROLE_ID && (
                  <span className="rounded-md px-1.5 text-[11px] font-normal text-foreground/60 ring-1 ring-inset ring-foreground/12">
                    {t("agent.connect.default")}
                  </span>
                )}
              </span>
              <span className="pl-5 text-[12px] text-foreground/65">
                {roleLine(tr, r, words)}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          radius="md"
          color="primary"
          isDisabled={!role}
          isLoading={connect.isPending}
          onPress={() => {
            if (!role) return;
            connect.mutate({
              keyId,
              grants: [{ permissions: [...role.grant.permissions] }],
            });
          }}
        >
          {t("agent.connect.button")}
        </Button>
        <button
          type="button"
          onClick={() => setCustomising(true)}
          className={DOOR}
        >
          {t("agent.connect.customise")}
        </button>
      </div>
      {connect.error && (
        <WriteRefusal
          focus
          title={t("agent.connect.failed")}
          detail={writeRefusalDetail(connect.error)}
        />
      )}
      {customising && (
        <KeyPermissionsModal
          keyId={keyId}
          keyName={t("agent.synapAi.title")}
          confinedSpaceId={null}
          onClose={() => {
            setCustomising(false);
            refresh();
          }}
        />
      )}
    </TabSection>
  );
}
