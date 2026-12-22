/**
 * Which automations a SPACE shows (`reactionUsedIn`, decision abed5847) on
 * PGlite, through the REAL frame read table (`runFrameReadOp` →
 * `listAutomationsUsedInSpace` → ONE facts read) and the real access floors.
 *
 * Bordeaux, as the live pod has it: its intent produces `soiree`; `venue` is
 * a kind homed in it; its playbook works `ticket`; project PJ_HERE is homed
 * in it, PJ_THERE in another space. Two automations of its own, twelve
 * pod-level ones, each ruling out one wrong rule:
 *   shown   own cron, own manual (home: always);
 *           watching soiree (intent), venue via $in (homed kind), ticket on
 *           the flow's trigger via $eq (a playbook's subject), scoped to
 *           PJ_HERE (scope);
 *   hidden  cron, manual, webhook with no kind (the pod view's), watching
 *           person (usable, not declared), scoped to PJ_THERE, archived and
 *           watching soiree, `$ne: soiree` (names no fixed kind), a flow whose
 *           STEPS name soiree and PJ_HERE (never walked), watching a kind of
 *           another space only.
 * Plus: the pod view (`automations.list`, what pod admin, Hub and MCP read)
 * still lists all fourteen; a key bounded by a grant that reads automations
 * but no playbook loses the playbook's kind (the facts are read under its
 * grant) and never sees more than the person.
 *
 * Stubbed: `db`/`getDb` → a PGlite drizzle over every schema table; the event
 * repository (no-op); the read-only and audit middlewares (pass-through).
 * Not seen: production Postgres plans; the Process read (its unit test).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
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
import { runFrameReadOp } from "../surfaces/frame-read-ops.js";
import type { Context } from "../../types/context.js";
import type { automationsListAnswer } from "@synap-core/types/cell-bridge";
import { runWithGrant, type KeyGrant } from "@synap/database";
import { SPACE_AUTOMATION_SCAN_CAP } from "./space-relevance.js";

type ListAnswer = ReturnType<typeof automationsListAnswer>;

const ALICE = randomUUID();
const BORDEAUX = randomUUID();
const OTHER = randomUUID();
const PJ_HERE = randomUUID();
const PJ_THERE = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const asAlice = { authenticated: true, userId: ALICE, workspaceId: null };
const mapRead = () =>
  runFrameReadOp(
    asAlice as unknown as Context,
    "automations.list",
    { limit: 100 },
    BORDEAUX
  ) as Promise<ListAnswer>;
const names = (a: ListAnswer) => a.automations.map((r) => r.name).sort();

const SHOWN = [
  "own cron",
  "own manual",
  "watches soiree",
  "watches venue ($in)",
  "watches ticket (flow trigger)",
  "scoped to a project here",
].sort();
const HIDDEN = [
  "pod cron",
  "pod manual",
  "pod webhook",
  "watches person",
  "scoped to a project elsewhere",
  "archived, watches soiree",
  "not soiree ($ne)",
  "steps name soiree",
  "watches a kind of another space",
].sort();

async function automation(
  name: string,
  o: {
    ws?: string | null;
    type?: string;
    trigger?: Record<string, unknown>;
    flow?: Record<string, unknown>;
    status?: string;
  } = {}
): Promise<void> {
  await q(
    `insert into automations (id, created_by, workspace_id, name, trigger_type, trigger_config, flow_definition, status, updated_at)
     values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,now())`,
    [
      randomUUID(),
      ALICE,
      o.ws === undefined ? null : o.ws,
      name,
      o.type ?? "event",
      JSON.stringify(o.trigger ?? {}),
      JSON.stringify(o.flow ?? { nodes: [], edges: [] }),
      o.status ?? "active",
    ]
  );
}

beforeAll(async () => {
  await import("@synap/database");
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1,'Alice','a@x.io','human')`,
    [ALICE]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'Bordeaux',$3,$4::jsonb), ($2,'Other',$3,'{}'::jsonb)`,
    [
      BORDEAUX,
      OTHER,
      ALICE,
      JSON.stringify({ intent: { label: "Evenings", produces: ["soiree"] } }),
    ]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$3,'owner'), ($2,$3,'owner')`,
    [BORDEAUX, OTHER, ALICE]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, workspace_id, is_active) values
       ($1,'venue','Venue','kind',$4,true),
       ($2,'stage','Stage','kind',$5,true),
       ($3,'person','Person','kind',null,true)`,
    [randomUUID(), randomUUID(), randomUUID(), BORDEAUX, OTHER]
  );
  await q(
    `insert into playbooks (id, created_by, workspace_id, name, goal_template, status, subject_profile) values
       ($1,$2,$3,'Sell tickets','sell','active','{"profileSlug":"ticket"}'::jsonb)`,
    [randomUUID(), ALICE, BORDEAUX]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$3,$4,'Here'), ($2,$3,$5,'There')`,
    [PJ_HERE, PJ_THERE, ALICE, BORDEAUX, OTHER]
  );

  // Bordeaux's own.
  await automation("own cron", {
    ws: BORDEAUX,
    type: "cron",
    trigger: { expression: "0 9 * * *" },
  });
  await automation("own manual", { ws: BORDEAUX, type: "manual" });
  // Pod-level, shown.
  await automation("watches soiree", {
    trigger: {
      eventPattern: "entities.created",
      filters: { profileSlug: "soiree" },
    },
  });
  await automation("watches venue ($in)", {
    trigger: {
      eventPattern: "entities.created",
      filters: { profileSlug: { $in: ["venue", "person"] } },
    },
  });
  await automation("watches ticket (flow trigger)", {
    flow: {
      nodes: [],
      edges: [],
      triggerConfig: {
        eventPattern: "entities.created",
        filters: { profileSlug: { $eq: "ticket" } },
      },
    },
  });
  await automation("scoped to a project here", {
    trigger: { eventPattern: "entities.updated", projectId: PJ_HERE },
  });
  // Pod-level, hidden.
  await automation("pod cron", {
    type: "cron",
    trigger: { expression: "0 7 * * *" },
  });
  await automation("pod manual", { type: "manual" });
  await automation("pod webhook", {
    type: "webhook",
    trigger: { webhookSource: { name: "stripe" } },
  });
  await automation("watches person", {
    trigger: {
      eventPattern: "entities.created",
      filters: { profileSlug: "person" },
    },
  });
  await automation("scoped to a project elsewhere", {
    trigger: { eventPattern: "entities.updated", projectId: PJ_THERE },
  });
  await automation("archived, watches soiree", {
    status: "archived",
    trigger: {
      eventPattern: "entities.created",
      filters: { profileSlug: "soiree" },
    },
  });
  await automation("not soiree ($ne)", {
    trigger: {
      eventPattern: "entities.created",
      filters: { profileSlug: { $ne: "soiree" } },
    },
  });
  await automation("steps name soiree", {
    trigger: { eventPattern: "entities.created" },
    flow: {
      nodes: [
        {
          id: "c",
          type: "condition",
          data: { filters: { profileSlug: "soiree" }, projectId: PJ_HERE },
        },
      ],
      edges: [],
    },
  });
  await automation("watches a kind of another space", {
    trigger: {
      eventPattern: "entities.created",
      filters: { profileSlug: "stage" },
    },
  });
});

describe("automations.list in a space: what the space USES", () => {
  it("shows its own and the pod-level ones that watch a declared kind or a thing homed there; counts the rest", async () => {
    const answer = await mapRead();
    expect(names(answer)).toEqual(SHOWN);
    expect(answer.hiddenPodLevel).toBe(HIDDEN.length);
  });

  it("pages AFTER the rule: a page holds only used rows", async () => {
    const page = (await runFrameReadOp(
      asAlice as unknown as Context,
      "automations.list",
      { limit: 2, offset: 2 },
      BORDEAUX
    )) as ListAnswer;
    expect(page.automations).toHaveLength(2);
    for (const r of page.automations) expect(SHOWN).toContain(r.name);
  });

  it("the pod view still lists every automation (what pod admin, Hub GET /automations and MCP read)", async () => {
    const { automationsRouter } = await import("../../routers/automations.js");
    const caller = automationsRouter.createCaller(asAlice as never);
    const inSpace = await caller.list({ workspaceId: BORDEAUX, limit: 100 });
    expect(inSpace.automations.map((a) => a.name).sort()).toEqual(
      [...SHOWN, ...HIDDEN].sort()
    );
    // Outside any space, the frame op is the pod view too.
    const pod = (await runFrameReadOp(
      asAlice as unknown as Context,
      "automations.list",
      { limit: 100 },
      null
    )) as ListAnswer;
    expect(pod.automations).toHaveLength(SHOWN.length + HIDDEN.length);
    expect(pod.hiddenPodLevel).toBeUndefined();
  });

  it("a key bounded by a grant: the facts are read under it (no playbook read → no playbook kind), never more than the person", async () => {
    const grant = {
      scopes: [
        {
          permissions: ["automation.read"],
          workspaceIds: null,
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    } as KeyGrant;
    const answer = await runWithGrant(grant, mapRead);
    expect(names(answer)).toEqual(
      SHOWN.filter((n) => n !== "watches ticket (flow trigger)")
    );
    // The key withholds the playbooks: the pod-level rule that watches a
    // playbook's kind is NOT counted as hidden (cannot tell), so no count.
    expect(answer.hiddenPodLevel).toBeUndefined();
  });

  it("a pod-wide playbook declares no kind here; shared with the space, it does", async () => {
    const id = randomUUID();
    await q(
      `insert into playbooks (id, created_by, workspace_id, name, goal_template, status, subject_profile) values
         ($1,$2,null,'Everywhere','g','active','{"profileSlug":"person"}'::jsonb)`,
      [id, ALICE]
    );
    const before = await mapRead();
    expect(names(before)).toEqual(SHOWN);
    expect(before.hiddenPodLevel).toBe(HIDDEN.length);

    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('playbook',$1,$2)`,
      [id, BORDEAUX]
    );
    expect(names(await mapRead())).toEqual([...SHOWN, "watches person"].sort());
    await q(`delete from space_access where object_id = $1`, [id]);
    await q(`delete from playbooks where id = $1`, [id]);
  });

  it("an artifact word a playbook declares (document) is never a declared kind", async () => {
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, scope, expected_outputs, stages) values ($1,$2,$3,'Writes docs','g','active','session',$4::jsonb,'[]'::jsonb)`,
      [
        randomUUID(),
        BORDEAUX,
        ALICE,
        JSON.stringify([{ key: "d", kind: "document" }]),
      ]
    );
    await automation("watches document", {
      trigger: {
        eventPattern: "entities.created",
        filters: { profileSlug: "document" },
      },
    });
    const answer = await mapRead();
    expect(names(answer)).toEqual(SHOWN);
    expect(answer.hiddenPodLevel).toBe(HIDDEN.length + 1);
  });

  it("says when the scan cap truncated the read", async () => {
    expect((await mapRead()).truncated).toBeUndefined();
    await q(
      `insert into automations (id, created_by, workspace_id, name, trigger_type, trigger_config, flow_definition, status, updated_at)
       select gen_random_uuid(), $1, $2, 'filler ' || g, 'manual', '{}'::jsonb, '{"nodes":[],"edges":[]}'::jsonb, 'active', now() - interval '1 day'
       from generate_series(1, ${SPACE_AUTOMATION_SCAN_CAP}) g`,
      [ALICE, BORDEAUX]
    );
    const answer = await mapRead();
    expect(answer.truncated).toBe(true);
  });
});
