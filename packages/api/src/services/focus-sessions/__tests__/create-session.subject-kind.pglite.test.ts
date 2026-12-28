/**
 * A start of a playbook that REQUIRES a record names one OF ITS KIND, as a run
 * does. (One that can do without takes any, and its steps leave it alone:
 * `create-session.birth-stage-status.pglite.test.ts`.)
 *
 * "Qualify a lead" started on a company with no such role used to start, and
 * its steps then moved the wrong record. A record named only in `params` was
 * no subject at all: nothing asked what it is, and no list knew the run was
 * about it.
 *
 * Real, on PGlite: `createFocusSession`, the read floors, the kind check and
 * the fill. Given: the approval (it would file the start as a proposal), the
 * session's room, realtime.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../ensure-session-channel.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureSessionChannel: async () => null,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));

import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { createFocusSession } from "../create-session.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
const STRANGER = randomUUID();
const HOME = randomUUID();
const OTHER_SPACE = randomUUID();
const THEIRS = randomUUID();

const q = <T>(sql: string, params: unknown[] = []) =>
  h.client!.query<T>(sql, params);

const entity = async (type: string, owner = OWNER, space = HOME) => {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties, created_at) values ($1, $2, $3, $4, (select id from profiles where slug = $4), 'A record', '{}'::jsonb, now())`,
    [id, owner, space, type]
  );
  return id;
};
const wear = (id: string, role: string, space: string, by = OWNER) =>
  q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, properties, created_at, updated_at) values ($1, $2, (select id from profiles where slug = $3), $4, $5, 'new', '{}'::jsonb, now(), now())`,
    [randomUUID(), id, role, by, space]
  );
const playbook = async (name: string, kind: string | null, params: unknown) => {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, name, created_by, workspace_id, status, scope, executor, goal_template, version, criteria, stages, params, expected_outputs, subject_profile, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, 'active', 'session', 'is-agent', 'Do it', 1, '[]'::jsonb, '[]'::jsonb, $5::jsonb, '[]'::jsonb, $6::jsonb, '{}'::jsonb, now(), now())`,
    [
      id,
      name,
      OWNER,
      HOME,
      JSON.stringify(params),
      kind ? JSON.stringify({ profileSlug: kind }) : null,
    ]
  );
  return id;
};

let qualify: string;
let bill: string;
let ship: string;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human'), ($2, 'b@x.test', 'Agent', 'agent'), ($3, 'c@x.test', 'Stranger', 'human')`,
    [OWNER, AGENT, STRANGER]
  );
  for (const [space, owner] of [
    [HOME, OWNER],
    [OTHER_SPACE, OWNER],
    [THEIRS, STRANGER],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'S', $2)`,
      [space, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), space, owner]
    );
  }
  for (const [slug, kind, wornBy] of [
    ["person", "kind", null],
    ["company", "kind", null],
    ["memo", "kind", null],
    ["invoice", "kind", null],
    ["feature", "kind", null],
    ["lead", "role", "{person,company}"],
  ]) {
    await q(
      `insert into profiles (id, slug, display_name, workspace_id, user_id, is_active, profile_kind, applicable_kinds) values ($1, $2, $2, $3, $4, true, $5, $6::text[])`,
      [randomUUID(), slug, HOME, OWNER, kind, wornBy]
    );
  }
  qualify = await playbook("Qualify a lead", "lead", [
    { name: "lead", type: "entity", label: "Lead", required: true },
  ]);
  bill = await playbook("Bill a client", "invoice", [
    { name: "invoice", type: "entity", required: true },
    { name: "job", type: "entity" },
  ]);
  ship = await playbook("Ship a change", "feature", [
    { name: "feature", type: "entity" },
  ]);
}, 120_000);

const start = async (
  templateId: string,
  over: Record<string, unknown> = {},
  agentUserId: string | null = AGENT
) => {
  const goal = `Outcome ${randomUUID()}`;
  const said = await createFocusSession({
    templateId,
    goal,
    userId: OWNER,
    agentUserId,
    matchTemplate: false,
    forceCreate: true,
    ...over,
  } as unknown as Parameters<typeof createFocusSession>[0]).then(
    (r) => r.status as string,
    (e: Error) => e.message
  );
  const { rows } = await q<{ subject: string | null }>(
    `select subject_entity_id as subject from focus_sessions where goal = $1`,
    [goal]
  );
  return { said, stored: rows.map((r) => r.subject) };
};

describe("a start on a record that is not of the playbook's kind", () => {
  it("is refused, nothing stored: what it is, what is needed, how to make one", async () => {
    const r = await start(bill, { subjectEntityId: await entity("memo") });
    expect(r.stored).toEqual([]);
    expect(r.said).toBe(
      '"Bill a client" works on one invoice, and the record you named is a "memo". Nothing was started. Use one that fits from elsewhere in the pod, else make it from what the person told you (synap_create_entity, profileSlug "invoice"); then start with its id as subjectEntityId.'
    );
  });

  it("a person reads it in their words, with no tool named", async () => {
    const r = await start(
      bill,
      { subjectEntityId: await entity("memo") },
      null
    );
    expect(r.stored).toEqual([]);
    expect(r.said).toContain("Pick a");
    expect(r.said).not.toContain("synap_");
  });

  it("a role: one that may wear it is given it, another is told which kinds may", async () => {
    const person = await start(qualify, {
      subjectEntityId: await entity("person"),
    });
    expect(person.stored).toEqual([]);
    expect(person.said).toContain(
      'If it is one, give it the role "lead" (synap_attach_facet) and start again. If not, use one'
    );
    const memo = await start(qualify, {
      subjectEntityId: await entity("memo"),
    });
    expect(memo.stored).toEqual([]);
    expect(memo.said).not.toContain("If it is one");
    expect(memo.said).toContain(
      'give it the role "lead" (synap_create_entity with profileSlug "person" or "company", then synap_attach_facet)'
    );
    // Said the same when no record is named at all.
    expect((await start(qualify)).said).toContain(
      'with profileSlug "person" or "company"'
    );
  });

  it("a role of the same name the person may not see, or a retired one, names no kind", async () => {
    const others = [randomUUID(), randomUUID()];
    await q(
      `insert into profiles (id, slug, display_name, workspace_id, user_id, is_active, profile_kind, applicable_kinds) values ($1, 'lead', 'lead', $3, $4, true, 'role', '{secret-kind}'), ($2, 'lead', 'lead', $5, $6, false, 'role', '{retired-kind}')`,
      [others[0], others[1], THEIRS, STRANGER, OTHER_SPACE, OWNER]
    );
    try {
      const memo = await start(qualify, {
        subjectEntityId: await entity("memo"),
      });
      for (const { said } of [memo, await start(qualify)])
        expect(said).toContain(
          '(synap_create_entity with profileSlug "person" or "company", then'
        );
    } finally {
      await q(`delete from profiles where id in ($1, $2)`, others);
    }
  });

  it("where the record is not required, any is taken, and none", async () => {
    const memo = await entity("memo");
    expect(await start(ship, { subjectEntityId: memo })).toEqual({
      said: "created",
      stored: [memo],
    });
    expect(await start(ship)).toEqual({ said: "created", stored: [null] });
  });
});

describe("a start on a record of the playbook's kind", () => {
  it("is taken, a role given in another space of the caller's included", async () => {
    const invoice = await entity("invoice");
    expect(await start(bill, { subjectEntityId: invoice })).toEqual({
      said: "created",
      stored: [invoice],
    });
    for (const space of [HOME, OTHER_SPACE]) {
      const lead = await entity("company");
      await wear(lead, "lead", space);
      expect(await start(qualify, { subjectEntityId: lead })).toEqual({
        said: "created",
        stored: [lead],
      });
    }
  });

  it("a role given in a space the caller does not read does not count", async () => {
    const company = await entity("company");
    await wear(company, "lead", THEIRS, STRANGER);
    const r = await start(qualify, { subjectEntityId: company });
    expect(r.stored).toEqual([]);
    expect(r.said).toContain('the record you named is a "company"');
  });
});

describe("a record named only in the params", () => {
  it("is what the session is about", async () => {
    const invoice = await entity("invoice");
    const r = await start(bill, { params: { invoice } });
    expect(r).toEqual({ said: "created", stored: [invoice] });
  });

  it("is asked its kind, and whether the caller may see it", async () => {
    const wrong = await start(bill, {
      params: { invoice: await entity("memo") },
    });
    expect(wrong.stored).toEqual([]);
    expect(wrong.said).toContain('the record you named is a "memo"');

    const theirs = await entity("invoice", STRANGER, THEIRS);
    const unseen = await start(bill, { params: { invoice: theirs } });
    expect(unseen.stored).toEqual([]);
    expect(unseen.said).toBe(`No entity ${theirs} you can access`);
  });

  it("CONTROL: another record of the params is never the subject", async () => {
    const [invoice, job] = [await entity("invoice"), await entity("memo")];
    expect(await start(bill, { params: { job, invoice } })).toEqual({
      said: "created",
      stored: [invoice],
    });
    const only = await start(bill, { params: { job } });
    expect(only.stored).toEqual([]);
    expect(only.said).toContain("none was named");
  });
});
