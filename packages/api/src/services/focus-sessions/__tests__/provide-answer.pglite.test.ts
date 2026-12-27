/**
 * PROVIDE asks, answered — the server doors every surface shares, through the
 * REAL services against PGlite:
 *
 *   - SECRET: handing a secret over grants the agent that POSED the ask (read
 *     from the slot's own stamped provenance, `askedBy`, never from the
 *     client nor from the slot's history rows, which are delivered after
 *     commit and may be late) a 60-minute session read, through the one
 *     grant writer; the receipt says so. An
 *     agent the pod cannot name gets nothing, and neither does a stale asker,
 *     a person, a key without `vault.grant`, or someone else's secret. A
 *     refused answer takes back the read it wrote. The read is redeemable by
 *     that agent only, and not once it expired (the real resolver).
 *   - OPTIONS: what the person can hand over, owner-floored.
 *   - FILE LANDING: the session's space, else the project's home, else
 *     refused in words.
 *   - CONNECT-AND-ANSWER: a pending intent is answered once by the new
 *     connection row — through the real reconciler too — and never by someone
 *     else's connection, another provider, a re-asked slot or an expired one.
 *   - AN HONEST SECRET (plan d717d6ac §4, finding ebc40493): a permanent grant
 *     the agent already holds is reported before and after (never "60
 *     minutes"), a one-read grant is one read, the declared purpose is the
 *     secret's "used by", and every redeem writes a `read` row (no value) that
 *     the slot's use read counts.
 */

import { pgliteWaitsDdl } from "../../../__tests__/pglite-ddl.js";
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  // The REAL redeem decrypts: a server vault key for this run only.
  _vault: (process.env.VAULT_SERVER_KEY = "ab".repeat(32)),
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  db: null as unknown,
  keyDenial: null as string | null,
  writable: new Set<string>(),
  integrations: [] as Array<{
    uniqueKey: string;
    provider: string;
    displayName: string;
  }>,
  forceAnswerRefusal: false,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const schema = await import("@synap/database/schema");
  h.db = drizzle(client, {
    schema: {
      focusSessions: actual.focusSessions as never,
      notifications: actual.notifications as never,
      notificationPreferences: actual.notificationPreferences as never,
      users: actual.users as never,
      channels: actual.channels as never,
      channelMembers: actual.channelMembers as never,
      messages: actual.messages as never,
      apiKeys: actual.apiKeys as never,
      sessionEvaluations: actual.sessionEvaluations as never,
      vaultGrants: schema.vaultGrants as never,
      secrets: schema.secrets as never,
      secretAuditLog: schema.secretAuditLog as never,
      secretUsages: schema.secretUsages as never,
    },
  });
  return {
    ...actual,
    db: h.db,
    eventRepository: { append: async () => undefined },
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
    encryptServerSide: () => ({ encryptedData: "x", iv: "x", authTag: "x" }),
  };
});
// The REAL redeem resolver reads through the database package's own client,
// whose `execute` returns postgres-js's row list (PGlite's carries `.rows`).
vi.mock(
  "../../../../../database/dist/client-pg.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getDb: async () =>
      new Proxy(h.db as Record<string | symbol, unknown>, {
        get(target, prop) {
          if (prop === "execute") {
            return async (query: unknown) =>
              (
                (await (
                  target.execute as (q: unknown) => Promise<{ rows: unknown[] }>
                ).call(target, query)) as { rows: unknown[] }
              ).rows;
          }
          const value = target[prop];
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
  })
);
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitSideEffects: async () => undefined };
});
vi.mock("../../../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 1, revoked: 0, failed: 0 }),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../../utils/channel-visibility.js", async () => {
  const { sql } = await import("drizzle-orm");
  return { channelVisibilityWhere: () => sql`true` };
});
vi.mock("../../../lib/event-helpers.js", () => ({
  logRequested: async () => "evt",
}));
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async () => true,
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: async () => undefined,
}));
vi.mock("../../../utils/grant-write-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  grantWriteDenial: async () => h.keyDenial,
}));
vi.mock("../../../access/door.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canWrite: async (_p: unknown, target: { workspace: string }) =>
    h.writable.has(target.workspace),
}));
vi.mock("../../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBroker: async () => ({
    ok: true,
    broker: {
      listIntegrationsResult: async () => ({
        ok: true,
        integrations: h.integrations,
      }),
    },
  }),
}));
vi.mock("../../event-sync/connection-sync.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  enqueueConnectionSync: async () => undefined,
}));
// The commit's own refusals are pinned by the answer-slot suites; here only
// WHAT the answer door does after one matters.
vi.mock("../answer-slot.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const real = actual.answerExpectedOutput as (p: unknown) => Promise<unknown>;
  return {
    ...actual,
    answerExpectedOutput: async (p: unknown) =>
      h.forceAnswerRefusal ? { status: "ask_changed" } : real(p),
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  focusSessions,
  notifications,
  notificationPreferences,
  users,
  channels,
  channelMembers,
  messages,
  apiKeys,
  sessionEvaluations,
  findRedeemableGrant,
  resolveVaultSecret,
  VaultGrantError,
  eventOutbox,
  lifecycleTransitionOutbox,
} from "@synap/database";
import {
  secrets,
  secretAuditLog,
  entities,
  events,
  vaultGrants,
  workspaces,
  projects,
  capabilities,
  links,
  tools,
} from "@synap/database/schema";
import { askFingerprint, type Ask } from "@synap-core/types/ask";
import { readProvideSecretUse } from "../provide-secret-use.js";
import { answerSessionSlot } from "../session-answer.js";
import { slotAskedEventData } from "../slot-asked-event.js";
import {
  loadOwedProvideAsk,
  readProvideOptions,
  resolveProvideFileLanding,
  type ProvideOptions,
} from "../provide-options.js";
import {
  answerPendingProvideConnects,
  intentMatches,
  matchIntegration,
  recordProvideConnectIntent,
  sameService,
} from "../provide-connect.js";
import { syncNangoConnectionsToRegistry } from "../../capabilities/capability-nango-sync.js";
import {
  FOCUS_SESSION_SUBJECT_TYPE,
  FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE,
  FOCUS_SESSION_SLOT_ANSWERED_EVENT_TYPE,
} from "../lifecycle-events.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const AGENT = "22222222-2222-4222-8222-222222222222";
const OTHER_AGENT = "44444444-4444-4444-8444-444444444444";
const LABEL = "Stripe key";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t : "text";
    const dflt =
      c.name === "created_at" || c.name === "timestamp"
        ? " default now()"
        : c.name === "use_count" || c.name === "access_count"
          ? " default 0"
          : c.name === "metadata"
            ? " default '{}'::jsonb"
            : "";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}${dflt}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const secretAsk = (name = "STRIPE_KEY"): Ask => ({
  mode: "provide",
  provide: { kind: "secret", name },
});
const slotFor = (ask: Ask, label = LABEL) => ({
  kind: "document",
  label,
  owner: "human",
  blockedReason: "credential",
  why: "Needed for the export",
  owedSince: "2026-10-19T09:00:00.000Z",
  ask,
});

async function seedSession(
  slots: unknown[],
  opts: { workspaceId?: string | null; projectId?: string | null } = {}
): Promise<{ sessionId: string; channelId: string }> {
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at) values ($1, $2, 'group', 'Export', now(), now())`,
    [channelId, OWNER]
  );
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, created_at) values ($1, $2, $3, 'human', now())`,
    [randomUUID(), channelId, OWNER]
  );
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, criteria, channel_id, workspace_id, project_id, created_at, updated_at, started_at)
     values ($1, $2, 'Export', 'Export', 'active', $3::jsonb, $4, '{}'::jsonb, '[]'::jsonb, $5, $6, $7, now(), now(), now())`,
    [
      sessionId,
      OWNER,
      JSON.stringify(slots),
      [AGENT],
      channelId,
      opts.workspaceId ?? null,
      opts.projectId ?? null,
    ]
  );
  return { sessionId, channelId };
}

/**
 * The ask as posed — what the block door writes: the slot stamped with its
 * asker (`stampAskProvenance`; none when a person posed it), and its history
 * row.
 */
async function recordAsked(
  sessionId: string,
  ask: Ask,
  agentUserId: string | null,
  label = LABEL,
  minutesAgo = 0
): Promise<void> {
  await stampAsker(sessionId, agentUserId, label);
  await recordAskedRow(sessionId, ask, agentUserId, label, minutesAgo);
}

/** The slot's `askedBy` stamp alone (null: the stamp removed). */
async function stampAsker(
  sessionId: string,
  agentUserId: string | null,
  label = LABEL
): Promise<void> {
  const { rows } = await q<{
    expected_outputs: Array<Record<string, unknown>>;
  }>(`select expected_outputs from focus_sessions where id = $1`, [sessionId]);
  const slots = rows[0]!.expected_outputs.map((s) => {
    if (s.label !== label) return s;
    const { askedBy: _was, ...rest } = s;
    return agentUserId ? { ...rest, askedBy: agentUserId } : rest;
  });
  await q(
    `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
    [sessionId, JSON.stringify(slots)]
  );
}

/**
 * A `slot_asked` history row ALONE — a fact delivered late, out of order, or
 * by an asker the slot does not name. The grant never reads it.
 */
async function recordAskedRow(
  sessionId: string,
  ask: Ask,
  agentUserId: string | null,
  label = LABEL,
  minutesAgo = 0
): Promise<void> {
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, source) values ($1, now() - make_interval(mins => $7), $2, $3, $4, $5::jsonb, $6, 'intelligence')`,
    [
      randomUUID(),
      FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE,
      sessionId,
      FOCUS_SESSION_SUBJECT_TYPE,
      JSON.stringify(
        slotAskedEventData(sessionId, slotFor(ask, label) as never, agentUserId)
      ),
      OWNER,
      minutesAgo,
    ]
  );
}

/** The durable record of an answer to the slot — what the answer door writes. */
async function recordAnswered(
  sessionId: string,
  minutesAgo: number,
  label = LABEL
): Promise<void> {
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, source) values ($1, now() - make_interval(mins => $6), $2, $3, $4, $5::jsonb, $7, 'api')`,
    [
      randomUUID(),
      FOCUS_SESSION_SLOT_ANSWERED_EVENT_TYPE,
      sessionId,
      FOCUS_SESSION_SUBJECT_TYPE,
      JSON.stringify({ sessionId, expectedLabel: label }),
      minutesAgo,
      OWNER,
    ]
  );
}

async function seedSecret(p: {
  userId: string;
  name?: string;
  capabilityId?: string;
  isPodWide?: boolean;
  accountHint?: string;
  mode?: "server" | "client";
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag, encryption_mode, capability_id, is_pod_wide, account_hint, is_favorite, access_count, has_totp, is_shared, is_default, auth_fail_count, encryption_version, created_at, updated_at)
     values ($1, $2, $3, 'api_key', 'x', 'x', 'x', $4, $5, $6, $7, false, 0, false, false, false, 0, 1, now(), now())`,
    [
      id,
      p.userId,
      p.name ?? "STRIPE_KEY",
      p.mode ?? "server",
      p.capabilityId ?? null,
      p.isPodWide ?? false,
      p.accountHint ?? null,
    ]
  );
  return id;
}

/** A capability whose member tool connects through `provider`. */
async function serviceCapability(provider: string): Promise<string> {
  const capabilityId = randomUUID();
  const toolId = randomUUID();
  await q(
    `insert into tools (id, credential_ref, config) values ($1, $2, '{}'::jsonb)`,
    [toolId, `nango://${provider}`]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1, 'tool', $2, 'capability', $3, 'member_of')`,
    [randomUUID(), toolId, capabilityId]
  );
  return capabilityId;
}

const grantsFor = async (secretId: string) =>
  (
    await q<{
      id: string;
      granted_to: string | null;
      workspace_id: string | null;
      scope: string;
      expires_at: string | null;
      revoked_at: string | null;
      created_by: string;
    }>(
      `select id, granted_to, workspace_id, scope, expires_at, revoked_at, created_by from vault_grants where grantable_id = $1`,
      [secretId]
    )
  ).rows;

const answerSecret = (
  sessionId: string,
  secretId: string,
  userId = OWNER,
  expectedGranteeId?: string
) =>
  answerSessionSlot({
    sessionId,
    userId,
    expectedLabel: LABEL,
    value: {
      type: "provide",
      ref: { kind: "secret", vaultRef: `vault://${secretId}` },
    },
    ...(expectedGranteeId ? { expectedGranteeId } : {}),
  });

const sessionGrantIds = async (sessionId: string) =>
  (
    await q<{ g: string[] | null }>(
      `select metadata -> 'provideGrants' as g from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.g ?? [];

const slotOf = async (sessionId: string) =>
  (
    await q<{ expected_outputs: Array<Record<string, unknown>> }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.expected_outputs.find((s) => s.label === LABEL)!;

describe("provide asks — the server doors", () => {
  beforeAll(async () => {
    for (const t of [
      eventOutbox,
      lifecycleTransitionOutbox,
      focusSessions,
      notifications,
      notificationPreferences,
      users,
      channels,
      channelMembers,
      messages,
      apiKeys,
      sessionEvaluations,
      secrets,
      secretAuditLog,
      entities,
      events,
      vaultGrants,
      workspaces,
      projects,
      capabilities,
      links,
      tools,
    ]) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // A question's slot write binds its Wait (A6): `waits` and `events`.
    await h.client!.exec(pgliteWaitsDdl());
    // The "used by" join keeps its unique key: the provide door upserts on it.
    await h.client!.exec(
      `create table "secret_usages" (id uuid primary key default gen_random_uuid(), secret_id uuid not null, consumer_type text not null, consumer_id text not null, consumer_label text, workspace_id uuid, context_type text, context_id text, created_at timestamp with time zone not null default now(), constraint secret_usages_unique unique (secret_id, consumer_type, consumer_id, context_id));`
    );
    await q(
      `insert into users (id, email, name, timezone, user_type, agent_type) values
        ($1, 'a@example.test', 'Antoine', 'UTC', 'human', null),
        ($2, 'o@example.test', 'Other', 'UTC', 'human', null),
        ($3, 'r@example.test', 'Researcher', 'UTC', 'agent', 'researcher'),
        ($4, 'w@example.test', 'Writer', 'UTC', 'agent', 'writer')`,
      [OWNER, OTHER, AGENT, OTHER_AGENT]
    );
  }, 120_000);

  afterAll(async () => {
    await h.client?.close();
  });

  beforeEach(() => {
    h.keyDenial = null;
    h.writable.clear();
    h.integrations = [];
    h.forceAnswerRefusal = false;
  });

  // ── secret: one act of consent ──────────────────────────────────────────

  describe("a handed-over secret", () => {
    it("grants the agent that posed the ask a 60-minute session read, and the receipt says so", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId, channelId } = await seedSession([
        slotFor(secretAsk()),
      ]);
      await recordAsked(sessionId, secretAsk(), AGENT);

      const before = Date.now();
      const r = await answerSecret(sessionId, secretId);
      expect(r.status).toBe("answered");
      if (r.status !== "answered") return;
      expect(r.secretGrant).toMatchObject({
        status: "granted",
        agentUserId: AGENT,
        agentName: "Researcher",
      });

      const [grant, ...more] = await grantsFor(secretId);
      expect(more).toHaveLength(0);
      expect(grant).toMatchObject({
        granted_to: AGENT,
        workspace_id: null,
        scope: "session",
        revoked_at: null,
        created_by: OWNER,
      });
      const ttl = Date.parse(grant!.expires_at!) - before;
      expect(ttl).toBeGreaterThan(59 * 60_000);
      expect(ttl).toBeLessThanOrEqual(60 * 60_000 + 5_000);

      const receipt =
        'Stored the secret "STRIPE_KEY" in the vault · Researcher can read it for 60 minutes, in this session';
      expect((r.answer as { text: string }).text).toBe(receipt);
      const room = await q<{ content: string }>(
        `select content from messages where channel_id = $1`,
        [channelId]
      );
      expect(room.rows.map((m) => m.content)).toEqual([receipt]);
      expect(JSON.stringify(room.rows)).not.toContain(secretId);
    });

    it("the read is the asking agent's alone, and ends when it expires", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);
      await answerSecret(sessionId, secretId);

      await expect(
        findRedeemableGrant("secret", secretId, { agentUserId: AGENT })
      ).resolves.toMatchObject({ ok: true });
      await expect(
        findRedeemableGrant("secret", secretId, { agentUserId: OTHER_AGENT })
      ).resolves.toEqual({ ok: false, code: "no_grant" });

      await q(
        `update vault_grants set expires_at = now() - interval '1 minute' where grantable_id = $1`,
        [secretId]
      );
      await expect(
        findRedeemableGrant("secret", secretId, { agentUserId: AGENT })
      ).resolves.toEqual({ ok: false, code: "grant_expired" });
    });

    it.each([
      ["no record of who asked", null, "none"],
      ["a person posed the ask", null, "person"],
      ["the record names a person, not an agent", OTHER, "agent"],
      ["only an OLDER ask was posed by an agent", AGENT, "stale"],
    ] as const)(
      "agent unknown (%s): no read, the hand-over stands and says so",
      async (_case, asker, shape) => {
        const secretId = await seedSecret({ userId: OWNER });
        const { sessionId } = await seedSession([
          slotFor(secretAsk("STRIPE_KEY")),
        ]);
        if (shape === "person") await recordAsked(sessionId, secretAsk(), null);
        if (shape === "agent") await recordAsked(sessionId, secretAsk(), asker);
        if (shape === "stale") {
          await recordAskedRow(sessionId, secretAsk("OLD_KEY"), asker);
        }

        const r = await answerSecret(sessionId, secretId);
        expect(r.status).toBe("answered");
        if (r.status !== "answered") return;
        expect(r.secretGrant).toEqual({
          status: "refused",
          reason: "agent_unknown",
        });
        expect(await grantsFor(secretId)).toHaveLength(0);
        expect((r.answer as { text: string }).text).toBe(
          'Stored the secret "STRIPE_KEY" in the vault · No agent can read it yet'
        );
        // The reference itself was handed over.
        expect((await slotOf(sessionId)).answer).toMatchObject({
          value: {
            type: "provide",
            ref: { kind: "secret", vaultRef: `vault://${secretId}` },
          },
        });
      }
    );

    it("wrong owner: someone else's session or someone else's secret grants nothing", async () => {
      const mine = await seedSecret({ userId: OWNER });
      const theirs = await seedSecret({ userId: OTHER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);

      expect(await answerSecret(sessionId, mine, OTHER)).toEqual({
        status: "not_found",
      });
      expect(await answerSecret(sessionId, theirs)).toMatchObject({
        status: "ask_invalid",
        code: "provide_unreachable",
      });
      expect(await grantsFor(mine)).toHaveLength(0);
      expect(await grantsFor(theirs)).toHaveLength(0);
    });

    it("a key that may not grant vault access hands over without a read", async () => {
      h.keyDenial = 'This key\'s grant does not allow "vault.grant".';
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);
      const r = await answerSecret(sessionId, secretId);
      expect(r).toMatchObject({
        status: "answered",
        secretGrant: { status: "refused", reason: "key_not_allowed" },
      });
      expect(await grantsFor(secretId)).toHaveLength(0);
    });

    it("a legacy client-encrypted secret is never granted (the pod cannot read it)", async () => {
      const secretId = await seedSecret({ userId: OWNER, mode: "client" });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);
      const r = await answerSecret(sessionId, secretId);
      expect(r).toMatchObject({
        status: "answered",
        secretGrant: { status: "refused", reason: "not_grantable" },
      });
      expect(await grantsFor(secretId)).toHaveLength(0);
    });

    it("a second agent re-posing the identical ask later does not take the read", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT, LABEL, 10);
      // A re-pose while the slot is owed keeps its asker (`stampAskProvenance`):
      // only its history row names the second agent.
      await recordAskedRow(sessionId, secretAsk(), OTHER_AGENT, LABEL, 1);
      const r = await answerSecret(sessionId, secretId);
      expect(r).toMatchObject({
        status: "answered",
        secretGrant: { status: "granted", agentUserId: AGENT },
      });
      expect((await grantsFor(secretId)).map((g) => g.granted_to)).toEqual([
        AGENT,
      ]);
    });

    it("once the slot was answered, the agent that handed it over AGAIN is the one", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT, LABEL, 30);
      await recordAnswered(sessionId, 20);
      // The answer dropped AGENT's stamp; OTHER_AGENT handed it over again.
      await recordAsked(sessionId, secretAsk(), OTHER_AGENT, LABEL, 10);
      await recordAskedRow(sessionId, secretAsk(), AGENT, LABEL, 5);
      const r = await answerSecret(sessionId, secretId);
      expect(r).toMatchObject({
        secretGrant: { status: "granted", agentUserId: OTHER_AGENT },
      });
    });

    it("a LATE history row never picks the asker: the slot's own stamp does (review of #1933)", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      // AGENT asked an hour ago and was answered; OTHER_AGENT handed the slot
      // over again, but its `slot_asked` and the `slot_answered` facts are
      // still owed (delivered after commit: late, retried or parked). The
      // history alone says AGENT asked this very ask.
      await recordAskedRow(sessionId, secretAsk(), AGENT, LABEL, 60);
      await stampAsker(sessionId, OTHER_AGENT);
      const r = await answerSecret(sessionId, secretId);
      expect(r).toMatchObject({
        status: "answered",
        secretGrant: { status: "granted", agentUserId: OTHER_AGENT },
      });
      expect((await grantsFor(secretId)).map((g) => g.granted_to)).toEqual([
        OTHER_AGENT,
      ]);
    });

    it("no stamp on the slot: no read, whatever the history says", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAskedRow(sessionId, secretAsk(), AGENT);
      const r = await answerSecret(sessionId, secretId);
      expect(r).toMatchObject({
        status: "answered",
        secretGrant: { status: "refused", reason: "agent_unknown" },
      });
      expect(await grantsFor(secretId)).toHaveLength(0);
    });

    it("the agent the person was shown must still be the asker: anyone else gets nothing", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);
      const refused = await answerSecret(
        sessionId,
        secretId,
        OWNER,
        OTHER_AGENT
      );
      expect(refused).toMatchObject({
        status: "answered",
        secretGrant: { status: "refused", reason: "agent_changed" },
      });
      expect(await grantsFor(secretId)).toHaveLength(0);
      expect((refused as { answer: { text: string } }).answer.text).toBe(
        'Stored the secret "STRIPE_KEY" in the vault · No agent can read it yet'
      );

      const again = await seedSession([slotFor(secretAsk())]);
      await recordAsked(again.sessionId, secretAsk(), AGENT);
      expect(
        await answerSecret(again.sessionId, secretId, OWNER, AGENT)
      ).toMatchObject({
        secretGrant: { status: "granted", agentUserId: AGENT },
      });
    });

    it("the read is bound to the session it was given in", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);
      await answerSecret(sessionId, secretId);
      const [grant] = await grantsFor(secretId);
      expect(await sessionGrantIds(sessionId)).toEqual([grant!.id]);

      // Another session's read is its own grant, never this one borrowed.
      const other = await seedSession([slotFor(secretAsk())]);
      await recordAsked(other.sessionId, secretAsk(), AGENT);
      await answerSecret(other.sessionId, secretId);
      const ids = (await grantsFor(secretId)).map((g) => g.id);
      expect(ids).toHaveLength(2);
      expect(await sessionGrantIds(other.sessionId)).toEqual(
        ids.filter((id) => id !== grant!.id)
      );
    });

    it("a closed session grants no read: there is no session left to read in", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);
      await q(`update focus_sessions set status = 'closed' where id = $1`, [
        sessionId,
      ]);
      const r = await answerSecret(sessionId, secretId);
      if (r.status === "answered") {
        expect(r.secretGrant).toEqual({ status: "failed" });
      }
      const live = (await grantsFor(secretId)).filter((g) => !g.revoked_at);
      expect(live).toHaveLength(0);
    });

    it("an answer refused at the commit takes back the read it wrote", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);
      h.forceAnswerRefusal = true;
      expect(await answerSecret(sessionId, secretId)).toEqual({
        status: "ask_changed",
      });
      const [grant] = await grantsFor(secretId);
      expect(grant?.revoked_at).not.toBeNull();
      await expect(
        findRedeemableGrant("secret", secretId, { agentUserId: AGENT })
      ).resolves.toMatchObject({ ok: false });
    });
  });

  // ── options ─────────────────────────────────────────────────────────────

  // ── an honest secret: what the agent gets, and what it did with it ──────

  describe("an honest secret (finding ebc40493)", () => {
    const PURPOSE = {
      for: "Merging the delivery PR",
      tool: "GitHub tool",
      action: "merge",
      on: "Synap-core/backend",
    };
    const purposeAsk = (
      extra: Record<string, unknown> = {},
      name = "STRIPE_KEY"
    ): Ask =>
      ({
        mode: "provide",
        provide: { kind: "secret", name, ...extra },
      }) as Ask;
    // Made up, built at run time (a literal key shape trips push protection).
    const PLAINTEXT = [
      "plain",
      "value",
      "never",
      "in",
      "a",
      "row",
      "7f3a",
    ].join("-");

    /** A secret the REAL resolver can decrypt. */
    async function seedReadableSecret(): Promise<string> {
      const id = await seedSecret({ userId: OWNER });
      const real = await vi.importActual<{
        encryptServerSide: (
          plaintext: string,
          ref: { column: string; rowId: string }
        ) => { encryptedData: string; iv: string; authTag: string };
      }>("@synap/database");
      const blob = real.encryptServerSide(PLAINTEXT, {
        column: "secrets.encrypted_data",
        rowId: id,
      });
      await q(
        `update secrets set encrypted_data = $2, iv = $3, auth_tag = $4 where id = $1`,
        [id, blob.encryptedData, blob.iv, blob.authTag]
      );
      return id;
    }
    async function seedPermanentGrant(secretId: string): Promise<string> {
      const id = randomUUID();
      await q(
        `insert into vault_grants (id, grantable_type, grantable_id, granted_to, workspace_id, scope, expires_at, max_uses, use_count, created_by)
         values ($1, 'secret', $2, $3, null, 'permanent', null, null, 4, $4)`,
        [id, secretId, AGENT, OWNER]
      );
      return id;
    }
    const redeem = (secretId: string) =>
      resolveVaultSecret(secretId, OWNER, undefined, {
        requireGrant: true,
        redeemer: { agentUserId: AGENT },
      });
    const readsOf = async (secretId: string) =>
      (
        await q<{
          user_id: string;
          action: string;
          metadata: Record<string, unknown>;
        }>(
          `select user_id, action, metadata from secret_audit_log where secret_id = $1 and action = 'read' order by created_at`,
          [secretId]
        )
      ).rows;
    const slotGrants = async (sessionId: string) =>
      (
        await q<{ m: Record<string, Record<string, unknown>> | null }>(
          `select metadata -> 'provideSecretGrantBySlot' as m from focus_sessions where id = $1`,
          [sessionId]
        )
      ).rows[0]!.m ?? {};
    const optionsFor = async (sessionId: string) => {
      const owed = await loadOwedProvideAsk({
        sessionId,
        userId: OWNER,
        expectedLabel: LABEL,
      });
      if ("status" in owed) throw new Error(owed.status);
      return readProvideOptions(owed, OWNER);
    };

    it("a permanent grant the agent already holds is said before the press, reused, and never revoked by the close", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const permanent = await seedPermanentGrant(secretId);
      // A shorter grant beside it must not hide it (a first-match read did).
      await q(
        `insert into vault_grants (id, grantable_type, grantable_id, granted_to, workspace_id, scope, expires_at, use_count, created_by)
         values ($1, 'secret', $2, $3, null, 'session', now() + interval '30 minutes', 0, $4)`,
        [randomUUID(), secretId, AGENT, OWNER]
      );
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);

      const o = await optionsFor(sessionId);
      if (o.kind !== "secret") throw new Error(o.kind);
      expect(
        o.secret.rows.find((r) => r.ref === `vault://${secretId}`)
      ).toMatchObject({ standingGrant: { grantId: permanent, useCount: 4 } });

      const before = (await grantsFor(secretId)).length;
      const r = await answerSecret(sessionId, secretId);
      expect(r.status).toBe("answered");
      if (r.status !== "answered") return;
      expect(r.secretGrant).toEqual({
        status: "granted",
        agentUserId: AGENT,
        agentName: "Researcher",
        expiresAt: null,
        grantId: permanent,
        uses: "standing",
      });
      expect((r.answer as { text: string }).text).toBe(
        'Stored the secret "STRIPE_KEY" in the vault · Researcher can read it until you take it back'
      );
      // Nothing new written, and the person's grant is not the session's.
      expect(await grantsFor(secretId)).toHaveLength(before);
      expect(await sessionGrantIds(sessionId)).not.toContain(permanent);
      expect((await slotGrants(sessionId))[LABEL]).toEqual({
        grantId: permanent,
        secretId,
        agentUserId: AGENT,
        uses: "standing",
      });
    });

    it("one read: asked by the ask, or picked by the person, is a 15-minute, one-use grant", async () => {
      for (const how of ["ask", "person"] as const) {
        const secretId = await seedReadableSecret();
        const ask = how === "ask" ? purposeAsk({ uses: "once" }) : secretAsk();
        const { sessionId } = await seedSession([slotFor(ask)]);
        await recordAsked(sessionId, ask, AGENT);
        const r = await answerSessionSlot({
          sessionId,
          userId: OWNER,
          expectedLabel: LABEL,
          value: {
            type: "provide",
            ref: { kind: "secret", vaultRef: `vault://${secretId}` },
          },
          ...(how === "person" ? { secretUses: "once" as const } : {}),
        });
        expect(r.status).toBe("answered");
        if (r.status !== "answered") return;
        expect(r.secretGrant).toMatchObject({
          status: "granted",
          uses: "once",
        });
        const [grant] = await grantsFor(secretId);
        expect(grant!.scope).toBe("once");
        expect(Date.parse(grant!.expires_at!) - Date.now()).toBeLessThanOrEqual(
          15 * 60_000 + 5_000
        );
        expect(await sessionGrantIds(sessionId)).toEqual([grant!.id]);

        await expect(redeem(secretId)).resolves.toBe(PLAINTEXT);
        await expect(redeem(secretId)).rejects.toBeInstanceOf(VaultGrantError);
        // The refused second read writes no read row.
        expect(await readsOf(secretId)).toHaveLength(1);
        const use = await readProvideSecretUse({
          sessionId,
          userId: OWNER,
          expectedLabel: LABEL,
        });
        expect(use).toMatchObject({
          status: "ok",
          use: { uses: "once", useCount: 1, maxUses: 1, active: false },
        });
        expect(use.status === "ok" && use.use.takeBack).toBeNull();
      }
    });

    it("the declared purpose is offered back, and written as the secret's 'used by' in this session", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const ask = purposeAsk({ purpose: PURPOSE });
      const { sessionId } = await seedSession([slotFor(ask)]);
      await recordAsked(sessionId, ask, AGENT);
      const o = await optionsFor(sessionId);
      expect(o.kind === "secret" && o.secret.purpose).toEqual(PURPOSE);

      const r = await answerSecret(sessionId, secretId);
      expect(r.status).toBe("answered");
      const usages = await q<Record<string, unknown>>(
        `select consumer_type, consumer_id, consumer_label, context_type, context_id from secret_usages where secret_id = $1`,
        [secretId]
      );
      expect(usages.rows).toEqual([
        {
          consumer_type: "tool",
          consumer_id: "GitHub tool",
          consumer_label: "GitHub tool · merge",
          context_type: "focus_session",
          context_id: sessionId,
        },
      ]);
    });

    it("no declared purpose: no 'used by' row is invented", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);
      await answerSecret(sessionId, secretId);
      const usages = await q(
        `select id from secret_usages where secret_id = $1`,
        [secretId]
      );
      expect(usages.rows).toHaveLength(0);
    });

    it("every redeem writes a read row with no value, and the slot's use read counts them", async () => {
      const secretId = await seedReadableSecret();
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);
      const r = await answerSecret(sessionId, secretId);
      if (r.status !== "answered" || r.secretGrant?.status !== "granted")
        throw new Error("no grant");
      const grantId = r.secretGrant.grantId!;

      const none = await readProvideSecretUse({
        sessionId,
        userId: OWNER,
        expectedLabel: LABEL,
      });
      expect(none).toMatchObject({
        status: "ok",
        use: { useCount: 0, lastUsedAt: null, active: true },
      });

      await expect(redeem(secretId)).resolves.toBe(PLAINTEXT);
      await expect(redeem(secretId)).resolves.toBe(PLAINTEXT);

      const reads = await readsOf(secretId);
      expect(reads).toHaveLength(2);
      for (const row of reads) {
        expect(row.user_id).toBe(AGENT);
        expect(row.metadata).toEqual({
          via: "redeem",
          grantId,
          reader: "agent",
          workspaceId: null,
        });
      }
      const all = await q(
        `select * from secret_audit_log where secret_id = $1`,
        [secretId]
      );
      expect(JSON.stringify(all.rows)).not.toContain(PLAINTEXT);

      const use = await readProvideSecretUse({
        sessionId,
        userId: OWNER,
        expectedLabel: LABEL,
      });
      expect(use).toMatchObject({
        status: "ok",
        use: {
          grantId,
          secretId,
          secretName: "STRIPE_KEY",
          agentUserId: AGENT,
          agentName: "Researcher",
          uses: "session",
          useCount: 2,
          maxUses: null,
          active: true,
          revokedAt: null,
          takeBack: { door: "secretsVault.revokeGrant", grantId },
        },
      });
      if (use.status !== "ok") return;
      expect(use.use.lastUsedAt).not.toBeNull();
      expect(use.use.expiresAt).not.toBeNull();
      expect(JSON.stringify(use)).not.toContain(PLAINTEXT);
    });

    it("the use read is the owner's alone, and says none for a slot that granted nothing", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await expect(
        readProvideSecretUse({ sessionId, userId: OWNER, expectedLabel: LABEL })
      ).resolves.toEqual({ status: "none" });
      await recordAsked(sessionId, secretAsk(), AGENT);
      await answerSecret(sessionId, secretId);
      await expect(
        readProvideSecretUse({ sessionId, userId: OTHER, expectedLabel: LABEL })
      ).resolves.toEqual({ status: "not_found" });
    });

    // Review a089b624 S5: the slot's link and the "used by" row are claims
    // about a hand-over that happened, so a refused answer leaves neither.
    it("an answer refused at the commit leaves no 'used by' row and no slot link, and the standing grant stands", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const permanent = await seedPermanentGrant(secretId);
      const ask = purposeAsk({ purpose: PURPOSE });
      const { sessionId } = await seedSession([slotFor(ask)]);
      await recordAsked(sessionId, ask, AGENT);
      h.forceAnswerRefusal = true;
      expect(await answerSecret(sessionId, secretId)).toEqual({
        status: "ask_changed",
      });
      const usages = await q(
        `select id from secret_usages where secret_id = $1`,
        [secretId]
      );
      expect(usages.rows).toHaveLength(0);
      expect((await slotGrants(sessionId))[LABEL]).toBeUndefined();
      await expect(
        readProvideSecretUse({ sessionId, userId: OWNER, expectedLabel: LABEL })
      ).resolves.toEqual({ status: "none" });
      const standing = (await grantsFor(secretId)).find(
        (g) => g.id === permanent
      );
      expect(standing?.revoked_at).toBeNull();
    });

    // Review a089b624 S6: one derivation of "the standing grant", so the sheet
    // never names one grant while the answer reuses (and Take back revokes)
    // another.
    it("two permanent grants on one secret: the sheet names the one the answer reuses, the oldest", async () => {
      const secretId = await seedSecret({ userId: OWNER });
      const insertPermanent = async (createdAt: string) => {
        const id = randomUUID();
        await q(
          `insert into vault_grants (id, grantable_type, grantable_id, granted_to, workspace_id, scope, expires_at, max_uses, use_count, created_by, created_at)
           values ($1, 'secret', $2, $3, null, 'permanent', null, null, 0, $4, ${createdAt})`,
          [id, secretId, AGENT, OWNER]
        );
        return id;
      };
      // The NEWER one first, so a read with no order meets it first.
      await insertPermanent("now()");
      const oldest = await insertPermanent("now() - interval '1 day'");
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);

      const o = await optionsFor(sessionId);
      if (o.kind !== "secret") throw new Error(o.kind);
      expect(
        o.secret.rows.find((r) => r.ref === `vault://${secretId}`)
          ?.standingGrant?.grantId
      ).toBe(oldest);

      const r = await answerSecret(sessionId, secretId);
      if (r.status !== "answered") throw new Error(r.status);
      expect(r.secretGrant).toMatchObject({
        status: "granted",
        grantId: oldest,
        uses: "standing",
      });
      expect((await slotGrants(sessionId))[LABEL]).toMatchObject({
        grantId: oldest,
      });
    });
  });

  describe("provideOptions", () => {
    const options = async (sessionId: string, userId = OWNER) => {
      const owed = await loadOwedProvideAsk({
        sessionId,
        userId,
        expectedLabel: LABEL,
      });
      if ("status" in owed) return owed;
      return readProvideOptions(owed, userId);
    };

    it("secret: the person's own readable entries by name, and who would read it", async () => {
      const name = `KEY_${randomUUID().slice(0, 6)}`;
      const own = await seedSecret({ userId: OWNER, name });
      await seedSecret({ userId: OTHER, name });
      await seedSecret({ userId: OWNER, name, mode: "client" });
      await seedSecret({ userId: OWNER, name, capabilityId: randomUUID() });
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      await recordAsked(sessionId, secretAsk(), AGENT);

      const o = (await options(sessionId)) as ProvideOptions;
      expect(o.kind).toBe("secret");
      if (o.kind !== "secret") return;
      expect(o.secret.rows.filter((r) => r.name === name)).toEqual([
        { ref: `vault://${own}`, name, type: "api_key", standingGrant: null },
      ]);
      expect(JSON.stringify(o)).not.toContain('"x"');
      expect(o.secret.grant).toEqual({
        status: "will_grant",
        agentUserId: AGENT,
        agentName: "Researcher",
        minutes: 60,
        uses: "session",
      });
      expect(o.secret.purpose).toBeNull();
      expect(o.askFingerprint).toBe(askFingerprint(secretAsk()));
    });

    it("refuses another person's session, a stale fingerprint and a non-provide ask", async () => {
      const { sessionId } = await seedSession([slotFor(secretAsk())]);
      expect(await options(sessionId, OTHER)).toEqual({ status: "not_found" });
      expect(
        await loadOwedProvideAsk({
          sessionId,
          userId: OWNER,
          expectedLabel: LABEL,
          askFingerprint: "stale",
        })
      ).toEqual({ status: "ask_changed" });
      const confirm = await seedSession([slotFor({ mode: "confirm" })]);
      expect(await options(confirm.sessionId)).toMatchObject({
        status: "ask_invalid",
      });
    });

    it("connection: usable rows for THIS service only, with account hints; several ⇒ confirm", async () => {
      h.integrations = [
        {
          uniqueKey: "google-mail",
          provider: "google-mail",
          displayName: "Gmail",
        },
      ];
      const gmailCap = randomUUID();
      const toolId = randomUUID();
      await q(
        `insert into capabilities (id, created_by, name, approved, metadata, created_at, updated_at) values ($1, $2, 'Mail', true, '{}'::jsonb, now(), now())`,
        [gmailCap, OWNER]
      );
      await q(
        `insert into tools (id, credential_ref, config) values ($1, 'nango://google-mail', '{}'::jsonb)`,
        [toolId]
      );
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1, 'tool', $2, 'capability', $3, 'member_of')`,
        [randomUUID(), toolId, gmailCap]
      );
      const stripeCap = randomUUID();
      await q(
        `insert into capabilities (id, created_by, name, approved, metadata, created_at, updated_at) values ($1, $2, 'Stripe', true, '{}'::jsonb, now(), now())`,
        [stripeCap, OWNER]
      );
      const a = await seedSecret({
        userId: OWNER,
        capabilityId: gmailCap,
        accountHint: "conn-a",
      });
      const shared = await seedSecret({
        userId: OTHER,
        capabilityId: gmailCap,
        isPodWide: true,
      });
      await seedSecret({ userId: OTHER, capabilityId: gmailCap }); // their private one
      await seedSecret({ userId: OWNER, capabilityId: stripeCap }); // another service

      const ask: Ask = {
        mode: "provide",
        provide: { kind: "connection", service: "gmail" },
      };
      const { sessionId } = await seedSession([slotFor(ask)]);
      const o = (await options(sessionId)) as ProvideOptions;
      expect(o.kind).toBe("connection");
      if (o.kind !== "connection") return;
      expect(o.connection.rows.map((r) => r.id).sort()).toEqual(
        [a, shared].sort()
      );
      expect(o.connection.rows.find((r) => r.id === a)?.accountHint).toBe(
        "conn-a"
      );
      expect(o.connection).toMatchObject({
        serviceName: "Gmail",
        providerId: "google-mail",
        connectable: true,
        unavailable: null,
        confirmAccount: true,
      });

      // Matched by the capability's name too (a pure-vault connection).
      const stripe = await seedSession([
        slotFor({
          mode: "provide",
          provide: { kind: "connection", service: "stripe" },
        }),
      ]);
      const s = (await options(stripe.sessionId)) as ProvideOptions;
      expect(s.kind === "connection" && s.connection).toMatchObject({
        rows: [expect.objectContaining({ podWide: false })],
        connectable: false,
        unavailable: "not_offered",
        confirmAccount: false,
      });
    });
  });

  // ── file landing ────────────────────────────────────────────────────────

  describe("where a file lands", () => {
    async function space(name: string): Promise<string> {
      const id = randomUUID();
      await q(
        `insert into workspaces (id, owner_id, name, created_at, updated_at) values ($1, $2, $3, now(), now())`,
        [id, OWNER, name]
      );
      return id;
    }

    it("the session's own space first", async () => {
      const ws = await space("Research");
      h.writable.add(ws);
      expect(
        await resolveProvideFileLanding({
          userId: OWNER,
          session: { workspaceId: ws, projectId: null },
        })
      ).toEqual({
        status: "ready",
        workspaceId: ws,
        workspaceName: "Research",
        projectId: null,
        via: "session_space",
      });
    });

    it("no session space: the project's home space, filed into the project", async () => {
      const home = await space("Client work");
      h.writable.add(home);
      const projectId = randomUUID();
      await q(
        `insert into projects (id, user_id, workspace_id, name, created_at, updated_at) values ($1, $2, $3, 'Acme', now(), now())`,
        [projectId, OWNER, home]
      );
      expect(
        await resolveProvideFileLanding({
          userId: OWNER,
          session: { workspaceId: null, projectId },
        })
      ).toEqual({
        status: "ready",
        workspaceId: home,
        workspaceName: "Client work",
        projectId,
        via: "project_home",
      });
    });

    it("refuses with words: neither a space nor a home, or a space the person can't write", async () => {
      const homeless = randomUUID();
      await q(
        `insert into projects (id, user_id, workspace_id, name, created_at, updated_at) values ($1, $2, null, 'Loose', now(), now())`,
        [homeless, OWNER]
      );
      for (const session of [
        { workspaceId: null, projectId: null },
        { workspaceId: null, projectId: homeless },
      ]) {
        expect(
          await resolveProvideFileLanding({ userId: OWNER, session })
        ).toMatchObject({
          status: "refused",
          message: expect.stringContaining("nowhere to save the file"),
        });
      }
      const readOnly = await space("Shared");
      expect(
        await resolveProvideFileLanding({
          userId: OWNER,
          session: { workspaceId: readOnly, projectId: null },
        })
      ).toMatchObject({
        status: "refused",
        message: expect.stringContaining("You can't add files to Shared"),
      });
    });
  });

  // ── connect-and-answer ──────────────────────────────────────────────────

  describe("a handed-over connection", () => {
    const gmailAsk: Ask = {
      mode: "provide",
      provide: { kind: "connection", service: "gmail" },
    };
    const answerConnection = (sessionId: string, connectionId: string) =>
      answerSessionSlot({
        sessionId,
        userId: OWNER,
        expectedLabel: LABEL,
        value: { type: "provide", ref: { kind: "connection", connectionId } },
      });

    it("answers with the person's own connection for the asked service", async () => {
      const connectionId = await seedSecret({
        userId: OWNER,
        capabilityId: await serviceCapability("google-mail"),
      });
      const { sessionId } = await seedSession([slotFor(gmailAsk)]);
      expect((await answerConnection(sessionId, connectionId)).status).toBe(
        "answered"
      );
    });

    it("refuses a connection for another service, and leaves the slot owed", async () => {
      const slackConnection = await seedSecret({
        userId: OWNER,
        capabilityId: await serviceCapability("slack"),
      });
      const { sessionId } = await seedSession([slotFor(gmailAsk)]);
      const r = await answerConnection(sessionId, slackConnection);
      expect(r).toMatchObject({
        status: "ask_invalid",
        code: "provide_unreachable",
        message: "That connection is not a Gmail connection.",
      });
      expect((await slotOf(sessionId)).answer).toBeUndefined();
    });
  });

  describe("connect-and-answer", () => {
    const connAsk: Ask = {
      mode: "provide",
      provide: { kind: "connection", service: "gmail" },
    };
    async function pending(
      opts: { startedMinutesAgo?: number; askVersion?: number } = {}
    ) {
      const { sessionId } = await seedSession([slotFor(connAsk)]);
      await recordProvideConnectIntent({
        sessionId,
        userId: OWNER,
        label: LABEL,
        provider: "google-mail",
        askFingerprint: askFingerprint(connAsk),
        ...(opts.askVersion !== undefined
          ? { askVersion: opts.askVersion }
          : {}),
      });
      if (opts.startedMinutesAgo !== undefined) {
        await q(
          `update focus_sessions set metadata = jsonb_set(metadata, ARRAY['provideConnect', $2, 'startedAt'], to_jsonb($3::text)) where id = $1`,
          [
            sessionId,
            LABEL.toLowerCase(), // the intent key: the normalized label
            new Date(
              Date.now() - opts.startedMinutesAgo * 60_000
            ).toISOString(),
          ]
        );
      }
      return sessionId;
    }
    const intents = async (sessionId: string) =>
      (
        await q<{ m: Record<string, unknown> | null }>(
          `select metadata -> 'provideConnect' as m from focus_sessions where id = $1`,
          [sessionId]
        )
      ).rows[0]!.m ?? {};
    const conn = async (userId = OWNER) =>
      seedSecret({
        userId,
        capabilityId: await serviceCapability("google-mail"),
        accountHint: "c",
      });
    // Each case counts only the intents it left.
    beforeEach(async () => {
      await q(
        `update focus_sessions set metadata = metadata - 'provideConnect'`
      );
    });

    it("the new connection answers the waiting slot, once", async () => {
      const sessionId = await pending();
      const connectionId = await conn();
      expect(
        await answerPendingProvideConnects({
          userId: OWNER,
          provider: "google-mail",
          connectionId,
        })
      ).toBe(1);
      expect((await slotOf(sessionId)).answer).toMatchObject({
        text: "Connected Gmail",
        value: { type: "provide", ref: { kind: "connection", connectionId } },
      });
      expect(await intents(sessionId)).toEqual({});
      // A second reconcile finds nothing waiting.
      expect(
        await answerPendingProvideConnects({
          userId: OWNER,
          provider: "google-mail",
          connectionId: await conn(),
        })
      ).toBe(0);
    });

    it("someone else's connection, or another provider, answers nothing", async () => {
      const sessionId = await pending();
      expect(
        await answerPendingProvideConnects({
          userId: OTHER,
          provider: "google-mail",
          connectionId: await conn(OTHER),
        })
      ).toBe(0);
      expect(
        await answerPendingProvideConnects({
          userId: OWNER,
          provider: "slack",
          connectionId: await conn(),
        })
      ).toBe(0);
      expect((await slotOf(sessionId)).answer).toBeUndefined();
      expect(Object.keys(await intents(sessionId))).toHaveLength(1);
    });

    it("a re-asked slot is not answered with the stale intent", async () => {
      const sessionId = await pending();
      // The agent re-asked for a different account kind meanwhile.
      const reasked = slotFor({
        mode: "provide",
        provide: { kind: "connection", service: "google-workspace" },
      });
      await q(
        `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
        [sessionId, JSON.stringify([reasked])]
      );
      expect(
        await answerPendingProvideConnects({
          userId: OWNER,
          provider: "google-mail",
          connectionId: await conn(),
        })
      ).toBe(0);
      expect((await slotOf(sessionId)).answer).toBeUndefined();
      expect(await intents(sessionId)).toEqual({});
    });

    it.each([
      [2, 0],
      [1, 1],
    ])(
      "an intent made at version %i answers %i slot(s) of a version-1 ask",
      async (askVersion, answeredCount) => {
        const sessionId = await pending({ askVersion });
        expect(
          await answerPendingProvideConnects({
            userId: OWNER,
            provider: "google-mail",
            connectionId: await conn(),
          })
        ).toBe(answeredCount);
        expect(!!(await slotOf(sessionId)).answer).toBe(answeredCount === 1);
      }
    );

    it("the connect door's slot read refuses another version", async () => {
      const { sessionId } = await seedSession([slotFor(connAsk)]);
      const read = (askVersion?: number) =>
        loadOwedProvideAsk({
          sessionId,
          userId: OWNER,
          expectedLabel: LABEL,
          ...(askVersion !== undefined ? { askVersion } : {}),
        });
      expect(await read(2)).toEqual({ status: "ask_revised" });
      expect(await read(1)).toMatchObject({ expectedLabel: LABEL });
      expect(await read()).toMatchObject({ expectedLabel: LABEL });
    });

    it("an expired intent is dropped unanswered", async () => {
      const sessionId = await pending({ startedMinutesAgo: 31 });
      expect(
        await answerPendingProvideConnects({
          userId: OWNER,
          provider: "google-mail",
          connectionId: await conn(),
        })
      ).toBe(0);
      expect((await slotOf(sessionId)).answer).toBeUndefined();
      expect(await intents(sessionId)).toEqual({});
    });

    it("a future-dated intent never answers, and is dropped", async () => {
      const sessionId = await pending({ startedMinutesAgo: -60 });
      expect(
        await answerPendingProvideConnects({
          userId: OWNER,
          provider: "google-mail",
          connectionId: await conn(),
        })
      ).toBe(0);
      expect((await slotOf(sessionId)).answer).toBeUndefined();
      expect(await intents(sessionId)).toEqual({});
    });

    it("through the real reconciler: mirroring the new connection answers the slot", async () => {
      const sessionId = await pending();
      const cap = randomUUID();
      const toolId = randomUUID();
      await q(
        `insert into tools (id, credential_ref, config) values ($1, 'nango://google-mail', '{}'::jsonb)`,
        [toolId]
      );
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1, 'tool', $2, 'capability', $3, 'member_of')`,
        [randomUUID(), toolId, cap]
      );
      await syncNangoConnectionsToRegistry(cap, OWNER, [
        {
          connectionId: "nango-conn-1",
          provider: "google-mail",
          userId: OWNER,
          createdAt: null,
        },
      ]);
      const [row] = (
        await q<{ id: string }>(
          `select id from secrets where capability_id = $1 and account_hint = 'nango-conn-1'`,
          [cap]
        )
      ).rows;
      expect(row).toBeDefined();
      expect((await slotOf(sessionId)).answer).toMatchObject({
        value: {
          type: "provide",
          ref: { kind: "connection", connectionId: row!.id },
        },
      });
    });
  });

  // ── which integration is the asked service ──────────────────────────────

  it("an intent is live from its start (a minute of skew) to 30 minutes after, never from the future", () => {
    const now = Date.parse("2026-10-19T12:00:00.000Z");
    const at = (minutes: number) =>
      new Date(now + minutes * 60_000).toISOString();
    const intent = (startedAt: string) => ({
      label: LABEL,
      provider: "google-mail",
      askFingerprint: "f",
      startedAt,
    });
    expect(intentMatches(intent(at(-29)), "google-mail", now)).toBe(true);
    expect(intentMatches(intent(at(0.5)), "google-mail", now)).toBe(true);
    expect(intentMatches(intent(at(2)), "google-mail", now)).toBe(false);
    expect(intentMatches(intent(at(60 * 24 * 365)), "google-mail", now)).toBe(
      false
    );
    expect(intentMatches(intent(at(-31)), "google-mail", now)).toBe(false);
  });

  it("the ask's service meets the broker's integration key through the service registry", () => {
    expect(sameService("gmail", "google-mail")).toBe(true);
    expect(sameService("Stripe", "stripe")).toBe(true);
    expect(sameService("gmail", "slack")).toBe(false);
    expect(sameService("", "")).toBe(false);
    const integrations = [
      { uniqueKey: "stripe-live", provider: "stripe", displayName: "Stripe" },
      {
        uniqueKey: "google-mail",
        provider: "google-mail",
        displayName: "Gmail",
      },
    ];
    expect(matchIntegration("gmail", integrations)?.uniqueKey).toBe(
      "google-mail"
    );
    expect(matchIntegration("stripe", integrations)?.uniqueKey).toBe(
      "stripe-live"
    );
    expect(matchIntegration("notion", integrations)).toBeNull();
  });
});
