/**
 * A rule made for the whole pod is a pod admin's to approve: the request says
 * so as its executor reads its scope (`readRuleScope`), whatever the payload
 * says of itself.
 */
import { describe, it, expect } from "vitest";
import { changesTheWholePod } from "./pod-wide-change.js";
import { readRuleScope } from "../rules/index.js";

const made = (scope: unknown, type: string | null = "create") => ({
  targetType: "rule",
  proposalType: type,
  data: { sourceId: "u", data: { intent: "x", scope } },
});

describe("a request to make a rule, judged as its executor reads it", () => {
  it.each([
    [{ kind: "pod" }],
    [{ kind: "workspace", workspaceId: "w" }],
    [{ kind: "user" }],
    [{ kind: "everyone" }],
    [{}],
    ["pod"],
    [null],
    [undefined],
  ])(
    "scope %j: the whole pod's exactly when it is read as the pod's",
    (scope) => {
      expect(changesTheWholePod(made(scope))).toBe(
        readRuleScope(scope).kind === "pod"
      );
    }
  );

  it("an edit by its own person is not the whole pod's unless marked", () => {
    expect(changesTheWholePod(made({ kind: "pod" }, "update"))).toBe(false);
    expect(
      changesTheWholePod({
        targetType: "rule",
        proposalType: "update",
        data: { data: { forPodAdmin: true } },
      })
    ).toBe(true);
  });

  it("a type not given is answered the stricter way", () => {
    expect(changesTheWholePod(made({ kind: "pod" }, null))).toBe(true);
  });
});
