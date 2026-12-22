import { describe, expect, it } from "vitest";
import { INBOUND_VERIFIERS, isInboundVerifier } from "./index.js";

describe("INBOUND_VERIFIERS", () => {
  it("holds exactly the declared members", () => {
    expect([...INBOUND_VERIFIERS].sort()).toEqual([
      "calcom-hmac",
      "cp-relay",
      "fireflies-hmac",
      "github-hmac",
      "hmac-sha256",
      "mailgun-hmac",
      "unipile-hmac",
      "url-token",
    ]);
  });

  it("accepts a member and refuses anything else", () => {
    expect(isInboundVerifier("github-hmac")).toBe(true);
    for (const value of ["github", "", "toString", undefined, null])
      expect(isInboundVerifier(value), String(value)).toBe(false);
  });
});
