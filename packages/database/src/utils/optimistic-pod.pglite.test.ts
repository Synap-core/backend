/**
 * THE POD'S GOVERNANCE MODE (founder, 17 Dec 2026), on real Postgres: the
 * REAL seed migrations (0451, 0536, 0540), the REAL boot seed
 * (`ensurePodGovernanceDefault`, from the ONE default in code), the REAL
 * mode writer (`setPodGovernanceMode`), and the REAL resolver + engine
 * (`resolveAgentGovernanceDecision`): what is asserted is the decision a
 * door gets.
 *
 * Rows where a naive reading disagrees:
 *   - a NEW pod (no person when its migrations run) starts optimistic; an
 *     EXISTING pod (a person already there) keeps today's mode, though both
 *     ran the same migration and the same boot seed;
 *   - a soft delete applies, a hard delete asks (both rung 2.5 verbs);
 *   - an automation EDIT and a cell, which no switch yielded before, apply;
 *   - a send outside asks though the class row is `auto`;
 *   - a person's broad Never (`*`, score 0) refuses though the class row is
 *     more specific (score 1): a default never outranks a Never;
 *   - an ask-first agent still asks on an optimistic pod;
 *   - a new agent's starting posture follows the pod.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  applyAgentPosture,
  reconcileAgentPostures,
  resolveAgentGovernanceDecision,
} from "./resolve-agent-governance-decision.js";
import {
  DEFAULT_POD_GOVERNANCE_MODE,
  ensurePodGovernanceDefault,
  newAgentPostureForPod,
  readPodGovernanceMode,
  setPodGovernanceMode,
} from "./reversible-default.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (name: string) =>
  readFileSync(resolve(HERE, `../../migrations/${name}`), "utf8");
const M0451 = migration("0451_governance_floor_switches.sql");
const M0536 = migration("0536_governance_rules_posture.sql");
const M0540 = migration("0540_governance_optimistic_new_pod.sql");

const HUMAN = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const CAREFUL_AGENT = "33333333-3333-4333-8333-333333333333";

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
    CREATE TABLE config_settings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      capability_id uuid,
      scope_kind text NOT NULL,
      scope_ref text,
      key text NOT NULL,
      value jsonb NOT NULL,
      shape jsonb,
      workspace_id uuid,
      source text NOT NULL DEFAULT 'user',
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz,
      version integer NOT NULL DEFAULT 1,
      supersedes_id uuid
    );
  `);
  await pg.exec(M0536);
  db = drizzle(pg);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

const AGENTS_SQL = `
  INSERT INTO users (id, user_type, agent_metadata) VALUES
    ('${AGENT}', 'agent', '{}'::jsonb),
    ('${CAREFUL_AGENT}', 'agent', '{}'::jsonb);
`;

/**
 * A pod as its migrations and first boot leave it. `withPerson`: a person
 * was already there when the migrations ran (an existing pod).
 */
async function bootPod(opts: { withPerson: boolean }) {
  await pg.exec(`
    DELETE FROM governance_rules;
    DELETE FROM config_settings;
    DELETE FROM users;
    -- 0282 and 0346b: the two class rows every pod has, seeded long ago
    -- (no test here leans on two rows sharing a created_at).
    INSERT INTO governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by, created_at) VALUES
      ('any', 'pod', 'action', '@reversible', 'auto', 'system:reversible-default', now() - interval '30 days'),
      ('any', 'pod', 'action', '@own-organise', 'auto', 'system:own-organise-default', now() - interval '30 days');
  `);
  if (opts.withPerson) {
    await pg.exec(
      `INSERT INTO users (id, user_type) VALUES ('${HUMAN}', 'human');`
    );
  }
  await pg.exec(M0451);
  await pg.exec(M0540);
  const seeded = await ensurePodGovernanceDefault(db);
  if (!opts.withPerson) {
    await pg.exec(
      `INSERT INTO users (id, user_type) VALUES ('${HUMAN}', 'human');`
    );
  }
  await pg.exec(AGENTS_SQL);
  return seeded;
}

const decide = (key: string, agentUserId = AGENT) => {
  const dot = key.indexOf(".");
  return resolveAgentGovernanceDecision({
    db,
    agentUserId,
    workspaceId: null,
    subjectType: key.slice(0, dot),
    action: key.slice(dot + 1),
    preferAgentMetadataAutoApproveFor: true,
  });
};

async function personRule(pattern: string, verdict: "auto" | "deny") {
  await pg.query(
    `INSERT INTO governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
     VALUES ('any', 'pod', 'action', $1, $2, $3)`,
    [pattern, verdict, `user:${HUMAN}`]
  );
}

describe("a NEW pod starts in the one default mode", () => {
  it("the default in code is optimistic, and a new pod is seeded with it once", async () => {
    expect(DEFAULT_POD_GOVERNANCE_MODE).toBe("optimistic");
    const seeded = await bootPod({ withPerson: false });
    expect(seeded).toEqual({ seeded: true, mode: "optimistic" });
    expect((await readPodGovernanceMode(db)).mode).toBe("optimistic");
    // A second boot seeds nothing and moves nothing.
    expect(await ensurePodGovernanceDefault(db)).toEqual({
      seeded: false,
      mode: "optimistic",
    });
  });

  it("an agent creates a kind, an automation and a skill with no proposal", async () => {
    await bootPod({ withPerson: false });
    for (const key of ["profile.create", "automation.create", "skill.create"]) {
      expect(await decide(key), key).toMatchObject({ decision: "execute" });
    }
  });

  it("an automation edit, a cell and a rule apply", async () => {
    await bootPod({ withPerson: false });
    for (const key of ["automation.update", "cell.create", "rule.create"]) {
      expect(await decide(key), key).toMatchObject({ decision: "execute" });
    }
  });

  it("archive applies; a hard delete asks", async () => {
    await bootPod({ withPerson: false });
    expect(await decide("entity.delete")).toMatchObject({
      decision: "execute",
    });
    expect(await decide("automation.archive")).toMatchObject({
      decision: "execute",
    });
    expect(await decide("relation.delete")).toMatchObject({
      decision: "propose",
      reasonCode: "DESTRUCTIVE_HARD_FLOOR",
    });
  });

  it("a send outside asks", async () => {
    await bootPod({ withPerson: false });
    for (const key of [
      "webhook.send",
      "capability.run",
      "channel.create_external",
    ]) {
      expect(await decide(key), key).toMatchObject({ decision: "propose" });
    }
  });

  it("members, keys and connecting apps ask", async () => {
    await bootPod({ withPerson: false });
    for (const key of ["workspaceMember.add", "apiKey.create", "app.connect"]) {
      expect(await decide(key), key).toMatchObject({ decision: "propose" });
    }
  });
});

describe("a person's Never still refuses on an optimistic pod", () => {
  it("an exact Never", async () => {
    await bootPod({ withPerson: false });
    await personRule("profile.create", "deny");
    expect(await decide("profile.create")).toMatchObject({
      decision: "deny",
      reasonCode: "DENIED_BY_RULE",
    });
  });

  it("a broad Never (`*`) outranks the class row though the row is more specific", async () => {
    await bootPod({ withPerson: false });
    await personRule("*", "deny");
    expect(await decide("automation.create")).toMatchObject({
      decision: "deny",
    });
    expect(await decide("entity.delete")).toMatchObject({ decision: "deny" });
  });

  it("a person's own auto inside their broad Never still decides (their rule, not the default)", async () => {
    await bootPod({ withPerson: false });
    await personRule("*", "deny");
    await personRule("automation.create", "auto");
    expect(await decide("automation.create")).toMatchObject({
      decision: "execute",
    });
  });
});

describe("a person's broad Never with an ask-first agent on an optimistic pod", () => {
  it("the Never refuses: the posture never turns it into an ask", async () => {
    await bootPod({ withPerson: false });
    await applyAgentPosture({
      db,
      agentUserId: CAREFUL_AGENT,
      posture: "ask-first",
      createdBy: HUMAN,
    });
    await personRule("*", "deny");
    for (const key of ["automation.update", "entity.delete", "rule.create"]) {
      expect(await decide(key, CAREFUL_AGENT), key).toMatchObject({
        decision: "deny",
      });
      // And without the posture.
      expect(await decide(key), key).toMatchObject({ decision: "deny" });
    }
  });
});

describe("an install asks on an optimistic pod", () => {
  it("a marketplace cell install proposes; a cell create applies", async () => {
    await bootPod({ withPerson: false });
    expect(await decide("cell.install")).toMatchObject({
      decision: "propose",
    });
    expect(await decide("cell.create")).toMatchObject({
      decision: "execute",
    });
  });
});

describe("an ask-first agent the boot leaves alone still asks for every key @internal opens", () => {
  it("adds the missing posture rows, keeps the person's own row", async () => {
    await bootPod({ withPerson: false });
    await applyAgentPosture({
      db,
      agentUserId: CAREFUL_AGENT,
      posture: "ask-first",
      createdBy: HUMAN,
    });
    // As an agent set before @internal existed: its rows lack the rule and
    // skill keys. And a person wrote one row for it (so a re-apply, which
    // would revoke that row, is not allowed).
    await pg.query(
      `UPDATE governance_rules SET revoked_at = now()
        WHERE agent_user_id = $1 AND target_pattern IN ('rule.create', 'skill.create')`,
      [CAREFUL_AGENT]
    );
    await pg.query(
      `INSERT INTO governance_rules (principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
       VALUES ('agent', $1, 'pod', 'action', 'entity.update', 'auto', $2)`,
      [CAREFUL_AGENT, `user:${HUMAN}`]
    );
    // The gap, before the boot pass: the optimistic pod opens it.
    expect(await decide("rule.create", CAREFUL_AGENT)).toMatchObject({
      decision: "execute",
    });

    const result = await reconcileAgentPostures({ db });
    expect(result.leftAlone).toContain(CAREFUL_AGENT);
    expect(result.filled).toContain(CAREFUL_AGENT);
    for (const key of ["rule.create", "skill.create"]) {
      expect(await decide(key, CAREFUL_AGENT), key).toMatchObject({
        decision: "propose",
      });
    }
    // The person's own row still decides its key.
    expect(await decide("entity.update", CAREFUL_AGENT)).toMatchObject({
      decision: "execute",
    });
    // A second pass writes nothing more.
    expect((await reconcileAgentPostures({ db })).filled).not.toContain(
      CAREFUL_AGENT
    );
  });
});

describe("an agent's posture still tightens", () => {
  it("an ask-first agent asks for a kind, an automation and an archive", async () => {
    await bootPod({ withPerson: false });
    await applyAgentPosture({
      db,
      agentUserId: CAREFUL_AGENT,
      posture: "ask-first",
      createdBy: HUMAN,
    });
    for (const key of [
      "profile.create",
      "automation.create",
      "automation.update",
      "rule.create",
      "entity.delete",
    ]) {
      expect(await decide(key, CAREFUL_AGENT), key).toMatchObject({
        decision: "propose",
      });
    }
    // The pod-default agent beside it still applies.
    expect(await decide("automation.update")).toMatchObject({
      decision: "execute",
    });
  });
});

/** The keys an existing pod's decisions are compared on, before and after. */
const COMPARED_KEYS = [
  "entity.create",
  "entity.update",
  "document.create",
  "facet.attach",
  "entity.delete",
  "relation.delete",
  "profile.create",
  "automation.create",
  "automation.update",
  "cell.create",
  "rule.create",
  "skill.create",
  "project.create",
  "webhook.send",
  "capability.run",
  "apiKey.create",
] as const;

async function decisionsOf(agentUserId = AGENT) {
  const out: Record<string, string> = {};
  for (const key of COMPARED_KEYS) {
    out[key] = (await decide(key, agentUserId)).decision;
  }
  return out;
}

describe("an EXISTING pod is exactly as before 0540", () => {
  /** An existing pod up to 0451: a person, its class rows, two agents. */
  async function existingPodBefore0540() {
    await pg.exec(`
      DELETE FROM governance_rules;
      DELETE FROM config_settings;
      DELETE FROM users;
      INSERT INTO governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by, created_at) VALUES
        ('any', 'pod', 'action', '@reversible', 'auto', 'system:reversible-default', now() - interval '30 days'),
        ('any', 'pod', 'action', '@own-organise', 'auto', 'system:own-organise-default', now() - interval '30 days');
      INSERT INTO users (id, user_type) VALUES ('${HUMAN}', 'human');
    `);
    await pg.exec(M0451);
    await pg.exec(AGENTS_SQL);
  }

  it("every compared decision is the same after 0540 and the boot seed", async () => {
    await existingPodBefore0540();
    const before = await decisionsOf();
    // Non-vacuity: the set holds both verdicts.
    expect(Object.values(before)).toContain("execute");
    expect(Object.values(before)).toContain("propose");
    await pg.exec(M0540);
    expect(await ensurePodGovernanceDefault(db)).toEqual({
      seeded: false,
      mode: "careful",
    });
    expect(await decisionsOf()).toEqual(before);
  });

  it("the same with a person's broad Never (`*`)", async () => {
    await existingPodBefore0540();
    await personRule("*", "deny");
    const before = await decisionsOf();
    expect(Object.values(before)).toContain("deny");
    await pg.exec(M0540);
    await ensurePodGovernanceDefault(db);
    expect(await decisionsOf()).toEqual(before);
  });

  it("an active non-auto class row, newer than @reversible, decides nothing", async () => {
    await existingPodBefore0540();
    const before = await decisionsOf();
    // What an older build seeded for "off": an ACTIVE `propose` @internal row.
    await pg.exec(`
      INSERT INTO governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('any', 'pod', 'action', '@internal', 'propose', 'system:pod-governance-default');
    `);
    expect(await decisionsOf()).toEqual(before);
    expect(await decide("entity.create")).toMatchObject({
      decision: "execute",
    });
  });
});

describe("an EXISTING pod keeps its current mode", () => {
  it("a pod with a person before 0540 is careful, and the boot does not move it", async () => {
    const seeded = await bootPod({ withPerson: true });
    expect(seeded).toEqual({ seeded: false, mode: "careful" });
    expect(await decide("profile.create")).toMatchObject({
      decision: "propose",
    });
    expect(await decide("automation.update")).toMatchObject({
      decision: "propose",
    });
    expect(await decide("entity.delete")).toMatchObject({
      decision: "propose",
    });
    // Reversible writes act, as before.
    expect(await decide("entity.create")).toMatchObject({
      decision: "execute",
    });
  });

  it("an admin switches it to optimistic and back", async () => {
    await bootPod({ withPerson: true });
    expect(
      (await setPodGovernanceMode(db, { mode: "optimistic", userId: HUMAN }))
        .mode
    ).toBe("optimistic");
    expect(await decide("profile.create")).toMatchObject({
      decision: "execute",
    });
    expect(
      (await setPodGovernanceMode(db, { mode: "careful", userId: HUMAN })).mode
    ).toBe("careful");
    expect(await decide("profile.create")).toMatchObject({
      decision: "propose",
    });
  });
});

describe("reactions: an AI's write that sets off a person's automation", () => {
  // The confused-deputy guard's call, exactly as `checkAutomationWriteOrPropose`
  // makes it for the producing agent (`guardProducerEffect` never lifts its
  // force: its steps are named by verb ids, not typed gate doors).
  const setOff = (key: string) => {
    const dot = key.indexOf(".");
    return resolveAgentGovernanceDecision({
      db,
      agentUserId: AGENT,
      workspaceId: null,
      subjectType: key.slice(0, dot),
      action: key.slice(dot + 1),
      forcePropose: true,
      setOffAutomation: true,
      setOffFollowsPod: true,
      preferAgentMetadataAutoApproveFor: false,
    });
  };

  it("on an optimistic pod, an internal step applies and only the webhook asks", async () => {
    await bootPod({ withPerson: false });
    expect(await setOff("entity.update")).toMatchObject({
      decision: "execute",
    });
    expect(await setOff("entity.create")).toMatchObject({
      decision: "execute",
    });
    for (const key of [
      "webhook.send",
      "channel_message.send",
      "capability.run",
    ]) {
      expect(await setOff(key), key).toMatchObject({ decision: "propose" });
    }
  });

  it("a person's Never still refuses the internal step", async () => {
    await bootPod({ withPerson: false });
    await personRule("entity.update", "deny");
    expect(await setOff("entity.update")).toMatchObject({ decision: "deny" });
  });

  it("on a careful pod, every step the AI set off asks, as before", async () => {
    await bootPod({ withPerson: true });
    expect(await setOff("entity.update")).toMatchObject({
      decision: "propose",
      reasonCode: "AGENT_SET_OFF_AUTOMATION",
    });
  });
});

describe("a new agent's starting posture follows the pod", () => {
  it("no posture on an optimistic pod; ask-first on a careful one", async () => {
    await bootPod({ withPerson: false });
    expect(await newAgentPostureForPod(db)).toBeNull();
    await setPodGovernanceMode(db, { mode: "careful", userId: HUMAN });
    expect(await newAgentPostureForPod(db)).toBe("ask-first");
  });
});
