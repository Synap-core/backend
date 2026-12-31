"use client";

/**
 * What Know-how adds to a skill's and a rule's own page (`SkillObject`, the
 * one body `/knowhow/skills/<id>`, `/knowhow/rules/<id>` and the
 * `/open/skill/<id>` receiver draw). Never a second page: these are its
 * facts and sections, read and drawn here so the body stays one file.
 *
 * A SKILL (instruction): where it applies, how it reaches an agent ("Every turn"
 * / "When it fits", with its space's "when"), which agents when it is
 * limited to some (the default, every agent, draws nothing), then the rules
 * that join it (omitted when none) and the personalities it is in.
 *
 * A RULE: where it applies, its strength and the date it stops; then the skill it joins (a
 * door, marked Off when that skill is off) and the automations it runs
 * (doors to Engine), read from the pod's edges (`skills.getRule`: the
 * `documents` and `activates` links). Both of today's forms draw here: a
 * plain-words rule (prose: its words are its body, nothing linked) shows its
 * words alone; an agent-written one (the rule loop) adds what it joins and
 * runs, and why a draft cannot run. Its rail ends with the personalities it is
 * in. On both, "Add" puts it in one more, for whoever may edit that one (the
 * pod's `mine`, as on a personality's page). For a Must, the door to have the pod
 * enforce it; a rule that ended says so first, with Renew; one whose skill is
 * off, with "Read and turn on".
 *
 * Doors follow the viewer (`useConsoleRole`; `member` outside the console):
 * a member's skill and rule open the receiver, an automation its receiver,
 * and an admin-only page (a personality, Exceptions) is no door for them.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { ChevronRight, Plus, Zap } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { readRuleStrength } from "@synap-core/types/skill-rule";
import {
  humanizeToken,
  resolveActionLabel,
} from "@synap-core/types/vocabulary";
import { agentHref, navHref, objectHrefFor } from "../../../../lib/console-nav";
import {
  formatDate,
  formatRelative,
  readableError,
} from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import type { Fact } from "../../../_lib/object/facts-grid";
import { AgentMark } from "../../../_lib/object/provenance-chips";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { StatusPill } from "../../components/status-pill";
import { useConsoleRole } from "../../components/side-nav-role";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import { KNOWHOW_CATALOGS, knowhowT } from "../../../_lib/knowhow/copy";
import {
  knowhowHref,
  livePersonalities,
  turnOnHref,
  personalitiesLoading,
  personalityHref,
  ruleFactsOf,
  rulesUsingSkill,
  deliveryOfRow,
  skillReach,
  whereKeyOf,
  whereLabel,
  type KnowhowSkillSource,
  type KnowhowSpaceLike,
} from "../../../_lib/knowhow/knowhow-model";
import { ChangeDoor } from "./edit-form";
import {
  personalityWithSkill,
  type EditablePersonality,
} from "./personality-model";
import {
  CappedRows,
  DeliveryMeter,
  OffBanner,
  PersonalityLine,
  RuleLine,
  SkillIcon,
} from "../../../_lib/knowhow/knowhow-parts";
import type { ReachSentBy } from "../../../_lib/knowhow/knowhow-model";
import { RenewRuleButton } from "../../../_lib/knowhow/renew-rule";
import {
  approvedByIdOf,
  ruleIsEnded,
  ruleSkillIsOff,
  rulesOf,
} from "../../../_lib/knowhow/rules-model";

/** The skill fields a Know-how page reads (`skills.get`'s row, structural). */
export type KnowhowObjectSkill = KnowhowSkillSource & {
  createdAt: string | Date;
};

function whereOf(
  skill: KnowhowObjectSkill,
  spaces: readonly KnowhowSpaceLike[]
): string {
  const t = knowhowT();
  return whereLabel(
    whereKeyOf(skill),
    (id) => spaces.find((s) => s.id === id)?.name,
    {
      everywhere: t("where.everywhere"),
      onlyYou: t("where.onlyYou"),
      aSpace: t("where.space"),
    }
  );
}

function added(skill: KnowhowObjectSkill, label: string): Fact {
  const at =
    typeof skill.createdAt === "string"
      ? skill.createdAt
      : skill.createdAt.toISOString();
  return { label, value: formatRelative(at, { empty: "—" }) };
}

/**
 * A fact's "Change" door (a pod admin's): the page's one edit form on that
 * field, or the page where the field is set (`href`: a space's own skill is
 * set in its space).
 */
export type FactDoor = (() => void) | { href: string };

/** The facts' "Change" doors; a fact with none is read only. */
export interface FactDoors {
  where?: FactDoor;
  reaches?: FactDoor;
  agents?: FactDoor;
  strength?: FactDoor;
  until?: FactDoor;
}

function withDoor(value: ReactNode, door: FactDoor | undefined): ReactNode {
  if (!door) return value;
  return typeof door === "function" ? (
    <ChangeDoor value={value} onPress={door} />
  ) : (
    <ChangeDoor value={value} href={door.href} />
  );
}

function whereFact(
  skill: KnowhowObjectSkill,
  spaces: readonly KnowhowSpaceLike[],
  doors: FactDoors | undefined
): Fact {
  const t = knowhowT();
  return {
    label: t("fact.where"),
    value: withDoor(whereOf(skill, spaces), doors?.where),
  };
}

/** A skill's facts: Where, Reaches an agent, Which agents, Added. */
export function skillFacts(
  skill: KnowhowObjectSkill,
  spaces: readonly KnowhowSpaceLike[],
  addedLabel: string,
  doors?: FactDoors
): Fact[] {
  const t = knowhowT();
  const reach = skillReach(skill, spaces);
  const limited = (skill.agentTypes ?? []).filter(Boolean);
  return [
    whereFact(skill, spaces, doors),
    {
      label: t("fact.reaches"),
      value: withDoor(
        <span className="inline-flex flex-wrap items-center gap-x-2">
          <DeliveryMeter
            delivery={deliveryOfRow({ on: skill.approved, reach })}
            withWord
          />
          {reach.when}
        </span>,
        doors?.reaches
      ),
    },
    {
      label: t("fact.agents"),
      value: withDoor(
        limited.length > 0
          ? limited.map((a) => humanizeToken(a)).join(", ")
          : t("agents.every"),
        doors?.agents
      ),
    },
    added(skill, addedLabel),
  ];
}

/** A rule's facts: Where, Strength, Until (only when set), Added. */
export function ruleFacts(
  skill: KnowhowObjectSkill,
  spaces: readonly KnowhowSpaceLike[],
  addedLabel: string,
  doors?: FactDoors
): Fact[] {
  const t = knowhowT();
  const { until } = ruleFactsOf(skill.metadata);
  return [
    whereFact(skill, spaces, doors),
    {
      label: t("fact.strength"),
      value: withDoor(
        readRuleStrength(skill.metadata) === "must"
          ? t("strength.must")
          : t("strength.guidance"),
        doors?.strength
      ),
    },
    ...(until
      ? [
          {
            label: t("fact.until"),
            value: withDoor(formatDate(until), doors?.until),
          },
        ]
      : []),
    added(skill, addedLabel),
  ];
}

function RailSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="type-caption font-medium text-foreground">{title}</h2>
      {children}
    </section>
  );
}

/**
 * A skill's rail: the rules that join it and the personalities that load it.
 * Each section is omitted when it holds nothing (OMIT: nothing to fill here),
 * and says so with Retry when its read failed.
 */
export function SkillRail({ skill }: { skill: KnowhowObjectSkill }) {
  const skillId = skill.id;
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const skills = useAllSkills({ includeExpired: true });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const all = (skills.skills ?? []) as readonly KnowhowSkillSource[];
  const rules = rulesUsingSkill(rulesOf(all), skillId);
  const approvedById = approvedByIdOf(all);
  const spaceName = (id: string) =>
    (spaces.data ?? []).find((s) => s.id === id)?.name;
  const words = {
    everywhere: t("where.everywhere"),
    onlyYou: t("where.onlyYou"),
    aSpace: t("where.space"),
  };

  // What drives the work first: who it reaches now, then what uses it.
  const parts: ReactNode[] = [
    <ReachesNow
      key="reaches"
      skillId={skillId}
      // The "Reaches an agent" fact says this once already.
      said={
        skillReach(skill, spaces.data ?? []).how === "every-turn"
          ? "always"
          : "when-it-fits"
      }
    />,
  ];
  if (skills.isError) {
    parts.push(
      <RailSection key="rules" title={t("skill.rules")}>
        <ResourceRowError
          compact
          message={t("skill.rulesFailed")}
          onRetry={skills.refetch}
        />
      </RailSection>
    );
  } else if (rules.length > 0) {
    parts.push(
      <RailSection key="rules" title={t("skill.rules")}>
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {rules.map((rule) => (
            <RuleLine
              key={rule.id}
              rule={rule}
              where={whereLabel(whereKeyOf(rule), spaceName, words)}
              href={knowhowHref(role, "rule", rule.id)}
              skillOff={ruleSkillIsOff(rule, approvedById)}
              renewable={role === "admin"}
            />
          ))}
        </div>
      </RailSection>
    );
  }
  parts.push(<InPersonalities key="personalities" skill={skill} />);
  return <div className="flex flex-col gap-5">{parts}</div>;
}

/**
 * The personalities a skill or rule is in, each a row (a door for an admin),
 * then "Add": pick one this viewer may edit (`mine`) that does not have it
 * yet. Nothing to show and nothing to add to draws nothing.
 */
function InPersonalities({ skill }: { skill: KnowhowObjectSkill }) {
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const personalities = trpc.personalities.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  if (personalities.isError)
    return (
      <RailSection title={t("object.inPersonalities")}>
        <ResourceRowError
          compact
          message={t("skill.personalitiesFailed")}
          onRetry={() => void personalities.refetch()}
        />
      </RailSection>
    );
  const live = livePersonalities(personalities.data?.personalities ?? []);
  const holding = personalitiesLoading(live, skill);
  const open = live.filter((p) => p.mine && !holding.includes(p));
  if (holding.length === 0 && open.length === 0) return null;
  return (
    <RailSection title={t("object.inPersonalities")}>
      {holding.length > 0 && (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {holding.map((p) => (
            <PersonalityLine
              key={p.id}
              personality={p}
              // A personality's page is an admin page: a member reads it here.
              href={role === "admin" ? personalityHref(p.slug) : null}
            />
          ))}
        </div>
      )}
      {open.length > 0 && <AddToPersonality skill={skill} choices={open} />}
    </RailSection>
  );
}

/** "Add": a menu of personalities; picking one writes it (`upsert`). */
function AddToPersonality({
  skill,
  choices,
}: {
  skill: KnowhowObjectSkill;
  choices: ReadonlyArray<EditablePersonality>;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const utils = trpc.useUtils();
  const [error, setError] = useState<string | null>(null);
  const save = trpc.personalities.upsert.useMutation({
    onSuccess: () =>
      Promise.all([
        utils.personalities.list.invalidate(),
        utils.personalities.get.invalidate(),
        utils.knowhow.overview.invalidate(),
        utils.knowhow.reachesNow.invalidate({ skillId: skill.id }),
      ]),
    onError: (err) =>
      setError(readableError(err.message) ?? t("personality.saveFailed")),
  });
  type Upsert = Parameters<typeof save.mutate>[0];
  const add = (slug: string) => {
    const personality = choices.find((p) => p.slug === slug);
    if (!personality) return;
    setError(null);
    save.mutate(personalityWithSkill(personality, skill) as Upsert);
  };
  return (
    <div className="flex flex-col items-start gap-1">
      <Dropdown placement="bottom-start">
        <DropdownTrigger>
          <Button
            size="sm"
            radius="md"
            variant="light"
            className="text-primary"
            startContent={<Plus className="h-3.5 w-3.5" aria-hidden />}
            aria-label={t("object.addToPersonality")}
            isLoading={save.isPending}
          >
            {resolveActionLabel("add")}
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("object.addToPersonality")}
          items={choices.map((p) => ({ key: p.slug, name: p.name }))}
          onAction={(key) => add(String(key))}
        >
          {(item) => <DropdownItem key={item.key}>{item.name}</DropdownItem>}
        </DropdownMenu>
      </Dropdown>
      {error && (
        <p role="alert" className="type-meta text-status-down">
          {error}
        </p>
      )}
    </div>
  );
}

/** One linked object of a rule, as a row that opens its own page. */
function LinkRow({
  Icon,
  label,
  primary,
  secondary,
  href,
  status,
}: {
  Icon: typeof SkillIcon;
  label: string;
  primary: string;
  secondary?: string;
  href: string | null;
  status?: { kind: "stale" | "unknown"; label: string };
}) {
  const router = useRouter();
  return (
    <div className="flex flex-col gap-0.5">
      <span className="type-meta text-foreground/65">{label}</span>
      <div className="-mx-2">
        <ResourceRow
          Icon={Icon}
          primary={primary}
          secondary={secondary}
          status={status}
          onSelect={href ? () => router.push(href) : undefined}
        />
      </div>
    </div>
  );
}

/**
 * A rule's body after its words: which form it is, why a draft cannot run,
 * the skill it joins and the automations it runs, and (for an admin) the
 * door to make the pod stop it instead (Exceptions). Read from the pod's
 * edges; a failed read says so with Retry, never "joins nothing".
 */
export function RuleBody({
  skill,
}: {
  skill: Pick<KnowhowObjectSkill, "id" | "workspaceId" | "metadata">;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const facts = ruleFactsOf(skill.metadata);
  const rule = trpc.skills.getRule.useQuery(
    {
      id: skill.id,
      ...(skill.workspaceId ? { workspaceId: skill.workspaceId } : {}),
    },
    { retry: false }
  );
  // A rule known only by its `rules/` slug (no `category: "rule"`) is not a
  // rule row to the pod's rule door: NOT_FOUND there means plain words with
  // nothing linked, never a failed read.
  const wordsOnly = rule.error?.data?.code === "NOT_FOUND";
  const failed = rule.isError && !wordsOnly;
  const factSkillId = rule.data?.rule.rule.factSkillId ?? null;
  const fact = trpc.skills.get.useQuery(
    { id: factSkillId ?? "", allSpaces: true },
    { enabled: Boolean(factSkillId), retry: false }
  );
  const behaviours = rule.data?.divergence.behaviours ?? [];
  const live = behaviours.filter((b) => b.status !== "missing");
  const automations = trpc.useQueries((q) =>
    live.map((b) => q.automations.get({ id: b.automationId }, { retry: false }))
  );
  const automationOf = new Map(
    live.map((b, i) => [b.automationId, automations[i]] as const)
  );
  const automationName = (id: string): string => {
    const read = automationOf.get(id);
    if (read?.isError) return t("rule.automationFailed");
    return read?.data?.name ?? "…";
  };
  const factOff = fact.data ? !fact.data.skill.approved : false;
  const strength = readRuleStrength(skill.metadata);
  const ended = ruleIsEnded(facts);
  // Exceptions' Add form, opened at once with this rule named as its reason
  // and its space preset (lane W3's address: `addFromAddress`).
  const exceptionHref = navHref("approvals", {
    ...(skill.workspaceId ? { space: skill.workspaceId } : {}),
    add: "1",
    fromRule: skill.id,
  });

  return (
    <div className="flex flex-col gap-4">
      {ended && facts.until && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg bg-status-stale/[0.08] px-3 py-2.5 ring-1 ring-inset ring-status-stale/30"
        >
          <p className="min-w-0 flex-1 type-caption text-foreground">
            {t("rule.ended", { date: formatDate(facts.until) })}
          </p>
          {role === "admin" && (
            <RenewRuleButton
              ruleId={skill.id}
              workspaceId={skill.workspaceId ?? null}
              primary
            />
          )}
        </div>
      )}
      {/* The cause first: a rule whose skill is off still reaches agents
          (its own words are pushed), but what it links does not. */}
      {factSkillId && factOff && (
        <OffBanner
          lead={t("rule.skillOffLead")}
          detail={t("rule.skillOffDetail", {
            name: fact.data?.skill.name ?? "",
          })}
          href={role === "admin" ? turnOnHref(role, factSkillId) : null}
          primary={!ended}
        />
      )}
      {strength === "must" && role === "admin" && (
        // A Must is words only (backend#1847): the pod stops it only as an
        // Exception, whose home is Permissions › Exceptions (its space).
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-foreground/[0.04] px-3 py-2.5">
          <p className="min-w-0 flex-1 type-meta text-foreground/80">
            {t("rule.mustWhy")}
          </p>
          <Button
            as={Link}
            href={exceptionHref}
            size="sm"
            variant="flat"
            radius="md"
          >
            {t("rule.enforce")}
          </Button>
        </div>
      )}
      {facts.draft && (
        <p className="type-meta text-foreground/80">{t("rule.draftWhy")}</p>
      )}
      {failed && (
        <ResourceRowError
          compact
          message={t("rule.failed")}
          onRetry={() => void rule.refetch()}
        />
      )}
      {factSkillId && (
        <div className="flex flex-col gap-1">
          {fact.isError ? (
            <ResourceRowError
              compact
              message={t("rule.failed")}
              onRetry={() => void fact.refetch()}
            />
          ) : (
            <LinkRow
              Icon={SkillIcon}
              label={t("rule.joins")}
              primary={fact.data?.skill.name ?? "…"}
              href={knowhowHref(role, "skill", factSkillId)}
              // The skill's own state, as the Skills list says it: the
              // cause is already the banner above and the title's mark.
              status={
                factOff ? { kind: "stale", label: t("mark.off") } : undefined
              }
            />
          )}
        </div>
      )}
      {behaviours.map((b) => (
        <LinkRow
          key={b.automationId}
          Icon={Zap}
          label={t("rule.runs")}
          primary={
            b.status === "missing"
              ? t("rule.automationGone")
              : automationName(b.automationId)
          }
          href={
            b.status === "missing"
              ? null
              : objectHrefFor(
                  role,
                  `${navHref("automations")}/${encodeURIComponent(b.automationId)}`,
                  "automation",
                  b.automationId
                )
          }
        />
      ))}
      {role === "admin" && strength !== "must" && (
        <p className="flex flex-wrap items-center gap-1 type-meta text-foreground/65">
          {t("rule.exception")}
          <Link
            href={exceptionHref}
            className="inline-flex items-center gap-0.5 rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("rule.exceptionDoor")}
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </p>
      )}
    </div>
  );
}

/** One agent on Reaches now, as `knowhow.reachesNow` answers it. */
export interface ReachAgentLike {
  agentUserId: string;
  name: string | null;
  synapAi?: true;
  delivery: "turn" | "connects";
  reaches: "always" | "when-it-fits";
  skipped?: "too-long" | "no-room";
  /** An agent that connects: the pod sends it the rule, and how. */
  sentBy?: ReachSentBy;
  lastSentAt?: string;
  editedSinceSent?: true;
  namedAtStart?: true;
}

/** How it gets to an agent, as the rail says it. */
export type ReachWay =
  "always" | "sent-prompt" | "sent-run" | "sent" | "when-it-fits" | "named";

const WAY_LABEL = {
  always: "reaches.always",
  "sent-prompt": "reaches.sentEveryPrompt",
  "sent-run": "reaches.sentEachRun",
  sent: "reaches.sentAtStart",
  "when-it-fits": "reaches.fits",
  named: "reaches.namedAtStart",
} as const;

export function reachWay(a: ReachAgentLike): ReachWay {
  if (a.sentBy === "prompt") return "sent-prompt";
  if (a.sentBy === "run") return "sent-run";
  return a.sentBy ? "sent" : a.namedAtStart ? "named" : a.reaches;
}

/** Why an agent the object applies to does not get it now. */
export type NotReachedWhy = "notSent" | "tooLong" | "noRoom";

/**
 * Reaches now, split (PURE): the agents it REACHES (the count), how it
 * usually reaches them (said once, a row marked only when it differs), and
 * the agents it applies to but does not reach now, apart and uncounted: a
 * rule skipped as too long or for lack of room, and a rule the pod does not
 * send to an agent that connects by itself (a draft, another agent type's).
 */
export function reachRail<A extends ReachAgentLike>(
  kind: "skill" | "rule",
  agents: readonly A[]
): {
  reached: A[];
  usual: ReachWay | null;
  notReached: Array<{ agent: A; why: NotReachedWhy }>;
} {
  const reached: A[] = [];
  const notReached: Array<{ agent: A; why: NotReachedWhy }> = [];
  for (const a of agents) {
    if (a.skipped === "too-long") notReached.push({ agent: a, why: "tooLong" });
    else if (a.skipped === "no-room")
      notReached.push({ agent: a, why: "noRoom" });
    else if (kind === "rule" && a.delivery === "connects" && !a.sentBy)
      notReached.push({ agent: a, why: "notSent" });
    else reached.push(a);
  }
  // The most common way; a tie goes to the first of this order.
  const count = (w: ReachWay) =>
    reached.filter((a) => reachWay(a) === w).length;
  const usual =
    reached.length === 0
      ? null
      : (Object.keys(WAY_LABEL) as ReachWay[]).reduce((best, w) =>
          count(w) > count(best) ? w : best
        );
  return { reached, usual, notReached };
}

const NOT_REACHED_LABEL = {
  notSent: "mark.notPushed",
  tooLong: "mark.tooLong",
  noRoom: "mark.noRoom",
} as const;

/** The agents each group of Reaches now shows before "Show all". */
const AGENTS_SHOWN = 8;

/**
 * Which agents a skill or a rule reaches now (`knowhow.reachesNow`,
 * backend#1847), each a door to its agent and drawn with THE agent mark.
 * The count is the agents it reaches; how it reaches them is said once.
 * The agents it does not reach now are a quiet group apart, each with why.
 * A rule whose skill is off still reaches (its own words are pushed): its
 * page says so beside the skill, never here. A failed read says so with
 * Retry; an agent the read could not see is counted apart.
 */
export function ReachesNow({
  skillId,
  said,
}: {
  skillId: string;
  /** How the page already says it reaches: not said a second time here. */
  said?: "always" | "when-it-fits";
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const router = useRouter();
  const reach = trpc.knowhow.reachesNow.useQuery(
    { skillId },
    { staleTime: 30_000, retry: false }
  );
  if (reach.isLoading)
    return (
      <RailSection title={t("reaches.title")}>
        <ResourceRowSkeleton count={2} />
      </RailSection>
    );
  if (reach.isError)
    return (
      <RailSection title={t("reaches.title")}>
        <ResourceRowError
          compact
          message={t("reaches.failed")}
          onRetry={() => void reach.refetch()}
        />
      </RailSection>
    );
  const data = reach.data;
  if (!data) return null;
  const { reached, usual, notReached } = reachRail(data.kind, data.agents);
  const reachWord = (w: ReachWay) => t(WAY_LABEL[w]);
  // Marked only where it differs from how it usually reaches; then, for an
  // agent the rule is sent to, whether it has today's words.
  const reachedLine = (a: ReachAgentLike) => {
    const way = reachWay(a);
    const parts = [
      way !== usual ? reachWord(way) : null,
      a.editedSinceSent
        ? t("reaches.editNotSent")
        : a.sentBy && a.lastSentAt
          ? t("reaches.lastSent", { when: formatRelative(a.lastSentAt) })
          : null,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(" · ") : undefined;
  };
  const row = (a: ReachAgentLike, secondary?: ReactNode) => {
    const name = a.name?.trim() || t("personality.unnamedAgent");
    return (
      <ResourceRow
        key={a.agentUserId}
        leading={<AgentMark name={name} size="sm" ai={Boolean(a.synapAi)} />}
        primary={name}
        secondary={secondary}
        onSelect={
          role === "admin"
            ? () => router.push(agentHref(a.agentUserId))
            : undefined
        }
      />
    );
  };
  return (
    <div className="flex flex-col gap-4">
      <RailSection
        title={`${t("reaches.title")} · ${t("reaches.count", { n: reached.length })}`}
      >
        {usual && usual !== said && (
          <p className="type-meta text-foreground/65">{reachWord(usual)}</p>
        )}
        {reached.length === 0 ? (
          <p className="type-meta text-foreground/65">{t("reaches.none")}</p>
        ) : (
          <CappedRows
            rows={reached}
            cap={AGENTS_SHOWN}
            render={(a) => row(a, reachedLine(a))}
          />
        )}
        {data.capped && (
          <p className="type-meta text-foreground/65">{t("reaches.capped")}</p>
        )}
        {data.unreadAgents > 0 && (
          <p className="type-meta text-foreground/65">
            {t("reaches.unread", { n: data.unreadAgents })}
          </p>
        )}
      </RailSection>
      {notReached.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="type-meta text-foreground/65">
            {t("reaches.notNow")}
          </h3>
          <CappedRows
            rows={notReached}
            cap={AGENTS_SHOWN}
            render={({ agent, why }) =>
              row(
                agent,
                <StatusPill
                  kind={why === "notSent" ? "unknown" : "stale"}
                  label={t(NOT_REACHED_LABEL[why])}
                />
              )
            }
          />
        </section>
      )}
    </div>
  );
}

/** A rule's rail: the agents it reaches now, then the personalities it is in. */
export function RuleRail({ skill }: { skill: KnowhowObjectSkill }) {
  return (
    <div className="flex flex-col gap-5">
      <ReachesNow skillId={skill.id} />
      <InPersonalities skill={skill} />
    </div>
  );
}
