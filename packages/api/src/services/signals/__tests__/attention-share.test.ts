/**
 * The needs-you read's share (`attention-share.ts`): identical calls in flight
 * compute once, a complete answer is kept for the keep time on an injected
 * clock, a failed or partial one never is, and the key splits every reader
 * the answer depends on.
 *
 * Each "computes its own" row reads a base reader, then the SAME reader with
 * one input changed, within the keep time: one computation means the two were
 * served one answer. The control row changes only what is not an input (the
 * connection handles, field order) and must compute once, so the split rows
 * cannot pass by never sharing at all.
 */
import { describe, expect, it, vi } from "vitest";
import {
  ATTENTION_JOIN_MAX_MS,
  attentionReadKey,
  createAttentionShare,
  type AttentionKey,
} from "../attention-share.js";

type Parts = Parameters<typeof attentionReadKey>[0];

const PERSON = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const SPACE = "44444444-4444-4444-8444-444444444444";

const GRANT = {
  clientId: null,
  scopes: [{ permissions: ["session.read"], workspaceIds: [SPACE] }],
};

function base(): Parts {
  return {
    ctx: {
      db: { pool: "a" },
      req: { url: "https://pod/trpc/signals.count" },
      authenticated: true,
      userId: PERSON,
      sessionKind: "kratos",
      workspaceId: null,
      projectId: null,
    },
    request: {
      grant: undefined,
      actingAgentUserId: undefined,
      apiKeyId: undefined,
      probe: false,
    },
    scope: { workspaceId: undefined, projectId: undefined },
    clusterLimit: 100,
    withheld: [],
  };
}

function key(parts: Parts): AttentionKey {
  return attentionReadKey(parts);
}

function clock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const complete = () => true;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("in flight", () => {
  it("N identical calls run the computation once and all get its answer", async () => {
    const share = createAttentionShare({ keepMs: 5_000 });
    const gate = deferred<{ count: number }>();
    const compute = vi.fn(() => gate.promise);
    const reads = Array.from({ length: 5 }, () =>
      share.read(key(base()), compute, complete)
    );
    gate.resolve({ count: 7 });
    const answers = await Promise.all(reads);
    expect(compute).toHaveBeenCalledTimes(1);
    for (const a of answers) expect(a).toBe(answers[0]);
    expect(answers[0]).toEqual({ count: 7 });
  });

  it("a rejection reaches every caller of that flight and is not kept", async () => {
    const c = clock();
    const share = createAttentionShare({ keepMs: 5_000, now: c.now });
    const gate = deferred<number>();
    const failing = vi.fn(() => gate.promise);
    const first = share.read(key(base()), failing, complete);
    const joined = share.read(key(base()), failing, complete);
    gate.reject(new Error("owed half down"));
    await expect(first).rejects.toThrow("owed half down");
    await expect(joined).rejects.toThrow("owed half down");
    expect(failing).toHaveBeenCalledTimes(1);

    const next = vi.fn(async () => 3);
    await expect(share.read(key(base()), next, complete)).resolves.toBe(3);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("a synchronous throw is a rejection, never kept", async () => {
    const share = createAttentionShare({ keepMs: 5_000 });
    const throwing = vi.fn((): Promise<number> => {
      throw new Error("bad slug");
    });
    await expect(share.read(key(base()), throwing, complete)).rejects.toThrow(
      "bad slug"
    );
    const next = vi.fn(async () => 1);
    await share.read(key(base()), next, complete);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("kept", () => {
  it("within the keep time a second call computes nothing; after it, it computes again", async () => {
    const c = clock();
    const share = createAttentionShare({ keepMs: 5_000, now: c.now });
    const compute = vi.fn(async () => ({ count: 1 }));
    const first = await share.read(key(base()), compute, complete);
    c.advance(4_999);
    expect(await share.read(key(base()), compute, complete)).toBe(first);
    expect(compute).toHaveBeenCalledTimes(1);
    c.advance(1);
    await share.read(key(base()), compute, complete);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("a partial answer (a half failed) is returned but never kept", async () => {
    const share = createAttentionShare({ keepMs: 5_000 });
    const partial = { failures: ["notifications"] };
    const compute = vi.fn(async () => partial);
    const isComplete = (a: typeof partial) => a.failures.length === 0;
    expect(await share.read(key(base()), compute, isComplete)).toBe(partial);
    await share.read(key(base()), compute, isComplete);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("keeps at most maxKept answers, the oldest-used going first", async () => {
    const share = createAttentionShare({ keepMs: 5_000, maxKept: 2 });
    const compute = vi.fn(async () => 0);
    const at = (limit: number) => key({ ...base(), clusterLimit: limit });
    await share.read(at(1), compute, complete);
    await share.read(at(2), compute, complete);
    await share.read(at(1), compute, complete); // 1 is now the newest used
    await share.read(at(3), compute, complete); // evicts 2
    expect(compute).toHaveBeenCalledTimes(3);
    await share.read(at(1), compute, complete);
    expect(compute).toHaveBeenCalledTimes(3);
    await share.read(at(2), compute, complete);
    expect(compute).toHaveBeenCalledTimes(4);
  });
});

describe("the key", () => {
  /** Reads `a` then `b` within the keep time; how many times it computed. */
  async function computations(a: Parts, b: Parts): Promise<number> {
    const share = createAttentionShare({ keepMs: 5_000 });
    const compute = vi.fn(async () => ({}));
    await share.read(key(a), compute, complete);
    await share.read(key(b), compute, complete);
    return compute.mock.calls.length;
  }

  it("control: other connection handles and another field order share one answer", async () => {
    const b = base();
    const same: Parts = {
      ...b,
      ctx: {
        projectId: null,
        workspaceId: null,
        sessionKind: "kratos",
        userId: PERSON,
        authenticated: true,
        db: { pool: "b" },
        req: { url: "https://pod/trpc/signals.needsYou" },
        user: { id: PERSON, email: "p@example.org" },
      },
    };
    expect(await computations(b, same)).toBe(1);
  });

  const splits: Array<[string, (p: Parts) => Parts]> = [
    ["another person", (p) => ({ ...p, ctx: { ...p.ctx, userId: OTHER } })],
    [
      "an acting agent on ctx",
      (p) => ({ ...p, ctx: { ...p.ctx, agentUserId: AGENT } }),
    ],
    [
      "an acting agent on the request",
      (p) => ({
        ...p,
        request: { ...p.request, actingAgentUserId: AGENT },
      }),
    ],
    [
      "another calling key",
      (p) => ({ ...p, request: { ...p.request, apiKeyId: "key-2" } }),
    ],
    ["a key grant", (p) => ({ ...p, request: { ...p.request, grant: GRANT } })],
    [
      "a narrower key grant",
      (p) => ({
        ...p,
        request: {
          ...p.request,
          grant: {
            ...GRANT,
            scopes: [{ ...GRANT.scopes[0], workspaceIds: [OTHER] }],
          },
        },
      }),
    ],
    [
      "the person roster (a Hub door)",
      (p) => ({ ...p, ctx: { ...p.ctx, isHubProtocol: true } }),
    ],
    [
      "a workspace header lens",
      (p) => ({ ...p, ctx: { ...p.ctx, workspaceId: SPACE } }),
    ],
    [
      "a space scope",
      (p) => ({ ...p, scope: { ...p.scope, workspaceId: SPACE } }),
    ],
    [
      "pod-wide only (null) against the full floor (absent)",
      (p) => ({ ...p, scope: { ...p.scope, workspaceId: null } }),
    ],
    ["another cluster limit", (p) => ({ ...p, clusterLimit: 20 })],
    [
      "a withheld half",
      (p) => ({ ...p, withheld: new Set(["notifications"]) }),
    ],
  ];

  for (const [name, change] of splits) {
    it(`${name} computes its own`, async () => {
      expect(await computations(base(), change(base()))).toBe(2);
    });
  }

  it("the withheld set is one key whatever its order", async () => {
    const a = { ...base(), withheld: ["captures", "notifications"] };
    const b = { ...base(), withheld: new Set(["notifications", "captures"]) };
    expect(await computations(a, b)).toBe(1);
  });

  it("a ctx value that is not plain JSON is never shared", async () => {
    const withChannel: Parts = {
      ...base(),
      ctx: { ...base().ctx, openPrRead: { read: async () => new Set() } },
    };
    expect(key(withChannel)).toBeNull();
    expect(await computations(withChannel, withChannel)).toBe(2);
  });

  it("no person, no key", () => {
    expect(key({ ...base(), ctx: { ...base().ctx, userId: null } })).toBeNull();
  });
});

describe("a person's own write", () => {
  it("drops that person's kept answer only", async () => {
    const share = createAttentionShare({ keepMs: 5_000 });
    const compute = vi.fn(async () => ({}));
    const mine = key(base());
    const theirs = key({ ...base(), ctx: { ...base().ctx, userId: OTHER } });
    await share.read(mine, compute, complete);
    await share.read(theirs, compute, complete);
    expect(compute).toHaveBeenCalledTimes(2);

    share.dropUser(PERSON);
    await share.read(mine, compute, complete);
    expect(compute).toHaveBeenCalledTimes(3);
    await share.read(theirs, compute, complete);
    expect(compute).toHaveBeenCalledTimes(3);
  });

  it("a flight running at the write is not joined after it, and not kept", async () => {
    const share = createAttentionShare({ keepMs: 5_000 });
    const gate = deferred<string>();
    const before = share.read(key(base()), () => gate.promise, complete);
    share.dropUser(PERSON);
    const after = vi.fn(async () => "after");
    expect(await share.read(key(base()), after, complete)).toBe("after");
    gate.resolve("before");
    expect(await before).toBe("before");
    // The kept answer is the post-write one, not the flight that ended later.
    const again = vi.fn(async () => "again");
    expect(await share.read(key(base()), again, complete)).toBe("after");
    expect(again).not.toHaveBeenCalled();
  });
});

describe("a read that never settles", () => {
  it("is joined up to the join time, then left behind: the next read computes, and is the one shared", async () => {
    const c = clock();
    const share = createAttentionShare({ keepMs: 5_000, now: c.now });
    const hung = deferred<number>();
    const second = deferred<number>();
    const compute = vi
      .fn<() => Promise<number>>()
      .mockReturnValueOnce(hung.promise)
      .mockReturnValue(second.promise);
    const first = share.read(key(base()), compute, complete);
    c.advance(ATTENTION_JOIN_MAX_MS);
    const joined = share.read(key(base()), compute, complete);
    expect(compute).toHaveBeenCalledTimes(1);
    c.advance(1);
    const after = share.read(key(base()), compute, complete);
    const alsoAfter = share.read(key(base()), compute, complete);
    expect(compute).toHaveBeenCalledTimes(2);
    second.resolve(2);
    await expect(after).resolves.toBe(2);
    await expect(alsoAfter).resolves.toBe(2);
    // The old one settling late answers its own callers and is not kept.
    hung.resolve(1);
    await expect(first).resolves.toBe(1);
    await expect(joined).resolves.toBe(1);
    await expect(share.read(key(base()), compute, complete)).resolves.toBe(2);
    expect(compute).toHaveBeenCalledTimes(2);
  });
});
