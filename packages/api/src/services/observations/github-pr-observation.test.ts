/**
 * A GitHub `pull_request` delivery as a dev-loop observation: each action the
 * Action reports, nothing for the rest, and the fields the fact key reads.
 */
import { describe, it, expect } from "vitest";
import { checkDevLoopPayload } from "@synap-core/types";
import { observationFactKey } from "./fact-key.js";
import {
  githubPullRequestObservation,
  isGithubDelivery,
} from "./github-pr-observation.js";
import { githubPrPayload } from "./github-pr-fixtures.js";

describe("githubPullRequestObservation", () => {
  it("opened -> dev.pr_opened at created_at; a payload the dev-loop contract accepts", () => {
    const o = githubPullRequestObservation("pull_request", githubPrPayload());
    expect(o?.type).toBe("dev.pr_opened");
    expect(o?.subjectRef).toBe("Synap-core/backend#77");
    expect(o?.occurredAt?.toISOString()).toBe("2026-12-18T10:00:00.000Z");
    expect(o?.data.source).toBe("github-webhook");
    expect(o?.data.sessionId).toBe("205ca21f-6ff6-4b59-a16a-0659a8530ea0");
    expect(checkDevLoopPayload(o!.type, o!.data)).toMatchObject({ ok: true });
  });

  it("reopened -> dev.pr_opened at updated_at", () => {
    const o = githubPullRequestObservation(
      "pull_request",
      githubPrPayload({ action: "reopened" })
    );
    expect(o?.type).toBe("dev.pr_opened");
    expect(o?.occurredAt?.toISOString()).toBe("2026-12-18T11:00:00.000Z");
  });

  it("closed merged -> dev.pr_merged at merged_at, with the merge commit and intoDefault", () => {
    const o = githubPullRequestObservation(
      "pull_request",
      githubPrPayload({ action: "closed", merged: true })
    );
    expect(o?.type).toBe("dev.pr_merged");
    expect(o?.occurredAt?.toISOString()).toBe("2026-12-18T12:30:00.000Z");
    expect(o?.data.sha).toBe("c".repeat(40));
    expect(o?.data.intoDefault).toBe(true);
  });

  it("closed unmerged -> dev.pr_closed at closed_at", () => {
    const o = githubPullRequestObservation(
      "pull_request",
      githubPrPayload({ action: "closed", merged: false })
    );
    expect(o?.type).toBe("dev.pr_closed");
    expect(o?.occurredAt?.toISOString()).toBe("2026-12-18T12:00:00.000Z");
    expect(o?.data.sha).toBe("b".repeat(40));
  });

  it("enqueued -> dev.merge_queued at updated_at", () => {
    const o = githubPullRequestObservation(
      "pull_request",
      githubPrPayload({ action: "enqueued" })
    );
    expect(o?.type).toBe("dev.merge_queued");
    expect(o?.occurredAt?.toISOString()).toBe("2026-12-18T11:00:00.000Z");
  });

  it("every other action and every other event maps to nothing", () => {
    for (const action of ["edited", "synchronize", "labeled", "dequeued"]) {
      expect(
        githubPullRequestObservation(
          "pull_request",
          githubPrPayload({ action })
        )
      ).toBeNull();
    }
    for (const event of [
      "check_suite",
      "check_run",
      "workflow_run",
      "push",
      "status",
      undefined,
    ]) {
      expect(githubPullRequestObservation(event, githubPrPayload())).toBeNull();
    }
    expect(githubPullRequestObservation("pull_request", "not json")).toBeNull();
    expect(githubPullRequestObservation("pull_request", {})).toBeNull();
  });

  it("a fork's PR carries no body and no session (a fork cannot aim the pod's facts)", () => {
    const o = githubPullRequestObservation(
      "pull_request",
      githubPrPayload({ fork: true })
    );
    expect(o?.data.body).toBeUndefined();
    expect(o?.data.sessionId).toBeUndefined();
  });

  it("an unreadable time is no fact, never a fact keyed differently", () => {
    expect(
      githubPullRequestObservation(
        "pull_request",
        githubPrPayload({ createdAt: "yesterday-ish" })
      )
    ).toBeNull();
  });

  it("the fact key reads repo, number and occurredAt", () => {
    const o = githubPullRequestObservation("pull_request", githubPrPayload())!;
    expect(observationFactKey(o.type, o.data, o.occurredAt)).toBe(
      "dev.pr_opened:synap-core/backend#77@2026-12-18T10:00:00.000Z"
    );
  });
});

describe("isGithubDelivery", () => {
  const of = (h: Record<string, string>) => (n: string) => h[n];
  const good = {
    "x-github-event": "pull_request",
    "x-github-delivery": "abc",
    "user-agent": "GitHub-Hookshot/044aadd",
  };
  it("needs the event, the delivery id and GitHub's agent", () => {
    expect(isGithubDelivery(of(good))).toBe(true);
    expect(isGithubDelivery(of({ ...good, "user-agent": "curl/8" }))).toBe(
      false
    );
    expect(isGithubDelivery(of({ ...good, "x-github-delivery": "" }))).toBe(
      false
    );
    expect(isGithubDelivery(of({ "x-synap-event": "pull_request" }))).toBe(
      false
    );
  });
});
