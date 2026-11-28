/**
 * TRIPWIRE: a playbook is scheduled ONE way, its `schedule` activator
 * (backend #1273, then the retirement lane of the W6 consolidation wave).
 *
 * The retired paths were a second truth beside the activator:
 *  1. the `playbooks.schedule` column. NO code writes it, and ONE module reads
 *     it: the boot fold (`services/playbooks/playbook-activators.ts`), which
 *     turns a row still carrying one into an activator. The fold and the
 *     column go together once a `v*` release carried this (pod task "Drop
 *     playbooks.schedule after the next v* release"). The write door folds a
 *     retired `schedule` INPUT into an activator instead of storing it.
 *  2. the `SCHEDULE_ROLE` / `DRIVER_ROLES` constants: a schedule never drives
 *     an automation of its own.
 *  3. the loop-trigger cron path: a loop's `cron` trigger created a cron
 *     automation → `playbook_run`. It is folded into its playbook's
 *     `schedule` activator; a seed loop template declares the activator.
 *
 * The scan covers every non-test `.ts` of packages/{api,jobs,database}/src
 * (DERIVED by a walk, so a new file joins it by existing). Comments may name
 * the retired paths; code may not.
 *
 * NOT COVERED: a raw SQL string naming `playbooks.schedule` (the boot fold's
 * `isNotNull(playbooks.schedule)` is the only one at this commit), and a
 * column write spelled other than the shapes that existed (the router's
 * `set.schedule =` and `schedule: input.schedule`).
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { foldScheduleInput } from "../schemas/playbook-schedule.js";
import { withScheduleActivators } from "../services/loops/cron-triggers.js";

const PACKAGES = join(__dirname, "../../..");
const SCANNED = ["api/src", "jobs/src", "database/src"].map((d) =>
  join(PACKAGES, d)
);
const FOLD = "api/src/services/playbooks/playbook-activators.ts";
const LOOP_TEMPLATES = join(PACKAGES, "../templates/loops");

const RETIRED_NAMES = /\b(?:SCHEDULE_ROLE|DRIVER_ROLES)\b/;
/** A Drizzle read of the column: `playbooks.schedule` / `playbooksTable.schedule`. */
const COLUMN_READ = /\bplaybooks(?:Table)?\.schedule\b/;
/** The shapes that wrote it: the update's `set`, and the router's insert / gate payloads. */
const COLUMN_SET = /\bset\.schedule\s*=/;
const ROUTER = "api/src/routers/playbooks.ts";
const ROUTER_WRITE = /\bschedule:\s*input\.schedule\b/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".d.ts") &&
      !/\.(test|spec)\.ts$/.test(name) &&
      !p.includes("__tests__") &&
      !p.includes("__tripwires__")
    )
      out.push(p);
  }
  return out;
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const sources = SCANNED.flatMap((d) => walk(d)).map((f) => ({
  file: relative(PACKAGES, f),
  code: stripComments(readFileSync(f, "utf8")),
}));
const hitsOf = (re: RegExp) =>
  sources.filter((s) => re.test(s.code)).map((s) => s.file);

describe("tripwire: playbooks.schedule is retired", () => {
  it("self-check: the patterns see code, not comments", () => {
    expect(RETIRED_NAMES.test(stripComments("x = DRIVER_ROLES"))).toBe(true);
    expect(RETIRED_NAMES.test(stripComments("// SCHEDULE_ROLE"))).toBe(false);
    expect(COLUMN_READ.test("select({ s: playbooksTable.schedule })")).toBe(
      true
    );
    expect(COLUMN_SET.test("if (x) set.schedule = input.schedule;")).toBe(true);
    expect(ROUTER_WRITE.test("schedule: input.schedule ?? null")).toBe(true);
    expect(sources.length).toBeGreaterThan(1000); // non-vacuity
    expect(sources.map((s) => s.file)).toEqual(
      expect.arrayContaining([FOLD, ROUTER])
    );
  });

  it("no code names SCHEDULE_ROLE or DRIVER_ROLES", () => {
    expect(hitsOf(RETIRED_NAMES)).toEqual([]);
  });

  it("only the boot fold reads the column, and nothing writes it", () => {
    expect(hitsOf(COLUMN_READ)).toEqual([FOLD]);
    expect(hitsOf(COLUMN_SET)).toEqual([]);
    const router = sources.find((s) => s.file === ROUTER)!;
    expect(ROUTER_WRITE.test(router.code)).toBe(false);
  });

  it("the write door folds a retired schedule input into an activator", () => {
    const folded = foldScheduleInput(
      { cron: "0 8 * * *", enabled: true },
      { profileSlug: "deal" }
    );
    expect(folded).toEqual({
      subjectProfile: {
        profileSlug: "deal",
        activators: [
          expect.objectContaining({
            on: "schedule",
            cron: "0 8 * * *",
            size: "per_thing",
          }),
        ],
      },
    });
    // A paused one is installed paused, never dropped.
    expect(
      foldScheduleInput({ cron: "0 8 * * *", enabled: false }, null)
    ).toEqual({
      subjectProfile: {
        activators: [expect.objectContaining({ startsPaused: true })],
      },
    });
    // One that could never fire is refused out loud.
    expect(
      foldScheduleInput({ cron: "*/15 * * * *", enabled: true }, null)
    ).toEqual({ error: expect.any(String) });
  });

  it("a loop's cron trigger is its playbook's schedule activator", () => {
    const pb = { ref: "briefing", name: "Briefing", goalTemplate: "Brief" };
    const trigger = {
      name: "Daily",
      trigger: { type: "cron" as const, cron: "0 8 * * *" },
      playbookRef: "briefing",
    };
    expect(withScheduleActivators(pb, [trigger]).subjectProfile).toEqual({
      activators: [{ on: "schedule", cron: "0 8 * * *", mode: "run" }],
    });
    // A trigger with run params cannot say it: left for the applier to skip.
    expect(withScheduleActivators(pb, [{ ...trigger, params: { a: 1 } }])).toBe(
      pb
    );
    // An event trigger stays an automation.
    expect(
      withScheduleActivators(pb, [
        { ...trigger, trigger: { type: "event" as const, eventType: "x" } },
      ])
    ).toBe(pb);
  });

  it("no seed loop template declares a cron trigger", () => {
    const files = readdirSync(LOOP_TEMPLATES).filter((f) =>
      f.endsWith(".loop.json")
    );
    expect(files.length).toBeGreaterThan(0);
    const cron = files.filter((f) => {
      const def = JSON.parse(readFileSync(join(LOOP_TEMPLATES, f), "utf8")) as {
        triggers?: Array<{ trigger?: { type?: string } }>;
      };
      return (def.triggers ?? []).some((t) => t.trigger?.type === "cron");
    });
    expect(cron).toEqual([]);
  });
});
