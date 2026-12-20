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
 *      a self-serve pod is left as it is.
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
  grantSynapAiDefaultReach,
  resolveSynapAiCeiling,
  SYNAP_AI_DEFAULT_PERMISSIONS,
  synapAiGate,
} from "./synap-ai-ceiling.js";
import { replaceKeyGrants } from "./key-grant-change.js";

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
  it("their Synap AI is connected with the default reach: records and documents, never a delete or a review", async () => {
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
    ).toBe(false);
    expect(
      mayDo(scopes, { subject: "document", action: "delete", ...at })
    ).toBe(false);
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

describe("N — the default reach IS the Normal preset", () => {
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
  it("is open for the owner, keeps a grant already set, and never throws", async () => {
    const SELF = "human-self-serve-owner";
    await addHuman(SELF);
    expect(await synapAiGate(SELF, ISSUER)).toMatchObject({ open: false });
    expect(await grantOwnerSynapAiDefaultReach(SELF)).toEqual({
      result: "granted",
    });
    expect(await synapAiGate(SELF, ISSUER)).toEqual({ open: true });
    expect(await grantOwnerSynapAiDefaultReach(SELF)).toEqual({
      result: "kept",
    });
    // A failure is returned, never thrown: the owner row is already written.
    const out = await grantOwnerSynapAiDefaultReach("no-such-user");
    expect(out).toHaveProperty("error");
  });
});
