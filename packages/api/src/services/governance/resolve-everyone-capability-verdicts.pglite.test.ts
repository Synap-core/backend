/**
 * `resolveEveryoneCapabilityVerdicts` (the listing read) floors on rows with no
 * subject: an approval need on one object at one version (principal `any`,
 * target capability, `target_subject_id` set) is not a rule for everyone on the
 * action, so a listing must not score it as "everyone: auto".
 *
 * Real resolver and the real rule table on PGlite (DDL derived from the schema).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { governanceRules } from "@synap/database/schema";
import { resolveEveryoneCapabilityVerdicts } from "@synap/database/agent-governance";
import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";

let pg: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;

const SUBJECT = "77777777-7777-4777-8777-777777777777";

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(pgliteSchemaDdl(allSchemaTables()));
  db = drizzle(pg, { schema });
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

const base = {
  principalKind: "any",
  scopeKind: "pod",
  targetKind: "capability",
  verdict: "auto",
  createdBy: "u1",
} as const;

describe("the everyone listing read", () => {
  it("does not score an approval need on one object as 'everyone: auto'", async () => {
    await db.insert(governanceRules).values({
      ...base,
      targetPattern: "playbook.run",
      targetSubjectId: SUBJECT,
      targetSubjectVersion: 1,
    });
    const out = await resolveEveryoneCapabilityVerdicts({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      db: db as any,
      targets: [{ key: "k", capabilityVerbName: "playbook.run" }],
    });
    expect(out.get("k")).toBeUndefined();
  });

  it("CONTROL: the same row with no subject is a rule for everyone", async () => {
    await db.insert(governanceRules).values({
      ...base,
      targetPattern: "other.verb",
    });
    const out = await resolveEveryoneCapabilityVerdicts({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      db: db as any,
      targets: [{ key: "c", capabilityVerbName: "other.verb" }],
    });
    expect(out.get("c")).toBe("auto");
  });
});
