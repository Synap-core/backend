import { describe, expect, it } from "vitest";
import {
  EMPTY_EXCEPTION_DRAFT,
  addFromAddress,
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

describe("Add exception opened from an address (Know-how's Turn into an exception)", () => {
  const S = "11111111-1111-4111-8111-111111111111";
  const R = "22222222-2222-4222-8222-222222222222";
  const at = (q: string) => addFromAddress(new URLSearchParams(q));

  it("stays closed without add=1", () => {
    expect(at(`space=${S}&fromRule=${R}`)).toEqual({
      open: false,
      draft: EMPTY_EXCEPTION_DRAFT,
      fromRule: null,
    });
  });

  it("opens with the space preset, Asks first, and the rule as its reason", () => {
    const got = at(`space=${S}&add=1&fromRule=${R}`);
    expect(got.open).toBe(true);
    expect(got.draft).toMatchObject({
      where: "space",
      workspaceId: S,
      mode: "ask",
      toolId: null,
    });
    expect(got.fromRule).toBe(R);
    // The person still picks the tool: not ready to send yet.
    expect(createExceptionInput(got.draft)).toBeNull();
  });

  it("opens everywhere when no space is named", () => {
    expect(at("add=1").draft).toMatchObject({
      where: "pod",
      workspaceId: null,
    });
  });

  it("drops a malformed rule or space and still opens", () => {
    const got = at("add=1&space=nope&fromRule=not-a-rule");
    expect(got.open).toBe(true);
    expect(got.fromRule).toBeNull();
    expect(got.draft.where).toBe("pod");
  });
});
