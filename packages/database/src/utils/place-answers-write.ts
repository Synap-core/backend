/**
 * THE writer of a pod's or a space's answers (`place_answers`), and of the
 * record of every change (`place_answer_changes`), in one transaction.
 *
 * WHO: an owner or admin of the space for the space, the pod's owner or an
 * admin for the pod, by the seat they hold themselves. Never an AI. The door
 * that calls this passes the signed-in person, and nobody a key stands for.
 *
 * LOCKS. The pod's owner or an admin may lock the pod's answer: spaces are not
 * looser than it. The owner of a space may lock its answer against the admins
 * there. What an owner locked, an admin of that place does not touch.
 */
import {
  questionOf,
  type Place,
  type QuestionName,
} from "@synap-core/types/place-answers";
import { and, eq, sql } from "drizzle-orm";
import type { db } from "../client-pg.js";
import {
  placeAnswerChanges,
  placeAnswers,
  type PlaceAnswer,
} from "../schema/place-answers.js";
import { users } from "../schema/users.js";
import { getWorkspaceMembership } from "./permissions.js";
import { podRoleOf } from "./pod-role.js";
import { getActingAgentUserId } from "./request-write-context.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Refused, in words for the person. Nothing was written. */
export class PlaceAnswerRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlaceAnswerRefusedError";
  }
}

export interface AnswerChange {
  question: QuestionName;
  /** The space; null for the pod. */
  workspaceId: string | null;
  /** Null: no answer of its own any more, and no lock. */
  answer: string | null;
  /** Left out: as it is. */
  locked?: boolean;
}

/** Changes one answer as `personId`. The row as it is now; null: none. */
export async function changePlaceAnswer(
  database: Pick<typeof db, "transaction">,
  change: AnswerChange,
  personId: string
): Promise<PlaceAnswer | null> {
  const { question, workspaceId, answer, locked } = change;
  const place: Place = workspaceId === null ? "pod" : "space";
  const { answers, places } = questionOf(question);
  if (!places.includes(place))
    throw new PlaceAnswerRefusedError(`This is not set for a ${place}.`);
  if (answer !== null && !answers.includes(answer))
    throw new PlaceAnswerRefusedError(`"${answer}" is not one of the answers.`);
  if (answer === null && locked)
    throw new PlaceAnswerRefusedError("A lock needs an answer to hold.");

  return database.transaction(async (tx) => {
    // The first change has no row to lock, so the place and question are.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`place-answer|${workspaceId ?? "pod"}|${question}`}))`
    );
    const role = await roleOfPerson(tx, personId, workspaceId);
    const here = and(
      eq(placeAnswers.question, question),
      eq(placeAnswers.place, place),
      workspaceId === null
        ? undefined
        : eq(placeAnswers.workspaceId, workspaceId)
    );
    const [before] = await tx.select().from(placeAnswers).where(here);

    if (before?.lockedBy === "owner" && role !== "owner")
      throw new PlaceAnswerRefusedError(
        `The owner of this ${place} has locked this. Only an owner can change it.`
      );
    if (locked && place === "space" && role !== "owner")
      throw new PlaceAnswerRefusedError(
        "Only an owner of the space can lock its answer."
      );
    if (place === "space" && answer !== null && answer !== before?.answer)
      await refuseBeyondLock(tx, question, answer);

    const lockedBy =
      answer === null || locked === false
        ? null
        : locked
          ? role
          : (before?.lockedBy ?? null);
    if (
      answer === (before?.answer ?? null) &&
      lockedBy === (before?.lockedBy ?? null)
    )
      return before ?? null;

    let after: PlaceAnswer | null = null;
    if (answer === null) await tx.delete(placeAnswers).where(here);
    else {
      const now = {
        answer,
        lockedBy,
        // A person's word: a template no longer speaks here.
        cameFrom: null,
        changedBy: personId,
        changedAt: new Date(),
      };
      [after = null] = before
        ? await tx.update(placeAnswers).set(now).where(here).returning()
        : await tx
            .insert(placeAnswers)
            .values({ place, workspaceId, question, ...now })
            .returning();
    }
    await tx.insert(placeAnswerChanges).values({
      place,
      workspaceId,
      question,
      answerBefore: before?.answer ?? null,
      answerAfter: answer,
      lockedBefore: before?.lockedBy ?? null,
      lockedAfter: lockedBy,
      changedBy: personId,
    });
    return after;
  });
}

/** Their own role there: an owner or an admin, a person, and no AI for them. */
async function roleOfPerson(
  tx: Tx,
  personId: string,
  workspaceId: string | null
): Promise<"owner" | "admin"> {
  const [person] = await tx
    .select({ userType: users.userType })
    .from(users)
    .where(eq(users.id, personId))
    .limit(1);
  if (person?.userType !== "human" || getActingAgentUserId())
    throw new PlaceAnswerRefusedError(
      "Only a person can change this, not an AI."
    );
  const role =
    workspaceId === null
      ? await podRoleOf(personId, tx as never)
      : (await getWorkspaceMembership(tx, workspaceId, personId))?.role;
  if (role === "owner" || role === "admin") return role;
  throw new PlaceAnswerRefusedError(
    workspaceId === null
      ? "Only the pod's owner and admins can change this."
      : "Only the space's owners and admins can change this."
  );
}

/** What the pod locked is a limit: a space may be stricter, never looser. */
async function refuseBeyondLock(
  tx: Tx,
  question: QuestionName,
  answer: string
): Promise<void> {
  const { answers } = questionOf(question);
  const [pod] = await tx
    .select({ answer: placeAnswers.answer, lockedBy: placeAnswers.lockedBy })
    .from(placeAnswers)
    .where(
      and(eq(placeAnswers.question, question), eq(placeAnswers.place, "pod"))
    );
  if (!pod?.lockedBy) return;
  if (answers.indexOf(answer) > Math.max(answers.indexOf(pod.answer), 0))
    throw new PlaceAnswerRefusedError(
      pod.lockedBy === "owner"
        ? "The pod's owner has locked this for every space. Ask them."
        : "An admin of the pod has locked this for every space. Ask them, or the pod's owner."
    );
}
