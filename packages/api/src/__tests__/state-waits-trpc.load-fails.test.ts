/**
 * A refusal whose update lookup cannot even be LOADED reads as the plain
 * refusal (400, today's sentence), never as an internal error: the load sits
 * inside the same guard as the lookup.
 */
import { describe, it, expect, vi } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson, { type SuperJSONResult } from "superjson";
import { PropertyValidationError } from "@synap/database";

vi.mock("../services/package-updates/state-waits.js", () => {
  throw new Error("module failed to load");
});

import { t } from "../init-trpc.js";
import { errorCatchingMiddleware } from "../trpc.js";
import type { Context } from "../context.js";

const router = t.router({
  write: t.procedure.use(errorCatchingMiddleware).mutation(() => {
    throw new PropertyValidationError(
      [
        {
          field: "property_0",
          message: "Property 'stage': Value 'booked' not in enum: lead",
        },
      ],
      "p1",
      [{ field: "stage", rejected: ["booked"] }],
      "ws-1"
    );
  }),
});

describe("a lookup that fails to load", () => {
  it("keeps the plain refusal", async () => {
    const res = await fetchRequestHandler({
      endpoint: "/trpc",
      req: new Request("http://x/trpc/write", {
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
      data: { code: string };
    }>(body.error);
    expect(res.status).toBe(400);
    expect(error.message).toBe(
      "Property validation failed for profile p1: property_0: Property 'stage': Value 'booked' not in enum: lead"
    );
  });
});
