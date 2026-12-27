/**
 * The answers of a pod or a space, read from the tables migration 0587 makes,
 * and held to the one rule (`resolveAnswers`) over every mix of a pod's and a
 * space's row.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import {
  questionOf,
  resolveAnswers,
  ROLE_ANSWERS,
  type QuestionName,
  type StoredAnswer,
} from "@synap-core/types/place-answers";
import { sql } from "drizzle-orm";
import { pgTable, text, uuid, type PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pgliteTableDdl } from "../../../api/src/__tests__/pglite-ddl.js";
import * as schema from "../schema/index.js";
import { answerOf, placeAnswerIs, roleAnswerOf } from "./place-answers.js";

const M0587 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../migrations/0587_place_answers.sql"
  ),
  "utf8"
);

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const SEAT: QuestionName = "space:editor/record.delete"; // asks_first
const SILENT: QuestionName = "pod:teammate/record.delete";

/** Things kept in a space, or in none. */
const things = pgTable("things", {
  name: text("name").notNull(),
  workspaceId: uuid("workspace_id"),
});

const client = new PGlite();
const db = drizzle(client);

const put = (
  place: "pod" | "space",
  workspaceId: string | null,
  question: string,
  answer: string,
  lockedBy: string | null = null
) =>
  client.query(
    `insert into place_answers (place, workspace_id, question, answer, locked_by, changed_by)
     values ($1, $2, $3, $4, $5, 'ann')`,
    [place, workspaceId, question, answer, lockedBy]
  );

beforeAll(async () => {
  for (const table of [schema.workspaces, things])
    await client.exec(pgliteTableDdl(table as unknown as PgTable));
  await client.exec(M0587);
  await client.exec(M0587); // a second run changes nothing
  await client.query(`insert into workspaces (id) values ($1), ($2)`, [A, B]);
  await client.query(
    `insert into things values ('in A', $1), ('in B', $2), ('in none', null)`,
    [A, B]
  );
});
beforeEach(() => client.exec(`delete from place_answers`));

const listed = async (question: QuestionName, answers: readonly string[]) =>
  (
    await db
      .select({ name: things.name })
      .from(things)
      .where(placeAnswerIs(things.workspaceId, question, answers))
      .orderBy(things.name)
  ).map((row) => row.name);

type Row = StoredAnswer | null;
const WORDS = [...ROLE_ANSWERS, "sometimes"]; // the last is no answer
const POD: Row[] = [
  null,
  ...WORDS.flatMap((answer) => [
    { answer, locked: false },
    { answer, locked: true },
  ]),
];
const SPACE: Row[] = [
  null,
  ...WORDS.map((answer) => ({ answer, locked: false })),
];

describe.each([SEAT, SILENT])("%s", (question) => {
  it("one place and a list say what the rule says, over every mix", async () => {
    let seen = 0;
    for (const pod of POD)
      for (const space of SPACE) {
        await client.exec(`delete from place_answers`);
        if (pod)
          await put(
            "pod",
            null,
            question,
            pod.answer,
            pod.locked ? "admin" : null
          );
        if (space) await put("space", A, question, space.answer);

        const mix = JSON.stringify({ pod, space });
        expect(await answerOf(db, question, A), mix).toEqual(
          resolveAnswers([{ question, pod, space }])
        );
        // Another space, and what is kept in none: the pod alone.
        for (const elsewhere of [B, null])
          expect(await answerOf(db, question, elsewhere), mix).toEqual(
            resolveAnswers([{ question, pod }])
          );
        const holds = [
          ["in A", resolveAnswers([{ question, pod, space }])],
          ["in B", resolveAnswers([{ question, pod }])],
          ["in none", resolveAnswers([{ question, pod }])],
        ] as const;
        for (const answers of [["goes_ahead"], ["never", "asks_first"], []])
          expect(await listed(question, answers), `${mix} ${answers}`).toEqual(
            holds
              .filter(([, held]) => held && answers.includes(held.answer))
              .map(([name]) => name)
          );
        seen++;
      }
    expect(seen).toBe(9 * 5);
  });
});

describe("what the roles somebody holds say", () => {
  const of = (space: string | null, pod: string | null, workspaceId = A) =>
    roleAnswerOf(db, "record.delete", { space, pod }, workspaceId);
  const TEAMMATE: QuestionName = SILENT;

  it("a seat and a role in the pod are asked together", async () => {
    await put("pod", null, TEAMMATE, "never", "owner");
    await put("space", A, SEAT, "goes_ahead");
    expect(await of("editor", null)).toMatchObject({
      answer: "goes_ahead",
      from: "space",
    });
    expect(await of("editor", "teammate")).toMatchObject({
      answer: "never",
      from: "lock",
    });
  });

  it("an owner of the space goes ahead while nothing is said to their role in the pod", async () => {
    const ahead = { answer: "goes_ahead", from: "default" };
    expect(await of("owner", "teammate")).toMatchObject(ahead);
    expect(await of("owner", null)).toMatchObject(ahead);
    // Nothing said to other seats reaches them.
    await put("space", A, SEAT, "never");
    await put("pod", null, "space:admin/record.delete", "never", "owner");
    expect(await of("owner", "teammate")).toMatchObject(ahead);
  });

  it("the pod's word to Teammates holds an owner who is one, until their space gives its own", async () => {
    await put("pod", null, TEAMMATE, "never");
    expect(await of("owner", "teammate")).toMatchObject({
      answer: "never",
      from: "pod",
    });
    expect(await of("owner", "owner")).toMatchObject({ answer: "goes_ahead" });
    await put("space", A, TEAMMATE, "goes_ahead");
    expect(await of("owner", "teammate")).toMatchObject({
      answer: "goes_ahead",
      from: "space",
    });
    expect(await of("owner", "teammate", B)).toMatchObject({ answer: "never" });
  });

  it("without a seat nothing is said, and a word nobody knows is no right", async () => {
    expect(await of(null, "teammate")).toBeNull();
    expect(await of(null, "owner")).toBeNull();
    expect(await of(null, null)).toBeNull();
    expect(await of("guest", "owner")).toMatchObject({ answer: "never" });
  });
});

describe("what is refused", () => {
  const unknown = "space:editor/record.explode" as QuestionName;

  it("a question that is not in the list, and a list with an unknown answer", async () => {
    await expect(answerOf(db, unknown, A)).rejects.toThrow(/No such question/);
    expect(() => placeAnswerIs(things.workspaceId, unknown, [])).toThrow(
      /No such question/
    );
    expect(() => placeAnswerIs(things.workspaceId, SEAT, ["yes"])).toThrow(
      /has no answer yes/
    );
  });

  it("a read that fails is never the default", async () => {
    const without = new PGlite();
    expect(questionOf(SEAT).default).toBe("asks_first");
    await expect(answerOf(drizzle(without), SEAT, A)).rejects.toThrow();
  });

  it("two answers of one place, a space without its id, a pod with one", async () => {
    await put("pod", null, SEAT, "never");
    await expect(put("pod", null, SEAT, "goes_ahead")).rejects.toThrow(
      /place_answers_pod_uniq/
    );
    await put("space", A, SEAT, "never");
    await expect(put("space", A, SEAT, "goes_ahead")).rejects.toThrow(
      /place_answers_space_uniq/
    );
    await put("space", B, SEAT, "never");
    await expect(put("space", null, SEAT, "never")).rejects.toThrow(
      /place_answers_space_check/
    );
    await expect(put("pod", A, SILENT, "never")).rejects.toThrow(
      /place_answers_space_check/
    );
    await expect(put("pod", null, SILENT, "never", "editor")).rejects.toThrow(
      /place_answers_lock_check/
    );
  });
});

describe("a space that is deleted", () => {
  it("takes its answers with it, and leaves what was changed", async () => {
    const gone = "00000000-0000-4000-8000-0000000000ff";
    await client.query(`insert into workspaces (id) values ($1)`, [gone]);
    await put("space", gone, SEAT, "never");
    await client.query(
      `insert into place_answer_changes (place, workspace_id, question, answer_after, changed_by)
       values ('space', $1, $2, 'never', 'ann')`,
      [gone, SEAT]
    );
    await client.query(`delete from workspaces where id = $1`, [gone]);
    const left = async (table: "place_answers" | "place_answer_changes") =>
      (await db.execute(sql`select 1 from ${sql.identifier(table)}`)).rows
        .length;
    expect(await left("place_answers")).toBe(0);
    expect(await left("place_answer_changes")).toBe(1);
  });
});
