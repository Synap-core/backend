import { describe, expect, it } from "vitest";
import {
  POD_PURPOSE_SUBJECT_MAX,
  POD_SCOPE_LINE_MAX_BYTES,
  POD_SCOPE_UNSET_LINE,
  cleanPodSubjectName,
  podScopeText,
  readPodPurpose,
  suggestPodPurposeKind,
} from "./index.js";

const bytes = (s: string) => new TextEncoder().encode(s).length;

describe("podScopeText — the one text every door gives an AI", () => {
  it("team: names the company and keeps everything else out", () => {
    const t = podScopeText({ kind: "team", subject: { name: "Sillage" } });
    expect(t.kind).toBe("team");
    expect(t.line).toBe(
      "This is the Sillage team pod: use it only for this team's work, and keep everything else out of it."
    );
    expect(t.block.join(" ")).toMatch(/never their private life/);
    expect(t.block.join(" ")).toMatch(/filed for review/);
  });

  it("personal: the hub for everything, memory allowed", () => {
    const t = podScopeText({ kind: "personal", subject: { name: "Antoine" } });
    expect(t.line).toMatch(/^This is Antoine's personal Synap pod: their hub/);
    expect(t.block.join(" ")).toContain("`remember_fact`");
    // A personal pod links team work, never copies it (founder choice 2).
    expect(t.block.join(" ")).toMatch(/keep a link to it here, never a copy/);
  });

  it("personal without a name still reads as a sentence", () => {
    expect(podScopeText({ kind: "personal" }).line).toMatch(
      /^This is the person's personal Synap pod/
    );
  });

  it("unset: today's first sentence, and the block says to ask the admin once", () => {
    const t = podScopeText(null);
    expect(t.kind).toBe("unset");
    expect(t.line).toBe(POD_SCOPE_UNSET_LINE);
    expect(t.block.join(" ")).toMatch(/ask them once/);
  });

  it(`every line fits ${POD_SCOPE_LINE_MAX_BYTES} bytes, even with the longest name`, () => {
    const longest = "É".repeat(POD_PURPOSE_SUBJECT_MAX);
    for (const kind of ["team", "personal"] as const) {
      const line = podScopeText({ kind, subject: { name: longest } }).line;
      // Non-vacuity: the name made it in whole.
      expect(line).toContain(longest);
      expect(bytes(line)).toBeLessThanOrEqual(POD_SCOPE_LINE_MAX_BYTES);
    }
  });
});

describe("cleanPodSubjectName", () => {
  it("one line, no code marks, cut at a word", () => {
    expect(cleanPodSubjectName("  Acme\n`Corp`  ")).toBe("Acme Corp");
    expect(cleanPodSubjectName("   ")).toBeNull();
    expect(cleanPodSubjectName(42)).toBeNull();
    const long = cleanPodSubjectName("word ".repeat(40))!;
    expect(long.length).toBeLessThanOrEqual(POD_PURPOSE_SUBJECT_MAX);
    expect(long.endsWith("word")).toBe(true);
  });
});

describe("readPodPurpose", () => {
  it("reads a stored purpose and refuses a malformed one", () => {
    expect(
      readPodPurpose({
        kind: "team",
        subject: { name: "Menteo client" },
        setBy: "u1",
        setAt: "2026-12-18T00:00:00.000Z",
        source: "onboarding",
      })
    ).toEqual({
      kind: "team",
      subject: { name: "Menteo client" },
      setBy: "u1",
      setAt: "2026-12-18T00:00:00.000Z",
      source: "onboarding",
    });
    expect(readPodPurpose({ kind: "company" })).toBeNull();
    expect(readPodPurpose("team")).toBeNull();
    expect(readPodPurpose(undefined)).toBeNull();
  });
});

describe("suggestPodPurposeKind", () => {
  it("a handed-over pod is offered as team, any other as personal", () => {
    expect(suggestPodPurposeKind({ managed: true })).toBe("team");
    expect(suggestPodPurposeKind({ managed: false })).toBe("personal");
  });
});
