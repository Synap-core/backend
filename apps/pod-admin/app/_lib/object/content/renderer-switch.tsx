"use client";

/**
 * The header's renderer switch (founder, 4 Dec 2026): on an object drawn by
 * a renderer (a document, a view, a record's page), a button that names the
 * renderer drawing it. It opens a menu of the renderers that can draw this
 * object, the default named, and Basic last (the page's own plain look).
 *
 *   pick     redraws at once, for this person and this object only: nothing
 *            is written (`renderer-pick.ts`)
 *   mark     "Not your default", with Save (when the look is stored
 *            somewhere: a record's kind, a view) and Reset
 *   save     the ONE door its subject's look is stored behind
 *            (`saveRendererDefault`); `proposed` is success: the mark turns
 *            to "Sent for review", the pick stays drawn
 *
 * Drawn only when there is something to choose (a cell can draw it here).
 * Shaping in `renderer-switch-model.ts`; this file reads and writes.
 *
 * Two placements. `chip` (a reader bar): the named button on the row, the
 * mark, Save and Reset beside it. `menu` (an object page's header, page
 * grammar §5: a configuration door lives in the overflow menu, never as a
 * header chip): the switch IS the header's ⋯ menu; the choices, then the
 * mark as a section title with Save and Reset as its items, and a dot on ⋯
 * while the look is not the default.
 */

import {
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type Ref,
} from "react";
import Link from "next/link";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownSection,
  DropdownTrigger,
  Tooltip,
  addToast,
} from "@heroui/react";
import { Check, ChevronDown, Layers, MoreHorizontal } from "lucide-react";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { useRendererPick, useDrawnRenderer } from "./renderer-pick";
import {
  candidateCellKeys,
  defaultPickOf,
  rendererSaveDoor,
  rendererSwitchState,
  samePick,
  saveRendererDefault,
  unreadSwitchState,
  type RendererChoice,
  type RendererPick,
  type RendererSaveClient,
  type RendererSwitchState,
} from "./renderer-switch-model";
import { rendererSwitchT } from "./renderer-switch-copy";
import { effectiveRenderersInput } from "./use-object-renderer";
import { personError } from "../../person-error";

/** A choice's key in the menu. */
function choiceKey(pick: RendererPick): string {
  return pick.kind === "basic" ? "basic" : `cell:${pick.cellKey}`;
}

/** Where the switch draws: a chip on a bar, or as the header's ⋯ menu. */
export type RendererSwitchPlacement = "chip" | "menu";

/** The ⋯ menu's own items (never a choice's key: those start `basic`/`cell:`). */
const MENU_SAVE = "menu:save";
const MENU_RESET = "menu:reset";
const MENU_SENT = "menu:sent";
const MENU_CHANGE_LOOK = "menu:change-look";

/**
 * The switch as drawn, from its state: the button, and when the person's
 * pick is not the default, the mark with Save and Reset. No reads.
 */
export function RendererSwitchView({
  sw,
  subjectKind,
  onChoose,
  onSave,
  onReset,
  saving = false,
  placement = "chip",
  onChangeLook,
  triggerRef,
  button,
}: {
  sw: RendererSwitchState;
  subjectKind: RendererSubject["kind"];
  onChoose: (choice: RendererChoice) => void;
  onSave: () => void;
  onReset: () => void;
  saving?: boolean;
  placement?: RendererSwitchPlacement;
  /**
   * The chip's last item, "Change look…": opens the document's Look picker
   * (`look-picker/`), where a look is saved for everyone. Absent: no item.
   */
  onChangeLook?: () => void;
  /**
   * The chip's button, which stays mounted: where focus goes back when what
   * a menu item opened (the Look picker) closes, the item itself being gone.
   */
  triggerRef?: Ref<HTMLButtonElement>;
  /** Opens the ⋯ menu's list from another button ("Create its page"). */
  button?: ReactElement;
}) {
  const t = rendererSwitchT();
  const basicName = t("switch.basic");
  const name = sw.currentName ?? basicName;
  const cells = sw.choices.filter((c) => c.pick.kind === "cell");
  const basic = sw.choices.find((c) => c.pick.kind === "basic");
  const item = (c: RendererChoice) => (
    <DropdownItem
      key={choiceKey(c.pick)}
      description={
        c.pick.kind === "basic"
          ? t("switch.basic.desc", { subject: subjectKind })
          : undefined
      }
      startContent={
        <span aria-hidden className="flex h-4 w-4 items-center justify-center">
          {c.isCurrent && <Check className="h-3.5 w-3.5 text-primary" />}
        </span>
      }
      endContent={
        c.isDefault ? (
          <span className="text-tiny text-foreground/55">
            {t("switch.default")}
          </span>
        ) : null
      }
    >
      {c.name ?? basicName}
    </DropdownItem>
  );
  const choose = (key: string | number) => {
    const c = sw.choices.find((x) => choiceKey(x.pick) === String(key));
    if (c) onChoose(c);
  };
  if (placement === "menu") {
    // Offered as a way to give it a page: only with something else to pick.
    if (button && cells.length < 2 && !sw.overridden) return null;
    const canSave = sw.overridden && sw.savable && !sw.sentForReview;
    const own = sw.overridden
      ? [
          ...(sw.sentForReview
            ? [
                <DropdownItem
                  key={MENU_SENT}
                  href={navHref("review", { focus: sw.sentForReview })}
                >
                  {t("mark.sent.review")}
                </DropdownItem>,
              ]
            : []),
          ...(canSave
            ? [
                <DropdownItem
                  key={MENU_SAVE}
                  description={t("save.tip", {
                    door: subjectKind === "entity" ? "kind" : subjectKind,
                    name,
                  })}
                  isDisabled={saving}
                >
                  {t("save")}
                </DropdownItem>,
              ]
            : []),
          <DropdownItem key={MENU_RESET} description={t("reset.aria")}>
            {t("reset")}
          </DropdownItem>,
        ]
      : [];
    return (
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          {button ?? (
            <Button
              isIconOnly
              size="sm"
              variant="light"
              radius="md"
              aria-label={t(
                sw.overridden ? "menu.aria.notDefault" : "menu.aria"
              )}
              className="relative shrink-0"
              data-renderer-switch="menu"
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden />
              {sw.overridden && (
                <span
                  aria-hidden
                  className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-warning"
                />
              )}
            </Button>
          )}
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("switch.menu")}
          onAction={(key) => {
            if (key === MENU_SAVE) onSave();
            else if (key === MENU_RESET) onReset();
            else if (key !== MENU_SENT) choose(key);
          }}
          variant="flat"
        >
          <DropdownSection title={t("switch.menu")} showDivider={!!basic}>
            {cells.map(item)}
          </DropdownSection>
          <DropdownSection showDivider={own.length > 0}>
            {basic ? [item(basic)] : []}
          </DropdownSection>
          <DropdownSection
            title={
              sw.overridden
                ? t(sw.sentForReview ? "mark.sent" : "mark.notDefault")
                : undefined
            }
          >
            {own}
          </DropdownSection>
        </DropdownMenu>
      </Dropdown>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2" data-renderer-switch="">
      {sw.overridden &&
        (sw.sentForReview ? (
          <Link
            href={navHref("review", { focus: sw.sentForReview })}
            className="rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            aria-label={t("mark.sent.review")}
          >
            <StatusPill kind="unknown" label={t("mark.sent")} />
          </Link>
        ) : (
          <StatusPill kind="stale" label={t("mark.notDefault")} />
        ))}
      {sw.overridden && sw.savable && !sw.sentForReview && (
        <Tooltip
          content={t("save.tip", {
            door: subjectKind === "entity" ? "kind" : subjectKind,
            name,
          })}
        >
          <Button size="sm" color="primary" onPress={onSave} isLoading={saving}>
            {t("save")}
          </Button>
        </Tooltip>
      )}
      {sw.overridden && (
        <Button
          size="sm"
          variant="light"
          onPress={onReset}
          aria-label={t("reset.aria")}
        >
          {t("reset")}
        </Button>
      )}
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            ref={triggerRef}
            size="sm"
            variant="bordered"
            aria-label={t("switch.aria", { name })}
            startContent={<Layers className="h-3.5 w-3.5" aria-hidden />}
            endContent={<ChevronDown className="h-3.5 w-3.5" aria-hidden />}
          >
            <span className="max-w-[12rem] truncate">{name}</span>
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("switch.menu")}
          onAction={(key) => {
            if (key === MENU_CHANGE_LOOK) onChangeLook?.();
            else choose(key);
          }}
          variant="flat"
        >
          <DropdownSection title={t("switch.menu")} showDivider={!!basic}>
            {cells.map(item)}
          </DropdownSection>
          <DropdownSection showDivider={!!onChangeLook}>
            {basic ? [item(basic)] : []}
          </DropdownSection>
          <DropdownSection>
            {onChangeLook
              ? [
                  <DropdownItem key={MENU_CHANGE_LOOK}>
                    {t("switch.changeLook")}
                  </DropdownItem>,
                ]
              : []}
          </DropdownSection>
        </DropdownMenu>
      </Dropdown>
    </div>
  );
}

/**
 * The switch for one object, read from the same reads its drawing makes
 * (`useDrawnRenderer`). `viewConfig`: a view's current config, which its
 * Save sends whole (the door replaces it).
 */
export function RendererSwitch({
  subject,
  workspaceId,
  viewConfig,
  placement = "chip",
  onChangeLook,
  nameOverrides,
  triggerRef,
  button,
}: {
  subject: RendererSubject;
  workspaceId: string | null;
  viewConfig?: unknown;
  /** `menu`: drawn as an object header's ⋯ menu (`RendererSwitchView`). */
  placement?: RendererSwitchPlacement;
  /** The chip's "Change look…" item (`RendererSwitchView`). */
  onChangeLook?: () => void;
  /**
   * Names a page gives some cells over their registered ones (a document's
   * editor is its "Read" look): one look, one name in the menu and the page.
   */
  nameOverrides?: ReadonlyMap<string, string>;
  /** The chip's button (`RendererSwitchView`). */
  triggerRef?: Ref<HTMLButtonElement>;
  /** What opens the ⋯ menu instead of its own button (`RendererSwitchView`). */
  button?: ReactElement;
}) {
  const t = rendererSwitchT();
  const utils = trpc.useUtils();
  const { state } = useDrawnRenderer(
    subject,
    { workspaceId },
    { asChosen: true }
  );
  const pick = useRendererPick(subject);
  const resolved = state.state === "resolved" ? state : null;
  const candidates = resolved
    ? candidateCellKeys(resolved.status, subject, resolved.resolution)
    : [];
  // The cells' names (`listMeta`, readable by any person), only when a menu shows.
  const meta = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    enabled: candidates.length > 0,
    retry: false,
  });
  const names = useMemo(
    () =>
      new Map<string, string>([
        ...(meta.data ?? []).map(
          (r) => [r.typeKey, r.name] as [string, string]
        ),
        ...(nameOverrides ?? []),
      ]),
    [meta.data, nameOverrides]
  );
  const sw = resolved
    ? rendererSwitchState({
        status: resolved.status,
        subject,
        resolution: resolved.resolution,
        stored: pick.stored,
        names,
      })
    : state.state === "failed"
      ? unreadSwitchState(pick.stored)
      : null;
  const savable = Boolean(sw?.savable);
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: savable && subject.kind === "entity",
    retry: false,
  });
  const [saving, setSaving] = useState(false);

  // A pick that became the default (its Save landed) is no pick any more.
  const defaultPick = resolved
    ? defaultPickOf(resolved.resolution, resolved.status)
    : null;
  const { stored, reset } = pick;
  useEffect(() => {
    if (stored && defaultPick && samePick(stored.pick, defaultPick)) reset();
  }, [stored, defaultPick, reset]);

  if (!sw) return null;

  const client: RendererSaveClient = {
    profiles: {
      setProfileRendererOverride: {
        mutate: (input, opts) =>
          utils.client.profiles.setProfileRendererOverride.mutate(input, opts),
      },
    },
    views: {
      update: { mutate: (input) => utils.client.views.update.mutate(input) },
    },
  };
  const save = async () => {
    const effective =
      subject.kind === "entity"
        ? utils.profiles.getEffectiveRenderers.getData(
            effectiveRenderersInput(subject, { workspaceId })
          )
        : undefined;
    const door = rendererSaveDoor(subject, sw.current, effective);
    if (!door) return;
    const name = sw.currentName ?? t("switch.basic");
    setSaving(true);
    try {
      const out = await saveRendererDefault(client, door, {
        workspaceId,
        mySpaceIds: (spaces.data ?? []).map((w) => w.id),
        viewConfig,
      });
      if (out.kind === "noSpace") {
        addToast({ title: t("toast.noSpace"), color: "danger" });
      } else if (out.kind === "proposed") {
        pick.markSent(out.proposalId);
        addToast({ title: t("toast.proposed", { name }), color: "default" });
      } else {
        addToast({ title: t("toast.applied", { name }), color: "default" });
        // Read the default again: it is now the pick, which then clears.
        if (subject.kind === "view") {
          void utils.views.get.invalidate({ id: subject.viewId });
        } else {
          void utils.profiles.getEffectiveRenderers.invalidate();
        }
      }
    } catch (err) {
      addToast({
        title: t("toast.failed", {
          reason: personError(err),
        }),
        color: "danger",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <RendererSwitchView
      sw={sw}
      subjectKind={subject.kind}
      onChoose={(c) => pick.choose(c.pick, sw.defaultPick)}
      onSave={() => void save()}
      onReset={pick.reset}
      saving={saving}
      placement={placement}
      {...(onChangeLook ? { onChangeLook } : {})}
      {...(triggerRef ? { triggerRef } : {})}
      {...(button ? { button } : {})}
    />
  );
}
