/**
 * The signed `state` of a hosted sign-in link: bound to the person who asked
 * for it, limited in time, refused when it is anything else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLAIM_STATE_TTL_MS,
  signClaimState,
  verifyClaimState,
} from "./messaging-claim-state.js";

beforeEach(() => {
  vi.stubEnv("JWT_SECRET", "claim-state-secret");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the hosted sign-in state", () => {
  it("names the person it was issued to", () => {
    expect(verifyClaimState(signClaimState("user-1"))).toBe("user-1");
  });

  it("is refused when it is a bare user id, empty or not a string", () => {
    for (const bad of ["user-1", "", undefined, null, 42, "a.b.c"]) {
      expect(verifyClaimState(bad)).toBeNull();
    }
  });

  it("is refused when its person is swapped for another", () => {
    const [, sig] = signClaimState("user-1").split(".");
    const other = signClaimState("user-2").split(".")[0];
    expect(verifyClaimState(`${other}.${sig}`)).toBeNull();
  });

  it("is refused when it was signed with another key", () => {
    const state = signClaimState("user-1");
    vi.stubEnv("JWT_SECRET", "another-secret");
    expect(verifyClaimState(state)).toBeNull();
  });

  it("is refused once it has expired", () => {
    const issued = 1_000_000;
    const state = signClaimState("user-1", issued);
    expect(verifyClaimState(state, issued + CLAIM_STATE_TTL_MS - 1)).toBe(
      "user-1"
    );
    expect(verifyClaimState(state, issued + CLAIM_STATE_TTL_MS + 1)).toBeNull();
  });

  it("cannot be issued, nor read, without a signing secret", () => {
    vi.stubEnv("JWT_SECRET", "");
    vi.stubEnv("HUB_JWT_SECRET", "");
    expect(() => signClaimState("user-1")).toThrow();
    expect(verifyClaimState("a.b")).toBeNull();
  });
});
