/**
 * A POSTURE NEVER OUTRANKS A "NEVER" (finding 84e0854d; follow-up to backend
 * #1998's "Known loosening"), on PGlite through the real writer, resolver and
 * boot reconcile:
 *
 *  - migration 0536 stamps the posture marker on the rows the posture writer
 *    already wrote (pod: the agent's marker; space: read off the rows), and
 *    never on a person's rule or a host seed;
 *  - an ask-first agent plus a person's pod-wide "Never" on
 *    `automation.create` is refused (it read "ask" before: the posture's
 *    agent-principal exact-key row outranked the broader deny);
 *  - the same with no deny still asks (the posture still tightens);
 *  - a person's own rules keep today's specificity: a specific `auto`
 *    outranks their broad deny, with or without a posture;
 *  - a space posture is re-applied at boot when its rows fell behind the
 *    posture's definition (it read "Custom" before).
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { DENIED_BY_RULE } from "@synap/governance-policy";
import {
  applyAgentPosture,
  postureRuleSet,
  readAgentGovernance,
  reconcileAgentPostures,
  resolveAgentGovernanceDecision,
  resolveGovernanceRule,
} from "./resolve-agent-governance-decision.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION = readFileSync(
  resolve(HERE, "../../migrations/0536_governance_rules_posture.sql"),
  "utf8"
);

let pg: PGlite;
let db: any;

const HUMAN = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const SALES = "33333333-3333-4333-8333-333333333333";
const OPS = "44444444-4444-4444-8444-444444444444";
const OTHER_AGENT = "55555555-5555-4555-8555-555555555555";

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
    CREATE TABLE proposals (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    CREATE TYPE governance_principal AS ENUM ('agent','any','class');
    CREATE TYPE governance_scope AS ENUM ('workspace','pod');
    CREATE TYPE governance_target AS ENUM ('action','profile','capability','connection');
    CREATE TYPE governance_verdict AS ENUM ('auto','propose','deny');
    -- As before 0536: the posture column comes from the migration.
    CREATE TABLE governance_rules (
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
    CREATE TABLE workspaces (
      id uuid PRIMARY KEY,
      settings jsonb,
      workspace_type text
    );
    CREATE TABLE events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      agent_user_id text,
      is_agent boolean,
      ceiling_exempt boolean,
      proposal_id uuid,
      timestamp timestamptz NOT NULL DEFAULT now()
    );
  `);
  // Adds the column on the empty table; the backfill test runs it again.
  await pg.exec(MIGRATION);
  db = drizzle(pg);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

async function resetData() {
  await pg.exec(`
    DELETE FROM governance_rules;
    DELETE FROM users;
    DELETE FROM workspaces;
    INSERT INTO workspaces (id, settings, workspace_type) VALUES
      ('${SALES}', '{}'::jsonb, 'team'),
      ('${OPS}', '{}'::jsonb, 'team');
    INSERT INTO users (id, user_type) VALUES ('${HUMAN}', 'human');
    INSERT INTO users (id, user_type, agent_metadata) VALUES
      ('${AGENT}', 'agent', '{"agentType":"app","writesRequireProposal":true}'::jsonb),
      ('${OTHER_AGENT}', 'agent', '{"agentType":"app","writesRequireProposal":true}'::jsonb);
    INSERT INTO governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('any', 'pod', 'action', '@reversible', 'auto', 'system:reversible-default');
  `);
}

/** A rule a PERSON wrote in the Rules editor (`user:` author, no marker). */
async function personRule(r: {
  principal: "agent" | "any";
  pattern: string;
  verdict: "auto" | "propose" | "deny";
  workspaceId?: string;
}) {
  await pg.query(
    `INSERT INTO governance_rules
       (principal_kind, agent_user_id, scope_kind, workspace_id, target_kind,
        target_pattern, verdict, created_by)
     VALUES ($1, $2, $3, $4, 'action', $5, $6, $7)`,
    [
      r.principal,
      r.principal === "agent" ? AGENT : null,
      r.workspaceId ? "workspace" : "pod",
      r.workspaceId ?? null,
      r.pattern,
      r.verdict,
      `user:${HUMAN}`,
    ]
  );
}

const match = (subjectType: string, action: string, workspaceId?: string) =>
  resolveGovernanceRule({
    db,
    agentUserId: AGENT,
    workspaceId: workspaceId ?? null,
    subjectType,
    action,
  });

const decide = (subjectType: string, action: string) =>
  resolveAgentGovernanceDecision({
    db,
    agentUserId: AGENT,
    workspaceId: null,
    subjectType,
    action,
    preferAgentMetadataAutoApproveFor: true,
  });

describe("migration 0536 — the posture marker, backfilled", () => {
  it("stamps the posture writer's rows, never a person's rule or a host seed; idempotent", async () => {
    await resetData();
    await pg.exec(`
      UPDATE users SET agent_metadata = agent_metadata || '{"governancePosture":"ask-first"}'::jsonb
        WHERE id = '${AGENT}';
      INSERT INTO governance_rules
        (principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
      VALUES
        -- pod posture rows (the mirror's author, and a system author)
        ('agent', '${AGENT}', 'pod', NULL, 'action', 'automation.create', 'propose', 'system:settings-mirror:${HUMAN}'),
        ('agent', '${AGENT}', 'pod', NULL, 'action', 'entity.update', 'propose', 'system:settings-mirror:${HUMAN}'),
        -- a person's own rule and a host seed: never marked
        ('agent', '${AGENT}', 'pod', NULL, 'action', 'note.archive', 'propose', 'user:${HUMAN}'),
        ('agent', '${AGENT}', 'pod', NULL, 'action', 'note.update', 'propose', 'system:host-seed:x'),
        -- a mirrored allow: not a posture row
        ('agent', '${AGENT}', 'pod', NULL, 'action', 'channel.create', 'auto', 'system:settings-mirror:${HUMAN}'),
        -- an agent with no posture marker: its pod rows stay unmarked
        ('agent', '${OTHER_AGENT}', 'pod', NULL, 'action', 'entity.update', 'propose', 'system:settings-mirror:${HUMAN}'),
        -- a space posture holding a create ⇒ ask-first
        ('agent', '${AGENT}', 'workspace', '${SALES}', 'action', 'entity.create', 'propose', 'system:settings-mirror:${HUMAN}'),
        ('agent', '${AGENT}', 'workspace', '${SALES}', 'action', 'entity.update', 'propose', 'system:settings-mirror:${HUMAN}'),
        -- a space posture with edits only ⇒ create-with-undo
        ('agent', '${AGENT}', 'workspace', '${OPS}', 'action', 'entity.update', 'propose', 'system:settings-mirror:${HUMAN}'),
        ('agent', '${AGENT}', 'workspace', '${OPS}', 'action', 'focus_session.create', 'propose', 'system:settings-mirror:${HUMAN}');
    `);
    await pg.exec(MIGRATION);
    await pg.exec(MIGRATION); // idempotent

    const { rows } = await pg.query<{
      agent_user_id: string;
      workspace_id: string | null;
      target_pattern: string;
      verdict: string;
      posture: string | null;
    }>(
      `SELECT agent_user_id, workspace_id, target_pattern, verdict::text AS verdict, posture
         FROM governance_rules WHERE agent_user_id IS NOT NULL`
    );
    const marker = (agent: string, ws: string | null, pattern: string) =>
      rows.find(
        (r) =>
          r.agent_user_id === agent &&
          r.workspace_id === ws &&
          r.target_pattern === pattern
      )?.posture;
    expect(marker(AGENT, null, "automation.create")).toBe("ask-first");
    expect(marker(AGENT, null, "entity.update")).toBe("ask-first");
    expect(marker(AGENT, null, "note.archive")).toBeNull();
    expect(marker(AGENT, null, "note.update")).toBeNull();
    expect(marker(AGENT, null, "channel.create")).toBeNull();
    expect(marker(OTHER_AGENT, null, "entity.update")).toBeNull();
    expect(marker(AGENT, SALES, "entity.create")).toBe("ask-first");
    expect(marker(AGENT, SALES, "entity.update")).toBe("ask-first");
    expect(marker(AGENT, OPS, "entity.update")).toBe("create-with-undo");
    expect(marker(AGENT, OPS, "focus_session.create")).toBe("create-with-undo");
  });
});

describe("a posture never outranks a person's Never", () => {
  beforeEach(async () => {
    await resetData();
  });

  it("ask-first + a pod-wide deny on automation.create ⇒ refused", async () => {
    await applyAgentPosture({
      db,
      agentUserId: AGENT,
      posture: "ask-first",
      createdBy: HUMAN,
    });
    await personRule({
      principal: "any",
      pattern: "automation.create",
      verdict: "deny",
    });
    expect(await match("automation", "create")).toMatchObject({
      verdict: "deny",
      matchedPattern: "automation.create",
    });
    expect(await decide("automation", "create")).toMatchObject({
      decision: "deny",
      reasonCode: DENIED_BY_RULE,
    });
  });

  it("ask-first + a glob deny (`entity.*`) for everyone ⇒ refused, on a key the posture names", async () => {
    await applyAgentPosture({
      db,
      agentUserId: AGENT,
      posture: "ask-first",
      createdBy: HUMAN,
    });
    // Without the posture, this glob deny ties the `@reversible` pod default
    // and wins the tie: the agent is refused. The posture must not turn it
    // into "ask".
    await personRule({
      principal: "any",
      pattern: "entity.*",
      verdict: "deny",
    });
    expect((await match("entity", "update"))?.verdict).toBe("deny");
    expect((await decide("entity", "update")).decision).toBe("deny");
  });

  it("ask-first with no deny ⇒ still asks (the posture tightens)", async () => {
    await applyAgentPosture({
      db,
      agentUserId: AGENT,
      posture: "ask-first",
      createdBy: HUMAN,
    });
    expect(await match("automation", "create")).toMatchObject({
      verdict: "propose",
      matchedPattern: "automation.create",
    });
    expect((await decide("automation", "create")).decision).toBe("propose");
    // A reversible edit the pod default would run: the posture asks.
    expect((await decide("entity", "update")).decision).toBe("propose");
  });

  it("a person's specific auto still outranks their broad deny, exactly as today", async () => {
    await personRule({ principal: "any", pattern: "*", verdict: "deny" });
    await personRule({
      principal: "agent",
      pattern: "entity.update",
      verdict: "auto",
    });
    expect((await match("entity", "update"))?.verdict).toBe("auto");
    expect((await decide("entity", "update")).decision).toBe("execute");
  });

  it("with a posture, a person's auto inside their broad Never is asked about, not refused", async () => {
    // The person widened `entity.*` inside a pod-wide Never; the posture's
    // `entity.update` row outranks both. Without the posture the auto would
    // decide, so the posture tightens it to "ask" — the deny does not decide.
    await applyAgentPosture({
      db,
      agentUserId: AGENT,
      posture: "ask-first",
      createdBy: HUMAN,
    });
    await personRule({ principal: "any", pattern: "*", verdict: "deny" });
    await personRule({
      principal: "agent",
      pattern: "entity.*",
      verdict: "auto",
    });
    expect((await match("entity", "update"))?.verdict).toBe("propose");
    // A person's space rule naming the write still outranks the posture.
    await personRule({
      principal: "agent",
      pattern: "entity.update",
      verdict: "auto",
      workspaceId: SALES,
    });
    expect((await match("entity", "update", SALES))?.verdict).toBe("auto");
  });

  it("a person's own propose keeps outranking their broader deny (no marker, today's rule)", async () => {
    await personRule({ principal: "any", pattern: "*", verdict: "deny" });
    await personRule({
      principal: "agent",
      pattern: "automation.create",
      verdict: "propose",
    });
    expect((await match("automation", "create"))?.verdict).toBe("propose");
  });

  it("the posture writer stamps its rows; the marker is what ranks, not the author", async () => {
    // A posture applied in a `system:` author's name (`settingsMirrorCreatedBy`
    // keeps it as is): no settings-mirror prefix, still a posture row.
    await applyAgentPosture({
      db,
      agentUserId: AGENT,
      posture: "ask-first",
      createdBy: "system:agent-connect",
    });
    const { rows } = await pg.query<{ posture: string | null; n: number }>(
      `SELECT posture, count(*)::int AS n FROM governance_rules
        WHERE agent_user_id = $1 AND revoked_at IS NULL GROUP BY posture`,
      [AGENT]
    );
    expect(rows).toEqual([
      { posture: "ask-first", n: postureRuleSet("ask-first").length },
    ]);
    await personRule({
      principal: "any",
      pattern: "automation.create",
      verdict: "deny",
    });
    expect((await match("automation", "create"))?.verdict).toBe("deny");
  });
});

describe("space postures are re-applied at boot", () => {
  beforeEach(async () => {
    await resetData();
  });

  const spaceRows = async (workspaceId: string) =>
    (
      await pg.query<{ k: string }>(
        `SELECT verdict::text || ' ' || target_pattern || ' ' || coalesce(posture, '-') AS k
           FROM governance_rules
          WHERE agent_user_id = $1 AND workspace_id = $2 AND revoked_at IS NULL
          ORDER BY 1`,
        [AGENT, workspaceId]
      )
    ).rows.map((r) => r.k);
  const want = (name: "ask-first" | "create-with-undo") =>
    postureRuleSet(name)
      .map((r) => `${r.verdict} ${r.targetPattern} ${name}`)
      .sort();

  it("a space posture whose rows fell behind is re-applied, then left as is", async () => {
    await applyAgentPosture({
      db,
      agentUserId: AGENT,
      posture: "ask-first",
      createdBy: HUMAN,
      scope: { kind: "workspace", workspaceId: SALES },
    });
    // A key added to the posture after it was applied: the stored snapshot
    // lacks it, and the space reads "Custom".
    const dropped = want("ask-first")[0]!.split(" ")[1]!;
    await pg.query(
      `UPDATE governance_rules SET revoked_at = now()
        WHERE agent_user_id = $1 AND workspace_id = $2 AND target_pattern = $3`,
      [AGENT, SALES, dropped]
    );
    expect(
      (await readAgentGovernance({ db, agentUserId: AGENT }))!.spaces
    ).toEqual([{ workspaceId: SALES, posture: null }]);

    const first = await reconcileAgentPostures({ db });
    expect(first.spacesReapplied).toEqual([`${AGENT}:${SALES}`]);
    expect(await spaceRows(SALES)).toEqual(want("ask-first"));
    expect(
      (await readAgentGovernance({ db, agentUserId: AGENT }))!.spaces
    ).toEqual([{ workspaceId: SALES, posture: "ask-first" }]);
    // The author stays the person who applied it.
    const { rows: authors } = await pg.query<{ created_by: string }>(
      `SELECT DISTINCT created_by FROM governance_rules
        WHERE agent_user_id = $1 AND workspace_id = $2 AND revoked_at IS NULL`,
      [AGENT, SALES]
    );
    expect(authors.map((r) => r.created_by)).toEqual([
      `system:settings-mirror:${HUMAN}`,
    ]);

    const second = await reconcileAgentPostures({ db });
    expect(second.spacesReapplied).toEqual([]);
    expect(second.spacesChecked).toBe(1); // non-vacuity
  });

  it("a legacy space posture, backfilled by 0536, is brought to today's rows", async () => {
    // Rows as an older ask-first wrote them, before the marker existed.
    await pg.query(
      `INSERT INTO governance_rules
         (principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
       VALUES ('agent', $1, 'workspace', $2, 'action', 'entity.create', 'propose', $3),
              ('agent', $1, 'workspace', $2, 'action', 'entity.update', 'propose', $3)`,
      [AGENT, OPS, `system:settings-mirror:${HUMAN}`]
    );
    await pg.query(`UPDATE governance_rules SET posture = NULL`);
    await pg.exec(MIGRATION);
    const result = await reconcileAgentPostures({ db });
    expect(result.spacesReapplied).toEqual([`${AGENT}:${OPS}`]);
    expect(await spaceRows(OPS)).toEqual(want("ask-first"));
  });

  it("a space whose owned rows include one the posture did not write is left alone", async () => {
    await applyAgentPosture({
      db,
      agentUserId: AGENT,
      posture: "create-with-undo",
      createdBy: HUMAN,
      scope: { kind: "workspace", workspaceId: SALES },
    });
    // A mirrored allow-list entry in that space (no marker).
    await pg.query(
      `INSERT INTO governance_rules
         (principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
       VALUES ('agent', $1, 'workspace', $2, 'action', 'channel.create', 'auto', $3)`,
      [AGENT, SALES, `system:settings-mirror:${HUMAN}`]
    );
    const result = await reconcileAgentPostures({ db });
    expect(result.spacesLeftAlone).toEqual([`${AGENT}:${SALES}`]);
    expect(result.spacesReapplied).toEqual([]);
    expect(await spaceRows(SALES)).toContain("auto channel.create -");
  });
});
