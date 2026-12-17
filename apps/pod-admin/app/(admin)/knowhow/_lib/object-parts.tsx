"use client";

/**
 * What Know-how adds to a skill's and a rule's own page (`SkillObject`, the
 * one body `/knowhow/skills/<id>`, `/knowhow/rules/<id>` and the
 * `/open/skill/<id>` receiver draw). Never a second page: these are its
 * facts and sections, read and drawn here so the body stays one file.
 *
 * A SKILL (instruction): where it applies, how it reaches an agent ("Always"
 * / "When it fits", with its space's "when"), which agents when it is
 * limited to some (the default, every agent, draws nothing), then the rules
 * that join it and the personalities that load it (each omitted when none).
 *
 * A RULE: where it applies and its review date; then the skill it joins (a
 * door, marked Off when that skill is off) and the automations it runs
 * (doors to Engine), read from the pod's edges (`skills.getRule`: the
 * `documents` and `activates` links). Both of today's forms draw here: a
 * plain-words rule (prose: its words are its body, nothing linked) shows its
 * words alone; an agent-written one (the rule loop) adds what it joins and
 * runs, and why a draft cannot run. Its strength (Guidance / Must, an
 * admin's switch) and, for a Must, the door to make it an exception; a rule
 * whose skill is off says so first, with "Read and turn on".
 *
 * Doors follow the viewer (`useConsoleRole`; `member` outside the console):
 * a member's skill and rule open the receiver, an automation its receiver,
 * and an admin-only page (a personality, Exceptions) is no door for them.
 */

import { Button } from "@heroui/react";
import { ChevronRight, Zap } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import type { RuleStrength } from "@synap-core/types/skill-rule";
import { humanizeToken } from "@synap-core/types/vocabulary";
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
import { ResourceRow } from "../../components/resource-row";
import { SegmentedChoice } from "../../components/segmented-choice";
import { StatusPill } from "../../components/status-pill";
import { useConsoleRole } from "../../components/side-nav-role";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import { KNOWHOW_CATALOGS, knowhowT } from "./copy";
import {
  knowhowHref,
  livePersonalities,
  turnOnHref,
  personalitiesLoading,
  personalityHref,
  ruleFactsOf,
  rulesUsingSkill,
  skillReach,
  whereKeyOf,
  whereLabel,
  type KnowhowSkillSource,
  type KnowhowSpaceLike,
} from "./knowhow-model";
import { ChangeDoor } from "./edit-form";
import {
  OffBanner,
  PersonalityLine,
  RuleLine,
  SkillIcon,
} from "./knowhow-parts";
import {
  approvedByIdOf,
  ruleSkillIsOff,
  rulesOf,
} from "../rules/_lib/rules-model";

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
}

function withDoor(value: string, door: FactDoor | undefined): ReactNode {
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
        [
          reach.how === "always" ? t("reach.always") : t("reach.fits"),
          reach.when,
        ]
          .filter(Boolean)
          .join(" · "),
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

/** A rule's facts: Where, Review by (only when set), Added. */
export function ruleFacts(
  skill: KnowhowObjectSkill,
  spaces: readonly KnowhowSpaceLike[],
  addedLabel: string,
  doors?: FactDoors
): Fact[] {
  const t = knowhowT();
  const { reviewBy } = ruleFactsOf(skill.metadata);
  return [
    whereFact(skill, spaces, doors),
    ...(reviewBy
      ? [{ label: t("fact.reviewBy"), value: formatDate(reviewBy) }]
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
      <h2 className="text-[13px] font-medium text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function ReadFailed({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-[12px] text-status-down">
        {message}
      </p>
      <Button size="sm" variant="light" radius="md" onPress={onRetry}>
        {t("retry")}
      </Button>
    </div>
  );
}

/**
 * A skill's rail: the rules that join it and the personalities that load it.
 * Each section is omitted when it holds nothing (OMIT: nothing to fill here),
 * and says so with Retry when its read failed.
 */
export function SkillRail({
  skillId,
  slug,
}: {
  skillId: string;
  slug: string | null;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const skills = useAllSkills();
  const personalities = trpc.personalities.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const all = (skills.skills ?? []) as readonly KnowhowSkillSource[];
  const rules = rulesUsingSkill(rulesOf(all), skillId);
  const approvedById = approvedByIdOf(all);
  const loading = livePersonalities(
    personalitiesLoading(personalities.data?.personalities ?? [], slug)
  );
  const spaceName = (id: string) =>
    (spaces.data ?? []).find((s) => s.id === id)?.name;
  const words = {
    everywhere: t("where.everywhere"),
    onlyYou: t("where.onlyYou"),
    aSpace: t("where.space"),
  };

  // What drives the work first: who it reaches now, then what uses it.
  const parts: ReactNode[] = [<ReachesNow key="reaches" skillId={skillId} />];
  if (skills.isError) {
    parts.push(
      <RailSection key="rules" title={t("skill.rules")}>
        <ReadFailed message={t("skill.rulesFailed")} onRetry={skills.refetch} />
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
            />
          ))}
        </div>
      </RailSection>
    );
  }
  if (personalities.isError) {
    parts.push(
      <RailSection key="personalities" title={t("skill.personalities")}>
        <ReadFailed
          message={t("skill.personalitiesFailed")}
          onRetry={() => void personalities.refetch()}
        />
      </RailSection>
    );
  } else if (loading.length > 0) {
    parts.push(
      <RailSection key="personalities" title={t("skill.personalities")}>
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {loading.map((p) => (
            <PersonalityLine
              key={p.id}
              personality={p}
              // A personality's page is an admin page: a member reads it here.
              href={role === "admin" ? personalityHref(p.slug) : null}
            />
          ))}
        </div>
      </RailSection>
    );
  }
  return <div className="flex flex-col gap-5">{parts}</div>;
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
      <span className="text-[11.5px] text-foreground/65">{label}</span>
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
  const strength = rule.data?.rule.strength ?? null;
  // Exceptions' Add form, opened at once with this rule named as its reason
  // and its space preset (lane W3's address: `addFromAddress`).
  const exceptionHref = navHref("approvals", {
    ...(skill.workspaceId ? { space: skill.workspaceId } : {}),
    add: "1",
    fromRule: skill.id,
  });

  return (
    <div className="flex flex-col gap-4">
      {/* The cause first: a rule whose skill is off still reaches agents
          (its own words are pushed), but what it links does not. */}
      {factSkillId && factOff && (
        <OffBanner
          lead={t("rule.skillOffLead")}
          detail={t("rule.skillOffDetail", {
            name: fact.data?.skill.name ?? "",
          })}
          href={role === "admin" ? turnOnHref(role, factSkillId) : null}
          primary
        />
      )}
      {rule.data && strength && (
        <StrengthRow
          ruleId={skill.id}
          strength={strength}
          rule={rule.data.rule.rule}
          automationIds={live.map((b) => b.automationId)}
          editable={role === "admin"}
          onChanged={() => void rule.refetch()}
        />
      )}
      {strength === "must" && role === "admin" && (
        // A Must is words only (backend#1847): the pod stops it only as an
        // Exception, whose home is Permissions › Exceptions (its space).
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-foreground/[0.04] px-3 py-2.5">
          <p className="min-w-0 flex-1 text-[12.5px] text-foreground/80">
            {t("rule.mustWhy")}
          </p>
          <Button
            as={Link}
            href={exceptionHref}
            size="sm"
            variant="flat"
            radius="md"
          >
            {t("rule.turnIntoException")}
          </Button>
        </div>
      )}
      {facts.draft && (
        <p className="text-[12.5px] text-foreground/80">{t("rule.draftWhy")}</p>
      )}
      {failed && (
        <ReadFailed
          message={t("rule.failed")}
          onRetry={() => void rule.refetch()}
        />
      )}
      {factSkillId && (
        <div className="flex flex-col gap-1">
          {fact.isError ? (
            <ReadFailed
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
        <p className="flex flex-wrap items-center gap-1 text-[12px] text-foreground/65">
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

/**
 * A rule's strength (backend#1847): Guidance (the default) or Must. An admin
 * switches it through `skills.updateRule`, sending the rule back as the pod
 * read it (words, where, draft, what it joins and runs) with only the
 * strength changed: the door keeps everything it is sent, and a prose rule
 * takes exactly that strength-only edit. Anyone else reads the word.
 */
function StrengthRow({
  ruleId,
  strength,
  rule,
  automationIds,
  editable,
  onChanged,
}: {
  ruleId: string;
  strength: RuleStrength;
  rule: {
    intent: string;
    scope: {
      kind: "pod" | "workspace" | "user";
      workspaceId?: string;
      projectId?: string;
    };
    draft?: boolean;
    factSkillId?: string;
  };
  automationIds: readonly string[];
  editable: boolean;
  onChanged: () => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const utils = trpc.useUtils();
  const [note, setNote] = useState<string | null>(null);
  const update = trpc.skills.updateRule.useMutation({
    onSuccess: async (result) => {
      if (result.status === "updated") {
        setNote(null);
        onChanged();
        await utils.skills.list.invalidate();
      } else if (result.status === "proposed") setNote(t("strength.proposed"));
      else setNote(result.reason || t("strength.failed"));
    },
    onError: (err) =>
      setNote(readableError(err.message) ?? t("strength.failed")),
  });
  const choose = (next: RuleStrength) => {
    if (next === strength || update.isPending) return;
    update.mutate({
      id: ruleId,
      intent: rule.intent,
      scope: rule.scope,
      draft: rule.draft === true,
      ...(rule.factSkillId ? { factSkillId: rule.factSkillId } : {}),
      automationIds: [...automationIds],
      strength: next,
    });
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11.5px] text-foreground/65">
        {t("fact.strength")}
      </span>
      {editable ? (
        <SegmentedChoice
          radio
          ariaLabel={t("fact.strength")}
          active={strength}
          onSelect={choose}
          options={[
            { key: "guidance", label: t("strength.guidance") },
            { key: "must", label: t("strength.must") },
          ]}
        />
      ) : (
        <span className="text-[13px] text-foreground">
          {strength === "must" ? t("strength.must") : t("strength.guidance")}
        </span>
      )}
      {note && (
        <p role="status" className="text-[12px] text-foreground/65">
          {note}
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
}

/** Why an agent the object applies to does not get it now. */
export type NotReachedWhy = "notSent" | "tooLong" | "noRoom";

/**
 * Reaches now, split (PURE): the agents it REACHES (the count), how it
 * usually reaches them (said once, a row marked only when it differs), and
 * the agents it applies to but does not reach now, apart and uncounted: a
 * rule is not sent to an agent that connects by itself (it loads what it
 * asks for), and a rule the turn skips is too long or found no room.
 */
export function reachRail<A extends ReachAgentLike>(
  kind: "skill" | "rule",
  agents: readonly A[]
): {
  reached: A[];
  usual: "always" | "when-it-fits" | null;
  notReached: Array<{ agent: A; why: NotReachedWhy }>;
} {
  const reached: A[] = [];
  const notReached: Array<{ agent: A; why: NotReachedWhy }> = [];
  for (const a of agents) {
    if (kind === "rule" && a.delivery === "connects")
      notReached.push({ agent: a, why: "notSent" });
    else if (a.skipped === "too-long")
      notReached.push({ agent: a, why: "tooLong" });
    else if (a.skipped === "no-room")
      notReached.push({ agent: a, why: "noRoom" });
    else reached.push(a);
  }
  const always = reached.filter((a) => a.reaches === "always").length;
  const usual =
    reached.length === 0
      ? null
      : always * 2 >= reached.length
        ? "always"
        : "when-it-fits";
  return { reached, usual, notReached };
}

const NOT_REACHED_LABEL = {
  notSent: "mark.notPushed",
  tooLong: "mark.tooLong",
  noRoom: "mark.noRoom",
} as const;

/**
 * Which agents a skill or a rule reaches now (`knowhow.reachesNow`,
 * backend#1847), each a door to its agent and drawn with THE agent mark.
 * The count is the agents it reaches; how it reaches them is said once.
 * The agents it does not reach now are a quiet group apart, each with why.
 * A rule whose skill is off still reaches (its own words are pushed): its
 * page says so beside the skill, never here. A failed read says so with
 * Retry; an agent the read could not see is counted apart.
 */
export function ReachesNow({ skillId }: { skillId: string }) {
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const router = useRouter();
  const reach = trpc.knowhow.reachesNow.useQuery(
    { skillId },
    { staleTime: 30_000, retry: false }
  );
  if (reach.isLoading) return null;
  if (reach.isError)
    return (
      <RailSection title={t("reaches.title")}>
        <ReadFailed
          message={t("reaches.failed")}
          onRetry={() => void reach.refetch()}
        />
      </RailSection>
    );
  const data = reach.data;
  if (!data) return null;
  const { reached, usual, notReached } = reachRail(data.kind, data.agents);
  const reachWord = (r: "always" | "when-it-fits") =>
    r === "always" ? t("reaches.always") : t("reaches.fits");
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
        {usual && (
          <p className="text-[12px] text-foreground/65">{reachWord(usual)}</p>
        )}
        {reached.length === 0 ? (
          <p className="text-[12px] text-foreground/65">{t("reaches.none")}</p>
        ) : (
          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            {reached.map((a) =>
              // Marked only where it differs from how it usually reaches.
              row(a, a.reaches !== usual ? reachWord(a.reaches) : undefined)
            )}
          </div>
        )}
        {data.capped && (
          <p className="text-[12px] text-foreground/65">
            {t("reaches.capped")}
          </p>
        )}
        {data.unreadAgents > 0 && (
          <p className="text-[12px] text-foreground/65">
            {t("reaches.unread", { n: data.unreadAgents })}
          </p>
        )}
      </RailSection>
      {notReached.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-[12px] text-foreground/65">
            {t("reaches.notNow")}
          </h3>
          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            {notReached.map(({ agent, why }) =>
              row(
                agent,
                <StatusPill
                  kind={why === "notSent" ? "unknown" : "stale"}
                  label={t(NOT_REACHED_LABEL[why])}
                />
              )
            )}
          </div>
        </section>
      )}
    </div>
  );
}

/** A rule's rail: the agents it reaches now. */
export function RuleRail({ skillId }: { skillId: string }) {
  return (
    <div className="flex flex-col gap-5">
      <ReachesNow skillId={skillId} />
    </div>
  );
}
