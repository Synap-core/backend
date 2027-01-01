/**
 * Approved playbook edits never overwrite a newer version (finding 4f3db0c9),
 * and two edits of two different stages both land.
 *
 * The defect: an agent's stage edit is filed with the WHOLE stage list it was
 * built on, and the `playbook/update` executor replays that list on approval.
 * A later approved edit of another stage brought back the old copy of the
 * first: the first edit was lost.
 *
 * The fix: the gate stamps `__editBase` (each stage's fingerprint and the key
 * order at filing); the approval merges the stages the edit changed onto the
 * CURRENT list, each only if it still holds its base, else CONFLICT.
 *
 * Driven through the REAL `playbooks.update` on PGlite: the gate is stubbed to
 * file the agent's call (its payload kept as the proposal row keeps it), and
 * an approval is that payload replayed the way the executor replays it
 * (`executors/playbook.ts` REPLAYED keys). Harness as
 * `playbooks.versions-kept.pglite.test.ts`.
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
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
  };
});
// The gate: an agent's edit is PROPOSED (its payload kept, as the proposal
// row stores it); the person's replay of an approved one is allowed.
const gate = vi.hoisted(() => ({
  propose: false,
  filed: [] as Array<Record<string, unknown>>,
}));
vi.mock("../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(
    async (req: { data: Record<string, unknown> }) => {
      if (!gate.propose) return { allowed: true };
      gate.filed.push(req.data);
      return { proposalId: `p${gate.filed.length}`, proposalType: "playbook" };
    }
  ),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => undefined,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { playbooksRouter } from "./playbooks.js";

const OWNER = randomUUID();
const WS = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.name === "version"
          ? " default 1"
          : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const caller = () =>
  playbooksRouter.createCaller({
    authenticated: true,
    userId: OWNER,
    workspaceId: WS,
    workspaceRole: "owner",
  } as never);

const stage = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  name: key,
  category: "started" as const,
  ...extra,
});

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Studio',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, OWNER]
  );
}, 120_000);

async function create(name: string, stages: unknown[]): Promise<string> {
  gate.propose = false;
  const out = (await caller().create({
    name,
    goalTemplate: `Do ${name}`,
    stages,
  } as never)) as { playbook?: { id: string } };
  return out.playbook!.id;
}

/** An agent's edit: filed, not written. Returns the stored payload. */
async function propose(patch: Record<string, unknown>) {
  gate.propose = true;
  await caller().update(patch as never);
  gate.propose = false;
  return gate.filed[gate.filed.length - 1]!;
}

/** The approval: the stored payload replayed as the executor replays it. */
const approve = (payload: Record<string, unknown>) =>
  caller().update(payload as never);

async function stagesOf(id: string) {
  const { rows } = await q(`select stages from playbooks where id = $1`, [id]);
  return (rows[0] as { stages: Array<{ key: string; name: string }> }).stages;
}

describe("approved playbook edits never overwrite a newer version", () => {
  it("two edits of two different stages, proposed from one version: both land", async () => {
    const id = await create("Two edits", [stage("draft"), stage("review")]);
    const a = await propose({
      id,
      stages: [stage("draft", { name: "Write it" }), stage("review")],
    });
    const b = await propose({
      id,
      stages: [stage("draft"), stage("review", { name: "Read it" })],
    });
    await approve(a);
    await approve(b);
    expect((await stagesOf(id)).map((s) => s.name)).toEqual([
      "Write it",
      "Read it",
    ]);
  });

  it("two edits of the SAME stage: the second approval is refused, the first kept", async () => {
    const id = await create("Same stage", [stage("draft"), stage("review")]);
    const a = await propose({
      id,
      stages: [stage("draft", { name: "Mine" }), stage("review")],
    });
    const b = await propose({
      id,
      stages: [stage("draft", { name: "Theirs" }), stage("review")],
    });
    await approve(a);
    await expect(approve(b)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/STALE_REVISION.*stages\.draft/),
    });
    expect((await stagesOf(id)).map((s) => s.name)).toEqual(["Mine", "review"]);
  });

  it("an added stage lands after the stage it follows, a stage added meanwhile stays", async () => {
    const id = await create("Add one", [stage("draft"), stage("ship")]);
    const a = await propose({
      id,
      stages: [stage("draft"), stage("review"), stage("ship")],
    });
    const b = await propose({
      id,
      stages: [stage("draft"), stage("ship"), stage("announce")],
    });
    await approve(b);
    await approve(a);
    expect((await stagesOf(id)).map((s) => s.key)).toEqual([
      "draft",
      "review",
      "ship",
      "announce",
    ]);
  });

  it("a name edit is refused when the name changed meanwhile, not when a stage did", async () => {
    const id = await create("Named", [stage("draft")]);
    const rename = await propose({ id, name: "Renamed by the agent" });
    const stageEdit = await propose({
      id,
      stages: [stage("draft", { name: "Write" })],
    });
    await approve(stageEdit);
    await approve(rename);
    const { rows } = await q(`select name from playbooks where id = $1`, [id]);
    expect((rows[0] as { name: string }).name).toBe("Renamed by the agent");

    const again = await propose({ id, name: "Second rename" });
    await caller().update({ id, name: "The person's name" } as never);
    await expect(approve(again)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
