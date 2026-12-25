/**
 * A new pod has its built-in tools as soon as it has an owner, and an install
 * that comes before them seeds them itself.
 *
 * They were seeded only by a start that found an owner: until somebody
 * restarted the pod, a template's automations that run one (`entity.query`, …)
 * were dropped.
 *
 * Real: `seedForOwner` and the four seeders it runs, the pod role reader,
 * `applyPackagePostWorkspace`, the automations router, the whole schema on
 * PGlite. Faked: the advisory lock's own connection (one caller at a time per
 * key, in process).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init() {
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const held = new Map<string, Promise<unknown>>();
  return {
    ...actual,
    db,
    getDb: async () => db,
    withAdvisoryLock: (k1: string, k2: string, fn: () => Promise<unknown>) => {
      const key = `${k1}/${k2}`;
      const run = (held.get(key) ?? Promise.resolve()).then(fn);
      held.set(
        key,
        run.catch(() => undefined)
      );
      return run;
    },
  };
});
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { runWithGrant } from "@synap/database";
import { allSchemaTables, pgliteSchemaDdl } from "../__tests__/pglite-ddl.js";
import { SYNAP_CORE_DEFINITION } from "./capabilities/ensure-synap-core.js";
import {
  applyPackagePostWorkspace,
  TOOLS_NOT_READY,
} from "./package-apply-post-workspace.js";
import { seedForOwner } from "./seed-for-owner.js";

const PERSON = randomUUID();
const WS = randomUUID();
const SLUG = "clients";
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const verbs = async () =>
  (
    await q<{ name: string }>(
      `select name from skills where workspace_id is null and kind = 'builtin' order by name`
    )
  ).map((r) => r.name);
const automations = () =>
  q<{ name: string; status: string }>(
    `select name, status from automations order by name`
  );
/** What the owner's seed writes: the Pod Admin space and its owner. */
async function anOwnerExists() {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin','{"systemSlug":"pod-admin"}'::jsonb)`,
    [id, PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), id, PERSON]
  );
}

const DIGEST = {
  key: "clients.digest",
  name: "Digest",
  triggerType: "event",
  triggerConfig: { eventPattern: "entity.create.completed" },
  status: "paused",
  flowDefinition: {
    nodes: [
      {
        id: "read",
        type: "capability",
        position: { x: 0, y: 0 },
        data: {
          verbId: "entity.query",
          parameters: { profileSlug: "task", limit: 5 },
        },
      },
    ],
    edges: [],
  },
};

/** Layer 2 of an install: what it says of each automation. */
async function install(...automations: object[]) {
  const post = await applyPackagePostWorkspace({
    workspaceId: WS,
    userId: PERSON,
    scopes: [],
    body: { _meta: { slug: SLUG }, automations } as never,
  });
  return post.automations as Array<{
    name: string;
    status: string;
    message?: string;
  }>;
}

beforeEach(async () => {
  await h.client!.exec(`drop schema public cascade; create schema public;`);
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    PERSON,
    `${PERSON}@x.test`,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Clients',$2,$3,$4::jsonb)`,
    [
      WS,
      PERSON,
      SLUG,
      JSON.stringify({
        template: { slug: SLUG, version: null, state: "building", at: "t0" },
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, PERSON]
  );
  // The intents the migrations declare: a verb names one, and `send_message`
  // carries the input `messaging.send` is mapped from (0369).
  for (const intent of new Set(
    SYNAP_CORE_DEFINITION.skills.flatMap((v) => (v.intent ? [v.intent] : []))
  ))
    await q(
      `insert into capability_intents (slug, effect, statement, input_schema) values ($1,'read',$1,$2::jsonb)`,
      [
        intent,
        intent === "send_message"
          ? JSON.stringify({
              type: "object",
              properties: { to: {}, text: {}, subject: {} },
            })
          : null,
      ]
    );
});

describe("what a new pod seeds for its owner", () => {
  const seeded = async () => ({
    verbs: await verbs(),
    agents: (await q(`select id from users where user_type = 'agent'`)).length,
    imports: (await q(`select id from playbooks where name = 'Import'`)).length,
    skills: (await q(`select id from skills where slug like 'system/%'`))
      .length,
  });

  it("nothing while it has no owner; then all of it, once, also from two places at once", async () => {
    expect(await seedForOwner()).toBe(false);
    expect(await seeded()).toEqual({
      verbs: [],
      agents: 0,
      imports: 0,
      skills: 0,
    });

    await anOwnerExists();
    expect(await Promise.all([seedForOwner(), seedForOwner()])).toEqual([
      true,
      true,
    ]);
    const first = await seeded();
    expect(first.verbs).toEqual(
      SYNAP_CORE_DEFINITION.skills.map((s) => s.name).sort()
    );
    expect(first).toMatchObject({ agents: 1, imports: 1 });
    expect(first.skills).toBeGreaterThan(0);
    expect(await seedForOwner()).toBe(true);
    expect(await seeded()).toEqual(first);
  });

  it("an install that comes before it seeds first: nothing is left out", async () => {
    await anOwnerExists();
    expect(await install(DIGEST)).toMatchObject([
      { name: "Digest", status: "created" },
    ]);
    expect(await automations()).toEqual([{ name: "Digest", status: "paused" }]);
  });

  it("the seed is the pod's own act: a limited key that installs does not narrow it", async () => {
    await anOwnerExists();
    await runWithGrant({ permissions: [] } as never, () => install(DIGEST));
    expect(await verbs()).toEqual(
      SYNAP_CORE_DEFINITION.skills.map((s) => s.name).sort()
    );
  });

  it("on a pod that was seeded, an install brings back nothing a person took away", async () => {
    await anOwnerExists();
    await seedForOwner();
    await q(`update skills set approved = false where name = 'channel.create'`);
    await q(`delete from skills where name = 'entity.query'`);
    const before = await q(
      `select name, approved from skills where kind = 'builtin' order by name`
    );

    expect(await install(DIGEST)).toEqual([
      { name: "Digest", status: "error", message: TOOLS_NOT_READY },
    ]);
    expect(await automations()).toEqual([]);
    expect(
      await q(
        `select name, approved from skills where kind = 'builtin' order by name`
      )
    ).toEqual(before);
  });

  it("an install beside a seed that runs waits for it", async () => {
    await anOwnerExists();
    const [, said] = await Promise.all([seedForOwner(), install(DIGEST)]);
    expect(said).toMatchObject([{ name: "Digest", status: "created" }]);
  });

  it("when the seed fails, the install says what it left out; doing it again adds it once, in the template's state", async () => {
    const other = {
      ...DIGEST,
      key: "clients.other",
      name: "Other",
      flowDefinition: {
        nodes: [
          {
            ...DIGEST.flowDefinition.nodes[0]!,
            data: { verbId: "nobody.has_this", parameters: {} },
          },
        ],
        edges: [],
      },
    };
    // Both at once: the tool nobody has is the reason to read.
    const both = {
      ...DIGEST,
      key: "clients.both",
      name: "Both",
      flowDefinition: {
        nodes: [
          DIGEST.flowDefinition.nodes[0]!,
          { ...other.flowDefinition.nodes[0]!, id: "second" },
        ],
        edges: [],
      },
    };
    // No owner to seed for.
    const [digest, unknown, mixed] = await install(DIGEST, other, both);
    expect(mixed!.message).toContain("nobody.has_this");
    expect(digest).toEqual({
      name: "Digest",
      status: "error",
      message: TOOLS_NOT_READY,
    });
    // Refused for a reason of its own: said as it is.
    expect(unknown).toMatchObject({ status: "error" });
    expect(unknown!.message).toContain("nobody.has_this");
    expect(await automations()).toEqual([]);

    await anOwnerExists();
    await install(DIGEST);
    await install(DIGEST);
    expect(await automations()).toEqual([{ name: "Digest", status: "paused" }]);
  });
});
