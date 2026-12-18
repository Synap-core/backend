/**
 * `@synap-core/types/palette`: what every palette (the ⌘K input) shares,
 * pure. Today the Enter rule and its routes (`enter.ts`).
 */
export {
  PALETTE_ANSWER_SECTION,
  PALETTE_DOOR_SECTIONS,
  PALETTE_STRONG_MATCH_MIN_CHARS,
  isStrongMatch,
  paletteEnterIndex,
  paletteRouteOf,
  type PaletteEnterRoute,
  type PaletteEnterRow,
  type PaletteEnterRule,
} from "./enter.js";
