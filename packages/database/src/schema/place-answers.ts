/**
 * The answers a pod or a space gives (0594), and every change of one. The ONE
 * home of settings that decide what people and AIs may do: the questions, their
 * defaults and which answer holds are `@synap-core/types/place-answers`.
 *
 * A row is there only where somebody changed a default. Read through
 * `utils/place-answers.ts`, never directly: a lock and the order of the places
 * are part of the answer.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";

export const placeAnswers = pgTable(
  "place_answers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** `pod` or `space`. */
    place: text("place").$type<"pod" | "space">().notNull(),
    /** The space; NULL for the pod. */
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    question: text("question").notNull(),
    answer: text("answer").notNull(),
    /** Who locked it, by their role there; NULL = not locked. */
    lockedBy: text("locked_by").$type<"owner" | "admin">(),
    /** The template it came with; NULL once a person changed it. */
    cameFrom: text("came_from"),
    /** The person (`users.id`). */
    changedBy: text("changed_by").notNull(),
    changedAt: timestamp("changed_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    podUniq: uniqueIndex("place_answers_pod_uniq")
      .on(t.question)
      .where(sql`${t.place} = 'pod'`),
    spaceUniq: uniqueIndex("place_answers_space_uniq")
      .on(t.question, t.workspaceId)
      .where(sql`${t.place} = 'space'`),
    workspaceIdx: index("place_answers_workspace_idx").on(t.workspaceId),
    placeCheck: check(
      "place_answers_place_check",
      sql`${t.place} IN ('pod', 'space')`
    ),
    spaceCheck: check(
      "place_answers_space_check",
      sql`(${t.place} = 'space') = (${t.workspaceId} IS NOT NULL)`
    ),
    lockCheck: check(
      "place_answers_lock_check",
      sql`${t.lockedBy} IN ('owner', 'admin')`
    ),
  })
);

/** Append only. NULL before or after: there was, or is, no answer of its own. */
export const placeAnswerChanges = pgTable(
  "place_answer_changes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    place: text("place").$type<"pod" | "space">().notNull(),
    /** No foreign key: what was changed outlives the space. */
    workspaceId: uuid("workspace_id"),
    question: text("question").notNull(),
    answerBefore: text("answer_before"),
    answerAfter: text("answer_after"),
    lockedBefore: text("locked_before"),
    lockedAfter: text("locked_after"),
    cameFrom: text("came_from"),
    changedBy: text("changed_by").notNull(),
    changedAt: timestamp("changed_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    placeIdx: index("place_answer_changes_place_idx").on(
      t.workspaceId,
      t.question,
      t.changedAt
    ),
  })
);

export type PlaceAnswer = typeof placeAnswers.$inferSelect;
export type PlaceAnswerChange = typeof placeAnswerChanges.$inferSelect;
