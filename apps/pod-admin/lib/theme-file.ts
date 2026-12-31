/**
 * The pod-admin THEME FILE: one stylesheet that re-skins the console.
 *
 * A person (or a brand) writes ONE css file of custom properties; this module
 * validates it and compiles it into the stylesheet the root layout injects after
 * the app's own CSS. It never serves their css as written: the file is PARSED,
 * every declaration is checked, and the output is re-serialised from the parsed
 * data, so nothing in it can reach a selector, an image, a url or another
 * stylesheet. A file with any error is refused whole (the console keeps its
 * default look and says why in the server log), never half applied.
 *
 * FORMAT (see themes/README.md)
 *   :root  { ... }   both modes
 *   .light { ... }   light mode only
 *   .dark  { ... }   dark mode only
 * Declarations are `--synap-*` (the token SSOT of `app/synap-tokens.css`, only
 * names that file declares) or `--pa-*` (the console's own look tokens, below).
 *
 * WHY IT RE-DERIVES THE HEROUI PALETTE
 * Colours are not read from `--synap-*` by the components: HeroUI's classes read
 * `--heroui-*` (an `H S% L%` triplet), baked at BUILD time from the tokens by
 * `tailwind.config.ts`. A runtime skin therefore has to rebuild those triplets
 * from the same tokens with the same function (`heroUIColors`), so the build-time
 * and the runtime look can never disagree on how a token becomes a colour.
 * Colours HeroUI needs must be `#rrggbb` or `rgb()/rgba()` (it cannot parse a
 * `color-mix()`); every other token may be any css value.
 */

import {
  contrastRatio,
  heroUIColors,
  parseColor,
  readTokens,
  type ThemeMode,
  type Tokens,
} from "./ochre-theme";
import { COMPILED_THEME_SELECTORS } from "./theme-frame";

/** The most a theme file may weigh. */
export const MAX_THEME_BYTES = 32 * 1024;

/**
 * The console's own look tokens (the part of a skin that is not colour).
 * Each is applied by `compileTheme`, or read by a class in `globals.css` /
 * `tailwind.config.ts`; none is free-form.
 */
export const PA_TOKENS = {
  /**
   * ONE dial for every other corner: Tailwind's fixed `rounded-sm|md|lg|xl|2xl|3xl`
   * (580 uses) are multiplied by it. 1 = the corners as written, 1.75 = the Modern look (the default).
   */
  "pa-radius-scale": "scale",
  /** HeroUI's three radii (pane / card / inner): `rounded-small|medium|large`. */
  "pa-radius-small": "radius",
  "pa-radius-medium": "radius",
  "pa-radius-large": "radius",
  /** Font stacks: names only, no functions. */
  "pa-font-sans": "font",
  "pa-font-heading": "font",
  "pa-font-mono": "font",
  /** Motion: the default `transition-*` easing, duration and press feedback. */
  "pa-ease": "any",
  "pa-ease-spring": "any",
  "pa-dur-fast": "any",
  "pa-dur-base": "any",
  "pa-dur-slow": "any",
  "pa-press-scale": "any",
  /** The page's background field: any css background-image (gradients), per mode. */
  "pa-bloom": "any",
  /** The fill of the top bar and the side nav (`.pa-chrome`); they blur like glass. */
  "pa-chrome-fill": "any",
  /** Glass: the `.pa-glass` backdrop (globals.css) reads these. */
  "pa-glass-blur": "any",
  "pa-glass-saturate": "any",
} as const;

type PaToken = keyof typeof PA_TOKENS;

/**
 * Look tokens that existed and were removed. A theme saved while they were valid
 * (the pod keeps the admin's text as written) must keep compiling after an
 * upgrade, so they are accepted and ignored, never an error: a removed token
 * silently dropping a whole theme to the default look is the worst way to
 * deprecate. Add a name here when you remove a token from PA_TOKENS.
 */
export const REMOVED_PA_TOKENS: ReadonlySet<string> = new Set([
  "--pa-glass-fill", // removed with the glass-as-backdrop-only change (#2078 follow-up)
  "--pa-glass-edge",
]);

/**
 * THE mapping from a console look token to the frame token that means the same
 * (names without their `--` / `--synap-` prefix). A renderer frame receives
 * `--synap-*` only (`lib/theme-frame.ts`), so a look value reaches it through
 * this table and nowhere else. A theme that sets the `--synap-*` name itself
 * still wins. With no theme, the motion, press and glass names here default
 * to their frame token (`app/globals.css`): one name per value. No frame token
 * means the same as `--pa-radius-scale`, `--pa-bloom` or `--pa-chrome-fill`.
 */
export const PA_FRAME_TOKENS = {
  "pa-radius-small": "radius-xs", // inner
  "pa-radius-medium": "radius-container", // a card or panel in flow
  "pa-radius-large": "radius-floating", // popover, menu, dialog
  "pa-font-sans": "font-body",
  "pa-font-heading": "font-heading",
  "pa-font-mono": "font-mono",
  "pa-ease": "ease-standard",
  "pa-ease-spring": "ease-spring",
  "pa-dur-fast": "duration-fast",
  "pa-dur-base": "duration-base",
  "pa-dur-slow": "duration-slow",
  "pa-press-scale": "press-scale",
  "pa-glass-blur": "glass-blur",
  "pa-glass-saturate": "glass-saturate",
} as const satisfies Partial<Record<PaToken, string>>;

/** The token radii `--pa-radius-scale` multiplies (never the pill). */
const SCALED_RADII = [
  "radius-xs",
  "radius-1",
  "radius-container",
  "radius-floating",
  "radius-4",
  "radius-5",
  "radius-overlay",
  "radius-modal",
];

/**
 * The spatial materials the token SSOT writes as ochre literals, each with the
 * theme colour it follows when a theme sets that colour and not the material.
 */
const MATERIAL_SOURCES: Record<string, string> = {
  "spatial-surface-raised": "background-surface",
  "spatial-input-surface": "background-surface",
  "spatial-input-surface-hover": "background-hover",
  "spatial-surface-strong": "paper",
  "spatial-modal-surface": "paper",
  "spatial-surface-paper-2": "paper",
  "spatial-atmos-1": "background",
  "spatial-atmos-2": "background",
  "spatial-atmos-3": "background",
};

type Decls = Record<string, string>;
export type ThemeFile = { root: Decls; light: Decls; dark: Decls };

export type ThemeResult =
  | { ok: true; css: string; warnings: string[] }
  | { ok: false; errors: string[] };

const SELECTORS: Record<string, keyof ThemeFile> = {
  ":root": "root",
  html: "root",
  ".light": "light",
  "html.light": "light",
  ":root.light": "light",
  '[data-theme="light"]': "light",
  ".dark": "dark",
  "html.dark": "dark",
  ":root.dark": "dark",
  '[data-theme="dark"]': "dark",
};

/** Functions a value may never call: each can fetch something or run script. */
const FORBIDDEN_VALUE =
  /url\s*\(|image-set\s*\(|image\s*\(|element\s*\(|expression\s*\(|javascript:|@import|\\|<|>|\{|\}|;|!/i;
const ALLOWED_CHARS = /^[\w\s#%.,()"'/+*:-]*$/;
/** One font family, trimmed: quoted, or a bare name. */
const FONT_FAMILY = /^(?:"[^"]+"|'[^']+'|[A-Za-z0-9 _-]+)$/;
/** A stack's families: split on the commas that sit outside quotes. */
const isFontStack = (value: string): boolean =>
  (value.match(/"[^"]*"|'[^']*'|[,"']|[^"',]+/g) ?? [])
    .reduce<string[]>(
      (families, part) => {
        if (part === ",") families.push("");
        else families[families.length - 1] += part;
        return families;
      },
      [""]
    )
    .every((family) => family !== "" && FONT_FAMILY.test(family.trim() || " "));
const SCALE = /^\d+(?:\.\d+)?$/;
const RADIUS = /^\d+(?:\.\d+)?(?:px|rem|em)$/;

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The `--synap-*` names the token SSOT declares. */
export function declaredSynapTokens(mirrorCss: string): Set<string> {
  const names = new Set<string>();
  for (const m of stripComments(mirrorCss).matchAll(
    /(--synap-[a-z0-9-]+)\s*:/g
  )) {
    names.add(m[1]);
  }
  return names;
}

function balanced(value: string): boolean {
  let depth = 0;
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")" && --depth < 0) return false;
  }
  const count = (q: string) => value.split(q).length - 1;
  return depth === 0 && count('"') % 2 === 0 && count("'") % 2 === 0;
}

function checkValue(name: string, value: string): string | null {
  if (value.length === 0 || value.length > 400)
    return "empty or longer than 400 characters";
  if (FORBIDDEN_VALUE.test(value))
    return "uses a url(), an image function, a backslash, a bracket, `;` or `!`";
  if (!ALLOWED_CHARS.test(value))
    return "has a character a token value never needs";
  if (!balanced(value)) return "has unbalanced parentheses or quotes";
  for (const ref of value.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)) {
    if (!/^--(synap|pa)-/.test(ref[1]))
      return `reads ${ref[1]}: a theme may only read --synap-* and --pa-* tokens`;
  }
  const kind = name.startsWith("--pa-")
    ? PA_TOKENS[name.slice(2) as PaToken]
    : "any";
  if (kind === "radius" && !RADIUS.test(value))
    return "a radius is a length such as 12px or 0.75rem";
  if (kind === "scale" && !(SCALE.test(value) && +value >= 0.5 && +value <= 3))
    return "a corner scale is a number from 0.5 to 3 (1 = the corners as written, 1.75 = the Modern look)";
  if (kind === "font" && !isFontStack(value))
    return 'a font stack lists family names only, e.g. "SF Pro Text", system-ui, sans-serif';
  return null;
}

/** Parse a theme file into its three blocks; every problem is named, none throws. */
export function parseThemeFile(
  css: string,
  known: ReadonlySet<string>
): { file: ThemeFile; errors: string[] } {
  const errors: string[] = [];
  const file: ThemeFile = { root: {}, light: {}, dark: {} };
  if (Buffer.byteLength(css, "utf8") > MAX_THEME_BYTES) {
    return {
      file,
      errors: [`the file is larger than ${MAX_THEME_BYTES / 1024} KiB`],
    };
  }
  const clean = stripComments(css);
  if (/@/.test(clean))
    errors.push(
      "at-rules (@import, @media, @font-face...) are not allowed: a theme holds tokens only"
    );
  const blocks = [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const leftover = clean.replace(/([^{}]+)\{([^{}]*)\}/g, "").trim();
  if (leftover) errors.push(`text outside a block: "${leftover.slice(0, 40)}"`);
  if (blocks.length === 0 && !leftover)
    errors.push("the file declares nothing");
  for (const [, rawSelector, body] of blocks) {
    const selector = rawSelector.trim().replace(/\s+/g, " ");
    const target = SELECTORS[selector];
    if (!target) {
      errors.push(
        `selector "${selector.slice(0, 40)}" is not allowed (use :root, .light or .dark)`
      );
      continue;
    }
    for (const decl of body.split(";")) {
      if (!decl.trim()) continue;
      const colon = decl.indexOf(":");
      if (colon < 0) {
        errors.push(`"${decl.trim().slice(0, 40)}" is not a declaration`);
        continue;
      }
      const name = decl.slice(0, colon).trim();
      // A long value may wrap over lines: one space, so the output is one line.
      const value = decl
        .slice(colon + 1)
        .replace(/\s+/g, " ")
        .trim();
      if (name.startsWith("--synap-")) {
        if (!known.has(name)) {
          errors.push(
            `${name} is not a token of the SSOT (app/synap-tokens.css)`
          );
          continue;
        }
      } else if (name.startsWith("--pa-")) {
        if (REMOVED_PA_TOKENS.has(name)) continue; // valid once: accepted, ignored
        if (!(name.slice(2) in PA_TOKENS)) {
          errors.push(
            `${name} is not a console look token (see themes/README.md for the list)`
          );
          continue;
        }
        if (
          PA_TOKENS[name.slice(2) as PaToken] !== "any" &&
          target !== "root"
        ) {
          errors.push(`${name} is the same in both modes: declare it in :root`);
          continue;
        }
      } else {
        errors.push(
          `${name}: only --synap-* and --pa-* custom properties are allowed`
        );
        continue;
      }
      const problem = checkValue(name, value);
      if (problem) {
        errors.push(`${name}: ${problem}`);
        continue;
      }
      file[target][name] = value;
    }
  }
  return { file, errors: [...new Set(errors)] };
}

const synapOnly = (decls: Decls): Tokens => {
  const out: Tokens = {};
  for (const [name, value] of Object.entries(decls)) {
    if (name.startsWith("--synap-")) out[name.slice("--synap-".length)] = value;
  }
  return out;
};

/** `#rrggbb` as HeroUI's `H S% L%` (2 decimals, as @heroui/theme writes it). */
export function hslTriplet(hex: string): string {
  const { r, g, b } = parseColor(hex);
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const f = (n: number) => Math.round(n * 100) / 100;
  return `${f(h)} ${f(s * 100)}% ${f(l * 100)}%`;
}

/** `--heroui-<name>` for every colour HeroUI builds (DEFAULT is the bare name). */
export function herouiVars(colors: ReturnType<typeof heroUIColors>): Decls {
  const out: Decls = {};
  for (const [key, value] of Object.entries(colors)) {
    if (typeof value === "string") {
      out[`--heroui-${key}`] = hslTriplet(value);
      continue;
    }
    for (const [sub, color] of Object.entries(value)) {
      out[sub === "DEFAULT" ? `--heroui-${key}` : `--heroui-${key}-${sub}`] =
        hslTriplet(color);
    }
  }
  return out;
}

/** The `--synap-*` values the console look tokens stand for (root only). */
function lookTokens(root: Decls, mirrorCss: string): Decls {
  const out: Decls = {};
  const scale = Number(root["--pa-radius-scale"] ?? 1);
  if (scale !== 1) {
    const base = readTokens(mirrorCss, "dark");
    for (const name of SCALED_RADII) {
      const px = /^(\d+(?:\.\d+)?)px$/.exec(base[name] ?? "")?.[1];
      if (px)
        out[`--synap-${name}`] = `${Math.round(+px * scale * 100) / 100}px`;
    }
  }
  for (const [pa, synap] of Object.entries(PA_FRAME_TOKENS)) {
    const value = root[`--${pa}`];
    if (value) out[`--synap-${synap}`] = value;
  }
  return out;
}

/** The materials one block's colours carry along (`MATERIAL_SOURCES`). */
function materials(block: Decls, root: Decls): Decls {
  const out: Decls = {};
  for (const [material, source] of Object.entries(MATERIAL_SOURCES)) {
    const name = `--synap-${material}`;
    if (!block[`--synap-${source}`] || block[name] || root[name]) continue;
    out[name] = `var(--synap-${source})`;
  }
  return out;
}

const MODES: readonly ThemeMode[] = ["light", "dark"];

/** The readable-pair floors: the same ones `__tripwires__/ochre-tokens.test.ts` pins for the shipped tokens. */
function contrastErrors(
  mode: ThemeMode,
  c: ReturnType<typeof heroUIColors>
): string[] {
  const errors: string[] = [];
  const need = (label: string, a: string, b: string, floor = 4.5) => {
    const ratio = contrastRatio(a, b);
    if (ratio < floor)
      errors.push(
        `${mode}: ${label} is ${ratio.toFixed(2)}:1, it needs ${floor}:1`
      );
  };
  for (const key of [
    "primary",
    "secondary",
    "success",
    "warning",
    "danger",
  ] as const) {
    need(`text on a ${key} fill`, c[key].foreground, c[key].DEFAULT);
  }
  for (const key of ["success", "warning", "danger"] as const) {
    need(`${key} text on the page`, c[key].DEFAULT, c.background);
    need(`${key} text on a card`, c[key].DEFAULT, c.content1);
  }
  for (const ground of [
    "background",
    "content1",
    "content2",
    "content3",
    "content4",
  ] as const) {
    need(`ink on ${ground}`, c.foreground, c[ground]);
  }
  need("the focus ring on the page", c.focus, c.background, 3);
  return errors;
}

const serialise = (selector: string, decls: Decls): string => {
  const lines = Object.entries(decls).map(([n, v]) => `  ${n}: ${v};`);
  return lines.length ? `${selector} {\n${lines.join("\n")}\n}\n` : "";
};

/**
 * Validate a theme file against the SSOT mirror and compile it to the stylesheet
 * the layout injects. `:root:root` / `:root.light` / `:root.dark` outrank the
 * SSOT's `:root`, `.light`, `.dark` and HeroUI's own blocks whatever the order.
 */
export function compileTheme(themeCss: string, mirrorCss: string): ThemeResult {
  const { file, errors } = parseThemeFile(
    themeCss,
    declaredSynapTokens(mirrorCss)
  );
  if (errors.length) return { ok: false, errors };

  const colorBlocks: Record<ThemeMode, Decls> = { light: {}, dark: {} };
  for (const mode of MODES) {
    const tokens = {
      ...readTokens(mirrorCss, mode),
      ...synapOnly(file.root),
      ...synapOnly(file[mode]),
    };
    let colors: ReturnType<typeof heroUIColors>;
    try {
      colors = heroUIColors(tokens);
    } catch (error) {
      return {
        ok: false,
        errors: [
          `${mode}: ${error instanceof Error ? error.message : String(error)} (colours the console derives from must be #rrggbb or rgb()/rgba())`,
        ],
      };
    }
    errors.push(...contrastErrors(mode, colors));
    colorBlocks[mode] = herouiVars(colors);
  }
  if (errors.length) return { ok: false, errors };

  const radii: Decls = {};
  const fonts: Decls = {};
  for (const [name, value] of Object.entries(file.root)) {
    if (name.startsWith("--pa-radius-"))
      radii[`--heroui-radius-${name.slice("--pa-radius-".length)}`] = value;
    if (name.startsWith("--pa-font-"))
      fonts[`--font-${name.slice("--pa-font-".length)}`] = value;
  }

  // A theme that sets a font by its token and not by its look token still
  // dresses the console.
  for (const face of ["sans", "heading", "mono"] as const) {
    const token = file.root[`--synap-${PA_FRAME_TOKENS[`pa-font-${face}`]}`];
    if (token) fonts[`--font-${face}`] ??= token;
  }

  const css =
    `/* pod-admin theme file, compiled: do not edit */\n` +
    serialise(COMPILED_THEME_SELECTORS.root, {
      ...lookTokens(file.root, mirrorCss),
      ...materials(file.root, file.root),
      ...file.root,
      ...radii,
      ...fonts,
    }) +
    serialise(COMPILED_THEME_SELECTORS.light, {
      ...materials(file.light, file.root),
      ...file.light,
      ...colorBlocks.light,
    }) +
    serialise(COMPILED_THEME_SELECTORS.dark, {
      ...materials(file.dark, file.root),
      ...file.dark,
      ...colorBlocks.dark,
    });
  return { ok: true, css, warnings: [] };
}
