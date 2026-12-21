/**
 * Provider-verb engine: the per-id `expand` detail fan-out. A rate limit or a
 * temporary failure that outlasts its waits fails the WHOLE call (a list with
 * `error` on items the provider never answered would be read as complete and
 * those items dropped for good); any other per-id failure stays that item's.
 * `triggerProviderAction` is faked; the wait goes through `expandClock`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../connectors/external-dispatch.js", () => ({
  triggerProviderAction: vi.fn(),
}));

import { executeProviderVerb, expandClock } from "./execute-provider-verb.js";
import { triggerProviderAction } from "../../connectors/external-dispatch.js";
import type { ProviderVerbSpec } from "@synap/database/schema";

const mockDispatch = vi.mocked(triggerProviderAction);
const opts = { userId: "u1" };

const spec: ProviderVerbSpec = {
  tool: "gmail",
  method: "GET",
  pathTemplate: "/threads",
  responseShape: {
    collectionPath: "threads",
    collectionAs: "threads",
    item: { id: "id" },
  },
  expand: {
    forEachIdFrom: "threads",
    concurrency: 2,
    detail: {
      method: "GET",
      pathTemplate: "/threads/{{id}}",
      responseShape: { scalar: { snippet: "snippet" } },
    },
  },
} as unknown as ProviderVerbSpec;

const IDS = ["a", "b", "c", "d", "e", "f"];
const rateLimited = {
  success: false,
  status: 429,
  error: "slow down",
  errorClass: "rate_limited",
};

type Handler = (id: string, nth: number) => unknown;
function fakeProvider(detail: Handler) {
  const seen: Record<string, number> = {};
  const calls: string[] = [];
  mockDispatch.mockImplementation((async (args: { path: string }) => {
    if (args.path === "/threads") {
      return {
        success: true,
        status: 200,
        body: { threads: IDS.map((id) => ({ id })) },
      };
    }
    const id = args.path.split("/").pop()!;
    seen[id] = (seen[id] ?? 0) + 1;
    calls.push(id);
    return detail(id, seen[id]!);
  }) as never);
  return { calls };
}

const ok = (id: string) => ({
  success: true,
  status: 200,
  body: { snippet: `snippet-${id}` },
});

beforeEach(() => {
  mockDispatch.mockReset();
  // mockReset: a spy kept across tests would carry the earlier tests' calls.
  vi.spyOn(expandClock, "wait").mockReset().mockResolvedValue(undefined);
});

describe("expand: a rate limit fails the call, never an item", () => {
  it("one 429 then success: every item has its detail, no error", async () => {
    fakeProvider((id, nth) => (id === "c" && nth === 1 ? rateLimited : ok(id)));
    const out = (await executeProviderVerb(spec, {}, opts)) as {
      threads: Array<Record<string, unknown>>;
    };
    expect(out.threads.map((t) => t.snippet)).toEqual(
      IDS.map((id) => `snippet-${id}`)
    );
    expect(out.threads.some((t) => "error" in t)).toBe(false);
    expect(expandClock.wait).toHaveBeenCalledTimes(1);
  });

  it("429 on every attempt: the call returns the rate_limited failure", async () => {
    fakeProvider((id) =>
      id === "c" ? { ...rateLimited, retryAt: undefined } : ok(id)
    );
    const out = (await executeProviderVerb(spec, {}, opts)) as Record<
      string,
      unknown
    >;
    expect(out.success).toBe(false);
    expect(out.errorClass).toBe("rate_limited");
    expect(out.threads).toBeUndefined();
  });

  it("a far Retry-After is not waited for: the call fails at once", async () => {
    const far = new Date(Date.now() + 10 * 60_000).toISOString();
    fakeProvider((id) =>
      id === "a" ? { ...rateLimited, retryAt: far } : ok(id)
    );
    const out = (await executeProviderVerb(spec, {}, opts)) as Record<
      string,
      unknown
    >;
    expect(out.errorClass).toBe("rate_limited");
    expect(out.retryAt).toBe(far);
    expect(expandClock.wait).not.toHaveBeenCalled();
  });

  it("a 404 for one id stays that item's error; the call succeeds", async () => {
    fakeProvider((id) =>
      id === "b"
        ? {
            success: false,
            status: 404,
            error: "gone",
            errorClass: "target_missing",
          }
        : ok(id)
    );
    const out = (await executeProviderVerb(spec, {}, opts)) as {
      threads: Array<Record<string, unknown>>;
    };
    expect(out.threads[1]!.error).toBe("gone");
    expect(out.threads.filter((t) => "error" in t)).toHaveLength(1);
    expect(out.threads[0]!.snippet).toBe("snippet-a");
    expect(out.threads[5]!.snippet).toBe("snippet-f");
  });

  it("once the call has failed, no further chunk is launched", async () => {
    const { calls } = fakeProvider((id) => (id === "a" ? rateLimited : ok(id)));
    const out = (await executeProviderVerb(spec, {}, opts)) as Record<
      string,
      unknown
    >;
    expect(out.errorClass).toBe("rate_limited");
    // chunk 1 is [a, b] (width 2); c..f are never asked for
    expect(calls.filter((id) => !["a", "b"].includes(id))).toEqual([]);
  });

  it("after a limit that was waited out, the next chunks are narrower", async () => {
    let inFlight = 0;
    let peakAfter = 0;
    let limited = false;
    mockDispatch.mockImplementation((async (args: { path: string }) => {
      if (args.path === "/threads") {
        return {
          success: true,
          status: 200,
          body: { threads: IDS.map((id) => ({ id })) },
        };
      }
      const id = args.path.split("/").pop()!;
      if (id === "a" && !limited) {
        limited = true;
        return rateLimited;
      }
      inFlight += 1;
      if (limited && !["a", "b"].includes(id))
        peakAfter = Math.max(peakAfter, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return ok(id);
    }) as never);
    const out = (await executeProviderVerb(spec, {}, opts)) as {
      threads: unknown[];
    };
    expect(out.threads).toHaveLength(6);
    expect(peakAfter).toBe(1);
  });
});
