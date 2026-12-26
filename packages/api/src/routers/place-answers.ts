/**
 * What a role in a space may do, read and changed by a person: the doors of
 * the Permissions page over the one table for answers (`place_answers`).
 *
 *   forRole   the answers of one role in a space, for the acts a check reads
 *             (`ANSWERED_ROLE_ACTS`): the pod's, and each space's own where the
 *             reader is an owner or admin there;
 *   preview   before a change of the pod's answer: the spaces it holds in and
 *             those that keep an answer of their own, by name where the
 *             reader can open them, the rest as a number;
 *   change    one answer, its lock, or back to the default: the one writer
 *             (`changePlaceAnswer`) decides who may;
 *   history   the changes, newest first.
 *
 * A change is a person's, in their own session: a key, and an AI, are refused
 * (founder, 26 Dec 2026: never an AI). Whoever changed something is named only
 * to a reader who works with them; otherwise only the date is said.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  and,
  changePlaceAnswer,
  db,
  desc,
  eq,
  inArray,
  isNull,
  membershipHolderIds,
  ne,
  or,
  PlaceAnswerRefusedError,
  podRoleOf,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import {
  placeAnswerChanges,
  placeAnswers,
} from "@synap/database/schema";
import {
  ANSWERED_ROLE_ACTS,
  questionOf,
  SPACE_ANSWERING_ROLES,
  type QuestionName,
} from "@synap-core/types/place-answers";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { router, protectedProcedure } from "../trpc.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";

const roleInput = z.enum(SPACE_ANSWERING_ROLES);
const actInput = z.enum(ANSWERED_ROLE_ACTS);

/** Only a question of a role in a space, for an act a check reads. */
const questionInput = z
  .string()
  .refine(
    (name) =>
      SPACE_ANSWERING_ROLES.some((role) =>
        ANSWERED_ROLE_ACTS.some((act) => name === `${role}/${act}`)
      ),
    "No such setting."
  )
  .transform((name) => name as QuestionName);

const CHANGE_SIGNED_IN =
  "Only a person, signed in themselves, can change what a role may do. AIs have their own roles.";

/** The live spaces a person can open: their seats, never the pod's own. */
const seatsOf = (userId: string) =>
  db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        inArray(workspaceMembers.userId, membershipHolderIds(userId)),
        isNull(workspaces.archivedAt),
        or(
          isNull(workspaces.systemSlug),
          ne(workspaces.systemSlug, POD_ADMIN_SYSTEM_SLUG)
        )
      )
    )
    .orderBy(workspaces.name);

/**
 * The names a reader may be told: their own, and those of the people they
 * share a space with. A pod's owner and admins see every member.
 */
async function namesSeenBy(
  readerId: string,
  personIds: readonly string[]
): Promise<Map<string, string>> {
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return new Map();
  const readerSpaces = db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(inArray(workspaceMembers.userId, membershipHolderIds(readerId)));
  const seesAll = (await podRoleOf(readerId)) !== null;
  const shared = seesAll
    ? ids
    : (
        await db
          .selectDistinct({ id: workspaceMembers.userId })
          .from(workspaceMembers)
          .where(
            and(
              inArray(workspaceMembers.userId, ids),
              inArray(workspaceMembers.workspaceId, readerSpaces)
            )
          )
      ).map((row) => row.id);
  const seen = new Set([...shared, readerId]);
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, [...seen].filter((id) => ids.includes(id))));
  return new Map(
    rows
      .filter((row) => row.name?.trim())
      .map((row) => [row.id, row.name!.trim()])
  );
}

type Row = typeof placeAnswers.$inferSelect;

function said(row: Row | undefined, names: Map<string, string>) {
  return row
    ? {
        answer: row.answer,
        lockedBy: row.lockedBy,
        changedAt: row.changedAt,
        changedBy: names.get(row.changedBy) ?? null,
      }
    : null;
}

export const placeAnswersRouter = router({
  /** One role in a space: its answers for the acts a check reads. */
  forRole: protectedProcedure
    .input(z.object({ role: roleInput }))
    .query(async ({ ctx, input }) => {
      const [podRole, seats] = await Promise.all([
        podRoleOf(ctx.userId),
        seatsOf(ctx.userId),
      ]);
      const managed = seats.filter(
        (seat) => seat.role === "owner" || seat.role === "admin"
      );
      const questions = ANSWERED_ROLE_ACTS.map(
        (act) => `${input.role}/${act}` as QuestionName
      );
      const rows = await db
        .select()
        .from(placeAnswers)
        .where(
          and(
            inArray(placeAnswers.question, questions),
            or(
              eq(placeAnswers.place, "pod"),
              managed.length > 0
                ? inArray(
                    placeAnswers.workspaceId,
                    managed.map((seat) => seat.id)
                  )
                : undefined
            )
          )
        );
      const names = await namesSeenBy(
        ctx.userId,
        rows.map((row) => row.changedBy)
      );
      return {
        pod: {
          mayChange: podRole !== null,
          mayLock: podRole !== null,
          // What the pod's owner locked, only they lift.
          isOwner: podRole === "owner",
        },
        spaces: managed.map((seat) => ({
          id: seat.id,
          name: seat.name,
          mayChange: true,
          mayLock: seat.role === "owner",
        })),
        acts: ANSWERED_ROLE_ACTS.map((act) => {
          const question = `${input.role}/${act}` as QuestionName;
          const { answers, default: byDefault } = questionOf(question);
          const of = (workspaceId: string | null) =>
            rows.find(
              (row) =>
                row.question === question && row.workspaceId === workspaceId
            );
          return {
            act,
            question,
            answers,
            default: byDefault,
            pod: said(of(null), names),
            spaces: managed.map((seat) => ({
              id: seat.id,
              own: said(of(seat.id), names),
            })),
          };
        }),
      };
    }),

  /**
   * Before the pod's answer changes: where it will hold, and where a space
   * keeps its own. Spaces the reader cannot open are a number only.
   */
  preview: protectedProcedure
    .input(z.object({ question: questionInput }))
    .query(async ({ ctx, input }) => {
      const [seats, own, live] = await Promise.all([
        seatsOf(ctx.userId),
        db
          .select({
            workspaceId: placeAnswers.workspaceId,
            answer: placeAnswers.answer,
          })
          .from(placeAnswers)
          .where(
            and(
              eq(placeAnswers.question, input.question),
              eq(placeAnswers.place, "space")
            )
          ),
        db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(
            and(
              isNull(workspaces.archivedAt),
              or(
                isNull(workspaces.systemSlug),
                ne(workspaces.systemSlug, POD_ADMIN_SYSTEM_SLUG)
              )
            )
          ),
      ]);
      const keeps = new Map(own.map((row) => [row.workspaceId, row.answer]));
      const opened = new Set(seats.map((seat) => seat.id));
      return {
        holdsIn: seats
          .filter((seat) => !keeps.has(seat.id))
          .map(({ id, name }) => ({ id, name })),
        keepsOwn: seats
          .filter((seat) => keeps.has(seat.id))
          .map(({ id, name }) => ({ id, name, answer: keeps.get(id)! })),
        notOpened: live.filter((space) => !opened.has(space.id)).length,
      };
    }),

  /** One answer, its lock, or back to the default (`answer: null`). */
  change: protectedProcedure
    .input(
      z.object({
        question: questionInput,
        workspaceId: z.string().uuid().nullable(),
        answer: z.string().nullable(),
        locked: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, CHANGE_SIGNED_IN);
      try {
        const row = await changePlaceAnswer(db, input, ctx.userId);
        return { answer: row?.answer ?? null, lockedBy: row?.lockedBy ?? null };
      } catch (err) {
        if (err instanceof PlaceAnswerRefusedError)
          throw new TRPCError({ code: "FORBIDDEN", message: err.message });
        throw err;
      }
    }),

  /** The changes of one role's answers, the pod's and the reader's spaces'. */
  history: protectedProcedure
    .input(z.object({ role: roleInput, act: actInput }))
    .query(async ({ ctx, input }) => {
      const seats = await seatsOf(ctx.userId);
      const question = `${input.role}/${input.act}`;
      const rows = await db
        .select()
        .from(placeAnswerChanges)
        .where(
          and(
            eq(placeAnswerChanges.question, question),
            or(
              eq(placeAnswerChanges.place, "pod"),
              seats.length > 0
                ? inArray(
                    placeAnswerChanges.workspaceId,
                    seats.map((seat) => seat.id)
                  )
                : undefined
            )
          )
        )
        .orderBy(desc(placeAnswerChanges.changedAt))
        .limit(50);
      const names = await namesSeenBy(
        ctx.userId,
        rows.map((row) => row.changedBy)
      );
      const spaceName = new Map(seats.map((seat) => [seat.id, seat.name]));
      return rows.map((row) => ({
        id: row.id,
        place: row.place,
        space: row.workspaceId
          ? { id: row.workspaceId, name: spaceName.get(row.workspaceId) ?? null }
          : null,
        answerBefore: row.answerBefore,
        answerAfter: row.answerAfter,
        lockedBefore: row.lockedBefore,
        lockedAfter: row.lockedAfter,
        changedAt: row.changedAt,
        changedBy: names.get(row.changedBy) ?? null,
      }));
    }),
});
