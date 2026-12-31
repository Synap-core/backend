import { describe, expect, it } from "vitest";
import {
  EMPTY_EXCEPTION_DRAFT,
  addFromAddress,
  createExceptionInput,
  targetFromKey,
  targetKey,
  type ExceptionDraft,
  type ExceptionTarget,
} from "./add-exception-model";

const draft = (over: Partial<ExceptionDraft>): ExceptionDraft => ({
  ...EMPTY_EXCEPTION_DRAFT,
  ...over,
});

const GMAIL: ExceptionTarget = { kind: "tool", toolId: "gmail" };
const DOCUMENT_EDITS: ExceptionTarget = { kind: "documentEdits" };

describe("Add exception: the governanceRules.create input", () => {
  it("waits for a target and a mode; nothing is preselected", () => {
    expect(EMPTY_EXCEPTION_DRAFT.mode).toBeNull();
    expect(createExceptionInput(EMPTY_EXCEPTION_DRAFT)).toBeNull();
    expect(createExceptionInput(draft({ what: GMAIL }))).toBeNull();
    expect(createExceptionInput(draft({ mode: "never" }))).toBeNull();
  });

  it("every agent, everywhere: a pod row for any agent naming the tool", () => {
    expect(createExceptionInput(draft({ what: GMAIL, mode: "never" }))).toEqual(
      {
        principalKind: "any",
        scopeKind: "pod",
        targetKind: "capability",
        targetPattern: "gmail",
        verdict: "deny",
      }
    );
  });

  it("one agent in one space; each mode is its verdict", () => {
    const base = {
      who: "agent" as const,
      agentUserId: "a1",
      what: GMAIL,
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

  it("document edits: an action rule on document.update, no tool needed", () => {
    expect(
      createExceptionInput(draft({ what: DOCUMENT_EDITS, mode: "ask" }))
    ).toEqual({
      principalKind: "any",
      scopeKind: "pod",
      targetKind: "action",
      targetPattern: "document.update",
      verdict: "propose",
    });
  });

  it("new cells: Asks first writes a rule on cell.define, no tool needed", () => {
    // Through the select's own key: what the person picks is what is sent.
    const what = targetFromKey("new-cells");
    expect(createExceptionInput(draft({ what, mode: "ask" }))).toEqual({
      principalKind: "any",
      scopeKind: "pod",
      targetKind: "action",
      targetPattern: "cell.define",
      verdict: "propose",
    });
  });

  it("the What select's keys round-trip; a tool id is never one of the others", () => {
    const lookalikes = ["document-edits", "new-cells"].map(
      (toolId): ExceptionTarget => ({ kind: "tool", toolId })
    );
    for (const what of [
      GMAIL,
      DOCUMENT_EDITS,
      { kind: "newCells" } as const,
      ...lookalikes,
    ])
      expect(targetFromKey(targetKey(what))).toEqual(what);
    expect(targetFromKey(undefined)).toBeNull();
  });

  it("an agent or a space chosen but not named yet is not ready", () => {
    expect(
      createExceptionInput(draft({ what: GMAIL, mode: "ask", who: "agent" }))
    ).toBeNull();
    expect(
      createExceptionInput(draft({ what: GMAIL, mode: "ask", where: "space" }))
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
      what: null,
    });
    expect(got.fromRule).toBe(R);
    // The person still picks what: not ready to send yet.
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
