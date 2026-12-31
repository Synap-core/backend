/**
 * The status read and the rollups (status-flow W0b) on real SQL (PGlite):
 *
 *   - `readStatusOf`: an entity's status, words, category and tone; since =
 *     its last transition, else its creation, said as NOT measured; stuck
 *     only past its step's `stuckAfterDays`; a goal's and a session's since
 *     from their own transitions; a session's owed slot is what it waits on;
 *     an id the caller cannot see, or that is not a uuid, is `unknown`;
 *   - a step that DECLARES a wait (`waits`) is what its thing waits on, its
 *     `refFrom` thing named only when the reader may read it; `include:
 *     ["moves"]` lists the moves its step offers, and nothing else does;
 *   - `readGoalRollups`: a goal's sessions per category, its moves this
 *     week, what it waits on;
 *   - `readScopeRollup`: a space's things per category, its stuck things
 *     (named), its work, its moves; another person's project is `null`;
 *   - `withGoalRollups`: a failed rollup read is `unavailable`, never zeros;
 *   - goal rollups follow `serves`: a session filed in AND serving a goal
 *     counts once there, a serving session counts, a sub-goal is a child;
 *   - a thing's `roles` (only those the reader may see) and its `account`
 *     line (the account it works at, when the reader may read it);
 *   - `include`: `history` (THE timeline, kept to status events; a hidden
 *     role's move left out; a session's stage ledger merged in by time; the
 *     wait episodes merged in by when each opened, a hidden role's left out,
 *     a failed episode read making the history unavailable), `links` (`serves` both ways, a hidden end left
 *     out), `rollup` (a goal's tree: each session and goal once, a loop cut
 *     and named, stuck and waits per kind), `signals` (only open episodes).
 *
 * Only `getEffectiveLifecycle` is stubbed (its own suites prove it).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  // `include: ["history"]`: THE wait episode reader fails while this is set.
  failEpisodes: false,
}));
const DEAL = "11111111-1111-4111-8111-111111111111";
const LEAD = "44444444-4444-4444-8444-444444444444";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    getDb: async () => holder.db,
    readWaitEpisodes: (...args: unknown[]) =>
      holder.failEpisodes
        ? Promise.reject(new Error("the episode read failed"))
        : (actual.readWaitEpisodes as (...a: unknown[]) => unknown)(...args),
    ProfileResolutionService: class extends (actual.ProfileResolutionService as new (
      db: unknown
    ) => object) {
      async getEffectiveLifecycle(profileId: string) {
        if (profileId === LEAD) {
          return {
            propertySlug: "leadStage",
            options: [
              { key: "new", category: "open" },
              { key: "talking", category: "active", label: "In talks" },
              { key: "parked", category: "paused" },
            ],
            unclassified: [],
          };
        }
        if (profileId !== DEAL) return null;
        return {
          propertySlug: "stage",
          options: [
            { key: "draft", category: "open" },
            {
              key: "negotiating",
              category: "active",
              label: "In talks",
              stuckAfterDays: 3,
            },
            {
              key: "sent",
              category: "active",
              label: "Proposal sent",
              waits: {
                on: "person",
                waitKind: "their_reply",
                refFrom: "contactId",
              },
            },
            { key: "won", category: "done" },
            // A pause that declares a wait of its own: its hold names it first.
            { key: "on_hold", category: "paused", waits: { on: "date" } },
            { key: "lost", category: "lost", humanOnly: true },
          ],
          unclassified: [],
        };
      }
    },
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL, is, sql as drizzleSql } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { readStatusOf, type StatusOf } from "../status-read.js";
import { lastTransitionAt, movedWithinDaysSql } from "../status-facts.js";
import { installEventProjections } from "@synap/database/testing/event-projections";
import { LIFECYCLE_CATEGORY_TONE } from "@synap-core/types/lifecycle";
import {
  STATUS_HISTORY_EVENT_KINDS,
  resolveStatusTone,
} from "@synap-core/types/units";
import { closesDependencyCycle } from "../../links/dependency-links.js";
import { resolveWaitingOnReasonLabel } from "@synap-core/types/vocabulary";
import { listOpenGoalTracks } from "../../discover/open-goals.js";
import {
  readGoalRollups,
  readScopeRollup,
  withGoalRollups,
} from "../status-rollup.js";

const ME = "user-me";
const OTHER = "user-other";
const W = randomUUID();
const P = randomUUID();
const P_THEIRS = randomUUID();
const G = randomUUID();
const S_ACTIVE = randomUUID();
const S_CLOSED = randomUUID();
const E_STUCK = randomUUID();
const E_MOVED = randomUUID();
const E_THEIRS = randomUUID();
const E_PLAIN = randomUUID();
const G_QUIET = randomUUID();
const G_THEIRS = randomUUID();
const S_THEIRS = randomUUID();
const NOTE = "33333333-3333-4333-8333-333333333333";
const PERSON = randomUUID();
// Two deals in a step that waits on their contact: mine, and another
// person's contact I may not read. Pod-personal, so no space counts them.
const E_SENT = randomUUID();
const E_SENT_HIDDEN = randomUUID();
const C_MINE = randomUUID();
const C_THEIRS = randomUUID();
// A deal paused on a hold, in a pause that declares a wait of its own.
const E_HELD = randomUUID();

let client: PGlite;
const q = (sql: string, params: unknown[] = []) => client.query(sql, params);

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${columns.join(", ")});`;
}

const ago = (days: number) => `now() - interval '${days} days'`;

async function transition(
  subjectType: string,
  subjectId: string,
  type: string,
  daysAgo: number,
  data: Record<string, unknown> = {}
) {
  await q(
    `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, timestamp)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7, ${ago(daysAgo)})`,
    [randomUUID(), type, subjectId, subjectType, JSON.stringify(data), ME, W]
  );
}

beforeAll(async () => {
  client = new PGlite();
  // Every table of the schema: the reads under test join widely, and a
  // hand-kept list is the one that falls behind.
  const tables = (Object.values(schema) as unknown[]).filter(
    (t): t is PgTable => is(t, PgTable)
  );
  expect(tables.length).toBeGreaterThan(50);
  for (const t of tables) await client.exec(ddlFor(t));
  // The event projections, as on a pod: `lastTransitionAt` reads
  // `subject_entered_status` (0556), kept by its trigger on `events`.
  await installEventProjections((sql) => client.exec(sql));
  holder.db = drizzle(client, { schema });

  await q(
    `insert into workspaces (id, owner_id, name, workspace_type) values ($1, $2, 'Sales', 'personal')`,
    [W, ME]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), W, ME]
  );
  for (const [id, owner] of [
    [P, ME],
    [P_THEIRS, OTHER],
  ]) {
    await q(
      `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
       values ($1, $2, null, 'Project', 'active', now(), now())`,
      [id, owner]
    );
  }
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, created_at, updated_at)
     values ($1, $2, $3, 'Ship the CRM', '{}'::jsonb, '1', 'active', '[]'::jsonb, ${ago(20)}, now())`,
    [G, P, ME]
  );
  for (const [id, project, owner] of [
    [G_QUIET, P, ME],
    [G_THEIRS, P_THEIRS, OTHER],
  ]) {
    await q(
      `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, created_at, updated_at)
       values ($1, $2, $3, 'Goal', '{}'::jsonb, '1', 'active', '[]'::jsonb, now(), now())`,
      [id, project, owner]
    );
  }
  const owed = [
    {
      key: "pick",
      label: "Which plan",
      kind: "decision",
      owner: "human",
      status: "pending",
      blockedReason: "decision",
      owedSince: new Date().toISOString(),
    },
  ];
  for (const [id, status, outputs, owner] of [
    [S_ACTIVE, "active", owed, ME],
    [S_CLOSED, "closed", [], ME],
    [S_THEIRS, "active", [], OTHER],
  ] as const) {
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, goal, status, origin, expected_outputs, metadata, started_at, closed_at, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'Do it', $6, 'agent', $7::jsonb, '{}'::jsonb, ${ago(5)}, $8, now(), now())`,
      [
        id,
        owner,
        W,
        P,
        G,
        status,
        JSON.stringify(outputs),
        status === "closed" ? new Date() : null,
      ]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, 'deal', 'Deal', 'kind', 'workspace')`,
    [DEAL]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
    [DEAL, randomUUID()]
  );
  // Another person's session, in their own project.
  await q(
    `update focus_sessions set track_id = null, project_id = $1 where id = $2`,
    [P_THEIRS, S_THEIRS]
  );
  // A kind with no declared lifecycle: its status has no category.
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, title, status, properties, created_at, updated_at)
     values ($1, $2, $3, $4, 'A note', 'draft', '{}'::jsonb, now(), now())`,
    [E_PLAIN, ME, W, NOTE]
  );
  for (const [id, owner, created] of [
    [E_STUCK, ME, 10],
    [E_MOVED, ME, 10],
    [E_THEIRS, OTHER, 10],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, title, status, status_category, properties, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'negotiating', 'active', '{}'::jsonb, ${ago(created)}, now())`,
      [id, owner, owner === ME ? W : null, DEAL, `Deal ${id.slice(0, 4)}`]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, 'person', 'Person', 'kind', 'workspace')`,
    [PERSON]
  );
  for (const [id, owner, title] of [
    [C_MINE, ME, "Ada Lovelace"],
    [C_THEIRS, OTHER, "Their secret client"],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, title, properties, created_at, updated_at)
       values ($1, $2, null, $3, $4, '{}'::jsonb, now(), now())`,
      [id, owner, PERSON, title]
    );
  }
  for (const [id, contact] of [
    [E_SENT, C_MINE],
    [E_SENT_HIDDEN, C_THEIRS],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, title, status, status_category, properties, created_at, updated_at)
       values ($1, $2, null, $3, 'A deal', 'sent', 'active', $4::jsonb, now(), now())`,
      [id, ME, DEAL, JSON.stringify({ stage: "sent", contactId: contact })]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, title, status, status_category, properties, created_at, updated_at)
     values ($1, $2, null, $3, 'A held deal', 'on_hold', 'paused', '{}'::jsonb, now(), now())`,
    [E_HELD, ME, DEAL]
  );
  const heldSince = new Date().toISOString();
  await q(
    `insert into lifecycle_transition_outbox (transition_id, transition, created_at) values ($1, $2::jsonb, now())`,
    [
      randomUUID(),
      JSON.stringify({
        transitionId: randomUUID(),
        subjectType: "entity",
        subjectId: E_HELD,
        to: "on_hold",
        category: "paused",
        userId: ME,
        workspaceId: null,
        recordedAt: heldSince,
        hold: { on: "external", resumeTo: "sent", since: heldSince },
      }),
    ]
  );
  // E_MOVED entered `negotiating` a day ago; E_STUCK never moved.
  await transition("entity", E_MOVED, "entity.transition.completed", 1, {
    role: null,
    category: "active",
  });
  await transition("track", G, "track.transition.completed", 2, {
    trackId: G,
    projectId: P,
  });
  await transition(
    "focus_session",
    S_CLOSED,
    "focus_session.transition.completed",
    1,
    { trackId: G, projectId: P }
  );
  // Outside the 7-day window: not "moved".
  await transition(
    "focus_session",
    S_ACTIVE,
    "focus_session.transition.completed",
    30,
    { trackId: G, projectId: P }
  );
});

describe("readStatusOf", () => {
  it("says where each id stands, and `unknown` for what the caller cannot see", async () => {
    const out = await readStatusOf(ME, [
      E_STUCK,
      E_MOVED,
      G,
      S_ACTIVE,
      E_THEIRS,
      G_THEIRS,
      S_THEIRS,
      E_PLAIN,
      randomUUID(),
      "not-an-id",
    ]);
    const by = new Map(out.map((a) => [a.id, a]));

    expect(by.get(E_STUCK)).toMatchObject({
      type: "entity",
      status: "negotiating",
      label: "In talks",
      category: "active",
      sinceMeasured: false,
      stuck: { afterDays: 3, forDays: 10 },
    });
    const moved = by.get(E_MOVED);
    expect(moved).toMatchObject({ type: "entity", sinceMeasured: true });
    expect(moved).not.toHaveProperty("stuck");

    expect(by.get(G)).toMatchObject({
      type: "goal",
      status: "active",
      category: "active",
      sinceMeasured: true,
    });
    expect(by.get(S_ACTIVE)).toMatchObject({
      type: "session",
      category: "active",
      sinceMeasured: true,
      waitingOn: [{ reason: "input", count: 1 }],
    });

    expect(by.get(E_PLAIN)).toMatchObject({
      type: "entity",
      status: "draft",
      category: null,
    });
    // Another person's thing, goal and session read as not there at all.
    for (const id of [E_THEIRS, G_THEIRS, S_THEIRS]) {
      expect(by.get(id)).toEqual({ id, type: "unknown" });
    }
    expect(by.get("not-an-id")).toEqual({ id: "not-an-id", type: "unknown" });
    expect(out).toHaveLength(10);
  });
});

describe("readStatusOf: a step that waits, its tone, its moves", () => {
  it("a step's declared wait is what the thing waits on, its contact named", async () => {
    const [sent] = await readStatusOf(ME, [E_SENT]);
    expect(sent).toMatchObject({
      type: "entity",
      status: "sent",
      label: "Proposal sent",
      category: "active",
      tone: LIFECYCLE_CATEGORY_TONE.active,
      waitingOn: [
        {
          reason: "input",
          count: 1,
          refs: [
            {
              kind: "person",
              id: C_MINE,
              label: "Ada Lovelace",
              waitKind: "their_reply",
            },
          ],
        },
      ],
    });
    // No include: no moves.
    expect(sent).not.toHaveProperty("moves");
  });

  it("a contact the reader may not read is counted, never named", async () => {
    const [hidden] = await readStatusOf(ME, [E_SENT_HIDDEN]);
    expect(hidden).toMatchObject({
      type: "entity",
      waitingOn: [
        {
          reason: "input",
          count: 1,
          refs: [
            {
              kind: "thing",
              label: resolveWaitingOnReasonLabel("input"),
              waitKind: "their_reply",
            },
          ],
        },
      ],
    });
    const said = JSON.stringify(hidden);
    expect(said).not.toContain(C_THEIRS);
    expect(said).not.toContain("Their secret client");
  });

  it("a thing held in a pause waits on its hold, not on the step's own wait", async () => {
    const [held] = await readStatusOf(ME, [E_HELD]);
    expect(held).toMatchObject({
      category: "paused",
      tone: LIFECYCLE_CATEGORY_TONE.paused,
      hold: { on: "external" },
      waitingOn: [{ reason: "external", count: 1 }],
    });
  });

  it("every answer carries its tone: the option's, else the status word's", async () => {
    const out = await readStatusOf(ME, [E_STUCK, E_PLAIN, G, S_ACTIVE]);
    const by = new Map(out.map((a) => [a.id, a]));
    expect(by.get(E_STUCK)).toMatchObject({
      tone: LIFECYCLE_CATEGORY_TONE.active,
    });
    expect(by.get(E_PLAIN)).toMatchObject({ tone: resolveStatusTone("draft") });
    expect(by.get(G)).toMatchObject({ tone: resolveStatusTone("active") });
    expect(by.get(S_ACTIVE)).toMatchObject({
      tone: resolveStatusTone("active"),
    });
  });

  it('include: ["moves"] lists the moves its step offers, a pause needing a hold', async () => {
    const out = await readStatusOf(ME, [E_SENT, E_PLAIN, G], {
      include: ["moves"],
    });
    const by = new Map(out.map((a) => [a.id, a]));
    const sent = by.get(E_SENT);
    expect(sent && "moves" in sent ? sent.moves : null).toEqual([
      {
        to: "draft",
        label: expect.any(String),
        humanOnly: false,
        needsHold: false,
      },
      {
        to: "negotiating",
        label: "In talks",
        humanOnly: false,
        needsHold: false,
      },
      {
        to: "won",
        label: expect.any(String),
        humanOnly: false,
        needsHold: false,
      },
      {
        to: "on_hold",
        label: expect.any(String),
        humanOnly: false,
        needsHold: true,
      },
      {
        to: "lost",
        label: expect.any(String),
        humanOnly: true,
        needsHold: false,
      },
    ]);
    // No declared lifecycle (a note), or not a thing (a goal): no moves.
    expect(by.get(E_PLAIN)).not.toHaveProperty("moves");
    expect(by.get(G)).not.toHaveProperty("moves");
  });
});

describe("rollups", () => {
  it("a goal: its sessions per category, its moves this week, what it waits on", async () => {
    const tracks = await listOpenGoalTracks({ userId: ME, limit: 20 });
    // The caller's own goals come first; another person's are not seen.
    expect(tracks.map((t) => t.id).sort()).toEqual([G, G_QUIET].sort());
    const rollups = await readGoalRollups(ME, tracks);
    const rollup = rollups.get(G);
    expect(rollup).toMatchObject({
      sinceMeasured: true,
      work: { active: 1, done: 1 },
      // The goal's own move and its closed session's; the 30-day-old one is out.
      moved: 2,
    });
    expect(rollup?.waitingOn).toContainEqual(
      expect.objectContaining({ reason: "input", count: 1 })
    );
    // A quiet goal costs one line: nothing empty is sent.
    expect(rollups.get(G_QUIET)).toEqual({
      since: expect.any(String),
      sinceMeasured: false,
    });
  });

  it("a space: things per category, the stuck ones named, its work and moves", async () => {
    const r = await readScopeRollup({ userId: ME, workspaceId: W });
    expect(r).toMatchObject({
      lens: "workspace",
      id: W,
      things: { active: 2 },
      // S_THEIRS (another person's session in this space) is not counted.
      work: { active: 1, done: 1 },
      // E_MOVED and S_CLOSED; the goal moves in no space.
      moved: 2,
      stuck: {
        count: 1,
        items: [{ id: E_STUCK, kind: "deal", status: "negotiating" }],
      },
    });
    expect(r?.waitingOn).toContainEqual(
      expect.objectContaining({ reason: "input", count: 1 })
    );
  });

  it("a project: its work, its goals' and sessions' moves, what waits", async () => {
    const r = await readScopeRollup({ userId: ME, projectId: P });
    expect(r).toMatchObject({
      lens: "project",
      id: P,
      work: { active: 1, done: 1 },
      // The goal's move and S_CLOSED's; no thing is filed into the project.
      moved: 2,
      stuck: { count: 0, items: [] },
    });
    expect(r?.waitingOn).toContainEqual(
      expect.objectContaining({ reason: "input", count: 1 })
    );
  });

  it("another person's project is null, never a rollup of zeros", async () => {
    expect(
      await readScopeRollup({ userId: ME, projectId: P_THEIRS })
    ).toBeNull();
  });

  it("a FAILED rollup read is unavailable on each goal, never zeros", async () => {
    const goals = {
      count: 1,
      countIsLowerBound: false,
      lens: "pod" as const,
      items: [
        {
          id: G,
          projectId: P,
          name: "Ship the CRM",
          status: "active",
          endState: null,
          criteria: 0,
        },
      ],
      howTo: "file work into it",
      tracks: (await listOpenGoalTracks({ userId: ME, limit: 20 })).filter(
        (t) => t.id === G
      ),
    };
    await client.exec(`alter table focus_sessions rename to fs_gone`);
    try {
      const out = await withGoalRollups(ME, goals);
      expect(out).toMatchObject({
        items: [{ id: G, rollup: { status: "unavailable" } }],
      });
    } finally {
      await client.exec(`alter table fs_gone rename to focus_sessions`);
    }
  });
});

describe("goal rollups follow `serves`", () => {
  const G_PARENT = randomUUID();
  const G_CHILD = randomUUID();
  const S_BOTH = randomUUID(); // filed in G_PARENT AND serving it
  const S_SERVING = randomUUID(); // filed in G_CHILD, serving G_PARENT

  async function serves(fromType: string, fromId: string, toId: string) {
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at)
       values ($1, null, $2, $3, 'track', $4, 'serves', '{}'::jsonb, $5, now())`,
      [randomUUID(), fromType, fromId, toId, ME]
    );
  }

  beforeAll(async () => {
    for (const [id, name] of [
      [G_PARENT, "Launch"],
      [G_CHILD, "Pricing page"],
    ]) {
      await q(
        `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, created_at, updated_at)
         values ($1, $2, $3, $4, '{}'::jsonb, '1', 'active', '[]'::jsonb, now(), now())`,
        [id, P, ME, name]
      );
    }
    for (const [id, goal] of [
      [S_BOTH, G_PARENT],
      [S_SERVING, G_CHILD],
    ]) {
      await q(
        `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, goal, status, origin, expected_outputs, metadata, started_at, created_at, updated_at)
         values ($1, $2, $3, $4, $5, 'Do it', 'active', 'agent', '[]'::jsonb, '{}'::jsonb, now(), now(), now())`,
        [id, ME, W, P, goal]
      );
    }
    await serves("session", S_BOTH, G_PARENT);
    await serves("session", S_SERVING, G_PARENT);
    await serves("track", G_CHILD, G_PARENT);
    // One move of S_BOTH: reached through BOTH its filing and its edge.
    await transition(
      "focus_session",
      S_BOTH,
      "focus_session.transition.completed",
      1,
      { trackId: G_PARENT, projectId: P }
    );
  });

  it("a session filed in AND serving a goal counts once; a serving one counts; a sub-goal is a child", async () => {
    const tracks = (await listOpenGoalTracks({ userId: ME, limit: 50 })).filter(
      (t) => t.id === G_PARENT || t.id === G_CHILD
    );
    expect(tracks).toHaveLength(2);
    const rollups = await readGoalRollups(ME, tracks);

    expect(rollups.get(G_PARENT)).toMatchObject({
      // S_BOTH once (not twice), plus S_SERVING, which is filed elsewhere.
      work: { active: 2 },
      // S_BOTH's one move, counted once.
      moved: 1,
      children: [G_CHILD],
    });
    // The sub-goal keeps its own filed session, and has no children.
    const child = rollups.get(G_CHILD);
    expect(child).toMatchObject({ work: { active: 1 } });
    expect(child).not.toHaveProperty("children");
    expect(child).not.toHaveProperty("moved");
  });
});

/** The one answer for `id`, as a status (fails on `unknown`). */
async function statusOf(
  id: string,
  include?: Parameters<typeof readStatusOf>[2]
): Promise<StatusOf> {
  const [a] = await readStatusOf(ME, [id], include);
  if (!a || a.type === "unknown") throw new Error(`${id} read as unknown`);
  return a as StatusOf;
}

async function outbox(t: Record<string, unknown>) {
  const at = new Date().toISOString();
  await q(
    `insert into lifecycle_transition_outbox (transition_id, transition, created_at) values ($1, $2::jsonb, now())`,
    [
      (t.transitionId as string | undefined) ?? randomUUID(),
      JSON.stringify({
        transitionId: randomUUID(),
        userId: ME,
        workspaceId: null,
        actorKind: "human",
        recordedAt: at,
        occurredAt: at,
        ...t,
      }),
    ]
  );
}

describe("a thing's roles and its account line", () => {
  const E_ROLE = randomUUID();
  const F_LEAD = randomUUID();
  const F_HIDDEN = randomUUID();
  const SECRET = randomUUID();
  const COMPANY = randomUUID();
  const E_PERSON = randomUUID();
  const E_PERSON_2 = randomUUID();
  const E_ACME = randomUUID();
  const E_THEIR_CO = randomUUID();
  const E_PERSON_3 = randomUUID();
  const F_ACME_LEAD = randomUUID();

  beforeAll(async () => {
    for (const [id, slug, name] of [
      [LEAD, "lead", "Lead"],
      [SECRET, "secret-role", "Secret role"],
    ]) {
      await q(
        `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, $2, $3, 'role', 'workspace')`,
        [id, slug, name]
      );
    }
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, 'company', 'Company', 'kind', 'workspace')`,
      [COMPANY]
    );
    for (const [id, owner, ws, profile, title] of [
      [E_ROLE, ME, W, PERSON, "Grace Hopper"],
      [E_PERSON, ME, W, PERSON, "Ada"],
      [E_PERSON_2, ME, W, PERSON, "Linus"],
      [E_PERSON_3, ME, W, PERSON, "Margaret"],
      [E_ACME, ME, W, COMPANY, "Acme"],
      [E_THEIR_CO, OTHER, null, COMPANY, "Their company"],
    ] as const) {
      await q(
        `insert into entities (id, user_id, workspace_id, profile_id, title, properties, created_at, updated_at)
         values ($1, $2, $3, $4, $5, '{}'::jsonb, now(), now())`,
        [id, owner, ws, profile, title]
      );
    }
    // A role in my space, and another person's pod-wide one I may not see.
    for (const [id, entity, profile, owner, ws, status, cat] of [
      [F_LEAD, E_ROLE, LEAD, ME, W, "talking", "active"],
      [F_HIDDEN, E_ROLE, SECRET, OTHER, null, "x", "active"],
      [F_ACME_LEAD, E_ACME, LEAD, ME, W, "new", "open"],
    ] as const) {
      await q(
        `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
        [id, entity, profile, owner, ws, status, cat]
      );
    }
    for (const [from, to, ago] of [
      [E_PERSON, E_ACME, "0"],
      [E_PERSON_2, E_THEIR_CO, "0"],
      // Margaret: an older account I may read, a newer one I may not.
      [E_PERSON_3, E_ACME, "2 days"],
      [E_PERSON_3, E_THEIR_CO, "1 day"],
    ] as const) {
      await q(
        `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, created_at)
         values ($1, $2, $3, $4, $5, 'works_at', now() - $6::interval)`,
        [randomUUID(), ME, W, from, to, ago]
      );
    }
    // The visible role's move and the hidden one's, on the thing's log.
    await outbox({
      subjectType: "entity",
      subjectId: E_ROLE,
      facetId: F_LEAD,
      role: "lead",
      from: "new",
      to: "talking",
      category: "active",
    });
    await outbox({
      subjectType: "entity",
      subjectId: E_ROLE,
      facetId: F_HIDDEN,
      role: "secret-role",
      to: "x",
      category: "active",
    });
  });

  it("lists the roles the reader may see, each with its own status", async () => {
    const a = await statusOf(E_ROLE);
    expect(a.roles).toEqual([
      {
        facetId: F_LEAD,
        role: "lead",
        roleName: "Lead",
        status: "talking",
        label: "In talks",
        category: "active",
        tone: LIFECYCLE_CATEGORY_TONE.active,
      },
    ]);
    expect(JSON.stringify(a)).not.toContain(F_HIDDEN);
    expect(a).not.toHaveProperty("account");
  });

  it("carries the account it works at, with the account's roles", async () => {
    const a = await statusOf(E_PERSON);
    expect(a.roles).toEqual([]);
    expect(a.account).toMatchObject({
      id: E_ACME,
      name: "Acme",
      status: null,
      category: null,
      roles: [
        { facetId: F_ACME_LEAD, role: "lead", status: "new", category: "open" },
      ],
      link: expect.any(String),
    });
  });

  it("an account the reader may not read is no line at all", async () => {
    const a = await statusOf(E_PERSON_2);
    expect(a).not.toHaveProperty("account");
    expect(JSON.stringify(a)).not.toContain(E_THEIR_CO);
  });

  it("the newest account the reader may read stands; a newer hidden one is skipped", async () => {
    const a = await statusOf(E_PERSON_3);
    expect(a.account).toMatchObject({ id: E_ACME, name: "Acme" });
    expect(JSON.stringify(a)).not.toContain(E_THEIR_CO);
  });

  it('include: ["history"] is the timeline kept to status moves, a hidden role left out', async () => {
    const plain = await statusOf(E_ROLE);
    expect(plain).not.toHaveProperty("history");
    const a = await statusOf(E_ROLE, { include: ["history"] });
    expect(a.history).toMatchObject({
      truncated: false,
      events: [
        {
          kind: "status_moved",
          from: "new",
          to: "talking",
          role: "lead",
        },
      ],
    });
    expect(JSON.stringify(a.history)).not.toContain("secret-role");

    // A thing's own pause, with its hold.
    const held = await statusOf(E_HELD, { include: ["history"] });
    expect(held.history).toMatchObject({
      events: [
        { kind: "status_moved", to: "on_hold", hold: { on: "external" } },
      ],
    });
  });

  it("a goal's and a session's history keep only their status events", async () => {
    await outbox({
      subjectType: "focus_session",
      subjectId: S_ACTIVE,
      from: "forming",
      to: "active",
      category: "active",
    });
    const [goal, session] = await readStatusOf(ME, [G, S_ACTIVE], {
      include: ["history"],
    });
    for (const a of [goal, session]) {
      const events = (a as StatusOf).history as {
        events: Array<{ kind: string }>;
      };
      expect(events.events.length).toBeGreaterThan(0);
      for (const e of events.events) {
        expect(STATUS_HISTORY_EVENT_KINDS as readonly string[]).toContain(
          e.kind
        );
      }
    }
    expect((session as StatusOf).history).toMatchObject({
      events: [{ kind: "status_moved", from: "forming", to: "active" }],
    });
  });
});

describe('include: ["history"] — a session\'s stage ledger (0382)', () => {
  const S_STAGED = randomUUID();
  const AGENT = "user-agent";
  const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
  const DRAFT_AT = daysAgo(3).toISOString();
  const MOVED_AT = daysAgo(2).toISOString();
  const REVIEW_AT = daysAgo(1).toISOString();

  beforeAll(async () => {
    const ledger = [
      {
        stageKey: "draft",
        fromStage: null,
        enteredAt: DRAFT_AT,
        actor: ME,
        userId: ME,
        via: "advance",
      },
      {
        stageKey: "review",
        fromStage: "draft",
        enteredAt: REVIEW_AT,
        actor: AGENT,
        userId: ME,
        via: "approval",
      },
    ];
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, goal, status, origin, expected_outputs, metadata, current_stage, stage_history, started_at, created_at, updated_at)
       values ($1, $2, $3, $4, 'Ship it', 'active', 'agent', '[]'::jsonb, '{}'::jsonb, 'review', $5::jsonb, ${ago(4)}, now(), now())`,
      [S_STAGED, ME, W, P, JSON.stringify(ledger)]
    );
    // A status move between its two stages: the merge is by time.
    await outbox({
      subjectType: "focus_session",
      subjectId: S_STAGED,
      from: "forming",
      to: "active",
      category: "active",
      occurredAt: MOVED_AT,
      recordedAt: MOVED_AT,
    });
    // Another person's session with a ledger: the read floor hides it all.
    await q(
      `update focus_sessions set stage_history = $1::jsonb where id = $2`,
      [
        JSON.stringify([
          {
            stageKey: "their-secret-stage",
            fromStage: null,
            enteredAt: REVIEW_AT,
            actor: OTHER,
            userId: OTHER,
            via: "advance",
          },
        ]),
        S_THEIRS,
      ]
    );
  });

  it("carries each stage entered, in time order with its status moves", async () => {
    const a = await statusOf(S_STAGED, { include: ["history"] });
    expect(a.history).toMatchObject({
      truncated: false,
      events: [
        {
          kind: "stage_entered",
          // The id every ledger reader gives this entry (the timeline's and
          // the change feed's `stage_moved` too).
          id: `stage:${S_STAGED}:${REVIEW_AT}:review`,
          at: REVIEW_AT,
          stageKey: "review",
          fromStage: "draft",
          via: "approval",
          actor: { kind: "agent", id: AGENT },
          refs: { sessionId: S_STAGED },
        },
        { kind: "status_moved", from: "forming", to: "active" },
        {
          kind: "stage_entered",
          at: DRAFT_AT,
          stageKey: "draft",
          fromStage: null,
          via: "advance",
          actor: { kind: "human", id: ME, isViewer: true },
          refs: { sessionId: S_STAGED },
        },
      ],
    });
    for (const e of (a.history as { events: Array<{ kind: string }> }).events) {
      expect(STATUS_HISTORY_EVENT_KINDS as readonly string[]).toContain(e.kind);
    }
    // Asked without history, the ledger is not carried.
    expect(await statusOf(S_STAGED)).not.toHaveProperty("history");
  });

  it("the timeline sources history never keeps are not read: their failure leaves it readable", async () => {
    // Runners, room posts, dev facts and decisions never reach the history
    // (`STATUS_HISTORY_TIMELINE_WITHHELD`); a fault only they meet must not
    // make it unavailable.
    await client.exec(
      `alter table session_runners rename to session_runners_away;
       alter table messages rename column message_category to message_category_away`
    );
    try {
      const a = await statusOf(S_STAGED, { include: ["history"] });
      expect(a.history).toMatchObject({
        events: expect.arrayContaining([
          expect.objectContaining({ kind: "status_moved" }),
        ]),
      });
    } finally {
      await client.exec(
        `alter table session_runners_away rename to session_runners;
         alter table messages rename column message_category_away to message_category`
      );
    }
  });

  it("a thing without a ledger is unchanged; a hidden session's stays hidden", async () => {
    const held = await statusOf(E_HELD, { include: ["history"] });
    const events = (held.history as { events: Array<{ kind: string }> }).events;
    expect(events.map((e) => e.kind)).toEqual(["status_moved"]);

    const [theirs] = await readStatusOf(ME, [S_THEIRS], {
      include: ["history"],
    });
    expect(theirs).toMatchObject({ type: "unknown" });
    expect(JSON.stringify(theirs)).not.toContain("their-secret-stage");
  });
});

describe('include: ["links"] — the serves edges, both ways', () => {
  const G_TOP = randomUUID();
  const G_SUB = randomUUID();
  const S_WORK = randomUUID();

  beforeAll(async () => {
    for (const [id, name] of [
      [G_TOP, "Grow"],
      [G_SUB, "Pricing"],
    ]) {
      await q(
        `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, created_at, updated_at)
         values ($1, $2, $3, $4, '{}'::jsonb, '1', 'active', '[]'::jsonb, now(), now())`,
        [id, P, ME, name]
      );
    }
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, title, goal, status, origin, expected_outputs, metadata, started_at, created_at, updated_at)
       values ($1, $2, $3, $4, 'Write the page', 'Do it', 'active', 'agent', '[]'::jsonb, '{}'::jsonb, now(), now(), now())`,
      [S_WORK, ME, W, P]
    );
    for (const [fromType, fromId, metadata] of [
      ["track", G_SUB, {}],
      ["session", S_WORK, { criterionKey: "page-live" }],
      // Another person's session serving my goal: never named.
      ["session", S_THEIRS, {}],
    ] as const) {
      await q(
        `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at)
         values ($1, null, $2, $3, 'track', $4, 'serves', $5::jsonb, $6, now())`,
        [randomUUID(), fromType, fromId, G_TOP, JSON.stringify(metadata), ME]
      );
    }
  });

  it("a goal lists what serves it, a hidden end left out; a session what it serves", async () => {
    const [top, work] = await readStatusOf(ME, [G_TOP, S_WORK], {
      include: ["links"],
    });
    const links = (top as StatusOf).links as {
      serves: unknown[];
      servedBy: Array<{ id: string }>;
    };
    expect(links.serves).toEqual([]);
    expect(links.servedBy).toHaveLength(2);
    expect(links.servedBy).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "goal",
          id: G_SUB,
          name: "Pricing",
          category: "active",
        }),
        expect.objectContaining({
          type: "session",
          id: S_WORK,
          name: "Write the page",
          criterionKey: "page-live",
        }),
      ])
    );
    expect(JSON.stringify(links)).not.toContain(S_THEIRS);
    expect((work as StatusOf).links).toEqual({
      serves: [
        expect.objectContaining({
          type: "goal",
          id: G_TOP,
          criterionKey: "page-live",
        }),
      ],
      servedBy: [],
    });
    // Without the include: no links.
    expect(await statusOf(G_TOP)).not.toHaveProperty("links");
  });
});

describe('include: ["rollup"] — a goal\'s tree down serves', () => {
  const ROOT = randomUUID();
  const A = randomUUID();
  const B = randomUUID();
  const S_R = randomUUID();
  const S_A = randomUUID(); // filed in A AND serving ROOT: once
  const S_B_STALE = randomUUID();
  const S_B_DONE = randomUUID();
  const LOOP_1 = randomUUID();
  const LOOP_2 = randomUUID();
  const S_L1 = randomUUID();
  const S_L2 = randomUUID();

  async function goal(id: string, name: string) {
    await q(
      `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, created_at, updated_at)
       values ($1, $2, $3, $4, '{}'::jsonb, '1', 'active', '[]'::jsonb, now(), now())`,
      [id, P, ME, name]
    );
  }
  async function session(
    id: string,
    trackId: string,
    status: string,
    outputs: unknown[] = []
  ) {
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, goal, status, origin, expected_outputs, metadata, started_at, closed_at, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'Do it', $6, 'agent', $7::jsonb, '{}'::jsonb, now(), $8, now(), now())`,
      [
        id,
        ME,
        W,
        P,
        trackId,
        status,
        JSON.stringify(outputs),
        status === "closed" ? new Date() : null,
      ]
    );
  }
  async function serves(fromType: string, fromId: string, toId: string) {
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at)
       values ($1, null, $2, $3, 'track', $4, 'serves', '{}'::jsonb, $5, now())`,
      [randomUUID(), fromType, fromId, toId, ME]
    );
  }

  beforeAll(async () => {
    for (const [id, name] of [
      [ROOT, "Root"],
      [A, "A"],
      [B, "B"],
      [LOOP_1, "Loop one"],
      [LOOP_2, "Loop two"],
    ]) {
      await goal(id, name);
    }
    await session(S_R, ROOT, "active");
    await session(S_A, A, "active", [
      {
        key: "pick",
        label: "Which plan",
        kind: "decision",
        owner: "human",
        status: "pending",
        blockedReason: "decision",
        owedSince: new Date().toISOString(),
      },
    ]);
    await session(S_B_STALE, B, "stale");
    await session(S_B_DONE, B, "closed");
    // ROOT <- A <- B, and B serves ROOT too: B is reached twice.
    await serves("track", A, ROOT);
    await serves("track", B, A);
    await serves("track", B, ROOT);
    await serves("session", S_A, ROOT);
    await session(S_L1, LOOP_1, "active");
    await session(S_L2, LOOP_2, "active");
    await serves("track", LOOP_2, LOOP_1);
  });

  it("counts each goal and each session once, its stuck and its waits per kind", async () => {
    const a = await statusOf(ROOT, { include: ["rollup"] });
    expect(a.rollup).toMatchObject({
      goals: 3,
      sessions: 4,
      byCategory: { active: 2, paused: 1, done: 1 },
      stuck: 1,
      waits: { decide: 1 },
    });
    expect(a.rollup).not.toHaveProperty("cycle");
    const children = (a.rollup as { children: Array<{ id: string }> }).children;
    expect(children.map((c) => c.id).sort()).toEqual([A, B].sort());
    expect(children.find((c) => c.id === A)).toMatchObject({
      name: "A",
      category: "active",
      // A's own subtree: A and B.
      byCategory: { active: 1, paused: 1, done: 1 },
      stuck: 1,
      waits: { decide: 1 },
    });
    expect(children.find((c) => c.id === B)).toMatchObject({
      byCategory: { paused: 1, done: 1 },
      stuck: 1,
      waits: {},
    });
    // Only goals carry a rollup; without the include, none.
    expect(await statusOf(ROOT)).not.toHaveProperty("rollup");
    expect(await statusOf(S_R, { include: ["rollup"] })).not.toHaveProperty(
      "rollup"
    );
  });

  it("the door refuses a loop; one already stored is cut once and named", async () => {
    expect(
      await closesDependencyCycle(
        { fromType: "track", fromId: LOOP_1, toType: "track", toId: LOOP_2 },
        "serves"
      )
    ).toBe(true);
    // An older row may hold the loop the door now refuses.
    await serves("track", LOOP_1, LOOP_2);
    const a = await statusOf(LOOP_1, { include: ["rollup"] });
    expect(a.rollup).toMatchObject({
      goals: 2,
      sessions: 2,
      byCategory: { active: 2 },
      cycle: true,
      children: [{ id: LOOP_2, byCategory: { active: 2 } }],
    });
  });
});

describe('include: ["signals"] — only the episodes still open', () => {
  const E_HELD_2 = randomUUID();
  const HOLD_T = randomUUID();
  const E_LEADY = randomUUID();
  const F_LEADY = randomUUID();

  async function raised(
    subjectId: string,
    signal: string,
    episodeKey: string,
    daysAgo = 0
  ) {
    await q(
      `insert into status_signal_raised (subject_type, subject_id, signal, episode_key, raised_at)
       values ('entity', $1, $2, $3, ${ago(daysAgo)})`,
      [subjectId, signal, episodeKey]
    );
  }

  beforeAll(async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, title, status, status_category, properties, created_at, updated_at)
       values ($1, $2, null, $3, 'Held, review due', 'on_hold', 'paused', '{}'::jsonb, now(), now())`,
      [E_HELD_2, ME, DEAL]
    );
    const since = new Date().toISOString();
    await outbox({
      transitionId: HOLD_T,
      subjectType: "entity",
      subjectId: E_HELD_2,
      to: "on_hold",
      category: "paused",
      hold: {
        on: "person",
        resumeTo: "sent",
        since,
        reviewBy: "2026-01-01",
      },
    });
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, title, properties, created_at, updated_at)
       values ($1, $2, $3, $4, 'Leady', '{}'::jsonb, now(), now())`,
      [E_LEADY, ME, W, PERSON]
    );
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'talking', 'active', now(), now())`,
      [F_LEADY, E_LEADY, LEAD, ME, W]
    );
    // E_STUCK stands in `negotiating` since it was created (10 days ago).
    await raised(E_STUCK, "stuck", "negotiating:now");
    await raised(E_STUCK, "late", "draft:then:2026-01-01"); // another step
    await raised(E_STUCK, "stuck", "negotiating:before", 20); // before it entered
    await raised(E_STUCK, "gossip", "negotiating:x"); // not a signal
    await raised(E_HELD_2, "hold_review_due", `${HOLD_T}:2026-01-01`);
    await raised(E_HELD_2, "hold_review_due", `${randomUUID()}:2025-01-01`);
    await raised(F_LEADY, "stuck", "talking:now");
  });

  it("a thing's own, its hold's while it stands, and its role's", async () => {
    const stuck = await statusOf(E_STUCK, { include: ["signals"] });
    expect(stuck.signals).toEqual([
      { signal: "stuck", role: null, raisedAt: expect.any(String) },
    ]);
    const held = await statusOf(E_HELD_2, { include: ["signals"] });
    expect(held.signals).toEqual([
      { signal: "hold_review_due", role: null, raisedAt: expect.any(String) },
    ]);
    const leady = await statusOf(E_LEADY, { include: ["signals"] });
    expect(leady.signals).toEqual([
      { signal: "stuck", role: "lead", raisedAt: expect.any(String) },
    ]);
    // A goal with none says so; without the include, no signals at all.
    expect(await statusOf(G, { include: ["signals"] })).toMatchObject({
      signals: [],
    });
    expect(await statusOf(E_STUCK)).not.toHaveProperty("signals");
  });

  it("a quiet signal stays open until the next exchange, whatever the step", async () => {
    const quietOf = async () =>
      (
        (await statusOf(E_LEADY, { include: ["signals"] })).signals as Array<{
          signal: string;
          role: string | null;
        }>
      )
        .filter((s) => s.signal === "quiet")
        .map((s) => s.role);
    const speak = (at: string | null) =>
      q(`update entities set last_interaction_at = $2 where id = $1`, [
        E_LEADY,
        at,
      ]);
    const spoke = "2026-01-02T03:04:05.000Z";
    await speak(spoke);
    await raised(F_LEADY, "quiet", spoke);
    expect(await quietOf()).toEqual(["lead"]);
    await speak("2026-02-02T03:04:05.000Z");
    expect(await quietOf()).toEqual([]);
    await speak(null);
    await q(`delete from status_signal_raised where signal = 'quiet'`);
  });

  it("a re-held pause keeps its review signal open; one that resumed and was paused again does not (founder D3)", async () => {
    const days = (n: number) =>
      new Date(Date.now() - n * 86_400_000).toISOString();
    const pause = (subjectId: string, transitionId: string, daysAgo: number) =>
      outbox({
        transitionId,
        subjectType: "entity",
        subjectId,
        to: "on_hold",
        category: "paused",
        recordedAt: days(daysAgo),
        hold: {
          on: "person",
          resumeTo: "sent",
          since: days(daysAgo),
          reviewBy: "2026-01-01",
        },
      });
    const held = async (id: string, title: string) =>
      q(
        `insert into entities (id, user_id, workspace_id, profile_id, title, status, status_category, properties, created_at, updated_at)
         values ($1, $2, null, $3, $4, 'on_hold', 'paused', '{}'::jsonb, now(), now())`,
        [id, ME, DEAL, title]
      );
    // Re-held: told once on the first hold, then held again (a new transition).
    const E_REHELD = randomUUID();
    const T1 = randomUUID();
    await held(E_REHELD, "Re-held");
    await pause(E_REHELD, T1, 6);
    await raised(E_REHELD, "hold_review_due", `${T1}:2026-01-01`, 5);
    await pause(E_REHELD, randomUUID(), 3);
    expect(
      (await statusOf(E_REHELD, { include: ["signals"] })).signals
    ).toEqual([
      { signal: "hold_review_due", role: null, raisedAt: expect.any(String) },
    ]);
    // Resumed after the notice, then paused again: that claim is closed.
    const E_BACK = randomUUID();
    await held(E_BACK, "Resumed then held");
    await pause(E_BACK, randomUUID(), 10);
    await raised(E_BACK, "hold_review_due", `${randomUUID()}:2026-01-01`, 9);
    await outbox({
      subjectType: "entity",
      subjectId: E_BACK,
      to: "sent",
      category: "active",
      recordedAt: days(8),
    });
    await pause(E_BACK, randomUUID(), 2);
    expect((await statusOf(E_BACK, { include: ["signals"] })).signals).toEqual(
      []
    );
  });
});

describe("readStatusOf: THE next move of a thing and a goal", () => {
  it("a thing with a lifecycle carries its next move; one without carries none", async () => {
    const out = await readStatusOf(ME, [E_SENT, E_STUCK, E_HELD, E_PLAIN]);
    const by = new Map(out.map((a) => [a.id, a as StatusOf]));
    // Waiting on its contact: named, nobody here acts.
    expect(by.get(E_SENT)?.nextMove).toMatchObject({
      kind: "waiting_on",
      actor: "none",
      label: "Waiting on Ada Lovelace",
      waitKind: "their_reply",
      entityId: C_MINE,
    });
    // Nothing waited on: its next main-path step, said stuck.
    expect(by.get(E_STUCK)?.nextMove).toMatchObject({
      kind: "step",
      actor: "user",
      label: "Next: Proposal sent",
      to: "sent",
      reason: expect.stringMatching(/stuck after 3/),
    });
    // Paused: what its hold waits on, the session's own rung.
    expect(by.get(E_HELD)?.nextMove).toMatchObject({
      kind: "waiting_on_hold",
      actor: "none",
      reason: expect.stringMatching(/^This thing is paused/),
    });
    expect(by.get(E_PLAIN)).not.toHaveProperty("nextMove");
  });

  it("a goal carries its next move: the slot its run owes you, else start work", async () => {
    const out = await readStatusOf(ME, [G, G_QUIET]);
    const by = new Map(out.map((a) => [a.id, a as StatusOf]));
    expect(by.get(G)?.nextMove).toMatchObject({
      kind: "owed_slot",
      actor: "user",
      label: 'Provide "Which plan"',
      sessionId: S_ACTIVE,
    });
    expect(by.get(G_QUIET)?.nextMove).toMatchObject({
      kind: "start_work",
      actor: "user",
      label: "Start work on it",
    });
  });
});

describe('include: ["history"] — the wait episodes (0386)', () => {
  const E_TWO = randomUUID();
  const E_ROLES = randomUUID();
  const ROLE_SEEN = randomUUID();
  const ROLE_HIDDEN = randomUUID();
  const F_SEEN = randomUUID();
  const F_HIDDEN = randomUUID();
  const EP_CLOSED = randomUUID();
  const EP_OPEN = randomUUID();
  const EP_KIND = randomUUID();
  const EP_ROLE_SEEN = randomUUID();
  const EP_ROLE_HIDDEN = randomUUID();
  const EP_THEIRS = randomUUID();
  const EP_GOAL = randomUUID();
  const EP_SESSION = randomUUID();
  const MOVED_AT = new Date(Date.now() - 4 * 86_400_000).toISOString();

  type Entry = {
    kind: string;
    id: string;
    at: string;
    facetId?: string | null;
  };
  const eventsOf = (a: StatusOf | undefined) =>
    (a?.history as { events: Entry[] }).events;
  /** Newest first, by `at`: every entry kind, one order. */
  const expectNewestFirst = (events: Entry[]) => {
    for (let i = 1; i < events.length; i++) {
      expect(Date.parse(events[i - 1]!.at)).toBeGreaterThanOrEqual(
        Date.parse(events[i]!.at)
      );
    }
  };

  async function episode(e: {
    id: string;
    subjectType: string;
    subjectId: string;
    facetId?: string;
    waitKind: string;
    openedDaysAgo: number;
    closedDaysAgo?: number;
    reason?: string;
    ref?: Record<string, unknown>;
  }) {
    await q(
      `insert into status_wait_episode (id, subject_type, subject_id, facet_id, wait_kind, reason, ref, ref_key, opened_at, closed_at)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, ${ago(e.openedDaysAgo)}, ${
         e.closedDaysAgo === undefined ? "null" : ago(e.closedDaysAgo)
       })`,
      [
        e.id,
        e.subjectType,
        e.subjectId,
        e.facetId ?? null,
        e.waitKind,
        e.reason ?? null,
        e.ref ? JSON.stringify(e.ref) : null,
        e.ref ? `${e.ref.kind}:${e.ref.id}` : "",
      ]
    );
  }

  beforeAll(async () => {
    for (const [id, title] of [
      [E_TWO, "Waited twice"],
      [E_ROLES, "Waits as a role"],
    ] as const) {
      await q(
        `insert into entities (id, user_id, workspace_id, profile_id, title, properties, created_at, updated_at)
         values ($1, $2, $3, $4, $5, '{}'::jsonb, now(), now())`,
        [id, ME, W, PERSON, title]
      );
    }
    for (const [id, slug] of [
      [ROLE_SEEN, "scout"],
      [ROLE_HIDDEN, "covert"],
    ] as const) {
      await q(
        `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, $2, $2, 'role', 'workspace')`,
        [id, slug]
      );
    }
    // A role in my space, and another person's pod-wide one I may not see.
    for (const [id, profile, owner, ws] of [
      [F_SEEN, ROLE_SEEN, ME, W],
      [F_HIDDEN, ROLE_HIDDEN, OTHER, null],
    ] as const) {
      await q(
        `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, created_at, updated_at)
         values ($1, $2, $3, $4, $5, 'x', 'active', now(), now())`,
        [id, E_ROLES, profile, owner, ws]
      );
    }
    // One wait that ended, a status move, then one wait that stands.
    await episode({
      id: EP_CLOSED,
      subjectType: "entity",
      subjectId: E_TWO,
      waitKind: "their_reply",
      reason: "person",
      ref: { kind: "entity", id: C_MINE, label: "Ada Lovelace" },
      openedDaysAgo: 5,
      closedDaysAgo: 3,
    });
    await outbox({
      subjectType: "entity",
      subjectId: E_TWO,
      from: "new",
      to: "talking",
      category: "active",
      occurredAt: MOVED_AT,
      recordedAt: MOVED_AT,
    });
    await episode({
      id: EP_OPEN,
      subjectType: "entity",
      subjectId: E_TWO,
      waitKind: "answer",
      openedDaysAgo: 1,
    });
    // The thing's own wait, a visible role's and a hidden role's.
    await episode({
      id: EP_KIND,
      subjectType: "entity",
      subjectId: E_ROLES,
      waitKind: "answer",
      openedDaysAgo: 6,
      closedDaysAgo: 4,
    });
    await episode({
      id: EP_ROLE_SEEN,
      subjectType: "entity",
      subjectId: E_ROLES,
      facetId: F_SEEN,
      waitKind: "approval",
      openedDaysAgo: 2,
    });
    await episode({
      id: EP_ROLE_HIDDEN,
      subjectType: "entity",
      subjectId: E_ROLES,
      facetId: F_HIDDEN,
      waitKind: "signature",
      openedDaysAgo: 1,
    });
    // Another person's thing, a goal and a session of mine.
    await episode({
      id: EP_THEIRS,
      subjectType: "entity",
      subjectId: E_THEIRS,
      waitKind: "answer",
      openedDaysAgo: 1,
    });
    await episode({
      id: EP_GOAL,
      subjectType: "track",
      subjectId: G,
      waitKind: "decide",
      openedDaysAgo: 3,
      closedDaysAgo: 2,
    });
    await episode({
      id: EP_SESSION,
      subjectType: "focus_session",
      subjectId: S_ACTIVE,
      waitKind: "decide",
      openedDaysAgo: 1,
    });
  });

  it("carries a thing's closed and open episodes, newest first among its status moves", async () => {
    const two = await statusOf(E_TWO, { include: ["history"] });
    const events = eventsOf(two);
    expect(
      events.map((e) => [
        e.kind,
        e.id === EP_OPEN || e.id === EP_CLOSED ? e.id : null,
      ])
    ).toEqual([
      ["wait_episode", EP_OPEN],
      ["status_moved", null],
      ["wait_episode", EP_CLOSED],
    ]);
    expect(events[0]).toEqual({
      id: EP_OPEN,
      kind: "wait_episode",
      at: expect.any(String),
      waitKind: "answer",
      on: null,
      reason: null,
      ref: null,
      openedAt: expect.any(String),
      closedAt: null,
      facetId: null,
    });
    expect(events[1]).toMatchObject({ from: "new", to: "talking" });
    expect(events[2]).toEqual({
      id: EP_CLOSED,
      kind: "wait_episode",
      at: expect.any(String),
      waitKind: "their_reply",
      on: null,
      reason: "person",
      ref: { kind: "entity", id: C_MINE, label: "Ada Lovelace" },
      openedAt: expect.any(String),
      closedAt: expect.any(String),
      facetId: null,
    });
    const [open, , closed] = events as unknown as Array<{
      at: string;
      openedAt: string;
      closedAt: string | null;
    }>;
    // Placed by when it opened; the closed one closed after it opened.
    expect(open!.at).toBe(open!.openedAt);
    expect(closed!.at).toBe(closed!.openedAt);
    expect(Date.parse(closed!.closedAt!)).toBeGreaterThan(
      Date.parse(closed!.openedAt)
    );
    expectNewestFirst(events);
    expect(two.history).toMatchObject({ truncated: false });
    for (const e of events) {
      expect(STATUS_HISTORY_EVENT_KINDS as readonly string[]).toContain(e.kind);
    }
  });

  it("a role's episode only for a role the reader may see", async () => {
    const roles = await statusOf(E_ROLES, { include: ["history"] });
    expect(
      eventsOf(roles)
        .filter((e) => e.kind === "wait_episode")
        .map((e) => [e.id, e.facetId])
    ).toEqual([
      [EP_ROLE_SEEN, F_SEEN],
      [EP_KIND, null],
    ]);
    expect(JSON.stringify(roles)).not.toContain(EP_ROLE_HIDDEN);
    expect(JSON.stringify(roles)).not.toContain(F_HIDDEN);
  });

  it("a goal and a session carry theirs among their other entries; a thing with none has none", async () => {
    const out = await readStatusOf(ME, [G, S_ACTIVE, E_PLAIN], {
      include: ["history"],
    });
    const by = new Map(out.map((a) => [a.id, a as StatusOf]));
    for (const [id, ep, closed] of [
      [G, EP_GOAL, true],
      [S_ACTIVE, EP_SESSION, false],
    ] as const) {
      const events = eventsOf(by.get(id));
      expect(events.filter((e) => e.kind === "wait_episode")).toEqual([
        expect.objectContaining({
          id: ep,
          kind: "wait_episode",
          waitKind: "decide",
          closedAt: closed ? expect.any(String) : null,
        }),
      ]);
      // Merged with the goal's or session's own status entries, one order.
      expect(events.some((e) => e.kind !== "wait_episode")).toBe(true);
      expectNewestFirst(events);
    }
    expect(
      eventsOf(by.get(E_PLAIN)).filter((e) => e.kind === "wait_episode")
    ).toEqual([]);
  });

  it("without history, no episodes at all", async () => {
    expect(await statusOf(E_TWO)).not.toHaveProperty("history");
    const signals = await statusOf(E_TWO, { include: ["signals"] });
    expect(signals).not.toHaveProperty("history");
    expect(JSON.stringify(signals)).not.toContain(EP_OPEN);
  });

  it("a thing the reader may not see, or an unknown id, carries none", async () => {
    const missing = randomUUID();
    const out = await readStatusOf(ME, [E_THEIRS, missing], {
      include: ["history"],
    });
    expect(out).toEqual([
      { id: E_THEIRS, type: "unknown" },
      { id: missing, type: "unknown" },
    ]);
    expect(JSON.stringify(out)).not.toContain(EP_THEIRS);
  });

  it("a FAILED episode read makes the history unavailable, never a list missing its episodes", async () => {
    holder.failEpisodes = true;
    try {
      const out = await readStatusOf(ME, [E_TWO, G, S_ACTIVE], {
        include: ["history"],
      });
      expect(out).toHaveLength(3);
      for (const a of out) {
        expect((a as StatusOf).history).toEqual({ status: "unavailable" });
      }
    } finally {
      holder.failEpisodes = false;
    }
    // Read again, it answers: the failure was the read, not the subject.
    expect(
      eventsOf(await statusOf(E_TWO, { include: ["history"] }))
    ).toHaveLength(3);
  });
});

describe('include: ["work"] — where its work stands', () => {
  // A film whose run stopped at Script (its session ended `failed`, the run
  // `failed` with `stages_left`), an open session on it, and another
  // person's session on it that the reader may not see.
  const FILM = randomUUID();
  const S_STOPPED = randomUUID();
  const S_OPEN_ON = randomUUID();
  const S_HIDDEN_ON = randomUUID();
  const RUN_STOPPED = randomUUID();
  const ROOM = randomUUID();
  // A live run of mine at Draft, with two human gates waiting: Review, filed
  // for me (`sourceId` = me), and Publish, filed for another person. Pod-wide
  // (no space), so only the proposal's own person or a pod admin decides it.
  const S_GATED = randomUUID();
  const RUN_GATED = randomUUID();
  const P_REVIEW = randomUUID();
  const P_PUBLISH = randomUUID();
  const GATED = [
    { key: "draft", name: "Draft" },
    { key: "review", name: "Review", gate: { kind: "human" } },
    { key: "publish", name: "Publish", gate: { kind: "human" } },
  ];
  const PRODUCE = [
    { key: "brief", name: "Brief" },
    { key: "script", name: "Script" },
    { key: "draft", name: "Draft" },
    { key: "publish", name: "Publish" },
  ];
  // What the gated run must yield: a brief delivered, slides delivered but
  // held by the criterion that checks them (never graded), a post still owed.
  const GATED_OUTPUTS = [
    { key: "brief", label: "Brief", kind: "document", status: "done" },
    { key: "slides", label: "Slides", kind: "document", status: "done" },
    { key: "post", label: "Post", kind: "document" },
  ];
  const GATED_CRITERIA = [
    {
      key: "every-slide-picture",
      statement: "Every slide has a picture",
      check: { kind: "judge" },
      outputKey: "slides",
    },
  ];

  beforeAll(async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, title, properties, created_at, updated_at)
       values ($1, $2, null, $3, 'Bees, the film', '{}'::jsonb, now(), now())`,
      [FILM, ME, NOTE]
    );
    for (const [id, owner, status, stage, minutes] of [
      [S_STOPPED, ME, "failed", "script", 60],
      [S_OPEN_ON, ME, "active", null, 30],
      [S_HIDDEN_ON, OTHER, "active", null, 10],
    ] as const) {
      await q(
        `insert into focus_sessions (id, user_id, goal, title, status, origin, expected_outputs, metadata, subject_entity_id, playbook_id, channel_id, stages, current_stage, started_at, closed_at, created_at, updated_at)
         values ($1, $2, 'Make a film', $3, $4, 'playbook', '[]'::jsonb, '{}'::jsonb, $5, $6, $7, $8::jsonb, $9, now() - interval '2 hours', $10, now(), now() - ($11 || ' minutes')::interval)`,
        [
          id,
          owner,
          id === S_HIDDEN_ON ? "Their secret run" : "Make a film",
          status,
          FILM,
          id === S_STOPPED ? randomUUID() : null,
          id === S_STOPPED ? ROOM : null,
          JSON.stringify(id === S_STOPPED ? PRODUCE : []),
          stage,
          status === "failed" ? new Date() : null,
          String(minutes),
        ]
      );
    }
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, stop_reason, error, input, created_by, definition_snapshot, started_at, completed_at)
       values ($1, $2, $3, 'is-agent', 'failed', 'stages_left', 'Stopped at Script with 2 stages left', '{}'::jsonb, $4, $5::jsonb, now() - interval '2 hours', now())`,
      [
        RUN_STOPPED,
        randomUUID(),
        S_STOPPED,
        ME,
        JSON.stringify({ stages: PRODUCE }),
      ]
    );
    const gatedPlaybook = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, title, status, origin, expected_outputs, criteria, metadata, playbook_id, channel_id, stages, current_stage, started_at, created_at, updated_at)
       values ($1, $2, 'Ship it', 'Ship it', 'active', 'playbook', $6::jsonb, $7::jsonb, '{}'::jsonb, $3, $4, $5::jsonb, 'draft', now(), now(), now())`,
      [
        S_GATED,
        ME,
        gatedPlaybook,
        randomUUID(),
        JSON.stringify(GATED),
        JSON.stringify(GATED_OUTPUTS),
        JSON.stringify(GATED_CRITERIA),
      ]
    );
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, definition_snapshot, started_at)
       values ($1, $2, $3, 'is-agent', 'running', '{}'::jsonb, $4, $5::jsonb, now())`,
      [RUN_GATED, gatedPlaybook, S_GATED, ME, JSON.stringify({ stages: GATED })]
    );
    for (const [id, stageKey, stageName, sourceId] of [
      [P_REVIEW, "review", "Review", ME],
      [P_PUBLISH, "publish", "Publish", OTHER],
    ] as const) {
      await q(
        `insert into proposals (id, target_type, target_id, proposal_type, data, status, session_id, created_by, created_at, updated_at)
         values ($1, 'focus_session', $2, 'playbook.stage_gate', $3::jsonb, 'pending', $5, $4, now(), now())`,
        [
          id,
          S_GATED,
          JSON.stringify({
            actsWithAccountOf: null,
            sessionId: S_GATED,
            stageKey,
            stageName,
            sourceId,
          }),
          sourceId,
          S_GATED,
        ]
      );
    }
  });

  const workOf = async (
    id: string,
    viewer?: { agentUserId: string | null; roster: boolean }
  ) => {
    const [a] = await readStatusOf(ME, [id], {
      include: ["work"],
      ...(viewer ? { viewer } : {}),
    });
    return (a as StatusOf).work as Exclude<
      StatusOf["work"],
      { status: "unavailable" } | undefined
    >;
  };

  it("a thing lists the sessions on it, open first; one the reader may not see is never named", async () => {
    const work = await workOf(FILM);
    expect(work.truncated).toBe(false);
    expect(work.items.map((i) => [i.sessionId, i.on])).toEqual([
      [S_OPEN_ON, "subject"],
      [S_STOPPED, "subject"],
    ]);
    expect(JSON.stringify(work)).not.toContain("Their secret run");
  });

  it("a run that stopped at Script says so, offers Continue, and never reads 'Nothing waiting'", async () => {
    const stopped = (await workOf(FILM)).items.find(
      (i) => i.sessionId === S_STOPPED
    )!;
    expect(stopped.stopped?.label).toBe("Stopped at Script");
    expect(stopped.continue?.label).toBe("Continue at Script");
    expect(stopped.run).toMatchObject({
      id: RUN_STOPPED,
      status: "failed",
      stopReason: "stages_left",
    });
    expect(stopped.nextMove.label).not.toBe("Nothing waiting");
    expect(stopped.nextMove).toMatchObject({
      kind: "stopped_early",
      actor: "user",
      label: "Stopped at Script",
    });
    expect(
      stopped.stages.status === "ok" &&
        stopped.stages.items.map((s) => s.position)
    ).toEqual(["done", "current", "left", "left"]);
  });

  it("each item carries its run's outcomes, as synap_get_session reads them", async () => {
    const [gated] = (await workOf(S_GATED)).items;
    expect(gated!.outcomes).toEqual({
      status: "ok",
      counts: { met: 1, total: 3 },
      items: [
        expect.objectContaining({
          key: "brief",
          label: "Brief",
          kind: "document",
          met: true,
          state: "done",
        }),
        expect.objectContaining({
          key: "slides",
          kind: "document",
          met: false,
          criteria: [
            expect.objectContaining({
              key: "every-slide-picture",
              label: "Every slide has a picture",
              met: false,
              outputKey: "slides",
            }),
          ],
        }),
        expect.objectContaining({ key: "post", met: false }),
      ],
    });
    // A session that declares nothing says so: an empty list, not unavailable.
    const stopped = (await workOf(S_STOPPED)).items[0]!;
    expect(stopped.outcomes).toMatchObject({ status: "ok", items: [] });
  });

  it("a session asked about lists itself; a run without include carries no work", async () => {
    const own = await workOf(S_STOPPED);
    expect(own.items.map((i) => [i.sessionId, i.on])).toEqual([
      [S_STOPPED, "self"],
    ]);
    const [plain] = await readStatusOf(ME, [FILM]);
    expect(plain).not.toHaveProperty("work");
  });

  describe("what THIS reader may do: the doors' own checks, in the read", () => {
    type Viewer = { agentUserId: string | null; roster: boolean };
    const PERSON_VIEWER: Viewer = { agentUserId: null, roster: true };
    const AGENT_VIEWER: Viewer = { agentUserId: "agent-of-me", roster: false };
    const stoppedFor = async (viewer?: Viewer) =>
      (await workOf(S_STOPPED, viewer)).items[0]!;
    const gatesFor = async (viewer?: Viewer) => {
      const g = (await workOf(S_GATED, viewer)).items[0]!.gates;
      return g.status === "ok"
        ? g.items.map((x) => [x.stageKey, x.state, x.canReview])
        : g;
    };

    it("the owner, as a person, may continue the stopped run", async () => {
      expect((await stoppedFor(PERSON_VIEWER)).continue).toMatchObject({
        label: "Continue at Script",
        canAct: true,
      });
    });

    it("an agent key sees the offer, never the button (the door refuses it person_only)", async () => {
      expect((await stoppedFor(AGENT_VIEWER)).continue?.canAct).toBe(false);
    });

    it("a reader the door does not know may do nothing", async () => {
      expect((await stoppedFor()).continue?.canAct).toBe(false);
      expect(await gatesFor()).toEqual([
        ["review", "pending", false],
        ["publish", "pending", false],
      ]);
    });

    it("a gate is theirs to decide only when its proposal's verdict says so", async () => {
      expect(await gatesFor(PERSON_VIEWER)).toEqual([
        ["review", "pending", true],
        ["publish", "pending", false],
      ]);
    });

    it("an agent key never decides a gate (approval is the person's)", async () => {
      expect(await gatesFor(AGENT_VIEWER)).toEqual([
        ["review", "pending", false],
        ["publish", "pending", false],
      ]);
    });
  });
});

describe("a re-hold is not a move: a held thing's since stays true", () => {
  it("the paused → paused re-hold of a check gate's hold neither resets when it entered its status nor counts as moved", async () => {
    const id = randomUUID();
    // Paused 10 days ago; its hold re-dated an hour ago (setSessionStatus
    // `rehold`, a check gate whose AI judge still cannot run).
    await transition(
      "focus_session",
      id,
      "focus_session.transition.completed",
      10,
      {
        from: "active",
        to: "paused",
      }
    );
    await transition(
      "focus_session",
      id,
      "focus_session.transition.completed",
      0,
      {
        from: "paused",
        to: "paused",
      }
    );
    const at = (await lastTransitionAt([{ type: "focus_session", id }])).get(
      `focus_session:${id}`
    );
    expect(at).toBeDefined();
    expect(Date.now() - at!.getTime()).toBeGreaterThan(9 * 86_400_000);

    const moved = await movedWithinDaysSql(
      "focus_session",
      drizzleSql`${id}`,
      7
    );
    const res = (await (
      holder.db as {
        execute: (q: SQL) => Promise<unknown>;
      }
    ).execute(drizzleSql`SELECT ${moved} AS moved`)) as
      Array<{ moved: boolean }> | { rows: Array<{ moved: boolean }> };
    const rows = Array.isArray(res) ? res : res.rows;
    expect(rows[0]!.moved).toBe(false);
  });
});
