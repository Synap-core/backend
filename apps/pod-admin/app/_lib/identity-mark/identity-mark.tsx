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
  xs: { box: "h-5 w-5 text-[9px]", plate: "rounded-md", glyph: 11 },
  sm: { box: "h-7 w-7 text-[11px]", plate: "rounded-lg", glyph: 14 },
  md: { box: "h-10 w-10 text-[14px]", plate: "rounded-xl", glyph: 20 },
  lg: { box: "h-12 w-12 text-[16px]", plate: "rounded-xl", glyph: 24 },
} as const;

/**
 * What the place is, by SHAPE, so a space and a project with one name are told
 * apart without opening them, in any colour: a space is a home (an arch), a
 * project a plate. Never by colour alone (founder, 26 Dec 2026).
 */
export type PlaceKind = "workspace" | "project";

/**
 * THE arch, one definition for every size, in parts of the square box a mark
 * stands in: 4 wide to 5 high, a true half circle on top, lower corners two
 * ninths of its width. It covers the same area as the project's plate and
 * rises an eighth past the box, half above and half below, so a row never
 * grows and names stay in line. What it holds sits a little low, under the
 * round. (`rounded-t-full` would not do: the browser then shrinks the lower
 * corners to nothing.)
 */
const ARCH =
  "h-[112.5%] w-[90%] rounded-[50%_50%_22.222%_22.222%/40%_40%_17.778%_17.778%] pt-[6.5%] text-[0.94em]";

/** An M or a W beside another broad letter: smaller, to keep the same air. */
const BROAD = /[MW].*[MWOQG]|[OQG].*[MW]/;

function plateShape(kind: PlaceKind, size: keyof typeof SIZE): string {
  return kind === "workspace" ? ARCH : `h-full w-full ${SIZE[size].plate}`;
}

const BOX = "flex shrink-0 items-center justify-center";

/** The mark's own shape while its place is read. */
export function IdentityMarkSkeleton({
  kind,
  size = "md",
}: {
  kind: PlaceKind;
  size?: keyof typeof SIZE;
}) {
  return (
    <span aria-hidden className={`${BOX} ${SIZE[size].box}`}>
      <span
        className={`${plateShape(kind, size)} shimmer-pulse bg-foreground/[0.08]`}
      />
    </span>
  );
}

export function IdentityMark({
  kind,
  place,
  size = "md",
  flush = false,
}: {
  kind: PlaceKind;
  place: IdentityMarkInput;
  size?: keyof typeof SIZE;
  /** Stands above text: its left edge on the text's. Else centred in its box. */
  flush?: boolean;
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
      className={`flex shrink-0 items-center ${flush ? "justify-start" : "justify-center"} ${SIZE[size].box}`}
    >
      <span
        data-place-kind={kind}
        data-mark={
          Glyph ? "glyph" : face.kind === "emoji" ? "emoji" : "initials"
        }
        // Inside a button (`EditableIdentityMark`) hover and focus take the
        // mark's own shape.
        className={`${BOX} font-semibold ${plateShape(kind, size)} group-data-[hover=true]/mark:ring-2 group-data-[hover=true]/mark:ring-foreground/25 group-data-[focus-visible=true]/mark:outline group-data-[focus-visible=true]/mark:outline-2 group-data-[focus-visible=true]/mark:outline-offset-2 group-data-[focus-visible=true]/mark:outline-focus`}
        style={style}
      >
        {face.kind === "emoji" ? (
          <span>{face.emoji}</span>
        ) : Glyph ? (
          <Glyph size={SIZE[size].glyph} strokeWidth={2.25} />
        ) : (
          <span className={BROAD.test(face.initials) ? "text-[0.8em]" : ""}>
            {face.initials}
          </span>
        )}
      </span>
    </span>
  );
}
