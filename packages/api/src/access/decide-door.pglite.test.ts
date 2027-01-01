/**
 * `decideDoor` on PGlite, through the real readers it reuses. Each block pairs
 * the answer with a caller or a row that gets another one, so an answer that
 * ignores its input is red. OWNER owns the space; VIEWER only reads it.
 *
 * NOT COVERED: the roles table (#3135, not on main) and the approval gate.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { grantOfScope } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { decideDoor, type DoorCaller } from "./decide-door.js";
import type { DoorAct, DoorRule } from "./door-rule.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = randomUUID();
const VIEWER = randomUUID();
const OUTSIDER = randomUUID();
const AGENT = randomUUID();
const SPACE = randomUUID();
const RECORD = randomUUID();
const OWN_RECORD = randomUUID(); // VIEWER's own, in no space
const ASKS_FIRST = randomUUID();
const OPEN_SESSION = randomUUID();

const person = (userId: string): DoorCaller => ({
  kind: "person",
  userId,
  grant: null,
});
const agent = (sessionId: string | null = null): DoorCaller => ({
  kind: "agent",
  userId: OWNER,
  agentUserId: AGENT,
  grant: null,
  sessionId,
});

const onRecord = (act: DoorAct): DoorRule => ({
  class: "governed",
  act,
  target: { on: "row", table: "entities", field: "id" },
});
const onSession = (cls: "bookkeeping"): DoorRule => ({
  class: cls,
  target: { on: "row", table: "focus_sessions", field: "id" },
});
const readRecord: DoorRule = {
  class: "read",
  target: { on: "row", table: "entities", field: "id" },
};
const answer = async (c: DoorCaller, r: DoorRule, input: unknown) => {
  const { verdict, reason } = await decideDoor(c, r, input);
  return `${verdict}: ${reason}`;
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type] of [
    [OWNER, "human"],
    [VIEWER, "human"],
    [OUTSIDER, "human"],
    [AGENT, "agent"],
  ])
    await q(`insert into users (id, email, user_type) values ($1, $2, $3)`, [
      id,
      `${id}@t`,
      type,
    ]);
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'space', '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [VIEWER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
      [SPACE, user, role]
    );
  for (const [id, user, space] of [
    [RECORD, OWNER, SPACE],
    [OWN_RECORD, VIEWER, null],
  ])
    await q(
      `insert into entities (id, user_id, workspace_id, title) values ($1, $2, $3, 'r')`,
      [id, user, space]
    );
  for (const [id, metadata] of [
    [ASKS_FIRST, { governance: { forceProposeWrites: true } }],
    [OPEN_SESSION, {}],
  ] as const)
    await q(
      `insert into focus_sessions (id, user_id, metadata) values ($1, $2, $3::jsonb)`,
      [id, OWNER, JSON.stringify(metadata)]
    );
}, 120_000);

describe("a write on a stored row", () => {
  const change = onRecord("record.change");

  it("the space's owner goes ahead, a viewer and an outsider do not", async () => {
    const input = { id: RECORD };
    expect(await answer(person(OWNER), change, input)).toBe(
      "go ahead: may_act"
    );
    for (const who of [VIEWER, OUTSIDER])
      expect(await answer(person(who), change, input)).toBe(
        "refuse: may_not_act"
      );
  });

  it("the row's place is the stored one, never the request's", async () => {
    expect(
      await answer(person(OUTSIDER), change, {
        id: RECORD,
        workspaceId: null,
        ownerId: OUTSIDER,
        userId: OUTSIDER,
      })
    ).toBe("refuse: may_not_act");
  });

  it("a list answers per row, and the strictest is the answer", async () => {
    expect(
      await decideDoor(person(VIEWER), change, { id: [OWN_RECORD, RECORD] })
    ).toEqual({
      verdict: "refuse",
      reason: "may_not_act",
      rows: [
        { id: OWN_RECORD, verdict: "go ahead", reason: "may_act" },
        { id: RECORD, verdict: "refuse", reason: "may_not_act" },
      ],
    });
  });

  it("what main cannot answer is unknown, while a sure refusal stays one", async () => {
    const input = { id: RECORD };
    const del = onRecord("record.delete");
    expect(await answer(person(OWNER), del, input)).toBe(
      "unknown: role_table_missing"
    );
    expect(await answer(person(VIEWER), del, input)).toBe(
      "refuse: may_not_act"
    );
    expect(
      await answer(person(VIEWER), onRecord("comment.create"), input)
    ).toBe("unknown: role_table_missing");
  });

  it("no id, a bad one, a missing row, an unknown table", async () => {
    const at = (input: unknown, rule = change) =>
      answer(person(OWNER), rule, input);
    expect(await at({})).toBe("unknown: target_not_named");
    expect(await at({ id: [RECORD, "a title"] })).toBe(
      "unknown: target_invalid"
    );
    expect(await at({ id: randomUUID() })).toBe("unknown: target_missing");
    expect(
      await at(
        { id: RECORD },
        { ...change, target: { on: "row", table: "nope", field: "id" } }
      )
    ).toBe("unknown: table_unknown");
  });

  it("a limited key's write is unknown; a full key's is the gate's", async () => {
    const key = (permissions: string[]): DoorCaller => ({
      kind: "key",
      userId: OWNER,
      grant: grantOfScope({ permissions }),
    });
    const input = { id: RECORD };
    expect(await answer(key(["entity.update"]), change, input)).toBe(
      "unknown: key_limits"
    );
    expect(await answer(key(["*"]), change, input)).toBe(
      "unknown: gate_decides"
    );
  });
});

describe("the session's rule binds an AI, not a person", () => {
  const change = onRecord("record.change");
  const input = { id: RECORD };

  it("asks first: ask; an open session: the gate decides", async () => {
    expect(await answer(agent(ASKS_FIRST), change, input)).toBe(
      "ask: session_asks_first"
    );
    expect(await answer(agent(OPEN_SESSION), change, input)).toBe(
      "unknown: gate_decides"
    );
    expect(
      await answer({ ...person(OWNER), sessionId: ASKS_FIRST }, change, input)
    ).toBe("go ahead: may_act");
  });

  it("the door's own word wins over its class", async () => {
    expect(
      await answer(agent(ASKS_FIRST), { ...change, asksFirst: "refuse" }, input)
    ).toBe("refuse: session_asks_first");
  });
});

describe("an automation stamped to ask first", () => {
  const change = onRecord("record.change");
  const input = { id: RECORD };
  const stamped = (c: DoorCaller): DoorCaller => ({ ...c, asksFirst: true });

  it("turns a yes into an ask, its owner's too, and nothing else", async () => {
    expect(await answer(stamped(person(OWNER)), change, input)).toBe(
      "ask: automation_asks_first"
    );
    expect(await answer(stamped(agent()), change, input)).toBe(
      "ask: automation_asks_first"
    );
    expect(await answer(stamped(person(VIEWER)), change, input)).toBe(
      "refuse: may_not_act"
    );
    expect(await answer(stamped(person(OWNER)), readRecord, input)).toBe(
      "go ahead: may_read"
    );
    // Control: the same callers, not stamped.
    expect(await answer(person(OWNER), change, input)).toBe(
      "go ahead: may_act"
    );
    expect(await answer(agent(), change, input)).toBe("unknown: gate_decides");
  });
});

describe("a write on a goal is judged by its project", () => {
  const MEMBER = randomUUID(); // on the project, with no role in the space
  const SPACE_PROJECT = randomUUID();
  const SOLO_PROJECT = randomUUID(); // in no space, VIEWER's
  const SPACE_GOAL = randomUUID(); // started by VIEWER, in OWNER's space
  const SOLO_GOAL = randomUUID(); // started by OWNER, in VIEWER's project
  const change: DoorRule = {
    class: "governed",
    act: "record.change",
    target: { on: "row", table: "project_tracks", field: "trackId" },
  };
  const input = (id: string) => ({ trackId: id });

  beforeAll(async () => {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [MEMBER, `${MEMBER}@t`]
    );
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'P')`,
      [SPACE_PROJECT, OWNER, SPACE]
    );
    await q(`insert into projects (id, user_id, name) values ($1, $2, 'S')`, [
      SOLO_PROJECT,
      VIEWER,
    ]);
    await q(
      `insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), $1, $2, 'editor')`,
      [SPACE_PROJECT, MEMBER]
    );
    for (const [id, project, starter] of [
      [SPACE_GOAL, SPACE_PROJECT, VIEWER],
      [SOLO_GOAL, SOLO_PROJECT, OWNER],
    ])
      await q(
        `insert into project_tracks (id, project_id, user_id, name) values ($1, $2, $3, 'G')`,
        [id, project, starter]
      );
  });

  it("who may write in the project's space may; a viewer, a project member and an outsider may not", async () => {
    expect(await answer(person(OWNER), change, input(SPACE_GOAL))).toBe(
      "go ahead: may_act"
    );
    for (const who of [VIEWER, MEMBER, OUTSIDER])
      expect(await answer(person(who), change, input(SPACE_GOAL))).toBe(
        "refuse: may_not_act"
      );
  });

  it("the starter of a goal is attribution, not the owner", async () => {
    // VIEWER started SPACE_GOAL and is refused; OWNER started SOLO_GOAL and is
    // refused too: only the project's place counts.
    expect(await answer(person(VIEWER), change, input(SPACE_GOAL))).toBe(
      "refuse: may_not_act"
    );
    expect(await answer(person(OWNER), change, input(SOLO_GOAL))).toBe(
      "refuse: may_not_act"
    );
  });

  it("a goal of a project in no space follows the project's owner", async () => {
    expect(await answer(person(VIEWER), change, input(SOLO_GOAL))).toBe(
      "go ahead: may_act"
    );
    expect(await answer(person(OUTSIDER), change, input(SOLO_GOAL))).toBe(
      "refuse: may_not_act"
    );
  });

  it("a list of goals answers per goal, and a missing goal is unknown", async () => {
    const missing = randomUUID();
    expect(
      await decideDoor(person(OWNER), change, {
        trackId: [SPACE_GOAL, SOLO_GOAL, missing],
      })
    ).toEqual({
      verdict: "refuse",
      reason: "may_not_act",
      rows: [
        { id: SPACE_GOAL, verdict: "go ahead", reason: "may_act" },
        { id: SOLO_GOAL, verdict: "refuse", reason: "may_not_act" },
        { id: missing, verdict: "unknown", reason: "target_missing" },
      ],
    });
  });
});

describe("the other classes", () => {
  it("read: who reads the row, and who does not", async () => {
    expect(await answer(person(VIEWER), readRecord, { id: RECORD })).toBe(
      "go ahead: may_read"
    );
    expect(await answer(person(OUTSIDER), readRecord, { id: RECORD })).toBe(
      "refuse: may_not_read"
    );
  });

  it("person-only: an AI is refused, a person is not", async () => {
    const own: DoorRule = { class: "person-only", target: { on: "own" } };
    expect(await answer(agent(), own, {})).toBe("refuse: person_only");
    expect(await answer(person(OWNER), own, {})).toBe("go ahead: own");
  });

  it("admin: owning a space is not administering the pod", async () => {
    expect(
      await answer(person(OWNER), { class: "admin", target: { on: "pod" } }, {})
    ).toBe("refuse: not_pod_admin");
  });

  it("bookkeeping: the run's own row only", async () => {
    const progress = onSession("bookkeeping");
    const run = agent(ASKS_FIRST);
    expect(await answer(run, progress, { id: ASKS_FIRST })).toBe(
      "go ahead: own_run"
    );
    expect(await answer(run, progress, { id: OPEN_SESSION })).toBe(
      "unknown: not_own_run"
    );
  });
});

it("a reader that fails is unknown, never thrown", async () => {
  await h.client!.exec(`alter table entities rename to entities_gone`);
  try {
    expect(await answer(person(OWNER), readRecord, { id: RECORD })).toBe(
      "unknown: reader_failed"
    );
  } finally {
    await h.client!.exec(`alter table entities_gone rename to entities`);
  }
});
