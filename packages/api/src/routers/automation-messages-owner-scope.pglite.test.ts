/**
 * AN AUTOMATION READS WHAT ITS OWNER READS. `messages_query` was floored by the
 * run's space alone ("this space or none"), so on a team pod one member's flow
 * read another's conversation that is in no space, by id or through a record.
 *
 * Real: the jobs step and the `channel_message` target check, the one channel
 * floor and the registered entity/document floors (as the API process loads
 * them), compiled and run as SQL on PGlite. Two members, one shared space.
 *
 * And what the run reads goes where others read it (founder decision
 * eff3f76e): a conversation not shared with everybody who reads what the run
 * writes is left out, and counted (`leftOut`). In no space that is everybody
 * on the pod. A conversation from outside is its owner's alone.
 *
 * Lives in @synap/api because @synap/jobs cannot register those floors.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { executeMessagesQueryStep } from "@synap/jobs/workers/steps/messages-query.js";
import { executeOutputStep } from "@synap/jobs/workers/automation-executor.js";
// Registers the floors the step reads records and documents through.
import "../utils/object-room-floors.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const ANA = randomUUID(); // pod owner, owner of TEAM
const BEN = randomUUID(); // pod member, editor of TEAM
const ANA_AGENT = randomUUID(); // an agent Ana made: it acts for her
const TEAM = randomUUID();
const KIND = randomUUID();
const ROLE_LEAD = randomUUID();

const DEAL = randomUUID(); // a record stored in TEAM, both read it
const LEAD = randomUUID(); // Ben's, lead in TEAM, so Ana reads it
const BEN_PERSON = randomUUID(); // Ben's, in no space: only Ben reads it
const ANA_NOTE = randomUUID(); // Ana's, in no space; linked to BEN_NOTE and DEAL
const BEN_NOTE = randomUUID(); // Ben's, in no space

const DOC_DEAL = randomUUID();
const DOC_ANA = randomUUID();
const DOC_BEN = randomUUID();

const CH_ANA = randomUUID(); // Ana's thread about DEAL, no space
const CH_BEN = randomUUID(); // Ben's thread about DEAL, no space
const CH_BEN_TEAM = randomUUID(); // Ben's private thread, stored in TEAM
const CH_TEAM = randomUUID(); // TEAM's shared channel about DEAL
const CH_BEN_DM = randomUUID(); // Ben's inbound conversation with BEN_PERSON
const CH_LEAD = randomUUID(); // inbound conversation with LEAD, in TEAM

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const ctx = () => ({
  trigger: { payload: {}, subject: null },
  steps: {},
  automation: { id: "auto-1", state: {} },
});

type Out = {
  channelId: string | null;
  messages: Array<{ content: string }>;
  documents?: Array<{ documentId: string }>;
};
const read = async (
  owner: string,
  space: string | null,
  data: Parameters<typeof executeMessagesQueryStep>[0]
) =>
  (await executeMessagesQueryStep(
    data,
    ctx() as never,
    space,
    owner
  )) as unknown as Out;

const said = (out: Out) => out.messages.map((m) => m.content).sort();

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  for (const [id, role] of [
    [ANA, "owner"],
    [BEN, "member"],
  ] as const) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), id, role]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [ANA_AGENT, `${ANA_AGENT}@agent.example.test`, ANA]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Team',$2,'{}'::jsonb)`,
    [TEAM, ANA]
  );
  for (const [user, role] of [
    [ANA, "owner"],
    [BEN, "editor"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), TEAM, user, role]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id) values
       ($1,'person','Person','kind','system','pod',true,'{}'::jsonb,null),
       ($2,'lead','Lead','role','workspace','workspace',true,'{}'::jsonb,null)`,
    [KIND, ROLE_LEAD]
  );

  for (const [id, user, space, documentId] of [
    [DEAL, ANA, TEAM, DOC_DEAL],
    [LEAD, BEN, null, null],
    [BEN_PERSON, BEN, null, null],
    [ANA_NOTE, ANA, null, DOC_ANA],
    [BEN_NOTE, BEN, null, DOC_BEN],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, document_id, properties, system_data)
       values ($1,$2,$3,$4,'person','e',$5,'{}'::jsonb,'{}'::jsonb)`,
      [id, user, space, KIND, documentId]
    );
  }
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties)
     values ($1,$2,$3,$4,$5,'{}'::jsonb)`,
    [randomUUID(), LEAD, ROLE_LEAD, BEN, TEAM]
  );
  for (const [id, user, space] of [
    [DOC_DEAL, ANA, TEAM],
    [DOC_ANA, ANA, null],
    [DOC_BEN, BEN, null],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title) values ($1,$2,$3,'d')`,
      [id, user, space]
    );
  }
  for (const other of [BEN_NOTE, DEAL]) {
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id)
       values ($1,null,'entity',$2,'entity',$3)`,
      [randomUUID(), ANA_NOTE, other]
    );
  }

  for (const [id, user, space, type, about, text] of [
    [CH_ANA, ANA, null, "thread", DEAL, "ana-own"],
    [CH_BEN, BEN, null, "thread", DEAL, "ben-own"],
    [CH_BEN_TEAM, BEN, TEAM, "thread", DEAL, "ben-team-private"],
    [CH_TEAM, BEN, TEAM, "group", DEAL, "team-shared"],
    [CH_BEN_DM, BEN, null, "external", BEN_PERSON, "ben-dm"],
    [CH_LEAD, BEN, TEAM, "external", LEAD, "lead-inbound"],
  ] as const) {
    await q(
      `insert into channels (id, user_id, workspace_id, title, channel_type, status, context_object_type, context_object_id, metadata)
       values ($1,$2,$3,'c',$4,'active','entity',$5,'{}'::jsonb)`,
      [id, user, space, type, about]
    );
    await q(
      `insert into messages (id, channel_id, role, content, ephemeral, timestamp)
       values ($1,$2,'user',$3,false,now())`,
      [randomUUID(), id, text]
    );
  }
});

const ALL = { subjectEntityId: DEAL, scope: "all-channels" };

describe("by id", () => {
  it("never another member's conversation in no space, in a space run or not", async () => {
    for (const space of [TEAM, null]) {
      await expect(read(ANA, space, { channelId: CH_BEN })).rejects.toThrow(
        /not visible/
      );
    }
  });

  it("an agent's automation never reads its person's own conversation in no space", async () => {
    // Both floors hold: the agent's own and its person's. Ana reads CH_ANA;
    // the agent she made does not.
    for (const space of [TEAM, null]) {
      await expect(
        read(ANA_AGENT, space, { channelId: CH_ANA })
      ).rejects.toThrow(/not visible/);
    }
  });

  it("nor their private channel in a space both are in", async () => {
    await expect(read(ANA, TEAM, { channelId: CH_BEN_TEAM })).rejects.toThrow(
      /not visible/
    );
  });

  it("the owner's own is read, then left out: somebody else reads the run", async () => {
    for (const [owner, space, channelId] of [
      [ANA, null, CH_ANA],
      [BEN, TEAM, CH_BEN],
    ] as const) {
      const out = await read(owner, space, { channelId });
      expect(said(out)).toEqual([]);
      expect(
        (out as { leftOut?: { conversations: number } }).leftOut?.conversations
      ).toBe(1);
    }
  });
});

describe("through a record", () => {
  it("gathers the channels everybody there reads, never the other member's", async () => {
    // Each one's own is left out: the other one reads what the run writes.
    expect(said(await read(ANA, TEAM, ALL))).toEqual(["team-shared"]);
    expect(said(await read(BEN, TEAM, ALL))).toEqual(["team-shared"]);
    expect(said(await read(ANA, null, ALL))).toEqual([]);
  });

  it("another member's inbound conversation with their own contact is not read", async () => {
    const data = { subjectEntityId: BEN_PERSON };
    expect(await read(ANA, TEAM, data)).toMatchObject({ channelId: null });
    // Their own, left out: Ana reads what the run writes in TEAM.
    expect(said(await read(BEN, TEAM, data))).toEqual([]);
  });

  it("an inbound conversation stays its owner's, even on a record the other reads", async () => {
    const out = await read(ANA, TEAM, { subjectEntityId: LEAD });
    expect(out.channelId).toBe(null);
    expect(said(out)).toEqual([]);
  });
});

describe("linked documents", () => {
  const data = { subjectEntityId: ANA_NOTE, includeDocuments: true };
  const docs = (out: Out) =>
    (out.documents ?? []).map((d) => d.documentId).sort();

  it("follow the owner's own read rule and everybody's in the space, subject and linked records alike", async () => {
    // Each one's note is kept in no space: theirs, not the space's.
    expect(docs(await read(ANA, TEAM, data))).toEqual([DOC_DEAL]);
    expect(docs(await read(BEN, TEAM, data))).toEqual([DOC_DEAL]);
  });
});

describe("channel_message to an explicit channel", () => {
  it("refuses another member's conversation in no space", async () => {
    await expect(
      executeOutputStep(
        {
          outputType: "channel_message",
          config: { channelId: CH_BEN, content: "x" },
        },
        ctx() as never,
        TEAM,
        {
          automationRunId: "run-1",
          automationId: "auto-1",
          chainDepth: 0,
          rootRunId: "run-1",
          chainAutomationIds: [],
        },
        ANA,
        ANA,
        { nodeId: "n", stepRunId: "s" },
        null
      )
    ).rejects.toThrow(/not reachable/);
  });
});
