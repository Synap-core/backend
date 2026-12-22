/**
 * The wash behind the lens header's names (design note 39964291 §2, header
 * style A). PURE: slots in, one CSS `background` out.
 *
 * Every place has an identity slot 1–12 (the stored choice, else derived from
 * its id), so there is no "no colour" case. The wash is that colour MIXED AT
 * MOST `LENS_WASH_MIX` into the header ground, never a fill, so the bar's ink
 * stays above AA (4.5:1) for any slot, alone or beside any other (pinned over
 * all 12 slots × light and dark by `lens-wash.test.ts`). Two colours blend in
 * OKLab, not along the hue wheel: two clashing slots pass through a calm,
 * slightly grey middle, never a muddy third hue. It fades to the plain header
 * before Search, so Search and the avatar sit on the neutral ground.
 *
 * Same slot for project and space: one colour, no gradient. One place: its
 * colour fading out. The pod (no place): no wash.
 */

/** The strongest share of an identity colour in the wash. A bound, not a taste. */
export const LENS_WASH_MIX = 0.24;

/** Where the project's colour has become the space's (of the wash's width). */
const PAIR_STOP = 45;

export interface LensWash {
  /** A CSS `background` value; reads only `--synap-identity-N` tokens. */
  background: string;
  /** The slots it blends, project first. */
  slots: number[];
}

const stop = (slot: number): string =>
  `color-mix(in oklab, var(--synap-identity-${slot}) ${Math.round(
    LENS_WASH_MIX * 100
  )}%, transparent)`;

export function lensWash(
  projectSlot: number | null,
  spaceSlot: number | null
): LensWash | null {
  if (projectSlot === null && spaceSlot === null) return null;
  const slots =
    projectSlot !== null && spaceSlot !== null && projectSlot !== spaceSlot
      ? [projectSlot, spaceSlot]
      : [(projectSlot ?? spaceSlot) as number];
  const stops =
    slots.length === 2
      ? `${stop(slots[0])} 0%, ${stop(slots[1])} ${PAIR_STOP}%, transparent 100%`
      : `${stop(slots[0])} 0%, transparent 100%`;
  return {
    background: `linear-gradient(in oklab 90deg, ${stops})`,
    slots,
  };
}
