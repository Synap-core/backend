/**
 * WHAT A PERSON'S ROLES ANSWER for a named act on a record kept in a space:
 * it goes ahead, it asks first, or never (permission model, step 1 b).
 *
 * Two roles answer: the one on their seat in the space, and the one they hold
 * in the pod. The stricter answer holds. The answers are stored
 * (`grant_roles`, scope `people`, 0585), so they can be changed without a gate
 * changing; an owner's are fixed here, so nobody can lock a pod or a space.
 *
 * Somebody with a seat in the space and none in the pod is not a Teammate:
 * the pod says nothing about them, and the space alone answers.
 *
 * An agent answers for its person, in the pod as in the space: asked as
 * itself, it is held to what its person's roles say.
 *
 * One statement per question. A read that fails, or a built-in row that is
 * missing, THROWS: it never falls back to an answer written in code.
 */
import { sql } from "drizzle-orm";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { membershipHolderIds } from "./owner-person.js";

export const ROLE_ANSWERS = ["goes_ahead", "asks_first", "never"] as const;
export type RoleAnswer = (typeof ROLE_ANSWERS)[number];

/** The acts on a record a role in a space answers. */
export const SEAT_ACTS = [
  "record.create",
  "record.change",
  "record.delete",
  "record.restore",
  "record.move",
  "record.status",
  "record.look",
  "record.merge",
  "role.add",
  "role.change",
  "role.remove",
] as const;
export type SeatAct = (typeof SEAT_ACTS)[number];

/**
 * The act a governed write on a record is, for the role on the seat to answer;
 * null when it is no act on a record, or not a seat's to answer (deleting for
 * good is a pod admin's).
 */
export function seatActOf(write: {
  subjectType: string;
  action: string;
  data?: Record<string, unknown> | null;
}): SeatAct | null {
  switch (`${write.subjectType}/${write.action}`) {
    case "entity/create":
    case "entity/capture.graph":
    case "entity/import.graph":
      return "record.create";
    case "entity/update":
      // A move to another space is filed under this key too.
      return write.data?.toWorkspaceId ? "record.move" : "record.change";
    case "entity/update_pack":
      return "record.change";
    case "entity/transition":
      return "record.status";
    case "entity/delete":
      return "record.delete";
    case "entity/restore":
      return "record.restore";
    case "entity/renderer.set":
      return "record.look";
    case "entity/merge":
      return "record.merge";
    case "facet/attach":
      return "role.add";
    case "facet/update":
      return "role.change";
    case "facet/detach":
      return "role.remove";
    default:
      return null;
  }
}

/** The built-in roles that carry stored answers. An owner's need none. */
export const BUILT_IN_ROLES = [
  "pod:admin",
  "pod:teammate",
  "space:admin",
  "space:editor",
  "space:viewer",
] as const;

type Answers = Record<string, string>;

export interface HeldRoles {
  /** The word on the seat in the space; null: no seat. */
  space: string | null;
  /** Is the seat `userId`'s own? An agent's is its person's. */
  own: boolean;
  /** The role in the pod; null: no seat in the pod. */
  pod: "owner" | "admin" | "teammate" | null;
  /** Every built-in role's answers, by the seat that holds it. */
  answers: Record<string, Answers>;
}

/** The answers cannot be read: refuse, and say it could not be checked. */
export class RoleAnswersMissingError extends Error {
  constructor(readonly role: string) {
    super(
      `What the role "${role}" may do could not be read, so this was not checked. Nothing was written.`
    );
    this.name = "RoleAnswersMissingError";
  }
}

/** What `userId` holds in this space and in the pod, in one statement. */
export async function loadHeldRoles(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  args: { userId: string; workspaceId: string }
): Promise<HeldRoles> {
  const holders = membershipHolderIds(args.userId);
  const result = await database.execute(sql`
    SELECT
      (SELECT jsonb_build_object('role', m.role, 'own', m.user_id = ${args.userId})
         FROM workspace_members m
        WHERE m.workspace_id = ${args.workspaceId} AND m.user_id IN ${holders}
        LIMIT 1) AS seat,
      COALESCE(
        (SELECT m.role FROM workspace_members m
           JOIN workspaces w ON w.id = m.workspace_id
          WHERE w.system_slug = ${POD_ADMIN_SYSTEM_SLUG} AND w.archived_at IS NULL
            AND m.user_id IN ${holders} AND m.role IN ('owner', 'admin')
          LIMIT 1),
        (SELECT 'teammate' FROM pod_members p
          WHERE p.user_id IN ${holders} AND p.removed_at IS NULL
          LIMIT 1)
      ) AS pod,
      (SELECT jsonb_object_agg(g.held_as, g.answers) FROM grant_roles g
        WHERE g.scope = 'people' AND g.held_as IS NOT NULL
          AND g.archived_at IS NULL) AS answers`);
  // postgres.js returns the rows; the PGlite driver wraps them.
  const [row] = (Array.isArray(result) ? result : result.rows) as Array<{
    seat: { role: string; own: boolean } | null;
    pod: HeldRoles["pod"];
    answers: HeldRoles["answers"] | null;
  }>;
  return {
    space: row?.seat?.role ?? null,
    own: row?.seat?.own ?? false,
    pod: row?.pod ?? null,
    answers: row?.answers ?? {},
  };
}

const read = (answer: string | undefined): RoleAnswer | null =>
  (ROLE_ANSWERS as readonly string[]).includes(answer ?? "")
    ? (answer as RoleAnswer)
    : null;

function answersOf(held: HeldRoles, role: string): Answers {
  const answers = held.answers[role];
  if (!answers) throw new RoleAnswersMissingError(role);
  return answers;
}

/** Of two answers, the one that allows less. */
export const stricter = (a: RoleAnswer, b: RoleAnswer): RoleAnswer =>
  ROLE_ANSWERS.indexOf(a) >= ROLE_ANSWERS.indexOf(b) ? a : b;

/**
 * The answer for `act`, or null without a seat in the space (the caller says
 * so in its own words). `seat` overrides the word on the seat: an agent acts
 * through its person's, at most as an editor.
 */
export function answerFor(
  held: HeldRoles,
  act: SeatAct,
  seat: string | null = held.space
): RoleAnswer | null {
  if (!seat) return null;
  // A named act the place gives no answer for is not allowed.
  const place =
    seat === "owner"
      ? "goes_ahead"
      : (read(answersOf(held, `space:${seat}`)[act]) ?? "never");
  if (held.pod === null || held.pod === "owner") return place;
  // The pod's role may stay silent: then the place alone answers.
  const pod = read(answersOf(held, `pod:${held.pod}`)[act]);
  return pod ? stricter(place, pod) : place;
}

/** The built-in roles without a row: empty on a pod that is well. */
export async function missingBuiltInRoles(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any
): Promise<string[]> {
  const result = await database.execute(sql`
    SELECT held_as FROM grant_roles
     WHERE scope = 'people' AND archived_at IS NULL AND answers IS NOT NULL`);
  const rows = (Array.isArray(result) ? result : result.rows) as Array<{
    held_as: string;
  }>;
  const there = new Set(rows.map((r) => r.held_as));
  return BUILT_IN_ROLES.filter((role) => !there.has(role));
}
