/**
 * The pod's maps (`kinds.map`, `data.map`, `engine.map`, frame contract 17)
 * on PGlite, through the REAL frame read table (`runFrameReadOp`), the REAL
 * procedures each composes (`profiles.list`, `entities.countByProfileAll`,
 * `relationDefs.list`, `graph.getSystemMapEntityGraph`,
 * `playbooks.listAllPage`, `automations.list`) and the real access floors
 * (`scopedDb` for links and tools, `userVisibleWhere` for capabilities).
 *
 *   W   Alice's space. WB  Bob's alone: Alice has no role there.
 *
 * Rows, each ruling out a wrong outcome:
 *  - kinds.map: Alice reads the system kinds and her space's kind, with her
 *    own counts, and the relation person → company; Bob's kind in WB and
 *    the relation to it are not there (rules out "a map shows every kind of
 *    the pod" and "an edge reveals a hidden kind");
 *  - data.map: Alice's things and the link between them, no preview; Bob's
 *    thing in WB and the link Bob made to it are not there; `kind` narrows
 *    to one kind (rules out "the param is ignored");
 *  - engine.map: Alice's playbook, the automation that runs it and the tool
 *    it is granted; Bob's playbook and the tool of WB granted to Alice's
 *    playbook are not there (rules out "a grant row reveals a tool the
 *    viewer cannot read");
 *  - a viewer with no user: refused, nothing answered.
 *
 * Stubbed: `db`/`getDb` → a PGlite drizzle over every schema table; the event
 * repository (no-op); the read-only and audit middlewares (pass-through).
 * Not seen: production Postgres plans, the frame door's declaration check
 * (covered by `frame-read.pglite.test.ts` for every op alike).
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  return { ...actual, db, getDb: async () => db, eventRepository: noop };
});
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";
import type {
  DataKindsAnswer,
  DataMapAnswer,
  EngineMapAnswer,
  KindsMapAnswer,
} from "@synap-core/types/cell-bridge";

const ALICE = randomUUID();
const BOB = randomUUID();
const W = randomUUID();
const WB = randomUUID();
const P_PERSON = randomUUID();
const P_COMPANY = randomUUID();
const P_LEAD = randomUUID(); // Alice's space kind
const P_SECRET = randomUUID(); // Bob's space kind
const D_WORKS = randomUUID();
const ADA = randomUUID();
const ACME = randomUUID();
const HIDDEN = randomUUID(); // Bob's person in WB
const PB = randomUUID();
const PB_BOB = randomUUID();
const AU = randomUUID();
const AU_EV = randomUUID(); // reacts to an event (frame contract 25)
const PB_HAND = randomUUID(); // no automation starts it: a person does
const TOOL = randomUUID();
const TOOL_BOB = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const asAlice = { authenticated: true, userId: ALICE, workspaceId: null };
const read = (
  op: "kinds.map" | "data.map" | "engine.map" | "data.kinds",
  p = {}
) => runFrameReadOp(asAlice as unknown as Context, op, p, null);

beforeAll(async () => {
  // The read table imports its routers (and so the database) lazily: load
  // the stood-in database first, so its PGlite exists.
  await import("@synap/database");
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb), ($3,'WB',$4,'{}'::jsonb)`,
    [W, ALICE, WB, BOB]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner'), ($3,$4,'owner')`,
    [W, ALICE, WB, BOB]
  );
  await q(
    `insert into profiles (id, slug, display_name, scope, workspace_id, ui_hints) values
       ($1,'person','Person','system',null,'{"icon":"user"}'::jsonb),
       ($2,'company','Company','system',null,'{}'::jsonb),
       ($3,'lead','Lead','workspace',$5,'{}'::jsonb),
       ($4,'secret','Secret','workspace',$6,'{}'::jsonb)`,
    [P_PERSON, P_COMPANY, P_LEAD, P_SECRET, W, WB]
  );
  await q(
    `insert into relation_defs (id, slug, display_name, workspace_id, user_id) values ($1,'works_at','Works at',null,$2)`,
    [D_WORKS, ALICE]
  );
  await q(
    `insert into profile_relations (source_profile_id, target_profile_id, relation_def_id) values ($1,$2,$4), ($1,$3,$4)`,
    [P_PERSON, P_COMPANY, P_SECRET, D_WORKS]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, preview) values
       ($1,$4,$5,'person','Ada','private notes'),
       ($2,$4,$5,'company','Acme',null),
       ($3,$6,$7,'person','Hidden',null)`,
    [ADA, ACME, HIDDEN, ALICE, W, BOB, WB]
  );
  await q(
    `insert into relations (id, user_id, workspace_id, source_kind, target_kind, source_entity_id, target_entity_id, type) values
       ($1,$2,$3,'entity','entity',$4,$5,'works_at'),
       ($6,$7,$8,'entity','entity',$4,$9,'knows')`,
    [randomUUID(), ALICE, W, ADA, ACME, randomUUID(), BOB, WB, HIDDEN]
  );
  await q(
    `insert into playbooks (id, created_by, workspace_id, name, goal_template, status) values
       ($1,$2,$3,'Ship a change','ship','active'),
       ($4,$5,$6,'Bob only','x','active')`,
    [PB, ALICE, W, PB_BOB, BOB, WB]
  );
  await q(
    `insert into playbooks (id, created_by, workspace_id, name, goal_template, status, stages) values
       ($1,$2,$3,'Repurpose','r','active',$4::jsonb)`,
    [
      PB_HAND,
      ALICE,
      W,
      JSON.stringify([
        { key: "draft", name: "Draft the posts", goal: "goal-secret" },
        { key: "review", name: "Review", gate: { kind: "human" } },
        { key: "check", name: "Check it", gate: { kind: "check" } },
      ]),
    ]
  );
  await q(
    `insert into automations (id, created_by, workspace_id, name, trigger_type, trigger_config, flow_definition, status) values
       ($1,$2,$3,'Nightly','cron','{"expression":"0 2 * * *"}'::jsonb,$4::jsonb,'active')`,
    [
      AU,
      ALICE,
      W,
      JSON.stringify({
        nodes: [
          {
            id: "n1",
            type: "playbook_run",
            data: { playbookId: PB, handToAgentId: "agent-secret" },
          },
          {
            id: "n2",
            type: "capability",
            data: { verbId: "messaging.send", parameters: { to: "ops@x" } },
          },
        ],
        edges: [],
      }),
    ]
  );
  await q(
    `insert into automations (id, created_by, workspace_id, name, trigger_type, trigger_config, flow_definition, status, run_count, failure_count) values
       ($1,$2,$3,'On a lead','event',$4::jsonb,$5::jsonb,'error',7,2)`,
    [
      AU_EV,
      ALICE,
      W,
      JSON.stringify({
        eventPattern: "entity.create.completed",
        filters: { profileSlug: "lead", apiKey: "k-secret" },
      }),
      JSON.stringify({
        nodes: [
          { id: "t", type: "trigger", data: { label: "A lead arrives" } },
          {
            id: "c",
            type: "condition",
            data: { label: "Has an owner", expression: "e-secret" },
          },
          {
            id: "o",
            type: "output",
            data: {
              label: "Write a note",
              outputType: "entity_create",
              config: { profileSlug: "note", body: "b-secret" },
            },
          },
        ],
        edges: [],
      }),
    ]
  );
  await q(
    `insert into tools (id, created_by, workspace_id, name, kind) values ($1,$2,$3,'GitHub','mcp'), ($4,$5,$6,'Bob tool','mcp')`,
    [TOOL, ALICE, W, TOOL_BOB, BOB, WB]
  );
  await q(
    `insert into links (workspace_id, from_type, from_id, to_type, to_id, link_type, created_by) values
       ($1,'playbook',$2,'tool',$3,'grants',$4),
       ($1,'playbook',$2,'tool',$5,'grants',$4)`,
    [W, PB, TOOL, ALICE, TOOL_BOB]
  );
});

describe("kinds.map", () => {
  it("draws the kinds the viewer reads, their counts and the relations between them", async () => {
    const map = (await read("kinds.map")) as KindsMapAnswer;
    const slugs = map.kinds.map((k) => k.slug);
    expect(slugs).toEqual(
      expect.arrayContaining(["person", "company", "lead"])
    );
    expect(slugs).not.toContain("secret");
    expect(map.kinds.find((k) => k.slug === "person")).toMatchObject({
      count: 1,
      icon: "user",
    });
    expect(map.kinds.find((k) => k.slug === "company")?.count).toBe(1);
    expect(map.links).toEqual([
      expect.objectContaining({
        source: "person",
        target: "company",
        relation: "works_at",
        label: "Works at",
        via: "relation",
      }),
    ]);
  });
});

describe("data.map", () => {
  it("draws the viewer's things and the links between them, no preview", async () => {
    const map = (await read("data.map")) as DataMapAnswer;
    expect(map.nodes.map((n) => n.id).sort()).toEqual([ACME, ADA].sort());
    expect(map.edges).toEqual([
      expect.objectContaining({
        source: ADA,
        target: ACME,
        relation: "works_at",
        via: "relation",
      }),
    ]);
    expect(JSON.stringify(map)).not.toContain("private notes");
    expect(map.total).toBe(2);
  });

  it("narrows to one kind", async () => {
    const map = (await read("data.map", { kind: "company" })) as DataMapAnswer;
    expect(map.nodes.map((n) => n.id)).toEqual([ACME]);
    expect(map.edges).toEqual([]);
  });
});

describe("engine.map", () => {
  it("draws the viewer's playbooks, the automation that runs one and the tool it is granted", async () => {
    const map = (await read("engine.map")) as EngineMapAnswer;
    expect(map.nodes.map((n) => [n.type, n.id]).sort()).toEqual(
      [
        ["event", "when:schedule:night"],
        ["event", "when:event:entity.create.completed:lead:*"],
        ["event", "when:person"],
        ["automation", AU],
        ["automation", AU_EV],
        ["playbook", PB],
        ["playbook", PB_HAND],
        ["tool", TOOL],
        ["tool", "step:capability:messaging.send"],
      ].sort()
    );
    expect(map.edges.map((e) => e.id).sort()).toEqual(
      [
        `grants:${PB}:${TOOL}`,
        `runs:${AU}:${PB}`,
        `uses:${AU}:step:capability:messaging.send`,
        `reacts_to:when:schedule:night:${AU}`,
        `reacts_to:when:event:entity.create.completed:lead:*:${AU_EV}`,
        `starts:when:person:${PB_HAND}`,
      ].sort()
    );
    const text = JSON.stringify(map);
    expect(text).not.toContain(PB_BOB);
    expect(text).not.toContain(TOOL_BOB);
    // The step's settings stay on the server: only what it calls crosses.
    expect(text).not.toContain("ops@x");
  });

  // Frame contract 25: the When column and the panel's read, projected on
  // the server (a filter's other keys, a condition's expression, an
  // output's payload and a stage's goal never cross).
  it("reads each automation's trigger, if, steps, writes and runs, and each process's stages", async () => {
    const map = (await read("engine.map")) as EngineMapAnswer;
    const by = (id: string) => map.nodes.find((n) => n.id === id)!;
    expect(by(AU).trigger).toMatchObject({
      type: "schedule",
      schedule: "0 2 * * *",
      every: "night",
    });
    const ev = by(AU_EV);
    expect(ev.trigger).toMatchObject({
      type: "event",
      event: "entity.create.completed",
      kind: "lead",
      // The trigger step's own words, read on the server (contract 27).
      label: "A lead arrives",
    });
    expect(ev.condition).toBe("Has an owner");
    expect(ev.steps.map((s) => s.label)).toEqual([
      "Has an owner",
      "Write a note",
    ]);
    expect(ev.writes).toEqual(["note"]);
    expect(ev.runs).toMatchObject({ total: 7, failed: 2 });
    expect(ev.health).toBe("error");
    expect(by(PB).startedBy).toBe("automation");
    expect(by(PB_HAND).startedBy).toBe("person");
    expect(by(PB_HAND).stages).toEqual([
      { label: "Draft the posts", who: "agent" },
      { label: "Review", who: "person" },
      { label: "Check it", who: "agent" },
    ]);
    const text = JSON.stringify(map);
    for (const secret of ["k-secret", "e-secret", "b-secret", "goal-secret"])
      expect(text).not.toContain(secret);
  });

  it("places each automation in the river from its stored flow, never naming the agent (contract 41)", async () => {
    const map = (await read("engine.map")) as EngineMapAnswer;
    const by = (id: string) => map.nodes.find((n) => n.id === id)!;
    // A process handed to a named agent: the projection reads that it is handed, not to whom.
    expect(by(AU)).toMatchObject({
      autonomy: "agent",
      produces: "process",
      creates: [],
    });
    expect(by(AU_EV)).toMatchObject({
      autonomy: "alone",
      produces: "created",
      creates: ["note"],
    });
    expect(by(PB)).toMatchObject({ autonomy: null, produces: null });
    expect(JSON.stringify(map)).not.toContain("agent-secret");
  });
});

describe("data.kinds", () => {
  it("counts the viewer's things by kind and the links between kinds", async () => {
    const map = (await read("data.kinds")) as DataKindsAnswer;
    expect([...map.kinds].sort((a, b) => a.kind.localeCompare(b.kind))).toEqual(
      [
        { kind: "company", count: 1 },
        { kind: "person", count: 1 },
      ]
    );
    expect(map.links).toEqual([
      {
        id: "r:person:company:works_at",
        source: "person",
        target: "company",
        relation: "works_at",
        via: "relation",
        count: 1,
      },
    ]);
    expect(map.total).toBe(2);
    expect(map.cut).toBe(false);
    // Bob's thing and the link he made to it are not counted.
    expect(JSON.stringify(map)).not.toContain("knows");
  });
});

describe("a viewer with no user", () => {
  it("is refused, nothing answered", async () => {
    for (const op of ["kinds.map", "engine.map"] as const) {
      await expect(
        runFrameReadOp(
          { authenticated: false, userId: null, workspaceId: null } as never,
          op,
          {},
          null
        )
      ).rejects.toThrow();
    }
  });
});

// Inside a space the map draws only what the space USES (`reactionUsedIn`,
// the one rule): its own automations and the pod-level ones that watch a kind
// it declares; a pod-level rule on a kind it does not declare stays out.
describe("engine.map inside a space", () => {
  const AU_POD_LEAD = randomUUID();
  const AU_POD_OTHER = randomUUID();
  const readIn = (ws: string | null) =>
    runFrameReadOp(asAlice as unknown as Context, "engine.map", {}, ws);
  const podRule = (id: string, kind: string) =>
    q(
      `insert into automations (id, created_by, workspace_id, name, trigger_type, trigger_config, flow_definition, status) values
         ($1,$2,null,$3,'event',$4::jsonb,'{"nodes":[],"edges":[]}'::jsonb,'active')`,
      [
        id,
        ALICE,
        `Pod rule on ${kind}`,
        JSON.stringify({
          eventPattern: "entity.create.completed",
          filters: { profileSlug: kind },
        }),
      ]
    );
  beforeAll(async () => {
    await podRule(AU_POD_LEAD, "lead");
    await podRule(AU_POD_OTHER, "invoice");
  });
  afterAll(async () => {
    await q(`delete from automations where id in ($1,$2)`, [
      AU_POD_LEAD,
      AU_POD_OTHER,
    ]);
  });

  it("keeps the space's own and the pod-level rule on a kind it declares, drops the other", async () => {
    const map = (await readIn(W)) as EngineMapAnswer;
    const ids = map.nodes
      .filter((n) => n.type === "automation")
      .map((n) => n.id);
    expect(ids).toContain(AU);
    expect(ids).toContain(AU_EV);
    expect(ids).toContain(AU_POD_LEAD);
    expect(ids).not.toContain(AU_POD_OTHER);
  });

  it("outside any space the map still draws every automation", async () => {
    const map = (await readIn(null)) as EngineMapAnswer;
    const ids = map.nodes
      .filter((n) => n.type === "automation")
      .map((n) => n.id);
    expect(ids).toContain(AU_POD_OTHER);
    expect(ids).toContain(AU_POD_LEAD);
  });
});
