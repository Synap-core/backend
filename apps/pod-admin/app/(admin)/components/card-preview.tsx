"use client";

/**
 * A card's thumbnail and a row's type glyph, ONE component for Documents,
 * Views and Pages (founder, 20 Dec 2026). The type's mark and tone come from
 * `typeMark` (the vocabulary door's glyph and word, `objectMark`, and its
 * tone, `resolveObjectTone`); the thumbnail is honest about its state
 * (`resolvePreviewState`): a skeleton in the content's shape while a real
 * preview source is read (and for a few seconds only), the picture where a
 * source gave one, otherwise the type's large mark on its tint with
 * "No preview". The type word is always drawn with the mark: colour is never
 * the only cue.
 *
 * The preview is a picture, never a control: the box is hidden from
 * assistive tech (the card's name and its chip word are the door).
 */
import type { LucideIcon } from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import {
  objectToneVars,
  resolveObjectTone,
  type ObjectTone,
} from "@synap-core/types/vocabulary";
import { useT } from "../../../lib/i18n/locale-provider";
import { objectMark } from "../../_lib/object/kind-icon";
import {
  PREVIEW_GIVE_UP_MS,
  resolvePreviewState,
  skeletonShapeOf,
  type CardKind,
  type PreviewSourceStatus,
  type PreviewState,
  type SkeletonShape,
} from "./card-preview-model";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export interface TypeMark {
  Icon: LucideIcon;
  /** The type's word from the vocabulary ("Table", "HTML artifact"). */
  word: string;
  tone: ObjectTone;
  /** The tone's fill token: a mark's colour (glyph, edge, wash). */
  color: string;
  shape: SkeletonShape;
}

/**
 * The type mark of a document (its format) or a view (its layout): glyph and
 * word from the one vocabulary door, tone and skeleton shape from the model.
 */
export function typeMark(
  kind: CardKind,
  subtype?: string | null,
  /** The word the card's chip already says (a document's format label). */
  word?: string
): TypeMark {
  const mark = objectMark(kind, { subtype });
  const tone = resolveObjectTone(subtype);
  return {
    Icon: mark.Icon,
    word: word ?? mark.label,
    tone,
    color: objectToneVars(tone).fill,
    shape: skeletonShapeOf(kind, subtype),
  };
}

const wash = (color: string, pct = 14): CSSProperties => ({
  backgroundColor: `color-mix(in srgb, ${color} ${pct}%, transparent)`,
});

/** A type's small glyph chip for a list row: the glyph on its tone's wash. */
export function TypeGlyph({
  Icon,
  color,
}: {
  Icon: LucideIcon;
  color: string;
}) {
  return (
    <span
      aria-hidden
      data-type-glyph
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
      style={{ color, ...wash(color) }}
    >
      <Icon size={14} />
    </span>
  );
}

const BAR = "rounded bg-foreground/[0.09]";

/** The skeleton, drawn in the shape of the content it stands for. */
function Skeleton({ shape }: { shape: SkeletonShape }) {
  switch (shape) {
    case "lines":
      return (
        <div className="flex h-full flex-col gap-2 p-4">
          <div className={`${BAR} h-2.5 w-2/5`} />
          <div className={`${BAR} h-2 w-full`} />
          <div className={`${BAR} h-2 w-11/12`} />
          <div className={`${BAR} h-2 w-4/5`} />
          <div className={`${BAR} h-2 w-3/5`} />
        </div>
      );
    case "page":
      return (
        <div className="flex h-full flex-col gap-2 p-3">
          <div className={`${BAR} h-5 w-full`} />
          <div className="flex min-h-0 flex-1 gap-2">
            <div className={`${BAR} h-full w-1/3`} />
            <div className={`${BAR} h-full flex-1`} />
          </div>
        </div>
      );
    case "grid":
      return (
        <div className="grid h-full grid-cols-3 grid-rows-4 gap-1.5 p-3">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className={BAR} />
          ))}
        </div>
      );
    case "columns":
      return (
        <div className="grid h-full grid-cols-3 gap-2 p-3">
          {[3, 2, 1].map((cards, col) => (
            <div key={col} className="flex flex-col gap-1.5">
              {Array.from({ length: cards }).map((_, i) => (
                <div key={i} className={`${BAR} h-1/4 w-full`} />
              ))}
            </div>
          ))}
        </div>
      );
    case "calendar":
      return (
        <div className="grid h-full grid-cols-7 grid-rows-4 gap-1 p-3">
          {Array.from({ length: 28 }).map((_, i) => (
            <div key={i} className={BAR} />
          ))}
        </div>
      );
    default:
      return (
        <div className="flex h-full items-center justify-center p-4">
          <div className={`${BAR} h-3/5 w-3/5 rounded-xl`} />
        </div>
      );
  }
}

/** The thumbnail box for one state; pure, so each state is tested as drawn. */
export function CardPreviewView({
  state,
  mark,
  drawn,
  noPreview,
}: {
  state: PreviewState;
  mark: TypeMark;
  /** The picture a real source gave (state `drawn` only). */
  drawn?: ReactNode;
  noPreview: string;
}) {
  const { Icon, word, color } = mark;
  return (
    <div
      aria-hidden
      data-card-preview={state}
      className="relative h-32 overflow-hidden rounded-xl ring-1 ring-inset ring-foreground/[0.06]"
      style={state === "cant-draw" ? wash(color, 12) : undefined}
    >
      {state === "loading" && (
        <div className="h-full bg-foreground/[0.03] shimmer-pulse">
          <Skeleton shape={mark.shape} />
        </div>
      )}
      {state === "drawn" && drawn}
      {state === "cant-draw" && (
        <div className="flex h-full flex-col items-center justify-center gap-1.5">
          <Icon size={32} style={{ color }} aria-hidden />
          <span className="text-[12px] font-medium text-foreground">
            {word}
          </span>
          <span className="text-[11.5px] text-foreground">{noPreview}</span>
        </div>
      )}
    </div>
  );
}

/**
 * A card's thumbnail. `source` is what the card's read gave for a preview:
 * absent (`null`/`undefined`) when the read returns none, which is every
 * Documents, Views and Pages read today; then the card says "No preview" at
 * once. A pending source shows the skeleton and gives up after
 * `PREVIEW_GIVE_UP_MS`.
 */
export function CardPreview({
  mark,
  source,
  drawn,
}: {
  mark: TypeMark;
  source?: PreviewSourceStatus | null;
  /** The picture, drawn only when `source` is `ready`. */
  drawn?: ReactNode;
}) {
  const t = useT(CATALOGS);
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    if (source !== "pending") {
      setGaveUp(false);
      return;
    }
    const timer = setTimeout(() => setGaveUp(true), PREVIEW_GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [source]);
  return (
    <CardPreviewView
      state={resolvePreviewState(source, gaveUp)}
      mark={mark}
      drawn={drawn}
      noPreview={t("preview.none")}
    />
  );
}
