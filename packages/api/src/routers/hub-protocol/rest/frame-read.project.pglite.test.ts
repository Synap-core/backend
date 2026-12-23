/**
 * A cell on a PROJECT reads across the project's spaces, and never more
 * (frame contract 7, the space map's doors).
 *
 * Driven through the REAL Hub route `POST /frame/read`, the REAL `frameRead`
 * (lens checks, project spaces, declaration check, log) and the REAL read
 * procedures, on PGlite with every @synap/database table. One seam: a space
 * can be made to fail (`h.failSpace`), wrapping the real `runFrameReadOp`.
 *
 * Project P (A's, home space WA) uses WB (B's, A is not a member) and WC
 * (A's). Rows, each ruling out a wrong outcome:
 *  - `entities.list` with `projectId: P`: one entry per space A reads, WA
 *    then WC, each with its name and its own deal; WB is not listed and
 *    B's deal and name are nowhere (rules out "a project widens what a cell reads" and "the rows
 *    are merged and their space is lost");
 *  - a key bound to WA reads the same project: WA only (rules out "a scoped
 *    key reads the project's other spaces");
 *  - a space whose read fails: listed `unavailable` with its reason, the
 *    other space still answers (rules out "a failed space is an empty one");
 *  - a project A cannot see: 403 FRAME_SPACE_FORBIDDEN, nothing answered;
 *  - an op that is not a space op (`entities.get`) with a project: the plain
 *    one-space answer (rules out "every op is wrapped");
 *  - `connections.list` (WA): its data edges and its webhook WITHOUT the
 *    address or the secret; with the project, per space;
 *  - `capabilities.list` (WA): the lean catalogue lists, nothing more.
 *  - `attention.needsYou` with `projectId: P` (frame contract 8): one entry
 *    per readable space, like the kind's flow (rules out "what waits on the
 *    person is read in the host's space alone");
 *  - `playbook.process` from WA's lens for WC's playbook: answered, with its
 *    own space (rules out "a playbook of another space of the project is not
 *    found"); with `playbookIds`, one item per id: WC's answered, B's
 *    `not_found` (rules out "a batch widens what a cell reads" and "one key's
 *    failure fails the batch");
 *  - `attention.needsYou` with `profileSlugs` on the project: per space, per
 *    kind, a kind the pod does not hold `not_found` beside the one it does;
 *  - the log line of a project read names the project and the spaces read
 *    (2), a one-space read names neither;
 *  - `space.health` (frame contract 10) with `projectId: P`: each readable
 *    space judged on its own (its own checks, its own workspaceId), B's space
 *    not read; a space whose health read fails is `unavailable`, never a
 *    space with no issues; with no project, one space's report.
 *
 *  - `data.kinds` on the project: a key bound to WA counts WA's part only, a
 *    key granted WA counts WA's part only, the person every space it reads
 *    (rules out "a bound or granted key counts the person's whole floor
 *    narrowed to the project", finding a9dcbe57).
 *
 * NOT COVERED: the tRPC twin `surfaces.frameRead` (a thin wrapper over the
 * same `frameRead`), and a key's grant on the other ops (`canRead` with the
 * grant: the binding is the case driven there; the grant goes through the
 * same `callerReadsLens` per space).
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** A space whose reads fail (the one seam). */
    failSpace: null as string | null,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
// The one seam: the real one-space read, made to fail for `h.failSpace`.
vi.mock(
  "../../../services/surfaces/frame-read-ops.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../services/surfaces/frame-read-ops.js")
      >();
    return {
      ...actual,
      runFrameReadOp: async (
        ...args: Parameters<typeof actual.runFrameReadOp>
      ) => {
        if (h.failSpace && args[3] === h.failSpace) {
          throw new Error("This space's read timed out.");
        }
        return actual.runFrameReadOp(...args);
      },
    };
  }
);

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import { clearCallerProjectSpaces } from "../../../services/surfaces/frame-read.js";
import { runWithGrant, type KeyGrant } from "@synap/database";
import type { HubHono, HubVariables } from "./_shared.js";

const A = randomUUID(); // the viewer
const B = randomUUID(); // another person
const WA = randomUUID(); // A's space, the project's home
const WB = randomUUID(); // B's space, A is not a member
const WC = randomUUID(); // A's second space
const DEAL = randomUUID(); // kind
const D_A = randomUUID();
const D_B = randomUUID();
const D_C = randomUUID();
const P = randomUUID(); // A's project: WA, uses WB and WC
const P_B = randomUUID(); // B's project, A cannot see it
const HOOK = randomUUID(); // WA's outbound webhook
const PB_C = randomUUID(); // A's playbook in WC
const PB_B = randomUUID(); // B's playbook in WB

const surface = { kind: "cell", typeKey: "cell:pkg:open" };

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function read(body: unknown, asUser = A, keyWorkspaceId?: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", asUser);
    c.set("scopes", ["hub-protocol.read"]);
    if (keyWorkspaceId) c.set("keyWorkspaceId", keyWorkspaceId);
    await next();
  });
  registerFrameReadRoutes(app);
  return app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

interface ProjectAnswer {
  projectId: string;
  spaces: Array<{
    workspaceId: string;
    name: string | null;
    status: "ok" | "unavailable";
    answer?: unknown;
    error?: string;
  }>;
  omitted: number;
}

function idsOf(answer: unknown): string[] {
  const list = Array.isArray(answer)
    ? answer
    : ((answer as { items?: unknown[]; entities?: unknown[] }).items ??
      (answer as { entities?: unknown[] }).entities ??
      []);
  return (list as Array<{ id: string }>).map((r) => r.id);
}

afterEach(() => {
  h.failSpace = null;
  clearCallerProjectSpaces();
});

async function lastLog() {
  const { rows } = await q<{
    op: string;
    workspace_id: string | null;
    project_id: string | null;
    spaces_read: number | null;
  }>(`select * from frame_read_log order by at desc, ctid desc limit 1`);
  return rows[0];
}

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  await q(
    `insert into users (id, email, user_type) values ($1, $2, 'human'), ($3, $4, 'human')`,
    [A, `${A}@x.test`, B, `${B}@x.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'A space',$2,$6::jsonb), ($3,'B space',$4,'{}'::jsonb), ($5,'A second space',$2,'{}'::jsonb)`,
    [
      WA,
      A,
      WB,
      B,
      WC,
      JSON.stringify({
        sourceRoles: { comms: "consumer" },
        defaultSources: { comms: { workspaceId: WC, label: "Comms" } },
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $3, $4, 'owner'),
       (gen_random_uuid(), $5, $2, 'owner')`,
    [WA, A, WB, B, WC]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'deal','Deal','kind','system','workspace',true,'{}'::jsonb,null)`,
    [DEAL]
  );
  for (const [id, owner, ws] of [
    [D_A, A, WA],
    [D_B, B, WB],
    [D_C, A, WC],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'deal','Row','{}'::jsonb,'{}'::jsonb)`,
      [id, owner, ws, DEAL]
    );
  }
  // A pod-wide cell type that declares the ops this file reads.
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, reads)
     values ('cell:pkg:open', null, 'Open', 'frame', 'export default () => null', true, $1::jsonb)`,
    [
      JSON.stringify(
        [
          "attention.needsYou",
          "capabilities.list",
          "connections.list",
          "data.kinds",
          "engine.map",
          "entities.count",
          "entities.get",
          "entities.list",
          "entities.window",
          "flow.of",
          "graph.skeleton",
          "playbook.process",
          "space.health",
          "work.graph",
        ].map((op) => ({ op }))
      ),
    ]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Space map'), ($4,$5,$6,'B project')`,
    [P, A, WA, P_B, B, WB]
  );
  // P uses WB (oldest) and WC.
  for (const [ws, age] of [
    [WB, "2 minutes"],
    [WC, "1 minute"],
  ] as const) {
    await q(
      `insert into links (workspace_id, from_type, from_id, to_type, to_id, link_type, created_at)
       values ($1,'project',$2,'workspace',$4,'uses', now() - $3::interval)`,
      [ws, P, age, ws]
    );
  }
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template)
     values ($1,$2,$3,'C playbook','g'), ($4,$5,$6,'B playbook','g')`,
    [PB_C, WC, A, PB_B, WB, B]
  );
  await q(
    `insert into webhook_subscriptions (id, user_id, workspace_id, name, direction, url, event_types, secret, active)
     values ($1,$2,$3,'Slack relay','outbound','https://hooks.example.test/T0/secret-path',
             ARRAY['entities.created'],'whsec_s3cret',true)`,
    [HOOK, A, WA]
  );
}, 120_000);

describe("a cell on a project reads the project's spaces the viewer reads", () => {
  it("entities.list: one entry per readable space, in the project's order; another person's space is not read", async () => {
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "deal" },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as ProjectAnswer;
    expect(answer.projectId).toBe(P);
    expect(answer.omitted).toBe(0);
    expect(answer.spaces.map((s) => [s.workspaceId, s.status])).toEqual([
      [WA, "ok"],
      [WC, "ok"],
    ]);
    // Each space carries its name (frame contract 8); B's is never read.
    expect(answer.spaces.map((s) => s.name)).toEqual([
      "A space",
      "A second space",
    ]);
    expect(idsOf(answer.spaces[0]!.answer)).toEqual([D_A]);
    expect(idsOf(answer.spaces[1]!.answer)).toEqual([D_C]);
    const wire = JSON.stringify(answer);
    expect(wire).not.toContain(WB);
    expect(wire).not.toContain(D_B);
    expect(wire).not.toContain("B space");
  });

  it("an archived space of the project is not read and not counted", async () => {
    const WD = randomUUID(); // A's archived space
    const P_ARCH = randomUUID(); // home WA, uses WC and the archived WD
    await q(
      `insert into workspaces (id, name, owner_id, settings, archived_at)
       values ($1,'Archived space',$2,'{}'::jsonb, now())`,
      [WD, A]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'owner')`,
      [WD, A]
    );
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Archived use')`,
      [P_ARCH, A, WA]
    );
    for (const ws of [WC, WD]) {
      await q(
        `insert into links (workspace_id, from_type, from_id, to_type, to_id, link_type)
         values ($1,'project',$2,'workspace',$3,'uses')`,
        [ws, P_ARCH, ws]
      );
    }
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "deal" },
      workspaceId: WA,
      projectId: P_ARCH,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as ProjectAnswer;
    expect(answer.spaces.map((s) => [s.workspaceId, s.status])).toEqual([
      [WA, "ok"],
      [WC, "ok"],
    ]);
    expect(answer.omitted).toBe(0);
    const wire = JSON.stringify(answer);
    expect(wire).not.toContain(WD);
    expect(wire).not.toContain("Archived space");
  });

  it("a key bound to one space reads that space of the project only", async () => {
    const res = await read(
      {
        surface,
        op: "entities.list",
        params: { profileSlug: "deal" },
        workspaceId: WA,
        projectId: P,
      },
      A,
      WA
    );
    expect(res.status).toBe(200);
    const answer = (await res.json()) as ProjectAnswer;
    expect(answer.spaces.map((s) => s.workspaceId)).toEqual([WA]);
    expect(JSON.stringify(answer)).not.toContain(D_C);
  });

  it("a space whose read fails is said, and the other space still answers", async () => {
    h.failSpace = WC;
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "deal" },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as ProjectAnswer;
    expect(answer.spaces).toEqual([
      expect.objectContaining({ workspaceId: WA, status: "ok" }),
      {
        workspaceId: WC,
        name: "A second space",
        status: "unavailable",
        error: "This space's read timed out.",
      },
    ]);
    expect(idsOf(answer.spaces[0]!.answer)).toEqual([D_A]);
  });

  it("a project the viewer cannot see: 403, nothing read", async () => {
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "deal" },
      workspaceId: WA,
      projectId: P_B,
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("FRAME_SPACE_FORBIDDEN");
    expect(JSON.stringify(body)).not.toContain(D_B);
  });

  it("an op that reads one object is answered as before, project or not", async () => {
    const res = await read({
      surface,
      op: "entities.get",
      params: { id: D_A },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Record<string, unknown>;
    expect(answer).not.toHaveProperty("spaces");
    expect(JSON.stringify(answer)).toContain(D_A);
  });
});

describe("what a space connects to", () => {
  it("connections.list: its data edges and its webhook, without address or secret", async () => {
    const res = await read({
      surface,
      op: "connections.list",
      params: {},
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Record<string, unknown>;
    expect(answer).toMatchObject({
      sources: [
        {
          domain: "comms",
          role: "consumer",
          sourceWorkspaceId: WC,
          label: "Comms",
        },
      ],
      usedByProjectIds: [],
      webhooks: [
        {
          id: HOOK,
          name: "Slack relay",
          eventTypes: ["entities.created"],
          active: true,
        },
      ],
      unavailable: [],
    });
    const wire = JSON.stringify(answer);
    for (const leaked of ["hooks.example.test", "whsec_s3cret", "secret-path"])
      expect(wire).not.toContain(leaked);
  });

  it("connections.list on a project: per readable space", async () => {
    const res = await read({
      surface,
      op: "connections.list",
      params: {},
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as ProjectAnswer;
    expect(answer.spaces.map((s) => [s.workspaceId, s.status])).toEqual([
      [WA, "ok"],
      [WC, "ok"],
    ]);
    expect(answer.spaces[0]!.answer).toMatchObject({
      webhooks: [{ id: HOOK }],
    });
    expect(answer.spaces[1]!.answer).toMatchObject({
      sources: [],
      webhooks: [],
    });
  });

  it("capabilities.list: the lean catalogue lists, nothing more", async () => {
    const res = await read({
      surface,
      op: "capabilities.list",
      params: {},
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(answer).sort()).toEqual([
      "builtins",
      "commands",
      "integrations",
      "skills",
    ]);
    expect(Array.isArray(answer.integrations)).toBe(true);
    expect(Array.isArray(answer.skills)).toBe(true);
  });
});

describe("what waits on the person and the playbooks, on a project (frame contract 8)", () => {
  it("attention.needsYou: one entry per readable space, and the log names the project and the spaces read", async () => {
    const res = await read({
      surface,
      op: "attention.needsYou",
      params: { profileSlug: "deal", limit: 20 },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as ProjectAnswer;
    expect(answer.projectId).toBe(P);
    expect(answer.spaces.map((s) => [s.workspaceId, s.status])).toEqual([
      [WA, "ok"],
      [WC, "ok"],
    ]);
    expect(answer.spaces[0]!.answer).toHaveProperty("signals");
    expect(JSON.stringify(answer)).not.toContain(WB);
    expect(await lastLog()).toMatchObject({
      op: "attention.needsYou",
      workspace_id: WA,
      project_id: P,
      spaces_read: 2,
    });
  });

  it("a one-space read names no project and no spaces read", async () => {
    const res = await read({
      surface,
      op: "attention.needsYou",
      params: { profileSlug: "deal" },
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty("spaces");
    expect(await lastLog()).toMatchObject({
      op: "attention.needsYou",
      workspace_id: WA,
      project_id: null,
      spaces_read: null,
    });
  });

  it("playbook.process: a playbook of another space of the project, read in its own space", async () => {
    const res = await read({
      surface,
      op: "playbook.process",
      params: { playbookId: PB_C },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as {
      playbook?: { id: string; workspaceId: string | null };
    };
    expect(answer.playbook).toMatchObject({ id: PB_C, workspaceId: WC });
  });

  it("playbook.process with playbookIds: one item per id; another person's playbook is not found", async () => {
    const res = await read({
      surface,
      op: "playbook.process",
      params: { playbookIds: [PB_C, PB_B] },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as {
      items: Array<{ key: string; status: string; answer?: unknown }>;
    };
    expect(answer.items.map((i) => [i.key, i.status])).toEqual([
      [PB_C, "ok"],
      [PB_B, "not_found"],
    ]);
    expect(answer.items[0]!.answer).toMatchObject({
      playbook: { id: PB_C, workspaceId: WC },
    });
    expect(JSON.stringify(answer)).not.toContain("B playbook");
  });

  it("attention.needsYou with profileSlugs on the project: per space, per kind; a kind the pod does not hold is not found, the other still answers", async () => {
    const res = await read({
      surface,
      op: "attention.needsYou",
      params: { profileSlugs: ["deal", "task"], limit: 5 },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as ProjectAnswer;
    expect(answer.spaces.map((s) => s.workspaceId)).toEqual([WA, WC]);
    for (const space of answer.spaces) {
      expect(space.status).toBe("ok");
      const batch = space.answer as {
        items: Array<{ key: string; status: string }>;
      };
      // No `task` kind in this pod: its key is not found, `deal` answers.
      expect(batch.items.map((i) => [i.key, i.status])).toEqual([
        ["deal", "ok"],
        ["task", "not_found"],
      ]);
    }
  });

  it("a batch and a single key at once is the frame's error", async () => {
    const res = await read({
      surface,
      op: "flow.of",
      params: { profileSlug: "deal", profileSlugs: ["deal"] },
      workspaceId: WA,
    });
    expect(res.status).toBe(400);
  });
});

describe("a space's health, on a space and on a project (frame contract 10)", () => {
  type Health = {
    workspaceId: string;
    checks: Array<{ id: string; status: string }>;
  };

  it("space.health on one space: its own report, every check said", async () => {
    const res = await read({
      surface,
      op: "space.health",
      params: {},
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Health;
    expect(answer.workspaceId).toBe(WA);
    expect(answer.checks.map((c) => c.id)).toEqual([
      "playbook-overlap",
      "playbook-budget",
      "rule-without-reader",
      "relation-as-property",
      "status-without-owner",
      "playbook-undeclared-status",
      "always-on-skills",
      "items-stuck",
      "produced-vs-declared",
      "outputs-undeclared",
      "surface-over-budget",
    ]);
    expect(answer).not.toHaveProperty("spaces");
  });

  it("space.health on a project: one report per readable space, each its own; another person's space is not read", async () => {
    const res = await read({
      surface,
      op: "space.health",
      params: {},
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as ProjectAnswer;
    expect(answer.spaces.map((s) => [s.workspaceId, s.status])).toEqual([
      [WA, "ok"],
      [WC, "ok"],
    ]);
    expect(answer.spaces.map((s) => (s.answer as Health).workspaceId)).toEqual([
      WA,
      WC,
    ]);
    for (const space of answer.spaces) {
      expect((space.answer as Health).checks).toHaveLength(11);
    }
    expect(JSON.stringify(answer)).not.toContain(WB);
  });

  it("a space whose health read fails is said, never a space with no issues", async () => {
    h.failSpace = WC;
    const res = await read({
      surface,
      op: "space.health",
      params: {},
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as ProjectAnswer;
    expect(answer.spaces[1]).toEqual({
      workspaceId: WC,
      name: "A second space",
      status: "unavailable",
      error: "This space's read timed out.",
    });
    expect(answer.spaces[0]).toMatchObject({ workspaceId: WA, status: "ok" });
  });
});

/**
 * A project's Data and Engine maps (decision 573c6a88: pod admin's Data and
 * Engine filtered to a project) through the real door. Rows rule out: a
 * project lens on a map answering the home space only (or the whole floor),
 * another person's space or thing counted, a key bound to one space reading
 * the project's others, a project the viewer cannot see answered, and the
 * read left unlogged.
 */
describe("a project's maps: one map of what the viewer reads in it", () => {
  beforeAll(async () => {
    // D_A (A's) and D_B (B's) are filed into P; D_C (A's, WC) is not.
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values
         (gen_random_uuid(),$1,$2,$3,'belongs_to_project'),
         (gen_random_uuid(),$4,$5,$3,'belongs_to_project')`,
      [A, D_A, P, B, D_B]
    );
  });

  it("engine.map: the parts of every space of the project A reads, as one map, logged as a project read", async () => {
    const res = await read({
      surface,
      op: "engine.map",
      params: {},
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as {
      nodes: Array<{ id: string }>;
      spaces?: unknown;
    };
    expect(answer.spaces).toBeUndefined();
    const ids = answer.nodes.map((n) => n.id);
    expect(ids).toContain(PB_C);
    expect(ids).not.toContain(PB_B);
    expect(await lastLog()).toMatchObject({
      op: "engine.map",
      project_id: P,
      spaces_read: 2,
    });
  });

  it("engine.map: a key bound to WA reads WA only", async () => {
    const res = await read(
      { surface, op: "engine.map", params: {}, workspaceId: WA, projectId: P },
      A,
      WA
    );
    expect(res.status).toBe(200);
    const answer = (await res.json()) as { nodes: Array<{ id: string }> };
    expect(answer.nodes.map((n) => n.id)).not.toContain(PB_C);
  });

  it("data.kinds: what is filed in the project that A reads, counted once", async () => {
    const res = await read({
      surface,
      op: "data.kinds",
      params: {},
      workspaceId: null,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as {
      kinds: Array<{ kind: string; count: number }>;
      total: number;
    };
    // D_A only: D_C is not filed in P, D_B is B's.
    expect(answer.kinds).toEqual([{ kind: "deal", count: 1 }]);
    expect(answer.total).toBe(1);
    expect(JSON.stringify(answer)).not.toContain(D_B);
  });

  it("graph.skeleton: what is filed in the project that A reads, through the door", async () => {
    const res = await read({
      surface,
      op: "graph.skeleton",
      params: {},
      workspaceId: null,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as {
      nodes: { id: string[] };
      total: number;
      version: string;
    };
    // D_A only: D_C is not filed in P, D_B is B's.
    expect(answer.nodes.id).toContain(D_A);
    expect(answer.nodes.id).not.toContain(D_C);
    expect(JSON.stringify(answer)).not.toContain(D_B);
    expect(typeof answer.version).toBe("string");
    expect(await lastLog()).toMatchObject({
      op: "graph.skeleton",
      project_id: P,
    });
  });

  it("graph.skeleton: a key bound to WA reads WA's part of the project only, never A's whole floor", async () => {
    // D_C (A's, in WC) is filed in P for this case only.
    const FILE_C = randomUUID();
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,'belongs_to_project')`,
      [FILE_C, A, D_C, P]
    );
    try {
      const body = {
        surface,
        op: "graph.skeleton",
        params: {},
        workspaceId: WA,
        projectId: P,
      };
      const person = await read(body);
      expect(person.status).toBe(200);
      const all = (await person.json()) as { nodes: { id: string[] } };
      expect(all.nodes.id).toEqual(expect.arrayContaining([D_A, D_C]));
      const bound = await read(body, A, WA);
      expect(bound.status).toBe(200);
      const text = JSON.stringify(await bound.json());
      expect(text).toContain(D_A);
      expect(text).not.toContain(D_C);
    } finally {
      await q(`delete from relations where id = $1`, [FILE_C]);
    }
  });

  describe("data.kinds on the project, by who asks (finding a9dcbe57)", () => {
    // D_C and a second deal of WC (A's) are filed in P for these cases only:
    // WA holds 1 deal of P, WC 2, so each floor has its own count.
    const D_C2 = randomUUID();
    const FILED = [randomUUID(), randomUUID()];
    beforeAll(async () => {
      await q(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
         values ($1,$2,$3,$4,'deal','Row','{}'::jsonb,'{}'::jsonb)`,
        [D_C2, A, WC, DEAL]
      );
      await q(
        `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values
           ($1,$2,$3,$5,'belongs_to_project'), ($4,$2,$6,$5,'belongs_to_project')`,
        [FILED[0], A, D_C, FILED[1], P, D_C2]
      );
    });
    afterAll(async () => {
      await q(`delete from relations where id = any($1::uuid[])`, [FILED]);
      await q(`delete from entities where id = $1`, [D_C2]);
    });
    const deals = async (res: Response) => {
      expect(res.status).toBe(200);
      return ((await res.json()) as { total: number }).total;
    };
    const body = (workspaceId: string | null) => ({
      surface,
      op: "data.kinds",
      params: {},
      workspaceId,
      projectId: P,
    });

    it("the person counts every space of the project it reads (B's deal is not A's)", async () => {
      expect(await deals(await read(body(WA)))).toBe(3);
    });

    it("a key bound to WA counts WA's part only, never A's whole floor", async () => {
      expect(await deals(await read(body(WA), A, WA))).toBe(1);
    });

    it("a key granted WA only (the project's home) counts WA's part, not WC's", async () => {
      const grant: KeyGrant = {
        scopes: [{ permissions: ["*"], workspaceIds: [WA] }],
        clientId: null,
      };
      const granted = await runWithGrant(grant, () => read(body(WA)));
      expect(await deals(granted)).toBe(1);
    });
  });

  describe("work.graph, entities.count and entities.window on the project, by who asks (finding 23c828e9)", () => {
    // D_C (A's, in WC) is filed in P and dated; D_A (WA) too. WA holds the
    // project's home, WC is a second space of it.
    const FILED_C = randomUUID();
    const DATE_DEF = randomUUID();
    const SESS_A = randomUUID();
    const SESS_C = randomUUID();
    const window = {
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-30T00:00:00Z",
    };
    beforeAll(async () => {
      await q(
        `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,'belongs_to_project')`,
        [FILED_C, A, D_C, P]
      );
      await q(
        `insert into property_defs (id, slug, value_type, profile_id, workspace_id) values ($1,'dueDate','date',null,null)`,
        [DATE_DEF]
      );
      await q(
        `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle, temporal_role) values ($1,$2,false,0,false,'due')`,
        [DEAL, DATE_DEF]
      );
      await q(
        `update entities set properties = '{"dueDate":"2026-12-12"}'::jsonb where id = any($1::uuid[])`,
        [[D_A, D_C]]
      );
      // The read goes through the property index, the projection of the date.
      await q(
        `insert into entity_property_index (entity_id, property_def_id, value_ts, value_day)
         select id, $2::uuid, '2026-12-12T00:00:00Z', '2026-12-12' from unnest($1::uuid[]) as id`,
        [[D_A, D_C], DATE_DEF]
      );
      await q(
        `insert into focus_sessions (id, user_id, title, goal, status, origin, workspace_id, project_id)
         values ($1,$3,'In WA','g','active','human',$4,$6), ($2,$3,'In WC','g','active','human',$5,$6)`,
        [SESS_A, SESS_C, A, WA, WC, P]
      );
    });
    afterAll(async () => {
      await q(`delete from focus_sessions where id = any($1::uuid[])`, [
        [SESS_A, SESS_C],
      ]);
      await q(
        `update entities set properties = '{}'::jsonb where id = any($1::uuid[])`,
        [[D_A, D_C]]
      );
      await q(`delete from entity_property_index where property_def_id = $1`, [
        DATE_DEF,
      ]);
      await q(`delete from profile_properties where property_def_id = $1`, [
        DATE_DEF,
      ]);
      await q(`delete from property_defs where id = $1`, [DATE_DEF]);
      await q(`delete from relations where id = $1`, [FILED_C]);
    });
    const body = (op: string, params: Record<string, unknown>) => ({
      surface,
      op,
      params,
      workspaceId: WA,
      projectId: P,
    });
    const grantedWA = <T>(fn: () => Promise<T>) =>
      runWithGrant(
        {
          scopes: [{ permissions: ["*"], workspaceIds: [WA] }],
          clientId: null,
        } as KeyGrant,
        fn
      );
    const total = async (res: Response) => {
      expect(res.status).toBe(200);
      return ((await res.json()) as { total: number }).total;
    };
    const countBody = body("entities.count", { profileSlug: "deal" });
    const windowBody = body("entities.window", window);
    const windowText = async (res: Response) => {
      expect(res.status, await res.clone().text()).toBe(200);
      return JSON.stringify(await res.json());
    };
    const sessionIds = async (res: Response) => {
      expect(res.status).toBe(200);
      return (
        (await res.json()) as { sessions: Array<{ id: string }> }
      ).sessions.map((x) => x.id);
    };

    it("entities.count: the person counts both spaces, a key bound or granted WA only WA's part", async () => {
      expect(await total(await read(countBody))).toBe(2);
      expect(await total(await read(countBody, A, WA))).toBe(1);
      expect(await total(await grantedWA(() => read(countBody)))).toBe(1);
    });

    it("entities.window: the person reads both spaces' dated things, a key bound or granted WA only WA's", async () => {
      const person = await windowText(await read(windowBody));
      expect(person).toContain(D_A);
      expect(person).toContain(D_C);
      const bound = await windowText(await read(windowBody, A, WA));
      expect(bound).toContain(D_A);
      expect(bound).not.toContain(D_C);
      const granted = await windowText(await grantedWA(() => read(windowBody)));
      expect(granted).toContain(D_A);
      expect(granted).not.toContain(D_C);
    });

    it("work.graph: the person reads both spaces' sessions, a key bound or granted WA only WA's", async () => {
      const wg = body("work.graph", {});
      expect(await sessionIds(await read(wg))).toEqual(
        expect.arrayContaining([SESS_A, SESS_C])
      );
      const bound = await sessionIds(await read(wg, A, WA));
      expect(bound).toContain(SESS_A);
      expect(bound).not.toContain(SESS_C);
      const granted = await sessionIds(await grantedWA(() => read(wg)));
      expect(granted).toContain(SESS_A);
      expect(granted).not.toContain(SESS_C);
    });
  });

  it("work.graph: the project's goals and sessions that A reads, through the door", async () => {
    const GOAL = randomUUID();
    const PARENT = randomUUID();
    const SESSION = randomUUID();
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status) values
         ($1,$3,$4,'Sub goal','active'), ($2,$3,$4,'Parent goal','active')`,
      [GOAL, PARENT, P, A]
    );
    await q(
      `insert into links (from_type, from_id, to_type, to_id, link_type, metadata)
       values ('track',$1,'track',$2,'serves','{"primary":true}'::jsonb)`,
      [GOAL, PARENT]
    );
    await q(
      `insert into focus_sessions (id, user_id, title, goal, status, origin, workspace_id, project_id, track_id)
       values ($1,$2,'Work','g','active','human',$3,$4,$5)`,
      [SESSION, A, WA, P, GOAL]
    );
    try {
      const body = {
        surface,
        op: "work.graph",
        params: {},
        workspaceId: null,
        projectId: P,
      };
      const res = await read(body);
      expect(res.status).toBe(200);
      const answer = (await res.json()) as {
        goals: Array<{ id: string; parentGoalId: string | null }>;
        sessions: Array<{ id: string; goalId: string | null }>;
        sections: Record<string, { status: string }>;
      };
      // One graph, not one entry per space.
      expect(answer).not.toHaveProperty("spaces");
      expect(
        Object.fromEntries(answer.goals.map((g) => [g.id, g.parentGoalId]))
      ).toEqual({ [GOAL]: PARENT, [PARENT]: null });
      expect(answer.sessions.map((s) => [s.id, s.goalId])).toEqual([
        [SESSION, GOAL],
      ]);
      expect(answer.sections.goals).toEqual({ status: "ok" });
      expect(await lastLog()).toMatchObject({
        op: "work.graph",
        project_id: P,
      });
    } finally {
      await q(`delete from focus_sessions where id = $1`, [SESSION]);
      await q(`delete from links where from_id = $1`, [GOAL]);
      await q(`delete from project_tracks where id in ($1,$2)`, [GOAL, PARENT]);
    }
  });

  it("a map of a project the viewer cannot see: 403, nothing read", async () => {
    for (const op of [
      "engine.map",
      "data.kinds",
      "graph.skeleton",
      "work.graph",
    ]) {
      const res = await read({
        surface,
        op,
        params: {},
        workspaceId: WA,
        projectId: P_B,
      });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { code?: string };
      expect(body.code).toBe("FRAME_SPACE_FORBIDDEN");
      expect(JSON.stringify(body)).not.toContain(PB_B);
    }
  });
});

/**
 * The count door under a project LENS (frame contract 29, review finding
 * 52ea0773): read ONCE over the viewer's floor narrowed to the project. Before
 * this, the op was neither a space op nor a merged op, so the door counted in
 * the host's space with the project dropped (or, with no space, the whole
 * floor). Rows rule out: the project dropped (WA holds a second deal NOT
 * filed in P), the whole floor counted (D_C in WC is not filed in P), another
 * person's filed thing counted (D_B), and a per-space sum.
 */
describe("entities.count on a project: what is filed in it, counted once", () => {
  const D_A2 = randomUUID(); // A's, in WA, NOT filed in P
  beforeAll(async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'deal','Row','{}'::jsonb,'{}'::jsonb)`,
      [D_A2, A, WA, DEAL]
    );
  });

  async function count(body: Record<string, unknown>): Promise<unknown> {
    const res = await read({
      surface,
      op: "entities.count",
      params: { profileSlug: "deal" },
      ...body,
    });
    const answer = await res.json();
    expect(res.status, JSON.stringify(answer)).toBe(200);
    return answer;
  }

  it("counts only the project's things the viewer reads, in the host's space or none", async () => {
    // D_A is filed in P and readable; D_A2 (same space) is not filed; D_C is
    // not filed; D_B is filed but B's.
    expect(await count({ workspaceId: WA, projectId: P })).toEqual({
      total: 1,
    });
    expect(await count({ workspaceId: null, projectId: P })).toEqual({
      total: 1,
    });
  });

  it("without the project lens, the host's space is counted as before", async () => {
    expect(await count({ workspaceId: WA })).toEqual({ total: 2 });
  });
});
