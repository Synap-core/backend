/**
 * Who changes an answer of a pod or a space, what a lock allows, and what is
 * kept of every change: the real writer, on the tables migration 0587 makes and
 * the real role reads.
 *
 * NOT COVERED: two people changing one answer at the same moment (PGlite is one
 * connection; the advisory lock at the start of the transaction is for that).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { QuestionName } from "@synap-core/types/place-answers";
import type { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pgliteTableDdl } from "../../../api/src/__tests__/pglite-ddl.js";
import * as schema from "../schema/index.js";
import {
  changePlaceAnswer,
  PlaceAnswerRefusedError,
  type AnswerChange,
} from "./place-answers-write.js";
import { answerOf } from "./place-answers.js";
import { runWithActingAgent } from "./request-write-context.js";

const M0587 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../migrations/0587_place_answers.sql"
  ),
  "utf8"
);
const Q: QuestionName = "space:editor/record.change"; // goes_ahead
const POD_ADMIN_SPACE = randomUUID();
const SPACE = randomUUID();

const client = new PGlite();
const db = drizzle(client, { schema });
const q = async (text: string, params: unknown[] = []) =>
  (await client.query<Record<string, unknown>>(text, params)).rows;

beforeAll(async () => {
  for (const table of [
    schema.users,
    schema.workspaces,
    schema.workspaceMembers,
    schema.podMembers,
    schema.apiKeys,
  ])
    await client.exec(pgliteTableDdl(table as unknown as PgTable));
  await client.exec(M0587);
  for (const [id, type] of [
    ["pod-owner", "human"],
    ["pod-admin", "human"],
    ["owner", "human"],
    ["admin", "human"],
    ["editor", "human"],
    ["nobody", "human"],
    ["agent", "agent"],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $1, $2, $3)`,
      [id, type, type === "agent" ? "owner" : null]
    );
  await q(
    `insert into workspaces (id, name, system_slug, owner_id, settings)
     values ($1, 'Pod admin', 'pod-admin', 'pod-owner', '{}'), ($2, 'Clients', null, 'owner', '{}')`,
    [POD_ADMIN_SPACE, SPACE]
  );
  for (const [ws, user, role] of [
    [POD_ADMIN_SPACE, "pod-owner", "owner"],
    [POD_ADMIN_SPACE, "pod-admin", "admin"],
    [SPACE, "owner", "owner"],
    [SPACE, "admin", "admin"],
    [SPACE, "editor", "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
}, 60_000);
beforeEach(() =>
  client.exec(`delete from place_answers; delete from place_answer_changes;`)
);

const change = (
  who: string,
  answer: string | null,
  over: Partial<AnswerChange> = {}
) =>
  changePlaceAnswer(
    db as never,
    { question: Q, workspaceId: SPACE, answer, ...over },
    who
  );
const pod = { workspaceId: null };
const changes = () =>
  q(
    `select place, answer_before, answer_after, locked_before, locked_after, changed_by
     from place_answer_changes order by changed_at, id`
  );
const refused = async (act: Promise<unknown>, words: RegExp) => {
  const [rows, kept] = [
    await q(`select * from place_answers`),
    await changes(),
  ];
  const error = await act.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(PlaceAnswerRefusedError);
  expect((error as Error).message).toMatch(words);
  expect(await q(`select * from place_answers`)).toEqual(rows);
  expect(await changes()).toEqual(kept);
};

describe("who changes an answer", () => {
  it.each(["owner", "admin"])("the space's %s, for the space", async (who) => {
    expect(await change(who, "never")).toMatchObject({
      place: "space",
      answer: "never",
      lockedBy: null,
      cameFrom: null,
      changedBy: who,
    });
    expect(await answerOf(db, Q, SPACE)).toMatchObject({
      answer: "never",
      from: "space",
    });
    await refused(change(who, "never", pod), /pod's owner and admins/);
  });

  it.each(["pod-owner", "pod-admin"])("%s, for the pod", async (who) => {
    await change(who, "asks_first", pod);
    expect(await answerOf(db, Q, SPACE)).toMatchObject({
      answer: "asks_first",
      from: "pod",
    });
    // A role in the pod is none in a space they are not in.
    await refused(change(who, "never"), /space's owners and admins/);
  });

  it.each(["editor", "nobody"])("not %s", async (who) => {
    await refused(change(who, "never"), /space's owners and admins/);
    await refused(change(who, "never", pod), /pod's owner and admins/);
  });

  it("never an AI, under its own id or acting for an owner", async () => {
    await refused(change("agent", "never"), /not an AI/);
    await refused(
      runWithActingAgent("agent", () => change("owner", "never")),
      /not an AI/
    );
    await refused(change("no such person", "never"), /not an AI/);
  });

  it("only to an answer there is", async () => {
    await refused(change("owner", "sometimes"), /not one of the answers/);
    await expect(
      change("owner", "never", { question: "space:owner/x" as QuestionName })
    ).rejects.toThrow(/No such question/);
  });
});

describe("a lock of the pod", () => {
  it.each([
    ["pod-owner", /The pod's owner has locked/],
    ["pod-admin", /An admin of the pod has locked/],
  ])("by %s: a space may be stricter, not looser", async (who, words) => {
    await change(who, "asks_first", { ...pod, locked: true });
    await refused(change("owner", "goes_ahead"), words);
    await change("owner", "never");
    expect(await answerOf(db, Q, SPACE)).toMatchObject({
      answer: "never",
      from: "space",
    });
    await change("owner", "asks_first");
  });

  it("a space's looser answer from before stays, and counts again when the lock is lifted", async () => {
    await change("owner", "goes_ahead");
    await change("pod-admin", "never", { ...pod, locked: true });
    expect(await answerOf(db, Q, SPACE)).toMatchObject({ from: "lock" });
    await change("pod-admin", "never", { ...pod, locked: false });
    expect(await answerOf(db, Q, SPACE)).toMatchObject({
      answer: "goes_ahead",
      from: "space",
    });
  });

  it("an admin does not touch what the owner locked: no other answer, no lifting, no removal", async () => {
    await change("pod-owner", "asks_first", { ...pod, locked: true });
    const words = /owner of this pod has locked/;
    await refused(change("pod-admin", "never", pod), words);
    await refused(
      change("pod-admin", "asks_first", { ...pod, locked: false }),
      words
    );
    await refused(change("pod-admin", null, pod), words);
    // The owner does, also what an admin locked.
    await change("pod-owner", null, pod);
    await change("pod-admin", "never", { ...pod, locked: true });
    await change("pod-owner", "never", { ...pod, locked: false });
    expect(await answerOf(db, Q, null)).toMatchObject({
      answer: "never",
      from: "pod",
    });
  });

  it("stays when only the answer changes, and needs an answer", async () => {
    await change("pod-admin", "asks_first", { ...pod, locked: true });
    expect(await change("pod-admin", "never", pod)).toMatchObject({
      lockedBy: "admin",
    });
    await refused(
      change("pod-admin", null, { ...pod, locked: true }),
      /needs an answer/
    );
  });
});

describe("a lock of a space", () => {
  it("the owner's, against the admins there; theirs is none", async () => {
    await change("owner", "never", { locked: true });
    await refused(
      change("admin", "goes_ahead"),
      /owner of this space has locked/
    );
    await refused(change("admin", null), /owner of this space has locked/);
    await change("owner", "never", { locked: false });
    await change("admin", "goes_ahead");
    await refused(
      change("admin", "goes_ahead", { locked: true }),
      /Only an owner of the space can lock/
    );
  });
});

describe("what is kept", () => {
  it("every change, with what was there before; nothing for no change", async () => {
    await change("admin", "asks_first");
    await change("admin", "asks_first");
    await change("owner", "never", { locked: true });
    expect(await change("owner", null)).toBeNull();
    expect(await change("owner", null)).toBeNull();
    const row = (
      answer_before: string | null,
      answer_after: string | null,
      locked_before: string | null,
      locked_after: string | null,
      changed_by: string
    ) => ({
      place: "space",
      answer_before,
      answer_after,
      locked_before,
      locked_after,
      changed_by,
    });
    expect(await changes()).toEqual([
      row(null, "asks_first", null, null, "admin"),
      row("asks_first", "never", null, "owner", "owner"),
      row("never", null, "owner", null, "owner"),
    ]);
    expect(await q(`select * from place_answers`)).toEqual([]);
    expect(await answerOf(db, Q, SPACE)).toMatchObject({
      answer: "goes_ahead",
      from: "default",
    });
  });

  it("a person's change takes the answer over from the template it came with", async () => {
    await q(
      `insert into place_answers (place, workspace_id, question, answer, came_from, changed_by)
       values ('space', $1, $2, 'asks_first', 'crm@3', 'owner')`,
      [SPACE, Q]
    );
    expect(await change("admin", "never")).toMatchObject({ cameFrom: null });
  });
});
