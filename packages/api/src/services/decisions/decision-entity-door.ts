/**
 * The ONE door the decision mesh writes `decision` entities through — the
 * canonical `entities.create` / `entities.update` procedures, called AS THE
 * PERSON (never an agent principal: a decision filed from a person's answer
 * is their own act, so it is not a proposal and not `checkPermissionOrPropose`
 * — that gate is for AI mutations). The one exception is an answer an agent
 * relayed: see "A RELAYED ANSWER IS A PROPOSAL" below.
 *
 * Calling the router rather than `EntityRepository` keeps every create-door
 * behaviour: profile validation, workspace placement, `projectId` filing
 * (`belongs_to_project`), the `session --produced--> entity` edge + session
 * artifact (via `ctx.sessionId`), the `entity.create` event and its reactors.
 * The `forms/direct-materialize.ts` precedent.
 *
 * AS THE PERSON, WHATEVER APP THE ANSWER CAME FROM (founder decision 88c51839
 * #3, 3 Dec 2026). Every caller runs inside the request that carried the act
 * (an answer, a relay correction) or in a job (the timeout), and the write
 * gate reads the calling key's GRANT and ACTING AGENT from that request's
 * ambient context, not from `ctx`. So an answer from an app whose grant holds
 * `session.update` but not `entity.decision.create` (Synap Chat, 3 Dec: all 8
 * answers at 15:15 UTC) kept the answer and failed the decision. The app's
 * grant decides whether it may ANSWER (`answerGrantWrite` at every answer
 * door), not whether the person's answer counts: the write runs OUTSIDE the
 * request's context (`runOutsideRequestContext`, the closing-report
 * precedent), keeping only its probe marking so a probe key's answer still
 * files a probe-marked record. A direct `entities.create` from the same key
 * is still bounded by its grant: only this door, fed by a person's act, steps
 * out.
 *
 * A RELAYED ANSWER IS A PROPOSAL (founder, 4 Dec 2026, on #1555): an answer
 * an agent RELAYS (`via: 'relayed'`, `relaySessionAnswer`) stays a proposal for
 * the person to confirm; it never files as the person. Only an answer the
 * person gives themselves (a tap, or their Confirm of a relay) files as them.
 * `proposeRelayedDecision` is that path: the same create / update, attributed
 * to the relaying agent and forced to a proposal (`forcePropose`), so nothing
 * lands until the person approves it. It also runs outside the request's
 * context: the relaying key passed the answer door's grant, and a proposal
 * widens nothing, so a key whose grant lacks `entity.decision.create` still
 * files the proposal rather than failing.
 *
 * NEVER SILENT: anything but a created/updated row throws, so the caller can
 * log it and say "failed" — a proposal or a dedup-hit is not a filed decision.
 * On the relay path, anything but a proposal throws the same way.
 */

import {
  db,
  isProbeWriteContext,
  runOutsideRequestContext,
  runWithProbeWrites,
} from "@synap/database";
import type { Context } from "../../context.js";

export interface DecisionDoorScope {
  /** The person — the session owner who answered. */
  userId: string;
  workspaceId: string | null;
  /** The session the decision was taken in (produced edge + artifact). */
  sessionId?: string | null;
}

async function caller(scope: DecisionDoorScope) {
  const { entitiesRouter } = await import("../../routers/entities.js");
  const ctx = {
    db,
    authenticated: true as const,
    userId: scope.userId,
    workspaceId: scope.workspaceId,
    workspaceRole: "owner",
    ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
  };
  return entitiesRouter.createCaller(ctx as unknown as Context);
}

/**
 * Run `fn` outside the request's context: no calling key's grant, no acting
 * agent (the relay path names its agent on the write itself). The request's
 * probe marking is kept.
 */
function outsideTheRequest<T>(fn: () => Promise<T>): Promise<T> {
  const probe = isProbeWriteContext();
  return runOutsideRequestContext(() => runWithProbeWrites(probe, fn));
}

export async function createDecisionEntity(
  scope: DecisionDoorScope,
  input: {
    title: string;
    properties: Record<string, unknown>;
    projectId?: string | null;
  }
): Promise<string> {
  const c = await caller(scope);
  const res = (await outsideTheRequest(() =>
    c.create({
      profileSlug: "decision",
      title: input.title,
      properties: input.properties,
      ...(scope.workspaceId ? { targetWorkspaceId: scope.workspaceId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      // Two decisions may share a question across time. A system create is
      // never blocked by a same-name twin (founder B2e): at most it is warned.
      source: "system",
    } as never)
  )) as { status?: string; id?: string };
  if (res?.status !== "created" || !res.id) {
    throw new Error(
      `decision create did not land (status: ${res?.status ?? "none"})`
    );
  }
  return res.id;
}

/**
 * The door answered, but not `updated` (a proposal, a dedup hit...): a
 * refusal that the same call will meet again, never a transient fault.
 */
export class DecisionUpdateNotLandedError extends Error {
  constructor(readonly status: string) {
    super(`decision update did not land (status: ${status})`);
    this.name = "DecisionUpdateNotLandedError";
  }
}

export async function updateDecisionEntity(
  scope: DecisionDoorScope,
  id: string,
  properties: Record<string, unknown>,
  /** Properties to REMOVE (`entities.update` merges `properties`). */
  deleteProperties: string[] = []
): Promise<void> {
  const c = await caller(scope);
  const res = (await outsideTheRequest(() =>
    c.update({
      id,
      properties,
      ...(deleteProperties.length > 0 ? { deleteProperties } : {}),
    } as never)
  )) as {
    status?: string;
  };
  if (res && res.status && res.status !== "updated") {
    throw new DecisionUpdateNotLandedError(res.status);
  }
}

/** What a relayed answer's decision becomes: a create or an update of one. */
export type RelayedDecisionWrite =
  | {
      op: "create";
      title: string;
      properties: Record<string, unknown>;
      projectId?: string | null;
    }
  | {
      op: "update";
      id: string;
      properties: Record<string, unknown>;
      deleteProperties?: string[];
    };

/**
 * A RELAYED answer's decision, as a PROPOSAL by the relaying agent for the
 * person to confirm (founder, 4 Dec 2026): never filed as the person. Returns
 * the proposal's id; anything but a proposal throws.
 */
export async function proposeRelayedDecision(
  scope: DecisionDoorScope,
  /** The relaying agent's user id (`answer.relayedBy`). */
  relayedBy: string,
  write: RelayedDecisionWrite
): Promise<string> {
  const c = await caller(scope);
  const governance = {
    agentUserId: relayedBy,
    forcePropose: true,
    source: "system",
  };
  // One branch per procedure: the two callers' result types do not unify.
  const send = (): Promise<unknown> => {
    if (write.op === "create") {
      return c.create({
        profileSlug: "decision",
        title: write.title,
        properties: write.properties,
        ...(scope.workspaceId ? { targetWorkspaceId: scope.workspaceId } : {}),
        ...(write.projectId ? { projectId: write.projectId } : {}),
        ...governance,
      } as never);
    }
    return c.update({
      id: write.id,
      properties: write.properties,
      ...(write.deleteProperties && write.deleteProperties.length > 0
        ? { deleteProperties: write.deleteProperties }
        : {}),
      ...governance,
    } as never);
  };
  const res = (await outsideTheRequest(send)) as {
    status?: string;
    proposalId?: string;
  };
  if (res?.status !== "proposed" || !res.proposalId) {
    throw new Error(
      `relayed decision ${write.op} was not proposed (status: ${res?.status ?? "none"})`
    );
  }
  return res.proposalId;
}
