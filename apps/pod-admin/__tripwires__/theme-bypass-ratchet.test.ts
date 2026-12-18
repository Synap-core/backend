import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Theme-bypass RATCHET (per file, can only go down).
 *
 * One theme file re-skins the console (`lib/theme-file.ts`, the readme in `themes/`),
 * but a theme only reaches what is tokenised. These literals ignore it:
 *   radius : `rounded-[..]`, `borderRadius` / `border-radius` with a length literal
 *   color  : `#hex`, `rgb()/rgba()/hsl()/hsla()` (not `hsl(var(--x))`)
 *   motion : `cubic-bezier(`, `duration-[`, `ease-[`, `transition:`/`animation:`
 *            holding a raw `200ms`/`0.3s`
 *   shadow : `shadow-[`
 * NOT counted (themed since #2078): the fixed `rounded-sm|md|lg|xl|2xl|3xl`
 * (they follow `--pa-radius-scale`) and HeroUI's `rounded-small|medium|large`.
 *
 * Same idea as synap-app `packages/design-tokens/scripts/check-*` (per-file
 * ceilings, only-lower update). pod-admin cannot import that package, so the
 * engine lives here; the baseline is `theme-bypass-baseline.json`.
 *
 * Counting rule: occurrences per file per category, comments stripped. It proves
 * "no file got worse than its own history"; it cannot see +1/-1 swaps inside one
 * file. Lower it as you remove literals:
 *   UPDATE_RATCHET=1 node_modules/.bin/vitest run __tripwires__/theme-bypass-ratchet.test.ts
 * (the update only LOWERS; a file that grew makes the run fail instead).
 */

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const BASELINE_PATH = join(
  APP_ROOT,
  "__tripwires__/theme-bypass-baseline.json"
);
const UPDATE = process.env.UPDATE_RATCHET === "1";

const CATEGORIES = ["radius", "color", "motion", "shadow"] as const;
type Category = (typeof CATEGORIES)[number];
type Counts = Partial<Record<Category, number>>;
type Baseline = Record<string, Counts>;

/** Scan roots, relative to the app. Config files outside them are not product UI. */
const ROOTS = ["app", "lib"];

/** Whole directories / names never scanned, each with its reason. */
const EXCLUDED_DIRS = new Set([
  "node_modules", // third party
  ".next", // build output
  "__tripwires__", // tests name the literals on purpose
  "__fixtures__", // test data
]);
const EXCLUDED_FILES = new Set([
  // The token mirror: DEFINING colours/radii is its whole job.
  "app/synap-tokens.css",
  // The compilers of the token system itself: they parse and emit literals.
  "lib/ochre-theme.ts",
  "lib/theme-file.ts",
]);
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
// Build output checked in as source: never hand-fixed.
const GENERATED = /\.generated\.[cm]?[jt]sx?$/;
const SCANNED = /\.(css|tsx?)$/;

function walk(dir: string, out: string[]): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!EXCLUDED_DIRS.has(e.name)) walk(full, out);
    } else if (
      SCANNED.test(e.name) &&
      !e.name.endsWith(".d.ts") &&
      !TEST_FILE.test(e.name) &&
      !GENERATED.test(e.name)
    ) {
      const key = relative(APP_ROOT, full).split(sep).join("/");
      if (!EXCLUDED_FILES.has(key)) out.push(key);
    }
  }
}

/** Drop comments so a note that names a colour never counts. */
function stripComments(src: string, isCss: boolean): string {
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, " ");
  if (isCss) return noBlock;
  // `//` only when it starts a comment (not `https://`, not inside a quote right before it).
  return noBlock.replace(/(^|[\s;{}),])\/\/.*$/gm, "$1");
}

const count = (re: RegExp, s: string): number => (s.match(re) ?? []).length;

/** A radius value that is a themed/neutral one: 0, 50%, 100%, 9999px (pill), var(), keywords. */
const NEUTRAL_RADIUS =
  /^(?:0(?:px)?|50%|100%|9999px|999px|inherit|initial|unset|revert|none|var\(.*)$/;

function radiusLiterals(s: string): number {
  let n = count(/\brounded(?:-[a-z]{1,2})?-\[(?!inherit\])/g, s);
  // CSS `border-radius: 8px` and TS `borderRadius: "8px"` / `borderRadius: 8`.
  const decl =
    /(?:border(?:-(?:top|bottom)-(?:left|right))?-radius|border(?:Top|Bottom)(?:Left|Right)Radius|borderRadius)\s*:\s*["'`]?([^;"'`,}\n]+)/g;
  for (const m of s.matchAll(decl)) {
    const v = m[1].trim();
    if (!NEUTRAL_RADIUS.test(v) && /\d/.test(v)) n += 1;
  }
  return n;
}

function colorLiterals(s: string): number {
  // #rgb #rgba #rrggbb #rrggbbaa; not an HTML entity (&#123;), a path or a word suffix.
  const hex = (
    s.match(
      /(?<![\w&/#-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g
    ) ?? []
  ).length;
  // Functional colours, except a token read: `hsl(var(--heroui-primary))`.
  const fn = count(/\b(?:rgba?|hsla?)\(\s*(?!var\()/g, s);
  return hex + fn;
}

function motionLiterals(s: string): number {
  let n = count(/cubic-bezier\(/g, s) + count(/\b(?:duration|ease)-\[/g, s);
  // An inline transition/animation shorthand or duration holding a raw time.
  const decl =
    /\b(?:transition|animation)(?:-duration|-delay)?\s*:\s*["'`]?([^;"'`}\n]*)/g;
  for (const m of s.matchAll(decl)) {
    if (/(?<![\w.-])\d*\.?\d+m?s\b/.test(m[1])) n += 1;
  }
  return n;
}

const shadowLiterals = (s: string): number => count(/\bshadow-\[/g, s);

/** Token DEFINITIONS (`--pa-x: …`) are the theme surface itself, never a bypass. */
function dropTokenDefinitions(s: string): string {
  return s.replace(/--(?:pa|synap|heroui)-[\w-]+\s*:[^;}\n]*[;}]?/g, " ");
}

function scan(): Baseline {
  const files: string[] = [];
  for (const r of ROOTS)
    if (existsSync(join(APP_ROOT, r))) walk(join(APP_ROOT, r), files);
  const out: Baseline = {};
  for (const key of files.sort()) {
    const isCss = key.endsWith(".css");
    const text = dropTokenDefinitions(
      stripComments(readFileSync(join(APP_ROOT, key), "utf8"), isCss)
    );
    const c: Counts = {
      radius: radiusLiterals(text),
      color: colorLiterals(text),
      motion: motionLiterals(text),
      shadow: shadowLiterals(text),
    };
    const kept = Object.fromEntries(
      Object.entries(c).filter(([, v]) => (v as number) > 0)
    ) as Counts;
    if (Object.keys(kept).length > 0) out[key] = kept;
  }
  return out;
}

const HOW_TO_FIX: Record<Category, string> = {
  radius:
    "use a themed corner: `rounded-sm|md|lg|xl|2xl|3xl` (they follow --pa-radius-scale) or `rounded-small|medium|large` (--pa-radius-*)",
  color:
    "use a semantic colour (`bg-primary`, `text-foreground`...) or `hsl(var(--heroui-*))` / `var(--synap-*)`; never a hex or rgb()",
  motion:
    "use the default `transition-*` utilities (they follow --pa-ease / --pa-dur-fast) or `var(--pa-ease)` / `var(--pa-dur-*)`",
  shadow:
    "use a themed elevation (`shadow-sm|md|lg`, `var(--synap-elevation-*)`), not `shadow-[...]`",
};

function load(): Baseline {
  return JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Baseline;
}

const total = (b: Baseline, cat: Category): number =>
  Object.values(b).reduce((a, c) => a + (c[cat] ?? 0), 0);

describe("theme-bypass ratchet: literals that ignore the theme cannot grow", () => {
  const current = scan();

  if (UPDATE) {
    it("UPDATE_RATCHET=1 lowers the baseline (never raises it)", () => {
      const base = existsSync(BASELINE_PATH) ? load() : {};
      const next: Baseline = {};
      const grew: string[] = [];
      for (const [file, c] of Object.entries(current)) {
        for (const cat of CATEGORIES) {
          const cur = c[cat] ?? 0;
          if (cur === 0) continue;
          const old = base[file]?.[cat];
          if (old === undefined || cur > old) {
            if (existsSync(BASELINE_PATH))
              grew.push(`${file} ${cat}: ${old ?? 0} -> ${cur}`);
          }
          (next[file] ??= {})[cat] = existsSync(BASELINE_PATH)
            ? Math.min(cur, old ?? cur)
            : cur;
        }
      }
      expect(
        grew,
        "These files GREW: remove the literal instead; the update never raises the baseline."
      ).toEqual([]);
      writeFileSync(BASELINE_PATH, JSON.stringify(next, null, 2) + "\n");
    });
    return;
  }

  it("scans a plausible tree and finds known literals (not vacuous)", () => {
    expect(Object.keys(current).length).toBeGreaterThan(5);
    expect(total(current, "color") + total(current, "radius")).toBeGreaterThan(
      0
    );
  });

  it("no file has more bypass literals than its baseline (a new file's baseline is 0)", () => {
    const base = load();
    const problems: string[] = [];
    const lowered: string[] = [];
    for (const [file, c] of Object.entries(current)) {
      for (const cat of CATEGORIES) {
        const cur = c[cat] ?? 0;
        const old = base[file]?.[cat] ?? 0;
        if (cur > old) {
          problems.push(
            `  ${file}: ${cat} ${old} -> ${cur}  (${HOW_TO_FIX[cat]})`
          );
        }
      }
    }
    for (const [file, c] of Object.entries(base)) {
      for (const cat of CATEGORIES) {
        const old = c[cat] ?? 0;
        const cur = current[file]?.[cat] ?? 0;
        if (cur < old) lowered.push(`${file} ${cat} ${old} -> ${cur}`);
      }
    }
    if (lowered.length > 0) {
      console.warn(
        `[theme-bypass] ${lowered.length} count(s) went down. Lock it in:\n` +
          "  UPDATE_RATCHET=1 node_modules/.bin/vitest run __tripwires__/theme-bypass-ratchet.test.ts\n" +
          lowered.map((l) => `  ${l}`).join("\n")
      );
    }
    expect(
      problems,
      "\nTheme-bypass literals grew (a theme file cannot reach them):\n" +
        problems.join("\n") +
        "\nFix: replace the literal with a token as hinted. If you REMOVED one elsewhere, lower the baseline " +
        "with UPDATE_RATCHET=1 (see the readme in themes/, 'Keeping the console themeable'). Do not raise the baseline.\n"
    ).toEqual([]);
  });
});
