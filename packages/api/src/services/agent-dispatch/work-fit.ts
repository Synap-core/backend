/**
 * WORK FIT — may this agent be handed this session's kind of work (decision
 * a47cab7b)? What an agent accepts is declared on its TEMPLATE (`accepts`)
 * and allowed per COMPUTER (`agentMetadata.takes`); the pod matches both
 * (`allowedWorkProtocols`) against the session's work protocol
 * (`sessionWorkProtocol`, the rule the computer's worker reads too), so a
 * hand-off that does not fit is refused BEFORE a person is asked to approve
 * it, not by the worker after.
 *
 * Read by the hand-off refusal (`handOffRefusalOf`: `workMisfit`), the
 * hand-off roster (`readAgentsForHandoff`: each agent's `allowedWork`), the
 * runner pick (`resolveRunner`) and the waker's work list
 * (`/computers/me/wakes`: `readSessionWorkProtocols`).
 * One read per call for any number of agents or sessions (never per row),
 * of the keys the rule reads only; what the caller already holds (the
 * installed templates, a host's metadata) is passed in, never read twice. A
 * failed read throws: "fits" and "could not tell" are different answers.
 */

import { db, drizzleSql, eq, inArray, type SQL } from "@synap/database";
import { focusSessions, users } from "@synap/database/schema";
import {
  allowedWorkProtocols,
  computerTakesOf,
  sessionWorkProtocol,
  type SessionWorkShape,
  type WorkProtocol,
} from "@synap-core/types/agents";
import {
  loadInstalledAgentTemplates,
  type InstalledAgentTemplate,
} from "../agent-templates/installed.js";
import { resolveAgentTemplate } from "./agent-wake.js";

/**
 * The work protocols each agent may be handed: its template's `accepts` ∩ its
 * host computer's `takes` (absent on either side = every protocol). An id
 * that is not a user is absent from the map. `known`: what the caller
 * already read, so it is not read again (the installed templates; a host
 * computer's `agentMetadata`, by its id).
 */
export async function readAllowedWork(
  agentIds: readonly string[],
  known: {
    installed?: readonly InstalledAgentTemplate[];
    hostMeta?: ReadonlyMap<string, unknown>;
  } = {}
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
    known.installed ?? loadInstalledAgentTemplates(),
  ]);
  const takesOf = new Map<string, WorkProtocol[] | null>(
    [...(known.hostMeta ?? [])].map(([id, meta]) => [id, computerTakesOf(meta)])
  );
  const hostIds = [
    ...new Set(
      agents
        .map((a) => a.hostUserId)
        .filter((h): h is string => !!h && !takesOf.has(h))
    ),
  ];
  // Only the key the rule reads (`takes`), never the whole metadata bag.
  const hosts = hostIds.length
    ? await db
        .select({
          id: users.id,
          takes: drizzleSql<unknown>`${users.agentMetadata} -> 'takes'`,
        })
        .from(users)
        .where(inArray(users.id, hostIds))
    : [];
  for (const h of hosts) takesOf.set(h.id, computerTakesOf({ takes: h.takes }));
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

/** SQL jsonb: the `kind` of each item of a JSONB list (`[]` when it is no list). */
const kindsSql = (list: SQL) => drizzleSql`coalesce(
  (SELECT jsonb_agg(item.value -> 'kind')
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${list}) = 'array' THEN ${list} ELSE '[]'::jsonb END) AS item(value)),
  '[]'::jsonb)`;

/**
 * Only the keys `sessionWorkProtocol` reads, never the whole JSONB columns:
 * the run params (`metadata.params`), the kinds of the session's outputs and
 * the kinds of its stages' outputs (the stages' other fields are not read).
 */
const SHAPE_COLUMNS = {
  id: focusSessions.id,
  playbookId: focusSessions.playbookId,
  params: drizzleSql<unknown>`${focusSessions.metadata} -> 'params'`,
  ownKinds: drizzleSql<
    unknown[]
  >`${kindsSql(drizzleSql`${focusSessions.expectedOutputs}`)}`,
  stageKinds: drizzleSql<unknown[]>`coalesce(
    (SELECT jsonb_agg(kind.value)
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${focusSessions.stages}) = 'array' THEN ${focusSessions.stages} ELSE '[]'::jsonb END) AS stage(value),
            jsonb_array_elements(${kindsSql(drizzleSql`(stage.value -> 'expectedOutputs')`)}) AS kind(value)),
    '[]'::jsonb)`,
} as const;

type ShapeRow = {
  playbookId: string | null;
  params: unknown;
  ownKinds: unknown[] | null;
  stageKinds: unknown[] | null;
};

/** The projected row as the shape the rule reads (only what it reads). */
const shapeOf = (r: ShapeRow): SessionWorkShape => ({
  playbookId: r.playbookId,
  metadata: { params: r.params },
  expectedOutputs: (r.ownKinds ?? []).map((kind) => ({ kind })),
  stages: [{ expectedOutputs: (r.stageKinds ?? []).map((kind) => ({ kind })) }],
});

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
  return new Map(rows.map((r) => [r.id, sessionWorkProtocol(shapeOf(r))]));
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
  return row ? shapeOf(row) : null;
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
