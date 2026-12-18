/**
 * The body-keyed idempotency store (`recallIdempotentResult` /
 * `rememberIdempotentResult`, `entities.updateMany`): a bounded in-memory LRU.
 * The Hub `Idempotency-Key` middleware this file used to test is retired; the
 * header is read by the write wrapper (`guarded-write.pglite.test.ts`).
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SECRET_BODY_PATTERN,
  __idempotencyStoreSizeForTests,
  __resetIdempotencyStoreForTests,
  recallIdempotentResult,
  rememberIdempotentResult,
} from "./idempotency.js";

beforeEach(() => {
  __resetIdempotencyStoreForTests();
});

describe("the body-keyed door store bound (memory)", () => {
  // `entities.updateMany` keys its replay on a body field and keeps it in the
  // bounded in-memory LRU. A unique key per call allocates an entry each
  // time; without a cap the Map grows with write volume for a whole day.
  const MAX_ENTRIES = 5_000;
  const keyOf = (i: number) => `unique-key-${i.toString().padStart(6, "0")}`;

  it("never exceeds MAX_ENTRIES under a stream of unique keys", async () => {
    for (let i = 0; i < MAX_ENTRIES + 250; i++) {
      await rememberIdempotentResult(keyOf(i), "{}");
    }
    expect(__idempotencyStoreSizeForTests()).toBe(MAX_ENTRIES);
  }, 60_000);

  it("evicts least-recently-USED, not merely oldest-written", async () => {
    for (let i = 0; i < MAX_ENTRIES; i++) {
      await rememberIdempotentResult(keyOf(i), `{"i":${i}}`);
    }
    // A hit marks the oldest as most recently used.
    expect(await recallIdempotentResult(keyOf(0))).toBe(`{"i":0}`);

    for (let i = 0; i < 100; i++) {
      await rememberIdempotentResult(`overflow-key-${i}`, "{}");
    }
    expect(__idempotencyStoreSizeForTests()).toBe(MAX_ENTRIES);

    // A FIFO would have dropped key 0; an LRU drops the untouched key 1.
    expect(await recallIdempotentResult(keyOf(0))).toBe(`{"i":0}`);
    expect(await recallIdempotentResult(keyOf(1))).toBeNull();
  }, 60_000);
});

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
