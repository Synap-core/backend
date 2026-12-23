/**
 * `/start/tools`: the tiles the step proposes. Pure and deterministic (no AI
 * call: the same intent gives the same tiles). A slug the pod's catalog does
 * not hold is never drawn; tiles are filled up from the catalog's own order so
 * the step is never blank while the catalog has tools. Nothing here installs.
 */

/** How many tiles the step shows before "Show all". */
export const TOOL_TILE_COUNT = 6;

/** Used when the answer is absent or names a start this table does not know. */
const DEFAULT_TOOLS = [
  "nango-google",
  "slack",
  "notion",
  "github-read",
  "stripe",
  "cal-com",
] as const;

/**
 * The tools each start tends to need, most useful first. Keys are the start
 * slugs of the bundled templates (`meta.start`); values are capability
 * package slugs.
 */
const TOOLS_BY_INTENT: Record<string, readonly string[]> = {
  crm: ["nango-google", "slack", "apollo", "cal-com", "stripe", "notion"],
  builder: [
    "github-read",
    "github-issues",
    "slack",
    "notion",
    "vercel",
    "posthog-analytics",
  ],
  "content-os": [
    "postiz",
    "canva",
    "notion",
    "nango-google",
    "fal-ai",
    "mailgun",
  ],
  operations: [
    "slack",
    "nango-google",
    "notion",
    "cal-com",
    "dropbox",
    "stripe",
  ],
};

/** The package slugs proposed for an intent, in order. */
export function proposedToolSlugs(intent: string | null): readonly string[] {
  return (intent && TOOLS_BY_INTENT[intent]) || DEFAULT_TOOLS;
}

/**
 * The tiles: the proposed tools the catalog holds, in proposal order, then
 * the catalog's own first entries until there are `TOOL_TILE_COUNT`. Each
 * package once.
 */
export function pickToolTiles<T extends { slug: string }>(
  catalog: readonly T[],
  intent: string | null,
  count: number = TOOL_TILE_COUNT
): T[] {
  const bySlug = new Map<string, T>();
  for (const entry of catalog) {
    if (!bySlug.has(entry.slug)) bySlug.set(entry.slug, entry);
  }
  const picked: T[] = [];
  const taken = new Set<string>();
  for (const slug of proposedToolSlugs(intent)) {
    const entry = bySlug.get(slug);
    if (entry && picked.length < count) {
      picked.push(entry);
      taken.add(slug);
    }
  }
  for (const [slug, entry] of bySlug) {
    if (picked.length >= count) break;
    if (!taken.has(slug)) picked.push(entry);
  }
  return picked;
}
