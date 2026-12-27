"use client";

/**
 * Know-how's shared parts: ONE look per object on every Know-how screen
 * (founder, 10 Dec 2026, "one object, one look"). A skill, a rule and a
 * personality are each drawn by one row here, on the home, on their list and
 * wherever another Know-how page names them; a section is a capped card with
 * "Show all N" (`rules/ui-composition` §4).
 *
 * How an object is delivered is ONE mark, `DeliveryMeter`: three bars, its
 * word in the tooltip and for a screen reader.
 *
 * Marks name the exception only: Ended, Off, Draft and "Its skill is off" are
 * the row's one state mark (a pill); Must is a strength, an outlined word in
 * its second line beside the date it stops; "On" and "Guidance" are never
 * drawn. These rows live here so any surface naming know-how draws it alike.
 * A surface that reads them from one agent's side (its Knows tab) adds only
 * what it knows: `notes` on the line, a `status` of that agent's, a door.
 */

import { Button } from "@heroui/react";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useMemo, type ReactNode } from "react";
import { formatDate } from "../../../lib/format";
import { useT } from "../../../lib/i18n/locale-provider";
import { HolderStack, type StackHolder } from "../access/holder-stack";
import { kindIcon } from "../object/kind-icon";
import { ListCard } from "../../(admin)/components/list-page";
import { ResourceRow } from "../../(admin)/components/resource-row";
import type { StatusKind } from "../../(admin)/components/status-pill";
import { KNOWHOW_CATALOGS } from "./copy";
import { RenewRuleButton } from "./renew-rule";
import {
  whereLabel,
  type Delivery,
  type KnowhowSkillRow,
  type KnowhowSpaceLike,
  type PersonalityLike,
} from "./knowhow-model";
import { isMust, ruleDaysLeft, ruleMarkOf, type RuleRow } from "./rules-model";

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

/** What a surface adds to a row; a Know-how list adds nothing. */
interface RowExtras {
  /** More on the quiet line, after what the object says itself. */
  notes?: ReadonlyArray<string | null>;
  /** This reader's own exception; it wins over the object's state mark. */
  status?: { kind: StatusKind; label: string };
}

/** The meter's bars and word per delivery. Enforced: exceptions only. */
const METER = {
  "when-it-fits": { bars: 1, word: "reach.fits" },
  "every-turn": { bars: 2, word: "reach.always" },
  enforced: { bars: 3, word: "reach.enforced" },
  off: { bars: 0, word: "mark.off" },
  draft: { bars: 0, word: "mark.draft" },
  ended: { bars: 0, word: "mark.ended" },
} as const;

/**
 * How something reaches an agent: three small bars. Its word is the tooltip
 * and what a screen reader says; `withWord` also draws it (a group's header,
 * and a row whose meter is empty: Off, Draft, Ended).
 */
export function DeliveryMeter({
  delivery,
  withWord = false,
}: {
  delivery: Delivery | "enforced";
  withWord?: boolean;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const { bars, word } = METER[delivery];
  const label = t(word);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-delivery={delivery}
      className="inline-flex shrink-0 items-center gap-1.5 align-middle"
    >
      <span aria-hidden className="inline-flex gap-px">
        {[1, 2, 3].map((n) => (
          <span
            key={n}
            data-bar={n <= bars ? "on" : "off"}
            className={`h-2.5 w-[3px] rounded-sm ${n <= bars ? "bg-foreground/80" : "bg-foreground/20"}`}
          />
        ))}
      </span>
      {withWord && <span>{label}</span>}
    </span>
  );
}

/** Above this share of the per-turn room, the bar takes a colour and a word. */
const ROOM_WARN = 0.8;

/**
 * How full the per-turn room is (`knowhow.overview`'s `lenses[].roomUsed`): a
 * thin bar. Neutral until it is nearly full; its words are for a screen reader
 * and the tooltip.
 */
export function RoomBar({ used }: { used: number }) {
  const t = useT(KNOWHOW_CATALOGS);
  const n = Math.min(100, Math.round(used * 100));
  const high = used > ROOM_WARN;
  const words = t("room.full", { n });
  return (
    <span className="inline-flex shrink-0 items-center gap-2">
      {high && (
        <span className="type-meta text-status-stale">
          {t("room.almostFull")}
        </span>
      )}
      <span
        role="meter"
        aria-label={t("room.label")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={n}
        aria-valuetext={words}
        title={`${t("room.label")}: ${words}`}
        className="block h-1 w-24 overflow-hidden rounded-full bg-foreground/10"
      >
        <span
          aria-hidden
          className={`block h-full ${high ? "bg-status-stale" : "bg-foreground/40"}`}
          style={{ width: `${n}%` }}
        />
      </span>
    </span>
  );
}

/**
 * What the overview could not read, in one quiet line: an agent it failed to
 * read, or more agents than it walked. Absent when all was read.
 */
export function ReachGapLine({
  unread = 0,
  capped = false,
}: {
  unread?: number;
  capped?: boolean;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const words = [
    unread > 0 ? t("reaches.unread", { n: unread }) : null,
    capped ? t("reaches.capped") : null,
  ].filter(Boolean);
  if (words.length === 0) return null;
  return (
    <p className="px-1 pt-3 type-meta text-foreground/65">{words.join(" ")}</p>
  );
}

/** One skill, as every Know-how list draws it. */
export function SkillLine({
  row,
  where = null,
  href,
  notes = [],
  status,
  marks,
  actions,
}: RowExtras & {
  row: Pick<KnowhowSkillRow, "id" | "name"> & {
    /** Null: not said here (the group says it, or it does not reach). */
    delivery: Delivery | null;
    /** The "when" line, verbatim. */
    when: string | null;
  };
  /** Null: not said on this list. */
  where?: string | null;
  href: string | null;
  /** Read-only marks at the row's end (why it is in every turn). */
  marks?: ReactNode;
  /** A door of its own at the row's end. */
  actions?: ReactNode;
}) {
  const router = useRouter();
  const d = row.delivery;
  const line = [
    where,
    d && (
      <DeliveryMeter
        delivery={d}
        withWord={d !== "every-turn" && d !== "when-it-fits"}
      />
    ),
    row.when,
    ...notes,
  ].filter(Boolean);
  return (
    <div data-row-id={row.id} className="rounded-md transition-shadow">
      <ResourceRow
        Icon={SkillIcon}
        primary={row.name}
        secondary={
          line.length > 0
            ? line.map((part, i) => (
                <Fragment key={i}>
                  {i > 0 && " · "}
                  {part}
                </Fragment>
              ))
            : undefined
        }
        status={status}
        marks={marks}
        onSelect={href ? () => router.push(href) : undefined}
        actions={actions}
        wrap
      />
    </div>
  );
}

/** The words key of a skip: every turn leaves the words out. */
export const SKIP_WORD = {
  "too-long": "mark.tooLong",
  "no-room": "mark.noRoom",
} as const;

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
  renewable = false,
  actions,
  delivery,
  skipped = null,
  notes = [],
  status,
}: RowExtras & {
  rule: Pick<
    RuleRow,
    "id" | "name" | "workspaceId" | "approved" | "draft" | "until" | "strength"
  >;
  /** Null: not said here (the group says it). */
  where: string | null;
  href: string | null;
  /** The turns leave its words out (`knowhow.overview`). */
  skipped?: "too-long" | "no-room" | null;
  /** It joins a skill that is off (`ruleSkillIsOff`). */
  skillOff?: boolean;
  /** The viewer may renew it (a pod admin): an ended rule offers Renew. */
  renewable?: boolean;
  /** A door of its own at the row's end (the automation it came with). */
  actions?: ReactNode;
  /** How it reaches, where that differs from a rule's every turn. */
  delivery?: Delivery | null;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const router = useRouter();
  const m = ruleMarkOf(rule, skillOff);
  // A skip outranks "ends soon": it is not reaching anyone now.
  const skip = m === null || m === "ending" ? skipped : null;
  const ending = m === "ending" && !skip ? ruleDaysLeft(rule) : null;
  const words = [
    where,
    rule.until && ending === null
      ? t("mark.until", { date: formatDate(rule.until) })
      : null,
    ...notes,
  ]
    .filter(Boolean)
    .join(" · ");
  const line = delivery ? (
    <>
      <DeliveryMeter delivery={delivery} /> {words}
    </>
  ) : (
    words
  );
  const renew =
    m === "ended" && renewable ? (
      <RenewRuleButton ruleId={rule.id} workspaceId={rule.workspaceId} />
    ) : null;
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
          status ??
          (m === "ended"
            ? mark("stale", t("mark.ended"))
            : m === "off"
              ? mark("stale", t("mark.off"))
              : m === "draft"
                ? mark("unknown", t("mark.draft"))
                : m === "skill-off"
                  ? mark("stale", t("mark.skillOff"))
                  : skip
                    ? mark("stale", t(SKIP_WORD[skip]))
                    : ending !== null
                      ? mark("stale", t("mark.endsIn", { n: ending }))
                      : undefined)
        }
        onSelect={href ? () => router.push(href) : undefined}
        actions={
          renew || actions ? (
            <span className="flex items-center gap-1">
              {actions}
              {renew}
            </span>
          ) : undefined
        }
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
 * before it is turned on). Drawn on a rule whose
 * skill is off, where the cause is the first thing on the page.
 */
export function OffBanner({
  lead,
  detail,
  href = null,
  primary = false,
}: {
  lead: ReactNode;
  detail?: string;
  /** The skill's page, with its confirmation open (`turnOnHref`). */
  href?: string | null;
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
 * Without an action it EXPLAINS.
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
