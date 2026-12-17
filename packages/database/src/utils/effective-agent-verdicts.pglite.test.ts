/**
 * The effective view (`resolveEffectiveAgentVerdicts`, what `synap_governance`
 * lists) agrees with the dry run (`dryRunAgentGovernanceDecision`, the full
 * resolver and engine) on EVERY key it judges, on real Postgres.
 *
 * The key set is DERIVED: every gate door (`GATE_WRITE_DOORS`) and every entry
 * of `DEFAULT_AUTO_APPROVE` (a glob through a probe action), so a new door joins by
 * existing. Each fixture is a pod state where the view this replaced ("DEFAULT
 * ∪ auto rule patterns − exact propose patterns") and the engine DISAGREE, and
 * each names the key that rules the old view out:
 *   - a floored key a rule says `auto` for (`profile.create`, rung 2.08);
 *   - a broad `propose` glob outranked by an exact `auto` in the space
 *     (`entity.*` vs `entity.create`), so `entity.update` asks;
 *   - the `@reversible` pod default (a class, never a literal key);
 *   - a bare `*` rule (the catch-all) and `*.*` (which matches nothing);
 *   - a person's "Never" (`deny`);
 *   - an agent whose writes require a proposal (rung 5);
 *   - an agent's own rule, and its computer (the host step);
 *   - the agent's own space (rung 3) and a pod floor switch (2.09 yields).
 *
 * Sameness is not correctness (rules/guards-and-tests): each fixture also
 * asserts its discriminating key's verdict outright.
 *
 * NOT covered, by construction (the view says so in `lens.excludes`): the
 * daily write ceiling, kind- or object-narrowed rules, an untrusted channel.
 * No fixture here sets any of them.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  DEFAULT_AUTO_APPROVE,
  GATE_WRITE_DOORS,
  REVERSIBLE_EVENT_KEYS,
  isAutoApproved,
} from "@synap/governance-policy";
import {
  dryRunAgentGovernanceDecision,
  resolveEffectiveAgentVerdicts,
} from "./resolve-agent-governance-decision.js";
import { setPodClassDefault } from "./reversible-default.js";

const HUMAN = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const HOST = "44444444-4444-4444-8444-444444444444";
const WS = "55555555-5555-4555-8555-555555555555";

// A default glob is judged as the view judges it: through one action of its
// subject that no rule names (`getEffectiveGovernance`'s probe).
const KEYS = [
  ...Object.keys(GATE_WRITE_DOORS).map((door) => door.replace("/", ".")),
  ...DEFAULT_AUTO_APPROVE.map((p) =>
    p.endsWith(".*") ? `${p.slice(0, -2)}.__any_action__` : p
  ),
];

let pg: PGlite;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- drizzle over PGlite
let db: any;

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
    CREATE TABLE entities (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL,
      document_id uuid,
      deleted_at timestamptz
    );
    CREATE TABLE governance_rules (
      posture text, -- 0536
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      principal_kind text NOT NULL,
      agent_user_id text,
      principal_class text,
      scope_kind text NOT NULL,
      workspace_id uuid,
      target_kind text NOT NULL,
      target_pattern text NOT NULL,
      target_profile text,
      verdict text NOT NULL,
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
  `);
  db = drizzle(pg);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

beforeEach(async () => {
  await pg.exec(`
    DELETE FROM governance_rules;
    DELETE FROM users;
    DELETE FROM workspaces;
    INSERT INTO users (id, user_type) VALUES ('${HUMAN}', 'human');
    INSERT INTO users (id, user_type, agent_metadata) VALUES ('${AGENT}', 'agent', '{}');
    INSERT INTO workspaces (id, settings, workspace_type) VALUES ('${WS}', '{}', 'default');
  `);
});

async function rule(o: {
  pattern: string;
  verdict: "auto" | "propose" | "deny";
  agent?: string;
  scope?: "pod" | "workspace";
}) {
  await pg.exec(`
    INSERT INTO governance_rules (principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
    VALUES (
      '${o.agent ? "agent" : "any"}',
      ${o.agent ? `'${o.agent}'` : "NULL"},
      '${o.scope ?? "pod"}',
      ${o.scope === "workspace" ? `'${WS}'` : "NULL"},
      'action', '${o.pattern}', '${o.verdict}', 'user:${HUMAN}'
    );
  `);
}

/**
 * The view's verdicts and the dry run's, key by key, for one lens. Returns the
 * view's map so a fixture can assert its discriminating key outright.
 */
async function agreeing(agentUserId: string | null) {
  const { verdicts } = await resolveEffectiveAgentVerdicts({
    db,
    workspaceId: WS,
    agentUserId,
    eventKeys: () => KEYS,
  });
  expect(verdicts.size).toBe(new Set(KEYS).size);
  if (agentUserId) {
    const mismatches: string[] = [];
    for (const key of KEYS) {
      const dry = await dryRunAgentGovernanceDecision({
        db,
        agentUserId,
        workspaceId: WS,
        action: key,
        door: "chat",
      });
      if (dry.outcome !== verdicts.get(key)) {
        mismatches.push(
          `${key}: view ${verdicts.get(key)}, dry run ${dry.outcome}`
        );
      }
    }
    expect(mismatches).toEqual([]);
  }
  return verdicts;
}

describe("effective view ↔ dry run", () => {
  it("non-vacuity: the derived key set is the size of the gate, and holds both answers", async () => {
    expect(new Set(KEYS).size).toBeGreaterThan(100);
    const verdicts = await agreeing(AGENT);
    const values = new Set(verdicts.values());
    expect(values).toContain("auto");
    expect(values).toContain("propose");
  });

  it("a floored key stays a proposal under an `auto` rule (2.08)", async () => {
    await rule({ pattern: "profile.create", verdict: "auto" });
    const verdicts = await agreeing(AGENT);
    expect(verdicts.get("profile.create")).toBe("propose");
    expect(verdicts.get("entity.delete")).toBe("propose");
  });

  it("ranking and globs: an exact `auto` in the space beats a pod `propose` glob", async () => {
    await rule({ pattern: "entity.*", verdict: "propose" });
    await rule({
      pattern: "entity.create",
      verdict: "auto",
      scope: "workspace",
    });
    const verdicts = await agreeing(AGENT);
    expect(verdicts.get("entity.create")).toBe("auto");
    expect(verdicts.get("entity.update")).toBe("propose");
  });

  it("the `@reversible` default is judged per key, never listed as a class", async () => {
    // A reversible write the default list does not hold: only the class row
    // makes it act.
    const key = REVERSIBLE_EVENT_KEYS.find((k) => !isAutoApproved(k))!;
    expect(key).toBeDefined();
    expect((await agreeing(AGENT)).get(key)).toBe("propose");
    await rule({ pattern: "@reversible", verdict: "auto" });
    const verdicts = await agreeing(AGENT);
    expect(verdicts.get(key)).toBe("auto");
    expect([...verdicts.keys()]).not.toContain("@reversible");
    // The every-agent lens is an attributed agent's: the class applies.
    const every = await agreeing(null);
    expect([...every.entries()].filter(([, v]) => v === "auto").length).toBe(
      [...verdicts.entries()].filter(([, v]) => v === "auto").length
    );
  });

  it("a bare `*` rule is the catch-all; `*.*` matches nothing (the gate's matcher)", async () => {
    await rule({ pattern: "*", verdict: "auto" });
    let verdicts = await agreeing(AGENT);
    expect(verdicts.get("property_def.create")).toBe("auto");
    expect(verdicts.get("profile.create")).toBe("propose");
    await pg.exec(`DELETE FROM governance_rules;`);
    await rule({ pattern: "*.*", verdict: "auto" });
    verdicts = await agreeing(AGENT);
    expect(verdicts.get("property_def.create")).toBe("propose");
  });

  it("a person's Never is a deny", async () => {
    await rule({ pattern: "document.create", verdict: "deny" });
    const verdicts = await agreeing(AGENT);
    expect(verdicts.get("document.create")).toBe("deny");
  });

  it("rung 5: an agent whose writes require a proposal executes only reads", async () => {
    await pg.exec(
      `UPDATE users SET agent_metadata = '{"writesRequireProposal": true}' WHERE id = '${AGENT}';`
    );
    const verdicts = await agreeing(AGENT);
    expect(verdicts.get("entity.create")).toBe("propose");
    expect(verdicts.get("entity.read")).toBe("auto");
    // The every-agent lens does not carry one agent's flag.
    expect((await agreeing(null)).get("entity.create")).toBe("auto");
  });

  it("the agent's own rule counts in its lens only", async () => {
    await rule({ pattern: "entity.create", verdict: "propose", agent: AGENT });
    expect((await agreeing(AGENT)).get("entity.create")).toBe("propose");
    expect((await agreeing(null)).get("entity.create")).toBe("auto");
  });

  it("the host step: a stricter computer makes the agent ask", async () => {
    await pg.exec(`
      INSERT INTO users (id, user_type, agent_metadata) VALUES ('${HOST}', 'agent', '{"writesRequireProposal": true}');
      UPDATE users SET host_user_id = '${HOST}' WHERE id = '${AGENT}';
    `);
    const verdicts = await agreeing(AGENT);
    expect(verdicts.get("entity.create")).toBe("propose");
  });

  it("the agent's own space executes its non-destructive writes (rung 3)", async () => {
    await pg.exec(
      `UPDATE workspaces SET workspace_type = 'agent', settings = '{"linkedAgentId": "${AGENT}"}' WHERE id = '${WS}';`
    );
    const verdicts = await agreeing(AGENT);
    // Not on the default list, not floored: only ownership executes it.
    expect(verdicts.get("property_def.create")).toBe("auto");
    expect(verdicts.get("entity.delete")).toBe("propose");
  });

  it("a pod floor switch lets a rule decide a structure write (2.09)", async () => {
    await rule({ pattern: "automation.create", verdict: "auto" });
    expect((await agreeing(AGENT)).get("automation.create")).toBe("propose");
    await setPodClassDefault(db, {
      pattern: "@agent-builds-structure",
      enabled: true,
      userId: HUMAN,
    });
    expect((await agreeing(AGENT)).get("automation.create")).toBe("auto");
  });
});

describe("the person's orchestrator switch: the view and the dry run show what the gate does", () => {
  const KEY = "focus_session.assign_agent";
  const proof = { agentUserId: AGENT, forUserId: HUMAN };

  beforeEach(async () => {
    await pg.exec(`
      INSERT INTO governance_rules (principal_kind, principal_class, principal_owner_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
      VALUES ('class', 'orchestrator', '${HUMAN}', 'workspace', '${WS}', 'action', '${KEY}', 'auto', 'user:${HUMAN}');
    `);
  });

  const view = async (withProof: boolean) =>
    (
      await resolveEffectiveAgentVerdicts({
        db,
        workspaceId: WS,
        agentUserId: AGENT,
        eventKeys: () => [KEY],
        ...(withProof ? { orchestratorOf: proof } : {}),
      })
    ).verdicts.get(KEY);
  const dry = async (withProof: boolean) =>
    (
      await dryRunAgentGovernanceDecision({
        db,
        userId: HUMAN,
        agentUserId: AGENT,
        workspaceId: WS,
        action: KEY,
        door: "chat",
        ...(withProof ? { orchestratorOf: proof } : {}),
      })
    ).outcome;

  it("the proven orchestrator: the hand-off reads auto in both", async () => {
    expect(await view(true)).toBe("auto");
    expect(await dry(true)).toBe("auto");
  });

  it("CONTROL — no proof: both still read propose", async () => {
    expect(await view(false)).toBe("propose");
    expect(await dry(false)).toBe("propose");
  });
});
