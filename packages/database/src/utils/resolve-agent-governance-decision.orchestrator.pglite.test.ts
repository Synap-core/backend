/**
 * "My orchestrator may hand work without asking" (founder decision 3,
 * orchestration plan 50e1ee8e W0), through the REAL resolver on PGlite.
 *
 * The person's ONE row per space: principal `class` / `orchestrator`,
 * `principal_owner_id` = the person, scope `workspace`, target the exact
 * action `focus_session.assign_agent`, verdict `auto`. It matches only with
 * the hand-off gate's proof (`orchestratorOf`) that the acting agent is the
 * person's current orchestrator:
 *  - proof + row: the hand-off executes, naming the row;
 *  - no row, no proof, a proof for another agent or another person, another
 *    space, a reassign (`forcePropose`), a removal: it proposes;
 *  - NEVER by `users.agent_type`: Synap AI's agent_type is "orchestrator", so
 *    an agent_type match would cover every write of every Synap AI (gotcha a);
 *  - the computer pass stands in for the proven agent, unless the computer
 *    asks first (gotcha b); the agent's own pass drops the proof the same
 *    way when the orchestrator itself asks first (gotcha c);
 *  - any matching "Never" beats the switch, whatever its specificity (d).
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  draftRuleMatchesWrite,
  resolveAgentGovernanceDecision,
  type OrchestratorProof,
} from "./resolve-agent-governance-decision.js";

let pg: PGlite;
let db: any;

const HUMAN = "11111111-1111-4111-8111-111111111111";
const OTHER_HUMAN = "11111111-1111-4111-8111-999999999999";
/** HUMAN's orchestrator (agent_type "orchestrator", like every Synap AI). */
const ORCH = "22222222-2222-4222-8222-222222222222";
/** Another of HUMAN's agents, never proven. */
const OTHER_AGENT = "22222222-2222-4222-8222-999999999999";
/** An orchestrator that runs on COMPUTER. */
const HOSTED = "22222222-2222-4222-8222-333333333333";
const COMPUTER = "33333333-3333-4333-8333-333333333333";
const WS = "44444444-4444-4444-8444-444444444444";
const OTHER_WS = "44444444-4444-4444-8444-999999999999";
const SESSION = "55555555-5555-4555-8555-555555555555";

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
    CREATE TABLE workspaces (
      id uuid PRIMARY KEY,
      settings jsonb,
      workspace_type text
    );
    CREATE TYPE governance_principal AS ENUM ('agent','any','class');
    CREATE TYPE governance_scope AS ENUM ('workspace','pod');
    CREATE TYPE governance_target AS ENUM ('action','profile','capability','connection');
    CREATE TYPE governance_verdict AS ENUM ('auto','propose','deny');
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
      principal_owner_id text,
      posture text -- 0536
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
      proposal_id uuid,
      ceiling_exempt boolean,
      timestamp timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE focus_sessions (
      id uuid PRIMARY KEY,
      user_id text NOT NULL,
      agent_ids text[] DEFAULT '{}',
      channel_id uuid
    );
    CREATE TABLE entities (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL,
      type text,
      profile_id uuid,
      document_id uuid,
      deleted_at timestamptz
    );
    CREATE TABLE profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text NOT NULL);
    CREATE TABLE proposals (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
  `);
  await pg.exec(`
    INSERT INTO users (id, user_type, agent_metadata, agent_type, host_user_id) VALUES
      ('${HUMAN}', 'human', null, null, null),
      ('${OTHER_HUMAN}', 'human', null, null, null),
      ('${ORCH}', 'agent', '{"writesRequireProposal":false}', 'orchestrator', null),
      ('${OTHER_AGENT}', 'agent', '{"writesRequireProposal":false}', 'orchestrator', null),
      ('${HOSTED}', 'agent', '{"writesRequireProposal":false}', 'claude-code', '${COMPUTER}'),
      ('${COMPUTER}', 'agent', '{"writesRequireProposal":true}', 'machine', null);
    INSERT INTO workspaces (id, settings, workspace_type) VALUES
      ('${WS}', '{}', null), ('${OTHER_WS}', '{}', null);
    INSERT INTO focus_sessions (id, user_id, agent_ids) VALUES
      ('${SESSION}', '${HUMAN}', ARRAY['${ORCH}', '${HOSTED}']);
  `);
  db = drizzle(pg);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

beforeEach(async () => {
  await pg.exec(`DELETE FROM governance_rules`);
  await pg.exec(
    `UPDATE users SET agent_metadata = '{"writesRequireProposal":true}' WHERE id = '${COMPUTER}'`
  );
  // The orchestrators are not set to ask first (their write mode reads
  // "pod-default"); the tests that need it set it themselves.
  await pg.exec(
    `UPDATE users SET agent_metadata = '{"writesRequireProposal":false}' WHERE id IN ('${ORCH}', '${HOSTED}')`
  );
});

/** The person's switch for a space, as `setOrchestratorHandOff` writes it. */
async function orchestratorRow(
  workspaceId = WS,
  ownerId = HUMAN
): Promise<string> {
  const { rows } = await pg.query<{ id: string }>(
    `INSERT INTO governance_rules
       (principal_kind, principal_class, principal_owner_id, scope_kind, workspace_id,
        target_kind, target_pattern, verdict, created_by)
     VALUES ('class', 'orchestrator', $1, 'workspace', $2, 'action',
             'focus_session.assign_agent', 'auto', $3)
     RETURNING id`,
    [ownerId, workspaceId, `user:${ownerId}`]
  );
  return rows[0]!.id;
}

/** The pod default "reversible writes act" (`setReversibleDefault`). */
async function podDefaultOn(): Promise<void> {
  await pg.exec(`
    INSERT INTO governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
    VALUES ('any', 'pod', 'action', '@reversible', 'auto', 'user:${HUMAN}')
  `);
}

const proof = (agentUserId = ORCH, forUserId = HUMAN): OrchestratorProof => ({
  agentUserId,
  forUserId,
});

const decide = (p: {
  agentUserId?: string;
  action?: string;
  subjectType?: string;
  workspaceId?: string;
  orchestratorOf?: OrchestratorProof | null;
  forcePropose?: boolean;
}) =>
  resolveAgentGovernanceDecision({
    db,
    agentUserId: p.agentUserId ?? ORCH,
    userId: HUMAN,
    workspaceId: p.workspaceId ?? WS,
    subjectType: p.subjectType ?? "focus_session",
    action: p.action ?? "assign_agent",
    subjectEntityId: SESSION,
    preferAgentMetadataAutoApproveFor: true,
    ...(p.forcePropose ? { forcePropose: true } : {}),
    ...(p.orchestratorOf ? { orchestratorOf: p.orchestratorOf } : {}),
  });

describe("the orchestrator row: on, with the door's proof", () => {
  it("the current orchestrator's hand-off executes, naming the row", async () => {
    const id = await orchestratorRow();
    expect(await decide({ orchestratorOf: proof() })).toMatchObject({
      decision: "execute",
      governanceRuleId: id,
    });
  });

  it("CONTROL — rule off: the same proven hand-off proposes", async () => {
    expect((await decide({ orchestratorOf: proof() })).decision).toBe(
      "propose"
    );
  });

  it("a revoked row is off", async () => {
    const id = await orchestratorRow();
    await pg.query(
      `UPDATE governance_rules SET revoked_at = now() WHERE id = $1`,
      [id]
    );
    expect((await decide({ orchestratorOf: proof() })).decision).toBe(
      "propose"
    );
  });
});

describe("the orchestrator row: everything else still asks", () => {
  beforeEach(async () => {
    await orchestratorRow();
  });

  it("no proof (a non-orchestrator, or a switched orchestrator): proposes", async () => {
    expect((await decide({})).decision).toBe("propose");
    expect((await decide({ agentUserId: OTHER_AGENT })).decision).toBe(
      "propose"
    );
  });

  it("a proof naming ANOTHER agent than the one acting: proposes", async () => {
    expect(
      (await decide({ agentUserId: OTHER_AGENT, orchestratorOf: proof() }))
        .decision
    ).toBe("propose");
  });

  it("a proof for ANOTHER person (whose row this is not): proposes", async () => {
    expect(
      (await decide({ orchestratorOf: proof(ORCH, OTHER_HUMAN) })).decision
    ).toBe("propose");
  });

  it("another space: proposes", async () => {
    expect(
      (await decide({ workspaceId: OTHER_WS, orchestratorOf: proof() }))
        .decision
    ).toBe("propose");
  });

  it("a reassign (forcePropose) is never auto-granted", async () => {
    expect(
      (await decide({ orchestratorOf: proof(), forcePropose: true })).decision
    ).toBe("propose");
  });

  it("taking an agent off (remove_agent) is not covered, even proven", async () => {
    expect(
      (await decide({ action: "remove_agent", orchestratorOf: proof() }))
        .decision
    ).toBe("propose");
  });

  it("a goal hand-off (track.assign_agent) is not covered, even proven", async () => {
    expect(
      (
        await decide({
          subjectType: "track",
          action: "assign_agent",
          orchestratorOf: proof(),
        })
      ).decision
    ).toBe("propose");
  });
});

describe("gotcha (a): never matched by agent_type", () => {
  it("a broad orchestrator-class row covers no other write of a Synap AI (agent_type 'orchestrator')", async () => {
    // A row no door writes (the generic door's principalClass is an enum of
    // `machine`): even hand-made, it matches nothing by agent_type.
    await pg.exec(`
      INSERT INTO governance_rules (principal_kind, principal_class, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('class', 'orchestrator', 'pod', 'action', '*', 'auto', 'user:${HUMAN}')
    `);
    expect((await decide({ action: "remove_agent" })).decision).toBe("propose");
    expect((await decide({})).decision).toBe("propose");
    // …and with the proof, still only the hand-off itself.
    expect(
      (await decide({ action: "remove_agent", orchestratorOf: proof() }))
        .decision
    ).toBe("propose");
  });

  it("an orchestrator row of another shape than its door writes (pod-wide, or a glob) is never eligible, even proven", async () => {
    await pg.exec(`
      INSERT INTO governance_rules (principal_kind, principal_class, principal_owner_id, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('class', 'orchestrator', '${HUMAN}', 'pod', 'action', 'focus_session.assign_agent', 'auto', 'user:${HUMAN}'),
             ('class', 'orchestrator', '${HUMAN}', 'pod', 'action', '*', 'auto', 'user:${HUMAN}')
    `);
    await pg.query(
      `INSERT INTO governance_rules (principal_kind, principal_class, principal_owner_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
       VALUES ('class', 'orchestrator', $1, 'workspace', $2, 'action', 'focus_session.*', 'auto', $3)`,
      [HUMAN, WS, `user:${HUMAN}`]
    );
    expect((await decide({ orchestratorOf: proof() })).decision).toBe(
      "propose"
    );
  });

  it("CONTROL — a `machine` class row still matches a computer's agent_type", async () => {
    const { rows } = await pg.query<{ id: string }>(
      `INSERT INTO governance_rules (principal_kind, principal_class, scope_kind, target_kind, target_pattern, verdict, created_by)
       VALUES ('class', 'machine', 'pod', 'action', 'focus_session.assign_agent', 'auto', $1)
       RETURNING id`,
      [`user:${HUMAN}`]
    );
    expect(await decide({ agentUserId: COMPUTER })).toMatchObject({
      decision: "execute",
      governanceRuleId: rows[0]!.id,
    });
  });

  it("the retro preview (draftRuleMatchesWrite) never matches the orchestrator class", () => {
    const rule = {
      principalKind: "class" as const,
      principalClass: "orchestrator",
      scopeKind: "workspace" as const,
      workspaceId: WS,
      targetKind: "action" as const,
      targetPattern: "focus_session.assign_agent",
      verdict: "auto" as const,
    };
    const write = {
      subjectType: "focus_session",
      action: "assign_agent",
      agentUserId: ORCH,
      agentClass: "orchestrator",
      workspaceId: WS,
    };
    expect(draftRuleMatchesWrite(rule, write)).toBe(false);
    // CONTROL: the same draft as a `machine` row matches a machine's write.
    expect(
      draftRuleMatchesWrite(
        { ...rule, principalClass: "machine" },
        { ...write, agentClass: "machine" }
      )
    ).toBe(true);
  });
});

describe("gotcha (b): the computer pass", () => {
  beforeEach(async () => {
    await orchestratorRow();
  });

  it("an orchestrator on a computer: the computer stands in for it, pod default on", async () => {
    await podDefaultOn();
    expect(
      (await decide({ agentUserId: HOSTED, orchestratorOf: proof(HOSTED) }))
        .decision
    ).toBe("execute");
  });

  it("the computer set to ask first (posture ask-first): proposes", async () => {
    await podDefaultOn();
    await pg.exec(
      `UPDATE users SET agent_metadata = '{"writesRequireProposal":true,"governancePosture":"ask-first"}' WHERE id = '${COMPUTER}'`
    );
    const r = await decide({
      agentUserId: HOSTED,
      orchestratorOf: proof(HOSTED),
    });
    expect(r.decision).toBe("propose");
  });

  it("pod default off and the computer strict (it reads 'Every change asks you first'): proposes", async () => {
    const r = await decide({
      agentUserId: HOSTED,
      orchestratorOf: proof(HOSTED),
    });
    expect(r.decision).toBe("propose");
  });

  it("pod default off but the computer not strict: the computer stands in", async () => {
    await pg.exec(
      `UPDATE users SET agent_metadata = '{"writesRequireProposal":false}' WHERE id = '${COMPUTER}'`
    );
    expect(
      (await decide({ agentUserId: HOSTED, orchestratorOf: proof(HOSTED) }))
        .decision
    ).toBe("execute");
  });

  it("the computer's own propose rule for the hand-off in this space outranks the row", async () => {
    await podDefaultOn();
    await pg.exec(`
      INSERT INTO governance_rules (principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
      VALUES ('agent', '${COMPUTER}', 'workspace', '${WS}', 'action', 'focus_session.assign_agent', 'propose', 'user:${HUMAN}')
    `);
    expect(
      (await decide({ agentUserId: HOSTED, orchestratorOf: proof(HOSTED) }))
        .decision
    ).toBe("propose");
  });

  it("a pod-wide propose rule of the computer does not: the space's switch is more specific (the shared ranking, space 2 > pod 0)", async () => {
    await podDefaultOn();
    await pg.exec(`
      INSERT INTO governance_rules (principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('agent', '${COMPUTER}', 'pod', 'action', 'focus_session.assign_agent', 'propose', 'user:${HUMAN}')
    `);
    expect(
      (await decide({ agentUserId: HOSTED, orchestratorOf: proof(HOSTED) }))
        .decision
    ).toBe("execute");
  });

  it("an agent on the computer that is NOT the proven one: proposes", async () => {
    await podDefaultOn();
    expect(
      (await decide({ agentUserId: HOSTED, orchestratorOf: proof() })).decision
    ).toBe("propose");
  });
});

describe("gotcha (c): an orchestrator set to ask first", () => {
  beforeEach(async () => {
    await orchestratorRow();
  });

  it("its posture ask-first: the proven hand-off proposes", async () => {
    await pg.exec(
      `UPDATE users SET agent_metadata = '{"writesRequireProposal":false,"governancePosture":"ask-first"}' WHERE id = '${ORCH}'`
    );
    expect((await decide({ orchestratorOf: proof() })).decision).toBe(
      "propose"
    );
  });

  it("strict with the pod default off (it reads 'Every change asks you first'): proposes", async () => {
    await pg.exec(
      `UPDATE users SET agent_metadata = '{"writesRequireProposal":true}' WHERE id = '${ORCH}'`
    );
    expect((await decide({ orchestratorOf: proof() })).decision).toBe(
      "propose"
    );
  });

  it("CONTROL — strict but the pod default on (it reads 'pod-default'): executes", async () => {
    await pg.exec(
      `UPDATE users SET agent_metadata = '{"writesRequireProposal":true}' WHERE id = '${ORCH}'`
    );
    await podDefaultOn();
    expect((await decide({ orchestratorOf: proof() })).decision).toBe(
      "execute"
    );
  });
});

describe("gotcha (d): a Never always beats the switch", () => {
  beforeEach(async () => {
    await orchestratorRow();
  });

  it("the orchestrator's own pod-wide Never for the hand-off: denied, though the switch is more specific", async () => {
    const { rows } = await pg.query<{ id: string }>(
      `INSERT INTO governance_rules (principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
       VALUES ('agent', $1, 'pod', 'action', 'focus_session.assign_agent', 'deny', $2)
       RETURNING id`,
      [ORCH, `user:${HUMAN}`]
    );
    expect(rows).toHaveLength(1);
    expect(await decide({ orchestratorOf: proof() })).toMatchObject({
      decision: "deny",
      reasonCode: "DENIED_BY_RULE",
    });
  });

  it("a space's Never for every agent (`any`): denied, though it ranks below the switch", async () => {
    const { rows } = await pg.query<{ id: string }>(
      `INSERT INTO governance_rules (principal_kind, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
       VALUES ('any', 'workspace', $1, 'action', 'focus_session.assign_agent', 'deny', $2)
       RETURNING id`,
      [WS, `user:${HUMAN}`]
    );
    expect(rows).toHaveLength(1);
    expect(await decide({ orchestratorOf: proof() })).toMatchObject({
      decision: "deny",
      reasonCode: "DENIED_BY_RULE",
    });
  });

  it("CONTROL — a pod-wide propose of the same agent does not: the switch still executes", async () => {
    await pg.exec(`
      INSERT INTO governance_rules (principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('agent', '${ORCH}', 'pod', 'action', 'focus_session.assign_agent', 'propose', 'user:${HUMAN}')
    `);
    expect((await decide({ orchestratorOf: proof() })).decision).toBe(
      "execute"
    );
  });
});
