/**
 * A rule naming a KIND matches an entity UPDATE of that kind, on real
 * Postgres and the real resolver.
 *
 * An update's payload names a kind only when it changes it (`mutate.ts`), so
 * the rule store used to see no kind and a rule such as "Claude Code may
 * update changes" (agent × `entity.update` × `change`, the trust ladder's
 * narrowest grant and pod admin's "Always", design c38564eb) was saved and
 * never fired. The resolver now reads the entity's stored kind, only when a
 * candidate row names a kind and the payload names none.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { resolveAgentGovernanceDecision } from "./resolve-agent-governance-decision.js";

let pg: PGlite;

let db: any;

const HUMAN = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const CHANGE_ROW = "33333333-3333-4333-8333-333333333333";
const NOTE_ROW = "44444444-4444-4444-8444-444444444444";
const CHANGE_PROFILE = "55555555-5555-4555-8555-555555555555";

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
    CREATE TABLE profiles (
      id uuid PRIMARY KEY,
      slug text NOT NULL
    );
    CREATE TABLE entities (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL,
      type text,
      profile_id uuid,
      document_id uuid,
      deleted_at timestamptz
    );
    CREATE TYPE governance_principal AS ENUM ('agent','any','class');
    CREATE TYPE governance_scope AS ENUM ('workspace','pod');
    CREATE TYPE governance_target AS ENUM ('action','profile','capability','connection');
    CREATE TYPE governance_verdict AS ENUM ('auto','propose','deny');
    CREATE TABLE governance_rules (
      posture text, -- 0536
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
  `);
  // A strict agent: every write asks (rung 5, below the rule store), so an
  // `auto` rule that matches is what lets it act.
  await pg.exec(`
    INSERT INTO users (id, user_type) VALUES ('${HUMAN}', 'human');
    INSERT INTO users (id, user_type, agent_metadata)
      VALUES ('${AGENT}', 'agent', '{"writesRequireProposal": true}');
    INSERT INTO profiles (id, slug) VALUES ('${CHANGE_PROFILE}', 'change');
    INSERT INTO entities (id, user_id, type, profile_id)
      VALUES ('${CHANGE_ROW}', '${HUMAN}', 'change', '${CHANGE_PROFILE}');
    INSERT INTO entities (id, user_id, type) VALUES ('${NOTE_ROW}', '${HUMAN}', 'note');
  `);
  db = drizzle(pg);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

beforeEach(async () => {
  await pg.exec(`DELETE FROM governance_rules;`);
  // "Always let Claude Code update changes", as pod admin's sheet writes it.
  await pg.exec(`
    INSERT INTO governance_rules
      (principal_kind, agent_user_id, scope_kind, target_kind, target_pattern,
       target_profile, verdict, created_by)
    VALUES ('agent', '${AGENT}', 'pod', 'action', 'entity.update', 'change',
            'auto', 'user:${HUMAN}');
  `);
});

async function update(entityId: string, payloadKind?: string): Promise<string> {
  const resolved = await resolveAgentGovernanceDecision({
    db,
    agentUserId: AGENT,
    workspaceId: null,
    subjectType: "entity",
    action: "update",
    subjectEntityId: entityId,
    ...(payloadKind ? { subjectProfileSlug: payloadKind } : {}),
    preferAgentMetadataAutoApproveFor: true,
  });
  return resolved.decision;
}

describe("a rule naming a kind, on an update whose payload names none", () => {
  it("fires on an update of a record of that kind", async () => {
    expect(await update(CHANGE_ROW)).toBe("execute");
  });

  it("does not fire on a record of another kind", async () => {
    expect(await update(NOTE_ROW)).toBe("propose");
  });

  it("a kind the payload names wins over the stored one", async () => {
    expect(await update(CHANGE_ROW, "note")).toBe("propose");
  });

  it("a profile-wide rule reaches the update the same way", async () => {
    await pg.exec(`
      DELETE FROM governance_rules;
      INSERT INTO governance_rules
        (principal_kind, scope_kind, target_kind, target_pattern,
         target_profile, verdict, created_by)
      VALUES ('any', 'pod', 'profile', '*', 'change', 'auto', 'user:${HUMAN}');
    `);
    expect(await update(CHANGE_ROW)).toBe("execute");
    expect(await update(NOTE_ROW)).toBe("propose");
  });
});
