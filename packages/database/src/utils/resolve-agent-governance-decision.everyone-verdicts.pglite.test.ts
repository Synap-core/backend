/**
 * `resolveEveryoneCapabilityVerdicts` (the listing read) floors on rows with no
 * subject: an approval need on one object at one version (principal `any`,
 * target capability, `target_subject_id` set) is not a rule for everyone on the
 * action, so a listing must not score it as "everyone: auto".
 *
 * Real resolver on PGlite, minimal DDL for the one table it reads.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { resolveEveryoneCapabilityVerdicts } from "./resolve-agent-governance-decision.js";

let pg: PGlite;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any;

const VERB = "playbook.run";
const SUBJECT = "77777777-7777-4777-8777-777777777777";

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TYPE governance_principal AS ENUM ('agent','any','class');
    CREATE TYPE governance_scope AS ENUM ('workspace','pod');
    CREATE TYPE governance_target AS ENUM ('action','profile','capability','connection');
    CREATE TYPE governance_verdict AS ENUM ('auto','propose');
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
  `);
  db = drizzle(pg);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("the everyone listing read", () => {
  it("does not score an approval need on one object as 'everyone: auto'", async () => {
    await pg.exec(`
      INSERT INTO governance_rules
        (principal_kind, scope_kind, target_kind, target_pattern, target_subject_id, target_subject_version, verdict, created_by)
      VALUES ('any', 'pod', 'capability', '${VERB}', '${SUBJECT}', 1, 'auto', 'u1');
    `);
    const out = await resolveEveryoneCapabilityVerdicts({
      db,
      targets: [{ key: "k", capabilityVerbName: VERB }],
    });
    expect(out.get("k")).toBeUndefined();
  });

  it("CONTROL: the same row with no subject is a rule for everyone", async () => {
    await pg.exec(`
      INSERT INTO governance_rules
        (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('any', 'pod', 'capability', 'other.verb', 'auto', 'u1');
    `);
    const out = await resolveEveryoneCapabilityVerdicts({
      db,
      targets: [{ key: "c", capabilityVerbName: "other.verb" }],
    });
    expect(out.get("c")).toBe("auto");
  });
});
