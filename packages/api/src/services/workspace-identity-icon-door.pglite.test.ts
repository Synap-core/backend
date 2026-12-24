/**
 * `workspaces.setIdentityIcon`: the door the icon picker writes a space's icon
 * through (`settings.identity.icon`), through the REAL procedure and the REAL
 * `WorkspaceRepository.setIdentityIcon` on PGlite. Stubbed: the permission
 * gate (its own tests), the event append and the side-effect bus.
 *
 * Rows rule out:
 *  - an icon write that replaces the settings (`workspaces.update` does: it
 *    would erase every other setting) or drops the colour slot beside it;
 *  - clearing that removes more than the icon;
 *  - an icon outside the grammar (a word, a bad glyph name) stored, or filed
 *    as a proposal an approval would refuse;
 *  - an agent's (gated) call applied instead of proposed.
 *
 * Cannot see: the approval replay (the executors suite), the host mapping
 * (pod admin `bridge-writes.test.ts`).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  tables: [] as unknown[],
  gate: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { is } = await import("drizzle-orm");
  const { PgTable } = await import("drizzle-orm/pg-core");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const tables = Object.entries(actual).filter(([, v]) => is(v, PgTable));
  h.tables = tables.map(([, v]) => v);
  const pg = drizzle(client, { schema: Object.fromEntries(tables) as never });
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/permission-check.js")>()),
  checkPermissionOrPropose: (...a: unknown[]) => h.gate(...a),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: () => undefined }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  emitSideEffects: () => undefined,
  // The door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { workspacesRouter } from "../routers/workspaces.js";

const ALICE = "user-alice";
const WS = "55555555-5555-4555-8555-555555555555";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def =
      c.primary && type === "uuid" ? " default gen_random_uuid()" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  const schema = cfg.schema ? `"${cfg.schema}".` : "";
  return `create table if not exists ${schema}"${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const SEED = {
  theme: "dark",
  aiGovernance: { proposalApprovalPolicy: "owner_only" },
  identity: { colorSlot: 4 },
};

const settingsOf = async () =>
  (
    await q<{ settings: Record<string, unknown> }>(
      `select settings from workspaces where id = $1`,
      [WS]
    )
  ).rows[0]!.settings;

const caller = () =>
  workspacesRouter.createCaller({
    authenticated: true,
    userId: ALICE,
    workspaceId: WS,
    workspaceRole: "owner",
  } as never);

beforeAll(async () => {
  for (const t of h.tables) {
    const cfg = getTableConfig(t as PgTable);
    if (cfg.schema)
      await h.client!.exec(`create schema if not exists "${cfg.schema}";`);
    await h.client!.exec(ddlFor(t as PgTable));
  }
  await q(
    `insert into users (id, name, email, user_type) values ($1,'Alice',$2,'human')`,
    [ALICE, "a@x.io"]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings, created_at, updated_at) values ($1,'Builder',$2,$3::jsonb,now(),now())`,
    [WS, ALICE, JSON.stringify(SEED)]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values (gen_random_uuid(),$1,$2,'owner',now())`,
    [WS, ALICE]
  );
});

beforeEach(async () => {
  h.gate.mockReset();
  h.gate.mockResolvedValue({ granted: true });
  await q(`update workspaces set settings = $2::jsonb where id = $1`, [
    WS,
    JSON.stringify(SEED),
  ]);
});

describe("workspaces.setIdentityIcon sets and clears the icon, nothing else", () => {
  it("writes ONLY identity.icon: the colour slot and every other setting stay", async () => {
    const res = await caller().setIdentityIcon({
      workspaceId: WS,
      icon: "glyph:rocket",
    });
    expect(res).toMatchObject({ status: "updated" });
    expect(await settingsOf()).toEqual({
      ...SEED,
      identity: { colorSlot: 4, icon: "glyph:rocket" },
    });
  });

  it("creates identity when the space has none; an emoji is stored whole", async () => {
    await q(
      `update workspaces set settings = '{"theme":"dark"}'::jsonb where id = $1`,
      [WS]
    );
    await caller().setIdentityIcon({ workspaceId: WS, icon: "🚀" });
    expect(await settingsOf()).toEqual({
      theme: "dark",
      identity: { icon: "🚀" },
    });
  });

  it("null removes the icon and keeps the colour slot", async () => {
    await caller().setIdentityIcon({ workspaceId: WS, icon: "🚀" });
    await caller().setIdentityIcon({ workspaceId: WS, icon: null });
    expect(await settingsOf()).toEqual(SEED);
  });

  it("an icon outside the grammar is refused before the gate, and nothing is stored", async () => {
    for (const icon of ["rocket", "glyph:Not A Name", "two 🚀🚀 words"]) {
      await expect(
        caller().setIdentityIcon({ workspaceId: WS, icon })
      ).rejects.toThrow();
    }
    expect(h.gate).not.toHaveBeenCalled();
    expect(await settingsOf()).toEqual(SEED);
  });

  it("a gated call is proposed with its proposal and writes nothing", async () => {
    h.gate.mockResolvedValue({
      granted: false,
      proposalId: "99999999-9999-4999-8999-999999999999",
      proposalType: "workspace/update",
    });
    const res = await caller().setIdentityIcon({ workspaceId: WS, icon: "🚀" });
    expect(res).toMatchObject({
      status: "proposed",
      proposalId: "99999999-9999-4999-8999-999999999999",
    });
    expect(h.gate).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "workspace",
        action: "update",
        data: { id: WS, operation: "set_identity_icon", icon: "🚀" },
      })
    );
    expect(await settingsOf()).toEqual(SEED);
  });
});
