"use client";

/**
 * The Change dialog (design 8a6437cb, variant 3A): one level control per
 * area (None · See · Change · Full), the computer's limit as a tick, and the
 * sentence of what changes above Save. Nothing is sent until Save, and Save
 * is offered only when something changed. "By kind…" opens the key editor's
 * exact rows (`KeyPermissionsModal`, over `KeySections`) for a key.
 *
 * Saved through `access.change` (the one facade over the existing writers),
 * with the proof of presence (`useChangeAccess`). Applied → a "Saved" toast;
 * proposed → "Sent for approval. Nothing has changed yet."; failed → the
 * dialog stays open and says nothing changed. The rules are the shared model
 * (`editorSummary` over `describeAccessChange`); this file only draws them.
 *
 * An access request's "Allow less…" (P3) opens the same dialog at the
 * levels Allow would give (`initialLevels`) and saves through its own door
 * (`submit`, `access.requests.allow`); everything else is unchanged. Its
 * caller may lead with the one preset row (`presets`, `PresetRadio`): each
 * preset a set of levels, picking one moves the controls to it, and a hand
 * change leaves none picked.
 */

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  addToast,
} from "@heroui/react";
import Link from "next/link";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  ACCESS_AREAS,
  AREA_LEVELS,
  areaLevelLabel,
  levelAbove,
  type AccessAreaId,
  type AreaLevel,
} from "@synap-core/types/grants";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { navHref } from "../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { useChangeAccess } from "../presence/use-sensitive-actions";
import { ACCESS_CATALOGS } from "./copy";
import {
  areaWord,
  editorSummary,
  offeredLevels,
  sourceHref,
  startingLevels,
  type AccessReadingLike,
  type LevelMap,
} from "./access-view";
import { SegmentedLevelControl } from "./level-control";
import { PresetRadio, type PresetOption } from "./access-preset-radio";
import { sameLevels } from "./agent-access-model";

/** A preset the dialog may start from: its words and the levels it sets. */
export interface LevelPreset extends PresetOption {
  readonly levels: LevelMap;
}

export interface AccessChangeOutcome {
  readonly status: "applied" | "proposed";
  readonly proposalId: string | null;
  readonly rewiden: {
    readonly agents: readonly { readonly id: string; readonly name: string }[];
    readonly levels: Partial<Record<AccessAreaId, AreaLevel>>;
  } | null;
}

/** What a caller's own save receives ("Allow less…" on an access request). */
export interface AccessEditorSubmit {
  /** Only the areas that differ from what it has now. */
  readonly levels: Partial<Record<AccessAreaId, AreaLevel>>;
  /** The computer's limit rises with it (the sentence above Save said so). */
  readonly raiseComputer: boolean;
  /** The areas the dialog said rise on the computer: the consent is to these. */
  readonly areasRaised: Partial<Record<AccessAreaId, AreaLevel>>;
}

export function AccessEditor({
  reading,
  focusArea,
  onClose,
  onSaved,
  onByKind,
  initialLevels,
  submit,
  raisesToo,
  presets,
}: {
  reading: AccessReadingLike;
  /**
   * Open on this area (a "Who can do what" cell's Change): its row is
   * scrolled into view, marked, and its level control takes the focus.
   */
  focusArea?: AccessAreaId;
  onClose: () => void;
  /** After a save (applied or proposed), with what the pod answered. */
  onSaved?: (outcome: AccessChangeOutcome) => void;
  /** "By kind…": the key editor's exact rows; absent = not offered. */
  onByKind?: () => void;
  /** The levels the controls start at (absent = what it has now). */
  initialLevels?: LevelMap;
  /**
   * Save through the caller's door instead of `access.change` (an access
   * request's "Allow less…" saves through `access.requests.allow`).
   */
  submit?: (args: AccessEditorSubmit) => Promise<AccessChangeOutcome>;
  /**
   * What the computer's limit gains with these levels that its area levels
   * cannot say (an access request's own permissions), in sentences. Any
   * sentence is said above Save, and Save then raises the limit.
   */
  raisesToo?: (
    changed: Partial<LevelMap>,
    areasRaised: Partial<LevelMap>
  ) => readonly string[];
  /**
   * The preset row above the areas ("Allow less…": what it asks for, Read &
   * suggest): only presets this door can store, i.e. levels. Absent = none.
   */
  presets?: {
    readonly label: string;
    readonly customNote?: string;
    readonly options: readonly LevelPreset[];
  };
}) {
  const t = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const change = useChangeAccess();
  const start = useMemo(() => startingLevels(reading), [reading]);
  const [levels, setLevels] = useState<LevelMap>(initialLevels ?? start);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const pending = change.isPending || submitting;
  const summary = editorSummary(t, reading, levels, locale);
  const alsoRaised = raisesToo?.(summary.changed, summary.raise) ?? [];
  const words = Object.fromEntries(
    AREA_LEVELS.map((l) => [l, areaLevelLabel(l, locale)])
  ) as Record<AreaLevel, string>;
  const focusedOnce = useRef(false);
  // Once, when the asked row is in the page: after the dialog's own focus on
  // open (react-aria focuses the dialog in an effect; two frames run after
  // it), move to that row's chosen level, the way arrows then move it.
  const focusRow = useCallback((li: HTMLLIElement | null) => {
    if (!li || focusedOnce.current) return;
    focusedOnce.current = true;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        li.scrollIntoView({ block: "center" });
        const radio =
          li.querySelector<HTMLInputElement>('input[type="radio"]:checked') ??
          li.querySelector<HTMLInputElement>('input[type="radio"]');
        radio?.focus({ preventScroll: true });
      })
    );
  }, []);

  async function send(): Promise<AccessChangeOutcome> {
    const raiseComputer =
      Object.keys(summary.raise).length > 0 || alsoRaised.length > 0;
    if (submit) {
      setSubmitting(true);
      try {
        return await submit({
          levels: summary.changed,
          raiseComputer,
          areasRaised: summary.raise,
        });
      } finally {
        setSubmitting(false);
      }
    }
    return change.mutateAsync({
      holder: {
        kind: reading.holder.kind as
          "agent" | "computer" | "device" | "key" | "app" | "member",
        id: reading.holder.id,
      },
      change: {
        kind: "areas",
        levels: summary.changed,
        ...(raiseComputer ? { raiseComputer: true } : {}),
      },
    });
  }

  async function save() {
    if (!summary.canSave || pending) return;
    setError(null);
    try {
      const out = await send();
      void utils.access.forHolder.invalidate();
      void utils.apiKeys.list.invalidate();
      void utils.apiKeys.adminListAll.invalidate();
      if (out.status === "proposed") {
        addToast({
          title: t("access.editor.proposed"),
          color: "default",
          endContent: out.proposalId ? (
            <Button
              as={Link}
              href={navHref("review", { focus: out.proposalId })}
              size="sm"
              variant="flat"
              radius="md"
            >
              {t("access.editor.review")}
            </Button>
          ) : undefined,
        });
      } else {
        addToast({ title: t("access.editor.saved"), color: "default" });
      }
      onSaved?.({
        status: out.status,
        proposalId: out.proposalId,
        rewiden: out.rewiden,
      });
      onClose();
    } catch (err) {
      if (
        redirectToLoginIfUnauthorized(
          err as { data?: { code?: string | null } | null } | null
        )
      )
        return;
      setError(t("access.editor.failed"));
    }
  }

  const ceiling = reading.ceiling;
  return (
    <Modal
      isOpen
      onOpenChange={(open) => !open && onClose()}
      size="2xl"
      scrollBehavior="inside"
    >
      <ModalContent>
        <ModalHeader className="text-[15px]">
          {t("access.editor.title", { name: reading.holder.name })}
        </ModalHeader>
        <ModalBody className="gap-1">
          {presets && presets.options.length > 0 ? (
            <div className="pb-3">
              <PresetRadio
                label={presets.label}
                options={presets.options}
                value={
                  presets.options.find((o) => sameLevels(o.levels, levels))
                    ?.id ?? null
                }
                customNote={presets.customNote}
                isDisabled={pending}
                onChange={(id) => {
                  const next = presets.options.find((o) => o.id === id);
                  if (next) setLevels({ ...next.levels });
                }}
                testId="access-editor-presets"
              />
            </div>
          ) : null}
          <ul className="flex flex-col divide-y divide-foreground/[0.06]">
            {ACCESS_AREAS.map((area) => {
              const cap = ceiling?.levels[area.id];
              const offered = offeredLevels(area.id, reading);
              const tick =
                ceiling && cap && cap !== "full"
                  ? {
                      after: cap,
                      label: t("access.editor.ceiling.mark", {
                        computer: ceiling.source.name,
                      }),
                    }
                  : null;
              const capped =
                ceiling && cap && offered.length < AREA_LEVELS.length;
              const asked = area.id === focusArea;
              return (
                <li
                  key={area.id}
                  ref={asked ? focusRow : undefined}
                  data-asked-area={asked ? "" : undefined}
                  className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2${
                    asked ? " -mx-2 rounded-md bg-primary/[0.06] px-2" : ""
                  }`}
                >
                  <span className="min-w-36 text-[13px] font-medium text-foreground">
                    {areaWord(t, area.id)}
                  </span>
                  <SegmentedLevelControl
                    label={t("access.editor.level", {
                      area: areaWord(t, area.id),
                      name: reading.holder.name,
                    })}
                    levels={offered}
                    level={levels[area.id]}
                    words={words}
                    quiet="none"
                    tick={tick}
                    onChange={(l) =>
                      setLevels((prev) => ({ ...prev, [area.id]: l }))
                    }
                  />
                  {tick && levelAbove(levels[area.id], cap!) ? (
                    <CeilingDoor
                      label={tick.label}
                      href={sourceHref(ceiling!.source)}
                    />
                  ) : null}
                  {capped ? (
                    <span className="basis-full text-right text-[11.5px] text-foreground/65">
                      {t("access.editor.ceiling.cant", {
                        computer: ceiling!.source.name,
                        level: areaLevelLabel(cap!, locale),
                      })}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {onByKind ? (
            <div>
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={onByKind}
                className="px-0 text-[12.5px] text-foreground/75"
              >
                {t("access.editor.byKind")}
              </Button>
            </div>
          ) : null}
        </ModalBody>
        <ModalFooter className="flex-col items-stretch gap-2">
          <div
            className="flex flex-col gap-0.5 text-[12.5px] text-foreground/85"
            aria-live="polite"
            data-testid="access-change-sentence"
          >
            {[...alsoRaised, ...summary.sentences].map((s, i) => (
              <p key={i}>{s}</p>
            ))}
          </div>
          {error ? (
            <p role="alert" className="text-[12.5px] text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="flat" radius="md" onPress={onClose}>
              {t("access.editor.cancel")}
            </Button>
            {summary.canSave ? (
              <Button
                size="md"
                color="primary"
                radius="md"
                isLoading={pending}
                onPress={() => void save()}
              >
                {t("access.editor.save")}
              </Button>
            ) : null}
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** The computer whose limit rises, as a door to it. */
function CeilingDoor({ label, href }: { label: string; href: string | null }) {
  const cls = "text-[11.5px] text-foreground/70";
  return href ? (
    <Link
      href={href}
      className={`${cls} rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      ┊ {label}
    </Link>
  ) : (
    <span className={cls}>┊ {label}</span>
  );
}
