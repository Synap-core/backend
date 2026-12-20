/**
 * One limit per AI (founder decision 5, 19 Dec 2026): the governance gate's
 * rung 1 reads the agent's KEY GRANT, not `agent_metadata.capabilities`, once
 * the pod is folded (`foldAgentLimitsIntoGrants`, the one-shot migration).
 *
 * Real `resolveAgentGovernanceDecision` and the real fold on PGlite, minimal
 * DDL for the tables they read. Rows, each ruling out a wrong outcome:
 *  - before the fold every agent reads its capabilities (rules out a deploy
 *    that widens anyone before the fold has judged them);
 *  - the fold changes NO agent's decision on any write of the matrix where it
 *    would widen, and none at all for an agent on the AI preset (rules out a
 *    migration that widens or cuts the common case);
 *  - an agent whose key a person narrowed is held to the key after the fold,
 *    and a key widened after the fold widens it (rules out rung 1 still
 *    reading capabilities: the discriminating rows);
 *  - an agent whose key reaches a write its capabilities refuse stays on its
 *    capabilities (rules out the fold widening it);
 *  - a revoked key is never read (rules out a revoked `*` widening it);
 *  - a keyless agent keeps its capabilities (rules out "no key = nothing" or
 *    "no key = everything");
 *  - the computer pass reads the computer's grant (rules out a hosted agent
 *    out-reaching its computer through a stale capability list).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
} from "@synap-core/types/grants";
import { resolveAgentGovernanceDecision } from "./resolve-agent-governance-decision.js";
import {
  foldAgentLimitsIntoGrants,
  grantWithinCapabilities,
  readAgentLimitFold,
  releaseAgentLimitHold,
} from "./agent-limit.js";

let pg: PGlite;

let db: any;

const HUMAN = "11111111-1111-4111-8111-111111111111";
/** Its person narrowed its key: no document.update, which its list still has. */
const NARROWED = "22222222-2222-4222-8222-222222222222";
/** Its key reaches document.update, which its list refuses (a Keys-page widening). */
const WIDE_KEY = "33333333-3333-4333-8333-333333333333";
/** The form actor: no key at all. */
const KEYLESS = "44444444-4444-4444-8444-444444444444";
/** A new AI on the preset: list and key minted from the same copy. */
const PRESET = "55555555-5555-4555-8555-555555555555";
/** A computer whose key does not reach document.update, its list does. */
const COMPUTER = "66666666-6666-4666-8666-666666666666";
/** Hosted on COMPUTER; its own list and key both reach document.update. */
const HOSTED = "77777777-7777-4777-8777-777777777777";

const LIST = ["entity.*.create", "document.update"];
const READS_AND_CREATE = ["entity.*.read", "entity.*.create"];

let keySeq = 0;
async function key(
  userId: string,
  permissions: readonly string[],
  opts: { revoked?: boolean } = {}
): Promise<string> {
  keySeq += 1;
  const id = `00000000-0000-4000-8000-${String(keySeq).padStart(12, "0")}`;
  await pg.query(
    `INSERT INTO api_keys (id, user_id, is_active, revoked_at) VALUES ($1, $2, true, $3)`,
    [id, userId, opts.revoked ? new Date() : null]
  );
  await grant(id, permissions);
  return id;
}

async function grant(apiKeyId: string, permissions: readonly string[]) {
  await pg.query(
    `INSERT INTO grants (api_key_id, permissions) VALUES ($1, $2)`,
    [apiKeyId, [...permissions]]
  );
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TABLE users (
      id text PRIMARY KEY,
      user_type text NOT NULL DEFAULT 'human',
      agent_metadata jsonb,
      agent_type text,
      host_user_id text
    );
    CREATE TABLE entities (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL,
      type text,
      profile_id uuid,
      document_id uuid,
      deleted_at timestamptz
    );
    CREATE TABLE profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug text NOT NULL
    );
    CREATE TYPE governance_principal AS ENUM ('agent','any','class');
    CREATE TYPE governance_scope AS ENUM ('workspace','pod');
    CREATE TYPE governance_target AS ENUM ('action','profile','capability','connection');
    CREATE TYPE governance_verdict AS ENUM ('auto','propose','deny');
    CREATE TABLE governance_rules (
      posture text,
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      principal_kind governance_principal NOT NULL,
      agent_user_id text,
      principal_class text,
      scope_kind governance_scope NOT NULL,
      workspace_id uuid,
      target_kind governance_target NOT NULL,
      target_pattern text NOT NULL,
      target_profile text,
      verdict governance_verdict NOT NULL,
      source_proposal_id uuid,
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz,
      expires_at timestamptz,
      revoked_reason text,
      target_subject_id uuid,
      target_subject_version integer,
      principal_owner_id text
    );
    CREATE TABLE governance_ceilings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      principal_kind text NOT NULL,
      agent_user_id text,
      principal_class text,
      scope_kind text NOT NULL,
      workspace_id uuid,
      axis text NOT NULL,
      limit_value integer NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz,
      expires_at timestamptz,
      subject_type text,
      subject_id text
    );
    CREATE TABLE events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      agent_user_id text,
      is_agent boolean,
      ceiling_exempt boolean,
      proposal_id uuid,
      timestamp timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE api_keys (
      id uuid PRIMARY KEY,
      user_id text NOT NULL,
      is_active boolean NOT NULL DEFAULT true,
      revoked_at timestamptz,
      expires_at timestamptz
    );
    CREATE TABLE grants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      api_key_id uuid NOT NULL,
      permissions text[] NOT NULL,
      revoked_at timestamptz,
      expires_at timestamptz
    );
    CREATE TABLE pod_settings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      settings jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO pod_settings (settings) VALUES ('{"other":true}');
  `);
  const caps = (list: readonly string[]) =>
    JSON.stringify({ capabilities: list });
  await pg.query(
    `INSERT INTO users (id, user_type, agent_metadata, host_user_id) VALUES
      ($1, 'human', null, null),
      ($2, 'agent', $8, null),
      ($3, 'agent', $9, null),
      ($4, 'agent', $9, null),
      ($5, 'agent', $10, null),
      ($6, 'agent', $8, null),
      ($7, 'agent', $8, $6)`,
    [
      HUMAN,
      NARROWED,
      WIDE_KEY,
      KEYLESS,
      PRESET,
      COMPUTER,
      HOSTED,
      caps(LIST),
      caps(["entity.create"]),
      caps(aiDefaultCapabilities()),
    ]
  );
  await key(NARROWED, READS_AND_CREATE);
  // A revoked full key: never read, by the fold or by the gate.
  await key(NARROWED, ["*"], { revoked: true });
  await key(WIDE_KEY, ["entity.*.read", "entity.create", "document.update"]);
  await key(
    PRESET,
    agentKeyGrantPermissions(aiDefaultCapabilities()).permissions
  );
  await key(COMPUTER, READS_AND_CREATE);
  await key(HOSTED, ["entity.*.read", ...LIST]);
  db = drizzle(pg);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

const decide = async (
  agentUserId: string,
  subjectType: string,
  action: string
) =>
  (
    await resolveAgentGovernanceDecision({
      db,
      agentUserId,
      workspaceId: null,
      subjectType,
      action,
      ...(subjectType === "entity" ? { subjectProfileSlug: "task" } : {}),
      preferAgentMetadataAutoApproveFor: true,
    })
  ).decision;

const AGENTS = [NARROWED, WIDE_KEY, KEYLESS, PRESET, COMPUTER, HOSTED];
/** Writes across subjects, gate verbs and admin acts. */
const WRITES: ReadonlyArray<[string, string]> = [
  ["entity", "create"],
  ["entity", "update"],
  ["entity", "delete"],
  ["entity", "archive"],
  ["document", "create"],
  ["document", "update"],
  ["view", "create"],
  ["relation", "create"],
  ["proposal", "approve"],
  ["proposal", "reject"],
  ["playbook", "run"],
  ["share", "create"],
  ["agent", "updateCapabilities"],
  ["api_key", "create"],
];

async function matrix(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const a of AGENTS)
    for (const [s, act] of WRITES)
      out.set(`${a} ${s}.${act}`, await decide(a, s, act));
  return out;
}

describe("one limit per AI — rung 1 reads the key grant", () => {
  let before: Map<string, string>;

  it("before the fold, every agent is judged on its capabilities", async () => {
    expect(await readAgentLimitFold(db)).toBeNull();
    before = await matrix();
    // The discriminating rows: the list allows it, the key does not (and the
    // reverse) — rung 1 here is the LIST.
    expect(before.get(`${NARROWED} document.update`)).not.toBe("deny");
    expect(before.get(`${WIDE_KEY} document.update`)).toBe("deny");
    expect(before.get(`${HOSTED} document.update`)).not.toBe("deny");
    expect(before.get(`${KEYLESS} entity.create`)).not.toBe("deny");
    expect(before.get(`${KEYLESS} document.update`)).toBe("deny");
  });

  it("the fold holds the agent whose key would widen it, folds the rest, and writes no key and no list", async () => {
    const usersBefore = (
      await pg.query(`SELECT id, agent_metadata FROM users ORDER BY id`)
    ).rows;
    const grantsBefore = (await pg.query(`SELECT * FROM grants ORDER BY id`))
      .rows;
    const fold = await foldAgentLimitsIntoGrants(db);
    expect(fold.heldByCapabilities).toEqual([WIDE_KEY]);
    // NARROWED, PRESET, COMPUTER, HOSTED (KEYLESS has no key to fold into).
    expect(fold.folded).toBe(4);
    expect(
      (await pg.query(`SELECT id, agent_metadata FROM users ORDER BY id`)).rows
    ).toEqual(usersBefore);
    expect((await pg.query(`SELECT * FROM grants ORDER BY id`)).rows).toEqual(
      grantsBefore
    );
    // Stamped once, merged into the row it found, never re-run.
    const settings = (
      await pg.query<{ settings: Record<string, unknown> }>(
        `SELECT settings FROM pod_settings`
      )
    ).rows;
    expect(settings).toHaveLength(1);
    expect(settings[0]!.settings.other).toBe(true);
    expect(await readAgentLimitFold(db)).toMatchObject({
      heldByCapabilities: [WIDE_KEY],
    });
    expect((await foldAgentLimitsIntoGrants(db)).skipped).toBe(
      "already-folded"
    );
  });

  it("the fold widens nobody, and changes nothing for an agent on the AI preset", async () => {
    const after = await matrix();
    for (const [row, was] of before) {
      if (was === "deny") expect([row, after.get(row)]).toEqual([row, "deny"]);
    }
    for (const [s, act] of WRITES) {
      const row = `${PRESET} ${s}.${act}`;
      expect([row, after.get(row)]).toEqual([row, before.get(row)]);
    }
  });

  it("the narrowed agent is held to its key: what the key lacks is refused, what it holds is not", async () => {
    expect(await decide(NARROWED, "document", "update")).toBe("deny");
    expect(await decide(NARROWED, "entity", "create")).not.toBe("deny");
  });

  it("widening its key widens it — the grant is its one limit, the list is not read", async () => {
    const [{ id }] = (
      await pg.query<{ id: string }>(
        `SELECT id FROM api_keys WHERE user_id = $1 AND revoked_at IS NULL`,
        [NARROWED]
      )
    ).rows as [{ id: string }];
    await grant(id, ["document.update"]);
    expect(await decide(NARROWED, "document", "update")).not.toBe("deny");
    // Its list was never touched, and it never allowed document.delete.
    expect(await decide(NARROWED, "document", "delete")).toBe("deny");
  });

  it("the agent held by its capabilities is not widened by its key", async () => {
    expect(await decide(WIDE_KEY, "document", "update")).toBe("deny");
    expect(await decide(WIDE_KEY, "entity", "create")).not.toBe("deny");
  });

  it("a keyless agent keeps its capabilities", async () => {
    expect(await decide(KEYLESS, "entity", "create")).not.toBe("deny");
    expect(await decide(KEYLESS, "document", "update")).toBe("deny");
  });

  it("the computer pass reads the computer's grant: a hosted agent never out-reaches its computer", async () => {
    expect(await decide(HOSTED, "document", "update")).toBe("deny");
    expect(await decide(HOSTED, "entity", "create")).not.toBe("deny");
  });
});

describe("releasing a hold (a person set the AI's access)", () => {
  it("only that AI leaves the list, and its key grant becomes its limit", async () => {
    expect(await releaseAgentLimitHold(db, NARROWED)).toBe(false);
    expect(await releaseAgentLimitHold(db, WIDE_KEY)).toBe(true);
    expect((await readAgentLimitFold(db))?.heldByCapabilities).toEqual([]);
    // Its key holds document.update: now read, as the person's write said.
    expect(await decide(WIDE_KEY, "document", "update")).not.toBe("deny");
    expect(await decide(WIDE_KEY, "document", "delete")).toBe("deny");
    expect(await releaseAgentLimitHold(db, WIDE_KEY)).toBe(false);
  });
});

describe("grantWithinCapabilities — the fold's one decision", () => {
  it("reads never hold an agent; a write the list lacks does; a full list holds nobody", () => {
    expect(
      grantWithinCapabilities(
        ["health.read", "entity.*.read"],
        ["entity.create"]
      )
    ).toBe(true);
    expect(
      grantWithinCapabilities(["document.update"], ["entity.*.create"])
    ).toBe(false);
    expect(grantWithinCapabilities(["*"], ["entity.*.create"])).toBe(false);
    expect(grantWithinCapabilities(["*"], [])).toBe(true);
    expect(grantWithinCapabilities(["*"], ["*.*"])).toBe(true);
    // A pattern on every action holds unless the list has every write of it.
    expect(grantWithinCapabilities(["document"], ["document.create"])).toBe(
      false
    );
    expect(
      grantWithinCapabilities(
        ["document"],
        ["document.create", "document.update", "document.delete"]
      )
    ).toBe(true);
    // A gate verb must be named.
    expect(
      grantWithinCapabilities(["proposal.approve"], ["proposal.reject"])
    ).toBe(false);
    // The preset's key holds nothing its list refuses.
    expect(
      grantWithinCapabilities(
        agentKeyGrantPermissions(aiDefaultCapabilities()).permissions,
        aiDefaultCapabilities()
      )
    ).toBe(true);
  });
});

/**
 * An agent the fold could not judge (no granted key then) is judged at its
 * FIRST live granted key, by the same decision, wherever that key came from
 * (review of #2226: the managed-pod Synap AI backfill and an invite mint
 * keys after the fold). Rules out a key minted later widening an agent whose
 * list a person narrowed.
 */
describe("an agent the fold did not judge is judged at its first live granted key", () => {
  /** What the Synap AI default reach mints (`SYNAP_AI_DEFAULT_PERMISSIONS`). */
  const DEFAULT_REACH = [
    "entity.*.read",
    "entity.*.create",
    "entity.*.update",
    "document.read",
    "document.create",
    "document.update",
  ];
  const NEWCOMER = "88888888-8888-4888-8888-888888888888";
  const stamp = async () => (await readAgentLimitFold(db))!;

  it("keyless at the fold, then a key wider than its list: held to its list and listed for review, never widened", async () => {
    // KEYLESS's list: entity.create only. Its first key reaches documents.
    expect(await decide(KEYLESS, "document", "update")).toBe("deny");
    await key(KEYLESS, DEFAULT_REACH);
    expect(await decide(KEYLESS, "document", "update")).toBe("deny");
    expect(await decide(KEYLESS, "entity", "update")).toBe("deny");
    expect(await decide(KEYLESS, "entity", "create")).not.toBe("deny");
    expect((await stamp()).heldByCapabilities).toContain(KEYLESS);
    expect((await stamp()).judged).not.toContain(KEYLESS);
  });

  it("an agent made after the fold, its key within its list: judged on its key, and a later widening of that key is read", async () => {
    await pg.query(
      `INSERT INTO users (id, user_type, agent_metadata) VALUES ($1, 'agent', $2)`,
      [NEWCOMER, JSON.stringify({ capabilities: LIST })]
    );
    const k = await key(NEWCOMER, READS_AND_CREATE);
    // Its key is narrower than its list: the key is what rung 1 reads.
    expect(await decide(NEWCOMER, "document", "update")).toBe("deny");
    expect(await decide(NEWCOMER, "entity", "create")).not.toBe("deny");
    expect((await stamp()).judged).toContain(NEWCOMER);
    expect((await stamp()).heldByCapabilities).not.toContain(NEWCOMER);
    await grant(k, ["document.update"]);
    expect(await decide(NEWCOMER, "document", "update")).not.toBe("deny");
  });

  it("a judged agent left with no live granted key is judged again at its next key", async () => {
    await pg.query(
      `UPDATE api_keys SET revoked_at = now() WHERE user_id = $1`,
      [NEWCOMER]
    );
    // No key: its list, and it leaves `judged`.
    expect(await decide(NEWCOMER, "document", "update")).not.toBe("deny");
    expect((await stamp()).judged).not.toContain(NEWCOMER);
    // A new key that reaches an update its list refuses: held, not widened.
    await key(NEWCOMER, [
      "entity.*.read",
      "entity.*.update",
      "document.update",
    ]);
    expect(await decide(NEWCOMER, "entity", "update")).toBe("deny");
    expect((await stamp()).heldByCapabilities).toContain(NEWCOMER);
  });

  it("a person setting its access releases it: its key grant is its limit, judged", async () => {
    expect(await releaseAgentLimitHold(db, NEWCOMER)).toBe(true);
    expect((await stamp()).heldByCapabilities).not.toContain(NEWCOMER);
    expect((await stamp()).judged).toContain(NEWCOMER);
    expect(await decide(NEWCOMER, "entity", "update")).not.toBe("deny");
    // The other held agent stays held; the pod's other settings are kept.
    expect((await stamp()).heldByCapabilities).toContain(KEYLESS);
    const [row] = (
      await pg.query<{ settings: Record<string, unknown> }>(
        `SELECT settings FROM pod_settings`
      )
    ).rows;
    expect(row!.settings.other).toBe(true);
  });
});
