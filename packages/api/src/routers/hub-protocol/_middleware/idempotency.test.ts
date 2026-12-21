/**
 * The secret-body pattern of the write wrapper. The body-keyed in-memory store
 * and the Hub `Idempotency-Key` middleware this file used to test are retired;
 * the header is read by the write wrapper (`guarded-write.pglite.test.ts`).
 */

import { describe, expect, it } from "vitest";
import { DEFAULT_SECRET_BODY_PATTERN } from "./idempotency.js";

describe("the secret-body pattern (a body it matches is never kept for a replay)", () => {
  it.each([
    ["a credential under the key `token`", { token: "ghs_x" }, true],
    ["a nested `token` key", { pass: { token: "ghs_x" } }, true],
    [
      "a field that only contains the word",
      { tokenCount: 3, note: "token" },
      false,
    ],
  ])("%s", (_label, answer, secret) => {
    expect(DEFAULT_SECRET_BODY_PATTERN.test(JSON.stringify(answer))).toBe(
      secret
    );
  });
});
