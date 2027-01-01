/**
 * An automation runs as its OWNER (`automations.created_by`): with their
 * rights and their connected accounts. So its owner decides what it does;
 * anyone else who writes in its space may pause it, rename it, run it as it
 * stands when it uses none of the owner's accounts, or make their own copy,
 * which runs as them.
 *
 * The ONE reading of "who is the owner" and of what only the owner may do,
 * for every door that changes, runs, moves or binds an automation:
 *  - `assertOwnerChangesAutomation`: `automations.update` and `activate`
 *    (and every door that reaches them: Hub PATCH, MCP, the builtin verb, a
 *    rule edit, a replayed proposal);
 *  - `assertMayStartAutomation` and `assertRunInputAllowed`:
 *    `automations.trigger` (and every door that reaches it: Hub, REST, MCP,
 *    an approved run proposal);
 *  - `ownedByPerson` (`@synap/database`, `owner-person.ts`): the move door
 *    (`move-to-space.ts`), and, as `ownedByPersonSql`, the source binding
 *    (`inbound-source.ts`) and the playbook pin.
 *
 * Who counts as the owner:
 *  - the owner themselves, and an agent working for them (an agent acts
 *    through its person: the request's `userId` is that person);
 *  - for an automation an agent owns, that agent's person (`personOfOwner`,
 *    as the write floor reads it);
 *  - NOT a pod admin: administering the pod does not make the owner's
 *    accounts theirs. They pause, archive or delete it, or copy it. The one
 *    setting a pod admin also changes is what its runs read
 *    (`triggerConfig.readScope`): it decides who may read the run, not what
 *    the owner's accounts do.
 */
import { TRPCError } from "@trpc/server";
import {
  automations,
  entities,
  inArray,
  ownedByPerson,
  samePersonOwns,
  SUB_AUTOMATION_OTHER_OWNER,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { AUTOMATION_READ_SCOPE_KEY } from "@synap-core/types/automations";
import { canRead, userPrincipal } from "../../access/door.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { stableStringify } from "../../utils/stable-stringify.js";
import { personNameOf } from "../../utils/record-write-rule.js";
import { flowUsesOwnerAccounts } from "./outward-flow.js";

/** Why a member who is not the owner cannot make the change. */
export const OWNER_CHANGES_AUTOMATION_MESSAGE =
  "Only this automation's owner changes what it does: it runs as them, with their accounts. You may pause it, or make your own copy, which runs as you. Nothing was changed.";

/** Why a member who is not the owner cannot give a run its input. */
export const OWNER_GIVES_RUN_INPUT_MESSAGE =
  "Only this automation's owner gives a run its own input: it runs as them. Run it as it stands, on a record you can read, or make your own copy. Nothing was started.";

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
  },
  /** The stored trigger, for the one change a pod admin may make. */
  existing?: { triggerConfig: unknown }
): Promise<void> {
  const changesWhatItDoes =
    change.triggerType !== undefined ||
    change.triggerConfig !== undefined ||
    change.flowDefinition !== undefined ||
    change.metadata !== undefined ||
    change.state !== undefined ||
    (change.status !== undefined && change.status !== "paused");
  if (!changesWhatItDoes) return;
  if (await ownedByPerson(database, ownerId, userId)) return;
  if (
    userId &&
    existing &&
    changesOnlyReadScope(change, existing.triggerConfig) &&
    (await isPodAdmin(userId))
  ) {
    return;
  }
  throw new TRPCError({
    code: "FORBIDDEN",
    message: OWNER_CHANGES_AUTOMATION_MESSAGE,
  });
}

/** The change is the trigger's `readScope` and nothing else. */
function changesOnlyReadScope(
  change: {
    triggerType?: unknown;
    triggerConfig?: unknown;
    flowDefinition?: unknown;
    metadata?: unknown;
    state?: unknown;
    status?: string;
  },
  stored: unknown
): boolean {
  if (
    change.triggerConfig === undefined ||
    change.triggerType !== undefined ||
    change.flowDefinition !== undefined ||
    change.metadata !== undefined ||
    change.state !== undefined ||
    (change.status !== undefined && change.status !== "paused")
  ) {
    return false;
  }
  const rest = (config: unknown): string => {
    const bag =
      config && typeof config === "object" && !Array.isArray(config)
        ? { ...(config as Record<string, unknown>) }
        : {};
    delete bag[AUTOMATION_READ_SCOPE_KEY];
    return stableStringify(bag);
  };
  return rest(change.triggerConfig) === rest(stored);
}

/** Why a member who is not the owner cannot start this one by hand. */
export function ownerStartsAutomationMessage(ownerName: string): string {
  return `Only ${ownerName} can start this automation: it works with their connected accounts. Ask them to run it, or make your own copy, which runs with yours. Nothing was started.`;
}

/**
 * A run started by hand works as the automation's owner. When its flow uses
 * the owner's accounts (`flowUsesOwnerAccounts`: a connection, a saved key,
 * their computer, an outside conversation, or a step that cannot be read),
 * only the owner, or their agent, starts it. A flow that uses none stays a
 * shared button any member who writes in its space may press.
 */
export async function assertMayStartAutomation(
  database: unknown,
  userId: string | null | undefined,
  automation: {
    createdBy: string;
    workspaceId: string | null;
    flowDefinition: unknown;
  }
): Promise<void> {
  if (await ownedByPerson(database, automation.createdBy, userId)) return;
  const use = await flowUsesOwnerAccounts(automation.flowDefinition, {
    userId: automation.createdBy,
    workspaceId: automation.workspaceId,
  });
  if (!use.uses) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: ownerStartsAutomationMessage(
      await personNameOf(automation.createdBy)
    ),
  });
}

/**
 * A run started by hand reads as the automation's owner, so its input is the
 * owner's to give. Anyone else runs it as it stands: no payload, except the
 * record it is about (`entityId`, the generic action renderers' shape), and
 * only a record they can read themselves.
 *
 * `fromDoor` is input a server door composed itself, from what it floored
 * for the caller (`Context.runInputFromDoor`, never from a request): those
 * exact values are not the caller's input, so they pass. Any other key or
 * value is judged as above.
 */
export async function assertRunInputAllowed(
  database: unknown,
  userId: string | null | undefined,
  ownerId: string,
  input: {
    subjectEntityId?: string;
    payload?: Record<string, unknown>;
  },
  fromDoor?: {
    subjectEntityId?: string | null;
    payload?: Record<string, unknown>;
  }
): Promise<void> {
  if (await ownedByPerson(database, ownerId, userId)) return;
  const refuse = (): never => {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: OWNER_GIVES_RUN_INPUT_MESSAGE,
    });
  };
  const doorPayload = fromDoor?.payload ?? {};
  const byDoor = (key: string, value: unknown): boolean =>
    Object.prototype.hasOwnProperty.call(doorPayload, key) &&
    sameValue(doorPayload[key], value);
  const given = Object.entries(input.payload ?? {}).filter(
    ([k, v]) => !byDoor(k, v)
  );
  if (given.some(([k]) => k !== "entityId")) refuse();
  const fromPayload = given.find(([k]) => k === "entityId")?.[1];
  if (
    fromPayload !== undefined &&
    (typeof fromPayload !== "string" || !isUuid(fromPayload))
  ) {
    refuse();
  }
  const subjects = [
    input.subjectEntityId !== undefined &&
    input.subjectEntityId === fromDoor?.subjectEntityId
      ? undefined
      : input.subjectEntityId,
    fromPayload as string | undefined,
  ];
  for (const subject of new Set(subjects)) {
    if (subject === undefined) continue;
    // A failed read throws (never a "no"): only a readable record runs.
    const readable =
      !!userId &&
      (await canRead(userPrincipal(userId), { table: entities, id: subject }));
    if (!readable) refuse();
  }
}

/** The automations a flow's `sub_automation` steps start, written out. */
function subAutomationIds(flow: unknown): string[] {
  const nodes = (flow as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return [];
  return [
    ...new Set(
      nodes.flatMap((n) => {
        const node = n as { type?: unknown; data?: { automationId?: unknown } };
        const id = node?.data?.automationId;
        return node?.type === "sub_automation" && typeof id === "string"
          ? [id]
          : [];
      })
    ),
  ];
}

/**
 * A flow may start only its own person's automations (`samePersonOwns`): the
 * child runs as ITS owner, on input this flow maps. Asked where a flow is
 * saved, for a plain refusal; the executor asks again at run time. A child
 * that does not exist is left to the flow's own validation.
 */
export async function assertSubAutomationsSameOwner(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  ownerId: string,
  flow: unknown
): Promise<void> {
  const ids = subAutomationIds(flow);
  if (ids.length === 0) return;
  const rows = (await database
    .select({ id: automations.id, createdBy: automations.createdBy })
    .from(automations)
    .where(inArray(automations.id, ids))) as Array<{
    id: string;
    createdBy: string;
  }>;
  for (const row of rows) {
    if (!(await samePersonOwns(database, ownerId, row.createdBy))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: SUB_AUTOMATION_OTHER_OWNER,
      });
    }
  }
}

/** The same JSON value: a door's input as the trigger door parsed it. */
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
