/**
 * The door alone, with a method made up in this file: nothing of the module
 * changes to add it (`proofMethods.set`), and nothing it answers gets past the
 * two checks the door makes itself.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { methodKey, proofMethods } from "./methods/index.js";
import type { ProofMethod } from "./methods/types.js";
import { parseStatement } from "./statement.js";
import { METHOD_TIMEOUT_MS, verifyProof } from "./verify-proof.js";

const statement = {
  v: 1,
  factType: "test.fact",
  claim: { level: 3, tags: ["a", "b"] },
  subject: { scheme: "siren", value: "732829320" },
  claimedBy: "Someone",
  validUntil: "2027-01-01T00:00:00.000Z",
  originalHash: "a".repeat(64),
  salt: "0123456789abcdef",
};
const now = new Date("2026-06-01T00:00:00.000Z");
const digest = parseStatement(statement)!.digest;
const proof = { method: "fake", version: 1, payload: { digest } };

function register(verify: ProofMethod["verify"]) {
  const fake: ProofMethod = { method: "fake", version: 1, verify };
  proofMethods.set(methodKey(fake), fake);
}
/** A method that says valid for the digest its payload carries. */
const trusting: ProofMethod["verify"] = async ({ payload }) => ({
  result: "valid",
  digest: (payload as { digest: string }).digest,
});

function nested(levels: number): unknown {
  let value: unknown = 1;
  for (let i = 0; i < levels; i++) value = [value];
  return value;
}

afterEach(() => {
  proofMethods.delete("fake@1");
  vi.useRealTimers();
});

describe("a method added here only", () => {
  it("makes the door answer valid, about the statement's subject", async () => {
    expect(await verifyProof({ statement, proof, now })).toEqual({
      result: "unknown",
      reason: "method_unknown",
      method: "fake",
    });
    register(trusting);
    expect(await verifyProof({ statement, proof, now })).toEqual({
      result: "valid",
      reason: "verified",
      method: "fake",
      subject: statement.subject,
      validUntil: statement.validUntil,
    });
  });

  it("does not depend on the order of the statement's keys", async () => {
    register(trusting);
    const reordered = Object.fromEntries(Object.entries(statement).reverse());
    const verdict = await verifyProof({ statement: reordered, proof, now });
    expect(verdict.result).toBe("valid");
  });
});

describe("what cannot be judged is unknown", () => {
  it.each([
    ["another method", { ...proof, method: "other" }],
    ["another version", { ...proof, version: 2 }],
    ["an inherited name", { ...proof, method: "constructor" }],
  ])("%s: method_unknown", async (_name, other) => {
    register(trusting);
    const verdict = await verifyProof({ statement, proof: other, now });
    expect(verdict).toMatchObject({
      result: "unknown",
      reason: "method_unknown",
    });
  });

  it.each<[string, () => Promise<never>]>([
    ["rejects", () => Promise.reject(new Error("secret detail"))],
    [
      "throws at once",
      () => {
        throw new Error("secret detail");
      },
    ],
    ["answers no digest", async () => ({ result: "valid" }) as never],
    [
      "answers its own words",
      async () => ({ result: "unknown", reason: "secret detail" }) as never,
    ],
  ])("a method that %s", async (_name, verify) => {
    register(verify);
    expect(await verifyProof({ statement, proof, now })).toEqual({
      result: "unknown",
      reason: "method_failed",
      method: "fake",
    });
  });

  it("a method that never answers", async () => {
    vi.useFakeTimers();
    register(() => new Promise(() => undefined));
    const verdict = verifyProof({ statement, proof, now });
    await vi.advanceTimersByTimeAsync(METHOD_TIMEOUT_MS);
    expect(await verdict).toEqual({
      result: "unknown",
      reason: "method_timeout",
      method: "fake",
    });
  });

  it("a proof not bound to the challenge or audience asked for", async () => {
    register(trusting);
    for (const asked of [{ challenge: "c" }, { audience: "a" }]) {
      const verdict = await verifyProof({ statement, proof, now, ...asked });
      expect(verdict).toMatchObject({
        result: "unknown",
        reason: "not_bound",
      });
    }
    const asked = { challenge: "c", audience: "a" };
    register(async (request) => ({ ...(await trusting(request)), ...asked }));
    const verdict = await verifyProof({ statement, proof, now, ...asked });
    expect(verdict.result).toBe("valid");
  });
});

describe("a method cannot make the door skip its checks", () => {
  it.each<[string, object]>([
    ["claim", { claim: { level: 4, tags: ["a", "b"] } }],
    [
      "claim, by a __proto__ key",
      {
        claim: JSON.parse(
          '{"level":3,"tags":["a","b"],"__proto__":{"level":9}}'
        ),
      },
    ],
    ["claimedBy", { claimedBy: "Someone else" }],
    ["validUntil", { validUntil: "2028-01-01T00:00:00.000Z" }],
    ["validUntil, removed", { validUntil: null }],
    ["originalHash", { originalHash: "b".repeat(64) }],
    ["originalHash, removed", { originalHash: undefined }],
    ["subject", { subject: { scheme: "siren", value: "552100554" } }],
    ["salt", { salt: "fedcba9876543210" }],
  ])("a statement with another %s", async (_name, change) => {
    register(trusting);
    const changed = { ...statement, ...change };
    expect(await verifyProof({ statement: changed, proof, now })).toEqual({
      result: "invalid",
      reason: "digest_mismatch",
      method: "fake",
    });
  });

  it("an expired statement, even when the method moves the clock", async () => {
    register(async (request) => {
      request.now.setFullYear(1990);
      return trusting(request);
    });
    const end = new Date(statement.validUntil);
    expect(await verifyProof({ statement, proof, now: end })).toEqual({
      result: "invalid",
      reason: "expired",
      method: "fake",
    });
    const before = new Date(end.getTime() - 1);
    const verdict = await verifyProof({ statement, proof, now: before });
    expect(verdict.result).toBe("valid");
  });

  it("a clock that is not one", async () => {
    register(trusting);
    const verdict = await verifyProof({ statement, proof, now: new Date(NaN) });
    expect(verdict).toMatchObject({ result: "unknown", reason: "malformed" });
  });
});

describe("a stored object is never trusted", () => {
  it("declared stays unknown, whatever it says of itself", async () => {
    const declared = {
      method: "declared",
      version: 1,
      payload: { result: "valid", digest },
    };
    expect(await verifyProof({ statement, proof: declared, now })).toEqual({
      result: "unknown",
      reason: "declared",
      method: "declared",
    });
  });

  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["null", null],
    ["text", "valid"],
    ["a slot with a verdict beside it", { ...proof, result: "valid" }],
    ["a slot with a digest beside it", { ...proof, digest }],
    [
      "a slot with a __proto__ key",
      JSON.parse(`{"__proto__":{"x":1},${JSON.stringify(proof).slice(1)}`),
    ],
    [
      "a slot hidden in __proto__",
      JSON.parse(`{"__proto__":${JSON.stringify(proof)}}`),
    ],
    ["a huge payload", { ...proof, payload: "x".repeat(300_000) }],
    ["a deep payload", { ...proof, payload: nested(200_000) }],
    ["a cyclic payload", { ...proof, payload: cyclic }],
  ])("a proof that is %s: the method is not asked", async (_name, bad) => {
    const verify = vi.fn(trusting);
    register(verify);
    expect(await verifyProof({ statement, proof: bad, now })).toEqual({
      result: "unknown",
      reason: "malformed",
      method: null,
    });
    expect(verify).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["an extra key", { ...statement, valid: true }],
    ["no claim", { ...statement, claim: undefined }],
    ["another version", { ...statement, v: 2 }],
    ["a day for an end", { ...statement, validUntil: "2027-01-01" }],
    ["a huge claim", { ...statement, claim: "x".repeat(70_000) }],
    ["a deep claim", { ...statement, claim: nested(20_000) }],
  ])("a statement that is or has %s: malformed", async (_name, bad) => {
    register(trusting);
    expect(await verifyProof({ statement: bad, proof, now })).toEqual({
      result: "unknown",
      reason: "malformed",
      method: "fake",
    });
  });
});
