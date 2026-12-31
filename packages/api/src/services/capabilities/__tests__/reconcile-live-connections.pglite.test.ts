/**
 * CONNECT → REGISTRY ROW → FIRST SYNC, on a real Postgres.
 *
 * The defect: a connection made from relay / browser never got a registry row —
 * the reconciler only ran when someone opened a capability's connection list —
 * so its first sync was never enqueued. `connectors.connections` (the client's
 * post-OAuth refetch) now calls `reconcileLiveConnections`, which is driven here
 * through real SQL: tool → member_of link → capability → pointer row insert →
 * `enqueueConnectionSync`, and a repeat refetch enqueues nothing more.
 *
 * ENGINE: PGlite; `secrets`, `tools`, `links`, `entity_external_links` and
 * `connection_sync_state` and `secret_audit_log` are created FROM THEIR DRIZZLE
 * DEFINITIONS (enums mapped to text, constraints dropped).
 *
 * Stubbed, and why: `encryptServerSide` (needs VAULT_SERVER_KEY; the pointer row
 * holds an empty blob whose bytes are irrelevant here) and the sync queue
 * (`enqueueConnectionSync` — the assertion target).
 *
 * NOT covered: the tRPC procedure's own call into this function (pinned by the
 * source assertion at the bottom), and the materialize step when the provider
 * tool does not exist yet.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  enqueued: [] as Array<Record<string, unknown>>,
  // The broker a reconnect revokes through; none configured by default.
  broker: { ok: false, reason: "not-configured", error: "none" } as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    encryptServerSide: () => ({ encryptedData: "", iv: "", authTag: "" }),
    // Governance rules live in a table this test does not create.
    retireConnectionRules: async () => ({ revokedRuleIds: [] }),
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

vi.mock("../../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBroker: vi.fn(async () => holder.broker),
}));

vi.mock("../../event-sync/connection-sync.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  enqueueConnectionSync: vi.fn(async (input: Record<string, unknown>) => {
    holder.enqueued.push(input);
  }),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  secrets,
  tools,
  links,
  entityExternalLinks,
  connectionSyncState,
  secretAuditLog,
} from "@synap/database/schema";
import {
  reconcileLiveConnections,
  resolveRowSyncProvider,
} from "../capability-nango-sync.js";
import {
  cancelConnectionReplacements,
  requestConnectionReplacement,
} from "../connection-replacement.js";
import { resolveNangoCall } from "../../../connectors/external-dispatch.js";

/** CREATE TABLE from the drizzle definition — columns, types and literal defaults. */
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

const USER = "user-1";

async function freshDb() {
  const client = new PGlite();
  // `connection_sync_state`: a gone connection's run state is cleared there
  // (`clearConnectionSyncState`, migration 0547).
  for (const table of [
    secrets,
    tools,
    links,
    entityExternalLinks,
    connectionSyncState,
    secretAuditLog,
  ]) {
    await client.exec(ddlFor(table as unknown as PgTable));
  }
  holder.db = drizzle(client);
  return client;
}

async function seedGoogleCapability(client: PGlite): Promise<string> {
  const toolId = randomUUID();
  const capabilityId = randomUUID();
  await client.query(
    `insert into tools (id, name, credential_ref) values ($1, 'Google', 'nango://google')`,
    [toolId]
  );
  await client.query(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type)
     values ($1, 'tool', $2, 'capability', $3, 'member_of')`,
    [randomUUID(), toolId, capabilityId]
  );
  return capabilityId;
}

/**
 * A tool with a way to connect: the ANCHOR is named for the provider and holds
 * the `member_of` link (and the sync config); the credentialRef sits on a METHOD
 * row (`method_of` = the anchor, name `<tool>:<key>`).
 */
async function seedMethodCapability(
  client: PGlite,
  provider = "spotify"
): Promise<{ capabilityId: string; anchorId: string }> {
  const anchorId = randomUUID();
  const capabilityId = randomUUID();
  await client.query(`insert into tools (id, name) values ($1, $2)`, [
    anchorId,
    provider,
  ]);
  await client.query(
    `insert into tools (id, name, credential_ref, method_of, auth_method)
     values ($1, $2, $3, $4, 'synap_app')`,
    [randomUUID(), `${provider}:synap_app`, `nango://${provider}`, anchorId]
  );
  await client.query(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type)
     values ($1, 'tool', $2, 'capability', $3, 'member_of')`,
    [randomUUID(), anchorId, capabilityId]
  );
  return { capabilityId, anchorId };
}

const live = (connectionId: string, provider = "google") => ({
  connectionId,
  provider,
  userId: USER,
  createdAt: new Date("2026-09-13T00:00:00.000Z"),
});

async function pointerRows(client: PGlite) {
  const { rows } = await client.query<{
    id: string;
    capability_id: string;
    account_hint: string;
    user_id: string;
  }>(
    `select id, capability_id, account_hint, user_id from secrets where deleted_at is null`
  );
  return rows;
}

beforeEach(() => {
  holder.enqueued = [];
  holder.broker = { ok: false, reason: "not-configured", error: "none" };
});

describe("reconcileLiveConnections — a client refetch mirrors a new connection", () => {
  it("inserts ONE pointer row for the capability and enqueues its first sync once", async () => {
    const client = await freshDb();
    const capabilityId = await seedGoogleCapability(client);

    await reconcileLiveConnections(USER, [live("conn-1")]);

    const rows = await pointerRows(client);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      capability_id: capabilityId,
      account_hint: "conn-1",
      user_id: USER,
    });
    expect(holder.enqueued).toEqual([
      {
        provider: "google",
        connectionId: rows[0]!.id,
        workspaceId: null,
        reason: "connect",
      },
    ]);
  });

  it("is idempotent — a repeat refetch neither duplicates the row nor re-enqueues", async () => {
    const client = await freshDb();
    await seedGoogleCapability(client);

    await reconcileLiveConnections(USER, [live("conn-1")]);
    await reconcileLiveConnections(USER, [live("conn-1")]);

    expect(await pointerRows(client)).toHaveLength(1);
    expect(holder.enqueued).toHaveLength(1);
  });

  it("a connection whose provider has no tool mirrors nothing", async () => {
    const client = await freshDb();
    await seedGoogleCapability(client);

    await reconcileLiveConnections(USER, [live("conn-9", "notion")]);

    expect(await pointerRows(client)).toHaveLength(0);
    expect(holder.enqueued).toHaveLength(0);
  });
});

describe("reconcileLiveConnections — a tool with a way to connect", () => {
  it("mirrors the connection onto the anchor's capability and enqueues its first sync once", async () => {
    const client = await freshDb();
    const { capabilityId, anchorId } = await seedMethodCapability(client);

    const outcome = await reconcileLiveConnections(USER, [
      live("conn-1", "spotify"),
    ]);

    expect(outcome).toMatchObject({ ok: true, capabilities: 1 });
    const rows = await pointerRows(client);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      capability_id: capabilityId,
      account_hint: "conn-1",
      user_id: USER,
    });
    expect(holder.enqueued).toEqual([
      {
        provider: "spotify",
        connectionId: rows[0]!.id,
        workspaceId: null,
        reason: "connect",
      },
    ]);

    // The sync door then finds the ANCHOR (where `metadata.sync` lives) for it.
    const synced = await resolveRowSyncProvider(capabilityId, rows[0]!.id);
    expect(synced?.provider).toBe("spotify");
    expect(synced?.tool.id).toBe(anchorId);
  });

  it("is idempotent — a second call creates nothing and enqueues nothing", async () => {
    const client = await freshDb();
    await seedMethodCapability(client);

    await reconcileLiveConnections(USER, [live("conn-1", "spotify")]);
    await reconcileLiveConnections(USER, [live("conn-1", "spotify")]);

    expect(await pointerRows(client)).toHaveLength(1);
    expect(holder.enqueued).toHaveLength(1);
  });

  it("a plain package beside it still mirrors, once each", async () => {
    const client = await freshDb();
    const google = await seedGoogleCapability(client);
    const spotify = await seedMethodCapability(client);

    await reconcileLiveConnections(USER, [
      live("conn-g"),
      live("conn-s", "spotify"),
    ]);

    const byHint = new Map(
      (await pointerRows(client)).map((r) => [r.account_hint, r.capability_id])
    );
    expect(byHint.get("conn-g")).toBe(google);
    expect(byHint.get("conn-s")).toBe(spotify.capabilityId);
    expect(holder.enqueued).toHaveLength(2);
  });
});

const dated = (
  connectionId: string,
  iso: string,
  over: Record<string, unknown> = {}
) => ({ ...live(connectionId), createdAt: new Date(iso), ...over });

function brokerWith(list: Array<ReturnType<typeof dated>> = []) {
  const revokeConnection = vi.fn(async (_id: string) => {});
  holder.broker = {
    ok: true,
    broker: {
      revokeConnection,
      listConnectionsResult: async () => ({ ok: true, connections: list }),
    },
    source: "env",
  };
  return revokeConnection;
}

async function rowsByHint(client: PGlite) {
  const { rows } = await client.query<{
    account_hint: string;
    user_id: string;
    is_default: boolean;
  }>(
    `select account_hint, user_id, is_default from secrets where deleted_at is null order by account_hint`
  );
  return rows.map((r) => [r.account_hint, r.user_id, r.is_default]);
}

// Dates relative to now: the reconnect window is measured from the request.
const ago = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

describe("reconcileLiveConnections — several accounts of one service", () => {
  it("keeps both healthy accounts; the first stays the default", async () => {
    const client = await freshDb();
    await seedGoogleCapability(client);
    const revoke = brokerWith();
    const first = dated("conn-first", ago(30));
    await reconcileLiveConnections(USER, [first]);

    await reconcileLiveConnections(USER, [dated("conn-second", ago(1)), first]);

    expect(revoke).not.toHaveBeenCalled();
    expect(await rowsByHint(client)).toEqual([
      ["conn-first", USER, true],
      ["conn-second", USER, false],
    ]);
  });

  it("keeps a dead account listed beside a live one", async () => {
    const client = await freshDb();
    await seedGoogleCapability(client);
    const revoke = brokerWith();

    await reconcileLiveConnections(USER, [
      dated("conn-dead", ago(30), { hasError: true }),
      dated("conn-live", ago(1)),
    ]);

    expect(revoke).not.toHaveBeenCalled();
    expect(await pointerRows(client)).toHaveLength(2);
  });

  it("a second member's first connection is their own default", async () => {
    const client = await freshDb();
    await client.exec(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../../../database/migrations/0585_secrets_capability_default_per_person.sql"
        ),
        "utf8"
      )
    );
    await seedGoogleCapability(client);

    await reconcileLiveConnections(USER, [live("conn-mine")]);
    await reconcileLiveConnections("user-2", [
      { ...live("conn-theirs"), userId: "user-2" },
    ]);

    expect(await rowsByHint(client)).toEqual([
      ["conn-mine", USER, true],
      ["conn-theirs", "user-2", true],
    ]);
  });
});

describe("reconnect — replaces only the named account", () => {
  const first = dated("conn-a", ago(30));
  const second = dated("conn-b", ago(20));

  async function twoAccounts() {
    const client = await freshDb();
    await seedGoogleCapability(client);
    await reconcileLiveConnections(USER, [first, second]);
    return client;
  }

  it("revokes the replaced one once the new one appears, and hands it the default", async () => {
    const client = await twoAccounts();
    const revoke = brokerWith();
    expect(
      await requestConnectionReplacement(USER, "conn-a", [first, second])
    ).toBe(true);
    // Nothing new yet: nothing is revoked.
    await reconcileLiveConnections(USER, [first, second]);
    expect(revoke).not.toHaveBeenCalled();

    await reconcileLiveConnections(USER, [
      first,
      second,
      dated("conn-new", new Date().toISOString()),
    ]);

    expect(revoke.mock.calls).toEqual([["conn-a", "google", USER]]);
    expect(await rowsByHint(client)).toEqual([
      ["conn-b", USER, false],
      ["conn-new", USER, true],
    ]);
  });

  it("never revokes another user's connection named as replaces", async () => {
    const client = await twoAccounts();
    await reconcileLiveConnections("user-2", [
      { ...live("conn-theirs"), userId: "user-2" },
    ]);
    const revoke = brokerWith();

    expect(
      await requestConnectionReplacement(USER, "conn-theirs", [first, second])
    ).toBe(false);
    await reconcileLiveConnections(USER, [
      first,
      second,
      dated("conn-new", new Date().toISOString()),
    ]);

    expect(revoke).not.toHaveBeenCalled();
    expect((await rowsByHint(client)).map((r) => r[0])).toContain(
      "conn-theirs"
    );
  });

  it("a later add-account cancels an abandoned reconnect", async () => {
    await twoAccounts();
    const revoke = brokerWith();
    await requestConnectionReplacement(USER, "conn-a", [first, second]);
    await cancelConnectionReplacements(USER, "google");

    await reconcileLiveConnections(USER, [
      first,
      second,
      dated("conn-new", new Date().toISOString()),
    ]);

    expect(revoke).not.toHaveBeenCalled();
  });
});

describe("a call naming no account", () => {
  const first = dated("conn-a", ago(30));
  const second = dated("conn-b", ago(20));

  async function twoAccounts() {
    const client = await freshDb();
    await seedGoogleCapability(client);
    await reconcileLiveConnections(USER, [first, second]);
    brokerWith([second, first]);
    return client;
  }

  const ran = async () => {
    const r = await resolveNangoCall(USER, "google", undefined);
    return r.ok ? r.connection.connectionId : r.result.error;
  };

  it("runs as the account the person marked default", async () => {
    const client = await twoAccounts();
    await client.query(
      `update secrets set is_default = (account_hint = 'conn-b')`
    );
    expect(await ran()).toBe("conn-b");
  });

  it("with no default, runs as the first account", async () => {
    const client = await twoAccounts();
    await client.query(`update secrets set is_default = false`);
    expect(await ran()).toBe("conn-a");
  });
});

describe("the client refetch door reaches the reconcile", () => {
  it("connectors.connections calls reconcileLiveConnections after a successful list", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(
      join(here, "../../../routers/connectors-trpc.ts"),
      "utf8"
    );
    const start = src.indexOf("  connections: protectedProcedure");
    const end = src.indexOf("  syncToolRows: protectedProcedure", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = src.slice(start, end);
    expect(body.indexOf("if (!listed.ok)")).toBeGreaterThan(-1);
    expect(body.indexOf("mirrorObservedConnections(")).toBeGreaterThan(
      body.indexOf("if (!listed.ok)")
    );
    const helper = src.slice(
      src.indexOf("async function mirrorObservedConnections(")
    );
    expect(helper).toContain("reconcileLiveConnections(");
  });
});
