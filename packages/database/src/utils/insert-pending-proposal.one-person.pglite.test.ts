/**
 * A personal request is the same as another only when it is the same person's:
 * the same message asked for two persons is two requests, and neither filing
 * ends or names the other's. An ordinary change is one request whoever asks.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { is } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import {
  findExistingPendingDuplicate,
  insertPendingProposal,
  supersedesProblem,
  type InsertPendingProposalInput,
} from "./insert-pending-proposal.js";

const ANA = "person-ana";
const BEN = "person-ben";
const SESSION = randomUUID();
const SPACE = randomUUID();
let client: PGlite;
let db: ReturnType<typeof drizzle>;

const message = (
  person: string,
  over: Partial<InsertPendingProposalInput> = {}
): InsertPendingProposalInput => ({
  workspaceId: null,
  targetType: "messaging",
  targetId: "ch-1",
  proposalType: "messaging.external.send",
  data: { body: "See you at six" },
  createdBy: "agent",
  agentUserId: "agent",
  subjectUserId: person,
  ...over,
});
const run = (person: string, account?: string | null) =>
  message(person, {
    targetType: "capability",
    targetId: "mail.read",
    proposalType: "capability.run",
    data: { parameters: { box: "in" } },
    ...(account === undefined ? {} : { actsWithAccountOf: account }),
  });
/**
 * An ordinary request: a change filed in a space. (One in no space about a
 * record that cannot be read is its asker's, so one per person.)
 */
const change = (person: string) =>
  message(person, {
    workspaceId: SPACE,
    targetType: "entity",
    targetId: "e1",
    proposalType: "update",
    data: { title: "New" },
  });
const file = async (input: InsertPendingProposalInput) => {
  const { proposal, deduped } = await insertPendingProposal(input, db as never);
  return { id: proposal.id, subject: proposal.subjectUserId, deduped };
};

beforeAll(async () => {
  client = new PGlite();
  for (const t of Object.values(schema))
    if (is(t, PgTable)) await client.exec(pgliteTableDdl(t));
  // As the pod has it (0208).
  await client.exec(
    `create unique index proposals_agent_dedup_uq on proposals (dedup_hash)
      where status = 'pending' and agent_user_id is not null and dedup_hash is not null`
  );
  db = drizzle(client, { schema });
}, 120_000);
beforeEach(async () => {
  await client.exec("delete from proposals");
});

describe("the same request twice", () => {
  it("personal: one per person", async () => {
    const ana = await file(message(ANA));
    const ben = await file(message(BEN));
    expect(ben).toMatchObject({ subject: BEN, deduped: false });
    expect(ben.id).not.toBe(ana.id);
    expect(await file(message(ANA))).toMatchObject({
      id: ana.id,
      deduped: true,
    });
  });

  it("a change in no space to a record that cannot be read: its asker's, so one per person", async () => {
    const inNoSpace = (person: string) => ({
      ...change(person),
      workspaceId: null,
    });
    const first = await file(inNoSpace(ANA));
    expect((await file(inNoSpace(BEN))).deduped).toBe(false);
    expect(await file(inNoSpace(ANA))).toMatchObject({
      id: first.id,
      deduped: true,
    });
  });

  it("ordinary: one, whoever asks", async () => {
    const first = await file(change(ANA));
    expect(await file(change(BEN))).toMatchObject({
      id: first.id,
      deduped: true,
    });
  });

  it("a run on one's own account is one per person; on nobody's, one", async () => {
    const ana = await file(run(ANA, ANA));
    expect((await file(run(BEN, BEN))).deduped).toBe(false);
    // Asked for by Ben on Ana's account: not the one Ana asked for.
    expect((await file(run(BEN, ANA))).deduped).toBe(false);
    expect((await file(run(ANA, ANA))).id).toBe(ana.id);

    const shared = await file(run(ANA, null));
    expect((await file(run(BEN, null))).id).toBe(shared.id);
    // A caller that has not read the account finds its own person's only.
    const peek = async (person: string) =>
      (await findExistingPendingDuplicate(run(person), db as never))?.id;
    expect([ana.id, shared.id]).toContain(await peek(ANA));
    await client.query(`delete from proposals where subject_user_id = $1`, [
      BEN,
    ]);
    expect(await peek(BEN)).toBeUndefined();
  });

  it("a newer version ends the same person's older one, never another's", async () => {
    const version = (person: string, body: string) =>
      insertPendingProposal(
        message(person, {
          targetType: "library",
          proposalType: "update",
          sessionId: SESSION,
          data: { body },
        }),
        db as never
      );
    const ana = await version(ANA, "one");
    expect((await version(BEN, "two")).superseded).toEqual([]);
    expect((await version(ANA, "three")).superseded?.map((s) => s.id)).toEqual([
      ana.proposal.id,
    ]);
  });

  it("one on another's account is not replaced by name: it reads as no request", async () => {
    const { id } = await file(run(BEN, ANA));
    const none = await supersedesProblem(randomUUID(), BEN, db as never);
    expect(await supersedesProblem(id, BEN, db as never)).toBe(none);
    const own = await file(run(BEN, BEN));
    expect(await supersedesProblem(own.id, BEN, db as never)).toMatch(
      /still pending/
    );
  });
});
