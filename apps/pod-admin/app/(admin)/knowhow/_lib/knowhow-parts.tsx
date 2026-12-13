"use client";

/**
 * Know-how's shared parts: ONE look per object on every Know-how screen
 * (founder, 10 Dec 2026, "one object, one look"). A skill, a rule and a
 * personality are each drawn by one row here, on the home, on their list and
 * wherever another Know-how page names them; a section is a capped card with
 * "Show all N" (`rules/ui-composition` §4).
 *
 * Marks name the exception only: Off, Draft and "Its skill is off" are the
 * row's one state mark (a pill); Must is a strength, an outlined word in its
 * second line beside the review date; "On" and "Guidance" are never drawn.
 */

import { Button } from "@heroui/react";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import { formatDate } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  HolderStack,
  type StackHolder,
} from "../../../_lib/access/holder-stack";
import { kindIcon } from "../../../_lib/object/kind-icon";
import { ListCard } from "../../components/list-page";
import { ResourceRow } from "../../components/resource-row";
import type { StatusKind } from "../../components/status-pill";
import { KNOWHOW_CATALOGS } from "./copy";
import {
  whereLabel,
  type KnowhowSkillRow,
  type KnowhowSpaceLike,
  type PersonalityLike,
} from "./knowhow-model";
import { isMust, ruleMarkOf, type RuleRow } from "../rules/_lib/rules-model";

/** Each object draws its registry mark, as its page header does (`kindIcon`). */
export const SkillIcon = kindIcon("instruction_skill");
export const RuleIcon = kindIcon("rule");
export const PersonalityIcon = kindIcon("personality");

/** How many rows a section of the home shows before "Show all". */
export const HOME_CAP = 4;

/** A Where key in this reader's words, from the spaces they can see. */
export function useWhereLabel(
  spaces: readonly KnowhowSpaceLike[] | undefined
): (key: string) => string {
  const t = useT(KNOWHOW_CATALOGS);
  return useMemo(() => {
    const byId = new Map((spaces ?? []).map((s) => [s.id, s.name]));
    const words = {
      everywhere: t("where.everywhere"),
      onlyYou: t("where.onlyYou"),
      aSpace: t("where.space"),
    };
    return (key: string) => whereLabel(key, (id) => byId.get(id), words);
  }, [spaces, t]);
}

function mark(kind: StatusKind, label: string) {
  return { kind, label };
}

/** One skill, as every Know-how list draws it. */
export function SkillLine({
  row,
  where,
  href,
}: {
  row: KnowhowSkillRow;
  where: string;
  href: string;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const router = useRouter();
  const reach =
    row.reach.how === "always" ? t("reach.always") : t("reach.fits");
  return (
    <div data-row-id={row.id} className="rounded-md transition-shadow">
      <ResourceRow
        Icon={SkillIcon}
        primary={row.name}
        secondary={[where, reach, row.reach.when].filter(Boolean).join(" · ")}
        status={row.on ? undefined : mark("stale", t("mark.off"))}
        onSelect={() => router.push(href)}
        wrap
      />
    </div>
  );
}

/**
 * A rule's strength when it is Must: a word in a quiet outlined chip, never a
 * status pill. A state (Off, Draft, its skill is off) is a pill with a dot;
 * a strength is not a state, so the two never look alike.
 */
export function MustChip() {
  const t = useT(KNOWHOW_CATALOGS);
  return (
    <span className="inline-flex shrink-0 items-center rounded px-1.5 text-[11px] font-semibold leading-[18px] text-foreground/80 ring-1 ring-inset ring-foreground/25">
      {t("mark.must")}
    </span>
  );
}

/** One rule, as every Know-how list draws it. */
export function RuleLine({
  rule,
  where,
  href,
  skillOff = false,
  actions,
}: {
  rule: RuleRow;
  where: string;
  href: string;
  /** It joins a skill that is off (`ruleSkillIsOff`). */
  skillOff?: boolean;
  /** A door of its own at the row's end (the automation it came with). */
  actions?: ReactNode;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const router = useRouter();
  const m = ruleMarkOf(rule, skillOff);
  const line = [
    where,
    rule.reviewBy
      ? t("mark.reviewBy", { date: formatDate(rule.reviewBy) })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div data-row-id={rule.id} className="rounded-md transition-shadow">
      <ResourceRow
        Icon={RuleIcon}
        primary={rule.name}
        secondary={
          isMust(rule) ? (
            <span className="inline-flex items-center gap-1.5">
              <MustChip />
              <span className="truncate">{line}</span>
            </span>
          ) : (
            line
          )
        }
        status={
          m === "off"
            ? mark("stale", t("mark.off"))
            : m === "draft"
              ? mark("unknown", t("mark.draft"))
              : m === "skill-off"
                ? mark("stale", t("mark.skillOff"))
                : undefined
        }
        onSelect={() => router.push(href)}
        actions={actions}
        wrap
      />
    </div>
  );
}

/** One personality, as every Know-how list draws it. */
export function PersonalityLine({
  personality,
  href,
  holders,
}: {
  personality: Pick<PersonalityLike, "id" | "name" | "description" | "scope">;
  /** Its page; null where the reader may not open it (a member). */
  href: string | null;
  /** The agents that hold it (`personalities.usedBy`), as the avatar stack. */
  holders?: readonly StackHolder[];
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const router = useRouter();
  return (
    <ResourceRow
      Icon={PersonalityIcon}
      primary={personality.name}
      secondary={[
        personality.description?.trim() || null,
        personality.scope === "person" ? t("personality.onlyYou") : null,
      ]
        .filter(Boolean)
        .join(" · ")}
      onSelect={href ? () => router.push(href) : undefined}
      actions={
        holders && holders.length > 0 ? (
          <HolderStack
            holders={holders}
            label={t("personality.marks.agents", { n: holders.length })}
          />
        ) : undefined
      }
      wrap
    />
  );
}

/**
 * Something off that stops know-how from reaching an agent: ONE warning band
 * with its cause and the one action that fixes it ("Read and turn on", which
 * opens the skill's page with its confirmation: its words are read whole
 * before it is turned on). Drawn on Skills (an off skill) and on a rule whose
 * skill is off, where the cause is the first thing on the page.
 */
export function OffBanner({
  lead,
  detail,
  href,
  primary = false,
}: {
  lead: ReactNode;
  detail?: string;
  /** The skill's page, with its confirmation open (`turnOnHref`). */
  href: string | null;
  /** The page's one primary action (the rule page), else a quieter button. */
  primary?: boolean;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-lg bg-status-stale/[0.08] px-3 py-2.5 ring-1 ring-inset ring-status-stale/30"
    >
      <AlertTriangle
        className="h-4 w-4 shrink-0 text-status-stale"
        strokeWidth={2}
        aria-hidden
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-[13px] text-foreground">{lead}</p>
        {detail && <p className="text-[12px] text-foreground/65">{detail}</p>}
      </div>
      {href && (
        <Button
          as={Link}
          href={href}
          size="sm"
          radius="md"
          color={primary ? "primary" : "default"}
          variant={primary ? "solid" : "flat"}
        >
          {t("readAndTurnOn")}
        </Button>
      )}
    </div>
  );
}

/**
 * An empty list the person can fill (INVITE, `rules/ui-composition` §2): what
 * is missing, why it is worth writing, and the one action that fills it.
 * Without an action it EXPLAINS (a personality is written elsewhere today).
 */
export function KnowhowEmpty({
  title,
  hint,
  action,
}: {
  title: string;
  hint: string;
  action?: ReactNode;
}) {
  return (
    <span className="flex flex-col items-center gap-2">
      <span className="text-[13px] font-medium text-foreground">{title}</span>
      <span>{hint}</span>
      {action}
    </span>
  );
}

/**
 * A capped section of the home: its title and count, the first rows, and
 * "Show all N" to its own page when there are more. A failed read says so
 * with Retry (never a count); an empty one says what fills it.
 */
export function KnowhowSection({
  title,
  total,
  partial = false,
  allHref,
  loading,
  isError,
  onRetry,
  errorMessage,
  empty,
  rowCount,
  children,
}: {
  title: string;
  /** How many in all; null while unknown (loading, failed). */
  total: number | null;
  /** The read stopped at its cap: the total is a floor ("500+"). */
  partial?: boolean;
  allHref: string;
  loading: boolean;
  isError: boolean;
  onRetry: () => void;
  errorMessage: string;
  empty: ReactNode;
  rowCount: number;
  children: ReactNode;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const more = total !== null && (partial || total > rowCount);
  return (
    <ListCard
      title={title}
      count={loading || isError || partial ? null : total}
      loading={loading}
      isError={isError}
      onRetry={onRetry}
      errorMessage={errorMessage}
      rowCount={rowCount}
      emptyMessage={empty}
      skeletonRows={3}
      actions={
        more ? (
          <Button
            as={Link}
            href={allHref}
            size="sm"
            variant="light"
            radius="md"
            className="text-primary"
          >
            {t("showAll", { n: partial ? `${total}+` : total })}
          </Button>
        ) : undefined
      }
    >
      <div className="-mx-2 divide-y divide-foreground/[0.05]">{children}</div>
    </ListCard>
  );
}
