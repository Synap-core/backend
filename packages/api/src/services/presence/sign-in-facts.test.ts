/**
 * `signInFactsFromIdentity`: a password someone SET versus the random one a
 * Synap Cloud join creates, and the Synap Cloud `oidc` credential. Pure:
 * Kratos is not reached.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@synap/auth", async () => {
  const actual =
    await vi.importActual<typeof import("@synap/auth")>("@synap/auth");
  return { ...actual, kratosAdmin: {} };
});

import { createHash } from "node:crypto";
import { signInFactsFromIdentity } from "./sign-in-facts.js";

/** Mirrors `@synap/auth` pod-held-credential (the marker key and the fingerprint). */
const BOOTSTRAP_PASSWORD_METADATA_KEY = "synapBootstrapPassword";
const passwordHashFingerprint = (h: string) =>
  `sha256:${createHash("sha256").update(h).digest("hex")}`;

const password = (hash: string) => ({
  password: { config: { hashed_password: hash } },
});

describe("signInFactsFromIdentity", () => {
  it("no credentials: no password, not linked", () => {
    expect(signInFactsFromIdentity({ credentials: {} })).toEqual({
      hasPassword: false,
      cloudLinked: false,
    });
    expect(signInFactsFromIdentity(null)).toEqual({
      hasPassword: false,
      cloudLinked: false,
    });
  });

  it("a password someone set counts", () => {
    expect(
      signInFactsFromIdentity({ credentials: password("$argon2id$set") })
        .hasPassword
    ).toBe(true);
  });

  it("GUARDRAIL: the random password a Cloud join creates is not a password", () => {
    const identity = {
      metadata_admin: {
        [BOOTSTRAP_PASSWORD_METADATA_KEY]: {
          fingerprint: passwordHashFingerprint("$argon2id$random"),
        },
      },
      credentials: {
        ...password("$argon2id$random"),
        oidc: { config: { providers: [{ provider: "cp", subject: "u1" }] } },
      },
    };
    expect(signInFactsFromIdentity(identity)).toEqual({
      hasPassword: false,
      cloudLinked: true,
    });
  });

  it("a Cloud joiner who then set a password has one", () => {
    const identity = {
      metadata_admin: {
        [BOOTSTRAP_PASSWORD_METADATA_KEY]: {
          fingerprint: passwordHashFingerprint("$argon2id$random"),
        },
      },
      credentials: password("$argon2id$mine"),
    };
    expect(signInFactsFromIdentity(identity).hasPassword).toBe(true);
  });

  it("linked is read from the cp provider or its identifier, not another provider", () => {
    expect(
      signInFactsFromIdentity({
        credentials: { oidc: { identifiers: ["cp:abc"] } },
      }).cloudLinked
    ).toBe(true);
    expect(
      signInFactsFromIdentity({
        credentials: {
          oidc: { config: { providers: [{ provider: "github" }] } },
        },
      }).cloudLinked
    ).toBe(false);
  });
});
