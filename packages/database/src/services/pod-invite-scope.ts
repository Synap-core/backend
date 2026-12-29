/**
 * Which spaces a POD invite's accept puts the invitee into.
 *
 * A pod invite seats the invitee in the spaces OPEN TO THE POD: visibility
 * `pod_visible` or `pod_joinable` (`podVisibleSettingWhere`, the rule the pod's
 * members read them by). A space with any other visibility, or none set, is
 * its members' own: people get in when that space invites them. An archived
 * space is left out too.
 *
 * Never a system space (`pod-admin`, or any space with a `systemSlug`), open or
 * not. Pod admin is the `admin`/`owner` role of the `pod-admin` space, so
 * fanning an invite's role (which can be `admin`) into it would hand pod admin
 * to whoever the invite names. That power is granted only through the explicit
 * pod-admin door, never by fan-out.
 *
 * The ONE answer, shared by every accept path (`acceptInviteFor`), by the
 * invitation page and by the form that sends the invite, so what a person is
 * told is what they get; tripwire `pod-invite-fanout-skips-system-spaces`.
 */

import { and, asc, isNull } from "drizzle-orm";
import { db } from "../client-pg.js";
import { workspaces } from "../schema/workspaces.js";
import { podVisibleSettingWhere } from "../utils/user-visible-where.js";

/** A system space: a `systemSlug` column, or the legacy `settings.systemSlug`. */
export function isSystemWorkspace(ws: {
  systemSlug?: string | null;
  settings?: unknown;
}): boolean {
  if (ws.systemSlug) return true;
  const settings = ws.settings;
  return (
    !!settings &&
    typeof settings === "object" &&
    !!(settings as { systemSlug?: unknown }).systemSlug
  );
}

/** The spaces a pod invite's accept seats the invitee in, by name. */
export async function listPodInviteSpaces(
  conn: Pick<typeof db, "select"> = db
): Promise<Array<{ id: string; name: string }>> {
  const rows = await conn
    .select({
      id: workspaces.id,
      name: workspaces.name,
      systemSlug: workspaces.systemSlug,
      settings: workspaces.settings,
    })
    .from(workspaces)
    .where(and(podVisibleSettingWhere(), isNull(workspaces.archivedAt)))
    .orderBy(asc(workspaces.name));
  return rows
    .filter((ws) => !isSystemWorkspace(ws))
    .map(({ id, name }) => ({ id, name }));
}
