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
  Bot,
  HardDrive,
  KeyRound,
  Laptop,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ACCESS_AREAS,
  MATRIX_HOLDER_ORDER,
  accessLevelMark,
  areaLevelLabel,
  type AccessMatrixHolder,
  type AreaLevel,
  type HolderKind,
} from "@synap-core/types/grants";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { FilterChip } from "../../components/list-page";
import { ResourceRow, ResourceRowEmpty } from "../../components/resource-row";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import {
  areaWord,
  sourceHref,
  sourceLabel,
  stateChip,
  whereText,
} from "../../../_lib/access/access-view";
import { markInk } from "./access-grid";
import { WHO_CAN_CATALOGS } from "./copy";
import {
  ASK_PARAM,
  ASKED_LEVELS,
  LEVEL_PARAM,
  askValue,
  holderHref,
  kindWord,
  whoCanRows,
  type WhoCanAsk,
} from "./who-can-model";

const KIND_ICON: Record<HolderKind, typeof Bot> = {
  agent: Bot,
  computer: Laptop,
  device: HardDrive,
  key: KeyRound,
  app: AppWindow,
  member: Users,
};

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
            const mark = accessLevelMark(r.level);
            const Icon = KIND_ICON[r.holder.kind];
            return (
              <li
                key={`${r.holder.kind}:${r.holder.id}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 py-2"
              >
                <Icon
                  aria-hidden
                  className="h-4 w-4 shrink-0 text-foreground/40"
                />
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
                    {kindWord(t, r.holder.kind)}
                  </span>
                </span>
                <span
                  className={`inline-flex items-center gap-1 text-[12.5px] ${markInk(mark.tone)}`}
                >
                  <span aria-hidden>{mark.glyph}</span>
                  {areaLevelLabel(r.level, locale)}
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

function SourceDoor({ label, href }: { label: string; href: string | null }) {
  const cls =
    "rounded-md px-1.5 py-0.5 text-[11.5px] ring-1 ring-inset ring-foreground/15";
  return href ? (
    <Link
      href={href}
      className={`${cls} text-foreground/80 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      {label}
    </Link>
  ) : (
    <span className={`${cls} text-foreground/70`}>{label}</span>
  );
}

/**
 * The grid on a phone: each type's holders as rows with their state chip
 * and their one sentence, each a door to its page (ui-rules: no table on a
 * phone).
 */
export function HolderList({
  holders,
}: {
  holders: readonly (AccessMatrixHolder & { readonly sentence: string })[];
}) {
  const t = useT(WHO_CAN_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const router = useRouter();
  const kinds = [...new Set(holders.map((h) => h.kind))];
  return (
    <div className="flex flex-col gap-4">
      {MATRIX_HOLDER_ORDER.filter((k) => kinds.includes(k)).map((kind) => {
        const of = holders
          .filter((h) => h.kind === kind)
          .sort((a, b) => a.name.localeCompare(b.name));
        return (
          <section key={kind} className="flex flex-col gap-1">
            <h3 className="px-1 text-[12px] font-medium text-foreground/80">
              {kindWord(t, kind)}{" "}
              <span className="tabular text-foreground/60">{of.length}</span>
            </h3>
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {of.map((h) => {
                const href = holderHref(h);
                return (
                  <ResourceRow
                    key={`${h.kind}:${h.id}`}
                    Icon={KIND_ICON[h.kind]}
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
