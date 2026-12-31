/**
 * The generic evaluator of a declared delivery-fact map, over a FIXTURE map
 * (`__fixtures__/delivery-facts.json`, a copy of the block the GitHub package
 * declares as `spec.metadata.deliveryFacts`; the catalog's own test holds it
 * equal). The pod holds no table: every expectation here is read through the
 * map, so deleting a rule from the fixture turns its test red.
 *
 * NEGATIVE CONTROLS: in `evaluate-delivery-facts.ts`, (a) make a fold miss
 * return `undefined` instead of `DROP` (the unknown-conclusion test goes red);
 * (b) drop the `ifSame` check in `readField` (the fork test goes red); (c)
 * make `rules.find` ignore `when` (the not-merged close test goes red).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDeliveryFactMap } from "@synap-core/types/delivery-facts";

import {
  mapDeliveryToFact,
  readDeliveryPath,
} from "../evaluate-delivery-facts.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const parsed = parseDeliveryFactMap(
  JSON.parse(
    readFileSync(join(HERE, "../__fixtures__/delivery-facts.json"), "utf8")
  )
);
if (!parsed.ok) throw new Error(`fixture map does not parse: ${parsed.error}`);
const MAP = parsed.map;

const REPO = "Synap-core/backend";

function pr(over: Record<string, unknown> = {}) {
  return {
    action: "opened",
    repository: { full_name: REPO, default_branch: "main" },
    pull_request: {
      number: 7,
      html_url: `https://example.test/pull/7`,
      created_at: "2026-12-20T10:00:00Z",
      updated_at: "2026-12-20T10:05:00Z",
      closed_at: "2026-12-20T10:30:00Z",
      merged_at: "2026-12-20T10:20:00Z",
      merge_commit_sha: "m".repeat(40),
      merged: false,
      title: "T",
      body: "Pod session: s",
      head: { sha: "h".repeat(40), ref: "feat/x", repo: { full_name: REPO } },
      base: { ref: "main" },
      user: { login: "octocat" },
      ...over,
    },
  };
}

describe("mapDeliveryToFact over the declared map", () => {
  it("opened and reopened are the same fact at different times", () => {
    const o = mapDeliveryToFact(MAP, "pull_request", "opened", pr());
    const r = mapDeliveryToFact(MAP, "pull_request", "reopened", pr());
    expect(o).toMatchObject({
      type: "dev.pr_opened",
      subjectRef: `${REPO}#7`,
      subjectType: "pull_request",
      occurredAt: "2026-12-20T10:00:00Z",
    });
    expect(r).toMatchObject({ occurredAt: "2026-12-20T10:05:00Z" });
    expect(o!.data).toMatchObject({
      sha: "h".repeat(40),
      intoDefault: true,
      body: "Pod session: s",
      source: "github-app",
    });
  });

  it("closed splits on `when`: merged and not merged are different facts", () => {
    const merged = mapDeliveryToFact(
      MAP,
      "pull_request",
      "closed",
      pr({ merged: true })
    );
    expect(merged).toMatchObject({
      type: "dev.pr_merged",
      occurredAt: "2026-12-20T10:20:00Z",
    });
    expect(merged!.data.sha).toBe("m".repeat(40));
    const closed = mapDeliveryToFact(MAP, "pull_request", "closed", pr());
    expect(closed).toMatchObject({
      type: "dev.pr_closed",
      occurredAt: "2026-12-20T10:30:00Z",
    });
    expect(closed!.data.sha).toBe("h".repeat(40));
  });

  it("a fork's PR body is dropped (absent, not null)", () => {
    const fork = pr({
      head: { sha: "h", ref: "x", repo: { full_name: "someone/backend" } },
    });
    const f = mapDeliveryToFact(MAP, "pull_request", "opened", fork)!;
    expect("body" in f.data).toBe(false);
  });

  it("a body is cut at the declared cap", () => {
    const f = mapDeliveryToFact(
      MAP,
      "pull_request",
      "opened",
      pr({ body: "x".repeat(70_000) })
    )!;
    expect((f.data.body as string).length).toBe(65_536);
  });

  it("folds a conclusion, and a conclusion outside the table drops the fact", () => {
    const suite = (conclusion: string) => ({
      repository: { full_name: REPO },
      check_suite: {
        head_sha: "c".repeat(40),
        updated_at: "2026-12-20T12:00:00Z",
        conclusion,
        app: { name: "Actions" },
        pull_requests: [{ number: 7 }],
      },
    });
    const f = mapDeliveryToFact(
      MAP,
      "check_suite",
      "completed",
      suite("startup_failure")
    );
    expect(f).toMatchObject({
      type: "ci.finished",
      subjectRef: `${REPO}@${"c".repeat(40)}`,
      subjectType: "ci_run",
    });
    expect(f!.data).toMatchObject({
      status: "failure",
      conclusion: "startup_failure",
      pr: 7,
      workflow: "Actions",
    });
    expect(
      mapDeliveryToFact(MAP, "check_suite", "completed", suite("stale"))!.data
        .status
    ).toBe("cancelled");
    expect(
      mapDeliveryToFact(MAP, "check_suite", "completed", suite("brand_new"))
    ).toBeNull();
  });

  it("a workflow run carries its url and name", () => {
    const f = mapDeliveryToFact(MAP, "workflow_run", "completed", {
      repository: { full_name: REPO },
      workflow_run: {
        head_sha: "d".repeat(40),
        conclusion: "success",
        html_url: "https://example.test/runs/9",
        name: "CI",
        updated_at: "2026-12-20T12:30:00Z",
      },
    })!;
    expect(f.data).toMatchObject({
      url: "https://example.test/runs/9",
      workflow: "CI",
      status: "success",
    });
  });

  it("no rule, or a subject that cannot be named, is null", () => {
    expect(mapDeliveryToFact(MAP, "pull_request", "labeled", pr())).toBeNull();
    expect(mapDeliveryToFact(MAP, "push", null, pr())).toBeNull();
    expect(
      mapDeliveryToFact(MAP, "pull_request", "opened", { action: "opened" })
    ).toBeNull();
  });

  it("an empty map maps nothing (the reader never hands one over)", () => {
    expect(
      mapDeliveryToFact(
        { source: "x", rules: [] },
        "pull_request",
        "opened",
        pr()
      )
    ).toBeNull();
  });
});

describe("readDeliveryPath", () => {
  it("reads dotted and indexed paths, undefined on any missing step", () => {
    const v = { a: { b: [{ c: 1 }] }, n: null };
    expect(readDeliveryPath(v, "a.b[0].c")).toBe(1);
    expect(readDeliveryPath(v, "a.b[1].c")).toBeUndefined();
    expect(readDeliveryPath(v, "n")).toBeUndefined();
    expect(readDeliveryPath(v, "a..b")).toBeUndefined();
  });
});

describe("a workflow run's start", () => {
  const run = {
    action: "requested",
    repository: { full_name: REPO },
    workflow_run: {
      head_sha: "e".repeat(40),
      head_branch: "feat/x",
      updated_at: "2026-12-24T09:00:00Z",
      html_url: `https://github.com/${REPO}/actions/runs/11`,
      name: "CI",
      pull_requests: [{ number: 7 }],
      conclusion: null,
    },
  };

  it("requested is ci.started on the run's sha, the subject its finish shares, with no verdict", () => {
    const started = mapDeliveryToFact(MAP, "workflow_run", "requested", run);
    expect(started).toMatchObject({
      type: "ci.started",
      subjectType: "ci_run",
      subjectRef: `${REPO}@${"e".repeat(40)}`,
      data: { sha: "e".repeat(40), pr: 7, workflow: "CI", repo: REPO },
    });
    expect(started!.data).not.toHaveProperty("status");
    const finished = mapDeliveryToFact(MAP, "workflow_run", "completed", {
      ...run,
      action: "completed",
      workflow_run: { ...run.workflow_run, conclusion: "success" },
    });
    expect(finished!.subjectRef).toBe(started!.subjectRef);
  });

  it("in_progress is no fact: only a start and a finish are", () => {
    expect(
      mapDeliveryToFact(MAP, "workflow_run", "in_progress", run)
    ).toBeNull();
  });
});
