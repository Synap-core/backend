/**
 * Which roles a person's role picker offers at a place (team roles, 29 Dec
 * 2026). Pure. The pod's doors are the rule (`grantRoles.give`); this only
 * keeps the picker to roles that fit the place, so the common refusals never
 * need drawing:
 *
 *  - Owner is never given here (an owner is made by the owner's own doors);
 *  - a space seat holds Admin, Editor or Viewer; a project seat Editor or
 *    Viewer (`seatRoleOfBase`); the pod seat holds Member or Viewer: a pod admin
 *    is made by the pod's owner, in People, never by a team role;
 *  - the first option is the default, "as their seat": the system row of
 *    the seat's own role.
 */

import {
  seatRoleOfBase,
  systemKeyOfSeatRole,
  unchosenViewerKey,
  type MemberRole,
  type TeamRolePlaceKind,
} from "@synap-core/types/grants";

/** The slice of a role row the picker reads. */
export interface PickerRole {
  readonly id: string;
  readonly name: string;
  readonly forPeople: boolean;
  readonly systemKey: string | null;
  readonly base: string | null;
}

export interface PickerOption<R extends PickerRole> {
  readonly role: R;
  /** The seat's own role: "as their seat". */
  readonly asSeat: boolean;
}

function fitsPlace(role: PickerRole, place: TeamRolePlaceKind): boolean {
  if (!role.forPeople || !role.base || role.systemKey === "owner") return false;
  const seat = seatRoleOfBase(role.base as MemberRole, place);
  if (seat === null) return false;
  // A pod seat is Member or an admin; no team role makes an admin there.
  if (place === "pod") return seat === "member";
  return true;
}

export function pickerOptions<R extends PickerRole>(
  rows: readonly R[],
  place: TeamRolePlaceKind,
  /** The seat's role as the pod names it, when it is read. */
  seatRole: string | null,
  /** Was its role chosen? What a viewer nobody chose holds: `unchosenViewerKey`. */
  chosen = true
): PickerOption<R>[] {
  const seatKey =
    place !== "pod" && seatRole === "viewer" && !chosen
      ? unchosenViewerKey(place)
      : seatRole
        ? systemKeyOfSeatRole(seatRole, place)
        : null;
  const fit = rows.filter((r) => fitsPlace(r, place));
  const system = fit.filter((r) => r.systemKey !== null);
  const custom = fit
    .filter((r) => r.systemKey === null)
    .sort((a, b) => a.name.localeCompare(b.name));
  // At the pod a person is a Member, or a Viewer; Editor is no seat there.
  const seat = system.find((r) => r.systemKey === seatKey) ?? null;
  const rest = system.filter(
    (r) => r !== seat && (place !== "pod" || r.systemKey !== "editor")
  );
  return [
    ...(seat ? [{ role: seat, asSeat: true }] : []),
    ...[...rest, ...custom].map((role) => ({ role, asSeat: false })),
  ];
}

/** The default rows an invite offers, in this order: Member first (the default). */
const INVITE_DEFAULT_ORDER = ["member", "viewer", "editor", "admin"] as const;

/**
 * The roles an INVITE offers (0608): every active role for people but Owner,
 * Member first (an invite's default), then Viewer, Editor, Admin, then the
 * pod's own roles by name. The pod refuses one wider than the inviter's own
 * (`createInvite`); this keeps only the roles an invite can give at all.
 */
export function inviteRoleOptions<R extends PickerRole>(
  rows: readonly R[]
): R[] {
  const forPeople = rows.filter(
    (r) => r.forPeople && !!r.base && r.systemKey !== "owner"
  );
  const system = INVITE_DEFAULT_ORDER.flatMap((key) =>
    forPeople.filter((r) => r.systemKey === key)
  );
  const custom = forPeople
    .filter((r) => r.systemKey === null)
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...system, ...custom];
}
