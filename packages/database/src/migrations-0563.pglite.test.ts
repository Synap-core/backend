/**
 * REAL-POSTGRES (PGlite) test for migration 0563 — the agent drafts open
 * today are stamped accepted once (founder decision 6207d8da, 22 Dec 2026):
 *   - an open AGENT draft gets `metadata.triage` = { acceptedAt, acceptedBy:
 *     its user, via: 'backfill_22dec' }, keeping what it held;
 *   - an AUTOMATION draft stays a draft (the decision is about agents only);
 *   - a HELD RUN is left a draft (accepting it starts the run; this never
 *     does), as are a proposal package and an import run;
 *   - an accepted session keeps its own receipt; a closed one, a person's and
 *     a playbook's are untouched;
 *   - the migration runs twice.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema/index.js";
import { pgliteSchemaDdl } from "../../api/src/__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0563 = readFileSync(
  resolve(HERE, "../migrations/0563_agent_drafts_born_open.sql"),
  "utf8"
);

const EARLIER = "2026-12-01T00:00:00.000Z";

/** id → [origin, status, metadata] */
const ROWS: Record<string, [string, string, Record<string, unknown>]> = {
  agentDraft: ["agent", "active", {}],
  agentDraftWithReason: ["agent", "paused", { triage: { note: "kept" } }],
  automationDraft: ["automation", "forming", {}],
  automationActiveDraft: ["automation", "active", { automationId: "r1" }],
  scheduledDraft: ["agent", "scheduled", {}],
  heldRun: [
    "agent",
    "active",
    { heldRun: { params: {} }, triage: { heldBecause: "declares_tools" } },
  ],
  proposalPackage: ["agent", "active", { kind: "agent-proposal-package" }],
  importRun: ["agent", "active", { intake: { door: "import" } }],
  accepted: [
    "agent",
    "active",
    { triage: { acceptedAt: EARLIER, acceptedBy: "someone" } },
  ],
  closedDraft: ["agent", "closed", {}],
  person: ["human", "active", {}],
  playbook: ["playbook", "active", {}],
};

const triageOf = async (pg: PGlite, id: string) =>
  (
    await pg.query<{ triage: Record<string, unknown> | null }>(
      `SELECT metadata -> 'triage' AS triage FROM focus_sessions WHERE goal = $1`,
      [id]
    )
  ).rows[0]!.triage;

describe("0563 — today's open agent drafts are opened once", () => {
  let pg: PGlite;

  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(pgliteSchemaDdl([schema.focusSessions]));
    for (const [goal, [origin, status, metadata]] of Object.entries(ROWS)) {
      await pg.query(
        `INSERT INTO focus_sessions (user_id, goal, origin, status, metadata)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [`user-of-${goal}`, goal, origin, status, JSON.stringify(metadata)]
      );
    }
    await pg.exec(M0563);
  });

  afterAll(async () => {
    await pg.close();
  });

  it("stamps each open agent draft, by its own user, saying it was this backfill", async () => {
    for (const id of ["agentDraft", "scheduledDraft", "agentDraftWithReason"]) {
      const triage = await triageOf(pg, id);
      expect(triage, id).toMatchObject({
        acceptedBy: `user-of-${id}`,
        via: "backfill_22dec",
      });
      expect(Number.isNaN(Date.parse(String(triage!.acceptedAt))), id).toBe(
        false
      );
    }
    // What the receipt held stays.
    expect(await triageOf(pg, "agentDraftWithReason")).toMatchObject({
      note: "kept",
    });
  });

  it("leaves an automation draft a draft: no receipt stamped", async () => {
    expect(await triageOf(pg, "automationDraft")).toBeNull();
    expect(await triageOf(pg, "automationActiveDraft")).toBeNull();
  });

  it("never accepts a held run, a proposal package or an import run", async () => {
    expect(await triageOf(pg, "heldRun")).toEqual({
      heldBecause: "declares_tools",
    });
    expect(await triageOf(pg, "proposalPackage")).toBeNull();
    expect(await triageOf(pg, "importRun")).toBeNull();
  });

  it("leaves an accepted, closed, person's or playbook's session as it is", async () => {
    expect(await triageOf(pg, "accepted")).toEqual({
      acceptedAt: EARLIER,
      acceptedBy: "someone",
    });
    for (const id of ["closedDraft", "person", "playbook"]) {
      expect(await triageOf(pg, id), id).toBeNull();
    }
  });

  it("runs twice: a second run changes nothing", async () => {
    const before = (
      await pg.query(`SELECT goal, metadata FROM focus_sessions ORDER BY goal`)
    ).rows;
    await pg.exec(M0563);
    const after = (
      await pg.query(`SELECT goal, metadata FROM focus_sessions ORDER BY goal`)
    ).rows;
    expect(after).toEqual(before);
  });
});
