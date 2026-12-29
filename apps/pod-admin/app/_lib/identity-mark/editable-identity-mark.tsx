"use client";

/**
 * A place's mark that opens its icon picker (founder, 9 Dec 2026, option A):
 * the mark is the door, the picker is the `icon-picker` cell of the pod's
 * renderer bundle (the shared `ProjectIconPicker`), run in a frame anchored to
 * the space or the project. The frame writes nothing: its pick is an `act`
 * the host sends through the governed door (`set-space-icon` /
 * `set-project-icon`), and it says saved, sent for review or failed (with
 * Retry) itself. Pod admin never draws the picker.
 *
 * One rung away: at rest the page shows the mark it always showed; a click
 * opens one popover with the one frame. No bundle, or one without the cell,
 * is said in the popover (comes with a Synap plan), never a dead click.
 */

import Link from "next/link";
import { useMemo, useState } from "react";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { settingsHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { displayPlaceHref } from "../../(admin)/display/_lib/display-tabs";
import { NeedsPlan } from "../bundle-cell/needs-plan";
import { bundleCellPlacement } from "../bundle-cell/placement";
import { CellByKey, FailedWithDoor } from "../object/content/rendered-object";
import { RendererSkeleton } from "../object/content/module-frame";
import { ICON_PICKER_CATALOGS, iconPickerAbsentWords } from "./copy";
import { IdentityMark } from "./identity-mark";
import type { IdentityMarkInput } from "./identity-mark-model";

/** The bundle's cell that draws the picker. */
export const ICON_PICKER_CELL = "icon-picker";

/**
 * The frame's height until the cell says its own: a small first guess, so no
 * blank block sits above the picker; the cell's reported height replaces it.
 */
const PICKER_FRAME_HEIGHT = 240;

export function EditableIdentityMark({
  place,
  kind,
  size,
  workspaceId,
}: {
  place: IdentityMarkInput;
  kind: "workspace" | "project";
  size?: "sm" | "md" | "lg";
  /** The lens: the space itself, or the project's own space (null: none). */
  workspaceId: string | null;
}) {
  const isAdmin = useConsoleRole() === "admin";
  const t = useT(ICON_PICKER_CATALOGS);
  const [open, setOpen] = useState(false);
  // The icon is told to the frame as it was when the popover opened: a save
  // changes the page's mark, never the frame's identity (that would rebuild
  // the frame and wipe its "saved").
  const [openedWith, setOpenedWith] = useState<string | null>(null);
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const placement = bundleCellPlacement(status, ICON_PICKER_CELL);
  const { id } = place;
  const identity = useMemo(
    () => ({
      anchor: { kind, id },
      filters: { icon: openedWith },
    }),
    [kind, id, openedWith]
  );
  const name = place.name ?? "";

  const body = (() => {
    switch (placement.state) {
      case "loading":
        return <RendererSkeleton subject="cell" height={PICKER_FRAME_HEIGHT} />;
      case "failed":
        return (
          <FailedWithDoor
            subject="cell"
            failure={placement.failure}
            retry={() => void status.refetch()}
          />
        );
      case "absent": {
        const words = iconPickerAbsentWords(placement.reason);
        if (words.kind === "plan") {
          return (
            <section className="flex flex-col items-start gap-1 px-1 py-1">
              <NeedsPlan body={t(words.body)} />
            </section>
          );
        }
        return (
          <section
            aria-label={t(words.title)}
            className="flex flex-col gap-1 px-1 py-1"
          >
            <p className="text-small font-medium text-foreground">
              {t(words.title)}
            </p>
            <p className="text-small text-foreground/70">{t(words.body)}</p>
            {/* The controls are the admin's Settings page; a member reads
                about renderers in Building blocks. */}
            <Link
              href={
                isAdmin
                  ? settingsHref("renderers")
                  : displayPlaceHref("renderers")
              }
              className="text-small font-medium text-primary hover:underline"
            >
              {t(isAdmin ? "icon.old.door.admin" : words.door)}
            </Link>
          </section>
        );
      }
      case "cell":
        return (
          <CellByKey
            cellKey={placement.cellKey}
            identity={identity}
            workspaceId={workspaceId}
            title={t("icon.change", { name })}
            fallback={<p className="text-small">{t("icon.unavailable")}</p>}
            subject="cell"
            initialHeight={PICKER_FRAME_HEIGHT}
          />
        );
    }
  })();

  return (
    <Popover
      isOpen={open}
      onOpenChange={(next) => {
        if (next) setOpenedWith(place.icon ?? null);
        setOpen(next);
      }}
      placement="bottom-start"
      offset={6}
      shouldBlockScroll={false}
      classNames={{
        content: "w-[22rem] max-w-[calc(100vw-2rem)] items-stretch p-2",
      }}
    >
      <PopoverTrigger>
        <Button
          isIconOnly
          variant="light"
          radius="lg"
          aria-label={t("icon.change", { name })}
          // The mark draws hover and focus in its own shape.
          className="group/mark h-auto min-h-0 w-auto min-w-0 shrink-0 overflow-visible p-0 data-[hover=true]:bg-transparent data-[focus-visible=true]:outline-0"
        >
          <IdentityMark kind={kind} place={place} size={size} />
        </Button>
      </PopoverTrigger>
      <PopoverContent>{body}</PopoverContent>
    </Popover>
  );
}
