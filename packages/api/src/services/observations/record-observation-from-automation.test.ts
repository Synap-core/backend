/**
 * An automation's `record_observation` step → `recordObservationFromAutomation`
 * → the ONE writer. Driven through the REAL `recordObservation`, its REAL owe
 * and delivery and the REAL reactors that hear it (only the event store and
 * outbox, the boss and the PR→session resolver are stubbed), so what is
 * asserted is what the pod actually appends and enqueues:
 *   - the observation door's refusals hold here too (namespace, reserved phase,
 *     reserved subject type, the dev-loop contract) and nothing is recorded;
 *   - a fact is recorded for the OWNER in the automation's workspace;
 *   - the trigger hop carries the run's chain (the cycle guard sees it) and
 *     names the owner as producer, as `emitSideEffects` names its actor;
 *   - an AGENT owner is the fact's agent: the event, the trigger hop AND the
 *     dev-loop sweep name it (the sweep runs governed as that agent); a
 *     human owner's sweep runs as the person (no agent named);
 *   - ONE FACT, ONE EVENT: the same fact recorded again (another producer,
 *     a redelivery) writes, triggers and sweeps nothing and returns the
 *     first event; a failed write gives the key back (the observation keys
 *     store is an in-memory stand-in here; its SQL is proven on PGlite in
 *     @synap/database migrations-0372.pglite.test.ts).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const appended: any[] = [];
/** Every fact owed: what a rule's job reads the fact from. */
const owed: any[] = [];
const sends: Array<[string, any]> = [];
/** The owner's `users` row the door reads (its `userType`). */
/** The observation keys table: key → event id (null = claimed, in flight). */
const factKeys = new Map<string, string | null>();
/**
 * The next owe's transaction throws this, once, before its first statement:
 * the claim, the owe and the settle share it, so nothing is claimed or owed.
 */
let oweError: Error | null = null;
/** The next delivery's `events` append throws this, once (the fact stays owed). */
let appendError: Error | null = null;

// The fact is OWED and delivered by the REAL @synap/events door on an
// in-memory outbox (`memory-outbox.ts`); its reactors enqueue through the
// global pg-boss, faked here.
(globalThis as Record<string, unknown>).__synap_pg_boss__ = {
  send: async (queue: string, payload: any) => {
    sends.push([queue, payload]);
    return null;
  },
};

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { memoryOutbox } = await import("../../__tests__/memory-outbox.js");
  const outbox = memoryOutbox((e) => {
    if (appendError) {
      const err = appendError;
      appendError = null;
      throw err;
    }
    appended.push(e);
  });
  return {
    ...actual,
    ...outbox,
    insertEventOutbox: async (
      tx: unknown,
      rows: Parameters<typeof outbox.insertEventOutbox>[1]
    ) => {
      owed.push(...rows);
      return outbox.insertEventOutbox(tx, rows);
    },
    db: {
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        if (oweError) {
          const err = oweError;
          oweError = null;
          throw err;
        }
        return outbox.db.transaction(fn);
      },
    },
    claimObservationKey: async (_db: unknown, key: string) => {
      if (!factKeys.has(key)) {
        factKeys.set(key, null);
        return { owned: true };
      }
      return { owned: false, eventId: factKeys.get(key) ?? null };
    },
    settleObservationKey: async (_db: unknown, key: string, id: string) => {
      factKeys.set(key, id);
    },
  };
});

vi.mock("../dev-loop/pr-session-resolver.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../dev-loop/pr-session-resolver.js")
  >()),
  sessionForDevLoopFact: async () => null,
}));

vi.mock("../api-keys.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    apiKeyService: new Proxy(actual.apiKeyService, {
      get: (target, prop) =>
        prop === "checkRateLimit" ? () => true : Reflect.get(target, prop),
    }),
  };
});

const { recordObservationFromAutomation } =
  await import("./record-observation-from-automation.js");
// The reactors that hear an observation, as every process role registers
// them (apps/api background-starters): the trigger hop and the sweep, the
// holds' and the Waits'.
const { registerObservationReactors } = await import("./record-observation.js");
const { registerHoldResumeReactor } =
  await import("@synap/jobs/workers/hold-resume.js");
const { registerWaitsReactor } = await import("@synap/jobs/workers/waits.js");
const { registerReactionsReactor } =
  await import("@synap/jobs/workers/reactions.js");
registerObservationReactors();
registerReactionsReactor();
registerHoldResumeReactor();
registerWaitsReactor();

const chain = {
  automationRunId: "run-1",
  automationId: "auto-1",
  chainDepth: 1,
  rootRunId: "run-0",
  chainAutomationIds: ["auto-0", "auto-1"],
};

const record = (over: Record<string, unknown> = {}) =>
  recordObservationFromAutomation({
    type: "dev.pr_merged",
    subjectId: "Synap-core/backend#12",
    data: {
      repo: "Synap-core/backend",
      number: 12,
      url: "https://github.com/Synap-core/backend/pull/12",
      intoDefault: true,
    },
    ownerId: "owner-1",
    workspaceId: WS,
    automationContext: chain,
    ...over,
  } as never);

beforeEach(() => {
  appended.length = 0;
  owed.length = 0;
  sends.length = 0;
  factKeys.clear();
  oweError = null;
  appendError = null;
});

describe("record_observation — the observation door's refusals", () => {
  it.each([
    ["an unregistered namespace", { type: "entity.create" }, /namespace/],
    ["a reserved phase", { type: "dev.commit.completed" }, /lifecycle phase/],
    [
      "a reserved subject type",
      { type: "dev.commit", subjectType: "focus_session" },
      /reserved/,
    ],
    [
      "a dev-loop fact off its contract",
      { data: { repo: "Synap-core/backend", number: "12" } },
      /refused: dev\.pr_merged: number/,
    ],
  ])("refuses %s and records nothing", async (_label, over, reason) => {
    await expect(record(over)).rejects.toThrow(reason);
    expect(appended).toHaveLength(0);
    expect(sends).toHaveLength(0);
  });
});

describe("record_observation — recorded through the one writer", () => {
  it("records the fact for the owner in the automation's workspace", async () => {
    const { id } = await record();
    expect(appended).toHaveLength(1);
    expect(id).toBe(appended[0].id);
    expect(appended[0]).toMatchObject({
      type: "dev.pr_merged",
      userId: "owner-1",
      workspaceId: WS,
      data: { subjectRef: "Synap-core/backend#12", number: 12 },
    });
    expect(appended[0].agentUserId).toBeUndefined();
  });

  it("the trigger hop carries the run's chain and names the owner", async () => {
    const { id } = await record();
    const hop = sends.find(([q]) => q === "automation-trigger-match");
    expect(hop, "no trigger hop enqueued").toBeDefined();
    expect(hop![1]).toMatchObject({
      eventType: "dev.pr_merged",
      workspaceId: WS,
      eventId: id,
      producerAgentUserId: "owner-1",
      // THE cause record (R2), never the older wire form.
      cause: {
        by: "automation",
        automationId: "auto-1",
        transitionId: "run-1",
        chainId: "run-0",
        depth: 1,
        seenAutomationIds: ["auto-0", "auto-1"],
      },
    });
    expect(hop![1]).not.toHaveProperty("automationContext");
  });
});

describe("record_observation — who the follow-up runs as", () => {
  /** The rule's job, and the owed row it re-reads the fact from. */
  const followed = () => {
    const job = sends.find(([q]) => q === "reactions");
    return owed.find((r) => r.id === job?.[1].eventId);
  };

  it("a human owner: the sweep runs as the person, no agent named", async () => {
    await record();
    expect(followed(), "no job for the rule").toBeDefined();
    expect(followed()).toMatchObject({
      userId: "owner-1",
      payload: { agentUserId: null },
    });
  });

  it("an agent-authored automation: the fact is the person's, the event, the trigger hop and the sweep name the agent", async () => {
    // The person owns it (`ownerId`); the agent that authored it is its actor,
    // carried on the run's chain.
    await record({
      automationContext: { ...chain, actorAgentUserId: "agent-1" },
    });
    expect(appended[0].agentUserId).toBe("agent-1");
    const hop = sends.find(([q]) => q === "automation-trigger-match");
    expect(hop![1].producerAgentUserId).toBe("agent-1");
    expect(followed()).toMatchObject({
      userId: "owner-1",
      payload: { agentUserId: "agent-1" },
    });
  });
});

describe("record_observation — how far the pod trusts the fact", () => {
  /** The rule's job, and the owed row it re-reads the fact from. */
  const followed = () => {
    const job = sends.find(([q]) => q === "reactions");
    return owed.find((r) => r.id === job?.[1].eventId);
  };
  const hop = () => sends.find(([q]) => q === "automation-trigger-match");

  it("a person's own automation: asserted, on the row, the owed fact and the trigger hop", async () => {
    await record();
    expect(appended[0].data.trust).toBe("asserted");
    expect(followed()).toMatchObject({ payload: { trust: "asserted" } });
    // Top level, beside `data`, never inside it (the fingerprint).
    expect(hop()![1]).toMatchObject({ trust: "asserted" });
    expect(hop()![1].data).not.toHaveProperty("trust");
  });

  it("an agent-authored automation on a manual or event trigger: keyed", async () => {
    await record({
      automationContext: { ...chain, actorAgentUserId: "agent-1" },
    });
    expect(appended[0].data.trust).toBe("keyed");
    expect(followed()).toMatchObject({ payload: { trust: "keyed" } });
    expect(hop()![1]).toMatchObject({ trust: "keyed" });
  });

  it("an agent-authored automation whose trigger was a webhook delivery: asserted all the same", async () => {
    await record({
      unverifiedSource: true,
      automationContext: { ...chain, actorAgentUserId: "agent-1" },
    });
    expect(appended[0].data.trust).toBe("asserted");
    expect(appended[0].agentUserId).toBe("agent-1");
    expect(followed()).toMatchObject({ payload: { trust: "asserted" } });
  });
});

describe("record_observation — one fact, one event", () => {
  it("the same fact again records, triggers and sweeps nothing, and returns the first event", async () => {
    const first = await record();
    const sendsAfterFirst = sends.length;
    expect(sendsAfterFirst).toBeGreaterThan(0);

    const again = await record({
      // Another producer: a different source, the same fact in the world.
      data: {
        repo: "synap-core/BACKEND",
        number: 12,
        url: "https://github.com/Synap-core/backend/pull/12",
        intoDefault: true,
        source: "devbox-pr-gap-filler",
      },
    });
    expect(again).toEqual({ id: first.id, duplicate: true });
    expect(appended).toHaveLength(1);
    expect(sends).toHaveLength(sendsAfterFirst);
  });

  it("another PR is another fact", async () => {
    await record();
    await record({
      subjectId: "Synap-core/backend#13",
      data: {
        repo: "Synap-core/backend",
        number: 13,
        url: "https://github.com/Synap-core/backend/pull/13",
        intoDefault: true,
      },
    });
    expect(appended).toHaveLength(2);
  });

  it("a failed write gives the key back, so the retry records the fact", async () => {
    oweError = new Error("event outbox unavailable");
    await expect(record()).rejects.toThrow(/unavailable/);
    expect(appended).toHaveLength(0);
    expect(sends).toHaveLength(0);
    const retry = await record();
    expect(retry.duplicate).toBeUndefined();
    expect(appended).toHaveLength(1);
  });

  it("a failed delivery costs the producer nothing: the fact is owed, its id answered, nothing fired yet", async () => {
    appendError = new Error("events table unavailable");
    const { id } = await record();
    expect(id).toEqual(expect.any(String));
    // No events row, so no follow-up: history and triggers never disagree
    // about whether the fact happened. The sweeper delivers it later.
    expect(appended).toHaveLength(0);
    expect(sends).toHaveLength(0);
    // The key is settled: a copy posted meanwhile is the same fact.
    expect(await record()).toEqual({ id, duplicate: true });
  });

  it("a type with no key (a free-form dev.* fact) is recorded every time", async () => {
    await record({ type: "dev.commit", data: { repo: "Synap-core/backend" } });
    await record({ type: "dev.commit", data: { repo: "Synap-core/backend" } });
    expect(appended).toHaveLength(2);
  });
});

describe("record_observation — a fact a hold may wait on", () => {
  const holdJobs = () => sends.filter(([q]) => q === "hold-resume");

  it("a merge wakes the hold-resume job with the hold's own spelling of the PR", async () => {
    await record({
      data: {
        repo: "Synap-core/Backend",
        number: 12,
        url: "https://github.com/Synap-core/backend/pull/12",
        intoDefault: true,
      },
    });
    expect(holdJobs().map(([, d]) => d)).toEqual([
      { devFact: "pr:synap-core/backend#12" },
    ]);
  });

  it("the same merge wakes the Waits on that fact's key, naming the recorded fact (Waits plan W2)", async () => {
    const { id } = await record({
      data: {
        repo: "Synap-core/Backend",
        number: 12,
        url: "https://github.com/Synap-core/backend/pull/12",
        intoDefault: true,
      },
    });
    expect(sends.filter(([q]) => q === "waits").map(([, d]) => d)).toEqual([
      {
        fanout: { refs: ["pr:synap-core/backend#12"] },
        eventId: id,
        cause: null,
      },
    ]);
  });

  it("a fact no hold can wait on (a PR opened) wakes nothing", async () => {
    await record({ type: "dev.pr_opened", subjectId: "Synap-core/backend#14" });
    expect(holdJobs()).toEqual([]);
    expect(sends.filter(([q]) => q === "waits")).toEqual([]);
  });
});
