import { describe, expect, it } from "vitest";
import { wayForward } from "./way-forward-model";

describe("wayForward", () => {
  it("a passkey or a password: sign in again with what they hold", () => {
    expect(wayForward({ passkeys: 1, hasPassword: false })).toEqual({
      kind: "sign-in",
      via: "passkey",
    });
    expect(wayForward({ passkeys: 0, hasPassword: true })).toEqual({
      kind: "sign-in",
      via: "password",
    });
    expect(wayForward({ passkeys: 2, hasPassword: true })).toEqual({
      kind: "sign-in",
      via: "either",
    });
    expect(wayForward({ passkeys: 1, hasPassword: null })).toEqual({
      kind: "sign-in",
      via: "passkey",
    });
  });

  it("neither (a Synap Cloud only person): add a passkey, never a sign-in loop", () => {
    expect(wayForward({ passkeys: 0, hasPassword: false })).toEqual({
      kind: "add-passkey",
    });
  });

  it("unreadable facts are never read as 'holds nothing'", () => {
    expect(wayForward(null)).toEqual({ kind: "unreadable" });
    expect(wayForward({ passkeys: 0, hasPassword: null })).toEqual({
      kind: "unreadable",
    });
  });

  it("recovering never offers or names a passkey", () => {
    for (const facts of [
      null,
      { passkeys: 0, hasPassword: false },
      { passkeys: 2, hasPassword: true },
    ])
      expect(wayForward(facts, { recovering: true })).toEqual({
        kind: "sign-in",
        via: "password-or-code",
      });
  });
});
