import { describe, expect, it } from "vitest";
import { keepAccessHref, passwordOffer } from "./keep-access-model";

const read = (
  data:
    { hasPassword: boolean | null; cloudLinked: boolean | null } | undefined,
  extra: { isLoading?: boolean; error?: unknown } = {}
) => ({
  isLoading: extra.isLoading ?? false,
  error: extra.error ?? null,
  data,
});

describe("passwordOffer", () => {
  it("Synap Cloud and no password: offered", () => {
    expect(
      passwordOffer(read({ hasPassword: false, cloudLinked: true }))
    ).toEqual({ kind: "offer" });
  });
  it("a password held, or no Synap Cloud: nothing to offer", () => {
    expect(
      passwordOffer(read({ hasPassword: true, cloudLinked: true }))
    ).toEqual({ kind: "none" });
    expect(
      passwordOffer(read({ hasPassword: false, cloudLinked: false }))
    ).toEqual({ kind: "none" });
  });
  it("GUARDRAIL: a failed read is failed, never 'has one' nor 'has none'", () => {
    expect(passwordOffer(read(undefined, { error: new Error("503") }))).toEqual(
      {
        kind: "failed",
      }
    );
    expect(passwordOffer(read(undefined, { isLoading: true }))).toEqual({
      kind: "loading",
    });
  });
});

describe("passwordOffer, unmeasured facts (null)", () => {
  it.each([
    [null, true],
    [false, null],
    [null, null],
  ])(
    "hasPassword %s, cloudLinked %s: a failed read, never 'none' nor an offer",
    (hasPassword, cloudLinked) => {
      expect(passwordOffer(read({ hasPassword, cloudLinked }))).toEqual({
        kind: "failed",
      });
    }
  );
});

describe("keepAccessHref", () => {
  it("an admin goes to the last chapter, a member to their Security page", () => {
    expect(keepAccessHref("admin")).toBe("/start/access");
    expect(keepAccessHref("member")).toBe("/settings/security#ways-in");
  });
});
