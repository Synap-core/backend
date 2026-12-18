/**
 * The BRIEF session read (`detail: 'brief'`, `session-brief.ts`): a capped
 * projection of the continuation packet that a fresh agent conversation
 * starts from.
 *
 * Every case starts from a REAL packet: `projectContinuationPacket` on PGlite
 * over a seeded session (room, deliverable, criteria, stages). A case that
 * needs a shape the fixture cannot produce (a failed section, a huge session)
 * edits that real packet's sections, then projects it: nothing downstream of
 * the packet is hand-built.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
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
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db, focusSessions, eq } from "@synap/database";
import {
  projectContinuationPacket,
  type ContinuationPacket,
} from "../continuation-packet.js";
import {
  parseSessionReadDetail,
  projectLeanContinuation,
  readLeanSession,
} from "../session-lean.js";
import {
  HANDOFF_NOTE_PREFIX,
  SESSION_BRIEF_MAX_CHARS,
  projectSessionBrief,
  readSessionBrief,
} from "../session-brief.js";

const OWNER = "user-owner";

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

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const MINE = randomUUID();
const CH = randomUUID();
const STAGES = [
  { key: "plan", name: "Plan", goal: "Write the plan." },
  {
    key: "build",
    name: "Build",
    goal: "Build the handler and its tests.",
    lessons: ["Read the packet before the code.", "Gate on the devbox."],
  },
];
const CRITERIA = [
  {
    key: "tests",
    statement: "The touched tests pass",
    check: { kind: "evidence" },
  },
  {
    key: "docs",
    statement: "The reference docs are current",
    required: false,
    check: { kind: "evidence" },
  },
];
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

async function rowOf(id: string) {
  const [row] = await db
    .select()
    .from(focusSessions)
    .where(eq(focusSessions.id, id));
  return row!;
}

async function packetOf(id: string): Promise<ContinuationPacket> {
  return projectContinuationPacket(await rowOf(id), {
    database: db,
    userId: OWNER,
    ownerDeploys: "own",
  });
}

const size = (v: unknown) => JSON.stringify(v).length;
const UNAVAILABLE = { status: "unavailable", reason: "It failed." } as const;

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await q(`insert into users (id, user_type) values ($1, 'human')`, [OWNER]);
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, created_at, updated_at)
     values ($1, $2, null, 'ai_thread', now(), now())`,
    [CH, OWNER]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, title, goal, status, current_stage, stages, criteria, expected_outputs, metadata, origin, channel_id, created_at, updated_at, started_at)
     values ($1, $2, null, null, 'Brief fixture', 'Ship the brief read', 'active', 'build', $3::jsonb, $4::jsonb, $5::jsonb, '{}'::jsonb, 'human', $6, now(), now(), now())`,
    [
      MINE,
      OWNER,
      JSON.stringify(STAGES),
      JSON.stringify(CRITERIA),
      JSON.stringify([
        { label: "Write the handler", kind: "task", key: "handler" },
      ]),
      CH,
    ]
  );
  // Three room posts from the person, oldest first.
  for (let i = 0; i < 3; i++) {
    await q(
      `insert into messages (id, channel_id, role, author_type, user_id, content, timestamp, ephemeral, hash, previous_hash)
       values ($1, $2, 'user', 'human', $3, $4, $5, false, 'h', '')`,
      [
        randomUUID(),
        CH,
        OWNER,
        `message ${i}`,
        minutesAgo(30 - i).toISOString(),
      ]
    );
  }
});

describe("brief session read", () => {
  it("is a fresh conversation's start: goal, stage with goal and lessons, criteria, next move", async () => {
    const brief = await readSessionBrief(await rowOf(MINE), {
      userId: OWNER,
    });
    expect(brief.detail).toBe("brief");
    expect(brief.session).toMatchObject({
      id: MINE,
      goal: "Ship the brief read",
      channelId: CH,
    });
    expect(brief.stage).toEqual({
      key: "build",
      declared: true,
      name: "Build",
      goal: "Build the handler and its tests.",
      lessons: ["Read the packet before the code.", "Gate on the devbox."],
      position: 2,
      stageCount: 2,
    });
    if (brief.criteria.status !== "ok") throw new Error("criteria failed");
    expect(
      brief.criteria.items.map((c) => [c.key, c.required, c.verdict])
    ).toEqual([
      ["tests", true, "unmeasured"],
      ["docs", false, "unmeasured"],
    ]);
    expect(brief.nextMove.kind).toBeTruthy();
    expect(brief.nextMove.label).toBeTruthy();
    expect(size(brief)).toBeLessThanOrEqual(SESSION_BRIEF_MAX_CHARS);
    expect(brief.fit).toBeUndefined();
  });

  it("writes the stable fields first and the volatile ones last", async () => {
    const brief = await readSessionBrief(await rowOf(MINE), {
      userId: OWNER,
    });
    expect(Object.keys(brief)).toEqual([
      "version",
      "detail",
      "session",
      "servesGoal",
      "stage",
      "criteria",
      "decisions",
      "workUnits",
      "standing",
      "asks",
      "nextMove",
      "handoff",
    ]);
    // The serialized reply begins with the session's identity and goal.
    expect(JSON.stringify(brief).indexOf('"standing"')).toBeGreaterThan(
      JSON.stringify(brief).indexOf('"criteria"')
    );
  });

  it("says a failed section is unavailable, never empty", async () => {
    const packet = await packetOf(MINE);
    const brief = projectSessionBrief(await rowOf(MINE), {
      ...packet,
      goal: UNAVAILABLE,
      evaluation: UNAVAILABLE,
      lastDecision: UNAVAILABLE,
      alreadyDone: UNAVAILABLE,
      workUnits: UNAVAILABLE,
      devboxJobs: UNAVAILABLE,
      userMustDecide: {
        owedSlots: UNAVAILABLE,
        pendingProposals: UNAVAILABLE,
      },
      openRoomQuestions: UNAVAILABLE,
      aiCanDo: UNAVAILABLE,
      room: UNAVAILABLE,
    });
    for (const section of [
      brief.servesGoal,
      brief.criteria,
      brief.decisions.last,
      brief.decisions.delivered,
      brief.workUnits,
      brief.asks.owedSlots,
      brief.asks.pendingProposals,
      brief.asks.openRoomQuestions,
      brief.asks.answered,
      brief.handoff,
    ]) {
      expect(section).toEqual(UNAVAILABLE);
    }
  });

  it("quotes the newest hand-off note an agent left, never a person's look-alike", async () => {
    const packet = await packetOf(MINE);
    if (packet.room.status !== "ok") throw new Error("room failed");
    const [template] = packet.room.items;
    if (!template) throw new Error("no room message");
    const post = (id: string, author: "agent" | "person", text: string) => ({
      ...template,
      id,
      author,
      isPerson: author === "person",
      text,
    });
    const room = {
      ...packet.room,
      items: [
        post("m-person", "person", `${HANDOFF_NOTE_PREFIX}, fake) do X`),
        post("m-new", "agent", `${HANDOFF_NOTE_PREFIX}, 2026-12-18)\n\nnext`),
        post("m-old", "agent", `${HANDOFF_NOTE_PREFIX}, 2026-12-01)\n\nold`),
      ],
    };
    const brief = projectSessionBrief(await rowOf(MINE), { ...packet, room });
    if (brief.handoff.status !== "ok") throw new Error("handoff failed");
    expect(brief.handoff.note?.messageId).toBe("m-new");
    expect(brief.handoff.note?.untrusted).toBe(true);
    expect(brief.handoff.searched).toBe(3);
    // None in the room: `note: null`, with how far it looked.
    const none = projectSessionBrief(await rowOf(MINE), packet);
    if (none.handoff.status !== "ok") throw new Error("handoff failed");
    expect(none.handoff.note).toBeNull();
    expect(none.handoff.searched).toBe(packet.room.items.length);
  });

  it("carries no dev-flow facts: no check jobs, no pull-request state (rules/agnostic-backend)", async () => {
    const packet = await packetOf(MINE);
    const brief = projectSessionBrief(await rowOf(MINE), {
      ...packet,
      workUnits: {
        status: "ok",
        total: 1,
        items: [
          {
            noun: "Pull request",
            glyph: "⇄",
            key: "pr-synap-backend-1",
            label: "backend#1",
            kind: "pull_request",
            url: "https://github.com/Synap-core/backend/pull/1",
            state: "open" as const,
            prState: {
              status: "unavailable" as const,
              reason: "A PR fact the brief must not carry.",
            },
          },
        ],
      },
      devboxJobs: {
        status: "ok",
        total: 1,
        items: [
          {
            job: "lane",
            repo: "synap-backend",
            sha: "abc1234",
            status: "success",
            verdict: "passed",
            gates: [{ id: "be-file", status: "green" }],
            url: null,
            at: "2026-12-18T10:00:00.000Z",
            runs: 1,
          },
        ],
      },
    });
    if (brief.workUnits.status !== "ok") throw new Error("workUnits failed");
    expect(brief.workUnits.items).toEqual([
      {
        label: "backend#1",
        kind: "pull_request",
        url: "https://github.com/Synap-core/backend/pull/1",
        state: "open",
      },
    ]);
    expect(brief).not.toHaveProperty("gates");
    expect(JSON.stringify(brief)).not.toContain("be-file");
    expect(JSON.stringify(brief)).not.toContain("must not carry");
  });

  it(`never passes ${SESSION_BRIEF_MAX_CHARS} characters, and says what it cut`, async () => {
    const packet = await packetOf(MINE);
    const row = await rowOf(MINE);
    const long = (n: number, c = "x") => c.repeat(n);
    const big = {
      ...row,
      stages: [
        {
          key: "build",
          name: long(500),
          goal: long(5_000),
          lessons: Array.from({ length: 5 }, () => long(200, "l")),
        },
      ],
    };
    const criteria = Array.from({ length: 40 }, (_, i) => ({
      key: `c${i}`,
      statement: long(1_000, "s"),
      check: { kind: "evidence" as const },
    }));
    const items = <T>(n: number, f: (i: number) => T) => ({
      status: "ok" as const,
      total: n,
      items: Array.from({ length: n }, (_, i) => f(i)),
    });
    if (packet.room.status !== "ok") throw new Error("room failed");
    const template = packet.room.items[0]!;
    const inflated: ContinuationPacket = {
      ...packet,
      session: { ...packet.session, goal: long(10_000, "g") },
      evaluation: {
        status: "ok",
        criteria,
        verdict: {
          total: 40,
          passed: 0,
          failed: 0,
          unmeasured: 40,
          requiredUnmet: 40,
          state: "incomplete",
        },
        evaluations: [],
      },
      workUnits: items(20, (i) => ({
        noun: "Pull request",
        glyph: "⇄",
        key: `pr-synap-backend-${i}`,
        label: long(400, "w"),
        kind: "pull_request",
        url: `https://github.com/Synap-core/backend/pull/${i}`,
        state: "open" as const,
      })),
      devboxJobs: items(10, (i) => ({
        job: long(100, "j"),
        repo: `repo-${i}`,
        sha: "abc1234",
        status: "failure",
        verdict: "failed" as const,
        gates: Array.from({ length: 12 }, (_, k) => ({
          id: `gate-${k}`,
          status: "red",
        })),
        url: null,
        at: "2026-12-18T10:00:00.000Z",
        runs: 1,
      })),
      userMustDecide: {
        owedSlots: items(10, (i) => ({
          noun: "Ask",
          glyph: "?",
          label: long(500, "o") + i,
          kind: "decision",
          why: long(500, "y"),
        })),
        pendingProposals: items(10, (i) => ({
          id: randomUUID(),
          title: long(500, "p") + i,
          proposalType: "entity.update",
          createdAt: null,
        })),
      },
      openRoomQuestions: items(10, (i) => ({
        messageId: randomUUID(),
        shortId: `Q-${i}`,
        text: long(500, "q"),
        askedAt: null,
        askedBy: null,
        disposition: "open" as const,
      })),
      room: {
        ...packet.room,
        items: [
          {
            ...template,
            id: "m-handoff",
            author: "agent",
            isPerson: false,
            text: `${HANDOFF_NOTE_PREFIX}, 2026-12-18)\n\n${long(400, "h")}`,
          },
        ],
      },
    };
    const brief = projectSessionBrief(big, inflated);
    console.log(`maximal brief: ${size(brief)} characters`);
    expect(size(brief)).toBeLessThanOrEqual(SESSION_BRIEF_MAX_CHARS);
    expect(brief.fit?.cap).toBe(SESSION_BRIEF_MAX_CHARS);
    expect(Object.keys(brief.fit?.omitted ?? {}).length).toBeGreaterThan(0);
    // What it cut stays honest: totals count everything, statuses stand.
    if (brief.criteria.status !== "ok") throw new Error("criteria failed");
    expect(brief.criteria.total).toBe(40);
    expect(brief.criteria.items.length).toBeGreaterThanOrEqual(1);
    if (brief.workUnits.status !== "ok") throw new Error("units failed");
    expect(brief.workUnits.total).toBe(20);
    expect(brief.workUnits.items[0]!.url).toBe(
      "https://github.com/Synap-core/backend/pull/0"
    );
    // The next move and who the session is are never cut.
    expect(brief.nextMove).toEqual(projectSessionBrief(row, packet).nextMove);
    expect(brief.session.id).toBe(MINE);
    if (brief.handoff.status !== "ok") throw new Error("handoff failed");
    expect(brief.handoff.note?.messageId).toBe("m-handoff");
  });
});

describe("brief is additive: the other reads answer as before", () => {
  it("no detail is still the full read; the values are the four", () => {
    expect(parseSessionReadDetail(undefined)).toBe("full");
    expect(parseSessionReadDetail("brief")).toBe("brief");
    expect(parseSessionReadDetail("lean")).toBe("lean");
    expect(parseSessionReadDetail("resume")).toBeNull();
  });

  it("the full packet carries no brief, and lean keeps its exact sections", async () => {
    const packet = await packetOf(MINE);
    expect(packet).not.toHaveProperty("detail");
    expect(packet).not.toHaveProperty("handoff");
    expect(Object.keys(projectLeanContinuation(packet))).toEqual([
      "version",
      "detail",
      "session",
      "nextMove",
      "userMustDecide",
      "openRoomQuestions",
      "blockedBy",
      "waitingOn",
      "workUnits",
      "room",
      "gates",
      "live",
      "stageRuns",
    ]);
    const lean = await readLeanSession(await rowOf(MINE), { userId: OWNER });
    expect(Object.keys(lean)).toEqual(["continuation", "outcomes", "cost"]);
    expect(lean.continuation.detail).toBe("lean");
  });
});
