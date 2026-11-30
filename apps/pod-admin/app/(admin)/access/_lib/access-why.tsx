"use client";

/**
 * WHY — a cell of "Who can do what" (the matrix cell's drawer pattern, the
 * shared `DetailDrawer`, as Approvals › By work draws its own): the level as
 * a mark, where it holds, the source that gives it (a door), the computer
 * that holds it below its own (a door), and ONE primary action, Change,
 * which opens the holder's Change dialog (design 3A) on the clicked area:
 * scrolled to it, its control focused. An app's access is changed on its
 * page; an ended holder offers nothing to change. With the Space chip set,
 * the cell is its level in that space, and the subtitle names the space.
 */

import { Button, Skeleton } from "@heroui/react";
import Link from "next/link";
import { useState } from "react";
import { areaLevelLabel, type AccessAreaId } from "@synap-core/types/grants";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { DetailDrawer } from "../../components/detail-drawer";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { AccessEditor } from "../../../_lib/access/access-editor";
import {
  notTheirs,
  useHolderAccess,
  type HolderRef,
} from "../../../_lib/access/access-summary";
import {
  areaWord,
  sourceHref,
  sourceLabel,
  whereText,
  type AccessReadingLike,
} from "../../../_lib/access/access-view";
import { markInk } from "./access-grid";
import { WHO_CAN_CATALOGS } from "./copy";
import { cellView, holderHref, type AccessGridRow } from "./who-can-model";

export interface WhyTarget {
  readonly row: AccessGridRow;
  readonly area: AccessAreaId;
}

export function AccessWhyDrawer({
  target,
  spaceNames,
  space = null,
  onClose,
}: {
  target: WhyTarget | null;
  spaceNames: Readonly<Record<string, string>>;
  /** The Space chip's space, by name; null = every space. */
  space?: string | null;
  onClose: () => void;
}) {
  const t = useT(WHO_CAN_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const holder = target?.row.holder ?? null;
  const cell =
    target && target.row.cells ? target.row.cells[target.area] : null;
  const view =
    holder && cell
      ? cellView(t, holder, cell, (a) => areaWord(ta, a), locale)
      : null;
  const area = target ? areaWord(ta, target.area) : "";
  return (
    <DetailDrawer
      isOpen={!!target && !!holder}
      onClose={onClose}
      title={holder?.name ?? ""}
      subtitle={space ? t("why.inSpace", { area, space }) : area}
      headerRight={
        view ? (
          <span className="flex items-center gap-1.5 text-[12px] text-foreground/70">
            <span
              className={`text-[15px] ${markInk(view.mark.tone)}`}
              aria-hidden
            >
              {view.mark.glyph}
            </span>
            {view.word ?? t("legend.unread")}
          </span>
        ) : undefined
      }
    >
      {holder && cell ? (
        <div className="flex flex-col gap-4 pb-4">
          {holder.state === "ended" ? (
            <p className="text-[12.5px] text-foreground/75">{t("why.ended")}</p>
          ) : cell.unread ? (
            <p className="text-[12.5px] text-foreground/75">
              {t("why.unread")}
            </p>
          ) : cell.level === "none" && !cell.clippedBy ? (
            <p className="text-[12.5px] text-foreground/75">
              {t("why.nothing", { area })}
            </p>
          ) : (
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[12.5px]">
              {cell.level !== "none" ? (
                <>
                  <dt className="text-foreground/65">{t("why.where")}</dt>
                  <dd className="text-foreground">
                    {whereText(ta, cell.places, spaceNames)}
                  </dd>
                </>
              ) : null}
              {cell.source && !cell.clippedBy ? (
                <>
                  <dt className="text-foreground/65">{t("why.from")}</dt>
                  <dd>
                    <SourceDoor
                      label={sourceLabel(ta, cell.source)}
                      href={sourceHref(cell.source)}
                    />
                  </dd>
                </>
              ) : null}
              {cell.clippedBy ? (
                <>
                  <dt className="text-foreground/65">{t("why.heldBy")}</dt>
                  <dd className="flex flex-wrap items-center gap-1.5">
                    <SourceDoor
                      label={sourceLabel(ta, cell.clippedBy.source)}
                      href={sourceHref(cell.clippedBy.source)}
                    />
                    <span className="text-foreground/65">
                      {t("why.wanted", {
                        level: areaLevelLabel(cell.clippedBy.wanted, locale),
                      })}
                    </span>
                  </dd>
                </>
              ) : null}
            </dl>
          )}
          {cell.unread !== true && cell.partial ? (
            <p className="text-[12px] text-foreground/65">
              {t("why.partial", { area })}
            </p>
          ) : null}
          {holder.state !== "ended" ? (
            <WhyActions
              holder={{ kind: holder.kind, id: holder.id }}
              href={holderHref(holder)}
              name={holder.name}
              area={target!.area}
            />
          ) : null}
        </div>
      ) : null}
    </DetailDrawer>
  );
}

function SourceDoor({ label, href }: { label: string; href: string | null }) {
  const cls =
    "rounded-md px-1.5 py-0.5 text-[12px] ring-1 ring-inset ring-foreground/15";
  return href ? (
    <Link
      href={href}
      className={`${cls} text-foreground/85 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      {label}
    </Link>
  ) : (
    <span className={`${cls} text-foreground/70`}>{label}</span>
  );
}

/**
 * The drawer's actions, from the holder's own reading (`access.forHolder`,
 * the one the panel and the dialog read): Change when the viewer may change
 * it, an app's page for an app, else why not; and the holder's page.
 */
function WhyActions({
  holder,
  href,
  name,
  area,
}: {
  holder: HolderRef;
  href: string | null;
  name: string;
  /** The cell's area: Change opens the dialog on it. */
  area: AccessAreaId;
}) {
  const t = useT(WHO_CAN_CATALOGS);
  const read = useHolderAccess(holder);
  const utils = trpc.useUtils();
  const [editing, setEditing] = useState(false);
  const reading = read.data as AccessReadingLike | undefined;
  const open = href ? (
    <Button as={Link} href={href} size="sm" variant="flat" radius="md">
      {t("why.open", { name })}
    </Button>
  ) : null;
  if (read.isLoading)
    return (
      <div className="flex gap-2" aria-busy>
        <Skeleton className="h-9 w-24 rounded-md" />
        {open}
      </div>
    );
  if (notTheirs(read.error) || read.error || !reading)
    return <div className="flex gap-2">{open}</div>;
  const canChange = reading.changeDoor === "editor" && reading.mayChange;
  return (
    <div className="flex flex-col gap-2">
      {reading.changeDoor === "app-page" ? (
        <p className="text-[12px] text-foreground/65">{t("why.app")}</p>
      ) : reading.changeDoor === "editor" && !reading.mayChange ? (
        <p className="text-[12px] text-foreground/65">{t("why.whoMay")}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canChange ? (
          <Button
            size="md"
            color="primary"
            radius="md"
            onPress={() => setEditing(true)}
          >
            {t("why.change")}
          </Button>
        ) : null}
        {open}
      </div>
      {editing ? (
        <AccessEditor
          reading={reading}
          focusArea={area}
          onClose={() => setEditing(false)}
          onSaved={() => void utils.access.list.invalidate()}
        />
      ) : null}
    </div>
  );
}
