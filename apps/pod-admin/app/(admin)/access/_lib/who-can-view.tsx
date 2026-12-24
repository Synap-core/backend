"use client";

/**
 * The inverse view, "Who can [Change] [Tasks]?" (design 4A), and the grid's
 * phone form (ui-rules: no table on a phone, the grid becomes a list of
 * holders with their summary).
 *
 * The question is ONE sentence with two value chips: the level and the area
 * or kind (values from the areas and the pod's kinds, never a hand list).
 * Rows are the holders that reach it, widest first, each a door to its page,
 * with where it holds and the source that gives it (a door).
 */

import {
  AppWindow,
  HardDrive,
  KeyRound,
  Laptop,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ACCESS_AREAS,
  MATRIX_HOLDER_ORDER,
  areaLevelLabel,
  type AccessMatrixHolder,
  type AreaLevel,
  type HolderKind,
} from "@synap-core/types/grants";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { FilterChip } from "../../components/list-page";
import { ResourceRow, ResourceRowEmpty } from "../../components/resource-row";
import { AgentMark, PersonAvatar } from "../../../_lib/object/provenance-chips";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import {
  areaWord,
  sourceHref,
  sourceLabel,
  stateChip,
  whereText,
} from "../../../_lib/access/access-view";
import { AccessLevelMark, alarmsOnFull } from "../../../_lib/access/level-mark";
import { WHO_CAN_CATALOGS } from "../../components/access-grid/copy";
import {
  ASK_PARAM,
  ASKED_LEVELS,
  LEVEL_PARAM,
  askValue,
  holderHref,
  kindWord,
  whoCanRows,
  type WhoCanAsk,
} from "../../components/access-grid/who-can-model";
import { SourceDoor } from "../../../_lib/access/source-door";

/** Holders that are things, not someone: their kind's glyph. */
const KIND_ICON: Record<Exclude<HolderKind, "agent" | "member">, LucideIcon> = {
  computer: Laptop,
  device: HardDrive,
  key: KeyRound,
  app: AppWindow,
};

/** A holder's face: an agent's mark, a person's avatar, else its kind. */
function HolderFace({ kind, name }: { kind: HolderKind; name: string }) {
  if (kind === "agent") return <AgentMark name={name} size="sm" />;
  if (kind === "member") return <PersonAvatar name={name} size="sm" />;
  const Icon = KIND_ICON[kind];
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center">
      <Icon aria-hidden className="h-4 w-4 text-foreground/40" />
    </span>
  );
}

export interface PodKind {
  readonly slug: string;
  readonly name: string | null;
}

export function WhoCanView({
  holders,
  question,
  kinds,
  spaceNames,
}: {
  holders: readonly AccessMatrixHolder[];
  question: { level: Exclude<AreaLevel, "none">; ask: WhoCanAsk };
  kinds: readonly PodKind[];
  spaceNames: Readonly<Record<string, string>>;
}) {
  const t = useT(WHO_CAN_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const rows = whoCanRows(holders, question);
  const kindLabel = (k: PodKind) =>
    k.name?.trim() ? k.name : resolveObjectNounPlural(k.slug, locale);
  const askOptions = [
    ...ACCESS_AREAS.map((a) => ({
      id: askValue({ kind: "area", area: a.id }),
      label: areaWord(ta, a.id),
    })),
    ...kinds.map((k) => ({
      id: askValue({ kind: "kind", slug: k.slug }),
      label: kindLabel(k),
    })),
  ];
  const levelWord = areaLevelLabel(question.level, locale);
  const askWord =
    question.ask.kind === "area"
      ? areaWord(ta, question.ask.area)
      : kindLabel(
          kinds.find(
            (k) => question.ask.kind === "kind" && k.slug === question.ask.slug
          ) ?? { slug: question.ask.slug, name: null }
        );
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-foreground">
        <span>{t("who.label")}</span>
        <FilterChip
          label={t("who.level")}
          allLabel={null}
          clearable={false}
          showCount={false}
          param={LEVEL_PARAM}
          value={question.level}
          defaultValue="change"
          options={ASKED_LEVELS.map((l) => ({
            id: l,
            label: areaLevelLabel(l, locale),
          }))}
        />
        <FilterChip
          label={t("who.area")}
          allLabel={null}
          clearable={false}
          showCount={false}
          param={ASK_PARAM}
          value={askValue(question.ask)}
          defaultValue="area:records"
          options={askOptions}
        />
        <span aria-hidden>?</span>
        <span
          className="ml-auto text-[12px] text-foreground/65"
          aria-live="polite"
        >
          {t("who.count", { n: rows.length })}
        </span>
      </div>
      {rows.length === 0 ? (
        <ResourceRowEmpty
          message={t("who.none", { level: levelWord, area: askWord })}
        />
      ) : (
        <ul className="flex flex-col divide-y divide-foreground/[0.05]">
          {rows.map((r) => {
            const href = holderHref(r.holder);
            return (
              <li
                key={`${r.holder.kind}:${r.holder.id}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 py-2"
              >
                <HolderFace kind={r.holder.kind} name={r.holder.name} />
                <span className="flex min-w-40 flex-col">
                  {href ? (
                    <Link
                      href={href}
                      className="truncate text-[13px] text-foreground hover:underline"
                    >
                      {r.holder.name}
                    </Link>
                  ) : (
                    <span className="truncate text-[13px] text-foreground">
                      {r.holder.name}
                    </span>
                  )}
                  <span className="text-[11px] text-foreground/60">
                    {kindWord(t, r.holder.kind, locale)}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1 text-[12.5px]">
                  <AccessLevelMark
                    level={r.level}
                    locale={locale}
                    alarm={alarmsOnFull(r.holder.kind)}
                  />
                  {r.partial ? (
                    <span className="text-foreground/55">
                      · {t("who.partial")}
                    </span>
                  ) : null}
                </span>
                <span className="text-[11.5px] text-foreground/65">
                  {whereText(ta, r.places, spaceNames)}
                </span>
                {r.source ? (
                  <span className="inline-flex items-center gap-1 text-[11.5px] text-foreground/65">
                    {t("who.from")}
                    <SourceDoor
                      label={sourceLabel(ta, r.source)}
                      href={sourceHref(r.source)}
                    />
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

type ListedHolder = AccessMatrixHolder & { readonly sentence: string };

/**
 * The grid on a phone: each group's holders as rows with their state chip
 * and their one sentence, each a door to its page (ui-rules: no table on a
 * phone).
 */
export function HolderList({
  holders,
  groups,
}: {
  holders: readonly ListedHolder[];
  /** Given (grouped by role): these sections instead of one per type. */
  groups?: readonly {
    readonly key: string;
    readonly label: string;
    readonly holders: readonly ListedHolder[];
  }[];
}) {
  const t = useT(WHO_CAN_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const router = useRouter();
  const locale = useConsoleLocale();
  const sections =
    groups ??
    MATRIX_HOLDER_ORDER.filter((k) => holders.some((h) => h.kind === k)).map(
      (kind) => ({
        key: kind,
        label: kindWord(t, kind, locale),
        holders: holders
          .filter((h) => h.kind === kind)
          .sort((a, b) => a.name.localeCompare(b.name)),
      })
    );
  return (
    <div className="flex flex-col gap-4">
      {sections.map(({ key, label, holders: of }) => {
        return (
          <section key={key} className="flex flex-col gap-1">
            <h3 className="px-1 text-[12px] font-medium text-foreground/80">
              {label}{" "}
              <span className="tabular text-foreground/60">{of.length}</span>
            </h3>
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {of.map((h) => {
                const href = holderHref(h);
                return (
                  <ResourceRow
                    key={`${h.kind}:${h.id}`}
                    leading={<HolderFace kind={h.kind} name={h.name} />}
                    wrap
                    primary={h.name}
                    secondary={h.sentence}
                    status={stateChip(ta, h.state)}
                    onSelect={href ? () => router.push(href) : undefined}
                  />
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
