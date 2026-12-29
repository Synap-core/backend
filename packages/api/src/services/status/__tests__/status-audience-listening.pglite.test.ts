/**
 * The live-update audience, on real SQL (PGlite): the read rule is asked only
 * for the accounts the realtime server says are listening, people and agents
 * alike, and for every account when that set cannot be read. "Asked" is
 * observed on the wire: the read rule binds the reader's id.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual, getDb: async () => holder.db };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  entityAudience,
  listeningUserIds,
  statusAudience,
} from "../status-floor.js";

const PERSON = "user-person";
const AGENT = "user-agent";
/** A person with no seat anywhere: may not read. */
const STRANGER = "user-stranger";
const SESSION = randomUUID();
const SPACE = randomUUID();
const KIND = randomUUID();
const ROLE = randomUUID();
/** Pod-wide, roled in the person's space. */
const LIVE = randomUUID();
/** The same, soft-deleted. */
const DELETED = randomUUID();

let client: PGlite;
const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
/** Every value bound by a query since the last reset. */
let bound: unknown[] = [];

beforeAll(async () => {
  client = new PGlite();
  // Every table of the schema: the floor joins widely.
  await client.exec(pgliteAllTablesDdl());
  holder.db = drizzle(client, {
    schema,
    logger: { logQuery: (_sql, params) => bound.push(...params) },
  });

  await q(`insert into users (id, email) values ($1, $2)`, [
    PERSON,
    `${PERSON}@example.test`,
  ]);
  await q(`insert into users (id, email) values ($1, $2)`, [
    STRANGER,
    `${STRANGER}@example.test`,
  ]);
  // An agent holds no seat: it reads through the person who made it.
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
    [AGENT, `${AGENT}@example.test`, PERSON]
  );
  await q(
    `insert into workspaces (id, owner_id, name, workspace_type) values ($1, $2, 'Space', 'team')`,
    [SPACE, PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), SPACE, PERSON]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title) values ($1, $2, $3, 'S')`,
    [SESSION, PERSON, SPACE]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, 'task', 'Task', 'kind', 'pod')`,
    [KIND]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, 'client', 'Client', 'role', 'workspace')`,
    [ROLE]
  );
  for (const [id, deleted] of [
    [LIVE, false],
    [DELETED, true],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, created_at, updated_at, deleted_at)
       values ($1, $2, null, $3, 'task', 'A task', '{}'::jsonb, now(), now(), ${deleted ? "now()" : "null"})`,
      [id, PERSON, KIND]
    );
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'active', 'active', now(), now())`,
      [randomUUID(), id, ROLE, PERSON, SPACE]
    );
  }
});

/** The realtime server's answer to "who is listening". */
let listeners: () => Promise<unknown>;
const listening = (...userIds: string[]) => {
  listeners = async () => ({ ok: true, json: async () => ({ userIds }) });
};

describe("the live-update audience asks the listening accounts", () => {
  const fetchMock = vi.fn((_url: string, _init?: RequestInit) => listeners());
  beforeEach(() => {
    bound = [];
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("BRIDGE_SECRET", "s3cret");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    ["a live entity", LIVE, false],
    ["a deleted entity", DELETED, true],
  ])(
    "%s: a listening agent that may read is in; a listening stranger is not",
    async (_n, id, deleted) => {
      listening(AGENT, STRANGER);
      expect(await entityAudience(id, { deleted })).toEqual([AGENT]);
      expect(bound).toContain(STRANGER);
      // Not listening: may read, but is not asked. (The agent reads through
      // the person, so the person's id is bound by the agent's own question:
      // the audience is what shows the person was left out.)
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toMatch(/\/bridge\/listeners$/);
      expect(init?.headers).toMatchObject({ "X-Bridge-Secret": "s3cret" });
    }
  );

  it("an account that is not listening is not asked", async () => {
    listening(PERSON);
    expect(await entityAudience(LIVE)).toEqual([PERSON]);
    expect(bound).toContain(PERSON);
    expect(bound).not.toContain(STRANGER);
    expect(bound).not.toContain(AGENT);
  });

  it("nobody listening: nobody is asked", async () => {
    listening();
    expect(await entityAudience(LIVE)).toEqual([]);
    expect(bound).toEqual([]);
  });

  it.each([
    ["realtime is down", async () => Promise.reject(new Error("refused"))],
    ["realtime has no such route", async () => ({ ok: false, status: 404 })],
    [
      "the answer is not a list of ids",
      async () => ({ ok: true, json: async () => ({}) }),
    ],
  ])("%s: every account is asked", async (_n, answer) => {
    listeners = answer;
    expect((await entityAudience(LIVE)).sort()).toEqual([AGENT, PERSON].sort());
    expect(bound).toContain(STRANGER);
  });

  const askedAbout = (id: string) => bound.filter((v) => v === id).length;

  it("an account that connects during the checks is asked, and nobody twice", async () => {
    listening(STRANGER);
    await entityAudience(LIVE);
    const once = askedAbout(STRANGER);
    bound = [];
    listeners = async () => {
      listening(STRANGER, PERSON);
      return { ok: true, json: async () => ({ userIds: [STRANGER] }) };
    };
    expect(await entityAudience(LIVE)).toEqual([PERSON]);
    expect(askedAbout(STRANGER)).toBe(once);
  });

  it("an account that connects while the push waits its turn is asked", async () => {
    const slot = { type: "slot" as const, id: `${SESSION}/waiting` };
    let release!: () => void;
    const turn = new Promise<void>((resolve) => (release = resolve));
    listening(STRANGER);
    const audience = statusAudience(slot, turn);
    await vi.waitFor(() => expect(bound).toContain(STRANGER));
    // Time enough for a second read that did not wait.
    await new Promise((resolve) => setTimeout(resolve, 200));
    listening(STRANGER, PERSON);
    release();
    expect(await audience).toEqual([PERSON]);
  });

  it("the list turning unreadable after the checks: the others are asked", async () => {
    listeners = async () => {
      listeners = async () => Promise.reject(new Error("refused"));
      return { ok: true, json: async () => ({ userIds: [STRANGER] }) };
    };
    expect((await entityAudience(LIVE)).sort()).toEqual([AGENT, PERSON].sort());
  });

  it("concurrent callers share the next request, never one already sent", async () => {
    const answers: Array<(userId: string) => void> = [];
    listeners = () =>
      new Promise((resolve) => {
        answers.push((userId) =>
          resolve({ ok: true, json: async () => ({ userIds: [userId] }) })
        );
      });
    const first = listeningUserIds();
    const second = listeningUserIds();
    const third = listeningUserIds();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    answers[0]!("before");
    expect(await first).toEqual(["before"]);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    // Asked while the second request is on the wire: the third's answer.
    const late = listeningUserIds();
    answers[1]!("after");
    expect(await second).toEqual(["after"]);
    expect(await third).toEqual(["after"]);
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[2]!("later");
    expect(await late).toEqual(["later"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("a reader who connects within the memo's lifetime is heard", async () => {
    const slot = { type: "slot" as const, id: `${SESSION}/brief` };
    listening(STRANGER);
    expect(await statusAudience(slot)).toEqual([]);
    bound = [];
    listening(STRANGER, PERSON);
    expect(await statusAudience(slot)).toEqual([PERSON]);
    // The stranger's answer is reused: the floor was not asked again.
    expect(bound).not.toContain(STRANGER);
  });
});
