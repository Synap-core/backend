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
 *  - Knows — its personalities first ("Default · Change", "Can also be",
 *    W5a #1848), then what reaches it (`knowhow.agentReach`, W5c #1847):
 *    each skill and rule with where it comes from and how it reaches.
 *  - May do — its role, its areas on the one scale (None / See / Change /
 *    Full, `AccessPanel`) and the exceptions holding its writes; a person's
 *    Synap AI with no role yet gets the role picker (`SynapAiConnect`).
 *  - Activity — what it is doing now (`AgentLiveRuns`, PR #1833) and its
 *    scorecard.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  addToast,
} from "@heroui/react";
import {
  BookOpen,
  Globe,
  LayoutGrid,
  Laptop,
  ListChecks,
  Plug,
  Sparkles,
  UserRound,
  VenetianMask,
  X,
} from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { AgentRunsOn } from "@synap-core/types/agents";
import {
  AI_READ_PROPOSE_ROLE_ID,
  type AccessAreaId,
  type GrantRole,
} from "@synap-core/types/grants";
import {
  humanizeToken,
  resolveAgentRunsOnLabel,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { navHref, navSection } from "../../../../lib/console-nav";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { personModelWords } from "../../../(admin)/intelligence/_lib/overrides-model";
import { KeyPermissionsModal } from "../../../(admin)/keys/_lib/key-permissions-modal";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { FilterChip, FilterRow } from "../../../(admin)/components/filter-chip";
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

/** One row of `knowhow.agentReach` (W5c #1847), the fields this tab reads. */
export interface ReachRowLike {
  id: string;
  kind: "skill" | "rule";
  name: string;
  from:
    | { kind: "pod" }
    | { kind: "space"; workspaceId: string }
    | { kind: "person"; userId: string };
  fromPersonality: { slug: string; name: string } | null;
  reaches: "always" | "when-it-fits" | "no";
  skipped?: "too-long" | "no-room";
  demoted?: true;
  notBecause?: "agent-type" | "no-ref";
  draft?: true;
  blockedBy?: "skill-off";
  factSkillId?: string;
  strength?: "guidance" | "must";
}

/**
 * The marks one row draws (polish rule 1: the exception, not the default).
 * A rule that always reaches says nothing about it; a skill says Always or
 * When it fits (both are information). Words only where they differ:
 * Doesn't reach (and why), Skipped, Draft, Must, Its skill is off.
 */
export function reachMarks(r: ReachRowLike): {
  reach: "always" | "when-it-fits" | null;
  exception:
    "not-type" | "not-ref" | "skipped-long" | "skipped-room" | "draft" | null;
  must: boolean;
  skillOff: boolean;
} {
  const exception =
    r.reaches === "no"
      ? r.notBecause === "no-ref"
        ? "not-ref"
        : "not-type"
      : r.skipped === "too-long"
        ? "skipped-long"
        : r.skipped === "no-room"
          ? "skipped-room"
          : r.draft
            ? "draft"
            : null;
  const reach =
    r.reaches === "no"
      ? null
      : r.demoted
        ? "when-it-fits"
        : r.kind === "rule" && r.reaches === "always"
          ? null
          : r.reaches;
  return {
    reach,
    exception,
    must: r.kind === "rule" && r.strength === "must",
    skillOff: r.blockedBy === "skill-off",
  };
}

/**
 * Knows (founder, 10–11 Dec 2026): its personalities first (W5a #1848),
 * then what reaches it, from the pod's one read (`knowhow.agentReach`, W5c
 * #1847): each skill and rule with where it comes from, how it reaches, a
 * rule's strength and the personality that loads it, each a door to its page.
 * Read in one space at a time (the Space chip); outside any space only the
 * pod's and its person's reach it. An agent that connects by itself is told
 * once that no rule is pushed to it. A failed read says so; a part the pod
 * could not read (`unavailable`) is said, never folded into "none".
 */
export function AgentKnowsTab({
  agentUserId,
  mayChangePersonalities,
  viewerId,
  synapAi = false,
}: {
  agentUserId: string;
  /** Only the agent's person changes them (`personalities.*ToAgent`). */
  mayChangePersonalities: boolean;
  viewerId: string | null;
  /** A person's Synap AI: its default is worn in chat. */
  synapAi?: boolean;
}) {
  const t = objectViewsT();
  const [space, setSpace] = useState<string | null>(null);
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const reach = trpc.knowhow.agentReach.useQuery(
    { agentUserId, ...(space ? { workspaceId: space } : {}) },
    { staleTime: 30_000, retry: false }
  );
  const spaceList: ReadonlyArray<{ id: string; name: string | null }> =
    spaces.data ?? [];
  const spaceName = (id: string) =>
    spaceList.find((s) => s.id === id)?.name ?? t("agent.knows.aSpace");
  // Where it comes from, said as the pod's read says it (`from`): a space's
  // own skill or rule is named by its space, never "Everywhere".
  const whereOf = (from: ReachRowLike["from"]): string =>
    from.kind === "pod"
      ? t("agent.knows.everywhere")
      : from.kind === "space"
        ? spaceName(from.workspaceId)
        : from.userId === viewerId
          ? t("agent.knows.onlyYou")
          : t("agent.knows.onlyItsPerson");
  const personalities = (
    <AgentPersonalities
      agentUserId={agentUserId}
      mayChange={mayChangePersonalities}
      synapAi={synapAi}
    />
  );
  if (reach.error?.data?.code === "NOT_FOUND") return personalities;
  const data = reach.data;
  const skills: ReachRowLike[] = data?.skills ?? [];
  const rules: ReachRowLike[] = data?.rules ?? [];
  return (
    <div className="flex flex-col gap-6">
      {personalities}
      {spaceList.length > 0 && (
        <FilterRow
          className=""
          filters={
            <FilterChip
              label={t("agent.knows.space")}
              allLabel={t("agent.knows.noSpace")}
              options={spaceList.map((s) => ({
                id: s.id,
                label: s.name ?? t("agent.knows.aSpace"),
              }))}
              value={space}
              onChange={setSpace}
            />
          }
        />
      )}
      {reach.isLoading ? (
        <ResourceRowSkeleton count={4} />
      ) : reach.isError || !data ? (
        <ResourceRowError
          message={t("agent.knows.failed")}
          onRetry={() => void reach.refetch()}
        />
      ) : (
        <>
          {data.agent.delivery === "connects" && (
            <p className="text-[12.5px] text-foreground/70">
              {t("agent.knows.connects")}
            </p>
          )}
          {data.unavailable.length > 0 && (
            <p className="text-[12.5px] text-status-stale">
              {t("agent.knows.partial")}
            </p>
          )}
          {skills.length === 0 && rules.length === 0 ? (
            <div className="flex flex-col items-start gap-2">
              <p className="text-[12.5px] text-foreground/65">
                {t("agent.knows.none")}
              </p>
              <TabDoor href={KNOWHOW_HREF} label={t("agent.knows.open")} />
            </div>
          ) : (
            <>
              <ReachList
                title={t("agent.knows.skills")}
                door={
                  <TabDoor
                    href={KNOWHOW_HREF}
                    label={t("agent.knows.skillsDoor")}
                  />
                }
                rows={skills}
                whereOf={whereOf}
                Icon={BookOpen}
              />
              <ReachList
                title={t("agent.knows.rules")}
                door={
                  <TabDoor
                    href={navHref("rules")}
                    label={t("agent.knows.rulesDoor")}
                  />
                }
                rows={rules}
                whereOf={whereOf}
                Icon={ListChecks}
              />
            </>
          )}
          {data.hiddenPersonal > 0 && (
            <p className="text-[12px] text-foreground/55">
              {t("agent.knows.hidden", { n: data.hiddenPersonal })}
            </p>
          )}
        </>
      )}
    </div>
  );
}

const QUIET_CHIP =
  "inline-flex h-5 items-center rounded-md px-1.5 text-[11.5px] ring-1 ring-inset";

function ReachList({
  title,
  door,
  rows,
  whereOf,
  Icon,
}: {
  title: string;
  door: ReactNode;
  rows: ReachRowLike[];
  whereOf: (from: ReachRowLike["from"]) => string;
  Icon: typeof BookOpen;
}) {
  const t = objectViewsT();
  const WhereIcon = {
    pod: Globe,
    space: LayoutGrid,
    person: UserRound,
  } as const;
  // An empty list beside a full one is omitted (its door stays on Know-how).
  if (rows.length === 0) return null;
  const exceptionWord = {
    "not-type": t("agent.knows.notType"),
    "not-ref": t("agent.knows.notRef"),
    "skipped-long": t("agent.knows.skippedLong"),
    "skipped-room": t("agent.knows.skippedRoom"),
    draft: t("agent.knows.draft"),
  } as const;
  return (
    <TabSection title={title} count={rows.length} door={door}>
      <ul className="flex flex-col divide-y divide-foreground/[0.05] rounded-lg ring-1 ring-inset ring-foreground/10">
        {rows.slice(0, KNOWS_SHOWN).map((r) => {
          const m = reachMarks(r);
          const href = objectPage("skill", r.id);
          const factHref =
            m.skillOff && r.factSkillId
              ? objectPage("skill", r.factSkillId)
              : null;
          return (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2.5 text-[12.5px]"
            >
              <Icon
                aria-hidden
                className="h-3.5 w-3.5 shrink-0 text-foreground/45"
              />
              {href ? (
                <Link
                  href={href}
                  className={`min-w-0 flex-1 truncate hover:underline ${m.exception?.startsWith("not") ? "text-foreground/50" : "text-foreground"}`}
                >
                  {r.name}
                </Link>
              ) : (
                <span className="min-w-0 flex-1 truncate">{r.name}</span>
              )}
              {m.must && (
                <span
                  className={`${QUIET_CHIP} text-foreground/80 ring-foreground/20`}
                >
                  {t("agent.knows.must")}
                </span>
              )}
              {m.skillOff &&
                (factHref ? (
                  <Link
                    href={factHref}
                    className={`${QUIET_CHIP} text-status-stale ring-status-stale/30 hover:underline`}
                  >
                    {t("agent.knows.skillOff")}
                  </Link>
                ) : (
                  <span
                    className={`${QUIET_CHIP} text-status-stale ring-status-stale/30`}
                  >
                    {t("agent.knows.skillOff")}
                  </span>
                ))}
              {m.exception && (
                <span className="text-[11.5px] text-status-stale">
                  {exceptionWord[m.exception]}
                </span>
              )}
              {r.fromPersonality && <PersonalityChip p={r.fromPersonality} />}
              <span
                className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-foreground/55"
                data-where={r.from.kind}
              >
                {(() => {
                  const W = WhereIcon[r.from.kind];
                  return <W aria-hidden className="h-3 w-3" />;
                })()}
                {whereOf(r.from)}
              </span>
              {m.reach && (
                <span className="shrink-0 text-[11.5px] text-foreground/55">
                  {m.reach === "always"
                    ? t("agent.knows.always")
                    : t("agent.knows.whenFits")}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > KNOWS_SHOWN && (
        <TabDoor
          href={KNOWHOW_HREF}
          label={t("agent.knows.showAll", { n: rows.length })}
        />
      )}
    </TabSection>
  );
}

// ─── Knows: its personalities (W5a, #1848) ──────────────────────────

/** A personality's page in Know-how (lane W4: `/knowhow/personalities/<slug>`). */
export function personalityHref(slug: string): string {
  return `${KNOWHOW_HREF}/personalities/${encodeURIComponent(slug)}`;
}

export interface PersonalityLike {
  slug: string;
  name: string;
}

/** A personality as a chip that opens its page in Know-how (its one home). */
export function PersonalityChip({
  p,
  onRemove,
  removeLabel,
}: {
  p: PersonalityLike;
  onRemove?: () => void;
  removeLabel?: string;
}) {
  return (
    <span className="inline-flex h-6 items-center rounded-md text-[12px] text-foreground/80 ring-1 ring-inset ring-foreground/12">
      <Link
        href={personalityHref(p.slug)}
        className="inline-flex h-full items-center gap-1 rounded-md px-2 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <VenetianMask aria-hidden className="h-3 w-3 text-foreground/50" />
        {p.name}
      </Link>
      {onRemove && (
        <button
          type="button"
          aria-label={removeLabel}
          onClick={onRemove}
          className="inline-flex h-full items-center rounded-r-md px-1.5 text-foreground/45 hover:bg-content2/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <X aria-hidden className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

/**
 * "Default · Change", then "Can also be" (founder, 10–11 Dec 2026): the
 * agent's default personality (`users.agent_role`) and the ones it can take
 * on, each a door to Know-how. Only its person changes them (the pod's own
 * rule, `personalities.setAgentDefault` / `addToAgent` / `removeFromAgent`);
 * anyone else reads them. Not readable for this viewer (NOT_FOUND): the
 * section is absent. A failed read says so, never "none". A personality
 * never changes what the agent may do.
 */
export function AgentPersonalities({
  agentUserId,
  mayChange,
  synapAi = false,
}: {
  agentUserId: string;
  mayChange: boolean;
  /** A person's Synap AI: its default is worn in chat, else by a playbook step. */
  synapAi?: boolean;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const read = trpc.personalities.forAgent.useQuery(
    { agentUserId },
    { staleTime: 30_000, retry: false }
  );
  // What it could take on: the person's own and the pod's (only its person
  // changes them, so the viewer's list IS the person's).
  const all = trpc.personalities.list.useQuery(undefined, {
    enabled: mayChange,
    staleTime: 60_000,
    retry: false,
  });
  const refresh = () => {
    void utils.personalities.forAgent.invalidate({ agentUserId });
    void utils.agentUsers.list.invalidate();
  };
  const onError = (err: { data?: { code?: string | null } | null }) => {
    redirectToLoginIfUnauthorized(err);
  };
  const setDefault = trpc.personalities.setAgentDefault.useMutation({
    onSuccess: refresh,
    onError,
  });
  const add = trpc.personalities.addToAgent.useMutation({
    onSuccess: refresh,
    onError,
  });
  const remove = trpc.personalities.removeFromAgent.useMutation({
    onSuccess: refresh,
    onError,
  });
  const failed = setDefault.error ?? add.error ?? remove.error;

  if (read.error?.data?.code === "NOT_FOUND") return null;
  if (read.isLoading)
    return (
      <TabSection title={t("agent.pers.title")}>
        <ResourceRowSkeleton count={2} />
      </TabSection>
    );
  if (read.isError || !read.data)
    return (
      <TabSection title={t("agent.pers.title")}>
        <ResourceRowError
          message={t("agent.pers.failed")}
          onRetry={() => void read.refetch()}
        />
      </TabSection>
    );
  const view = read.data;
  const held = new Set([
    ...(view.defaultSlug ? [view.defaultSlug] : []),
    ...view.available.map((p) => p.slug),
  ]);
  const choices: PersonalityLike[] = (all.data?.personalities ?? []).filter(
    (p) => !p.archived
  );
  const addable = choices.filter((p) => !held.has(p.slug));
  const pending = setDefault.isPending || add.isPending || remove.isPending;
  return (
    <TabSection title={t("agent.pers.title")}>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 rounded-lg px-3 py-3 ring-1 ring-inset ring-foreground/10">
        <dt className="text-[12px] text-foreground/65">
          {t("agent.pers.default")}
        </dt>
        <dd className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 flex-col items-start gap-1">
            {view.default ? (
              <PersonalityChip p={view.default} />
            ) : view.defaultSlug ? (
              // A value its person can no longer wear: shown as it is.
              <span className="text-[12px] text-status-stale">
                {t("agent.pers.unresolved", {
                  name: humanizeToken(view.defaultSlug),
                })}
              </span>
            ) : (
              <span className="text-[12px] text-foreground/55">
                {t("agent.pers.none")}
              </span>
            )}
            {/* When the default is worn (founder, 11 Dec 2026). */}
            <span
              className="text-[11.5px] text-foreground/55"
              data-default-line=""
            >
              {synapAi
                ? t("agent.pers.defaultLine.synapAi")
                : t("agent.pers.defaultLine.agent")}
            </span>
          </span>
          {mayChange && (
            <PersonalityMenu
              label={
                view.defaultSlug
                  ? t("agent.pers.change")
                  : t("agent.pers.choose")
              }
              items={[
                ...choices.filter((p) => p.slug !== view.defaultSlug),
                ...(view.defaultSlug
                  ? [{ slug: "", name: t("agent.pers.noDefault") }]
                  : []),
              ]}
              pending={pending || all.isLoading}
              onPick={(slug) =>
                setDefault.mutate({ agentUserId, slug: slug || null })
              }
            />
          )}
        </dd>
        {(view.available.length > 0 || (mayChange && addable.length > 0)) && (
          <>
            <dt className="text-[12px] text-foreground/65">
              {t("agent.pers.canAlso")}
            </dt>
            <dd className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-center gap-1.5">
                {view.available.map((p) => (
                  <PersonalityChip
                    key={p.slug}
                    p={p}
                    onRemove={
                      mayChange
                        ? () => remove.mutate({ agentUserId, slug: p.slug })
                        : undefined
                    }
                    removeLabel={t("agent.pers.remove", { name: p.name })}
                  />
                ))}
              </span>
              {mayChange && addable.length > 0 && (
                <PersonalityMenu
                  label={t("agent.pers.add")}
                  items={addable}
                  pending={pending}
                  onPick={(slug) => add.mutate({ agentUserId, slug })}
                />
              )}
            </dd>
          </>
        )}
      </dl>
      {failed && (
        <WriteRefusal
          focus
          title={t("agent.pers.writeFailed")}
          detail={writeRefusalDetail(failed)}
        />
      )}
    </TabSection>
  );
}

/** One button that opens the personalities to pick from (§12: one door). */
function PersonalityMenu({
  label,
  items,
  pending,
  onPick,
}: {
  label: string;
  items: PersonalityLike[];
  pending: boolean;
  onPick: (slug: string) => void;
}) {
  const t = objectViewsT();
  return (
    <Dropdown placement="bottom-end">
      <DropdownTrigger>
        <Button size="sm" radius="md" variant="flat" isLoading={pending}>
          {label}
        </Button>
      </DropdownTrigger>
      <DropdownMenu
        aria-label={t("agent.pers.menu")}
        items={items}
        onAction={(key) => onPick(String(key))}
      >
        {(item) => <DropdownItem key={item.slug}>{item.name}</DropdownItem>}
      </DropdownMenu>
    </Dropdown>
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
