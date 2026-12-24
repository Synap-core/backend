/**
 * The pending door on a REAL Postgres (PGlite): the same status move, filed
 * again by a reaction set off by ANOTHER transition, is ONE pending row
 * (decision plan 4c68f882 D2: a duplicate = same target + type + destination).
 *
 * MEASURED DEFECT (live, 2026-11-27): finding f40e7783 got three pending
 * "move fixing → fixed" proposals in six minutes (523ab42c 18:37, d3b5805f and
 * f8d92473 18:43). Each output approval of the stage "Fix merged" fired
 * `builtin:approved-output-reaches-status`, which files the move through
 * `moveStatus` with the reaction's `cause` inside the `entity/transition`
 * record. Diffing two rows, the only differences left after the stripped
 * per-attempt ids (requestId, correlationId, requestedEventId) were
 * `data.data.cause.chainId` and `data.data.cause.transitionId`: the hash read
 * them, so the exact dedup never matched.
 *
 * Each case rules out one wrong rule:
 *   - three filings differing ONLY in per-attempt plumbing and the cause →
 *     the second and third return the first (`deduped`), one row;
 *   - the same move to ANOTHER destination → its own row (the fold is the
 *     cause, not the whole record);
 *   - the same record under ANOTHER proposal type → its own row;
 *   - the same move expecting ANOTHER from-status → its own row (the
 *     precondition is part of the change);
 *   - a DECIDED twin never swallows a new filing (the fold is onto an open
 *     proposal only).
 *
 * The payload is the live row's shape (523ab42c).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { proposals } from "../schema/proposals.js";
import { notifications } from "../schema/notifications.js";
import { messages } from "../schema/messages.js";
import { focusSessions } from "../schema/focus-sessions.js";
import { channels } from "../schema/channels.js";
import { relations } from "../schema/relations.js";
import { insertPendingProposal } from "./insert-pending-proposal.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}${["created_at", "updated_at", "timestamp"].includes(c.name) ? " default now()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

let client: PGlite;
let db: ReturnType<typeof drizzle>;
const q = <T>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params).then((r) => r.rows);

const AGENT = "575449bc-88f7-402e-8e3b-aa6e3618a99d";
const OWNER = "e418d146-e495-4b8a-8e8b-985f9f885431";
const FINDING = "f40e7783-21fc-4e91-b4ba-ee29317c21c3";

/** What one reaction run files for "move the finding": fresh plumbing and cause. */
function reactionMove(run: {
  ws: string;
  to?: string;
  expectedFrom?: string;
  proposalType?: string;
}) {
  const source = randomUUID();
  return {
    workspaceId: run.ws,
    targetType: "entity",
    targetId: FINDING,
    proposalType: run.proposalType ?? "transition",
    createdBy: OWNER,
    subjectUserId: OWNER,
    agentUserId: AGENT,
    data: {
      requestId: randomUUID(),
      correlationId: randomUUID(),
      requestedEventId: randomUUID(),
      source: "intelligence",
      sourceId: OWNER,
      targetType: "entity",
      targetId: FINDING,
      targetName: "Installing a capability ignores its require dependencies",
      changeType: "transition",
      workspaceId: run.ws,
      summary:
        'Move "Installing a capability ignores its require dependencies"',
      reasoning:
        'The work of stage "Fix merged" was approved (its outputs were approved), which is "fixed".',
      authorshipMode: "delegated",
      data: {
        id: FINDING,
        to: run.to ?? "fixed",
        role: null,
        cause: {
          depth: 1,
          chainId: source,
          reactionId: "builtin:approved-output-reaches-status",
          transitionId: source,
        },
        reason:
          'The work of stage "Fix merged" was approved (its outputs were approved), which is "fixed".',
        facetId: null,
        entityId: FINDING,
        property: "status",
        expectedFrom: run.expectedFrom ?? "fixing",
      },
    },
  };
}

/** Each case files in its own workspace, so one case's rows never move another's count. */
const pendingCount = async (ws: string) =>
  Number(
    (
      await q<{ n: string }>(
        `select count(*) as n from proposals where status = 'pending' and workspace_id = $1`,
        [ws]
      )
    )[0]!.n
  );

beforeAll(async () => {
  client = new PGlite();
  for (const t of [
    proposals,
    notifications,
    messages,
    focusSessions,
    channels,
    relations,
  ]) {
    await client.exec(ddlFor(t as unknown as PgTable));
  }
  db = drizzle(client, { schema: { focusSessions, channels, relations } });
}, 120_000);

describe("the same status move filed again by another reaction run", () => {
  it("three filings differing only in plumbing and the reaction's cause leave ONE pending row", async () => {
    const ws = randomUUID();
    const first = await insertPendingProposal(
      reactionMove({ ws }),
      db as never
    );
    const second = await insertPendingProposal(
      reactionMove({ ws }),
      db as never
    );
    const third = await insertPendingProposal(
      reactionMove({ ws }),
      db as never
    );
    expect(first.deduped).toBe(false);
    expect(second.deduped).toBe(true);
    expect(third.deduped).toBe(true);
    expect(second.proposal.id).toBe(first.proposal.id);
    expect(third.proposal.id).toBe(first.proposal.id);
    expect(await pendingCount(ws)).toBe(1);
    // The stored row keeps the cause it was filed with: only the hash ignores it.
    const stored = first.proposal.data as {
      data: { cause: { reactionId: string } };
    };
    expect(stored.data.cause.reactionId).toBe(
      "builtin:approved-output-reaches-status"
    );
  });

  it("a move to another destination is NOT folded", async () => {
    const ws = randomUUID();
    await insertPendingProposal(reactionMove({ ws }), db as never);
    const other = await insertPendingProposal(
      reactionMove({ ws, to: "wontfix" }),
      db as never
    );
    expect(other.deduped).toBe(false);
    expect(await pendingCount(ws)).toBe(2);
  });

  it("the same record under another proposal type is NOT folded", async () => {
    const ws = randomUUID();
    await insertPendingProposal(reactionMove({ ws }), db as never);
    const other = await insertPendingProposal(
      reactionMove({ ws, proposalType: "update" }),
      db as never
    );
    expect(other.deduped).toBe(false);
    expect(await pendingCount(ws)).toBe(2);
  });

  it("the same move expecting another from-status is NOT folded", async () => {
    const ws = randomUUID();
    await insertPendingProposal(reactionMove({ ws }), db as never);
    const other = await insertPendingProposal(
      reactionMove({ ws, expectedFrom: "open" }),
      db as never
    );
    expect(other.deduped).toBe(false);
    expect(await pendingCount(ws)).toBe(2);
  });

  // The fold is onto an OPEN proposal only: a decided one (rejected, expired)
  // never swallows the same move filed again.
  it("a DECIDED twin never swallows a new filing", async () => {
    const ws = randomUUID();
    const first = await insertPendingProposal(
      reactionMove({ ws }),
      db as never
    );
    await q(`update proposals set status = 'rejected' where id = $1`, [
      first.proposal.id,
    ]);
    const again = await insertPendingProposal(
      reactionMove({ ws }),
      db as never
    );
    expect(again.deduped).toBe(false);
    expect(again.proposal.id).not.toBe(first.proposal.id);
    expect(await pendingCount(ws)).toBe(1);
  });
});
