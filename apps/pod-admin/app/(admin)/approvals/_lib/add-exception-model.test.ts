import { describe, expect, it } from "vitest";
import {
  EMPTY_EXCEPTION_DRAFT,
  createExceptionInput,
  type ExceptionDraft,
} from "./add-exception-model";

const draft = (over: Partial<ExceptionDraft>): ExceptionDraft => ({
  ...EMPTY_EXCEPTION_DRAFT,
  ...over,
});

describe("Add exception: the governanceRules.create input", () => {
  it("waits for a tool and a mode; nothing is preselected", () => {
    expect(EMPTY_EXCEPTION_DRAFT.mode).toBeNull();
    expect(createExceptionInput(EMPTY_EXCEPTION_DRAFT)).toBeNull();
    expect(createExceptionInput(draft({ toolId: "gmail" }))).toBeNull();
    expect(createExceptionInput(draft({ mode: "never" }))).toBeNull();
  });

  it("every agent, everywhere: a pod row for any agent naming the tool", () => {
    expect(
      createExceptionInput(draft({ toolId: "gmail", mode: "never" }))
    ).toEqual({
      principalKind: "any",
      scopeKind: "pod",
      targetKind: "capability",
      targetPattern: "gmail",
      verdict: "deny",
    });
  });

  it("one agent in one space; each mode is its verdict", () => {
    const base = {
      who: "agent" as const,
      agentUserId: "a1",
      toolId: "gmail",
      where: "space" as const,
      workspaceId: "w1",
    };
    expect(createExceptionInput(draft({ ...base, mode: "ask" }))).toEqual({
      principalKind: "agent",
      agentUserId: "a1",
      scopeKind: "workspace",
      workspaceId: "w1",
      targetKind: "capability",
      targetPattern: "gmail",
      verdict: "propose",
    });
    expect(
      createExceptionInput(draft({ ...base, mode: "auto" }))?.verdict
    ).toBe("auto");
  });

  it("an agent or a space chosen but not named yet is not ready", () => {
    expect(
      createExceptionInput(
        draft({ toolId: "gmail", mode: "ask", who: "agent" })
      )
    ).toBeNull();
    expect(
      createExceptionInput(
        draft({ toolId: "gmail", mode: "ask", where: "space" })
      )
    ).toBeNull();
  });
});
