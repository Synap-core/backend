import { describe, expect, it } from "vitest";
import type { StartState } from "../../_lib/start-model";
import { accessContinue, accessPageDestination } from "./access-model";

describe("accessContinue", () => {
  it("two ways in: Continue", () => {
    expect(
      accessContinue({ kind: "ready", count: 2, enforce: true, enough: true })
    ).toBe("continue");
  });
  it("fewer than two: Skip for now, so the step never pretends it is done", () => {
    expect(
      accessContinue({ kind: "ready", count: 1, enforce: true, enough: false })
    ).toBe("skip");
  });
  it("GUARDRAIL: an unknown or failed count is never 'enough'", () => {
    expect(accessContinue({ kind: "failed" })).toBe("skip");
    expect(accessContinue({ kind: "loading" })).toBe("skip");
  });
});

describe("accessPageDestination", () => {
  const ok = (next: StartState["next"]) =>
    ({
      ok: true,
      data: { due: next !== null, journey: null, next, cloud: null },
    }) as const;

  it("the step open: drawn as the step", () => {
    expect(accessPageDestination(ok("start:access"))).toEqual({
      kind: "render",
      revisit: false,
    });
  });
  it("a finished journey: drawn as a revisit, never bounced Home (the quiet line leads here)", () => {
    expect(accessPageDestination(ok(null))).toEqual({
      kind: "render",
      revisit: true,
    });
    expect(accessPageDestination(ok("start:done"))).toEqual({
      kind: "render",
      revisit: true,
    });
  });
  it("an admin who joined a pod already set up: a revisit, never the work question", () => {
    expect(
      accessPageDestination({
        ok: true,
        data: { due: false, journey: null, next: "start:intent", cloud: null },
      })
    ).toEqual({ kind: "render", revisit: true });
  });
  it("the work question unanswered goes first", () => {
    expect(accessPageDestination(ok("start:intent")).kind).toBe("redirect");
  });
  it("GUARDRAIL: a failed read redirects, never draws the step on a guess", () => {
    expect(
      accessPageDestination({ ok: false, status: 503, message: "down" }).kind
    ).toBe("redirect");
  });
});
