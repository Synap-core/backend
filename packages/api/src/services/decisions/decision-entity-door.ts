/**
 * The ONE door the decision mesh writes `decision` entities through — the
 * canonical `entities.create` / `entities.update` procedures, called AS THE
 * PERSON (never an agent principal: a decision filed from a person's answer
 * is their own act, so it is not a proposal and not `checkPermissionOrPropose`
 * — that gate is for AI mutations).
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
 * NEVER SILENT: anything but a created/updated row throws, so the caller can
 * log it and say "failed" — a proposal or a dedup-hit is not a filed decision.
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

/** Run `fn` as the person: no calling key's grant, no acting agent. */
function asThePerson<T>(fn: () => Promise<T>): Promise<T> {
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
  const res = (await asThePerson(() =>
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

export async function updateDecisionEntity(
  scope: DecisionDoorScope,
  id: string,
  properties: Record<string, unknown>,
  /** Properties to REMOVE (`entities.update` merges `properties`). */
  deleteProperties: string[] = []
): Promise<void> {
  const c = await caller(scope);
  const res = (await asThePerson(() =>
    c.update({
      id,
      properties,
      ...(deleteProperties.length > 0 ? { deleteProperties } : {}),
    } as never)
  )) as {
    status?: string;
  };
  if (res && res.status && res.status !== "updated") {
    throw new Error(`decision update did not land (status: ${res.status})`);
  }
}
