/**
 * synap_get_session: identical reads collapse to at most two builds per key
 * (`session-read-flight.ts`), every answer built after its request, and only
 * identical reads share. 22 Dec 2026: 595 calls in 30 min at 2.06 s mean, the
 * bridge asking the same session several times at once while Postgres was
 * saturated.
 *
 * The build is held open by hand (the session-read service is mocked and
 * resolves when the test says), so "running at once" is exact. Each build
 * records `h.data` when it STARTS (`seen`), so an answer built before a write
 * is told apart from one built after it. Each row that must NOT share changes
 * one input of the key and asserts two builds open at once.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => {
  type Pending = {
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
  };
  const brief: Pending[] = [];
  const deploys: Pending[] = [];
  /** What the pod holds now: a "write" changes it between two reads. */
  const state = { data: 1 };
  return { brief, deploys, state };
});

vi.mock("../../../services/focus-sessions/session-brief.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readSessionBrief: vi.fn((row: { id: string }) => {
    const seen = h.state.data;
    return new Promise((resolve, reject) =>
      h.brief.push({
        resolve: () =>
          resolve({
            version: 1,
            detail: "brief",
            session: { id: row.id },
            seen,
          }),
        reject,
      })
    );
  }),
}));
vi.mock("../../../services/focus-sessions/session-lean.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readSessionDeploys: vi.fn(
    (row: { id: string }, ctx: { commitSha?: string }) =>
      new Promise((resolve, reject) =>
        h.deploys.push({
          resolve: () =>
            resolve({
              status: "ok",
              detail: "deploys",
              sessionId: row.id,
              commitSha: ctx.commitSha ?? null,
              deploys: [],
            }),
          reject,
        })
      )
  ),
}));

import {
  db,
  runWithActingAgent,
  runWithCallingKey,
  runWithGrant,
  runWithProbeWrites,
  runWithTurnCallerAgent,
  runWithTurnChannel,
} from "@synap/database";
import { sessionHandlers } from "./session.js";
import type { McpToolContext } from "./shared.js";
import { readSessionBrief } from "../../../services/focus-sessions/session-brief.js";
import { readSessionDeploys } from "../../../services/focus-sessions/session-lean.js";
import {
  SESSION_READ_JOIN_MAX_MS,
  forgetSessionReadFlightsForTests,
  sessionReadsInFlight,
} from "../../../services/focus-sessions/session-read-flight.js";

const SID = "5012235e-13bc-4b76-b1fc-70fd6ef736da";

function ctx(overrides: Partial<McpToolContext> = {}): McpToolContext {
  return {
    toolName: "synap_get_session",
    args: { sessionId: SID, detail: "brief" },
    userId: "user-1",
    apiKeyScopes: ["mcp.read"],
    agentUserId: "agent-1",
    caller: {} as McpToolContext["caller"],
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: false,
    ...overrides,
  };
}

const read = (c: McpToolContext) => sessionHandlers.synap_get_session!(c);
const payload = (r: { content?: unknown[] }) =>
  JSON.parse((r.content?.[0] as { text: string }).text) as Record<
    string,
    unknown
  >;

/** Wait until `n` builds are open, then settle them all. */
async function settle(list: typeof h.brief, n: number) {
  await vi.waitFor(() => expect(list.length).toBe(n));
  for (const p of list.splice(0)) p.resolve(undefined);
}

const grant = (permissions: string[]) => ({
  scopes: [{ permissions } as never],
  clientId: null,
});

let selectSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.brief.length = 0;
  h.deploys.length = 0;
  h.state.data = 1;
  vi.mocked(readSessionBrief).mockClear();
  vi.mocked(readSessionDeploys).mockClear();
  // The session row, read inside the build (the floor is the WHERE clause).
  selectSpy = vi.spyOn(db, "select").mockImplementation(
    () =>
      ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: SID, userId: "user-1", metadata: {} }],
          }),
        }),
      }) as never
  );
});

afterEach(() => {
  selectSpy.mockRestore();
  vi.useRealTimers();
  // Each row on its own: a build a failed row left pending is never joined by the next.
  forgetSessionReadFlightsForTests();
});

describe("synap_get_session shares a build only between identical reads", () => {
  it("a read issued after a build started gets an answer built after its request", async () => {
    const before = read(ctx());
    await vi.waitFor(() => expect(h.brief.length).toBe(1));
    // The caller's own write lands while the first build runs.
    h.state.data = 2;
    const after = read(ctx());
    // It does not join the running build: it waits for the next one.
    await settle(h.brief, 1);
    await settle(h.brief, 1);
    const [rb, ra] = await Promise.all([before, after]);
    expect(payload(rb).seen).toBe(1);
    expect(payload(ra).seen).toBe(2);
    expect(readSessionBrief).toHaveBeenCalledTimes(2);
  });

  it("N reads during one running build cost exactly one more build, each its own copy", async () => {
    const first = read(ctx());
    await vi.waitFor(() => expect(h.brief.length).toBe(1));
    const burst = Array.from({ length: 5 }, () => read(ctx()));
    await settle(h.brief, 1);
    await settle(h.brief, 1);
    const [r0, ...rs] = await Promise.all([first, ...burst]);
    expect(readSessionBrief).toHaveBeenCalledTimes(2);
    expect(selectSpy).toHaveBeenCalledTimes(2);
    for (const r of rs) expect(payload(r)).toEqual(payload(rs[0]!));
    expect(rs[0]).not.toBe(rs[1]);
    expect(payload(r0).session).toEqual(payload(rs[0]!).session);
    expect(sessionReadsInFlight()).toBe(0);
  });

  it("a build running past the join cap is not waited on: a new read builds alone", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    const hung = read(ctx());
    await vi.waitFor(() => expect(h.brief.length).toBe(1));
    vi.setSystemTime(Date.now() + SESSION_READ_JOIN_MAX_MS + 1);
    const fresh = read(ctx());
    // Two builds open at once: the new read did not queue behind the old one.
    await settle(h.brief, 2);
    await Promise.all([hung, fresh]);
    expect(readSessionBrief).toHaveBeenCalledTimes(2);
  });

  it("another person builds its own", async () => {
    const a = read(ctx());
    const b = read(ctx({ userId: "user-2" }));
    await settle(h.brief, 2);
    await Promise.all([a, b]);
    expect(readSessionBrief).toHaveBeenCalledTimes(2);
  });

  it("another acting agent builds its own", async () => {
    const a = read(ctx());
    const b = read(ctx({ agentUserId: "agent-2" }));
    await settle(h.brief, 2);
    await Promise.all([a, b]);
    expect(readSessionBrief).toHaveBeenCalledTimes(2);
  });

  it("another grant builds its own", async () => {
    const a = runWithGrant(grant(["*"]), () => read(ctx()));
    const b = runWithGrant(grant(["entity.*.read"]), () => read(ctx()));
    await settle(h.brief, 2);
    await Promise.all([a, b]);
    expect(readSessionBrief).toHaveBeenCalledTimes(2);
  });

  it("another calling key builds its own", async () => {
    const a = runWithCallingKey("key-1", () => read(ctx()));
    const b = runWithCallingKey("key-2", () => read(ctx()));
    await settle(h.brief, 2);
    await Promise.all([a, b]);
    expect(readSessionBrief).toHaveBeenCalledTimes(2);
  });

  it("another detail builds its own (detail also decides ownerDeploys and the sections read)", async () => {
    const a = read(ctx());
    const b = read(ctx({ args: { sessionId: SID, detail: "deploys" } }));
    await settle(h.brief, 1);
    await settle(h.deploys, 1);
    const [ra, rb] = await Promise.all([a, b]);
    expect(readSessionBrief).toHaveBeenCalledTimes(1);
    expect(readSessionDeploys).toHaveBeenCalledTimes(1);
    expect(payload(ra).detail).toBe("brief");
    expect(payload(rb).detail).toBe("deploys");
  });

  it("another argument (commitSha) builds its own", async () => {
    const a = read(
      ctx({ args: { sessionId: SID, detail: "deploys", commitSha: "aaa" } })
    );
    const b = read(
      ctx({ args: { sessionId: SID, detail: "deploys", commitSha: "bbb" } })
    );
    await settle(h.deploys, 2);
    const [ra, rb] = await Promise.all([a, b]);
    expect(readSessionDeploys).toHaveBeenCalledTimes(2);
    expect(payload(ra).commitSha).toBe("aaa");
    expect(payload(rb).commitSha).toBe("bbb");
  });

  it("a settled build is not reused: a later read builds again", async () => {
    const first = read(ctx());
    await settle(h.brief, 1);
    await first;
    expect(sessionReadsInFlight()).toBe(0);
    const later = read(ctx());
    await settle(h.brief, 1);
    await later;
    expect(readSessionBrief).toHaveBeenCalledTimes(2);
  });

  it("a rejected build reaches its own reads only; the queued build still runs; nothing is kept", async () => {
    const a = read(ctx());
    await vi.waitFor(() => expect(h.brief.length).toBe(1));
    const b = read(ctx());
    h.brief.splice(0)[0]!.reject(new Error("db down"));
    await expect(a).rejects.toThrow("db down");
    await settle(h.brief, 1);
    expect(payload(await b).detail).toBe("brief");
    expect(sessionReadsInFlight()).toBe(0);
    const next = read(ctx());
    await settle(h.brief, 1);
    expect(payload(await next).detail).toBe("brief");
    expect(readSessionBrief).toHaveBeenCalledTimes(3);
  });

  for (const [name, wrap] of [
    ["a probe request", (f: () => unknown) => runWithProbeWrites(true, f)],
    [
      "another acting agent (request context)",
      (f: () => unknown) => runWithActingAgent("agent-9", f),
    ],
    [
      "another AI-service turn channel",
      (f: () => unknown) => runWithTurnChannel("channel-9", f),
    ],
    [
      "another turn caller agent",
      (f: () => unknown) => runWithTurnCallerAgent("agent-8", f),
    ],
  ] as const) {
    it(`${name} builds its own`, async () => {
      const a = read(ctx());
      const b = wrap(() => read(ctx())) as ReturnType<typeof read>;
      await settle(h.brief, 2);
      await Promise.all([a, b]);
      expect(readSessionBrief).toHaveBeenCalledTimes(2);
    });
  }
});
