/**
 * An automation runs as its OWNER (`automations.created_by`): with their
 * rights and their connected accounts. So its owner decides what it does;
 * anyone else who writes in its space may pause it, rename it, run it as it
 * stands, or make their own copy, which runs as them.
 *
 * The ONE reading of "who is the owner" and of what only the owner may do,
 * for every door that changes, runs, moves or binds an automation:
 *  - `assertOwnerChangesAutomation`: `automations.update` and `activate`
 *    (and every door that reaches them: Hub PATCH, MCP, the builtin verb, a
 *    rule edit, a replayed proposal);
 *  - `assertRunInputAllowed`: `automations.trigger`;
 *  - `isAutomationOwner`: the move door (`move-to-space.ts`), and the source
 *    binding (`ownedBySql`, `inbound-source.ts`).
 *
 * Who counts as the owner:
 *  - the owner themselves, and an agent working for them (an agent acts
 *    through its person: the request's `userId` is that person);
 *  - for an automation an agent owns, that agent's person (`personOfOwner`,
 *    as the write floor reads it);
 *  - NOT a pod admin: administering the pod does not make the owner's
 *    accounts theirs. They pause, archive or delete it, or copy it.
 */
import { TRPCError } from "@trpc/server";
import { entities, personOfOwner, users, drizzleSql } from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { canRead, userPrincipal } from "../../access/door.js";

/** Why a member who is not the owner cannot make the change. */
export const OWNER_CHANGES_AUTOMATION_MESSAGE =
  "Only this automation's owner changes what it does: it runs as them, with their accounts. You may pause it, or make your own copy, which runs as you. Nothing was changed.";

/** Why a member who is not the owner cannot give a run its input. */
export const OWNER_GIVES_RUN_INPUT_MESSAGE =
  "Only this automation's owner gives a run its own input: it runs as them. Run it as it stands, on a record you can read, or make your own copy. Nothing was started.";

/** Is `userId` the automation owner `ownerId`, or the person behind it? */
export async function isAutomationOwner(
  database: unknown,
  userId: string | null | undefined,
  ownerId: string
): Promise<boolean> {
  if (!userId) return false;
  if (userId === ownerId) return true;
  return (await personOfOwner(database, ownerId)) === userId;
}

/**
 * The same reading in SQL, for a write over many rows: `ownerColumn` is
 * `userId` or one of `userId`'s agents.
 */
export function ownedBySql(ownerColumn: AnyPgColumn, userId: string): SQL {
  return drizzleSql`(${ownerColumn} = ${userId} or ${ownerColumn} in (select ${users.id} from ${users} where ${users.userType} = 'agent' and ${users.createdByUserId} = ${userId}))`;
}

/**
 * Only the owner changes what an automation does: its flow, trigger, trigger
 * config, run state, metadata, or its status other than a pause (switching it
 * on included). Call it after the write floor, before anything is validated,
 * proposed or written.
 */
export async function assertOwnerChangesAutomation(
  database: unknown,
  userId: string | null | undefined,
  ownerId: string,
  change: {
    triggerType?: unknown;
    triggerConfig?: unknown;
    flowDefinition?: unknown;
    metadata?: unknown;
    state?: unknown;
    status?: string;
  }
): Promise<void> {
  const changesWhatItDoes =
    change.triggerType !== undefined ||
    change.triggerConfig !== undefined ||
    change.flowDefinition !== undefined ||
    change.metadata !== undefined ||
    change.state !== undefined ||
    (change.status !== undefined && change.status !== "paused");
  if (!changesWhatItDoes) return;
  if (await isAutomationOwner(database, userId, ownerId)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: OWNER_CHANGES_AUTOMATION_MESSAGE,
  });
}

/**
 * A run started by hand reads as the automation's owner, so its input is the
 * owner's to give. Anyone else runs it as it stands: no payload, except the
 * record it is about (`entityId`, the generic action renderers' shape), and
 * only a record they can read themselves.
 */
export async function assertRunInputAllowed(
  database: unknown,
  userId: string | null | undefined,
  ownerId: string,
  input: {
    subjectEntityId?: string;
    payload?: Record<string, unknown>;
  }
): Promise<void> {
  if (await isAutomationOwner(database, userId, ownerId)) return;
  const refuse = (): never => {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: OWNER_GIVES_RUN_INPUT_MESSAGE,
    });
  };
  const keys = Object.keys(input.payload ?? {});
  if (keys.some((k) => k !== "entityId")) refuse();
  const fromPayload = input.payload?.entityId;
  if (
    fromPayload !== undefined &&
    (typeof fromPayload !== "string" || !isUuid(fromPayload))
  ) {
    refuse();
  }
  const subjects = [input.subjectEntityId, fromPayload as string | undefined];
  for (const subject of new Set(subjects)) {
    if (subject === undefined) continue;
    // A failed read throws (never a "no"): only a readable record runs.
    const readable =
      !!userId &&
      (await canRead(userPrincipal(userId), { table: entities, id: subject }));
    if (!readable) refuse();
  }
}
