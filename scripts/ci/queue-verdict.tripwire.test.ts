/**
 * queue-verdict.mjs decides whether a push run of main may take its Full
 * suite from the merge queue's run of the same commit (founder, 2026-12-18).
 * A wrong "take" ships a commit whose Full suite nobody ran green; a wrong
 * "run it" only costs time. So every doubt must run the Full suite: no queue
 * run, another sha, a red or partial queue run, a failed read, a red or
 * missing full run before it, FULL_EVERY takes in a row.
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FULL_EVERY,
  QUEUE_VERDICT_STEP,
  queueRunProblem,
  queueVerdict,
  safetyNet,
  takenFrom,
  // @ts-expect-error — plain ESM script, no declarations
} from "./queue-verdict.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { REQUIRED_CHECKS } from "./release-gate-wait.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const SHA = "1".repeat(40);
const check = (name: string, conclusion = "success", id = 1) => ({
  id,
  name,
  status: "completed",
  conclusion,
  app: { slug: "github-actions", id: 15368 },
});
const green = () => REQUIRED_CHECKS.map((n: string) => check(n));
const queueRun = (over: object = {}) => ({
  id: 900,
  event: "merge_group",
  head_sha: SHA,
  status: "completed",
  conclusion: "success",
  check_suite_id: 90,
  html_url: "https://github.com/x/y/actions/runs/900",
  ...over,
});
const whatChanged = (queueId: number | null, conclusion = "success") => [
  {
    name: "What changed",
    conclusion,
    steps: [
      { name: "Tested scope full" },
      { name: `Queue verdict ${queueId ?? "none"}` },
    ],
  },
];

describe("queue-verdict: the pure rules", () => {
  it("the step names the queue run; 'none' and older runs (no step) took nothing", () => {
    expect(QUEUE_VERDICT_STEP.test("Queue verdict 123")).toBe(true);
    expect(takenFrom(whatChanged(123))).toBe(123);
    expect(takenFrom(whatChanged(null))).toBeNull();
    expect(takenFrom([{ name: "What changed", steps: [] }])).toBeNull();
    expect(takenFrom([])).toBeNull();
  });

  it("only a completed, green merge_group run of the SAME sha with all 5 checks green", () => {
    const ok = { ...queueRun(), checks: green() };
    expect(queueRunProblem(ok, SHA, REQUIRED_CHECKS)).toBeNull();
    const bad: [object, string][] = [
      [{ head_sha: "2".repeat(40) }, "not 111111111"],
      [{ event: "push" }, "not a merge-queue run"],
      [{ status: "in_progress", conclusion: null }, "ended in_progress"],
      [{ conclusion: "failure" }, "ended failure"],
      [{ checks: green().slice(1) }, "Release gate: missing"],
      [
        {
          checks: green().map((c: { name: string }) =>
            c.name === "API e2e" ? check("API e2e", "skipped") : c
          ),
        },
        "API e2e: skipped",
      ],
    ];
    for (const [over, why] of bad)
      expect(
        queueRunProblem({ ...ok, ...over }, SHA, REQUIRED_CHECKS),
        why
      ).toContain(why);
    expect(queueRunProblem(ok, undefined, REQUIRED_CHECKS)).toContain("not");
    expect(queueRunProblem(null, SHA, REQUIRED_CHECKS)).toBeTruthy();
    // The newest check run of a name decides (a re-run after a red).
    const rerun = [...green(), check("Full suite", "failure", 0)];
    expect(
      queueRunProblem({ ...ok, checks: rerun }, SHA, REQUIRED_CHECKS)
    ).toBeNull();
    expect(
      queueRunProblem(
        { ...ok, checks: [...green(), check("Full suite", "failure", 9)] },
        SHA,
        REQUIRED_CHECKS
      )
    ).toContain("Full suite: failure");
  });

  it("only GitHub Actions' own check runs count: another app's green is missing", () => {
    const ok = { ...queueRun(), checks: green() };
    const forged = (n: string) => ({
      ...check(n),
      id: 999,
      app: { slug: "other-app", id: 1 },
    });
    // Actions' run still wins beside a forged one; mixed stays valid.
    expect(
      queueRunProblem(
        { ...ok, checks: [...green(), forged("Full suite")] },
        SHA,
        REQUIRED_CHECKS
      )
    ).toBeNull();
    // Only a forged success for a name: treated as missing.
    expect(
      queueRunProblem(
        { ...ok, checks: [...green().slice(1), forged("Release gate")] },
        SHA,
        REQUIRED_CHECKS
      )
    ).toContain("Release gate: missing");
    // A forged green cannot hide the Actions run's newer red.
    expect(
      queueRunProblem(
        {
          ...ok,
          checks: [
            ...green(),
            check("Full suite", "failure", 5),
            forged("Full suite"),
          ],
        },
        SHA,
        REQUIRED_CHECKS
      )
    ).toContain("Full suite: failure");
  });

  it("the safety net: a green full run last and fewer than FULL_EVERY takes since", () => {
    const full = (conclusion = "success") => ({
      id: 1,
      conclusion,
      taken: null,
    });
    const took = { id: 2, conclusion: "success", taken: 900 };
    expect(safetyNet([full()])).toBeNull();
    expect(safetyNet([took, took, full()])).toBeNull();
    // A red (or cancelled) full run keeps main on full runs until one is green.
    expect(safetyNet([full("failure")])).toContain("ended failure");
    expect(safetyNet([took, full("cancelled")])).toContain("ended cancelled");
    // FULL_EVERY takes in a row: this run runs the Full suite.
    expect(FULL_EVERY).toBeGreaterThan(1);
    expect(safetyNet([...Array(FULL_EVERY - 1).fill(took), full()])).toBeNull();
    expect(safetyNet([...Array(FULL_EVERY).fill(took), full()])).toContain(
      `the last ${FULL_EVERY} push runs`
    );
    // No full run seen at all: run it.
    expect(safetyNet([])).toBeTruthy();
    expect(safetyNet([took])).toBeTruthy();
  });
});

describe("queue-verdict: the reader (What changed, push to main)", () => {
  // A fake githubGet(): path → body, every call recorded; an unknown path throws.
  const fake = (bodies: Record<string, unknown>) => {
    const calls: string[] = [];
    const get = async (path: string) => {
      calls.push(path);
      const key = Object.keys(bodies).find((k) => path.startsWith(k));
      if (!key) throw new Error(`${path}: HTTP 404`);
      return bodies[key];
    };
    return { get, calls };
  };
  const QUEUE = `/actions/workflows/ci.yml/runs?head_sha=${SHA}&event=merge_group`;
  const MAIN = "/actions/workflows/ci.yml/runs?branch=main&event=push";
  const pushRun = (id: number, conclusion = "success") => ({
    id,
    status: "completed",
    conclusion,
    created_at: new Date(Date.UTC(2026, 11, 18, 0, id)).toISOString(),
  });
  const base = (over: Record<string, unknown> = {}) => ({
    [QUEUE]: { workflow_runs: [queueRun()] },
    "/check-suites/90/check-runs": { check_runs: green() },
    [MAIN]: {
      workflow_runs: [
        { id: 50, status: "in_progress", conclusion: null, created_at: "" },
        pushRun(40),
        pushRun(30),
      ],
    },
    "/actions/runs/900/jobs": { jobs: whatChanged(null) },
    "/actions/runs/40/jobs": { jobs: whatChanged(800) },
    "/actions/runs/30/jobs": { jobs: whatChanged(null) },
    ...over,
  });
  const args = { sha: SHA, runId: 50, required: REQUIRED_CHECKS };

  it("takes the green queue run of this sha when the safety net allows", async () => {
    const { get, calls } = fake(base());
    expect(await queueVerdict(get, args)).toEqual({
      runId: 900,
      url: "https://github.com/x/y/actions/runs/900",
    });
    // The run itself (50, still running) is never read as history.
    expect(calls.some((c) => c.startsWith("/actions/runs/50/"))).toBe(false);
  });

  it("every doubt runs the Full suite", async () => {
    const cases: [string, Record<string, unknown> | null][] = [
      [
        "no queue run (an admin or direct push)",
        { [QUEUE]: { workflow_runs: [] } },
      ],
      [
        "a queue run of another sha in the answer",
        {
          [QUEUE]: { workflow_runs: [queueRun({ head_sha: "3".repeat(40) })] },
        },
      ],
      [
        "a red queue run",
        { [QUEUE]: { workflow_runs: [queueRun({ conclusion: "failure" })] } },
      ],
      [
        "a red required check on the queue run",
        {
          "/check-suites/90/check-runs": {
            check_runs: green().map((c: { name: string }) =>
              c.name === "Full suite" ? check("Full suite", "failure") : c
            ),
          },
        },
      ],
      [
        "main's last full run red",
        { [MAIN]: { workflow_runs: [pushRun(40), pushRun(30, "failure")] } },
      ],
      ["an unreadable history", { "/actions/runs/40/jobs": undefined }],
    ];
    for (const [label, over] of cases) {
      const bodies = base(over ?? {});
      for (const k of Object.keys(bodies))
        if (bodies[k] === undefined) delete bodies[k];
      const v = await queueVerdict(fake(bodies).get, args);
      expect(v.runId, label).toBeUndefined();
      expect(v.why, label).toMatch(/Full suite runs|runs it/);
    }
    expect((await queueVerdict(null, args)).why).toContain("no GitHub token");
  });

  it("a queue run that ran the selected tier (a pod-admin-only entry) is never the Full suite of a push", async () => {
    const selected = [
      {
        name: "What changed",
        conclusion: "success",
        steps: [{ name: "Tested scope selected" }],
      },
    ];
    for (const jobs of [selected, [{ name: "What changed", steps: [] }]]) {
      const v = await queueVerdict(
        fake(base({ "/actions/runs/900/jobs": { jobs } })).get,
        args
      );
      expect(v.runId).toBeUndefined();
      expect(v.why).toContain("not the full suite: the Full suite runs");
    }
    const none = [
      {
        name: "What changed",
        conclusion: "success",
        steps: [{ name: "Tested scope none" }],
      },
    ];
    expect(
      (
        await queueVerdict(
          fake(base({ "/actions/runs/900/jobs": { jobs: none } })).get,
          args
        )
      ).runId
    ).toBe(900);
  });

  it("a run superseded before it started counts for nothing", async () => {
    const { get } = fake(
      base({
        [MAIN]: {
          workflow_runs: [pushRun(45, "cancelled"), pushRun(40), pushRun(30)],
        },
        "/actions/runs/45/jobs": { jobs: [] },
      })
    );
    expect((await queueVerdict(get, args)).runId).toBe(900);
  });
});

describe("queue-verdict: the workflows that load it", () => {
  // release-gate-wait.mjs imports queue-verdict.mjs: every workflow that
  // checks out or copies release-gate-wait.mjs alone must bring it too.
  it("a sparse checkout or copy of release-gate-wait.mjs carries queue-verdict.mjs", () => {
    for (const wf of ["merge-bot.yml", "red-main.yml"]) {
      const text = readFileSync(join(REPO, ".github/workflows", wf), "utf8");
      expect(text, wf).toContain("scripts/ci/release-gate-wait.mjs");
      expect(text, wf).toContain("scripts/ci/queue-verdict.mjs");
    }
  });

  it("ci.yml: the kill switch, the step that names the queue run, and the judge's pass", () => {
    const ci = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toMatch(/\n {10}QUEUE_VERDICT: "(on|off)"\n/);
    expect(ci).toContain(
      "queue_verdict: ${{ steps.decide.outputs.queue_verdict }}"
    );
    expect(ci).toContain(
      "- name: Queue verdict ${{ steps.decide.outputs.queue_verdict || 'none' }}"
    );
    const judge = ci.slice(ci.indexOf("\n  full-suite:\n"));
    const taken = judge.slice(
      judge.indexOf("- name: Taken from the merge queue"),
      judge.indexOf("- name: Not affected")
    );
    expect(taken).toContain("needs.changes.result == 'success'");
    expect(taken).toContain("needs.changes.outputs.suites == 'false'");
    expect(taken).toContain("needs.changes.outputs.queue_verdict != ''");
    expect(taken).toContain("needs.changes.outputs.hold == ''");
    expect(taken).toContain("needs.preflight.outputs.hold != 'true'");
    expect(taken).toContain("GITHUB_STEP_SUMMARY");
    expect(taken).not.toMatch(/exit [1-9]/);
    // "Not affected" never stands in for a taken verdict, nor the reverse.
    const notAffected = judge.slice(judge.indexOf("- name: Not affected"));
    expect(notAffected.split("\n")[1]).toContain(
      "needs.changes.outputs.queue_verdict == ''"
    );
  });
});
