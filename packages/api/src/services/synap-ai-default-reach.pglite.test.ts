/**
 * Synap AI works from day one (founder, 15 Dec 2026, C5: "AI that reaches the
 * member's spaces, without deletes") — end to end on PGlite.
 *
 * Pinned:
 *   J  a person who JOINS (the real `acceptInviteFor`) can chat from a pod
 *      app at once: the chat door's question (`synapAiGate`) is open with no
 *      trip to "Your AI", and their AI's ceiling reads and writes records and
 *      documents in their spaces, never deletes, never approves;
 *   J2 a space invite (one more space, not the pod) gives none;
 *   K  a grant the person set is kept as it is;
 *   B  a MANAGED pod gives every member the same default ONCE (stamped: a
 *      person who later takes their AI's access away is not given it back);
 *      a self-serve pod is left as it is;
 *   N  one limit per AI (decision 5): a Synap AI whose list a person narrowed
 *      before it held a key is never widened by the default reach minted
 *      after the fold (the managed-pod backfill, an invite): it is held to
 *      its list and surfaced for review.
 *
 * Seams replaced, and why: the event store and `auditLog` write through the
 * postgres-js client this harness has not (recorders); the team-person bridge
 * is best-effort and not what is tested; the accept helpers are the REAL ones,
 * bound to this PGlite.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  class RecordingEventRepository {
    constructor(_sql?: unknown) {}
    async append(event: unknown) {
      return event;
    }
  }
  const call = (fn: unknown, ...args: unknown[]) =>
    (fn as (...a: unknown[]) => Promise<unknown>)(...args);
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    EventRepository: RecordingEventRepository,
    eventRepository: { append: async () => undefined },
    ensureTeamPersonForMember: async () => undefined,
    recordInviteAcceptance: (invite: unknown, userId: string) =>
      call(actual.recordInviteAcceptance, invite, userId, h.db),
    listPodInviteFanOutWorkspaceIds: () =>
      call(actual.listPodInviteFanOutWorkspaceIds, h.db),
  };
});

vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  AI_PRESET_ALWAYS_ASKS,
  aiDefaultCapabilities,
  matchGrantRole,
  permits,
  type GrantRequest,
} from "@synap-core/types/grants";
import { acceptInviteFor } from "../routers/workspaces/accept-invite-for.js";
import {
  backfillManagedPodSynapAiReach,
  ensureSynapAiKey,
  grantOwnerSynapAiDefaultReach,
  grantPodOwnerSynapAiReachIfNeverSet,
  grantSynapAiDefaultReach,
  resolveSynapAiCeiling,
  SYNAP_AI_DEFAULT_PERMISSIONS,
  synapAiGate,
} from "./synap-ai-ceiling.js";
import { replaceKeyGrants } from "./key-grant-change.js";
import { ensurePersonalAgentUser } from "../utils/personal-agent-user.js";
import { listHeldAgents } from "./signals/access-requests.js";
import {
  foldAgentLimitsIntoGrants,
  readAgentLimit,
  readAgentLimitFold,
} from "@synap/database";
import { decideAgentPolicy } from "@synap/governance-policy";

const OWNER = "human-owner";
const ISSUER = "https://pod.test.synap.live";
const BRAND = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

async function addHuman(id: string): Promise<void> {
  await q(
    `insert into users (id, email, name, user_type) values ($1, $2, $3, 'human')`,
    [id, `${id}@x`, id]
  );
}

async function podInvite(
  email: string,
  space?: string
): Promise<typeof schema.invites.$inferSelect> {
  const [row] = await q<{ id: string }>(
    `insert into invites (id, token, email, type, role, invited_by, workspace_id, expires_at, created_at)
     values (gen_random_uuid(), $1, $2, $4, 'editor', $3, $5, now() + interval '7 days', now())
     returning id`,
    [randomUUID(), email, OWNER, space ? "workspace" : "pod", space ?? null]
  );
  const invite = await (h.db as any).query.invites.findFirst({
    where: (t: any, { eq }: any) => eq(t.id, row!.id),
  });
  return invite;
}

/** The person's Synap AI ceiling, as the chat door reads it. */
async function ceilingOf(personId: string) {
  const { agentUserId } = await ensureSynapAiKey(personId);
  return resolveSynapAiCeiling(personId, agentUserId);
}

function mayDo(
  scopes: ReadonlyArray<{ permissions: readonly string[] }>,
  req: GrantRequest
): boolean {
  return scopes.some((s) => permits(s, req));
}

beforeAll(async () => {
  process.env.PUBLIC_URL = ISSUER;
  process.env.POD_ADMIN_URL = "https://pod-admin.test.synap.live";
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await addHuman(OWNER);
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Brand', $2)`,
    [BRAND, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), BRAND, OWNER]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'owner')`,
    [OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from pod_settings`);
});

describe("J — a person who joins can chat from a pod app at once", () => {
  it("their Synap AI is connected with the default reach: records and documents, a soft delete only, never a review", async () => {
    const NEWBIE = "human-newbie";
    await addHuman(NEWBIE);
    // Before joining, the chat door asks them to connect their AI.
    expect(await synapAiGate(NEWBIE, ISSUER)).toMatchObject({
      open: false,
      body: { code: "SYNAP_AI_NOT_CONNECTED" },
    });

    await acceptInviteFor(await podInvite(`${NEWBIE}@x`), {
      id: NEWBIE,
      email: `${NEWBIE}@x`,
    });

    expect(await synapAiGate(NEWBIE, ISSUER)).toEqual({ open: true });
    const ceiling = await ceilingOf(NEWBIE);
    expect(ceiling.status).toBe("ok");
    const scopes = ceiling.status === "ok" ? ceiling.grant.scopes : [];
    // Every space the person can reach: not pinned to any list.
    expect(scopes).toEqual([
      expect.objectContaining({
        permissions: [...SYNAP_AI_DEFAULT_PERMISSIONS],
        workspaceIds: null,
      }),
    ]);
    const at = { workspaceId: BRAND };
    expect(
      mayDo(scopes, {
        subject: "entity",
        qualifier: "note",
        action: "read",
        ...at,
      })
    ).toBe(true);
    expect(
      mayDo(scopes, {
        subject: "entity",
        qualifier: "note",
        action: "create",
        ...at,
      })
    ).toBe(true);
    expect(
      mayDo(scopes, { subject: "document", action: "update", ...at })
    ).toBe(true);
    expect(
      mayDo(scopes, {
        subject: "entity",
        qualifier: "note",
        action: "delete",
        ...at,
      })
      // Normal holds the SOFT delete (Undo restores it; governance decides whether it asks).
    ).toBe(true);
    expect(
      mayDo(scopes, { subject: "document", action: "delete", ...at })
      // The document's SOFT delete is held too (a proposal when an agent asks).
    ).toBe(true);
    expect(
      mayDo(scopes, { subject: "proposal", action: "approve", ...at })
    ).toBe(false);
    expect(
      mayDo(scopes, {
        subject: "entity",
        qualifier: "note",
        action: "merge",
        ...at,
      })
    ).toBe(false);
  });
});

describe("J2 — one more space is not joining the pod", () => {
  it("a space invite gives no default reach: a person here may have taken it away", async () => {
    const SPACER = "human-spacer";
    await addHuman(SPACER);
    await acceptInviteFor(await podInvite(`${SPACER}@x`, BRAND), {
      id: SPACER,
      email: `${SPACER}@x`,
    });
    expect((await ceilingOf(SPACER)).status).toBe("none");
    expect(await synapAiGate(SPACER, ISSUER)).toMatchObject({
      open: false,
      body: { code: "SYNAP_AI_NOT_CONNECTED" },
    });
  });
});

describe("K — a grant the person set is kept", () => {
  it("joining does not replace what they chose for their AI", async () => {
    const CHOOSER = "human-chooser";
    await addHuman(CHOOSER);
    const { keyId } = await ensureSynapAiKey(CHOOSER);
    await replaceKeyGrants({
      keyId,
      grants: [{ permissions: ["entity.*.read"] }],
      actorId: CHOOSER,
    });
    expect(await grantSynapAiDefaultReach(CHOOSER)).toBe("kept");
    const ceiling = await ceilingOf(CHOOSER);
    expect(ceiling.status === "ok" && ceiling.grant.scopes).toEqual([
      expect.objectContaining({ permissions: ["entity.*.read"] }),
    ]);
  });
});

describe("B — a managed pod gives every member the default once", () => {
  const MANAGED_BY = JSON.stringify({
    managedBy: {
      userId: "human-manager",
      since: "2026-12-15T00:00:00.000Z",
      ownerUserId: OWNER,
      inviteId: null,
    },
  });

  it("a self-serve pod is left as it is", async () => {
    await q(`insert into pod_settings (settings) values ('{}'::jsonb)`);
    expect(await backfillManagedPodSynapAiReach()).toEqual({
      skipped: "not-managed",
    });
  });

  it("managed: an earlier member is given it, once; a person who takes it away is not given it back", async () => {
    const EARLY = "human-early";
    await addHuman(EARLY);
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
      [EARLY]
    );
    expect((await ceilingOf(EARLY)).status).toBe("none");
    await q(`insert into pod_settings (settings) values ($1::jsonb)`, [
      MANAGED_BY,
    ]);

    const first = await backfillManagedPodSynapAiReach();
    expect(first).toMatchObject({ failed: [] });
    expect("granted" in first && first.granted).toBeGreaterThanOrEqual(1);
    expect(await synapAiGate(EARLY, ISSUER)).toEqual({ open: true });

    // The person takes their AI's access away: revoked grants, no live one.
    const { agentUserId } = await ensureSynapAiKey(EARLY);
    await q(
      `update grants set revoked_at = now() where principal_user_id = $1`,
      [agentUserId]
    );
    expect((await ceilingOf(EARLY)).status).toBe("none");
    expect(await backfillManagedPodSynapAiReach()).toEqual({
      skipped: "already-ran",
    });
    expect((await ceilingOf(EARLY)).status).toBe("none");
  });
});

describe("N — a narrowed Synap AI is never widened by its default reach (one limit per AI)", () => {
  /** Its person narrowed its list before it held a key: reads only. */
  const NARROWED = ["entity.*.read", "document.read"];
  type Db = Parameters<typeof readAgentLimit>[0];

  /** The person's Synap AI, made keyless, its list narrowed. */
  async function narrowedAi(personId: string): Promise<string> {
    await addHuman(personId);
    const agentUserId = await ensurePersonalAgentUser(personId);
    await q(
      `update users set agent_metadata = coalesce(agent_metadata, '{}'::jsonb) || $2::jsonb where id = $1`,
      [agentUserId, JSON.stringify({ capabilities: NARROWED })]
    );
    return agentUserId;
  }
  /** Rung 1 as the gate reads it, and its verdict on a write. */
  async function gate(
    agentUserId: string,
    subjectType: string,
    action: string
  ) {
    const [row] = await q<{ caps: string[] }>(
      `select agent_metadata->'capabilities' as caps from users where id = $1`,
      [agentUserId]
    );
    const limit = await readAgentLimit(h.db as Db, agentUserId, {
      capabilities: row!.caps,
    });
    return {
      limit,
      verdict: decideAgentPolicy({
        subjectType,
        action,
        agentCapabilities: limit.permissions,
      }).verdict,
    };
  }
  async function expectHeld(personId: string, agentUserId: string) {
    // Its key now holds the default reach…
    expect((await ceilingOf(personId)).status).toBe("ok");
    // …and rung 1 still reads its narrowed list: no create, no update.
    const create = await gate(agentUserId, "entity", "create");
    expect(create.limit).toEqual({
      source: "capabilities",
      permissions: NARROWED,
    });
    expect(create.verdict).toBe("deny");
    expect((await gate(agentUserId, "document", "update")).verdict).toBe(
      "deny"
    );
    // Held, and a "Review this AI's access" row for its person.
    expect(
      (await readAgentLimitFold(h.db as Db))?.heldByCapabilities
    ).toContain(agentUserId);
    expect(
      (
        await listHeldAgents({ viewerId: personId, isAdmin: async () => false })
      ).rows.map((r) => r.agentUserId)
    ).toContain(agentUserId);
  }

  it("the managed-pod backfill runs after the pod was folded: the key it mints does not widen the AI", async () => {
    const PERSON = "human-narrowed-backfill";
    const agentUserId = await narrowedAi(PERSON);
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
      [PERSON]
    );
    await q(`insert into pod_settings (settings) values ($1::jsonb)`, [
      JSON.stringify({
        managedBy: {
          userId: "human-manager",
          since: "2026-12-15T00:00:00.000Z",
          ownerUserId: OWNER,
          inviteId: null,
        },
      }),
    ]);
    // Folded while it held no granted key: nothing to judge then.
    const fold = await foldAgentLimitsIntoGrants(h.db as Db);
    expect(fold.heldByCapabilities).not.toContain(agentUserId);

    expect(await backfillManagedPodSynapAiReach()).toMatchObject({
      failed: [],
    });
    await expectHeld(PERSON, agentUserId);
  });

  it("a person who joins by invite after the fold: the key the invite mints does not widen the AI", async () => {
    const PERSON = "human-narrowed-invite";
    const agentUserId = await narrowedAi(PERSON);
    await q(`insert into pod_settings (settings) values ('{}'::jsonb)`);
    await foldAgentLimitsIntoGrants(h.db as Db);

    await acceptInviteFor(await podInvite(`${PERSON}@x`), {
      id: PERSON,
      email: `${PERSON}@x`,
    });
    await expectHeld(PERSON, agentUserId);
  });

  it("an AI on its default list (nothing narrowed) is judged on its key: the default reach works", async () => {
    const PERSON = "human-default-ai";
    await addHuman(PERSON);
    const agentUserId = await ensurePersonalAgentUser(PERSON);
    await q(`insert into pod_settings (settings) values ('{}'::jsonb)`);
    await foldAgentLimitsIntoGrants(h.db as Db);
    await acceptInviteFor(await podInvite(`${PERSON}@x`), {
      id: PERSON,
      email: `${PERSON}@x`,
    });
    const create = await gate(agentUserId, "entity", "create");
    expect(create.limit.source).toBe("grant");
    expect(create.verdict).not.toBe("deny");
    // Normal holds the soft delete (it proposes); an act the preset leaves out is refused.
    expect((await gate(agentUserId, "entity", "delete")).verdict).not.toBe(
      "deny"
    );
    expect((await gate(agentUserId, "entity", "merge")).verdict).toBe("deny");
    const mark = await readAgentLimitFold(h.db as Db);
    expect(mark?.judged).toContain(agentUserId);
    expect(mark?.heldByCapabilities).not.toContain(agentUserId);
  });
});

describe("P — the default reach IS the Normal preset", () => {
  it("is the AI preset itself, not a second list", () => {
    expect([...SYNAP_AI_DEFAULT_PERMISSIONS]).toEqual(aiDefaultCapabilities());
    expect(SYNAP_AI_DEFAULT_PERMISSIONS).toContain("market.search");
    expect(SYNAP_AI_DEFAULT_PERMISSIONS).toContain("market.install");
  });

  it("a new AI holds the market verbs by name and the acts that always ask, and never a purge or an approval", async () => {
    const NORMAL = "human-normal";
    await addHuman(NORMAL);
    expect(await grantSynapAiDefaultReach(NORMAL)).toBe("granted");
    const ceiling = await ceilingOf(NORMAL);
    const scopes = ceiling.status === "ok" ? ceiling.grant.scopes : [];
    const held = scopes.flatMap((s) => [...s.permissions]);
    for (const verb of [
      "market.search",
      "market.install",
      ...Object.keys(AI_PRESET_ALWAYS_ASKS),
    ])
      expect(held).toContain(verb);
    expect(held).not.toContain("*");
    expect(held).not.toContain("proposal.approve");
    expect(held.some((p) => p.endsWith(".purge"))).toBe(false);
    // The stored grant reads back as the AI preset.
    expect(matchGrantRole({ permissions: held } as never)?.id).toBe(
      "agent-read-propose"
    );
  });
});

describe("O — the owner's Synap AI is connected when the owner is seeded", () => {
  it("is open for the owner and keeps a grant already set", async () => {
    const SELF = "human-self-serve-owner";
    await addHuman(SELF);
    expect(await synapAiGate(SELF, ISSUER)).toMatchObject({ open: false });
    expect(await grantOwnerSynapAiDefaultReach(SELF)).toEqual({
      result: "granted",
    });
    expect(await synapAiGate(SELF, ISSUER)).toEqual({ open: true });
    // A second call (a CP bootstrap retry) finds the grant row and leaves it as it is.
    expect(await grantOwnerSynapAiDefaultReach(SELF)).toEqual({
      skipped: "had-a-grant",
    });
    expect(await synapAiGate(SELF, ISSUER)).toEqual({ open: true });
  });
});

describe("Q — the boot pass gives the owner's Synap AI its reach once, never back", () => {
  it("grants an owner whose AI never held a grant; a revoked grant is not given back", async () => {
    const BOOT_OWNER = "human-boot-owner";
    await addHuman(BOOT_OWNER);
    const ws = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, system_slug) values ($1, 'Pod Admin', $2, 'pod-admin')`,
      [ws, BOOT_OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), ws, BOOT_OWNER]
    );
    expect(await grantPodOwnerSynapAiReachIfNeverSet()).toEqual({
      result: "granted",
    });
    expect(await synapAiGate(BOOT_OWNER, ISSUER)).toEqual({ open: true });
    expect(await grantPodOwnerSynapAiReachIfNeverSet()).toEqual({
      skipped: "had-a-grant",
    });
    const { agentUserId } = await ensureSynapAiKey(BOOT_OWNER);
    await q(
      `update grants set revoked_at = now() where principal_user_id = $1`,
      [agentUserId]
    );
    expect(await grantPodOwnerSynapAiReachIfNeverSet()).toEqual({
      skipped: "had-a-grant",
    });
    expect((await ceilingOf(BOOT_OWNER)).status).toBe("none");
  });
});

describe("R — a claim-door retry never gives the owner's AI its reach back", () => {
  it("grant, revoke, call the claim door again: no live scopes; the boot pass still skips", async () => {
    const RETRY_OWNER = "human-retry-owner";
    await addHuman(RETRY_OWNER);
    expect(await grantOwnerSynapAiDefaultReach(RETRY_OWNER)).toEqual({
      result: "granted",
    });
    const { agentUserId } = await ensureSynapAiKey(RETRY_OWNER);
    await q(
      `update grants set revoked_at = now() where principal_user_id = $1`,
      [agentUserId]
    );
    expect((await ceilingOf(RETRY_OWNER)).status).toBe("none");
    // The CP retries POST /bootstrap: the claim door runs again.
    expect(await grantOwnerSynapAiDefaultReach(RETRY_OWNER)).toEqual({
      skipped: "had-a-grant",
    });
    expect((await ceilingOf(RETRY_OWNER)).status).toBe("none");
    expect(
      await q(
        `select id from grants where principal_user_id = $1 and revoked_at is null`,
        [agentUserId]
      )
    ).toEqual([]);
  });
});
