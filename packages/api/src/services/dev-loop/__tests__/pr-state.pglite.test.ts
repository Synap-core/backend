/**
 * readPullRequestStates on PGlite: the REAL SQL (both queries, the reader's
 * event floor) against tables generated from the Drizzle definitions, then
 * the packet's work units (`withPullRequestStates`).
 *
 * Fixture rows are chosen where a naive read disagrees with the right one:
 *   - the same PR number in ANOTHER repo, merged: "match the number" reads it;
 *   - a merge of the PR recorded by ANOTHER person in a space the reader
 *     cannot see: "every event" reads it as merged;
 *   - a CI run that names no PR, only the PR's head sha: "match `pr`" misses it;
 *   - a deploy of a sha that is not the merge commit: "any deploy after the
 *     merge" calls it deployed;
 *   - a build of the PR's repo made from a LATER commit (`builtAt`), naming
 *     another sha: "match the merge sha" misses it; a build of another repo
 *     made later: "any later build" calls it deployed.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** Every statement drizzle sends, so a test can read the real SQL. */
  seen: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  const query = client.query.bind(client);
  (client as unknown as { query: unknown }).query = (
    sql: string,
    params?: unknown[],
    opts?: unknown
  ) => {
    h.seen.push(sql);
    return query(sql, params, opts as never);
  };
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client);
  return { ...actual, db, getDb: async () => db };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { DEV_LOOP_EVENT_TYPES as T } from "@synap-core/types";
import { db } from "@synap/database";
import {
  FOLLOW_UP_LEAD_MS,
  LIVE_BUILD_LOOKBACK_MS,
  PR_FACT_LEAD_MS,
  PR_FACT_UNANCHORED_LOOKBACK_MS,
  prFactsSinceFor,
  prFactsSinceUnanchored,
  pullRequestKey,
  readPullRequestStates,
} from "../pr-state.js";
import {
  withPullRequestStates,
  type PacketWorkUnitItem,
} from "../../focus-sessions/continuation-packet.js";
import { installEventProjections } from "@synap/database/testing/event-projections";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = "owner-pr";
const STRANGER = "stranger-pr";
const WS = randomUUID();
const WS_HIDDEN = randomUUID();
const REPO = "Synap-core/backend";
const HEAD = "d7e01700a5f860ea52015459760c2a4061be5d7d";
const MERGE = "a2dd31c0d5f860ea52015459760c2a4061be5d7d";
const reader = { userId: OWNER, roster: true };
/**
 * The bound every read passes (`since` is required, finding bd8582d0): before
 * every fixture fact, so the folds below read them all.
 */
const SINCE = { since: new Date(Date.UTC(2026, 0, 1)) };

const at = (min: number) =>
  new Date(Date.UTC(2026, 9, 27, 10, min)).toISOString();

async function event(
  type: string,
  min: number,
  data: Record<string, unknown>,
  over: { userId?: string; workspaceId?: string } = {}
) {
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id)
     values ($1, $2, $3, $4, 'pull_request', $5::jsonb, $6, $7)`,
    [
      randomUUID(),
      at(min),
      type,
      randomUUID(),
      JSON.stringify(data),
      over.userId ?? OWNER,
      over.workspaceId ?? WS,
    ]
  );
}
const prData = (number: number, extra: Record<string, unknown> = {}) => ({
  repo: REPO,
  number,
  url: `https://github.com/${REPO}/pull/${number}`,
  ...extra,
});

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  // The events log's projections (0548), as a pod has them: triggers and keys.
  await installEventProjections((s) => h.client!.exec(s));
  await q(
    `insert into users (id, user_type, name) values ($1,'human','Owner'),($2,'human','Stranger')`,
    [OWNER, STRANGER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb),($3,'H',$4,'{}'::jsonb)`,
    [WS, OWNER, WS_HIDDEN, STRANGER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$5,$6,'owner')`,
    [randomUUID(), WS, OWNER, randomUUID(), WS_HIDDEN, STRANGER]
  );

  // #285: opened, CI on its head sha (one run names no PR), merged, deployed.
  await event(T.prOpened, 1, prData(285, { sha: HEAD }));
  await event(T.ciFinished, 2, {
    repo: REPO,
    sha: HEAD,
    pr: 285,
    status: "success",
    workflow: "CI",
  });
  await event(T.ciFinished, 3, {
    repo: REPO,
    sha: HEAD.slice(0, 7),
    status: "failure",
    workflow: "Reference docs",
  });
  await event(T.prMerged, 5, prData(285, { sha: MERGE, intoDefault: true }));
  await event(T.deployed, 6, { target: "pod.example", sha: MERGE });
  // #286: opened only; a deploy of an unrelated build.
  await event(T.prOpened, 1, prData(286, { sha: "b".repeat(40) }));
  await event(T.deployed, 7, { target: "pod.example", sha: "c".repeat(40) });
  // #287: merged, then a build of ANOTHER repo made later (says nothing),
  // then a build of this repo from a later commit, naming another sha.
  await event(T.prMerged, 10, prData(287, { sha: "d".repeat(40) }));
  await event(T.deployed, 12, {
    target: "app.example",
    sha: "e".repeat(40),
    repo: "Synap-core/app-bases",
    builtAt: at(11),
  });
  await event(T.deployed, 14, {
    target: "pod.example",
    sha: "f".repeat(40),
    repo: "synap-core/backend",
    builtAt: at(13),
  });
  // #288: merged after the newest build's commit was made: not deployed.
  await event(T.prMerged, 20, prData(288, { sha: "1".repeat(40) }));
  // #286 in ANOTHER repo, merged: never this PR.
  await event(T.prMerged, 4, {
    ...prData(286),
    repo: "Synap-core/app-bases",
    url: "https://github.com/Synap-core/app-bases/pull/286",
  });
  // #286 merged, recorded by someone else in a space the reader cannot see.
  await event(T.prMerged, 8, prData(286), {
    userId: STRANGER,
    workspaceId: WS_HIDDEN,
  });
  // #390: opened by a trusted fact; its merge is ASSERTED only. #391: an
  // asserted merge and nothing else.
  await event(T.prOpened, 1, prData(390, { sha: "9".repeat(40) }));
  await event(
    T.prMerged,
    2,
    prData(390, { sha: "8".repeat(40), trust: "asserted" })
  );
  await event(T.prMerged, 2, prData(391, { trust: "asserted" }));
});

// These reads pass no running build: the test process carries no image stamp
// (SYNAP_GIT_SHA / SYNAP_GIT_REPO), so every merge reads liveOnPod null,
// "build_unstamped" (not known, and why), never absent.
describe("readPullRequestStates — the recorded dev facts, under the reader's floor", () => {
  it("folds each PR from its own facts: state, checks on the head sha, deployed on the merge sha", async () => {
    const states = await readPullRequestStates(
      [
        { repo: REPO, number: 285 },
        { repo: "synap-core/BACKEND", number: 286 },
      ],
      reader,
      undefined,
      SINCE
    );
    expect(states.get(pullRequestKey({ repo: REPO, number: 285 }))).toEqual({
      state: "merged",
      liveOnPod: null,
      liveOnPodUnknown: "build_unstamped",
      // The sha-only run is the PR's (its head), and it failed.
      checks: "failed",
      checksOn: HEAD.slice(0, 7),
      intoDefault: true,
      deployed: true,
      at: at(5),
    });
    // Not merged: the other repo's merge and the hidden one are not read;
    // the unrelated deploy says nothing.
    expect(states.get(pullRequestKey({ repo: REPO, number: 286 }))).toEqual({
      state: "open",
      at: at(1),
    });
  });

  it("deployed when a build of the PR's repo came from a commit made after the merge (builtAt), not from another repo's", async () => {
    const states = await readPullRequestStates(
      [
        { repo: REPO, number: 287 },
        { repo: REPO, number: 288 },
      ],
      reader,
      undefined,
      SINCE
    );
    expect(states.get(pullRequestKey({ repo: REPO, number: 287 }))).toEqual({
      state: "merged",
      liveOnPod: null,
      liveOnPodUnknown: "build_unstamped",
      deployed: true,
      at: at(10),
    });
    expect(states.get(pullRequestKey({ repo: REPO, number: 288 }))).toEqual({
      state: "merged",
      liveOnPod: null,
      liveOnPodUnknown: "build_unstamped",
      at: at(20),
    });
  });

  it("an ASSERTED merge is not a merge: the PR reads open, or absent when it is the only fact", async () => {
    const states = await readPullRequestStates(
      [
        { repo: REPO, number: 390 },
        { repo: REPO, number: 391 },
      ],
      reader,
      undefined,
      SINCE
    );
    expect(states.get(pullRequestKey({ repo: REPO, number: 390 }))?.state).toBe(
      "open"
    );
    expect(states.has(pullRequestKey({ repo: REPO, number: 391 }))).toBe(false);
  });

  it("a PR with no recorded fact is ABSENT, never guessed", async () => {
    const states = await readPullRequestStates(
      [{ repo: REPO, number: 999 }],
      reader,
      undefined,
      SINCE
    );
    expect(states.size).toBe(0);
  });

  it("another reader sees only their own facts", async () => {
    const states = await readPullRequestStates(
      [{ repo: REPO, number: 286 }],
      {
        userId: STRANGER,
        roster: true,
      },
      undefined,
      SINCE
    );
    expect(states.get(pullRequestKey({ repo: REPO, number: 286 }))).toEqual({
      state: "merged",
      liveOnPod: null,
      liveOnPodUnknown: "build_unstamped",
      at: at(8),
    });
  });
});

describe("readPullRequestStates — the load it puts on the events hypertable", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const OPENED = Date.UTC(2026, 10, 20, 12, 0);
  const BRANCH_HEAD = "9".repeat(40);
  async function eventAt(
    type: string,
    when: number,
    data: Record<string, unknown>
  ) {
    await q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id)
       values ($1, $2, $3, $4, 'pull_request', $5::jsonb, $6, $7)`,
      [
        randomUUID(),
        new Date(when).toISOString(),
        type,
        randomUUID(),
        JSON.stringify(data),
        OWNER,
        WS,
      ]
    );
  }

  it("reads CI runs from FOLLOW_UP_LEAD_MS before the PR's first fact: a branch run 6 days before counts, one 8 days before is never read", async () => {
    await eventAt(T.prOpened, OPENED, prData(290, { sha: BRANCH_HEAD }));
    // The branch's own CI on the head sha, before the PR was opened.
    await eventAt(T.ciFinished, OPENED - 6 * DAY, {
      repo: REPO,
      sha: BRANCH_HEAD,
      status: "success",
      workflow: "Branch CI",
    });
    // Older than the bound: an unbounded read would fold its failure in.
    await eventAt(T.ciFinished, OPENED - 8 * DAY, {
      repo: REPO,
      sha: BRANCH_HEAD,
      status: "failure",
      workflow: "Stale CI",
    });
    const states = await readPullRequestStates(
      [{ repo: REPO, number: 290 }],
      reader,
      undefined,
      SINCE
    );
    expect(states.get(pullRequestKey({ repo: REPO, number: 290 }))).toEqual({
      state: "open",
      checks: "passed",
      checksOn: BRANCH_HEAD,
      at: new Date(OPENED).toISOString(),
    });
    // The fixture's 6 and 8 days straddle the bound.
    expect(FOLLOW_UP_LEAD_MS).toBe(7 * DAY);
  });

  it("identical reads in flight at once share ONE pair of queries; a later read queries again", async () => {
    let selects = 0;
    const counted = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "select") {
          return (...args: unknown[]) => {
            selects += 1;
            return Reflect.apply(target.select, target, args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const [a, b] = await Promise.all([
      readPullRequestStates(
        [
          { repo: REPO, number: 285 },
          { repo: REPO, number: 286 },
        ],
        reader,
        counted,
        SINCE
      ),
      // The same PRs, asked in another order and case.
      readPullRequestStates(
        [
          { repo: "synap-core/BACKEND", number: 286 },
          { repo: REPO, number: 285 },
        ],
        reader,
        counted,
        SINCE
      ),
    ]);
    // One PR-facts query and one follow-up query, not two of each.
    expect(selects).toBe(2);
    expect(b).toEqual(a);
    expect(b).not.toBe(a);
    expect(a.get(pullRequestKey({ repo: REPO, number: 285 }))?.state).toBe(
      "merged"
    );

    // A different reader floor is a different read.
    await Promise.all([
      readPullRequestStates(
        [{ repo: REPO, number: 286 }],
        reader,
        counted,
        SINCE
      ),
      readPullRequestStates(
        [{ repo: REPO, number: 286 }],
        { userId: STRANGER, roster: true },
        counted,
        SINCE
      ),
    ]);
    expect(selects).toBe(6);

    // Nothing is kept once a read settles.
    await readPullRequestStates(
      [
        { repo: REPO, number: 285 },
        { repo: REPO, number: 286 },
      ],
      reader,
      counted,
      SINCE
    );
    expect(selects).toBe(8);
  });
});

describe("readPullRequestStates — a read that never settles", () => {
  it("is joined up to 30 s, then left behind: the next read queries for itself", async () => {
    let selects = 0;
    // The first query never answers, however it is chained.
    const hung: unknown = new Proxy(function () {}, {
      get: (_t, prop) => (prop === "then" ? () => {} : () => hung),
    });
    const stuckOnce = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "select") {
          return (...args: unknown[]) =>
            ++selects === 1 ? hung : Reflect.apply(target.select, target, args);
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const read = () =>
      readPullRequestStates(
        [{ repo: REPO, number: 285 }],
        reader,
        stuckOnce,
        SINCE
      );
    const t0 = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(t0);
    try {
      void read();
      clock.mockReturnValue(t0 + 30_000);
      void read();
      await new Promise((r) => setImmediate(r));
      expect(selects).toBe(1);
      clock.mockReturnValue(t0 + 30_001);
      const states = await read();
      expect(
        states.get(pullRequestKey({ repo: REPO, number: 285 }))?.state
      ).toBe("merged");
    } finally {
      clock.mockRestore();
    }
  });
});

describe("readPullRequestStates — one read per request, bounded, projected", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const counting = () => {
    const box = { selects: 0 };
    const counted = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "select") {
          return (...args: unknown[]) => {
            box.selects += 1;
            return Reflect.apply(target.select, target, args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return { box, counted };
  };

  it("a read asking a SUBSET of a running read's PRs joins it, and gets only its own PRs", async () => {
    const { box, counted } = counting();
    const [all, one] = await Promise.all([
      readPullRequestStates(
        [
          { repo: REPO, number: 285 },
          { repo: REPO, number: 286 },
        ],
        reader,
        counted,
        SINCE
      ),
      readPullRequestStates(
        [{ repo: REPO, number: 285 }],
        reader,
        counted,
        SINCE
      ),
    ]);
    // One PR-facts query and one follow-up, for both callers.
    expect(box.selects).toBe(2);
    expect([...one.keys()]).toEqual([
      pullRequestKey({ repo: REPO, number: 285 }),
    ]);
    expect(one.get(pullRequestKey({ repo: REPO, number: 285 }))).toEqual(
      all.get(pullRequestKey({ repo: REPO, number: 285 }))
    );
  });

  it("a read bounded EARLIER than the running one, or asking a PR it lacks, reads on its own", async () => {
    const { box, counted } = counting();
    const late = new Date(Date.UTC(2026, 9, 1));
    const early = new Date(Date.UTC(2026, 8, 1));
    await Promise.all([
      readPullRequestStates([{ repo: REPO, number: 285 }], reader, counted, {
        since: late,
      }),
      // Earlier bound: the running read may lack its older facts.
      readPullRequestStates([{ repo: REPO, number: 285 }], reader, counted, {
        since: early,
      }),
      // A PR the running read does not ask.
      readPullRequestStates(
        [
          { repo: REPO, number: 285 },
          { repo: REPO, number: 286 },
        ],
        reader,
        counted,
        { since: late }
      ),
    ]);
    expect(box.selects).toBe(6);
  });

  it("`since` bounds the PR facts: a PR whose facts all precede it is not read", async () => {
    const ref = { repo: REPO, number: 285 };
    // #285's facts are on 27 Oct 2026 (`at`).
    const after = await readPullRequestStates([ref], reader, db, {
      since: new Date(Date.UTC(2026, 9, 28)),
    });
    expect(after.has(pullRequestKey(ref))).toBe(false);
    const before = await readPullRequestStates([ref], reader, db, {
      since: new Date(Date.UTC(2026, 9, 26)),
    });
    expect(before.get(pullRequestKey(ref))?.state).toBe("merged");
  });

  it("reads only the JSON keys the fold uses, never the whole payload", async () => {
    h.seen.length = 0;
    const states = await readPullRequestStates(
      [{ repo: REPO, number: 285 }],
      reader,
      undefined,
      SINCE
    );
    // The fold still gets what it needs (state, checks, deployed).
    expect(
      states.get(pullRequestKey({ repo: REPO, number: 285 }))
    ).toMatchObject({ state: "merged", checks: "failed", deployed: true });
    const facts = h.seen.filter((q) => /from "events"/.test(q));
    // Non-vacuity: the PR facts query and its follow-up.
    expect(facts.length).toBeGreaterThanOrEqual(2);
    for (const q of facts.filter((q) => !/'live'/.test(q))) {
      expect(q).toMatch(/jsonb_build_object\('repo'/);
      expect(q).not.toMatch(/select "type", "timestamp", "data" from/);
    }
  });

  it("prFactsSinceFor: the earliest session's start less the lead; an unknown start counts as the unanchored lookback, never unbounded", () => {
    const a = new Date(Date.UTC(2026, 11, 1));
    const b = "2026-12-03T00:00:00.000Z";
    const now = new Date(Date.UTC(2026, 11, 14));
    expect(prFactsSinceFor([b, a], now).getTime()).toBe(
      a.getTime() - PR_FACT_LEAD_MS
    );
    expect(PR_FACT_LEAD_MS).toBe(7 * DAY);
    const unanchored = prFactsSinceUnanchored(now).getTime();
    expect(unanchored).toBe(now.getTime() - PR_FACT_UNANCHORED_LOOKBACK_MS);
    expect(PR_FACT_UNANCHORED_LOOKBACK_MS).toBe(90 * DAY);
    expect(prFactsSinceFor([a, null], now).getTime()).toBe(unanchored);
    expect(prFactsSinceFor([a, "not a date"], now).getTime()).toBe(unanchored);
    expect(prFactsSinceFor([], now).getTime()).toBe(unanchored);
    // A start older than the lookback still wins: the bound is the earliest.
    const old = new Date(Date.UTC(2026, 0, 1));
    expect(prFactsSinceFor([old, null], now).getTime()).toBe(
      old.getTime() - PR_FACT_LEAD_MS
    );
  });

  it("every events read of a state read carries a constant lower time bound (finding bd8582d0)", async () => {
    h.seen.length = 0;
    const states = await readPullRequestStates(
      [{ repo: REPO, number: 285 }],
      reader,
      undefined,
      SINCE
    );
    expect(states.get(pullRequestKey({ repo: REPO, number: 285 }))?.state).toBe(
      "merged"
    );
    const reads = h.seen.filter((q) => /from "events"/.test(q));
    // Non-vacuity: the PR facts read and its follow-up.
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const q of reads) expect(q).toMatch(/"timestamp" >= \$/);
  });
});

describe("withPullRequestStates — the packet's PR work units", () => {
  const unit = (
    url: string | null,
    kind = "pull_request"
  ): PacketWorkUnitItem => ({
    key: null,
    label: url ?? "a branch",
    kind,
    noun: "Pull request",
    glyph: "⑂",
    url,
    state: "open",
  });
  const units = () => ({
    status: "ok" as const,
    total: 3,
    items: [
      unit(`https://github.com/${REPO}/pull/285`),
      unit(`https://github.com/${REPO}/pull/999`),
      unit(`https://github.com/${REPO}/tree/feat/x`, "branch"),
    ],
  });

  it("a PR with facts carries prState with its word; one without, and a branch, carry none", async () => {
    const out = await withPullRequestStates(units(), reader, undefined, SINCE);
    if (out.status !== "ok") throw new Error("section unavailable");
    expect(out.items[0]!.prState).toEqual({
      status: "ok",
      label: "Merged",
      state: "merged",
      liveOnPod: null,
      liveOnPodUnknown: "build_unstamped",
      checks: "failed",
      checksOn: HEAD.slice(0, 7),
      intoDefault: true,
      deployed: true,
      at: at(5),
    });
    expect(out.items[1]).not.toHaveProperty("prState");
    expect(out.items[2]).not.toHaveProperty("prState");
  });

  it("a FAILED read is 'unavailable' on each PR unit, never absent — and the units stay listed", async () => {
    await h.client!.exec(`alter table events rename to events_away;`);
    try {
      const out = await withPullRequestStates(
        units(),
        reader,
        undefined,
        SINCE
      );
      if (out.status !== "ok") throw new Error("section unavailable");
      expect(out.items).toHaveLength(3);
      expect(out.items[0]!.prState).toMatchObject({ status: "unavailable" });
      expect(out.items[1]!.prState).toMatchObject({ status: "unavailable" });
      // Not a PR: nothing was read for it, so nothing failed for it.
      expect(out.items[2]).not.toHaveProperty("prState");
    } finally {
      await h.client!.exec(`alter table events_away rename to events;`);
    }
  });
});

describe("liveOnPod — the build this pod runs, measured by the producer's newest snapshot", () => {
  // The founder's pod on 29 Nov 2026: build 0671cd7d; backend#1421 merged
  // (fce32aeb, an ancestor) before it; a later merge it does not contain.
  const BUILD = "0671cd7d168fa37a03bbd88c69786bfc60328204";
  const IN_BUILD = "fce32aeba81a0a9299a8bb532e17448c71661a4d";
  const NOT_YET = "9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a";
  const pod = { sha: BUILD, repo: "Synap-core/backend" };
  const asked = [
    { repo: REPO, number: 401 },
    { repo: REPO, number: 402 },
  ];
  const liveOf = (
    states: Map<string, { liveOnPod?: boolean | null }>,
    n: number
  ) => states.get(pullRequestKey({ repo: REPO, number: n }))?.liveOnPod;

  async function snapshot(
    agoMs: number,
    notLive: string[],
    over: { userId?: string; workspaceId?: string } = {}
  ) {
    const when = new Date(Date.now() - agoMs).toISOString();
    await q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id)
       values ($1, $2, $3, $4, 'repo', $5::jsonb, $6, $7)`,
      [
        randomUUID(),
        when,
        T.repoSnapshot,
        randomUUID(),
        JSON.stringify({
          repo: REPO,
          observedAt: when,
          visibility: "public",
          main: { sha: NOT_YET, health: "ok", source: "github-checks" },
          live: {
            kind: "pod",
            sha: BUILD,
            label: "pod antoinesrvt",
            behindBy: notLive.length,
            notLive,
          },
          prs: [],
          mergedToday: [],
        }),
        over.userId ?? OWNER,
        over.workspaceId ?? WS,
      ]
    );
  }

  beforeAll(async () => {
    await event(
      T.prMerged,
      30,
      prData(401, { sha: IN_BUILD, intoDefault: true })
    );
    await event(
      T.prMerged,
      31,
      prData(402, { sha: NOT_YET, intoDefault: true })
    );
    // The reader's newest snapshot: the build lacks only #402's merge.
    await snapshot(60_000, [NOT_YET.slice(0, 12)]);
    // A NEWER snapshot in a space the reader cannot see, saying the build
    // lacks both: a read that skips the reader's floor calls #401 not live.
    await snapshot(30_000, [IN_BUILD.slice(0, 12), NOT_YET.slice(0, 12)], {
      userId: STRANGER,
      workspaceId: WS_HIDDEN,
    });
  });

  it("a merge in the running build reads true; one the build lacks reads false", async () => {
    const states = await readPullRequestStates(asked, reader, db, {
      ...SINCE,
      runningBuild: pod,
    });
    expect(liveOf(states, 401)).toBe(true);
    expect(liveOf(states, 402)).toBe(false);
    // the rest of the state is untouched
    expect(states.get(pullRequestKey({ repo: REPO, number: 401 }))).toEqual({
      state: "merged",
      intoDefault: true,
      liveOnPod: true,
      at: at(30),
    });
  });

  it("an unknown build, or one the snapshot did not measure, reads null — never false", async () => {
    const unknown = await readPullRequestStates(asked, reader, db, {
      ...SINCE,
      runningBuild: { sha: null, repo: pod.repo },
    });
    expect(liveOf(unknown, 401)).toBeNull();
    expect(liveOf(unknown, 402)).toBeNull();
    const redeployed = await readPullRequestStates(asked, reader, db, {
      ...SINCE,
      runningBuild: { sha: "7".repeat(40), repo: pod.repo },
    });
    expect(liveOf(redeployed, 401)).toBeNull();
    expect(liveOf(redeployed, 402)).toBeNull();
    // no snapshot in the lookback (a clock two days on): not measured
    const later = await readPullRequestStates(asked, reader, db, {
      ...SINCE,
      runningBuild: pod,
      now: new Date(Date.now() + 2 * LIVE_BUILD_LOOKBACK_MS),
    });
    expect(liveOf(later, 401)).toBeNull();
  });

  it("an image that names no repo (built from source) reads the measure that saw its sha: the mark, not absent", async () => {
    const fromSource = await readPullRequestStates(asked, reader, db, {
      ...SINCE,
      runningBuild: { sha: BUILD, repo: null },
    });
    expect(liveOf(fromSource, 401)).toBe(true);
    expect(liveOf(fromSource, 402)).toBe(false);
    // no measure saw this sha: "not known", with why, on every merge
    const unseen = await readPullRequestStates(asked, reader, db, {
      ...SINCE,
      runningBuild: { sha: "6".repeat(40), repo: null },
    });
    const facts = unseen.get(pullRequestKey({ repo: REPO, number: 401 }));
    expect(facts).toMatchObject({
      liveOnPod: null,
      liveOnPodUnknown: "no_measure",
    });
    // the unknown build of the test above says why too
    const unstamped = await readPullRequestStates(asked, reader, db, {
      ...SINCE,
      runningBuild: { sha: null, repo: pod.repo },
    });
    expect(
      unstamped.get(pullRequestKey({ repo: REPO, number: 402 }))
    ).toMatchObject({ liveOnPod: null, liveOnPodUnknown: "build_unstamped" });
  });

  it("of a repo, the measure is its projection's newest pointer (repo_state) under the reader's floor; the log alone measures nothing", async () => {
    const RELAY = "Synap-core/relay-app";
    const RELAY_BUILD = "4".repeat(40);
    const RELAY_MERGE = "5".repeat(40);
    await event(T.prMerged, 40, {
      repo: RELAY,
      number: 501,
      url: `https://github.com/${RELAY}/pull/501`,
      sha: RELAY_MERGE,
      intoDefault: true,
    });
    const relaySnapshot = async (
      agoMs: number,
      notLive: string[],
      over: { userId?: string; workspaceId?: string } = {}
    ) => {
      const when = new Date(Date.now() - agoMs).toISOString();
      await q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id)
         values ($1, $2, $3, $4, 'repo', $5::jsonb, $6, $7)`,
        [
          randomUUID(),
          when,
          T.repoSnapshot,
          randomUUID(),
          JSON.stringify({
            repo: RELAY,
            observedAt: when,
            live: { kind: "pod", sha: RELAY_BUILD, notLive },
          }),
          over.userId ?? OWNER,
          over.workspaceId ?? WS,
        ]
      );
    };
    // An older measure says the build has the merge, the reader's newest says
    // it lacks it, and a newer one in a space the reader cannot see says it
    // has it again.
    await relaySnapshot(90_000, []);
    await relaySnapshot(45_000, [RELAY_MERGE.slice(0, 12)]);
    await relaySnapshot(20_000, [], {
      userId: STRANGER,
      workspaceId: WS_HIDDEN,
    });
    const key = pullRequestKey({ repo: RELAY, number: 501 });
    const read = () =>
      readPullRequestStates([{ repo: RELAY, number: 501 }], reader, db, {
        ...SINCE,
        runningBuild: { sha: RELAY_BUILD, repo: RELAY },
      });
    expect((await read()).get(key)?.liveOnPod).toBe(false);
    // The projection is the read: with the repo's pointers gone, the log
    // still holds all three snapshots, and the repo has no measure.
    await q(`delete from repo_state where repo = $1`, [RELAY.toLowerCase()]);
    expect((await read()).get(key)).toMatchObject({
      liveOnPod: null,
      liveOnPodUnknown: "no_measure",
    });
  });

  it("podRecorded: a newer snapshot the pod did not record does not hide an older one it did", async () => {
    const CLI = "Synap-core/synap-cli";
    const CLI_BUILD = "6".repeat(40);
    const CLI_MERGE = "7".repeat(40);
    await event(T.prMerged, 45, {
      repo: CLI,
      number: 601,
      url: `https://github.com/${CLI}/pull/601`,
      sha: CLI_MERGE,
      intoDefault: true,
      trust: "system",
    });
    const cliSnapshot = async (
      agoMs: number,
      notLive: string[],
      trust: string
    ) => {
      const when = new Date(Date.now() - agoMs).toISOString();
      await q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id)
         values ($1, $2, $3, $4, 'repo', $5::jsonb, $6, $7)`,
        [
          randomUUID(),
          when,
          T.repoSnapshot,
          randomUUID(),
          JSON.stringify({
            repo: CLI,
            observedAt: when,
            trust,
            live: { kind: "pod", sha: CLI_BUILD, notLive },
          }),
          OWNER,
          WS,
        ]
      );
    };
    await cliSnapshot(90_000, [], "system");
    // Keyed with no producer-key stamp: it may act, so it moves the repo's
    // pointer (0559), but the pod did not record it.
    await cliSnapshot(30_000, [CLI_MERGE.slice(0, 12)], "keyed");
    const key = pullRequestKey({ repo: CLI, number: 601 });
    const read = (podRecorded: boolean) =>
      readPullRequestStates([{ repo: CLI, number: 601 }], reader, db, {
        ...SINCE,
        podRecorded,
        runningBuild: { sha: CLI_BUILD, repo: CLI },
      });
    // Without the floor the newest snapshot answers; with it, the newest the
    // pod recorded.
    expect((await read(false)).get(key)?.liveOnPod).toBe(false);
    expect((await read(true)).get(key)?.liveOnPod).toBe(true);
  });

  it("the session's work units carry it, from the build this process runs (SYNAP_GIT_SHA / SYNAP_GIT_REPO)", async () => {
    vi.stubEnv("SYNAP_GIT_SHA", BUILD);
    vi.stubEnv("SYNAP_GIT_REPO", "Synap-core/backend");
    try {
      const out = await withPullRequestStates(
        {
          status: "ok",
          total: 2,
          items: [401, 402].map((n): PacketWorkUnitItem => ({
            key: null,
            label: `#${n}`,
            kind: "pull_request",
            noun: "Pull request",
            glyph: "⑂",
            url: `https://github.com/${REPO}/pull/${n}`,
            state: "open",
          })),
        },
        reader,
        undefined,
        SINCE
      );
      if (out.status !== "ok") throw new Error("section unavailable");
      expect(out.items[0]!.prState).toMatchObject({
        status: "ok",
        state: "merged",
        liveOnPod: true,
      });
      expect(out.items[1]!.prState).toMatchObject({ liveOnPod: false });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
