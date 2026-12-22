/**
 * `resolveGovernanceRule` reads a playbook's approval need (principal `any`,
 * target capability, `target_subject_id` + version set; written by
 * `needs-approval.ts`) for the run it names and nowhere else: that playbook, at
 * that version, for the person who approved it, on that verb.
 *
 * Real resolver and the real rule table on PGlite (DDL derived from the schema).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { governanceRules } from "@synap/database/schema";
import { resolveGovernanceRule } from "@synap/database/agent-governance";
import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";

let pg: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;

const PLAYBOOK = "77777777-7777-4777-8777-777777777777";
const OTHER_PLAYBOOK = "88888888-8888-4888-8888-888888888888";
const PERSON = "33333333-3333-4333-8333-333333333333";
const OTHER_PERSON = "44444444-4444-4444-8444-444444444444";
const AGENT = "55555555-5555-4555-8555-555555555555";

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(pgliteSchemaDdl(allSchemaTables()));
  db = drizzle(pg, { schema });
  await db.insert(governanceRules).values({
    principalKind: "any",
    scopeKind: "pod",
    targetKind: "capability",
    targetPattern: "notes.write",
    targetSubjectId: PLAYBOOK,
    targetSubjectVersion: 2,
    principalOwnerId: PERSON,
    verdict: "auto",
    createdBy: "needs-approval:test",
  });
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

const resolve = (o: {
  verb?: string;
  subject?: { id: string; version: number; forUserId: string } | null;
}) =>
  resolveGovernanceRule({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: db as any,
    agentUserId: AGENT,
    subjectType: "capability",
    action: "run",
    capabilityVerbName: o.verb ?? "notes.write",
    ruleSubject: o.subject ?? null,
  });

describe("an approval need row in the resolver", () => {
  it("lets the verb run inside a run of that playbook at that version", async () => {
    const hit = await resolve({
      subject: { id: PLAYBOOK, version: 2, forUserId: PERSON },
    });
    expect(hit).toMatchObject({ verdict: "auto", namesSubject: true });
  });

  it("matches nothing for another version, playbook, person or verb", async () => {
    for (const subject of [
      { id: PLAYBOOK, version: 3, forUserId: PERSON },
      { id: OTHER_PLAYBOOK, version: 2, forUserId: PERSON },
      { id: PLAYBOOK, version: 2, forUserId: OTHER_PERSON },
    ]) {
      expect(await resolve({ subject })).toBeUndefined();
    }
    expect(
      await resolve({
        verb: "notes.delete",
        subject: { id: PLAYBOOK, version: 2, forUserId: PERSON },
      })
    ).toBeUndefined();
  });

  it("matches nothing outside a playbook run (no subject)", async () => {
    expect(await resolve({ subject: null })).toBeUndefined();
  });
});
