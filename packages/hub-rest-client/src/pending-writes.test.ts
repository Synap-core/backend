/**
 * The client side of the guarded-write protocol (backend `guarded-write.ts`,
 * plan 7684aee5 A): a write carries `X-Synap-Deadline-Ms`; a 202 `pending`
 * (or a 409 `IN_PROGRESS` naming an operation) is followed to the write's own
 * answer through `GET /operations/:id`; a 503 `WRITE_LOOKUP_FAILED` (nothing
 * sent) is retried; a 422 `IDEMPOTENCY_KEY_REUSED` is terminal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubRestClient } from "./client.js";
import {
  HubApiError,
  HubOutcomeUnknownError,
  HubWritePendingError,
} from "./errors.js";

const OP = "7f6b0c1e-0000-4000-8000-000000000001";

const json = (
  body: unknown,
  status: number,
  headers: Record<string, string> = {}
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const pending = () =>
  json(
    {
      outcome: "pending",
      operationId: OP,
      operation: `/api/hub/operations/${OP}`,
    },
    202,
    { Location: `/api/hub/operations/${OP}` }
  );

function client(
  extra: Partial<ConstructorParameters<typeof HubRestClient>[0]> = {}
) {
  return new HubRestClient({
    podUrl: "https://pod.test",
    apiKey: "k",
    ...extra,
  });
}

type Call = { method: string; url: string; headers: Record<string, string> };

/** fetch mock answering from a script, recording every call. */
function script(answers: Array<() => Response>) {
  const calls: Call[] = [];
  global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    calls.push({
      method: String(init?.method),
      url: String(url),
      headers: init?.headers as Record<string, string>,
    });
    const next = answers.shift();
    if (!next) throw new Error("unexpected extra call");
    return next();
  }) as unknown as typeof fetch;
  return calls;
}

describe("the guarded-write protocol", () => {
  const originalFetch = global.fetch;
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("sends X-Synap-Deadline-Ms on a write (its timeout) and never on a read", async () => {
    const calls = script([
      () => json({ ok: true }, 200),
      () => json({ ok: true }, 200),
    ]);
    const c = client({ writeTimeoutMs: 12_345 });
    await c.createEntity({ profileSlug: "note", title: "t" });
    await c.getMe();
    expect(calls[0].headers["X-Synap-Deadline-Ms"]).toBe("12345");
    expect(calls[1].headers["X-Synap-Deadline-Ms"]).toBeUndefined();
  });

  it("follows a 202 pending to the write's own answer", async () => {
    const calls = script([
      pending,
      () => json({ operationId: OP, status: "running" }, 200),
      () =>
        json(
          {
            operationId: OP,
            status: "done",
            answer: {
              status: 200,
              contentType: "application/json",
              body: { id: "e1" },
            },
          },
          200
        ),
    ]);
    const p = client().createEntity({ profileSlug: "note", title: "t" });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(p).resolves.toEqual({ id: "e1" });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST https://pod.test/api/hub/entities",
      `GET https://pod.test/api/hub/operations/${OP}`,
      `GET https://pod.test/api/hub/operations/${OP}`,
    ]);
  });

  it("a failed operation throws the write's own error", async () => {
    script([
      pending,
      () =>
        json(
          {
            operationId: OP,
            status: "failed",
            answer: {
              status: 400,
              contentType: "application/json",
              body: { error: "bad" },
            },
          },
          200
        ),
    ]);
    const p = client().createEntity({ profileSlug: "note", title: "t" });
    const settled = p.then(
      () => null,
      (e) => e
    );
    await vi.advanceTimersByTimeAsync(2_000);
    const err = await settled;
    expect(err).toBeInstanceOf(HubApiError);
    expect(err.statusCode).toBe(400);
  });

  it("follows a 409 IN_PROGRESS that names an operation", async () => {
    script([
      () =>
        json({ code: "IN_PROGRESS", operationId: OP }, 409, {
          "Retry-After": "2",
        }),
      () =>
        json(
          {
            operationId: OP,
            status: "done",
            answer: {
              status: 200,
              contentType: "application/json",
              body: { id: "e2" },
            },
          },
          200
        ),
    ]);
    const p = client().createEntity({ profileSlug: "note", title: "t" });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(p).resolves.toEqual({ id: "e2" });
  });

  it("a 409 IN_PROGRESS with no operation is a HubApiError with its code", async () => {
    script([() => json({ code: "IN_PROGRESS" }, 409)]);
    const err = await client()
      .createEntity({ profileSlug: "note", title: "t" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(HubApiError);
    expect(err.isInProgress).toBe(true);
  });

  it("gives up waiting with HubWritePendingError (not 'unknown') and the operation id", async () => {
    script([
      pending,
      ...Array.from(
        { length: 20 },
        () => () => json({ operationId: OP, status: "running" }, 200)
      ),
    ]);
    const p = client({ pendingWaitMs: 4_000 }).createEntity({
      profileSlug: "note",
      title: "t",
    });
    const settled = p.then(
      () => null,
      (e) => e
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await settled;
    expect(err).toBeInstanceOf(HubWritePendingError);
    expect(err.operationId).toBe(OP);
    expect(err.outcome).toBe("pending");
  });

  it("a lost operation is an unknown outcome", async () => {
    script([pending, () => json({ operationId: OP, status: "lost" }, 200)]);
    const p = client().createEntity({ profileSlug: "note", title: "t" });
    const settled = p.then(
      () => null,
      (e) => e
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await settled).toBeInstanceOf(HubOutcomeUnknownError);
  });

  it("a 202 that is not a pending write is returned as it is", async () => {
    const calls = script([() => json({ accepted: true }, 202)]);
    await expect(
      client().createEntity({ profileSlug: "note", title: "t" })
    ).resolves.toEqual({ accepted: true });
    expect(calls).toHaveLength(1);
  });

  it("a poll that fails after the 202 ends as HubWritePendingError carrying the operation id", async () => {
    // Without the catch in settleWrite, the 503 poll surfaces as a
    // HubApiError / HubOutcomeUnknownError and the operation id is lost.
    script([
      () => pending(),
      () => json({ error: "down" }, 503),
      () => json({ error: "down" }, 503),
      () => json({ error: "down" }, 503),
    ]);
    const settled = client({ pendingWaitMs: 5_000 })
      .createEntity({ profileSlug: "note", title: "t" })
      .then(
        () => null,
        (e: unknown) => e
      );
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await settled;
    expect(err).toBeInstanceOf(HubWritePendingError);
    expect((err as HubWritePendingError).operationId).toBe(OP);
  });

  it("retries a 503 WRITE_LOOKUP_FAILED (nothing was sent) with the same request", async () => {
    const calls = script([
      () =>
        json({ code: "WRITE_LOOKUP_FAILED", outcome: "not_sent" }, 503, {
          "Retry-After": "1",
        }),
      () => json({ id: "e3" }, 200),
    ]);
    const p = client().createEntity({ profileSlug: "note", title: "t" });
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(p).resolves.toEqual({ id: "e3" });
    expect(calls).toHaveLength(2);
  });

  it("a plain 503 on a write is still an unknown outcome, never re-sent", async () => {
    const calls = script([() => json({ error: "timeout" }, 503)]);
    await expect(
      client().createEntity({ profileSlug: "note", title: "t" })
    ).rejects.toBeInstanceOf(HubOutcomeUnknownError);
    expect(calls).toHaveLength(1);
  });

  it("a 503 WRITE_LOOKUP_FAILED that never clears ends as a HubApiError carrying its code", async () => {
    script(
      Array.from(
        { length: 3 },
        () => () =>
          json({ code: "WRITE_LOOKUP_FAILED" }, 503, { "Retry-After": "1" })
      )
    );
    const settled = client()
      .createEntity({ profileSlug: "note", title: "t" })
      .then(
        () => null,
        (e) => e
      );
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await settled;
    expect(err).toBeInstanceOf(HubApiError);
    expect(err.isWriteLookupFailed).toBe(true);
  });

  it("a 422 IDEMPOTENCY_KEY_REUSED is terminal and readable", async () => {
    const calls = script([
      () =>
        json(
          { code: "IDEMPOTENCY_KEY_REUSED", error: "Idempotency-Key reused" },
          422
        ),
    ]);
    const err = await client()
      .createEntity({ profileSlug: "note", title: "t" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(HubApiError);
    expect(err.isIdempotencyKeyReused).toBe(true);
    expect(calls).toHaveLength(1);
  });
});
