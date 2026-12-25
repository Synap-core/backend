/**
 * The ONE door where a write refusal becomes an answer: a value refused
 * because it is not an option, when a waiting update of the space adds it,
 * reads with the update's sentence and `reasonCode` STATE_WAITS_FOR_UPDATE; a
 * refusal with no such update, or a lookup that fails, reads exactly as before.
 * Driven through the REAL `errorCatchingMiddleware` and errorFormatter.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson, { type SuperJSONResult } from "superjson";
import { PropertyValidationError } from "@synap/database";

const h = vi.hoisted(() => ({ hint: vi.fn() }));
vi.mock("../services/package-updates/state-waits.js", () => ({
  STATE_WAITS_FOR_UPDATE: "STATE_WAITS_FOR_UPDATE",
  stateWaitsHint: h.hint,
}));

import { t } from "../init-trpc.js";
import { errorCatchingMiddleware } from "../trpc.js";
import type { Context } from "../context.js";

const refusal = (refused = true) =>
  new PropertyValidationError(
    [
      {
        field: "property_0",
        message: "Property 'stage': Value 'booked' not in enum: lead",
      },
    ],
    "p1",
    refused ? [{ field: "stage", rejected: ["booked"] }] : [],
    "ws-1"
  );

const thrown = { error: null as unknown };
const router = t.router({
  viaCaller: t.procedure.use(errorCatchingMiddleware).mutation(() => {
    throw thrown.error;
  }),
  write: t.procedure.use(errorCatchingMiddleware).mutation(() => {
    throw refusal();
  }),
  other: t.procedure.use(errorCatchingMiddleware).mutation(() => {
    throw refusal(false);
  }),
});

async function call(path: "write" | "other") {
  const res = await fetchRequestHandler({
    endpoint: "/trpc",
    req: new Request(`http://x/trpc/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: superjson.stringify(undefined),
    }),
    router,
    createContext: async () => ({ userId: "u1" }) as unknown as Context,
  });
  const body = (await res.json()) as { error: SuperJSONResult };
  const error = superjson.deserialize<{
    message: string;
    data: { code: string; reasonCode?: string };
  }>(body.error);
  return { status: res.status, error };
}

const PLAIN =
  "Property validation failed for profile p1: property_0: Property 'stage': Value 'booked' not in enum: lead";

beforeEach(() => h.hint.mockReset());

describe("a refused option when an update adds it", () => {
  it("says so, with the code", async () => {
    h.hint.mockResolvedValue({
      sentence:
        "An update of this space adds this state. Accept it first: /open/update/crm",
    });
    const { status, error } = await call("write");
    expect(status).toBe(400);
    expect(error.message).toBe(
      `${PLAIN}. An update of this space adds this state. Accept it first: /open/update/crm`
    );
    expect(error.data.reasonCode).toBe("STATE_WAITS_FOR_UPDATE");
    expect(h.hint).toHaveBeenCalledWith({
      userId: "u1",
      workspaceId: "ws-1",
      profileId: "p1",
      refused: [{ field: "stage", rejected: ["booked"] }],
    });
  });

  it("keeps the ORIGINAL error as the cause, so capture still sees its type", async () => {
    h.hint.mockResolvedValue({ sentence: "An update adds this state." });
    const original = refusal();
    thrown.error = original;
    const caught = await router
      .createCaller({ userId: "u1" } as unknown as Context)
      .viaCaller()
      .catch((e: unknown) => e);
    const cause = (caught as { cause?: unknown }).cause;
    expect(cause).toBe(original);
    expect(cause).toBeInstanceOf(PropertyValidationError);
    expect((cause as PropertyValidationError).refusedOptions).toEqual([
      { field: "stage", rejected: ["booked"] },
    ]);
    expect((cause as { reasonCode?: string }).reasonCode).toBe(
      "STATE_WAITS_FOR_UPDATE"
    );
  });

  it("is today's message when no update adds it", async () => {
    h.hint.mockResolvedValue(null);
    const { error } = await call("write");
    expect(error.message).toBe(PLAIN);
    expect(error.data.reasonCode).toBeUndefined();
  });

  it("is today's message when the lookup fails", async () => {
    // A throwing stub is recorded by the spy as a failed test, so the lookup
    // fails by an answer that cannot be read: the same catch in the door.
    h.hint.mockResolvedValue({
      get sentence(): string {
        throw new Error("read failed");
      },
    });
    const { status, error } = await call("write");
    expect(status).toBe(400);
    expect(error.message).toBe(PLAIN);
  });

  it("asks nothing for a refusal that is not about an option", async () => {
    const { error } = await call("other");
    expect(h.hint).not.toHaveBeenCalled();
    expect(error.data.reasonCode).toBeUndefined();
  });
});
