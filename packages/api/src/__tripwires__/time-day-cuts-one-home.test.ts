import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE (exact ratchet): a calendar day is cut in ONE home,
 * `@synap-core/types/time` (`packages/types/src/time/**`: todayInTimeZone,
 * dayStartIn, startOfTodayIn, calendarDayIn, dueAtIn...), in the person's
 * zone (`personTimeZone`), never by hand (time plan T-clock-adopt, founder
 * decision T1: "today" and "late" are the OWNER's day).
 *
 * Forbidden outside that home, in non-test backend source:
 *   - the UTC day by string cut: `toISOString()` then `.slice(0, 10)` (or
 *     `.substring` / `.substr`), or `.split("T")[0]`;
 *   - the runtime's midnight: `setHours(0, 0, 0, 0)` (the SERVER's zone on
 *     the pod, the device's in a browser) and its UTC twin `setUTCHours`.
 * Whitespace and line breaks between the calls do not hide a cut. Comments
 * are text like the rest: name the pattern in words in prose.
 *
 * The scanned set is DERIVED: every `.ts`/`.tsx`/`.js`/`.mjs` under
 * `packages/<pkg>/src` and `apps/api/src`, minus tests (`*.test.*`,
 * `*.spec.*`, `__tests__`, `__fixtures__`), declarations, the time home and
 * the e2e test package.
 *
 * BASELINE = today's remaining offenders, EXACT (file -> count). RED when a
 * count grows or a new file appears, AND when a count shrinks without the
 * baseline being lowered in the same change: the list only shrinks, and
 * always says exactly what is left. Each entry says whether it is a
 * justified KEEP (an internal day key: idempotency or dedupe, a billing or
 * provider day counted in UTC on purpose, an operator metric) or TO MOVE (a
 * person's day, still cut in UTC or the runtime's zone).
 */
const BASELINE: Record<string, number> = {
  // TO MOVE: the key's name carries the UTC date it was made.
  "packages/api/src/routers/api-keys.ts": 1,
  // KEEP: capture idempotency key (a retry within seconds; dedupe day).
  "packages/api/src/routers/capture.ts": 1,
  // KEEP: capture correlation and idempotency keys (dedupe day).
  "packages/api/src/routers/mcp/handlers/capture.ts": 2,
  // TO MOVE: an ask's label shows the UTC date to the person.
  "packages/api/src/services/agent-templates/self-heal.ts": 1,
  // KEEP: the degraded-capture sweep's per-day AI budget (budget day, UTC).
  "packages/api/src/services/captures/restructure-degraded-captures.ts": 1,
  // KEEP: LinkedIn's own daily limits, counted per UTC day (provider day).
  "packages/api/src/services/channels/linkedin-account-limits.ts": 1,
  // KEEP: a messaging account's daily profile-lookup budget (provider day).
  "packages/api/src/services/connectors/participant-lookup.ts": 1,
  // KEEP: the parked-events operator signal's day key (dedupe, operator).
  "packages/api/src/services/event-outbox/parked-events-signal.ts": 1,
  // KEEP: pod health metric buckets, UTC days (operator metric).
  "packages/api/src/services/health/metrics/registry.ts": 1,
  // KEEP: structure-intake idempotency keys (dedupe day).
  "packages/api/src/services/intake/record-structure-intake.ts": 2,
  // TO MOVE: the day a run of Library keeps is grouped by is the person's.
  "packages/api/src/services/library/add.ts": 1,
  // KEEP: the unanswered-requests room line's dedupe key, once per day.
  "packages/api/src/services/proposals/expire-lapsed-proposals.ts": 1,
  // TO MOVE: a public page's "published on" date (the owner's day).
  "packages/api/src/services/sharing/public-read.ts": 1,
  // TO MOVE: a public site's "published on" date (the owner's day).
  "packages/api/src/services/sharing/public-site-charts.ts": 1,
  // TO MOVE: a public site's "published on" date (the owner's day).
  "packages/api/src/services/sharing/public-site-read.ts": 1,
  // TO MOVE: a refusal tells the person the UTC date a space was archived.
  "packages/api/src/services/workspace-retire-into.ts": 1,
  // KEEP: the spend ceiling's own UTC day (`startOfUtcDay`, billing day).
  "packages/api/src/utils/permission-check.ts": 1,
  // KEEP: agent spend per UTC day (billing day).
  "packages/database/src/repositories/event-repository.ts": 1,
  // KEEP: the outbox's parked-events day (operator, UTC).
  "packages/database/src/services/event-outbox.ts": 1,
  // TO MOVE: a record-date prefilter cut at the UTC day of a person's date.
  "packages/database/src/services/interactions/interaction-evidence.ts": 1,
  // TO MOVE: Home's "agents today" starts at the RUNTIME's midnight.
  "packages/types/src/activity/index.ts": 1,
  // TO MOVE: chart day buckets start at the runtime's midnight.
  "packages/types/src/renderables/chart-shapers.ts": 1,
  // KEEP: distinct review days counted for an agent's trust (internal metric).
  "packages/types/src/trust-ladder/index.ts": 1,
  // KEEP: the fallback when Intl cannot format a date at all.
  "packages/types/src/units/track-history.ts": 1,
};

const CUTS: Array<[string, RegExp]> = [
  [
    "UTC day by string cut",
    /toISOString\(\)\s*\.\s*(?:slice|substring|substr)\(\s*0\s*,\s*10\s*\)/g,
  ],
  [
    "UTC day by split",
    /toISOString\(\)\s*\.\s*split\(\s*["'`]T["'`]\s*\)\s*\[\s*0\s*\]/g,
  ],
  [
    "the runtime's midnight",
    /\.\s*set(?:UTC)?Hours\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)/g,
  ],
];

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const TIME_HOME = "packages/types/src/time/";
const SKIPPED_PACKAGES = new Set(["test-e2e"]);
const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__fixtures__",
]);
const SOURCE = /\.(?:[cm]?[jt]s|tsx)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return SKIPPED_DIRS.has(name) ? [] : walk(path);
    }
    return SOURCE.test(name) && !TEST.test(name) && !name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

function scannedFiles(): string[] {
  const roots = readdirSync(join(REPO, "packages"))
    .filter((pkg) => !SKIPPED_PACKAGES.has(pkg))
    .map((pkg) => join(REPO, "packages", pkg, "src"))
    .concat(join(REPO, "apps", "api", "src"))
    .filter((dir) => existsSync(dir));
  return roots
    .flatMap(walk)
    .map((file) => relative(REPO, file).split(sep).join("/"))
    .filter((rel) => !rel.startsWith(TIME_HOME));
}

/** Day cuts in `text`, by kind. */
function cutsIn(text: string): string[] {
  return CUTS.flatMap(([what, re]) => [...text.matchAll(re)].map(() => what));
}

describe("a calendar day is cut in @synap-core/types/time only", () => {
  it("each pattern sees a cut, across line breaks, and not the time helpers", () => {
    expect(cutsIn("const d = now.toISOString().slice(0, 10);")).toEqual([
      "UTC day by string cut",
    ]);
    expect(cutsIn("x\n  .toISOString()\n  .slice(0, 10)")).toEqual([
      "UTC day by string cut",
    ]);
    expect(cutsIn(`d.toISOString().split("T")[0]`)).toEqual([
      "UTC day by split",
    ]);
    expect(cutsIn("start.setHours(0, 0, 0, 0);")).toEqual([
      "the runtime's midnight",
    ]);
    expect(
      cutsIn(
        "todayInTimeZone(tz, now); startOfTodayIn(tz); x.slice(0, 10); d.setHours(9, 0, 0, 0);"
      )
    ).toEqual([]);
  });

  it("the remaining cuts are EXACTLY the baseline (it only shrinks)", () => {
    const files = scannedFiles();
    // The scan reaches the code it guards (a moved root reads nothing).
    expect(files.length).toBeGreaterThan(1000);
    for (const reached of [
      "packages/api/src/services/status/watcher.ts",
      "packages/jobs/src/workers/crm-daily-digest.ts",
      "packages/database/src/services/repeat/create-next-occurrence.ts",
      "apps/api/src/index.ts",
    ]) {
      expect(files).toContain(reached);
    }
    const found: Record<string, number> = {};
    for (const file of files) {
      const n = cutsIn(readFileSync(join(REPO, file), "utf8")).length;
      if (n > 0) found[file] = n;
    }
    // A new or grown entry: cut the day with @synap-core/types/time in the
    // person's zone (personTimeZone). A shrunk or gone entry: lower the
    // BASELINE above in the same change.
    expect(found).toEqual(BASELINE);
  });
});
