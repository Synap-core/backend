/**
 * The webhook's PR map (packages/api .../github-pr-observation.ts) and the
 * Action's (`observationFromEvent`, pod-observation.mjs) are one map: for
 * every PR action, the same type, subject, occurrence time and dev-loop
 * payload (bar `source`, which names the producer), hence the same fact key.
 * A drift here makes one PR transition two facts (two session wake-ups).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { describe, expect, it } from "vitest";
import { observationFactKey } from "../packages/api/src/services/observations/fact-key.ts";
import { githubPullRequestObservation } from "../packages/api/src/services/observations/github-pr-observation.ts";
import { githubPrPayload } from "../packages/api/src/services/observations/github-pr-fixtures.ts";
import { observationFromEvent } from "./pod-observation.mjs";

const CASES = [
  githubPrPayload(),
  githubPrPayload({ action: "reopened" }),
  githubPrPayload({ action: "closed", merged: true }),
  githubPrPayload({ action: "closed", merged: false }),
  githubPrPayload({ action: "enqueued" }),
  githubPrPayload({ fork: true }),
  githubPrPayload({ action: "edited" }),
  githubPrPayload({ action: "synchronize" }),
];

describe("the webhook and the Action map a pull_request the same way", () => {
  for (const payload of CASES) {
    const label = `${payload.action} merged=${payload.pull_request.merged} fork=${payload.pull_request.head.repo.full_name !== "Synap-core/backend"}`;
    it(label, () => {
      const action = observationFromEvent("pull_request", payload);
      const hook = githubPullRequestObservation("pull_request", payload);
      if (!action) {
        expect(hook).toBeNull();
        return;
      }
      expect(hook).not.toBeNull();
      expect(hook!.type).toBe(action.type);
      expect(hook!.subjectRef).toBe(action.subjectId);
      expect(hook!.subjectType).toBe(action.subjectType);
      expect(hook!.occurredAt?.toISOString()).toBe(
        action.occurredAt
          ? new Date(action.occurredAt).toISOString()
          : undefined
      );
      const { source: a, ...actionData } = action.data;
      const { source: w, ...hookData } = hook!.data;
      expect(a).toBe("github-actions");
      expect(w).toBe("github-webhook");
      expect(hookData).toEqual(actionData);
      expect(observationFactKey(hook!.type, hook!.data, hook!.occurredAt)).toBe(
        observationFactKey(
          action.type,
          action.data,
          action.occurredAt ? new Date(action.occurredAt) : undefined
        )
      );
    });
  }

  it("no check_suite, check_run, push or status event is a PR fact", () => {
    for (const event of ["check_suite", "check_run", "push", "status"]) {
      expect(githubPullRequestObservation(event, githubPrPayload())).toBeNull();
    }
  });
});
