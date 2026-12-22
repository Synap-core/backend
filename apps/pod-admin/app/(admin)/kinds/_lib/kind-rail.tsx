"use client";

/**
 * The side panel of a kind's page (concept d5b0277c §3): at rest, quiet facts
 * about the kind (Comes from, Lives in, A record holds, How it looks); on
 * demand ONE inspector replaces them (a record, or a stage and its starts),
 * and closing it brings the facts back. The kind's settings live here as
 * lines, never as a tab: "How it looks" lines each open the chooser that
 * already exists (the Home picker, the "Use it for…" sheet).
 */

import { Button } from "@heroui/react";
import { ChevronRight, X } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { navHref } from "../../../../lib/console-nav";
import { openPath } from "../../../open/open-shell";
import { formatRelative } from "../../../../lib/format";
import {
  useHomeState,
  type HomeControl,
  type HomeScope,
} from "../../../_lib/scope-home/scope-home";
import { DetailDrawer } from "../../components/detail-drawer";
import {
  UseItForSheet,
  useItForTitle,
} from "../../display/_lib/kind-looks/use-it-for";
import { kindLooksT } from "../../display/_lib/kind-looks/copy";
import { useKindLookRow } from "../../display/_lib/kind-looks/use-kind-look-row";
import type {
  KindLookRow,
  LookPart,
  ProfileLike,
} from "../../display/_lib/kind-looks/kind-looks-model";
import { kindsT } from "./copy";
import type { KindCtx } from "./kind-context";
import { fieldsHeld } from "../../../_lib/kind-home/model";
import {
  kindLinkRows,
  kindHref,
  type KindOverviewLike,
} from "./kind-cards-model";
import type { KindRecord } from "./kind-records";
import { stageWord } from "./kind-home";
import { ResourceRowError } from "../../components/resource-row";

/** Fields the panel shows before "N more". */
export const RAIL_FIELDS_SHOWN = 5;

const GROUP = "flex flex-col gap-1.5";
const HEAD =
  "text-[11px] font-medium uppercase tracking-wide text-foreground/55";

export function KindRail({
  ctx,
  profile,
  mine,
  spaceNames,
  homeScope,
  homeControl,
}: {
  ctx: KindCtx;
  profile: ProfileLike;
  mine: KindOverviewLike | null;
  spaceNames: ReadonlyMap<string, string>;
  homeScope: HomeScope;
  homeControl: HomeControl;
}) {
  const t = kindsT();
  const [all, setAll] = useState(false);
  const held = fieldsHeld(ctx.fields, RAIL_FIELDS_SHOWN);
  const fields = all ? [...held.shown, ...held.more] : held.shown;
  const links = kindLinkRows(mine);
  const spaces = (mine?.spaceIds ?? []).flatMap((id) => {
    const n = spaceNames.get(id);
    return n ? [{ id, name: n }] : [];
  });
  const processes = ctx.processes ?? [];
  const podWide = profile.workspaceId === null;
  return (
    <div className="flex flex-col gap-5">
      {ctx.role ? (
        <p className="text-[13px] text-foreground/65">{t("stand.role.line")}</p>
      ) : (
        <section className={GROUP} aria-label={t("rail.comes")}>
          <h3 className={HEAD}>{t("rail.comes")}</h3>
          {processes.length === 0 ? (
            <p className="text-[13px] text-foreground/65">
              {t("rail.comes.none")}
            </p>
          ) : (
            <ul className="flex flex-col gap-0.5 text-[13px]">
              {processes.slice(0, 4).map((p) => (
                <li key={p.id}>
                  <Link
                    href={`${navHref("processes")}/${encodeURIComponent(p.id)}`}
                    className="text-primary hover:underline"
                  >
                    {p.name}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className={GROUP} aria-label={t("rail.lives")}>
        <h3 className={HEAD}>{t("rail.lives")}</h3>
        <p className="text-[13px] text-foreground/75">
          {spaces.length === 0
            ? podWide
              ? t("rail.lives.podNone")
              : "–"
            : podWide
              ? t("rail.lives.pod", {
                  spaces: spaces.map((s) => s.name).join(", "),
                })
              : spaces.map((s) => s.name).join(", ")}
        </p>
      </section>

      {!ctx.role && (
        <section className={GROUP} aria-label={t("rail.holds")}>
          <h3 className={HEAD}>{t("rail.holds")}</h3>
          {fields.length === 0 ? (
            <p className="text-[13px] text-foreground/65">{t("holds.none")}</p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {fields.map((f) => {
                const link = links.find((l) => l.relation === f.label);
                return (
                  <li
                    key={f.slug}
                    className="rounded-full bg-foreground/[0.05] px-2 py-0.5 text-[12.5px] text-foreground/80"
                  >
                    {link ? (
                      <Link href={link.other.href} className="hover:underline">
                        {f.label} · {link.other.name}
                      </Link>
                    ) : (
                      f.label
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {held.more.length > 0 && (
            <Button
              size="sm"
              variant="light"
              radius="md"
              className="self-start px-1 text-primary"
              onPress={() => setAll(!all)}
            >
              {all
                ? t("holds.fewer")
                : t("holds.more", { n: held.more.length })}
            </Button>
          )}
          {links.length > 0 && (
            <ul className="mt-1 flex flex-col gap-0.5 text-[12.5px] text-foreground/65">
              {links.slice(0, 4).map((l) => (
                <li key={l.key}>
                  {t("rail.links")}:{" "}
                  <Link
                    href={kindHref(l.other.slug)}
                    className="text-primary hover:underline"
                  >
                    {l.other.name}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {!ctx.role && (
        <HowItLooks
          profile={profile}
          homeScope={homeScope}
          homeControl={homeControl}
        />
      )}
    </div>
  );
}

/** "How it looks": Home, Card, Record page, each a door to its chooser. */
function HowItLooks({
  profile,
  homeScope,
  homeControl,
}: {
  profile: ProfileLike;
  homeScope: HomeScope;
  homeControl: HomeControl;
}) {
  const t = kindsT();
  const { row, retry } = useKindLookRow(profile);
  const home = useHomeState(homeScope);
  const [part, setPart] = useState<LookPart | null>(null);
  const homeName =
    home.state === "surface"
      ? (home.title ?? t("rail.look.chosen"))
      : home.state === "cell" || home.state === "undrawable"
        ? t("rail.look.chosen")
        : t("rail.look.default");
  const look = row && row.look !== "failed" ? row.look : null;
  const line = (label: string, value: string, onPress: () => void) => (
    <li key={label}>
      <button
        type="button"
        onClick={onPress}
        aria-label={`${t("rail.look.change")}: ${label}`}
        className="flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left text-[13px] hover:bg-foreground/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
      >
        <span className="w-20 shrink-0 text-foreground/55">{label}</span>
        <span className="min-w-0 flex-1 truncate text-foreground/80">
          {value}
        </span>
        <ChevronRight aria-hidden className="h-3.5 w-3.5 text-foreground/40" />
      </button>
    </li>
  );
  return (
    <section
      className={GROUP}
      aria-label={t("rail.look.title", { name: profile.displayName })}
    >
      <h3 className={HEAD}>{t("rail.look")}</h3>
      <ul className="-mx-1 flex flex-col">
        {line(t("rail.look.home"), homeName, homeControl.open)}
        {row?.look === "failed" ? (
          <li className="px-1">
            <ResourceRowError
              compact
              message={t("rail.look.failed")}
              onRetry={retry}
            />
          </li>
        ) : look ? (
          <>
            {line(t("rail.look.card"), look.card.name, () => setPart("card"))}
            {line(t("rail.look.page"), look.detail.name, () =>
              setPart("detail")
            )}
          </>
        ) : null}
      </ul>
      {row && part && (
        <LookSheet row={row} part={part} onClose={() => setPart(null)} />
      )}
    </section>
  );
}

function LookSheet({
  row,
  part,
  onClose,
}: {
  row: KindLookRow;
  part: LookPart;
  onClose: () => void;
}) {
  const entry = { from: "kind" as const, kind: row, part };
  const title = useItForTitle(entry, kindLooksT());
  return (
    <DetailDrawer isOpen onClose={onClose} title={title}>
      <UseItForSheet entry={entry} onClose={onClose} />
    </DetailDrawer>
  );
}

/** The inspector of one record, in place of the facts. */
export function RecordInspector({
  ctx,
  record,
  onClose,
}: {
  ctx: KindCtx;
  record: KindRecord;
  onClose: () => void;
}) {
  const t = kindsT();
  const stage = record.status
    ? ctx.reads.stages?.find((s) => s.key === record.status)
    : undefined;
  return (
    <section aria-label={t("inspector.record")} className="flex flex-col gap-3">
      <div className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 break-words text-[14px] font-semibold text-foreground">
          {record.title?.trim() || t("records.untitled")}
        </h3>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="full"
          aria-label={t("rail.close")}
          onPress={onClose}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[13px]">
        <Fact label={t("inspector.stage")}>
          {stage ? stageWord(stage, t) : "–"}
        </Fact>
        <Fact label={t("inspector.space")}>
          {record.workspaceName ?? t("records.podWide")}
        </Fact>
        <Fact label={t("inspector.added")}>
          {formatRelative(record.createdAt)}
        </Fact>
      </dl>
      <Button
        as={Link}
        href={openPath("entity", record.id)}
        size="sm"
        variant="flat"
        radius="md"
        className="self-start"
      >
        {t("records.open")}
      </Button>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-foreground/55">{label}</dt>
      <dd className="m-0 text-foreground/80">{children}</dd>
    </>
  );
}
