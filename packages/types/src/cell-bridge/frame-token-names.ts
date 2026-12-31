/**
 * The `--synap-*` names a host hands a frame, and the check that a source
 * draws only with those.
 *
 * A frame receives the host's tokens (`frameTokensCss`): every `--synap-*`
 * custom property the host's design-token layer declares, in the reader's
 * theme. A source that writes `var(--synap-bg)` reads a name no host declares,
 * so its colour silently falls back (or vanishes) on every host: 7 Dec 2026,
 * the generated cells used `--synap-bg`, `--synap-fg`, `--synap-font-sans`,
 * `--synap-surface-2`, `--synap-accent-contrast`, `--synap-card`,
 * `--synap-text-secondary` and `--synap-primary-foreground`, none declared.
 *
 * `FRAME_TOKEN_NAMES` is the set the design-token layer declares (generated
 * `synap-tokens.css`, the copy pod admin serves). It is pinned equal to that
 * file, both ways, by `frame-token-names.test.ts`: a token added or removed
 * there fails the test until this list follows. Names only, prefix dropped.
 *
 * `unknownFrameTokens` is what the define door's advice, an HTML page's
 * diagnostics and `surfaces.inspect`'s token lint read: a WARNING, never a
 * refusal (founder default, 7 Dec 2026: warn at creation, no aliases for
 * invented names). A name the source declares itself (`--synap-x: …`) is
 * the author's own, not a guess.
 */

/** Every token name the design-token layer declares, without `--synap-`. */
export const FRAME_TOKEN_NAMES: readonly string[] = [
  "accent",
  "ai",
  "ai-border",
  "ai-foreground",
  "ai-hover",
  "ai-ink",
  "ai-light",
  "ai-soft",
  "ai-surface",
  "amber",
  "background",
  "background-active",
  "background-elevated",
  "background-hover",
  "background-inverse",
  "background-light",
  "background-overlay",
  "background-press",
  "background-surface",
  "border",
  "border-color",
  "border-color-focus",
  "border-color-hover",
  "border-color-strong",
  "border-color-subtle",
  "border-strong",
  "border-width-hairline",
  "border-width-strong",
  "bp-expanded",
  "bp-lg",
  "bp-md",
  "bp-medium",
  "bp-sm",
  "color",
  "color-background",
  "color-error",
  "color-primary",
  "color-secondary",
  "control-lg",
  "control-md",
  "control-sm",
  "control-xs",
  "cyan",
  "danger",
  "destructive",
  "duration-base",
  "duration-draw",
  "duration-fast",
  "duration-instant",
  "duration-rise",
  "duration-slow",
  "duration-slower",
  "ease-enter",
  "ease-exit",
  "ease-spring",
  "ease-standard",
  "elevation-card",
  "elevation-card-hover",
  "elevation-flat",
  "elevation-floating",
  "elevation-overlay",
  "elevation-popover",
  "elevation-tool",
  "error",
  "error-border",
  "error-ink",
  "error-light",
  "error-soft",
  "focus",
  "focus-ring",
  "focus-ring-offset",
  "focus-ring-width",
  "font-body",
  "font-heading",
  "font-mono",
  "font-size-base",
  "foreground",
  "glass-background",
  "glass-blur",
  "glass-border",
  "glass-saturate",
  "grid",
  "grid-columns-compact",
  "grid-columns-expanded",
  "grid-columns-medium",
  "grid-gap-compact",
  "grid-gap-expanded",
  "grid-gap-medium",
  "grid-strong",
  "highlight",
  "highlight-strong",
  "identity-1",
  "identity-10",
  "identity-11",
  "identity-12",
  "identity-2",
  "identity-3",
  "identity-4",
  "identity-5",
  "identity-6",
  "identity-7",
  "identity-8",
  "identity-9",
  "image-outline",
  "info",
  "info-ink",
  "info-light",
  "interaction-budget",
  "leading-loose",
  "leading-none",
  "leading-normal",
  "leading-relaxed",
  "leading-snug",
  "leading-tight",
  "measure-detail",
  "measure-list",
  "measure-prose",
  "measure-reading",
  "muted",
  "muted-foreground",
  "overlay-background",
  "page-gutter-compact",
  "page-gutter-expanded",
  "page-gutter-medium",
  "paper",
  "press-scale",
  "primary",
  "primary-button",
  "primary-button-text",
  "primary-hover",
  "primary-ink",
  "primary-light",
  "primary-soft",
  "primary-subtle",
  "radius",
  "radius-1",
  "radius-2",
  "radius-3",
  "radius-4",
  "radius-5",
  "radius-card",
  "radius-chip",
  "radius-container",
  "radius-control",
  "radius-floating",
  "radius-full",
  "radius-modal",
  "radius-overlay",
  "radius-pill",
  "radius-round",
  "radius-xs",
  "ring-color",
  "ring-color-strong",
  "ring-width",
  "row",
  "row-compact",
  "row-roomy",
  "scrollbar-thumb",
  "scrollbar-thumb-hover",
  "secondary",
  "secondary-hover",
  "secondary-light",
  "section-y-compact",
  "section-y-expanded",
  "section-y-medium",
  "selection-accent",
  "selection-bg",
  "shadow-card",
  "shadow-card-hover",
  "shadow-ring",
  "shadow-ring-strong",
  "skeleton-delay",
  "space-0-5",
  "space-025",
  "space-050",
  "space-075",
  "space-1",
  "space-10",
  "space-100",
  "space-1000",
  "space-12",
  "space-1200",
  "space-125",
  "space-150",
  "space-16",
  "space-2",
  "space-200",
  "space-24",
  "space-250",
  "space-3",
  "space-300",
  "space-4",
  "space-400",
  "space-5",
  "space-500",
  "space-6",
  "space-600",
  "space-8",
  "space-800",
  "spatial-atmos-1",
  "spatial-atmos-2",
  "spatial-atmos-3",
  "spatial-atmos-tint-a",
  "spatial-atmos-tint-b",
  "spatial-clay",
  "spatial-clay-edge",
  "spatial-clay-ink",
  "spatial-clay-soft",
  "spatial-font",
  "spatial-glass",
  "spatial-glass-strong",
  "spatial-hairline",
  "spatial-hairline-2",
  "spatial-hairline-3",
  "spatial-highlight",
  "spatial-highlight-strong",
  "spatial-hover-shadow",
  "spatial-ink",
  "spatial-ink-2",
  "spatial-ink-3",
  "spatial-ink-4",
  "spatial-ink-5",
  "spatial-input-surface",
  "spatial-input-surface-hover",
  "spatial-modal-backdrop",
  "spatial-modal-backdrop-glow",
  "spatial-modal-shadow",
  "spatial-modal-surface",
  "spatial-mono",
  "spatial-ochre",
  "spatial-ochre-edge",
  "spatial-ochre-ink",
  "spatial-ochre-soft",
  "spatial-paper",
  "spatial-paper-2",
  "spatial-sage",
  "spatial-sage-edge",
  "spatial-sage-ink",
  "spatial-sage-soft",
  "spatial-shadow-companion",
  "spatial-shadow-glass",
  "spatial-shadow-paper",
  "spatial-shadow-tool",
  "spatial-skeleton-base",
  "spatial-skeleton-edge",
  "spatial-skeleton-glint",
  "spatial-skeleton-shimmer",
  "spatial-soft-shadow",
  "spatial-spinner-track",
  "spatial-surface",
  "spatial-surface-hover",
  "spatial-surface-paper-2",
  "spatial-surface-raised",
  "spatial-surface-soft",
  "spatial-surface-strong",
  "spatial-teal",
  "spatial-teal-edge",
  "spatial-teal-ink",
  "spatial-teal-soft",
  "stagger-step",
  "success",
  "success-ink",
  "success-light",
  "surface",
  "text",
  "text-2xl",
  "text-2xs",
  "text-3xl",
  "text-3xs",
  "text-4xl",
  "text-5xl",
  "text-base",
  "text-lg",
  "text-md",
  "text-sm",
  "text-xl",
  "text-xs",
  "theme-edge-alpha",
  "theme-edge-light",
  "theme-mix-base",
  "theme-mode",
  "theme-shadow-base",
  "theme-tonal-hover-tint",
  "tone-ai-fill",
  "tone-ai-ink",
  "tone-error-fill",
  "tone-error-ink",
  "tone-info-fill",
  "tone-info-ink",
  "tone-primary-fill",
  "tone-primary-ink",
  "tone-success-fill",
  "tone-success-ink",
  "tone-text-muted-fill",
  "tone-text-muted-ink",
  "tone-text-secondary-fill",
  "tone-text-secondary-ink",
  "tone-warning-fill",
  "tone-warning-ink",
  "transition-collapse-enter",
  "transition-collapse-exit",
  "transition-fade-enter",
  "transition-fade-exit",
  "transition-fade-rise-enter",
  "transition-fade-rise-exit",
  "transition-list-stagger-enter",
  "transition-list-stagger-exit",
  "transition-scale-in-enter",
  "transition-scale-in-exit",
  "transition-slide-in-side-enter",
  "transition-slide-in-side-exit",
  "type-body-family",
  "type-body-leading",
  "type-body-size",
  "type-body-tracking",
  "type-body-weight",
  "type-caption-family",
  "type-caption-leading",
  "type-caption-size",
  "type-caption-tracking",
  "type-caption-weight",
  "type-display-family",
  "type-display-leading",
  "type-display-size",
  "type-display-tracking",
  "type-display-weight",
  "type-heading-family",
  "type-heading-leading",
  "type-heading-size",
  "type-heading-tracking",
  "type-heading-weight",
  "type-label-family",
  "type-label-leading",
  "type-label-size",
  "type-label-tracking",
  "type-label-transform",
  "type-label-weight",
  "type-num-family",
  "type-num-large-family",
  "type-num-large-leading",
  "type-num-large-numeric",
  "type-num-large-size",
  "type-num-large-tracking",
  "type-num-large-weight",
  "type-num-leading",
  "type-num-numeric",
  "type-num-size",
  "type-num-tracking",
  "type-num-weight",
  "type-row-title-family",
  "type-row-title-leading",
  "type-row-title-size",
  "type-row-title-tracking",
  "type-row-title-weight",
  "type-title-family",
  "type-title-leading",
  "type-title-size",
  "type-title-tracking",
  "type-title-weight",
  "violet",
  "warning",
  "warning-border",
  "warning-ink",
  "warning-light",
  "warning-soft",
  "weight-bold",
  "weight-extrabold",
  "weight-medium",
  "weight-regular",
  "weight-semibold",
  "z-base",
  "z-drawer",
  "z-modal",
  "z-popover",
  "z-raised",
  "z-sticky",
  "z-toast",
];

const KNOWN: ReadonlySet<string> = new Set(
  FRAME_TOKEN_NAMES.map((n) => `--synap-${n}`)
);

/** Whether a host declares this `--synap-*` name. */
export function isFrameTokenName(name: string): boolean {
  return KNOWN.has(name.toLowerCase());
}

/**
 * The names authors guess most (without `--synap-`), each with the token
 * that means it. Suggestions only: the frame defines none of them (founder
 * default, 7 Dec 2026: no aliases for invented names). Read
 * before any spelling distance: `--synap-bg` is two edits from `--synap-ai`
 * and means `--synap-background`. Every target is a declared name (tested).
 */
export const FRAME_TOKEN_GUESSES: Readonly<Record<string, string>> = {
  bg: "background",
  "bg-color": "background",
  "background-color": "background",
  fg: "color",
  ink: "color",
  "text-color": "color",
  "text-primary": "color",
  "text-secondary": "muted",
  "text-muted": "muted",
  "muted-text": "muted",
  card: "background-surface",
  "card-bg": "background-surface",
  "card-background": "background-surface",
  "card-foreground": "color",
  panel: "background-surface",
  "surface-2": "background-surface",
  "surface-raised": "background-surface",
  "accent-contrast": "primary-button-text",
  "accent-foreground": "primary-button-text",
  "primary-foreground": "primary-button-text",
  "primary-contrast": "primary-button-text",
  "on-primary": "primary-button-text",
  "font-sans": "font-body",
  "font-family": "font-body",
  font: "font-body",
  "font-serif": "font-heading",
  "font-display": "font-heading",
  "font-code": "font-mono",
  line: "border-color",
  divider: "border-color",
  "border-subtle": "border-color-subtle",
  "radius-lg": "radius-card",
  "radius-md": "radius-control",
  "radius-sm": "radius-chip",
  red: "error",
  green: "success",
  yellow: "warning",
};

/** Edit distance, capped: the names compared are short. */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j]!;
      row[j] = Math.min(
        above + 1,
        row[j - 1]! + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/**
 * The declared token closest in meaning to an undeclared `--synap-*` name:
 * a known guess (`--synap-bg` → `--synap-background`), else the name with its
 * last parts dropped while that is a declared token (`--synap-surface-2` →
 * `--synap-surface`), else the declared name at the smallest edit distance.
 */
export function nearestFrameToken(name: string): string {
  const bare = name
    .toLowerCase()
    .replace(/^--synap-/, "")
    .slice(0, 64);
  const meant = FRAME_TOKEN_GUESSES[bare];
  if (meant) return `--synap-${meant}`;
  const parts = bare.split("-");
  for (let n = parts.length - 1; n > 0; n -= 1) {
    const shorter = `--synap-${parts.slice(0, n).join("-")}`;
    if (KNOWN.has(shorter)) return shorter;
  }
  let best = FRAME_TOKEN_NAMES[0]!;
  let bestScore = Infinity;
  for (const candidate of FRAME_TOKEN_NAMES) {
    const score = distance(bare, candidate);
    if (
      score < bestScore ||
      (score === bestScore && candidate.length < best.length)
    ) {
      best = candidate;
      bestScore = score;
    }
  }
  return `--synap-${best}`;
}

/** One `var(--synap-…)` read of a name no host declares. */
export interface UnknownFrameToken {
  /** The name as written, e.g. `--synap-bg`. */
  name: string;
  /** Offset of its first read in the text. */
  index: number;
  /** How many times the text reads it. */
  count: number;
  /** The declared token to use instead (`nearestFrameToken`). */
  nearest: string;
}

/** The most distinct unknown names one text reports: a source of invented names is told the first few. */
export const MAX_UNKNOWN_FRAME_TOKENS = 20;

const NAME_CHAR = /[a-z0-9-]/i;

/** The `--synap-` name that starts at `at` (the prefix already matched), and where it ends. */
function nameAt(text: string, at: number): { name: string; end: number } {
  let end = at + "--synap-".length;
  while (end < text.length && NAME_CHAR.test(text[end]!)) end += 1;
  return { name: text.slice(at, end).toLowerCase(), end };
}

/**
 * Every `var(--synap-<name>` read in `text` whose name the host never
 * declares and the text does not declare itself, first read first, at most
 * {@link MAX_UNKNOWN_FRAME_TOKENS} names. Linear in the text: each name is
 * read once from its prefix, never re-scanned by a regex that backtracks.
 */
export function unknownFrameTokens(text: string): UnknownFrameToken[] {
  const source = text ?? "";
  const lower = source.toLowerCase();
  // The names the text declares itself (`--synap-x: …`, `"--synap-x": …`).
  const declared = new Set<string>();
  const reads: Array<{ name: string; index: number }> = [];
  for (let at = lower.indexOf("--synap-"); at !== -1;) {
    const { name, end } = nameAt(lower, at);
    let next = end;
    if (lower[next] === '"' || lower[next] === "'") next += 1;
    while (next < lower.length && /\s/.test(lower[next]!)) next += 1;
    if (lower[next] === ":") declared.add(name);
    else {
      // A read: `var(` then optional space right before the name.
      let back = at - 1;
      while (back >= 0 && /\s/.test(lower[back]!)) back -= 1;
      if (back >= 3 && lower.slice(back - 3, back + 1) === "var(") {
        reads.push({ name, index: at });
      }
    }
    at = lower.indexOf("--synap-", end);
  }
  const found = new Map<string, UnknownFrameToken>();
  for (const read of reads) {
    if (read.name === "--synap-" || KNOWN.has(read.name)) continue;
    if (declared.has(read.name)) continue;
    const seen = found.get(read.name);
    if (seen) {
      seen.count += 1;
      continue;
    }
    if (found.size >= MAX_UNKNOWN_FRAME_TOKENS) continue;
    found.set(read.name, {
      name: read.name,
      index: read.index,
      count: 1,
      nearest: nearestFrameToken(read.name),
    });
  }
  return [...found.values()];
}
