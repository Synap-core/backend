/**
 * The console's named text sizes: `type-<name>`.
 *
 * NOT a new scale. The names are the shared type ROLES (`--synap-type-<role>-*`,
 * synap-app `design-tokens` README "Spacing & type"), plus `meta` for the shared
 * 12px step (`--synap-text-xs`, "secondary meta"), which has no role yet. The
 * values are read from `app/synap-tokens.css`, so a theme file retunes them.
 *
 * | class          | px | hand-set sizes it replaces (today's `text-[Npx]`) |
 * |----------------|----|---------------------------------------------------|
 * | type-label     | 11 | 8.5, 9, 10, 10.5, 11                              |
 * | type-meta      | 12 | 11.5, 12, 12.5                                    |
 * | type-caption   | 13 | 13, 13.5                                          |
 * | type-row-title | 14 | 14                                                |
 * | type-body      | 15 | 14.5, 15, 15.5                                    |
 * | type-heading   | 17 | 16, 17                                            |
 * | type-title     | 20 | 18, 20, 22                                        |
 * | type-display   | 28 | 24, 26, 40                                        |
 *
 * A class sets the SIZE ONLY, like the `text-[Npx]` it replaces: weight, line
 * height, family and case stay with `font-*` / `leading-*` utilities.
 *
 * Why `type-` and not `text-`: HeroUI merges `className` with tailwind-merge,
 * which reads an unknown `text-caption` as a COLOUR and would silently drop
 * either the size or the component's text colour. It leaves `type-*` alone.
 */
export const TYPE_SCALE = [
  { name: "label", token: "--synap-type-label-size", upTo: 11 },
  { name: "meta", token: "--synap-text-xs", upTo: 12.5 },
  { name: "caption", token: "--synap-type-caption-size", upTo: 13.5 },
  { name: "row-title", token: "--synap-type-row-title-size", upTo: 14 },
  { name: "body", token: "--synap-type-body-size", upTo: 15.5 },
  { name: "heading", token: "--synap-type-heading-size", upTo: 17 },
  { name: "title", token: "--synap-type-title-size", upTo: 22 },
  { name: "display", token: "--synap-type-display-size", upTo: Infinity },
] as const;

/** The Tailwind utilities (`.type-meta { font-size: … }`), for the config. */
export const typeScaleUtilities: Record<string, { "font-size": string }> =
  Object.fromEntries(
    TYPE_SCALE.map((s) => [
      `.type-${s.name}`,
      { "font-size": `var(${s.token})` },
    ])
  );

/** The class that replaces a hand-set size of `px`. */
export function typeClassFor(px: number): string {
  const step = TYPE_SCALE.find((s) => px <= s.upTo) ?? TYPE_SCALE.at(-1)!;
  return `type-${step.name}`;
}
