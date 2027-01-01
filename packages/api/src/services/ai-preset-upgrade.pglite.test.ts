/**
 * The AI preset widens (`AI_PRESET_WIDENINGS`: the inside class, finding
 * af8320f0; the marketplace verbs, permission wave 19 Dec 2026). What already
 * exists keeps a COPY of the preset it was made with; `upgradeUntouchedAiPreset`
 * moves only the copies nobody touched, from ANY earlier version. Driven on PGlite with every
 * @synap/database table, through the real grant door (`attachMany`).
 *
 * Rows, each ruling out a wrong outcome:
 *  - an agent and a computer key still on the oldest preset move to the
 *    new one (rules out "existing keys keep refusing archive and new spaces");
 *  - an agent and a key on the version just before the current one move too
 *    (rules out an upgrade that only knows the oldest version: a key that
 *    took the inside class would never get the marketplace verbs);
 *  - an agent key's copy (`agentKeyGrantPermissions` of it) moves too;
 *  - an agent's key pinned to a space moves AND keeps its space (rules out
 *    "Normal in Sales" reading as a custom list after the widening, and out
 *    a move that drops the place, which would widen where it acts);
 *  - a list a person narrowed by hand, a key with two grants: none moves
 *    (rules out silently widening what a person narrowed);
 *  - an agent whose key equals an earlier preset but whose capabilities are
 *    custom (a person widened them): neither moves (rules out a key and its
 *    agent's capabilities drifting apart, which reads as a false "held" and
 *    turns the always-ask acts into refusals);
 *  - a PERSON's own key and an APP's key on an earlier preset never move
 *    (review of #2225: the connect, share and member acts the latest
 *    widening adds ask only for an agent; governance's floors never judge a
 *    person's or an app's key, so moving them would hand those acts out
 *    raw).
 *  - a moved key keeps its holder, end and label; the old row is revoked, not
 *    rewritten (append-only grants);
 *  - a second pass moves nothing (idempotent, no marker).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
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
  const db = drizzle(client, { schema });
  // PGlite is ONE connection: run a transaction body on the same handle.
  (db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => Promise<unknown>
  ) => fn(db);
  h.db = db;
  return { ...actual, db, getDb: async () => db };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  AI_PRESET_WIDENINGS,
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
  normalizeGrantPermissions,
} from "@synap-core/types/grants";
import {
  previousAiPresets,
  upgradeUntouchedAiPreset,
} from "./ai-preset-upgrade.js";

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
        : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const AGENT_DEFAULT = randomUUID(); // still on the previous preset
const AGENT_NARROWED = randomUUID(); // a person took one verb away
const COMPUTER = randomUUID();
const AGENT_CUSTOM = randomUUID(); // capabilities a person widened
const AGENT_LAST = randomUUID(); // on the version just before the current one
const AGENT_HELD = randomUUID(); // on the previous preset, held by the one-limit fold
const PERSON = randomUUID(); // a person, holding their own key
const APP_AGENT = randomUUID(); // an app's own agent user
const APP = randomUUID();

const KEY_COMPUTER = randomUUID(); // the computer's key: the preset as-is
const KEY_AGENT = randomUUID(); // an agent key: agentKeyGrantPermissions of it
const KEY_PINNED = randomUUID(); // the preset, pinned to one space
const KEY_NARROWED = randomUUID(); // a person narrowed its verbs
const KEY_TWO = randomUUID(); // two grants
const KEY_CUSTOM = randomUUID(); // equals an earlier preset, agent's list is custom
const KEY_LAST = randomUUID(); // the version just before the current one
const KEY_HELD = randomUUID(); // the held agent's key, on the previous preset
const KEY_PERSON = randomUUID(); // a person's own key on the oldest preset
const KEY_PERSON_LAST = randomUUID(); // a person's own key, the version before
const KEY_APP = randomUUID(); // an app's key on the version before
const SPACE = randomUUID();
const END = new Date(Date.now() + 30 * 86_400_000);

const VERSIONS = previousAiPresets();
const OLD = VERSIONS[0]!;
const LAST = VERSIONS[VERSIONS.length - 1]!;
const NEW = aiDefaultCapabilities();
const NARROWED = OLD.filter((p) => p !== "document.update");
const WIDENED = [...OLD, "workspace.delete"];

async function grant(
  apiKeyId: string,
  principal: string,
  permissions: readonly string[],
  extra: { workspaceIds?: string[]; label?: string } = {}
) {
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, expires_at, label, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $4)`,
    [
      randomUUID(),
      apiKeyId,
      principal,
      OWNER,
      [...permissions],
      extra.workspaceIds ?? null,
      END,
      extra.label ?? null,
    ]
  );
}

async function capabilitiesOf(id: string): Promise<string[]> {
  const { rows } = await q<{ agent_metadata: { capabilities: string[] } }>(
    `select agent_metadata from users where id = $1`,
    [id]
  );
  return rows[0]!.agent_metadata.capabilities;
}

async function liveGrants(apiKeyId: string) {
  const { rows } = await q<{
    permissions: string[];
    principal_user_id: string;
    expires_at: Date | string;
    label: string | null;
    workspace_ids: string[] | null;
  }>(
    `select permissions, principal_user_id, expires_at, label, workspace_ids from grants where api_key_id = $1 and revoked_at is null`,
    [apiKeyId]
  );
  return rows;
}

async function revokedCount(apiKeyId: string): Promise<number> {
  const { rows } = await q<{ n: number }>(
    `select count(*)::int as n from grants where api_key_id = $1 and revoked_at is not null`,
    [apiKeyId]
  );
  return rows[0]!.n;
}

const asSet = (a: readonly string[]) => [...new Set(a)].sort();

let first: { agents: number; keys: number };

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@x', 'human')`,
    [OWNER]
  );
  for (const [id, email, caps] of [
    [AGENT_DEFAULT, "a@x", OLD],
    [AGENT_NARROWED, "b@x", NARROWED],
    [COMPUTER, "c@x", OLD],
    [AGENT_LAST, "d@x", LAST],
    [AGENT_CUSTOM, "e@x", WIDENED],
    [AGENT_HELD, "f@x", OLD],
  ] as const)
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type, agent_metadata)
       values ($1, $2, 'agent', $3, 'claude-code', $4::jsonb)`,
      [id, email, OWNER, JSON.stringify({ capabilities: caps, keep: "me" })]
    );
  await grant(KEY_COMPUTER, COMPUTER, OLD, { label: "AI — read & propose" });
  await grant(
    KEY_AGENT,
    AGENT_DEFAULT,
    agentKeyGrantPermissions(OLD).permissions
  );
  await grant(KEY_PINNED, AGENT_DEFAULT, OLD, { workspaceIds: [SPACE] });
  await grant(KEY_NARROWED, AGENT_NARROWED, NARROWED);
  await grant(KEY_TWO, AGENT_DEFAULT, OLD);
  await grant(KEY_TWO, AGENT_DEFAULT, ["entity.*.read"]);
  await grant(KEY_LAST, AGENT_LAST, LAST);
  await grant(KEY_CUSTOM, AGENT_CUSTOM, OLD);
  await grant(KEY_HELD, AGENT_HELD, OLD);
  // The one-limit fold held AGENT_HELD (decision 5): a person sets its access.
  await q(`insert into pod_settings (settings) values ($1::jsonb)`, [
    JSON.stringify({
      agentLimitFold: {
        foldedAt: new Date().toISOString(),
        folded: 0,
        heldByCapabilities: [AGENT_HELD],
        judged: [],
      },
    }),
  ]);
  await q(
    `insert into users (id, email, user_type) values ($1, 'person@x', 'human')`,
    [PERSON]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type, agent_metadata)
     values ($1, 'app@x', 'agent', $2, 'app', $3::jsonb)`,
    [APP_AGENT, OWNER, JSON.stringify({ capabilities: LAST })]
  );
  await q(
    `insert into apps (id, owner_user_id, name, agent_user_id) values ($1, $2, 'An app', $3)`,
    [APP, OWNER, APP_AGENT]
  );
  await grant(KEY_PERSON, PERSON, OLD, { label: "AI — read & propose" });
  await grant(KEY_PERSON_LAST, PERSON, LAST);
  await grant(KEY_APP, APP_AGENT, LAST);
  first = await upgradeUntouchedAiPreset();
}, 120_000);

describe("the fixture (non-vacuity)", () => {
  it("each earlier preset is the new one without exactly what was added since", () => {
    expect(VERSIONS).toHaveLength(AI_PRESET_WIDENINGS.length);
    expect(VERSIONS.length).toBeGreaterThanOrEqual(2);
    expect(OLD.length).toBeGreaterThan(30);
    expect(NEW.length - OLD.length).toBe(
      normalizeGrantPermissions(AI_PRESET_WIDENINGS.flat()).length
    );
    expect(NEW.length - LAST.length).toBe(
      normalizeGrantPermissions([...AI_PRESET_WIDENINGS.at(-1)!]).length
    );
    expect(OLD).not.toContain("entity.*.delete");
    // By place, oldest first: before the inside class, before 19 Dec, before
    // 22 Dec (it holds the marketplace and the connect, share and member acts,
    // not the personality asks), before 28 Dec (no web search).
    const [, BEFORE_DEC19, BEFORE_DEC22] = VERSIONS;
    expect(BEFORE_DEC19).not.toContain("share.create");
    expect(BEFORE_DEC19).not.toContain("market.install");
    expect(BEFORE_DEC22).toContain("share.create");
    expect(BEFORE_DEC22).toContain("market.install");
    expect(BEFORE_DEC22).not.toContain("personality.create");
    expect(BEFORE_DEC22).not.toContain("personality.update");
    const BEFORE_DEC28 = VERSIONS[3]!;
    expect(BEFORE_DEC28).toContain("personality.create");
    expect(BEFORE_DEC28).not.toContain("web.search");
    // Before 1 Jan: no credential on a tool.
    expect(LAST).toContain("web.search");
    expect(LAST).not.toContain("tool.bind_credential");
    expect(LAST).not.toContain("tool.unbind_credential");
    expect(NEW).toContain("web.search");
    expect(NEW).toContain("tool.bind_credential");
    expect(NEW).toContain("tool.unbind_credential");
    expect(NEW).toContain("share.create");
    expect(NEW).toContain("workspace_member.add");
    expect(NEW).toContain("personality.create");
    expect(NEW).toContain("personality.update");
    expect(LAST).toContain("entity.*.delete");
    expect(NEW).toContain("entity.*.delete");
    expect(NEW).toContain("workspace.create");
    expect(NEW).toContain("market.install");
  });
});

describe("what still carries the untouched previous preset moves to the new one", () => {
  it("an agent still on the previous preset holds the inside class; the rest of its metadata stays", async () => {
    expect(asSet(await capabilitiesOf(AGENT_DEFAULT))).toEqual(asSet(NEW));
    expect(asSet(await capabilitiesOf(COMPUTER))).toEqual(asSet(NEW));
    expect(asSet(await capabilitiesOf(AGENT_LAST))).toEqual(asSet(NEW));
    // A stored copy of the version before gains the 1 Jan asks.
    expect(await capabilitiesOf(AGENT_LAST)).toContain("tool.bind_credential");
    const { rows } = await q<{ agent_metadata: { keep: string } }>(
      `select agent_metadata from users where id = $1`,
      [AGENT_DEFAULT]
    );
    expect(rows[0]!.agent_metadata.keep).toBe("me");
  });

  it("the computer key and the agent key move; holder, end and label are kept, the old row revoked", async () => {
    const [computer] = await liveGrants(KEY_COMPUTER);
    expect(asSet(computer!.permissions)).toEqual(asSet(NEW));
    expect(computer!.principal_user_id).toBe(COMPUTER);
    expect(new Date(computer!.expires_at).getTime()).toBe(END.getTime());
    expect(computer!.label).toBe("AI — read & propose");
    expect(await revokedCount(KEY_COMPUTER)).toBe(1);

    const [agent] = await liveGrants(KEY_AGENT);
    expect(asSet(agent!.permissions)).toEqual(
      asSet(agentKeyGrantPermissions(NEW).permissions)
    );
    const [last] = await liveGrants(KEY_LAST);
    expect(asSet(last!.permissions)).toEqual(asSet(NEW));
    expect(await revokedCount(KEY_LAST)).toBe(1);
    expect(first).toEqual({ agents: 3, keys: 4 });
  });

  it("an agent's key pinned to a space moves and keeps its space", async () => {
    const [pinned] = await liveGrants(KEY_PINNED);
    expect(asSet(pinned!.permissions)).toEqual(asSet(NEW));
    expect(pinned!.workspace_ids).toEqual([SPACE]);
    expect(await revokedCount(KEY_PINNED)).toBe(1);
  });
});

describe("a person's or an app's key never moves (the new acts would run, not ask)", () => {
  it("a person's own key on an earlier preset keeps exactly what it had", async () => {
    for (const [key, had] of [
      [KEY_PERSON, OLD],
      [KEY_PERSON_LAST, LAST],
    ] as const) {
      expect(await revokedCount(key), key).toBe(0);
      const rows = await liveGrants(key);
      expect(rows).toHaveLength(1);
      expect(asSet(rows[0]!.permissions), key).toEqual(asSet(had));
      // Nothing a later widening added reaches a person's key.
      const later = NEW.filter((p) => !had.includes(p));
      expect(later.length, key).toBeGreaterThan(0);
      for (const act of later)
        expect(rows[0]!.permissions, `${key} ${act}`).not.toContain(act);
    }
    expect(NEW.filter((p) => !LAST.includes(p)).sort()).toEqual([
      "tool.bind_credential",
      "tool.unbind_credential",
    ]);
  });

  it("an app's key on an earlier preset keeps exactly what it had", async () => {
    expect(await revokedCount(KEY_APP)).toBe(0);
    const rows = await liveGrants(KEY_APP);
    expect(asSet(rows[0]!.permissions)).toEqual(asSet(LAST));
    expect(asSet(await capabilitiesOf(APP_AGENT))).toEqual(asSet(LAST));
  });
});

describe("what a person touched never widens", () => {
  it("an agent whose list a person narrowed keeps it", async () => {
    expect(asSet(await capabilitiesOf(AGENT_NARROWED))).toEqual(
      asSet(NARROWED)
    );
  });

  it("a key narrowed by hand and a key with two grants stay as they were", async () => {
    for (const key of [KEY_NARROWED, KEY_TWO]) {
      expect(await revokedCount(key), key).toBe(0);
      for (const row of await liveGrants(key))
        expect(row.permissions, key).not.toContain("entity.*.delete");
    }
  });
});

describe("a key and its agent's capabilities move together or not at all", () => {
  it("an agent with custom capabilities keeps them and keeps its key", async () => {
    expect(WIDENED).not.toContain("share.create");
    expect(asSet(await capabilitiesOf(AGENT_CUSTOM))).toEqual(asSet(WIDENED));
    expect(await revokedCount(KEY_CUSTOM)).toBe(0);
    const rows = await liveGrants(KEY_CUSTOM);
    expect(rows).toHaveLength(1);
    expect(asSet(rows[0]!.permissions)).toEqual(asSet(OLD));
  });
});

describe("an agent the one-limit fold held never moves (decision 5)", () => {
  it("its capabilities and its key keep the earlier preset, though both equal it", async () => {
    expect(asSet(await capabilitiesOf(AGENT_HELD))).toEqual(asSet(OLD));
    expect(await revokedCount(KEY_HELD)).toBe(0);
    const rows = await liveGrants(KEY_HELD);
    expect(rows).toHaveLength(1);
    expect(asSet(rows[0]!.permissions)).toEqual(asSet(OLD));
    // Non-vacuity: the same shape on an agent that is not held moved.
    expect(asSet(await capabilitiesOf(AGENT_DEFAULT))).toEqual(asSet(NEW));
  });
});

describe("a second pass", () => {
  it("moves nothing (a moved row no longer equals the previous preset)", async () => {
    expect(await upgradeUntouchedAiPreset()).toEqual({ agents: 0, keys: 0 });
    expect(await revokedCount(KEY_COMPUTER)).toBe(1);
  });
});
