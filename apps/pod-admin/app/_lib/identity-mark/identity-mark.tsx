"use client";

/**
 * A place's mark drawn: its colour plate with its emoji, its glyph or its
 * initials (`identity-mark-model.ts`, the ProjectMark rule). A glyph this
 * bundle does not carry draws the initials, never a blank. The ink on the
 * plate is the paper, as ProjectMark's (light and dark per slot).
 *
 * Decorative (`aria-hidden`): the place's name is always drawn beside it.
 */

import type { CSSProperties } from "react";
import { glyphIcon } from "../object/kind-icon";
import {
  identityMarkFace,
  type IdentityMarkInput,
} from "./identity-mark-model";

const SIZE = {
  xs: { box: "h-5 w-5 rounded-md text-[9px]", glyph: 11 },
  sm: { box: "h-7 w-7 rounded-lg text-[11px]", glyph: 14 },
  md: { box: "h-10 w-10 rounded-xl text-[14px]", glyph: 20 },
  lg: { box: "h-12 w-12 rounded-xl text-[16px]", glyph: 24 },
} as const;

export function IdentityMark({
  place,
  size = "md",
}: {
  place: IdentityMarkInput;
  size?: keyof typeof SIZE;
}) {
  const face = identityMarkFace(place);
  const Glyph = face.kind === "glyph" ? glyphIcon(face.glyph) : null;
  const style: CSSProperties = {
    backgroundColor: face.color,
    color: "var(--synap-paper)",
  };
  return (
    <span
      aria-hidden
      data-mark={Glyph ? "glyph" : face.kind === "emoji" ? "emoji" : "initials"}
      className={`flex shrink-0 items-center justify-center font-semibold ${SIZE[size].box}`}
      style={style}
    >
      {face.kind === "emoji" ? (
        <span>{face.emoji}</span>
      ) : Glyph ? (
        <Glyph size={SIZE[size].glyph} strokeWidth={2.25} />
      ) : (
        face.initials
      )}
    </span>
  );
}
