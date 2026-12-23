/**
 * The work policy reaches every worker, and a slow-polled queue is really fed
 * by its schedule only (work-policy.ts, finding 95a2b0fb).
 *
 * 1. `registerAllWorkers` applies the policy BEFORE its first `boss.work(`:
 *    registered earlier, a worker keeps pg-boss's defaults and the policy is
 *    silently absent.
 * 2. Every queue the policy names is worked in workers/index.ts (a renamed
 *    queue would leave a dead entry and its real queue unpoliced).
 * 3. A SCHEDULED_ONLY queue polls every 10 s, so a job sent to it on demand
 *    would start up to 10 s late. Each one must be scheduled in cron.ts and
 *    never sent by any backend source (packages/*\/src, apps/*\/src), except
 *    cron.ts's single boot-time `sendSafe`.
 *
 * Comments are not sends: a block comment or a `//` line that STARTS a line
 * is dropped before the scan (five scanners document a manual
 * `boss.send(...)` trigger in their JSDoc; an operator's manual run waiting
 * up to 10 s is fine).
 *
 * What it cannot see: a send whose queue name is computed at run time (a
 * variable that is neither a string literal nor an UPPER_CASE constant). Two
 * exist today (`light-read-queue.ts`, `backfill-media-copy.ts`), both for
 * on-demand queues that are not scheduled-only. A trailing `// boss.send(...)`
 * after code on the same line is still read as a send (a false alarm, never a
 * miss).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { SCHEDULED_ONLY_QUEUES } from "../workers/work-policy.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(SRC, "..", "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === "dist") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (
      p.endsWith(".ts") &&
      !p.endsWith(".test.ts") &&
      !p.endsWith(".d.ts")
    )
      out.push(p);
  }
  return out;
}

/** Every backend source file: packages/*\/src and apps/*\/src. */
function backendSources(): string[] {
  const files: string[] = [];
  for (const top of ["packages", "apps"]) {
    for (const pkg of readdirSync(join(ROOT, top))) {
      const src = join(ROOT, top, pkg, "src");
      try {
        if (statSync(src).isDirectory()) walk(src, files);
      } catch {
        // a package without src/ has no source to scan
      }
    }
  }
  return files;
}

/** Drop block comments and `//` lines that start a line (not trailing ones). */
function stripComments(src: string): string {
  return src
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const FILES = backendSources().map((p) => ({
  path: relative(ROOT, p),
  src: stripComments(readFileSync(p, "utf8")),
}));

/** `const FOO = "foo"` anywhere → FOO → every value it is given. */
const CONSTS = new Map<string, Set<string>>();
for (const { src } of FILES) {
  const re = /\bconst ([A-Z][A-Z0-9_]*)\s*(?::\s*string\s*)?=\s*"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (!CONSTS.has(m[1])) CONSTS.set(m[1], new Set());
    CONSTS.get(m[1])!.add(m[2]);
  }
}

function values(token: string): string[] {
  const t = token.trim();
  if (t.startsWith('"')) return [t.slice(1, -1)];
  return [...(CONSTS.get(t) ?? [])];
}

function collect(src: string, re: RegExp): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out.push(...values(m[1]));
  return out;
}

const TOKEN = String.raw`("[^"]+"|[A-Z][A-Z0-9_]*)`;
const workersIdx = readFileSync(join(SRC, "workers", "index.ts"), "utf8");
const cronSrc = readFileSync(join(SRC, "cron.ts"), "utf8");

/** queue → where it is sent from (file:verb), boot `sendSafe` excluded. */
function sends(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const re = new RegExp(
    String.raw`\.(send|sendAfter|sendThrottled|sendDebounced|insert)\(\s*` +
      TOKEN,
    "g"
  );
  for (const { path, src } of FILES) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      for (const v of values(m[2])) {
        if (!out.has(v)) out.set(v, []);
        out.get(v)!.push(`${path}:${m[1]}`);
      }
    }
    re.lastIndex = 0;
  }
  return out;
}

describe("work policy", () => {
  it("is applied in registerAllWorkers before its first boss.work(", () => {
    const body = workersIdx.slice(
      workersIdx.indexOf("export async function registerAllWorkers(")
    );
    const applied = body.indexOf("applyWorkPolicy(boss);");
    const firstWork = body.indexOf("boss.work(");
    expect(firstWork).toBeGreaterThan(0);
    expect(applied).toBeGreaterThan(0);
    expect(applied).toBeLessThan(firstWork);
  });

  it("names only queues that workers/index.ts works", () => {
    const worked = new Set(
      collect(workersIdx, new RegExp(String.raw`boss\.work\(\s*` + TOKEN, "g"))
    );
    expect(worked.size).toBeGreaterThan(80); // non-vacuity: the scan sees the registry
    const unknown = [...SCHEDULED_ONLY_QUEUES].filter((q) => !worked.has(q));
    expect(unknown).toEqual([]);
  });

  it("every scheduled-only queue is scheduled and never sent on demand", () => {
    const scheduled = new Set(
      collect(
        cronSrc,
        new RegExp(String.raw`scheduleSafe\(\s*boss,\s*` + TOKEN, "g")
      )
    );
    const sent = sends();

    // Non-vacuity: the scan reads the whole backend, and sees the on-demand
    // sends of a scheduled queue that is NOT scheduled-only.
    expect(FILES.length).toBeGreaterThan(500);
    expect(scheduled.size).toBeGreaterThan(40);
    expect(sent.get("hold-resume")?.length ?? 0).toBeGreaterThan(0);
    // Its cron is retired (push plan step 7): the waits sweeper sends it.
    expect(scheduled.has("hold-resume")).toBe(false);
    expect(SCHEDULED_ONLY_QUEUES.has("hold-resume")).toBe(false);
    // The comment strip drops a documented manual trigger, keeps real code.
    const sample = stripComments(
      '/**\n * `await boss.send("x", {})`\n */\n  // boss.send("y")\n  await boss.send("z", {});'
    );
    expect(sample).not.toContain('"x"');
    expect(sample).not.toContain('"y"');
    expect(sample).toContain('boss.send("z"');

    const notScheduled = [...SCHEDULED_ONLY_QUEUES].filter(
      (q) => !scheduled.has(q)
    );
    expect(notScheduled, "scheduled-only but not in cron.ts").toEqual([]);

    const sentOnDemand = [...SCHEDULED_ONLY_QUEUES]
      .filter((q) => sent.has(q))
      .map((q) => `${q} <- ${sent.get(q)!.join(", ")}`);
    expect(
      sentOnDemand,
      "A scheduled-only queue polls every 10 s: a queue something sends to " +
        "on demand must leave SCHEDULED_ONLY_QUEUES (work-policy.ts)"
    ).toEqual([]);
  });
});
