/**
 * A new pod's built-in tools exist as soon as it has an owner, and an install
 * never loses an automation for want of them.
 *
 * They were seeded only at the first start AFTER an owner existed: until that
 * restart, a template's automations that run one (`entity.query`, …) were
 * dropped, and the install still answered 201.
 *
 * Real: `ensureSynapCoreCapability` and the creation door it uses, the pod
 * role reader, `applyPackagePostWorkspace`, the automations router, the
 * finisher, the template-state writer, the whole schema on PGlite. Faked: the
 * advisory lock's own connection (one caller at a time per key, in process).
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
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
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { readTemplateState } from "@synap/database";
import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";
import {
  ensureSynapCoreCapability,
  SYNAP_CORE_DEFINITION,
} from "../capabilities/ensure-synap-core.js";
import { applyPackagePostWorkspace } from "../package-apply-post-workspace.js";
import { finishTemplateApply } from "../template-apply-finisher.js";
import {
  addWaitingAutomations,
  WAITS_FOR_TOOLS,
} from "./waiting-automations.js";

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
const state = async () =>
  readTemplateState(
    (
      await q<{ settings: unknown }>(
        `select settings from workspaces where id = $1`,
        [WS]
      )
    )[0]!.settings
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

/** Layer 2 of a first install, and its finisher. */
async function install() {
  const post = await applyPackagePostWorkspace({
    workspaceId: WS,
    userId: PERSON,
    scopes: [],
    body: { _meta: { slug: SLUG }, automations: [DIGEST] } as never,
  });
  await finishTemplateApply({
    workspaceId: WS,
    userId: PERSON,
    built: true,
    pendingVersionStamp: "h-1",
    post,
  });
  return post;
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

describe("the built-in tools of a new pod", () => {
  it("say they are not there while the pod has no owner, then are seeded once, also from two places at once", async () => {
    expect(await ensureSynapCoreCapability()).toBe(false);
    expect(await verbs()).toEqual([]);

    await anOwnerExists();
    expect(
      await Promise.all([
        ensureSynapCoreCapability(),
        ensureSynapCoreCapability(),
      ])
    ).toEqual([true, true]);
    expect(await verbs()).toEqual(
      SYNAP_CORE_DEFINITION.skills.map((s) => s.name).sort()
    );
  });

  it("an install that comes before them seeds them: nothing is left out", async () => {
    await anOwnerExists();
    const post = await install();
    expect(post.automations).toMatchObject([
      { name: "Digest", status: "created" },
    ]);
    expect(await automations()).toEqual([{ name: "Digest", status: "paused" }]);
    expect(await state()).toMatchObject({ state: "active", version: "h-1" });
  });

  it("with no owner yet, the install says what it left out; the pod adds it by itself, once, in the template's state, and the install is finished", async () => {
    const post = await install();
    expect(post.automations).toEqual([
      { name: "Digest", status: "error", message: WAITS_FOR_TOOLS },
    ]);
    expect(await automations()).toEqual([]);
    const waits = await state();
    expect(waits).toMatchObject({ state: "partial", version: null });
    expect(waits?.failures?.join()).toContain(WAITS_FOR_TOOLS);

    // Not ready yet: it still waits.
    await addWaitingAutomations();
    expect(await automations()).toEqual([]);
    expect((await state())?.waitingForTools?.[SLUG]?.automations).toHaveLength(
      1
    );

    await anOwnerExists();
    expect(await ensureSynapCoreCapability()).toBe(true);
    await Promise.all([addWaitingAutomations(), addWaitingAutomations()]);
    expect(await automations()).toEqual([{ name: "Digest", status: "paused" }]);
    const done = await state();
    expect(done).toMatchObject({ state: "active", version: "h-1" });
    expect(done?.waitingForTools).toBeUndefined();

    // Taken away by a person: a later pass does not bring it back.
    await q(`update automations set status = 'archived'`);
    await addWaitingAutomations();
    expect(await automations()).toEqual([
      { name: "Digest", status: "archived" },
    ]);
  });

  it("an install that has something else to finish stays unfinished, without the line that waited", async () => {
    await install();
    await q(
      `update workspaces set settings = jsonb_set(settings, '{template,failures}', (settings #> '{template,failures}') || '["playbooks:Qualify: refused"]'::jsonb) where id = $1`,
      [WS]
    );
    await anOwnerExists();
    await ensureSynapCoreCapability();
    await addWaitingAutomations();
    expect(await automations()).toHaveLength(1);
    expect(await state()).toMatchObject({
      state: "partial",
      version: null,
      failures: ["playbooks:Qualify: refused"],
    });
  });
});
