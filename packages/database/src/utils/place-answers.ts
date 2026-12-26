/**
 * THE read of the answers a pod or a space gives (`place_answers`). Which one
 * holds is `resolveAnswers` (`@synap-core/types/place-answers`): the space's,
 * else the pod's, else the default, and never looser than what the pod locked.
 *
 * No answer opens what somebody cannot read: ask after the read floor. A read
 * that fails THROWS; it is never a default. In a transaction it also ends that
 * transaction, so whoever must go on without the answer asks before it begins.
 * Nothing is cached: a change counts from the next read.
 */
import {
  ANSWERING_ROLES,
  questionOf,
  resolveAnswers,
  type AnsweringRole,
  type QuestionName,
  type Resolved,
  type RoleAct,
} from "@synap-core/types/place-answers";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { placeAnswers } from "../schema/place-answers.js";

/**
 * What holds in this space, or null when nothing answers. `workspaceId` null:
 * something in no space, so the pod alone answers. Several questions are asked
 * together only for somebody who holds several roles ({@link roleAnswerOf}).
 */
export async function answerOf(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  questions: QuestionName | readonly QuestionName[],
  workspaceId: string | null
): Promise<Resolved | null> {
  const asked = [questions].flat() as QuestionName[];
  asked.forEach(questionOf);
  const rows: Array<{
    place: "pod" | "space";
    question: string;
    answer: string;
    lockedBy: string | null;
  }> = await database
    .select({
      place: placeAnswers.place,
      question: placeAnswers.question,
      answer: placeAnswers.answer,
      lockedBy: placeAnswers.lockedBy,
    })
    .from(placeAnswers)
    .where(
      and(
        inArray(placeAnswers.question, asked),
        workspaceId === null
          ? eq(placeAnswers.place, "pod")
          : or(
              eq(placeAnswers.place, "pod"),
              eq(placeAnswers.workspaceId, workspaceId)
            )
      )
    );
  return resolveAnswers(
    asked.map((question) => {
      const said = (place: "pod" | "space") => {
        const row = rows.find(
          (r) => r.place === place && r.question === question
        );
        return row && { answer: row.answer, locked: row.lockedBy !== null };
      };
      return { question, pod: said("pod"), space: said("space") };
    })
  );
}

/**
 * The same for a list: is the answer one of `answers`, for the space in this
 * column? A row in no space gets the pod's answer; it is never dropped unseen.
 * Neither side depends on the row, so each is read once per statement. AND it
 * with the read floor.
 *
 * ONE question. The answers of two roles cannot be put together from two of
 * these ("the nearest, else the stricter" is neither AND nor OR).
 *
 * Where nothing answers it matches nothing: a silent question is in no list, so
 * "unless never" must not be written as a list of the other answers.
 */
export function placeAnswerIs(
  workspaceIdColumn: AnyPgColumn,
  question: QuestionName,
  answers: readonly string[]
): SQL {
  const { answers: scale, default: byDefault } = questionOf(question);
  const unknown = answers.filter((answer) => !scale.includes(answer));
  if (unknown.length > 0)
    throw new Error(`${question} has no answer ${unknown.join(", ")}`);
  // Ranks, from 1 = the strictest. A word that is no answer is read as that.
  const rank = (alias: SQL) =>
    sql`COALESCE(array_position(ARRAY[${sql.join(
      scale.map((word) => sql`${word}`),
      sql`, `
    )}]::text[], ${alias}.answer), 1)`;
  const wanted = sql.join(
    answers.map((answer) => sql`${scale.indexOf(answer) + 1}`),
    sql`, `
  );
  if (answers.length === 0) return sql`false`;
  // Silent is no answer: NULL, which is in no list.
  const silent =
    byDefault === null
      ? sql`NULL::int`
      : sql`${scale.indexOf(byDefault) + 1}::int`;
  const pod = sql`(SELECT ${rank(sql`p`)} AS rank, p.locked_by IS NOT NULL AS locked
    FROM place_answers p WHERE p.place = 'pod' AND p.question = ${question})`;
  return sql`CASE WHEN ${workspaceIdColumn} IS NULL
    THEN COALESCE(COALESCE((SELECT pod.rank FROM ${pod} pod), ${silent}) IN (${wanted}), false)
    ELSE ${workspaceIdColumn} IN (
      SELECT w.id FROM workspaces w
        LEFT JOIN place_answers s
          ON s.place = 'space' AND s.workspace_id = w.id AND s.question = ${question}
        LEFT JOIN ${pod} pod ON true
       WHERE LEAST(
         CASE WHEN s.id IS NOT NULL THEN ${rank(sql`s`)} ELSE COALESCE(pod.rank, ${silent}) END,
         CASE WHEN pod.locked THEN pod.rank END
       ) IN (${wanted}))
    END`;
}

/** What somebody holds: their word on the seat, and their role in the pod. */
export interface HeldRoles {
  space: string | null;
  pod: string | null;
}

/**
 * What the roles somebody holds say about an act, or null when they say nothing
 * (then their reach decides alone).
 *
 * THE place an owner is known. An owner's seat, and the pod's owner, are not
 * asked, so nobody can take their answer away. An owner of a space goes ahead
 * there, unless something is said to the role they hold in the pod.
 */
export async function roleAnswerOf(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  act: RoleAct,
  held: HeldRoles,
  workspaceId: string | null
): Promise<Resolved | null> {
  const roles = [
    held.space && `space:${held.space}`,
    held.pod && `pod:${held.pod}`,
  ].filter((role) => role && !role.endsWith(":owner")) as string[];
  // A word nobody knows is no right.
  if (!roles.every((role) => ANSWERING_ROLES.includes(role as AnsweringRole)))
    return { answer: "never", from: "default", own: null };
  const said =
    roles.length > 0
      ? await answerOf(
          database,
          roles.map((role) => `${role as AnsweringRole}/${act}` as const),
          workspaceId
        )
      : null;
  return (
    said ??
    (held.space === "owner"
      ? { answer: "goes_ahead", from: "default", own: null }
      : null)
  );
}
