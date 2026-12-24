/**
 * The built-in states a start could not decide about, on Synap's defaults
 * page. They belong to the POD, not to a space: only a pod admin sees them
 * and answers, and they are shown on ONE space's preview (the first), never
 * once per space. Unticked by default: a person takes each (yes), and every
 * one left is a no, remembered. The data lives in `@synap/database`
 * (`readBuiltinStateOffers`, `answerBuiltinStateOffers`).
 */
import {
  answerBuiltinStateOffers,
  asc,
  db,
  isNull,
  readBuiltinStateOffers,
  workspaces,
} from "@synap/database";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { packageUpdateRefusal } from "./refusals.js";

export interface BuiltinStateRow {
  /** What the page ticks (`acceptItems`). */
  id: string;
  /** The line a person reads. */
  line: string;
}

/** The space that carries the row: the first live one, by id. */
async function carrierSpace(): Promise<string | null> {
  const [first] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(isNull(workspaces.archivedAt))
    .orderBy(asc(workspaces.id))
    .limit(1);
  return first?.id ?? null;
}

/** What this person is offered on `workspaceId`'s preview: nothing unless an admin, on the one space. */
export async function builtinStateRowsFor(input: {
  userId: string;
  workspaceId: string;
}): Promise<BuiltinStateRow[]> {
  if (!(await isPodAdmin(input.userId))) return [];
  if ((await carrierSpace()) !== input.workspaceId) return [];
  return (await readBuiltinStateOffers(db)).map((o) => ({
    id: o.id,
    line: `${o.kind}, state "${humanizeToken(o.state)}": ${humanizeToken(o.part)} is ${o.now ? `"${o.now}"` : "empty"} here, Synap now says ${o.next ? `"${o.next}"` : "empty"}`,
  }));
}

/** The admin's answer: what is ticked is taken, what is left is a no. */
export async function answerBuiltinStates(input: {
  userId: string;
  accept: readonly string[];
}): Promise<void> {
  const admin = await isPodAdmin(input.userId);
  // Not an admin: nothing was shown to them, so an empty answer is no answer;
  // a tick on one of these lines is refused.
  if (!admin && input.accept.length === 0) return;
  if (!admin)
    throw packageUpdateRefusal(
      "FORBIDDEN",
      "NEEDS_PERSON",
      "Only a pod admin answers the changes Synap made to its own types. Nothing was changed."
    );
  await answerBuiltinStateOffers(db, { accept: input.accept });
}
