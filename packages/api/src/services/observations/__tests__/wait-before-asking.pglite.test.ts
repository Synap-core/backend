/**
 * WAIT BEFORE ASKING about an unverified fact (`wait-before-asking.ts`), on one
 * PGlite with the REAL observation door, rules engine, effect, Waits door and
 * Waits worker: what the person is asked, and when.
 *
 * What is blocked is a Wait on the fact (origin `fixture`), so each case also
 * says whether the blocked thing moved. Stubbed: the proposal INSERT's side
 * doors (it writes the row only) and the notice, which is counted.
 *
 * Without the change every "nothing is asked" below is red: the request was
 * filed, and the person told, in the fact's own job.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import { MINUTE_MS } from "@synap-core/types/time";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The proposals a person was told of. */
    told: [] as string[],
    /** The repositories the person's connection covers; null = none connected. */
    covers: null as string[] | null,
    /** What GitHub answers for a change, and how often it was asked. */
    change: null as null | { status: number; body: unknown },
    asked: [] as string[],
    /** Every pg-boss send, in order. */
    sent: [] as Array<{ name: string; data: any; options: any }>,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    // The REAL repository on this PGlite: the ONE `events` row is appended
    // through it, as on a pod.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { proposals } = await import("@synap/database/schema");
  return {
    ...actual,
    createPendingProposal: async (
      input: Record<string, any>,
      tx: { insert: (t: unknown) => any }
    ) => {
      const [row] = await tx
        .insert(proposals)
        .values({
          id: randomUUID(),
          workspaceId: input.workspaceId,
          targetType: input.targetType,
          targetId: input.targetId,
          proposalType: input.proposalType,
          data: input.data,
          status: "pending",
          createdBy: input.createdBy,
          subjectUserId: input.userId,
        })
        .returning();
      return row;
    },
    notifyProposalCreated: async (p: { id: string }) => {
      h.told.push(p.id);
    },
  };
});

vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (url: string) => {
    h.asked.push(url);
    if (!h.change) throw new Error("connect ETIMEDOUT");
    // The same record for whichever change is asked about.
    const number = Number(url.split("/").at(-1));
    return new Response(
      JSON.stringify({ ...(h.change.body as object), number }),
      { status: h.change.status }
    );
  },
}));
vi.mock("../../github/github-pass.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestInstallationToken: async (ask: Record<string, unknown>) => ({
    token: "ghs_test",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    repositories: ask.repositories,
    permissions: ask.permissions,
  }),
}));
vi.mock("../../github/code-host.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readCodeHostConnections: async () => ({
    connected: h.covers !== null,
    connections: (h.covers ?? []).slice(0, 1).map((r) => ({
      account: { login: r.split("/")[0]!, type: "Organization" },
      repositories: {
        selection: "selected",
        names: h.covers,
        truncated: false,
      },
    })),
  }),
}));

import { createWait, runWithGrant } from "@synap/database";
import { __resetGithubCoverageForTests } from "../../../connectors/github-change.js";
import { devboxJobWorkflow } from "@synap-core/types";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  handleReactions,
  registerReactionsReactor,
  REACTIONS_QUEUE,
} from "@synap/jobs/workers/reactions.js";
import {
  WAITS_QUEUE,
  handleWaits,
  registerWaitEffect,
  registerWaitsReactor,
  type WaitsJobData,
} from "@synap/jobs/workers/waits.js";
import {
  followOutsideFactReactionEffect,
  recordObservation,
  registerObservationReactors,
} from "../record-observation.js";
import {
  askAboutFactWaitEffect,
  CHECK_AGAIN_SECONDS,
  CONNECTION_CHECK_SECONDS,
} from "../../dev-loop/ask-after-wait.js";
import { coverPendingAsks } from "../../dev-loop/cover-pending-asks.js";
import { proposeAcceptFact } from "../accept-unverified-fact.js";
import { VERIFIED_COPY_WAIT_MS } from "../wait-before-asking.js";
import { assertRevisedProposalBound } from "../../../utils/reviewed-revision.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-wait-before-asking";
const REPO = "Synap-core/backend";
const AT = new Date("2026-12-01T10:00:00.000Z");

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (name: string, data: unknown, options: unknown) => {
      h.sent.push({ name, data, options });
      return "job";
    },
  };
  registerObservationReactors();
  registerReactionsReactor();
  registerWaitsReactor();
  registerReactionEffect(followOutsideFactReactionEffect);
  registerWaitEffect("ask_about_fact", askAboutFactWaitEffect);
  registerWaitEffect("move_status", {
    apply: async () => ({ status: "applied" as const }),
  });
}, 180_000);

beforeEach(async () => {
  await q(`delete from waits`);
  await q(`delete from proposals`);
  h.sent.length = 0;
  h.told.length = 0;
  h.covers = null;
  h.change = null;
  h.asked.length = 0;
  __resetGithubCoverageForTests();
});

const merged = (number: number) => ({
  repo: REPO,
  number,
  url: `https://github.com/${REPO}/pull/${number}`,
  base: "main",
  intoDefault: true,
});

type Over = Partial<Parameters<typeof recordObservation>[0]>;
const unverified = (data: Record<string, unknown>, over: Over = {}) =>
  recordObservation({
    type: "dev.pr_merged",
    subjectRef: `${REPO}#${String(data.number ?? "x")}`,
    subjectType: "observation",
    data,
    userId: USER,
    trust: "asserted",
    occurredAt: AT,
    ...over,
  });
const GRANT = {
  scopes: [{ permissions: ["event.create"] }],
  clientId: "app-1",
};
const verified = (data: Record<string, unknown>, over: Over = {}) =>
  runWithGrant(GRANT as never, () =>
    unverified(data, { agentUserId: randomUUID(), trust: undefined, ...over })
  );

/** Something of the person's that waits on the fact: its Wait's id. */
async function blockedOn(moves: string): Promise<string> {
  const made = await createWait(h.db as never, {
    userId: USER,
    subjectType: "focus_session",
    subjectId: randomUUID(),
    until: { moves },
    then: { kind: "move_status", params: {} },
    origin: "fixture",
  });
  if (made.status !== "created") throw new Error(made.status);
  return made.wait.id;
}
const stateOf = async (id: string) =>
  (await q<{ state: string }>(`select state from waits where id = $1`, [id]))[0]
    ?.state;

/** Runs the queued jobs of one queue (the rules, or the Waits a fact wakes). */
async function run(queue: string, now?: Date) {
  for (let i = 0; i < 30; i++) {
    const next = h.sent.findIndex(
      (s) => s.name === queue && !s.options?.startAfter
    );
    if (next < 0) return;
    const [job] = h.sent.splice(next, 1);
    if (queue === REACTIONS_QUEUE) await handleReactions(job!.data);
    else await handleWaits(job!.data as WaitsJobData, now);
  }
}
/** The sweeper's tick `minutes` from now, then the jobs it sent. */
async function tickAfter(minutes: number) {
  const now = new Date(Date.now() + minutes * MINUTE_MS);
  await handleWaits({}, now);
  await run(WAITS_QUEUE, now);
}

const asked = () =>
  q<{ id: string; status: string; summary: string }>(
    `select id, status, data->>'summary' as summary from proposals where target_type = 'observation'`
  );
const askWaits = () =>
  q<{ id: string; state: string; outcome_code: string | null }>(
    `select id, state, outcome_code from waits where origin = 'unverified_fact' order by created_at`
  );

const BEFORE_DUE = VERIFIED_COPY_WAIT_MS / MINUTE_MS - 1;
const AFTER_DUE = VERIFIED_COPY_WAIT_MS / MINUTE_MS + 1;

describe("no verified copy comes", () => {
  it("asks nothing before the time is up, then files one request and tells the person once", async () => {
    const blocked = await blockedOn(`pr:${REPO}#1`);
    await unverified(merged(1));
    await run(REACTIONS_QUEUE);
    await run(WAITS_QUEUE);
    expect(await askWaits()).toMatchObject([{ state: "waiting" }]);
    await tickAfter(BEFORE_DUE);
    expect(await asked()).toEqual([]);
    expect(h.told).toEqual([]);

    await tickAfter(AFTER_DUE);
    const [request, ...more] = await asked();
    expect(more).toEqual([]);
    expect(request).toMatchObject({
      status: "pending",
      summary: `${REPO}: merges can't be checked. Connect GitHub so the pod can check them by itself.`,
    });
    expect(h.told).toEqual([request!.id]);
    // The Wait goes on: it looks for a connection that reaches the repository.
    expect(await askWaits()).toMatchObject([{ state: "waiting" }]);
    // The rule stays: the unverified fact moved nothing.
    expect(await stateOf(blocked)).toBe("waiting");

    await tickAfter(AFTER_DUE + 10);
    expect(await asked()).toHaveLength(1);
  });

  it("a fact nothing waits on opens no Wait", async () => {
    await unverified(merged(2));
    await run(REACTIONS_QUEUE);
    expect(await askWaits()).toEqual([]);
  });
});

describe("a verified copy comes", () => {
  it("during the wait: the Wait is cancelled, nothing is asked, and what waited moves at once", async () => {
    const blocked = await blockedOn(`pr:${REPO}#10`);
    await unverified(merged(10));
    await run(REACTIONS_QUEUE);
    await verified(merged(10));
    expect(await askWaits()).toMatchObject([
      { state: "cancelled", outcome_code: "verified_copy" },
    ]);
    await run(WAITS_QUEUE);
    expect(await stateOf(blocked)).toBe("fired");
    await tickAfter(AFTER_DUE);
    expect(await asked()).toEqual([]);
    expect(h.told).toEqual([]);
  });

  it("before the unverified fact's own job runs: no Wait is opened", async () => {
    await blockedOn(`pr:${REPO}#11`);
    await unverified(merged(11));
    const [job] = h.sent.filter((s) => s.name === REACTIONS_QUEUE);
    await verified(merged(11));
    await handleReactions(job!.data);
    expect(await askWaits()).toEqual([]);
    expect(await asked()).toEqual([]);
  });

  it("but its cancel was lost: the due check reads the copy and asks nothing", async () => {
    await blockedOn(`pr:${REPO}#12`);
    await unverified(merged(12));
    await run(REACTIONS_QUEUE);
    await verified(merged(12));
    await q(
      `update waits set state = 'waiting', settled_at = null, outcome_code = null where origin = 'unverified_fact'`
    );
    const now = new Date(Date.now() + AFTER_DUE * MINUTE_MS);
    const [wait] = await askWaits();
    await handleWaits({ waitId: wait!.id, eventId: null, why: "due" }, now);
    expect(await askWaits()).toMatchObject([
      { state: "superseded", outcome_code: "verified_copy" },
    ]);
    expect(await asked()).toEqual([]);
  });
});

describe("two forged times for one pull request", () => {
  const forged = async (number: number) => {
    await blockedOn(`pr:${REPO}#${number}`);
    for (const minutes of [1, 2]) {
      await unverified(merged(number), {
        occurredAt: new Date(AT.getTime() + minutes * MINUTE_MS),
      });
    }
    await run(REACTIONS_QUEUE);
    expect(await askWaits()).toHaveLength(1);
  };

  it("share one Wait and one request", async () => {
    await forged(20);
    await tickAfter(AFTER_DUE);
    expect(await asked()).toHaveLength(1);
  });

  it("are both settled by the real merge, whatever its time", async () => {
    await forged(21);
    await verified(merged(21));
    expect(await askWaits()).toMatchObject([{ state: "cancelled" }]);
    await tickAfter(AFTER_DUE);
    expect(await asked()).toEqual([]);
  });
});

describe("the pod restarts during the wait", () => {
  it("every queued job is lost: the sweeper still asks once, when it is due", async () => {
    await blockedOn(`pr:${REPO}#30`);
    await unverified(merged(30));
    await run(REACTIONS_QUEUE);
    h.sent.length = 0;
    await tickAfter(BEFORE_DUE);
    expect(await asked()).toEqual([]);
    h.sent.length = 0;
    await tickAfter(AFTER_DUE);
    expect(await asked()).toHaveLength(1);
  });
});

describe("a fact with no key", () => {
  // A run that names no commit has no fact key: no copy can be matched to it.
  const job = {
    repo: REPO,
    workflow: devboxJobWorkflow("nightly"),
    status: "success",
  };
  const over = { type: "ci.finished", occurredAt: undefined };

  it("two posts share one Wait on what they would settle, then one request", async () => {
    await blockedOn("job:nightly");
    await unverified(job, over);
    await unverified(job, over);
    await run(REACTIONS_QUEUE);
    expect(await askWaits()).toHaveLength(1);
    expect(await asked()).toEqual([]);
    await tickAfter(AFTER_DUE);
    expect(await asked()).toHaveLength(1);
  });

  it("a verified post settles what waited, so nothing is left to ask", async () => {
    const blocked = await blockedOn("job:nightly");
    await unverified(job, over);
    await run(REACTIONS_QUEUE);
    await verified(job, over);
    await run(WAITS_QUEUE);
    expect(await stateOf(blocked)).toBe("fired");
    await tickAfter(AFTER_DUE);
    expect(await askWaits()).toMatchObject([
      { state: "superseded", outcome_code: "nothing_waits" },
    ]);
    expect(await asked()).toEqual([]);
  });
});

describe("the time is up and GitHub can be asked", () => {
  /** GitHub's own record of a change of this repository. */
  const change = (number: number, over: Record<string, unknown> = {}) => ({
    status: 200,
    body: {
      number,
      state: "closed",
      merged: true,
      merged_at: "2026-12-01T09:30:00Z",
      closed_at: "2026-12-01T09:30:00Z",
      merge_commit_sha: "c".repeat(40),
      title: "Only GitHub says this",
      body: "Private words",
      head: { ref: "feat/x", sha: "d".repeat(40), repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
      ...over,
    },
  });
  const claimed = async (number: number) => {
    const blocked = await blockedOn(`pr:${REPO}#${number}`);
    await unverified(merged(number));
    await run(REACTIONS_QUEUE);
    return blocked;
  };
  const recorded = (number: number) =>
    q<{ data: Record<string, any>; at: string }>(
      `select data, timestamp as at from events where type = 'dev.pr_merged' and data->>'number' = $1 and data->>'trust' <> 'asserted'`,
      [String(number)]
    );

  it("it merged: GitHub's answer is a fact of its own, at GitHub's time, and what waited moves; nobody is asked", async () => {
    h.covers = [REPO];
    h.change = change(40);
    const blocked = await claimed(40);
    expect(h.asked).toEqual([]);
    await tickAfter(AFTER_DUE);
    const [fact, ...more] = await recorded(40);
    expect(more).toEqual([]);
    expect(fact!.data).toMatchObject({ trust: "system", number: 40 });
    expect(new Date(fact!.at).toISOString()).toBe("2026-12-01T09:30:00.000Z");
    // Words the claim did not carry stay on GitHub.
    expect(JSON.stringify(fact!.data)).not.toMatch(/Only GitHub|Private words/);
    expect(await stateOf(blocked)).toBe("fired");
    expect(await asked()).toEqual([]);
    expect(h.told).toEqual([]);
    expect(h.asked).toHaveLength(1);
    // The claim itself was not made stronger.
    const claims = await q<{ trust: string }>(
      `select data->>'trust' as trust from events where type = 'dev.pr_merged' and data->>'number' = '40' and timestamp = $1`,
      [AT]
    );
    expect(claims).toEqual([{ trust: "asserted" }]);
  });

  it("it did not merge: nothing is recorded, nothing moves, nobody is asked", async () => {
    h.covers = [REPO];
    h.change = change(41, { merged: false, merged_at: null });
    const blocked = await claimed(41);
    await tickAfter(AFTER_DUE);
    expect(await recorded(41)).toEqual([]);
    expect(await stateOf(blocked)).toBe("waiting");
    expect(await asked()).toEqual([]);
    expect(await askWaits()).toMatchObject([{ outcome_code: "denied" }]);
  });

  it("no answer: it is asked once more, then the person is", async () => {
    h.covers = [REPO];
    await claimed(42);
    await tickAfter(AFTER_DUE);
    expect(h.asked).toHaveLength(1);
    expect(await asked()).toEqual([]);
    await tickAfter(AFTER_DUE + CHECK_AGAIN_SECONDS / 60 + 1);
    expect(h.asked).toHaveLength(2);
    expect(await asked()).toHaveLength(1);
  });

  it("a repository the connection does not cover: GitHub is not asked", async () => {
    h.covers = ["Synap-core/other"];
    h.change = change(43);
    await claimed(43);
    await tickAfter(AFTER_DUE);
    expect(h.asked).toEqual([]);
    expect(await asked()).toHaveLength(1);
  });
});

describe("merges GitHub can't be asked about", () => {
  const LATER = AFTER_DUE + CONNECTION_CHECK_SECONDS / 60 + 1;
  const claim = async (number: number, repo = REPO) => {
    const blocked = await blockedOn(`pr:${repo}#${number}`);
    await unverified(
      {
        ...merged(number),
        repo,
        url: `https://github.com/${repo}/pull/${number}`,
      },
      { subjectRef: `${repo}#${number}` }
    );
    await run(REACTIONS_QUEUE);
    return blocked;
  };
  const requests = () =>
    q<{
      id: string;
      status: string;
      data: { items: Array<{ ref: string; name: string }>; reasoning: string };
      revision_history: unknown[] | null;
    }>(
      `select id, status, data, revision_history from proposals where target_type = 'observation' order by created_at`
    );
  const names = (r: { data: { items: Array<{ name: string }> } }) =>
    r.data.items.map((i) => i.name).sort();

  it("join their repository's one request, told once; another repository has its own", async () => {
    await claim(50);
    await claim(51);
    await claim(52, "Synap-core/other");
    await tickAfter(AFTER_DUE);
    const rows = await requests();
    expect(rows.map(names).sort()).toEqual([
      [`${REPO}#50 merged`, `${REPO}#51 merged`],
      ["Synap-core/other#52 merged"],
    ]);
    expect(h.told).toHaveLength(2);
    // Checked again and again, nothing is added twice.
    await tickAfter(LATER);
    expect((await requests()).flatMap(names)).toHaveLength(3);
    expect(h.told).toHaveLength(2);
  });

  it("one that joins later is a change the person has not seen: an approval that names no revision is refused", async () => {
    await claim(53);
    await tickAfter(AFTER_DUE);
    const [first] = await requests();
    const bound = (r: typeof first) =>
      assertRevisedProposalBound({
        status: r!.status,
        revisionHistory: r!.revision_history as never,
        approverUserId: USER,
      });
    expect(() => bound(first)).not.toThrow();
    await claim(54);
    await tickAfter(AFTER_DUE);
    const [joined, ...more] = await requests();
    expect(more).toEqual([]);
    expect(names(joined!)).toHaveLength(2);
    expect(() => bound(joined)).toThrow(/changed after it was filed/);
  });

  it("a connection that reaches the repository: each is checked, and the request ends by itself", async () => {
    const waiting = [await claim(55), await claim(56)];
    await tickAfter(AFTER_DUE);
    expect(await requests()).toMatchObject([{ status: "pending" }]);
    h.covers = [REPO];
    h.change = {
      status: 200,
      body: {
        state: "closed",
        merged: true,
        merged_at: "2026-12-01T09:30:00Z",
        closed_at: "2026-12-01T09:30:00Z",
        head: { ref: "x", sha: "d".repeat(40), repo: { full_name: REPO } },
        base: {
          ref: "main",
          repo: { full_name: REPO, default_branch: "main" },
        },
      },
    };
    __resetGithubCoverageForTests();
    await tickAfter(LATER);
    expect(await requests()).toMatchObject([{ status: "withdrawn" }]);
    for (const id of waiting) expect(await stateOf(id)).toBe("fired");
  });

  it("a verified copy takes its merge off the list and leaves the other", async () => {
    await claim(57);
    await claim(58);
    await tickAfter(AFTER_DUE);
    await verified(merged(57));
    const [row] = await requests();
    expect(row!.status).toBe("pending");
    expect(names(row!)).toEqual([`${REPO}#58 merged`]);
    expect(row!.data.reasoning).not.toContain("#57");
  });

  it("a request the person declined is not asked again about the same merge", async () => {
    await claim(59);
    await tickAfter(AFTER_DUE);
    await q(`update proposals set status = 'rejected'`);
    await tickAfter(LATER);
    expect(await requests()).toMatchObject([{ status: "rejected" }]);
    expect(await askWaits()).toMatchObject([{ outcome_code: "answered" }]);
  });
});

describe("requests filed before the pod could ask GitHub", () => {
  /** One request about one merge, as they were filed, and what waits on it. */
  const old = async (number: number, over: Record<string, unknown> = {}) => {
    const blocked = await blockedOn(`pr:${REPO}#${number}`);
    const { id } = await unverified(merged(number));
    h.sent.length = 0;
    const { proposalId } = await proposeAcceptFact({
      userId: USER,
      eventId: id,
      factKey: `dev.pr_merged:${REPO.toLowerCase()}#${number}@${AT.toISOString()}`,
      fact: {
        type: "dev.pr_merged",
        subjectRef: `${REPO}#${number}`,
        subjectType: "observation",
        data: merged(number),
        occurredAt: AT.toISOString(),
        workspaceId: null,
        ...over,
      },
      title: "An unverified source says it merged: accept it?",
      reasoning: "r",
    });
    return { blocked, proposalId };
  };
  const answer = (over: Record<string, unknown> = {}) => ({
    status: 200,
    body: {
      state: "closed",
      merged: true,
      merged_at: "2026-12-01T09:30:00Z",
      closed_at: "2026-12-01T09:30:00Z",
      head: { ref: "x", sha: "d".repeat(40), repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
      ...over,
    },
  });
  const pass = async () => {
    const did = await coverPendingAsks();
    await run(WAITS_QUEUE);
    return did;
  };
  const row = async (id: string) =>
    (
      await q<{ status: string; ended: Record<string, unknown> | null }>(
        `select status, data->'ended' as ended from proposals where id = $1`,
        [id]
      )
    )[0]!;

  it("GitHub says it merged: the request ends and what waited moves", async () => {
    h.covers = [REPO];
    h.change = answer();
    const { blocked, proposalId } = await old(60);
    expect(await pass()).toEqual({ checked: 1, armed: 1 });
    expect(await row(proposalId)).toMatchObject({
      status: "withdrawn",
      ended: { reason: "record_landed" },
    });
    expect(await stateOf(blocked)).toBe("fired");
  });

  it("GitHub says it did not: the request ends and nothing moves", async () => {
    h.covers = [REPO];
    h.change = answer({ merged: false, merged_at: null });
    const { blocked, proposalId } = await old(61);
    await pass();
    expect(await row(proposalId)).toMatchObject({
      status: "withdrawn",
      ended: { reason: "request_changed" },
    });
    expect(await stateOf(blocked)).toBe("waiting");
  });

  it("GitHub can't be asked: they become their repository's one request, told once", async () => {
    const first = await old(62);
    const second = await old(63);
    h.told.length = 0;
    await pass();
    const open = await q<{ id: string; data: { items: unknown[] } }>(
      `select id, data from proposals where target_type = 'observation' and status = 'pending'`
    );
    expect(open).toHaveLength(1);
    expect(open[0]!.data.items).toHaveLength(2);
    expect(h.told).toEqual([open[0]!.id]);
    for (const { proposalId } of [first, second]) {
      expect(await row(proposalId)).toMatchObject({
        status: "withdrawn",
        ended: { reason: "superseded", supersededBy: open[0]!.id },
      });
    }
  });

  it("one a person commented on stays as it is, and each is covered once", async () => {
    const { proposalId } = await old(64);
    await q(
      `update proposals set comments = '[{"text":"looking"}]'::jsonb where id = $1`,
      [proposalId]
    );
    await pass();
    expect((await row(proposalId)).status).toBe("pending");
    expect(await pass()).toEqual({ checked: 0, armed: 0 });
  });

  it("a request about anything else is not touched", async () => {
    const { proposalId } = await old(65, { type: "ci.finished" });
    expect(await pass()).toEqual({ checked: 0, armed: 0 });
    expect((await row(proposalId)).status).toBe("pending");
  });
});
