/**
 * Every queue that is `work()`ed or `schedule()`d MUST also be created.
 *
 * pg-boss v10 enforces a foreign key from `pgboss.schedule.name` to
 * `pgboss.queue.name`, so a queue that is scheduled but never `createQueue()`d
 * throws at registration. `scheduleSafe` deliberately swallows that error to
 * stop ONE bad schedule unregistering every cron declared after it — which
 * means the failure is a single ERROR line in the boot log and nothing else.
 * The job simply never runs.
 *
 * This has now happened twice:
 *   - `cal-backfill-cron` (found live 2026-07-12) — silently unregistered every
 *     later cron, which is why `scheduleSafe` exists at all.
 *   - `governance.lane-scan` (found live 2026-09-06) — imported, worked AND
 *     scheduled, never created. The daily trust-widening scanner had therefore
 *     never run on any pod: no agent could ever earn a widened lane, and the
 *     only evidence was one log line per boot.
 *
 * A log line is not a gate. This is the gate.
 *
 * The scan resolves `export const X = "queue-name"` across the package so both
 * sides are compared as VALUES — comparing identifiers to string literals gives
 * false positives for every queue referenced by its constant.
 *
 * SECOND CASE — a `singletonKey` send carries a window (finding cc44844b).
 * Every queue is created with NO policy (`createAllQueues`: standard), and on
 * a standard queue pg-boss 10.4.2 indexes `singleton_key` only together with
 * `singleton_on`, which only `singletonSeconds` (or `…Minutes`/`…Hours`)
 * sets (`src/plans.js`: `job_i4`; `job_i1`..`job_i3` are the short,
 * singleton and stately policies). A bare key dedups NOTHING while reading as
 * if it did: the hold resume and reactions sends promised "a redelivered move
 * is one job" and gave two. So every options object with a `singletonKey`
 * (every `.ts` under `apps/` and `packages/`, tests excluded, comments
 * stripped) also names a window, or an `id` (the insert then conflicts on the
 * job's primary key), or is named in `BARE_KEY_ALLOWED` with its reason and
 * its exact count of sites. What it does not see: a key set on an options
 * object built in steps (`opts.singletonKey = …`), and a queue given a
 * policy later (the rule would then be stricter than needed, never looser).
 * Negative control: drop `singletonSeconds` from `holdResumeOnce` and the
 * case goes red naming `hold-resume.ts`.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/** `export const FOO_QUEUE = "foo"` across the package → { FOO_QUEUE: "foo" }. */
function queueConstants(): Map<string, string> {
  const consts = new Map<string, string>();
  for (const f of walk(SRC)) {
    const src = readFileSync(f, "utf8");
    const re =
      /export const ([A-Z][A-Z0-9_]*)\s*(?::\s*string\s*)?=\s*"([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) consts.set(m[1], m[2]);
  }
  return consts;
}

const CONSTS = queueConstants();

/** A `"literal"` or CONSTANT token → the queue value it denotes. */
function resolve(token: string): string | undefined {
  const t = token.trim();
  return t.startsWith('"') ? t.slice(1, -1) : CONSTS.get(t);
}

function collect(src: string, pattern: RegExp): string[] {
  const found: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(src))) {
    const v = resolve(m[1]);
    if (v) found.push(v);
  }
  return found;
}

describe("pg-boss queue registration", () => {
  const workersIdx = readFileSync(join(SRC, "workers", "index.ts"), "utf8");
  const cronSrc = readFileSync(join(SRC, "cron.ts"), "utf8");

  const declared = new Set(
    collect(
      /const ALL_QUEUES = \[([\s\S]*?)\n\];/.exec(workersIdx)?.[1] ?? "",
      /("[^"]+"|\b[A-Z][A-Z0-9_]{2,}\b)/g
    )
  );

  it("finds the ALL_QUEUES declaration (guards against a silent rename)", () => {
    expect(declared.size).toBeGreaterThan(20);
  });

  it("every worked or scheduled queue is created in ALL_QUEUES", () => {
    const used = new Set([
      ...collect(workersIdx, /boss\.work\(\s*("[^"]+"|[A-Z][A-Z0-9_]*)/g),
      ...collect(
        cronSrc,
        /scheduleSafe\(\s*boss,\s*("[^"]+"|[A-Z][A-Z0-9_]*)/g
      ),
      ...collect(cronSrc, /sendSafe\(\s*boss,\s*("[^"]+"|[A-Z][A-Z0-9_]*)/g),
    ]);

    const missing = [...used].filter((q) => !declared.has(q)).sort();

    expect(
      missing,
      `Queue(s) worked/scheduled but never createQueue()'d. pg-boss v10 will ` +
        `reject the schedule (FK pgboss.schedule.name -> pgboss.queue.name) and ` +
        `\`scheduleSafe\` will swallow it, so the job NEVER RUNS and the only ` +
        `signal is one ERROR line per boot. Add each to ALL_QUEUES in ` +
        `packages/jobs/src/workers/index.ts:\n  ${missing.join("\n  ")}`
    ).toEqual([]);
  });
});

/** `src/__tripwires__` → src → jobs → packages → synap-backend. */
const BACKEND_ROOT = join(SRC, "../../..");
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__fixtures__",
  "__tripwires__",
  "tests",
  "test-e2e",
]);

/**
 * The bare keys that are deliberate: each file's EXACT count of sites, so a
 * second bare key in the same file still goes red.
 */
const BARE_KEY_ALLOWED: ReadonlyArray<{
  file: string;
  sites: number;
  why: string;
}> = [
  {
    file: "packages/api/src/utils/trigger-auto-respond.ts",
    sites: 1,
    why: "the turn ledger (chat_turns, keyed on the message) is the guard; a window would swallow the re-trigger of a DROPPED turn (ask-about-slot.ts)",
  },
  {
    file: "packages/api/src/services/library/light-read-queue.ts",
    sites: 1,
    why: "the item lease (claimItemLease) keeps one read of an item at a time; a window would drop a person's read-again or media retry inside it",
  },
  {
    file: "packages/api/src/services/focus-sessions/session-recall.ts",
    sites: 1,
    why: "a window would drop a person's second 'recall again'; a duplicate recall costs one run over the latest state",
  },
];

function walkBackend(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (SKIP_DIRS.has(e)) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walkBackend(p, out);
    else if (
      p.endsWith(".ts") &&
      !p.endsWith(".d.ts") &&
      !/\.(test|spec)\./.test(p)
    )
      out.push(p);
  }
  return out;
}

/** `[open, close]` of the object literal around `at` (`{` … `}`), or null. */
function enclosingObject(src: string, at: number): [number, number] | null {
  let depth = 0;
  let open = -1;
  for (let i = at - 1; i >= 0; i--) {
    const c = src[i];
    if (c === "}") depth++;
    else if (c === "{") {
      if (depth === 0) {
        open = i;
        break;
      }
      depth--;
    }
  }
  if (open < 0) return null;
  depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) return [open, j];
  }
  return null;
}

interface KeySite {
  file: string;
  line: number;
  windowed: boolean;
}

/**
 * Every `singletonKey` written as an object KEY (`singletonKey: …` or the
 * shorthand `{ singletonKey }`), never a type (`singletonKey?: string`), a
 * parameter, an interpolation (`${singletonKey}`) or a quoted SQL alias.
 */
function singletonKeySites(): KeySite[] {
  const sites: KeySite[] = [];
  for (const root of ["apps", "packages"]) {
    for (const f of walkBackend(join(BACKEND_ROOT, root))) {
      const raw = readFileSync(f, "utf8");
      if (!raw.includes("singletonKey")) continue;
      const src = stripComments(raw, "ts");
      for (const m of src.matchAll(/\bsingletonKey\b/g)) {
        const at = m.index!;
        const after = src.slice(at + m[0].length, at + m[0].length + 40);
        const before = src.slice(Math.max(0, at - 2), at).trimEnd();
        const prev = src.slice(0, at).trimEnd().slice(-1);
        const isKey =
          (/^\s*:/.test(after) && !/^\s*:\s*(?:string|number)\b/.test(after)) ||
          ((prev === "," || (prev === "{" && !before.endsWith("${"))) &&
            /^\s*[,}]/.test(after));
        if (!isKey) continue;
        const obj = enclosingObject(src, at);
        const text = obj ? src.slice(obj[0], obj[1] + 1) : "";
        sites.push({
          file: relative(BACKEND_ROOT, f),
          line: src.slice(0, at).split("\n").length,
          windowed:
            /\bsingleton(?:Seconds|Minutes|Hours)\b/.test(text) ||
            /(?:^|[{,\s])id\s*:/.test(text),
        });
      }
    }
  }
  return sites;
}

describe("a singletonKey send carries a window (standard queues)", () => {
  const sites = singletonKeySites();

  it("every queue is created standard (no policy), so the rule holds", () => {
    const workersIdx = readFileSync(join(SRC, "workers", "index.ts"), "utf8");
    const create =
      /export async function createAllQueues\(\)[\s\S]*?\n\}/.exec(
        workersIdx
      )?.[0] ?? "";
    expect(create).toContain("boss.createQueue(name, policy)");
    expect(create).not.toMatch(/\bpolicy:\s*["'](?:short|singleton|stately)/);
  });

  it("sees the sends (non-vacuous)", () => {
    // 28 today across api, events and jobs.
    expect(sites.length).toBeGreaterThan(20);
    // A literal sample of a windowed key (the Waits' sends, waits.ts)...
    expect(
      sites.some(
        (s) => s.file === "packages/jobs/src/workers/waits.ts" && s.windowed
      )
    ).toBe(true);
    // ...and of an allowed bare one.
    expect(
      sites.some(
        (s) =>
          s.file === "packages/api/src/utils/trigger-auto-respond.ts" &&
          !s.windowed
      )
    ).toBe(true);
  });

  it("no singletonKey without singletonSeconds, an id, or a named reason", () => {
    const bare = new Map<string, number[]>();
    for (const s of sites)
      if (!s.windowed) bare.set(s.file, [...(bare.get(s.file) ?? []), s.line]);
    const offenders: string[] = [];
    for (const [file, lines] of bare) {
      const allowed = BARE_KEY_ALLOWED.find((a) => a.file === file);
      if (!allowed || lines.length > allowed.sites)
        offenders.push(...lines.map((l) => `${file}:${l}`));
    }
    expect(
      offenders,
      `A bare singletonKey dedups nothing on a standard pg-boss queue (10.4.2: only singletonSeconds sets the singleton_on job_i4 indexes). Add singletonSeconds with a window you can justify (hold-resume.ts HOLD_RESUME_FACT_DEDUP_SECONDS), or, when a duplicate job is harmless and a window would drop a wanted one, name the file in BARE_KEY_ALLOWED with why:\n  ${offenders.join("\n  ")}`
    ).toEqual([]);
  });

  it.each(BARE_KEY_ALLOWED.map((a) => [a.file, a.sites]))(
    "%s keeps exactly its %i allowed bare key(s)",
    (file, n) => {
      // Fewer: the site took a window or moved; lower or delete the entry.
      const seen = sites.filter((s) => s.file === file && !s.windowed);
      expect(seen).toHaveLength(n as number);
    }
  );
});
