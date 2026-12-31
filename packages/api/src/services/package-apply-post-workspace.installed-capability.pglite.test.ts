/**
 * An update of a space leaves a capability that is already installed exactly
 * as it is: the yes was to the space. The person reads it before, on the page,
 * with what the capability would have made here. Real tables; only the
 * catalog's definition and the capability applier are stubbed (the real
 * applier over an edited skill: `create-from-definition.reapply-keeps-approval`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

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

// The database package reads its own `client-pg` (the permission check, the
// reconcile the preview runs), which a mock of the package's `db` export does
// not reach.
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

const c = vi.hoisted(() => ({ applied: [] as string[] }));
const MAIL_DEF = vi.hoisted(() => ({
  key: "mail",
  name: "Mail",
  skills: [{ name: "mail_send" }, { name: "mail_new_action" }],
  playbooks: [{ name: "Answer mail", goalTemplate: "g" }],
  automations: [{ name: "Every morning" }],
}));
vi.mock("./capabilities/create-from-definition.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadCapabilityTemplate: async () => MAIL_DEF,
  createCapabilityFromDefinition: async (def: { key: string }) => {
    c.applied.push(def.key);
    return { capabilityKey: def.key, created: {}, proposals: [] };
  },
}));
vi.mock("./package-updates/skill-reach.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  catalogCapability: async () => MAIL_DEF,
}));
vi.mock("./capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));

import { allSchemaTables, pgliteSchemaDdl } from "../__tests__/pglite-ddl.js";
import {
  leftOutLines,
  postWorkspaceLayersConverged,
} from "./capabilities/install-layers.js";
import { applyPackagePostWorkspace } from "./package-apply-post-workspace.js";
import { layerTwoLines } from "./package-updates/layer-two-lines.js";
import { applyCatalogLayerTwo } from "./template-apply/index.js";

const PERSON = randomUUID();
const WS = randomUUID();
const OTHER_WS = randomUUID();
const OLD = "a".repeat(64);
const NEW = "b".repeat(64);
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const installed = (key: string, hash: string, workspaceId: string | null) =>
  q(
    `insert into capabilities (id, name, template_key, workspace_id, created_by, metadata) values ($1,$2,$2,$3,$4,$5::jsonb)`,
    [
      randomUUID(),
      key,
      workspaceId,
      PERSON,
      JSON.stringify({ templateKey: key, contentHash: hash }),
    ]
  );
const apply = (body: Record<string, unknown>, update = true) =>
  applyPackagePostWorkspace({
    workspaceId: WS,
    userId: PERSON,
    body: body as never,
    ...(update ? { keepInstalledCapabilities: true } : {}),
  });
const linesOf = (items: unknown[]) =>
  layerTwoLines(
    { capabilities: items },
    { workspaceId: WS, userId: PERSON, slug: "crm" }
  );

beforeEach(async () => {
  c.applied = [];
  await h.client!.exec(`drop schema public cascade; create schema public;`);
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    PERSON,
    `${PERSON}@x.test`,
  ]);
  for (const id of [WS, OTHER_WS])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'w',$2,'{}'::jsonb)`,
      [id, PERSON]
    );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, PERSON]
  );
});

const MISSING = 'Playbook "Answer mail", Automation "Every morning"';
/** This space has what the capability makes in it. */
const madeHere = async () => {
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor) values ($1,$2,$3,'answer MAIL','g','active','is-agent')`,
    [randomUUID(), WS, PERSON]
  );
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status) values ($1,$2,$3,'Every morning','cron','{}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb,'active')`,
    [randomUUID(), WS, PERSON]
  );
};

describe("an update of a space, over an installed capability", () => {
  const MAIL = { templateKey: "mail" };
  const HOMES: Array<[string, string | null]> = [
    ["the pod's", null],
    ["this space's", WS],
  ];

  it.each(HOMES)(
    "%s, with a new version of its own: said before, and left as it is",
    async (_whose, home) => {
      await installed("mail", OLD, home);
      await madeHere();
      expect(await linesOf([MAIL])).toEqual({
        applied: [],
        replaced: [],
        kept: ['Tool "mail"'],
      });
      const bag = await apply({ capabilities: [MAIL] });
      expect(c.applied).toEqual([]);
      expect(bag.capabilities).toEqual([
        { key: "mail", status: "kept", name: "mail" },
      ]);
      expect(leftOutLines(bag)).toEqual([]);
      // Left on purpose: the space's own update is finished all the same.
      expect(postWorkspaceLayersConverged(bag)).toBe(true);
    }
  );

  it.each(HOMES)("%s, at the catalog's version: left too", async (_w, home) => {
    await installed("mail", NEW, home);
    await apply({ capabilities: [MAIL] });
    expect(c.applied).toEqual([]);
  });

  it("what it would have made in this space is named, before and after the yes", async () => {
    await installed("mail", NEW, null);
    expect((await linesOf([MAIL])).kept).toEqual([
      `Tool "mail". Not made here: ${MISSING}`,
    ]);
    const bag = await apply({ capabilities: [MAIL] });
    expect(leftOutLines(bag)).toEqual([
      `"mail" was already installed and stays as it is: not made here: ${MISSING}.`,
    ]);
  });

  it("an automation a person deleted here is not named", async () => {
    await installed("mail", NEW, null);
    await q(`update capabilities set metadata = metadata || $1::jsonb`, [
      JSON.stringify({
        automationsGiven: { [`${WS}:Every morning`]: "given" },
      }),
    ]);
    expect((await linesOf([MAIL])).kept).toEqual([
      'Tool "mail". Not made here: Playbook "Answer mail"',
    ]);
  });

  it.each([
    ["not installed", async () => undefined],
    ["another space's own", () => installed("mail", OLD, OTHER_WS)],
  ])("%s: set up as before", async (_state, make) => {
    await make();
    expect((await linesOf([MAIL])).kept).toBeUndefined();
    await apply({ capabilities: [MAIL] });
    expect(c.applied).toEqual(["mail"]);
  });

  it("a first install of a space still brings it up to date", async () => {
    await installed("mail", OLD, null);
    await apply({ capabilities: [MAIL] }, false);
    expect(c.applied).toEqual(["mail"]);
  });

  it("the template's own definition has no other update: written, and the page says a skill may ask again", async () => {
    await installed("mail", OLD, null);
    const own = { templateKey: "mail", definition: MAIL_DEF };
    const lines = await linesOf([own]);
    expect(lines.kept).toBeUndefined();
    expect(lines.applied).toEqual([
      expect.stringMatching(
        /brought up to date\. A skill you approved asks for your approval again/
      ),
    ]);
    await apply({ capabilities: [own] });
    expect(c.applied).toEqual(["mail"]);
  });

  it.each([
    ["on a space that was already here", false, []],
    ["with a space it has just built", true, ["mail"]],
  ])("a required package %s", async (_where, built, applied) => {
    await installed("mail", OLD, null);
    await applyCatalogLayerTwo({
      workspaceId: WS,
      userId: PERSON,
      source: "test",
      catalogPackage: {
        _meta: { slug: "pack", version: "1" },
        workspaceName: "Pack",
        capabilities: [MAIL],
      },
      packageSlug: "pack",
      finish: { built },
    });
    expect(c.applied).toEqual(applied);
  });
});
