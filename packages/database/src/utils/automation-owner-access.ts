/**
 * An automation runs FOR a person in a space. When that person leaves the
 * space, the automation must stop (audit 2026-10-28, F9): its writes were
 * already refused (`checkAutomationWriteOrPropose` re-runs the owner's RBAC),
 * but its reads (`query` steps scope to the space, not to the owner's
 * membership) and its outbound steps (`fetch`, webhook) never consulted it,
 * so a removed member kept a feed of the space going to a server they chose.
 *
 * Two halves, one rule:
 *  - `pauseAutomationsOfRemovedMember`: the removal itself pauses them, with a
 *    visible reason (`WorkspaceMemberRepository.remove`, the one door every
 *    member removal goes through);
 *  - `automationOwnerStanding`: the run checks again before it starts
 *    (`handleAutomationExecute`), for every trigger kind, so a removal by any
 *    other path, or a run already queued, is refused too.
 *
 * "The person" of an automation is its owner, or, when the owner is an agent,
 * the human who created that agent: an agent works for its person, and its
 * person leaving the space is what ends its access.
 */
import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { automations, workspaceMembers, workspaces } from "../schema/index.js";
import { agentsActingFor, personOfOwner } from "./owner-person.js";
import {
  principalHoldsPodAccess,
  removedFromPod,
} from "../services/pod-user-access.js";
import { ownsSpaceWhere } from "./space-owner.js";
import { setAutomationStatus } from "../services/lifecycle/automation-status.js";
import {
  AUTOMATION_AUDIENCE_KEY,
  type AutomationAudience,
} from "@synap-core/types/automations";

const EVERYONE: AutomationAudience = "everyone";

/** Both hold while they are away, once they are back, and for a guest. */
export const AUTOMATION_OWNER_LEFT_SPACE =
  "Paused: the person it runs for was no longer a member of this space. Turn it on to start it again.";

export const AUTOMATION_OWNER_LEFT_POD =
  "Paused: the person it runs for was no longer a member of this pod. Turn it on to start it again.";

/** Why one run did not happen: nothing is paused, so nobody has to act. */
export const AUTOMATION_OWNER_OUT =
  "Skipped: the person it runs for was not a member of this pod. It runs again once they are.";

/** Why an automation whose owner is gone from its place is paused. */
export function automationOwnerLeftReason(
  workspaceId: string | null | undefined
): string {
  return workspaceId ? AUTOMATION_OWNER_LEFT_SPACE : AUTOMATION_OWNER_LEFT_POD;
}

/**
 * Where the person an automation runs for stands, in its space, or for one in
 * no space, on the pod:
 *  - `in`: it runs. In a space: a member row, or the space's own named owner,
 *    who may hold none (`ownsSpaceWhere`, as the read floor counts them), while
 *    they hold a place on the pod. A pod admin with no seat, or a guest, is
 *    neither. Also an owner that is not a pod person (no users row: a system
 *    owner), which no member removal concerns;
 *  - `left`: their seat in its space is gone, or their removal from the pod is
 *    recorded (`removedFromPod`). It is paused until somebody turns it on;
 *  - `out`: they hold no place on the pod, and nothing says they were removed
 *    (between two seats, a guest). It does not run, and stays on.
 * A failed read throws: it is none of the three.
 */
export async function automationOwnerStanding(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  params: { ownerId: string; workspaceId: string | null | undefined }
): Promise<"in" | "left" | "out"> {
  const person = await personOfOwner(database, params.ownerId);
  if (!person) return "in";
  if (params.workspaceId) {
    const [member] = await database
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, params.workspaceId),
          eq(workspaceMembers.userId, person)
        )
      )
      .limit(1);
    if (member) return "in";
    const [owned] = await database
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.id, params.workspaceId), ownsSpaceWhere(person)))
      .limit(1);
    if (!owned) return "left";
  }
  if (await principalHoldsPodAccess(person, database)) return "in";
  return (await removedFromPod(person, database)) ? "left" : "out";
}

/** Does it run now ({@link automationOwnerStanding})? */
export async function automationOwnerHasSpaceAccess(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  params: { ownerId: string; workspaceId: string | null | undefined }
): Promise<boolean> {
  return (await automationOwnerStanding(database, params)) === "in";
}

/**
 * Pause ONE automation whose person left its place, its space or, in no space,
 * the pod (`automationOwnerStanding`), with the reason its person sees. The one
 * pause both stops use: the trigger matcher, which then starts no run, and the
 * executor, for a run already queued. Returns whether it moved.
 */
export async function pauseAutomationOwnerLeft(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  automation: { id: string; workspaceId: string | null | undefined }
): Promise<boolean> {
  const moved = await setAutomationStatus(database, {
    id: automation.id,
    from: "active",
    to: "paused",
    set: { errorMessage: automationOwnerLeftReason(automation.workspaceId) },
  });
  return moved.length > 0;
}

/**
 * Pause every active automation of the space that runs for `userId` or was
 * written by them or by an agent acting for them (`agentsActingFor`): RBAC is
 * the owner's, so a removal is what stops an agent's work in that space.
 * Returns how many were paused.
 */
export async function pauseAutomationsOfRemovedMember(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  params: { workspaceId: string; userId: string }
): Promise<number> {
  const actors = [
    params.userId,
    ...(await agentsActingFor(database, params.userId)),
  ];
  const paused = await setAutomationStatus(database, {
    from: "active",
    to: "paused",
    set: { errorMessage: AUTOMATION_OWNER_LEFT_SPACE },
    where: and(
      eq(automations.workspaceId, params.workspaceId),
      or(
        eq(automations.createdBy, params.userId),
        inArray(automations.agentUserId, actors)
      )
    ),
  });
  return paused.length;
}

export const AUTOMATION_AGENT_REMOVED =
  "Paused: the agent that wrote it was removed.";

/**
 * Pause every active automation these agents wrote. Call it in the same
 * transaction that deletes them: the delete nulls `agent_user_id`, and an
 * automation with no actor is governed as its person, so a deleted agent's
 * automations would otherwise keep running ungoverned.
 */
export async function pauseAutomationsOfAgents(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  agentUserIds: readonly string[]
): Promise<number> {
  if (agentUserIds.length === 0) return 0;
  const paused = await setAutomationStatus(database, {
    from: "active",
    to: "paused",
    set: { errorMessage: AUTOMATION_AGENT_REMOVED, nextRunAt: null },
    where: inArray(automations.agentUserId, [...agentUserIds]),
  });
  return paused.length;
}

/**
 * WHICH POD-WIDE AUTOMATIONS answer to an event — the ONE predicate the trigger
 * matcher (`@synap/jobs` automation-trigger-matcher) and every surface that
 * replays it (`services/signal/channel-stack.ts`) select with.
 *
 * `eventActorIds` is `actorsOfSamePerson(db, <event userId>)`: the event's
 * person and that person's agents. A pod-wide automation answers when
 *  - its owner is one of them (audience `me`, the default: an automation an
 *    agent of P made answers to P's events and to P's other agents' events), or
 *  - its `triggerConfig.audience` is `everyone` (any member's events; the
 *    matcher then drops a run in a space the automation's person cannot see).
 *
 * Before decision 782c862e (2026-11-16) this was `createdBy = <event userId>`,
 * so an agent-authored automation never met an event by its person or by
 * another of its person's agents (finding 54095e11: two automations active for
 * nine days, runCount 0).
 */
export function podWideAutomationAnswersTo(
  eventActorIds: readonly string[]
): SQL {
  return and(
    isNull(automations.workspaceId),
    or(
      inArray(automations.createdBy, [...eventActorIds]),
      sql`${automations.triggerConfig}->>${AUTOMATION_AUDIENCE_KEY} = ${EVERYONE}`
    )
  ) as SQL;
}
