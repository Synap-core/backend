"use client";

/**
 * WHY — a cell of "Who can do what" (the matrix cell's drawer pattern, the
 * shared `DetailDrawer`, as Approvals › By work draws its own): the level as
 * a mark, where it holds, the source that gives it (a door), the computer
 * that holds it below its own (a door), and ONE primary action. An agent's
 * and a computer's access has one home, its own page: the action is the door
 * there, on the clicked area. For a key or a person, Change opens the Change
 * dialog (design 3A) on that area: scrolled to it, its control focused. An
 * app's access is changed on its page; an ended holder offers nothing to
 * change. With the Space chip set,
 * the cell is its level in that space, and the subtitle names the space.
 */

import { Button, Skeleton } from "@heroui/react";
import Link from "next/link";
import { useState } from "react";
import { areaLevelLabel, type AccessAreaId } from "@synap-core/types/grants";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import {
  agentAccessHref,
  computerAccessHref,
  personAccessHref,
} from "../../../../lib/console-nav";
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
import { AccessLevelMark, alarmsOnFull } from "../../../_lib/access/level-mark";
import { WHO_CAN_CATALOGS } from "../../components/access-grid/copy";
import {
  cellView,
  holderHref,
  type AccessGridRow,
} from "../../components/access-grid/who-can-model";
import { SourceDoor } from "../../../_lib/access/source-door";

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
        view && cell ? (
          <AccessLevelMark
            level={cell.unread ? "unread" : cell.level}
            locale={locale}
            unreadWord={ta("access.level.unread")}
            alarm={alarmsOnFull(holder?.kind ?? "")}
          />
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
              home={accessHome(holder, target!.area)}
              name={holder.name}
              area={target!.area}
            />
          ) : null}
        </div>
      ) : null}
    </DetailDrawer>
  );
}

/** The page where this holder's access is changed, when it has one. */
function accessHome(
  holder: NonNullable<AccessGridRow["holder"]>,
  area: AccessAreaId
): string | null {
  switch (holder.kind) {
    case "agent":
      return agentAccessHref(holder.id, area);
    case "computer":
      return computerAccessHref(holder.id, area);
    case "device":
      return holder.computerId
        ? computerAccessHref(holder.computerId, area)
        : null;
    case "member":
      return personAccessHref(holder.id, area);
    default:
      return null;
  }
}

/**
 * The drawer's actions, from the holder's own reading (`access.forHolder`,
 * the one the panel and the dialog read): Change when the viewer may change
 * it (the door to its page when it has that home, else the dialog), an app's
 * page for an app, else why not; and the holder's page.
 */
function WhyActions({
  holder,
  href,
  home,
  name,
  area,
}: {
  holder: HolderRef;
  href: string | null;
  home: string | null;
  name: string;
  /** The cell's area: Change opens the dialog on it. */
  area: AccessAreaId;
}) {
  const t = useT(WHO_CAN_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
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
  // A person's reading has no editor: their pod role and spaces are changed
  // on their page, so their Change is always that door.
  const door = holder.kind === "member" || canChange ? home : null;
  return (
    <div className="flex flex-col gap-2">
      {reading.changeDoor === "app-page" ? (
        <p className="text-[12px] text-foreground/65">{t("why.app")}</p>
      ) : reading.changeDoor === "editor" && !reading.mayChange ? (
        <p className="text-[12px] text-foreground/65">{t("why.whoMay")}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {door ? (
          <Button as={Link} href={door} size="md" color="primary" radius="md">
            {ta("access.changeOnPage", { name })}
          </Button>
        ) : canChange ? (
          <Button
            size="md"
            color="primary"
            radius="md"
            onPress={() => setEditing(true)}
          >
            {t("why.change")}
          </Button>
        ) : null}
        {door ? null : open}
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
