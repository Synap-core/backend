/**
 * TRIPWIRE — ONE automation starter, and an automation's writes carry its
 * chain (reactions plan R2, goal "One automation model").
 *
 * 1. Every `automation-execute` job is sent by `startAutomationRun`
 *    (`packages/jobs/src/utils/automation-start.ts`), so every run carries its
 *    chain as THE cause record. Scans every non-test source file of every
 *    package and app folder (derived, not hand-listed), comments stripped:
 *      - a send-shaped call (`.send(`, `.sendAfter(`, `.insert(` …) whose
 *        first argument is the queue, by literal or by the starter's
 *        constant, anywhere but the starter;
 *      - the queue's literal anywhere but the starter and the two files that
 *        REGISTER the queue (its worker and its polling policy), so a name
 *        held in a variable and sent later is seen too.
 * 2. P5: inside an automation's own write path (the output steps, the
 *    executor, the automation's status move), every `emitSideEffects(` call
 *    names the run's `cause`, and the status move hands `applyStatusMove` a
 *    `cause`. An automation's write reaches other reactions and automations
 *    only through its chain, never as an unattributed event.
 *
 * WHAT IT DOES NOT SEE: a send whose queue arrives through a parameter from
 * another file; an emit inside the write path whose call text holds an
 * unbalanced parenthesis in a string. Part 2 covers the jobs write path
 * only. The verbs an automation runs through the capability router (facet
 * and relation outputs, capability nodes) emit through the api's doors with
 * no `cause`: they carry the run's SESSION, and the executor stamps the
 * run's link on that session (`packages/jobs/src/utils/run-session-chain.ts`),
 * which the trigger matcher re-derives. That path is held by behaviour tests,
 * not by this scan: `run-session-on-need.pglite.test.ts` (the executor
 * stamps the session it opens or reuses) and
 * `automation-trigger-matcher.chain-floor.test.ts` (a write carrying only the
 * run's session starts the next run one link deeper, rate guard applied).
 * Still outside the chain, named in the R2 pull request: the capability
 * writes of a run that opens no session (an ingest-only automation, decisions
 * 90897bca + ce5fb987), and the reactions worker, which does not read a
 * session's stamp.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" ||
        name === "dist" ||
        name === ".next" ||
        name === "__tests__" ||
        name === "__tripwires__" ||
        name === "__fixtures__"
        ? []
        : sources(path);
    }
    return /\.(tsx?|mjs)$/.test(name) &&
      !/\.d\.ts$/.test(name) &&
      !/\.(test|spec)\.tsx?$/.test(name) &&
      !/\.fixtures?\.ts$/.test(name)
      ? [path]
      : [];
  });
}

/** Every package and app folder, derived from the folders that exist. */
function sourceRoots(): string[] {
  return ["packages", "apps"].flatMap((top) =>
    readdirSync(join(ROOT, top))
      .map((name) => join(ROOT, top, name))
      .filter((dir) => statSync(dir).isDirectory())
  );
}

const STARTER = "packages/jobs/src/utils/automation-start.ts";
/** The files that REGISTER the queue (worker, polling policy), never send. */
const REGISTERS_QUEUE = [
  "packages/jobs/src/workers/index.ts",
  "packages/jobs/src/workers/work-policy.ts",
];

const QUEUE_LITERAL = /["'`]automation-execute["'`]/;
const SEND_TO_QUEUE =
  /\.(?:send|sendAfter|sendThrottled|sendDebounced|sendSingleton|insert)\(\s*(?:["'`]automation-execute["'`]|AUTOMATION_EXECUTE_QUEUE\b)/;

const lineOf = (text: string, index: number) =>
  text.slice(0, index).split("\n").length;

/** The argument text of every `name(` call in `text`, parentheses balanced. */
function callArguments(text: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(String.raw`\b${name}\(`, "g");
  for (const m of text.matchAll(re)) {
    let depth = 0;
    const start = m.index! + m[0].length - 1;
    for (let i = start; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) {
        out.push(text.slice(start + 1, i));
        break;
      }
    }
  }
  return out;
}

const files = sourceRoots().flatMap(sources);
const stripped = new Map(
  files.map((f) => [
    relative(ROOT, f),
    stripComments(readFileSync(f, "utf8"), "ts"),
  ])
);

describe("one automation starter (reactions plan R2)", () => {
  it("SELF-CHECK: the patterns see a send by literal or constant, across lines, and nothing else", () => {
    expect(SEND_TO_QUEUE.test(`boss.send("automation-execute", {`)).toBe(true);
    expect(
      SEND_TO_QUEUE.test(`await getBoss().send(\n  'automation-execute',\n`)
    ).toBe(true);
    expect(SEND_TO_QUEUE.test(`boss.send(AUTOMATION_EXECUTE_QUEUE, p)`)).toBe(
      true
    );
    expect(SEND_TO_QUEUE.test(`boss.insert("automation-execute", [])`)).toBe(
      true
    );
    expect(SEND_TO_QUEUE.test(`boss.work("automation-execute", h)`)).toBe(
      false
    );
    expect(SEND_TO_QUEUE.test(`boss.send("automation-trigger-match", {`)).toBe(
      false
    );
    expect(QUEUE_LITERAL.test(`const q = "automation-execute";`)).toBe(true);
    expect(QUEUE_LITERAL.test(`"Registered worker: automation-execute"`)).toBe(
      false
    );
  });

  it("NON-VACUITY: the scan reads every package and sees the starter's own send", () => {
    expect(files.length).toBeGreaterThan(1000);
    const starter = stripped.get(STARTER);
    expect(starter, `${STARTER} is not scanned`).toBeDefined();
    expect(SEND_TO_QUEUE.test(starter!)).toBe(true);
    for (const f of REGISTERS_QUEUE) {
      expect(stripped.get(f), `${f} is not scanned`).toBeDefined();
    }
  });

  it("every automation-execute send goes through startAutomationRun", () => {
    const offenders: string[] = [];
    for (const [file, text] of stripped) {
      if (file === STARTER) continue;
      const send = SEND_TO_QUEUE.exec(text);
      if (send) {
        offenders.push(
          `${file}:${lineOf(text, send.index)}: sends the queue itself`
        );
        continue;
      }
      if (REGISTERS_QUEUE.includes(file)) continue;
      const literal = QUEUE_LITERAL.exec(text);
      if (literal) {
        offenders.push(
          `${file}:${lineOf(text, literal.index)}: names the queue outside the starter`
        );
      }
    }
    expect(
      offenders,
      "Start a run with startAutomationRun (@synap/jobs utils/automation-start.ts): the run's chain must travel as its cause, through the one starter."
    ).toEqual([]);
  });
});

/** An automation's own write path in jobs: derived from the folders. */
const WRITE_PATH = [...stripped.keys()].filter(
  (f) =>
    f.startsWith("packages/jobs/src/workers/steps/") ||
    f === "packages/jobs/src/workers/automation-executor.ts" ||
    f === "packages/jobs/src/utils/lifecycle-move.ts"
);

describe("P5: an automation's writes carry its chain (reactions plan R2)", () => {
  it("SELF-CHECK: the call reader returns each call's whole argument, nested calls included", () => {
    const sample = `await emitSideEffects({ a: f(1), cause: g(x) });\nemitSideEffects({ b: 2 })`;
    expect(callArguments(sample, "emitSideEffects")).toEqual([
      "{ a: f(1), cause: g(x) }",
      "{ b: 2 }",
    ]);
  });

  it("NON-VACUITY: the write path holds the output emits and the status move", () => {
    expect(WRITE_PATH).toContain("packages/jobs/src/workers/steps/output.ts");
    const emits = WRITE_PATH.flatMap((f) =>
      callArguments(stripped.get(f)!, "emitSideEffects")
    );
    expect(emits.length).toBeGreaterThanOrEqual(2);
    expect(
      callArguments(
        stripped.get("packages/jobs/src/utils/lifecycle-move.ts")!,
        "applyStatusMove"
      ).length
    ).toBeGreaterThanOrEqual(1);
  });

  it("every emit in an automation's write path names the run's cause", () => {
    const unattributed = WRITE_PATH.flatMap((f) =>
      callArguments(stripped.get(f)!, "emitSideEffects")
        .filter((args) => !/\bcause\s*:/.test(args))
        .map((args) => `${f}: emitSideEffects(${args.slice(0, 80)}…)`)
    );
    expect(
      unattributed,
      "An automation's write reaches other reactions and automations only through its chain: pass `cause: causeOfAutomationChain(automationContext)`."
    ).toEqual([]);
  });

  it("an automation's status move hands its cause to the move door", () => {
    const text = stripped.get("packages/jobs/src/utils/lifecycle-move.ts")!;
    const body = text.slice(
      text.indexOf("export async function moveStatusFromAutomation"),
      text.indexOf("export async function applyApprovedStatusMove")
    );
    const moves = callArguments(body, "applyStatusMove");
    expect(moves).toHaveLength(1);
    expect(
      moves[0],
      "moveStatusFromAutomation must pass `cause` to applyStatusMove: the move's cause is how the reactions engine and the matcher continue the run's chain."
    ).toMatch(/\bcause\s*:/);
  });
});
