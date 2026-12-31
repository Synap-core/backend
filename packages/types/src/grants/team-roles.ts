/**
 * TEAM ROLES: a role given to people (founder, 29 Dec 2026: "we just give
 * roles, and anyone can create its own role"). A team role is a row of the
 * one Roles list (`grant_roles`, `for_people`) that a person's seat points to.
 * Design: pod document 0c7c93e2 ("Team roles that anyone can make and
 * templates can ship").
 *
 *  - Its PERMISSIONS are the same grammar as a key's (`grammar.ts`).
 *  - Its BASE is the member role it sits on (`teamRoleBase`): the lowest of
 *    Viewer, Editor, Admin whose permissions cover it. Giving the role writes
 *    the base into the seat's `role`, so every role check reads the seat's
 *    `role` alone.
 *  - Its ACTS are its answers ("may it delete a record?"): never, asks first,
 *    goes ahead. An act it does not name takes its base's default
 *    (`defaultRoleAnswer`). A role
 *    means the same everywhere: there are no per-place answers; a place is only
 *    where a role is GIVEN (pod, space or project; the nearest seat wins).
 *  - An OWNER is never limited: the Owner row has no answers to change.
 *
 * The vocabulary of acts and answers is the one `ANSWERED_ROLE_ACTS` names.
 *
 * INTERACTION acts (post, comment, start a session, answer): the Viewer base
 * never interacts, the Member row (on the Viewer base) goes ahead. A viewer
 * only views; a member interacts.
 *
 * Pure: safe in the pod, the browser, relay and the CLI.
 */

import { permissionWithin } from "./algebra.js";
import {
  GRANT_SUBJECT_CATALOG,
  GRANT_SUBJECTS_NOT_OFFERED,
} from "./catalog.js";
import { GRANT_ACTIONS, GRANT_GATE_ACTIONS } from "./grammar.js";
import {
  MEMBER_ROLES,
  memberRolePermissions,
  type MemberRole,
} from "./member-roles.js";

/** The five rows every pod has (seeded by migration 0597). */
export const TEAM_ROLE_SYSTEM_KEYS = [
  "owner",
  "admin",
  "editor",
  "viewer",
  "member",
] as const;
export type TeamRoleSystemKey = (typeof TEAM_ROLE_SYSTEM_KEYS)[number];

export function isTeamRoleSystemKey(key: string): key is TeamRoleSystemKey {
  return (TEAM_ROLE_SYSTEM_KEYS as readonly string[]).includes(key);
}

/** Where a team role came from. */
export const TEAM_ROLE_ORIGINS = ["system", "template", "person"] as const;
export type TeamRoleOrigin = (typeof TEAM_ROLE_ORIGINS)[number];

/** What a role says about an act, from the strictest to the loosest. */
export const ROLE_ANSWERS = ["never", "asks_first", "goes_ahead"] as const;
export type RoleAnswer = (typeof ROLE_ANSWERS)[number];

export function isRoleAnswer(word: string): word is RoleAnswer {
  return (ROLE_ANSWERS as readonly string[]).includes(word);
}

/** Every act a role may one day answer for. */
export const ROLE_ACTS = [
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
  "message.post",
  "comment.create",
  "session.start",
  "ask.answer",
  "proposal.approve",
  /**
   * Managing a space: its agents, and making a cell version live. What a
   * member role's "manage" means.
   */
  "space.manage",
] as const;
export type RoleAct = (typeof ROLE_ACTS)[number];

/**
 * The acts a check reads today. Only these may be stored on a role: an answer
 * nothing reads would change nothing. A tripwire pins that each one has a
 * reader (`answered-acts-have-a-check.test.ts`); an act joins the list with
 * its check.
 *
 * Three are the levels the member roles' old permission table spoke of
 * (`ACT_OF_PERMISSION`, below): changing things ("write"), deleting
 * ("delete"), managing the space ("manage"). Reading is no act: every seat
 * reads, and a role narrows reading through its permissions.
 */
export const ANSWERED_ROLE_ACTS = [
  "record.change",
  "record.delete",
  "message.post",
  "comment.create",
  "session.start",
  "ask.answer",
  "proposal.approve",
  "space.manage",
] as const satisfies readonly RoleAct[];

/**
 * The INTERACTION acts (founder, 29 Dec 2026: "viewer can only view, member
 * can interact"): posting a message, commenting, starting a session, answering
 * a session's question. An interaction is allowed or not: "asks first" is no
 * answer for it (no ask flow exists), so a role may only say never or goes
 * ahead. A viewer never interacts; the Member row goes ahead.
 */
export const INTERACTION_ROLE_ACTS = [
  "message.post",
  "comment.create",
  "session.start",
  "ask.answer",
] as const satisfies readonly RoleAct[];
export type InteractionRoleAct = (typeof INTERACTION_ROLE_ACTS)[number];

export function isInteractionRoleAct(act: string): act is InteractionRoleAct {
  return (INTERACTION_ROLE_ACTS as readonly string[]).includes(act);
}

/**
 * The acts with NO ASK: yes or no, never "asks first" (no ask flow exists for
 * them). The interaction acts, and approving a request (`proposal.approve`:
 * the space's approval policy decides which seats approve, this act only
 * narrows it, so a role either may or may not).
 */
export const NO_ASK_ROLE_ACTS = [
  ...INTERACTION_ROLE_ACTS,
  "proposal.approve",
] as const satisfies readonly RoleAct[];

export function isNoAskRoleAct(act: string): boolean {
  return (NO_ASK_ROLE_ACTS as readonly string[]).includes(act);
}

/** The act approving a request is, on a team role. The one name. */
export const APPROVE_ACT = "proposal.approve" as const satisfies RoleAct;

export type AnsweredRoleAct = (typeof ANSWERED_ROLE_ACTS)[number];

export function isAnsweredRoleAct(act: string): act is AnsweredRoleAct {
  return (ANSWERED_ROLE_ACTS as readonly string[]).includes(act);
}

/**
 * The act each level of the member roles' old permission table is now asked
 * as (`requiredPermissionFor`, `@synap/governance-policy`, still names a
 * write's level). Reading is no act: every seat reads (null), and a role
 * narrows reading through its permissions, never an answer.
 */
export const ACT_OF_PERMISSION = {
  read: null,
  write: "record.change",
  delete: "record.delete",
  manage: "space.manage",
} as const satisfies Record<
  "read" | "write" | "delete" | "manage",
  AnsweredRoleAct | null
>;

/** A role's answers, by act. An act it does not name takes its base's. */
export type TeamRoleActs = Partial<Record<RoleAct, RoleAnswer>>;

/**
 * What the Editor row holds beyond what its member role changes: deleting a
 * record, which an editor ASKS FIRST for (`defaultRoleAnswer`; the row also
 * says so in its acts). So a role copied from Editor asks before deleting,
 * rather than being refused for lacking the permission: the act decides a
 * deletion, a missing permission refuses only a role that really lacks it.
 */
export const EDITOR_ASKS_FIRST_PERMISSIONS = ["entity.*.delete"] as const;

/**
 * What a system row says in its acts (seeded by 0597): Editor asks first for
 * deleting a record; Member goes ahead for every interaction act (its base,
 * Viewer, never interacts); the others say nothing and take their base's.
 */
export function systemRoleActs(key: TeamRoleSystemKey): TeamRoleActs {
  if (key === "editor") return { "record.delete": "asks_first" };
  if (key === "member")
    return Object.fromEntries(
      INTERACTION_ROLE_ACTS.map((act) => [act, "goes_ahead" as const])
    );
  return {};
}

/**
 * A system row's permissions (seeded by 0597): its member role's
 * (`memberRolePermissions`), and for Editor the deletion it asks first for.
 */
export function systemRolePermissions(key: TeamRoleSystemKey): string[] {
  const permissions = memberRolePermissions(key);
  return key === "editor"
    ? [...permissions, ...EDITOR_ASKS_FIRST_PERMISSIONS]
    : permissions;
}

/** Member roles from the lowest, the order a base is looked for in. */
const BASES_LOWEST_FIRST = ["viewer", "editor", "admin"] as const;

/**
 * The member role a team role sits on: the lowest of Viewer, Editor, Admin
 * whose permissions cover every one of `permissions`. Never Owner: a role a
 * person makes does not make an owner (Admin's permissions cover everything).
 * No permissions at all sits on Viewer.
 */
export function teamRoleBase(
  permissions: readonly string[]
): Exclude<MemberRole, "owner"> {
  for (const base of BASES_LOWEST_FIRST) {
    const covered =
      base === "editor"
        ? systemRolePermissions("editor")
        : memberRolePermissions(base);
    if (permissions.every((p) => permissionWithin(p, covered))) return base;
  }
  return "admin";
}

/**
 * What a base answers for an act when the role says nothing. An owner goes
 * ahead. An admin and an editor go ahead, but deleting asks first (only an
 * owner deletes without asking; founder decision c941f5e8 keeps that the last
 * switch), and an editor asks first to manage the space (`space.manage`). A
 * viewer never changes or deletes a record (`VIEWER_NEVER_ACTS`), never
 * interacts (an interaction act: posting, commenting, starting a session,
 * answering) and never approves: "viewer can only view, member can interact"
 * (founder, 29 Dec 2026). It asks first for the rest. Admin and editor go
 * ahead for interaction acts.
 *
 * THE one table of what a member role may do: every role check reads it,
 * through the role a person holds (`teamRoleAllows`, `@synap/database`).
 *
 * Pinned by `team-roles.test.ts`: a default never becomes looser by a release,
 * since a default changed here changes what people may do on every pod.
 */
export function defaultRoleAnswer(base: MemberRole, act: RoleAct): RoleAnswer {
  switch (base) {
    case "owner":
      return "goes_ahead";
    case "admin":
      return act === "record.delete" ? "asks_first" : "goes_ahead";
    case "editor":
      return act === "record.delete" || act === "space.manage"
        ? "asks_first"
        : "goes_ahead";
    case "viewer":
      return isInteractionRoleAct(act) || isViewerNeverAct(act)
        ? "never"
        : "asks_first";
  }
}

/**
 * The acts a role on Viewer never does, by default and whatever is stored on
 * it ("viewer can only view", founder, 29 Dec 2026): changing or deleting a
 * record, and approving. Its write is refused in words, never filed as a
 * request.
 */
export const VIEWER_NEVER_ACTS = [
  "record.change",
  "record.delete",
  APPROVE_ACT,
] as const satisfies readonly RoleAct[];

function isViewerNeverAct(act: RoleAct): boolean {
  return (VIEWER_NEVER_ACTS as readonly string[]).includes(act);
}

/**
 * THE ONE LINE that says what a viewer's seat NOBODY CHOSE does until an owner
 * answers for it (`isUnchosenViewer`, `@synap/database`): a seat, or an open
 * invite, from before team roles.
 *
 *  - `as_before`: in a space it takes part, and a change it makes or a session
 *    it starts is filed for review; on a project it limits nothing.
 *  - `views`: it only views, as a Viewer somebody chose does from the first
 *    minute whatever this says.
 *  - `members`: it is a Member. The next start writes that role on each such
 *    seat and open invite; nobody is asked, so there is no message to an owner
 *    and no list to answer.
 *
 * An object, so a test asks each (it puts back what it found).
 */
export const UNCHOSEN_VIEWERS: { until: UnchosenViewers } = {
  until: "as_before",
};
export type UnchosenViewers = (typeof UNCHOSEN_VIEWER_CHOICES)[number];
/** The three, for a test to run through. */
export const UNCHOSEN_VIEWER_CHOICES = [
  "as_before",
  "views",
  "members",
] as const;

/** The default row such a seat holds, for the checks and for the role picker. */
export function unchosenViewerKey(
  place: "space" | "project"
): "member" | "viewer" {
  if (UNCHOSEN_VIEWERS.until === "members") return "member";
  return UNCHOSEN_VIEWERS.until === "as_before" && place === "space"
    ? "member"
    : "viewer";
}

/**
 * What the MEMBER row asks first for: a member interacts, and a change they
 * make to a record, or their AI makes for them, waits for a yes. Its base,
 * Viewer, never changes one.
 */
export const MEMBER_ASKS_FIRST_ACTS = [
  "record.change",
  "record.delete",
] as const satisfies readonly RoleAct[];

const memberAsksFirst = (
  systemKey: string | null | undefined,
  act: RoleAct
): boolean =>
  systemKey === "member" &&
  (MEMBER_ASKS_FIRST_ACTS as readonly string[]).includes(act);

/**
 * The loosest answer a role on `base` can give for an act: a role never
 * widens past its base member role (founder, 29 Dec 2026). An owner, admin
 * and editor base carry anything (the owner may let such a role delete without
 * asking). A viewer base carries at most "asks_first" for a record act, but may
 * go ahead for an interaction act: the Member row sits on Viewer and interacts.
 * A viewer base never changes or deletes a record, nor approves
 * (`VIEWER_NEVER_ACTS`: at most "never").
 */
export function maxRoleAnswer(
  base: MemberRole,
  act: RoleAct,
  systemKey?: string | null
): RoleAnswer {
  if (memberAsksFirst(systemKey, act)) return "asks_first";
  if (base === "viewer" && isViewerNeverAct(act)) return "never";
  if (base === "viewer" && !isInteractionRoleAct(act)) return "asks_first";
  return "goes_ahead";
}

/** A role as the answer reads it. */
export interface AnsweringTeamRole {
  base: MemberRole;
  acts: TeamRoleActs | null | undefined;
  systemKey?: string | null;
}

/**
 * What a role answers for an act: its own answer, else its base's default. An
 * Owner row is never limited, whatever is stored on it. A stored word that is
 * no answer reads as the strictest ("never"): a word nobody knows is no right.
 * A stored answer looser than its base can carry reads as the base's loosest
 * (`maxRoleAnswer`): stored data never widens a role past its base.
 */
export function roleAnswer(role: AnsweringTeamRole, act: RoleAct): RoleAnswer {
  if (role.systemKey === "owner" || role.base === "owner") return "goes_ahead";
  const said = role.acts?.[act];
  if (said === undefined || said === null)
    return memberAsksFirst(role.systemKey, act)
      ? "asks_first"
      : defaultRoleAnswer(role.base, act);
  if (!isRoleAnswer(said)) return "never";
  const max = maxRoleAnswer(role.base, act, role.systemKey);
  return answerWithin(said, max) ? said : max;
}

/** The stricter of two answers. */
export function stricterAnswer(a: RoleAnswer, b: RoleAnswer): RoleAnswer {
  return answerWithin(a, b) ? a : b;
}

/** Is answer `inner` no looser than `outer`? */
export function answerWithin(inner: RoleAnswer, outer: RoleAnswer): boolean {
  return ROLE_ANSWERS.indexOf(inner) <= ROLE_ANSWERS.indexOf(outer);
}

/**
 * Where a role is given: the pod, a space or a project. The seat's `role`
 * column speaks a different list at each place.
 */
export type TeamRolePlaceKind = "pod" | "space" | "project";

/**
 * The seat role that carries a base at a place, or null when that place has
 * no seat for it:
 *  - a space seat holds owner, admin, editor or viewer: the base itself;
 *  - a project seat holds owner, editor or viewer: no admin;
 *  - a pod seat holds owner, admin or member: Editor and Viewer are member.
 */
export function seatRoleOfBase(
  base: MemberRole,
  place: TeamRolePlaceKind
): string | null {
  if (place === "space") return base;
  if (place === "project") return base === "admin" ? null : base;
  return base === "owner" || base === "admin" ? base : "member";
}

/**
 * The system row a seat holds when it points to none: the seat's role, read
 * at its place. A pod seat's `member` is the Member row; a project `guest`, or
 * any role the pod does not know, is the Viewer row (it never widens).
 */
export function systemKeyOfSeatRole(
  seatRole: string,
  place: TeamRolePlaceKind
): TeamRoleSystemKey {
  if (place === "pod" && seatRole === "member") return "member";
  if (
    seatRole === "owner" ||
    seatRole === "admin" ||
    seatRole === "editor" ||
    seatRole === "viewer"
  )
    return seatRole;
  return "viewer";
}

/** The base of a system row. */
export function baseOfSystemKey(key: TeamRoleSystemKey): MemberRole {
  return key === "member" ? "viewer" : key;
}

/**
 * THE switch for hidden fields (a role's `cannot_see`): off, hidden fields
 * arrive in a later change. One place, read by every part that shows, applies
 * or answers a hidden field: the role pages hide their section, the write
 * door refuses in plain words, the template apply leaves a declared hidden
 * field unapplied, and the readers behave as if no role hid a field. Values
 * already stored stay stored, and apply once the switch is on. Turning them on again is this one line, pinned
 * by `hidden-fields-switch.tripwire.test.ts` (screen and door read the same).
 */
export const HIDDEN_FIELDS = { enabled: false };

/** What the write door says while hidden fields are off. */
export const HIDDEN_FIELDS_LATER = "Hidden fields arrive in a later change.";

// ═══ What a role EFFECTIVELY permits ════════════════════════════════════════

/** Does a role name this resource: `*`, or any permission on its subject? */
export function namesSubject(
  permissions: readonly string[],
  subject: string
): boolean {
  return permissions.some((p) => p === "*" || p.split(".")[0] === subject);
}

/** The part of a role that says what it permits. */
export interface PermittingTeamRole {
  permissions: readonly string[];
  base: MemberRole;
}

/** The resources a role may answer for: the catalog's, and any a role or its base names. */
function resourcesOf(...roles: PermittingTeamRole[]): string[] {
  return [
    ...new Set([
      ...GRANT_SUBJECT_CATALOG.map((s) => s.subject),
      ...Object.keys(GRANT_SUBJECTS_NOT_OFFERED),
      ...roles
        .flatMap((r) => [...r.permissions, ...memberRolePermissions(r.base)])
        .map((p) => p.split(".")[0]!),
    ]),
  ].filter((s) => s !== "*");
}

/**
 * What a role EFFECTIVELY permits on a resource, as the checks answer it. A
 * role narrows only along what it NAMES (founder, 29 Dec 2026): on a resource
 * it names, what it says; on any other, READING has no limit of the role's
 * (the read rules add none) and a WRITE follows its base.
 */
export function effectivePermissionsOn(
  role: PermittingTeamRole,
  resource: string
): string[] {
  if (role.permissions.includes("*")) return ["*"];
  if (namesSubject(role.permissions, resource))
    return role.permissions.filter((p) => p.split(".")[0] === resource);
  const base = memberRolePermissions(role.base);
  const writes = base.includes("*")
    ? [...GRANT_ACTIONS, ...GRANT_GATE_ACTIONS].map((a) => `${resource}.${a}`)
    : base.filter((p) => p.split(".")[0] === resource);
  return [...new Set([`${resource}.read`, ...writes])];
}

/**
 * What a role reads as wherever it is described: what it lists, and for each
 * resource it does not name what it effectively permits there, so a role that
 * sets no limit on documents never reads as one that sees none.
 */
export function describedPermissions(role: PermittingTeamRole): string[] {
  if (role.permissions.includes("*")) return ["*"];
  return [
    ...new Set([
      ...role.permissions,
      ...GRANT_SUBJECT_CATALOG.filter(
        (s) => !namesSubject(role.permissions, s.subject)
      ).flatMap((s) => effectivePermissionsOn(role, s.subject)),
    ]),
  ];
}

/** What `role` effectively permits that `within` does not. Empty: no wider. */
export function permitsBeyond(
  role: PermittingTeamRole,
  within: PermittingTeamRole
): string[] {
  if (within.permissions.includes("*")) return [];
  if (role.permissions.includes("*")) return ["*"];
  return resourcesOf(role, within).flatMap((resource) => {
    const outer = effectivePermissionsOn(within, resource);
    return effectivePermissionsOn(role, resource).filter(
      (p) => !permissionWithin(p, outer)
    );
  });
}

/**
 * Does an edit of a role for people let its holders do or read anything it did
 * not before? THE one answer, for the pod's check of an edit and for the
 * warning the role's page shows before saving one.
 */
export function teamRoleWidens(
  before: PermittingTeamRole & AnsweringTeamRole,
  after: PermittingTeamRole & AnsweringTeamRole
): boolean {
  return (
    permitsBeyond(after, before).length > 0 ||
    ANSWERED_ROLE_ACTS.some(
      (act) => !answerWithin(roleAnswer(after, act), roleAnswer(before, act))
    ) ||
    // Highest first: a lower index is a higher base.
    MEMBER_ROLES.indexOf(after.base) < MEMBER_ROLES.indexOf(before.base)
  );
}
