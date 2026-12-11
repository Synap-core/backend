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
 * `documents` and `activates` links), and which of today's two forms it is:
 * plain words (a prose rule, its words are its body) or written by an agent
 * with what it runs (the rule loop). A Must strength and "Reaches now" come
 * later (phase 2): nothing about them is drawn.
 *
 * Doors follow the viewer (`useConsoleRole`; `member` outside the console):
 * a member's skill and rule open the receiver, an automation its receiver,
 * and an admin-only page (a personality, Exceptions) is no door for them.
 */

import { Button } from "@heroui/react";
import { ChevronRight, Zap } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { navHref, objectHrefFor } from "../../../../lib/console-nav";
import { formatDate, formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import type { Fact } from "../../../_lib/object/facts-grid";
import { ResourceRow } from "../../components/resource-row";
import { useConsoleRole } from "../../components/side-nav-role";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import { KNOWHOW_CATALOGS, knowhowT } from "./copy";
import {
  knowhowHref,
  livePersonalities,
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
import { PersonalityIcon, RuleLine, SkillIcon } from "./knowhow-parts";
import { rulesOf } from "../rules/_lib/rules-model";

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

/** A skill's facts: Where, Reaches an agent, Which agents (only when limited), Added. */
export function skillFacts(
  skill: KnowhowObjectSkill,
  spaces: readonly KnowhowSpaceLike[],
  addedLabel: string
): Fact[] {
  const t = knowhowT();
  const reach = skillReach(skill, spaces);
  const limited = (skill.agentTypes ?? []).filter(Boolean);
  return [
    { label: t("fact.where"), value: whereOf(skill, spaces) },
    {
      label: t("fact.reaches"),
      value: [
        reach.how === "always" ? t("reach.always") : t("reach.fits"),
        reach.when,
      ]
        .filter(Boolean)
        .join(" · "),
    },
    ...(limited.length > 0
      ? [
          {
            label: t("fact.agents"),
            value: limited.map((a) => humanizeToken(a)).join(", "),
          },
        ]
      : []),
    added(skill, addedLabel),
  ];
}

/** A rule's facts: Where, Review by (only when set), Added. */
export function ruleFacts(
  skill: KnowhowObjectSkill,
  spaces: readonly KnowhowSpaceLike[],
  addedLabel: string
): Fact[] {
  const t = knowhowT();
  const { reviewBy } = ruleFactsOf(skill.metadata);
  return [
    { label: t("fact.where"), value: whereOf(skill, spaces) },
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
  const router = useRouter();
  const skills = useAllSkills();
  const personalities = trpc.personalities.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const rules = rulesUsingSkill(
    rulesOf((skills.skills ?? []) as readonly KnowhowSkillSource[]),
    skillId
  );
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

  const parts: ReactNode[] = [];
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
            <ResourceRow
              key={p.id}
              Icon={PersonalityIcon}
              primary={p.name}
              secondary={p.description ?? undefined}
              // A personality's page is an admin page: a member reads it here.
              onSelect={
                role === "admin"
                  ? () => router.push(personalityHref(p.slug))
                  : undefined
              }
            />
          ))}
        </div>
      </RailSection>
    );
  }
  return parts.length > 0 ? (
    <div className="flex flex-col gap-5">{parts}</div>
  ) : null;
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

  return (
    <div className="flex flex-col gap-4">
      {(rule.data || wordsOnly) && (
        <p className="text-[12.5px] text-foreground/65">
          {wordsOnly || rule.data?.rule.form === "prose"
            ? t("rule.form.prose")
            : t("rule.form.loop")}
        </p>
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
              status={
                factOff
                  ? { kind: "stale", label: t("mark.skillOff") }
                  : undefined
              }
            />
          )}
          {factOff && (
            <p className="text-[12px] text-foreground/65">
              {t("rule.skillOffWhy")}
            </p>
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
      {role === "admin" && (
        <p className="flex flex-wrap items-center gap-1 text-[12px] text-foreground/65">
          {t("rule.exception")}
          <Link
            href={navHref("approvals")}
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
