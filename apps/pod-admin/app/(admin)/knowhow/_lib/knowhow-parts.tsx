"use client";

/**
 * Know-how's shared parts: ONE look per object on every Know-how screen
 * (founder, 10 Dec 2026, "one object, one look"). A skill, a rule and a
 * personality are each drawn by one row here, on the home, on their list and
 * wherever another Know-how page names them; a section is a capped card with
 * "Show all N" (`rules/ui-composition` §4).
 *
 * Marks name the exception only: Off and Draft are the row's one state mark,
 * a review date sits in its second line; "On" and "Guidance" are never drawn.
 */

import { Button } from "@heroui/react";
import { ListChecks, VenetianMask } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import { formatDate } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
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
import { ruleMarkOf, type RuleRow } from "../rules/_lib/rules-model";

/** A skill draws the registry's mark (its page header's, `kindIcon`). */
export const SkillIcon = kindIcon("skill");
/** A rule and a personality are not registry kinds yet: the nav's marks. */
export const RuleIcon = ListChecks;
export const PersonalityIcon = VenetianMask;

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

/** One rule, as every Know-how list draws it. */
export function RuleLine({
  rule,
  where,
  href,
  actions,
}: {
  rule: RuleRow;
  where: string;
  href: string;
  /** A door of its own at the row's end (the automation it came with). */
  actions?: ReactNode;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const router = useRouter();
  const m = ruleMarkOf(rule);
  return (
    <div data-row-id={rule.id} className="rounded-md transition-shadow">
      <ResourceRow
        Icon={RuleIcon}
        primary={rule.name}
        secondary={[
          where,
          rule.reviewBy
            ? t("mark.reviewBy", { date: formatDate(rule.reviewBy) })
            : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        status={
          m === "off"
            ? mark("stale", t("mark.off"))
            : m === "draft"
              ? mark("unknown", t("mark.draft"))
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
}: {
  personality: Pick<PersonalityLike, "id" | "name" | "description" | "scope">;
  /** Its page; null where the reader may not open it (a member). */
  href: string | null;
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
      wrap
    />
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
