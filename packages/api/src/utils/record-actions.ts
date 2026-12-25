/**
 * WHAT A ROLE MAY DO WITH A RECORD: one table, one question ({@link roleMay}).
 *
 * Two questions are kept apart. REACH, answered in code where it is asked
 * (`record-write-rule.ts`, `record-gate.ts`, `facet-write-gate.ts`): through
 * which ownership, space or project does this person come to this record? And
 * then, here: what may somebody with that role do with it? No gate names a
 * role itself. These are the DEFAULTS; a door asks by action, so they can be
 * set per pod, space or project later without a door changing.
 *
 * Not here: whose record it is (its owner may do all of it), and what an AI
 * may do, which is never more than its person.
 */

/** What is done, by name. */
export type RecordAction =
  /** Its fields, name, body, kind or home. */
  | "record.change"
  | "record.delete"
  | "record.restore"
  | "record.move"
  /** How it is shown. */
  | "record.look"
  /** Put back what a request changed, deleted or merged. */
  | "record.undo"
  | "record.status"
  /** A tool run writes its result back on it. */
  | "record.write_result"
  /** Note that a person does not want to be contacted. */
  | "record.opt_out"
  /** Lift that, or rewrite why. */
  | "record.opt_out_lift"
  /** File or move a record into a space. */
  | "record.place"
  | "role.add"
  | "role.change"
  | "role.remove"
  /** Say yes or no to what somebody asked. */
  | "request.decide"
  /** For the owner of the record: a change, or a deletion, where it is kept. */
  | "request.decide_own_change"
  | "request.decide_own_delete";

/** Where the role is held. `space`: the one the door reached the record by. */
export type RolePlace = "pod" | "space" | "project";

const EDITORS = ["owner", "admin", "editor"] as const;
const MANAGERS = ["owner", "admin"] as const;

/**
 * Who goes ahead. A role that is not named does not, and neither does anybody
 * in a place that is not named: only what a door reads is written here. The
 * `record.*` rows are about somebody else's record that is kept in no space;
 * for one kept in a space the governed gate still asks the seat there.
 */
export const RECORD_ACTION_DEFAULTS: Readonly<
  Record<RecordAction, Readonly<Partial<Record<RolePlace, readonly string[]>>>>
> = {
  "record.change": { pod: [] },
  "record.delete": { pod: MANAGERS },
  "record.restore": { pod: MANAGERS },
  "record.move": { pod: MANAGERS },
  "record.look": { pod: MANAGERS },
  "record.undo": { pod: MANAGERS },
  "record.status": { project: EDITORS },
  "record.write_result": { space: EDITORS, project: EDITORS },
  "record.opt_out": { space: EDITORS, project: EDITORS },
  "record.opt_out_lift": { pod: [] },
  "record.place": { space: EDITORS },
  "role.add": { project: EDITORS },
  // A role one space keeps is its editors'; a shared one a pod admin's.
  "role.change": { pod: MANAGERS, space: EDITORS },
  "role.remove": { pod: MANAGERS, space: EDITORS },
  "request.decide": { space: MANAGERS },
  "request.decide_own_change": { space: EDITORS },
  "request.decide_own_delete": { space: MANAGERS },
};

/** The roles that go ahead with `action` in `place`, for a read in SQL. */
export function rolesThatMay(
  action: RecordAction,
  place: RolePlace
): readonly string[] {
  return RECORD_ACTION_DEFAULTS[action][place] ?? [];
}

/** Does this role go ahead with `action` in `place`? No role: no. */
export function roleMay(
  role: string | null | undefined,
  action: RecordAction,
  place: RolePlace
): boolean {
  return Boolean(role) && rolesThatMay(action, place).includes(role!);
}
