/**
 * "ALWAYS", the server half (`governanceRules.alwaysFor`), on PGlite: the
 * kind a standing rule names and the WAITING requests each level's rule would
 * decide, the dry run behind "Also approve the N waiting like this one".
 *
 * Real: the router door and its visibility gate, the ONE derivation
 * (`deriveAlwaysRuleOptions`), the resolver's matcher (`draftRuleMatchesWrite`),
 * the stored-kind read (`storedEntityKinds`) and the reach table. Hand-built:
 * the proposal rows, in the envelope `createProposal` stores (as
 * `next-rung.pglite.test.ts`).
 *
 * Opt-in: the read saves no rule and approves nothing; the sheet approves the
 * listed ones through `proposals.batchApprove` only when the person ticks.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    getDb: async () => holder.db,
    eventRepository: { append: async () => undefined },
    // The real SSOT insert, on the test database (it binds its own client by
    // default; the executor parameter is its documented seam).
    insertPendingProposal: (input: unknown) =>
      (actual.insertPendingProposal as (i: unknown, e: unknown) => unknown)(
        input,
        holder.db
      ),
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../notifications/notify-proposal-created-ordered.js", () => ({
  notifyProposalCreatedOrdered: vi.fn(async () => undefined),
}));
vi.mock("../../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../../middleware/audit-log.js", async () => {
  const { t } = await import("../../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  proposals,
  governanceRules,
  users,
  workspaces,
  workspaceMembers,
  entities,
  profiles,
  apiKeys,
  projects,
  podMembers,
  projectMembers,
  type db as DatabaseHandle,
} from "@synap/database";
import { governanceRulesRouter } from "../../../routers/governance-rules.js";
import type { Context } from "../../../types/context.js";

type Database = typeof DatabaseHandle;

const OWNER = "user-owner";
const OUTSIDER = "user-outsider";
const AGENT = "agent-1";
const OTHER_AGENT = "agent-2";
const WS = "11111111-1111-4111-8111-111111111111";
const CHANGE_PROFILE = "22222222-2222-4222-8222-222222222222";

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

let client: PGlite;

beforeEach(async () => {
  client = new PGlite();
  for (const table of [
    proposals,
    governanceRules,
    users,
    workspaces,
    workspaceMembers,
    entities,
    profiles,
    apiKeys,
    projects,
    // The waiting-requests read is floored by `userVisibleWhere`.
    podMembers,
    projectMembers,
  ]) {
    await client.exec(ddlFor(table as unknown as PgTable));
  }
  await client.exec(`
    insert into users (id, email, user_type) values
      ('${OWNER}', 'o@x.test', 'human'),
      ('${OUTSIDER}', 'x@x.test', 'human');
    insert into users (id, email, user_type, created_by_user_id) values
      ('${AGENT}', 'a@x.test', 'agent', '${OWNER}'),
      ('${OTHER_AGENT}', 'b@x.test', 'agent', '${OWNER}');
    insert into workspaces (id, name, owner_id) values ('${WS}', 'Work', '${OWNER}');
    insert into workspace_members (workspace_id, user_id, role) values
      ('${WS}', '${OWNER}', 'owner');
  `);
  await client.query(
    `insert into profiles (id, slug, display_name) values ($1, 'change', 'Change')`,
    [CHANGE_PROFILE]
  );
  holder.db = drizzle(client, {
    schema: { proposals, governanceRules, users, workspaces, workspaceMembers },
  }) as unknown as Database;
});

function caller(userId: string) {
  return governanceRulesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: WS,
  } as unknown as Context);
}

/** A record of a kind: a `change` through its profile, else its `type`. */
async function record(kind: "change" | "note"): Promise<string> {
  const id = randomUUID();
  await client.query(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title)
     values ($1, $2, $3, $4, $5, 'x')`,
    [id, OWNER, WS, kind, kind === "change" ? CHANGE_PROFILE : null]
  );
  return id;
}

/** A PENDING agent update of `target`, whose payload names no kind. */
async function update(o: {
  target: string;
  agent?: string;
  governanceReason?: string | null;
}): Promise<string> {
  const id = randomUUID();
  const envelope = {
    requestId: randomUUID(),
    source: "ai",
    sourceId: OWNER,
    workspaceId: WS,
    targetType: "entity",
    targetId: o.target,
    changeType: "update",
    data: { id: o.target, properties: { session: "s-1" } },
  };
  await client.query(
    `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id, agent_user_id, governance_reason)
     values ($1, $2, 'pending', 'update', 'entity', $3, $4::jsonb, $5, $6, $5, $7)`,
    [
      id,
      WS,
      o.target,
      JSON.stringify(envelope),
      o.agent ?? AGENT,
      OWNER,
      o.governanceReason ?? null,
    ]
  );
  return id;
}

async function statuses(): Promise<string[]> {
  return (
    await client.query<{ status: string }>(`select status from proposals`)
  ).rows.map((r) => r.status);
}

describe("governanceRules.alwaysFor", () => {
  it("names the target's stored kind when the update's payload names none", async () => {
    const asked = await update({ target: await record("change") });
    expect((await caller(OWNER).alwaysFor({ proposalId: asked })).kind).toBe(
      "change"
    );
  });

  it("counts, per level, the waiting requests the rule would decide", async () => {
    const asked = await update({ target: await record("change") });
    const sameAgent = await update({ target: await record("change") });
    const otherAgent = await update({
      target: await record("change"),
      agent: OTHER_AGENT,
    });
    // Not counted: another kind, and a floor no rule reaches.
    await update({ target: await record("note") });
    await update({
      target: await record("change"),
      governanceReason: "AGENT_SET_OFF_AUTOMATION",
    });

    const answer = await caller(OWNER).alwaysFor({ proposalId: asked });
    const byLevel = Object.fromEntries(
      answer.covered.map((c) => [c.level, [...c.proposalIds].sort()])
    );
    expect(byLevel).toEqual({
      agent: [sameAgent],
      pod: [sameAgent, otherAgent].sort(),
    });
  });

  it("opt-in: the read saves no rule and approves nothing", async () => {
    const asked = await update({ target: await record("change") });
    await update({ target: await record("change") });
    await caller(OWNER).alwaysFor({ proposalId: asked });
    expect(await statuses()).toEqual(["pending", "pending"]);
    const rules = await client.query(`select id from governance_rules`);
    expect(rules.rows).toHaveLength(0);
  });

  it("a floored request offers no approve, so nothing is counted", async () => {
    const asked = await update({
      target: await record("change"),
      governanceReason: "AGENT_SET_OFF_AUTOMATION",
    });
    await update({ target: await record("change") });
    expect(
      (await caller(OWNER).alwaysFor({ proposalId: asked })).covered
    ).toEqual([]);
  });

  it("a request the caller cannot see answers like one that does not exist", async () => {
    const asked = await update({ target: await record("change") });
    await expect(
      caller(OUTSIDER).alwaysFor({ proposalId: asked })
    ).rejects.toThrow();
  });
});
