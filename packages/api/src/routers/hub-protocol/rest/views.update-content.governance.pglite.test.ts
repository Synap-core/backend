/**
 * Replacing a board's whole content through the REAL governance gate
 * (`checkPermissionOrPropose`, as the Hub `views.updateContent` door and the
 * MCP tool synap_update_view_content call it), on PGlite with every
 * @synap/database table, as an AI-preset key on a pod with the `@reversible`
 * default (migration 0282).
 *
 * Replacing a board's content is a proposal by default: it removes the pieces
 * a person kept and records nothing to restore them (founder rule 2026-11-13,
 * the same as changing or removing shapes). Rows, each ruling out a wrong
 * outcome:
 *  - the agent's replace is ONE pending proposal, never applied;
 *  - CONTROL: a reversible door (`view/create`) on the same key and pod still
 *    applies at once, so the proposal is the class of `view/updateContent`
 *    and not a missing default;
 *  - a person's own write is never a proposal;
 *  - a person's explicit rule naming the write lets it apply (checked last,
 *    the rule is a row in the store).
 *
 * The line whose revert fails the first row: `"view/updateContent":
 * "disruptive"` in REVERSIBILITY_DOOR_CLASS (@synap/governance-policy).
 * NEEDS-DOGFOOD: a real pod's rules and a running realtime server.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  grantOfScope,
  runWithActingAgent,
  runWithGrant,
  setPodClassDefault,
} from "@synap/database";
import { REVERSIBLE_CLASS_PATTERN } from "@synap/governance-policy";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { checkPermissionOrPropose } from "../../../utils/permission-check.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
const SPACE = randomUUID();
const VIEW = randomUUID();

const AI_PRESET = grantOfScope({
  permissions: [
    ...GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!.grant
      .permissions,
  ],
});
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** As the key-auth doors run a request: the key's grant, then its agent. */
const asKey = <T>(fn: () => Promise<T>) =>
  runWithGrant(AI_PRESET, () => runWithActingAgent(AGENT, fn));

const replaceContent = (agent: boolean) =>
  checkPermissionOrPropose({
    userId: OWNER,
    ...(agent ? { agentUserId: AGENT, source: "intelligence" as const } : {}),
    workspaceId: SPACE,
    subjectType: "view",
    action: "updateContent",
    data: { id: VIEW, version: 1, store: {} },
  });

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    OWNER,
    "owner@x.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
    [AGENT, "agent@x.test", OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, provisioning_status, settings) values ($1,'Space',$2,'ready','{}'::jsonb)`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
    [randomUUID(), SPACE, AGENT]
  );
  await q(
    `insert into views (id, user_id, workspace_id, type, category, name, metadata, config) values ($1, $2, $3, 'whiteboard', 'canvas', 'Board', '{}'::jsonb, '{}'::jsonb)`,
    [VIEW, OWNER, SPACE]
  );
  // The pod default every pod is seeded with (migration 0282).
  await setPodClassDefault(h.db as never, {
    pattern: REVERSIBLE_CLASS_PATTERN,
    enabled: true,
    userId: OWNER,
  });
}, 120_000);

describe("replacing a board's content through the real gate", () => {
  it("an agent's replace is a pending proposal, never applied", async () => {
    const verdict = await asKey(() => replaceContent(true));
    expect(verdict).toHaveProperty("proposalId");
    expect(verdict).toMatchObject({ granted: false });
    const proposalId = (verdict as { proposalId: string }).proposalId;
    const { rows } = await q<Record<string, unknown>>(
      `select status, agent_user_id, target_type from proposals where id = $1`,
      [proposalId]
    );
    expect(rows[0]).toMatchObject({
      status: "pending",
      agent_user_id: AGENT,
      target_type: "view",
    });
  });

  it("CONTROL: a reversible door on the same key and pod still applies at once", async () => {
    const verdict = await asKey(() =>
      checkPermissionOrPropose({
        userId: OWNER,
        agentUserId: AGENT,
        source: "intelligence",
        workspaceId: SPACE,
        subjectType: "view",
        action: "create",
        data: { name: "New view" },
      })
    );
    expect(verdict).toMatchObject({ granted: true });
  });

  it("a person's own write is never a proposal", async () => {
    const verdict = await replaceContent(false);
    expect(verdict).toMatchObject({ granted: true });
  });

  it("a person's rule naming the write lets the agent apply it", async () => {
    await q(
      `insert into governance_rules (id, principal_kind, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by, created_at)
       values (gen_random_uuid(), 'any', 'workspace', $1, 'action', 'view.updateContent', 'auto', $2, now())`,
      [SPACE, OWNER]
    );
    const verdict = await asKey(() => replaceContent(true));
    expect(verdict).toMatchObject({ granted: true });
  });
});
