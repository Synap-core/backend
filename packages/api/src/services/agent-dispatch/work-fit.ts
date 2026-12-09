/**
 * WORK FIT — may this agent be handed this session's kind of work (decision
 * a47cab7b)? What an agent accepts is declared on its TEMPLATE (`accepts`)
 * and allowed per COMPUTER (`agentMetadata.takes`); the pod matches both
 * (`allowedWorkProtocols`) against the session's work protocol
 * (`sessionWorkProtocol`, the rule the computer's worker reads too), so a
 * hand-off that does not fit is refused BEFORE a person is asked to approve
 * it, not by the worker after.
 *
 * Read by the hand-off refusal (`handOffRefusal`), the runner pick
 * (`resolveRunner`) and the waker's work list (`/computers/me/wakes`).
 * One read per call for any number of agents or sessions (never per row). A
 * failed read throws: "fits" and "could not tell" are different answers.
 */

import { db, eq, inArray } from "@synap/database";
import { focusSessions, users } from "@synap/database/schema";
import {
  allowedWorkProtocols,
  computerTakesOf,
  sessionWorkProtocol,
  type SessionWorkShape,
  type WorkProtocol,
} from "@synap-core/types/agents";
import { loadInstalledAgentTemplates } from "../agent-templates/installed.js";
import { resolveAgentTemplate } from "./agent-wake.js";

/**
 * The work protocols each agent may be handed: its template's `accepts` ∩ its
 * host computer's `takes` (absent on either side = every protocol). An id
 * that is not a user is absent from the map.
 */
export async function readAllowedWork(
  agentIds: readonly string[]
): Promise<Map<string, WorkProtocol[]>> {
  const ids = [...new Set(agentIds)];
  const out = new Map<string, WorkProtocol[]>();
  if (ids.length === 0) return out;
  const [agents, installed] = await Promise.all([
    db
      .select({
        id: users.id,
        agentType: users.agentType,
        templateSlug: users.agentTemplateSlug,
        hostUserId: users.hostUserId,
      })
      .from(users)
      .where(inArray(users.id, ids)),
    loadInstalledAgentTemplates(),
  ]);
  const hostIds = [
    ...new Set(agents.map((a) => a.hostUserId).filter((h): h is string => !!h)),
  ];
  const hosts = hostIds.length
    ? await db
        .select({ id: users.id, meta: users.agentMetadata })
        .from(users)
        .where(inArray(users.id, hostIds))
    : [];
  const takesOf = new Map(hosts.map((h) => [h.id, computerTakesOf(h.meta)]));
  for (const a of agents) {
    const template = resolveAgentTemplate(
      { agentType: a.agentType, templateSlug: a.templateSlug },
      installed
    );
    out.set(
      a.id,
      allowedWorkProtocols(
        template?.accepts ?? null,
        a.hostUserId ? (takesOf.get(a.hostUserId) ?? null) : null
      )
    );
  }
  return out;
}

const SHAPE_COLUMNS = {
  id: focusSessions.id,
  playbookId: focusSessions.playbookId,
  metadata: focusSessions.metadata,
  expectedOutputs: focusSessions.expectedOutputs,
  stages: focusSessions.stages,
} as const;

/** Each session's work protocol, by id (one read). A missing id is absent. */
export async function readSessionWorkProtocols(
  sessionIds: readonly string[]
): Promise<Map<string, WorkProtocol>> {
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select(SHAPE_COLUMNS)
    .from(focusSessions)
    .where(inArray(focusSessions.id, ids));
  return new Map(rows.map((r) => [r.id, sessionWorkProtocol(r)]));
}

/** One session's shape for the rule, or `null` when there is no such session. */
export async function readSessionWorkShape(
  sessionId: string
): Promise<SessionWorkShape | null> {
  const [row] = await db
    .select(SHAPE_COLUMNS)
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return row ?? null;
}

/**
 * Why `agentId` cannot take work of `session`'s protocol, as the refusal's
 * facts, or `null` when it fits.
 */
export async function workMisfit(p: {
  agentId: string;
  session: SessionWorkShape;
}): Promise<{ work: WorkProtocol; takes: WorkProtocol[] } | null> {
  const work = sessionWorkProtocol(p.session);
  const allowed = (await readAllowedWork([p.agentId])).get(p.agentId);
  // An id that is no user: the route already refused it.
  if (!allowed || allowed.includes(work)) return null;
  return { work, takes: allowed };
}
