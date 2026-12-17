/**
 * WORK FIT — may this agent be handed this session's kind of work (decision
 * a47cab7b)? What an agent accepts is declared on its TEMPLATE (`accepts`)
 * and allowed per COMPUTER (`agentMetadata.takes`); the pod matches both
 * (`allowedWorkProtocols`) against the session's work protocol
 * (`sessionWorkProtocol`: what its playbook declares, decision 6b4012f0, or
 * with no playbook the code deliverable the session names, else general work;
 * the session reads carry it as `work` for the computer's worker), so a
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

import { and, db, desc, drizzleSql, eq, inArray } from "@synap/database";
import {
  focusSessions,
  playbookRuns,
  playbooks,
  users,
} from "@synap/database/schema";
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

/**
 * The expected-output kinds that make a session with no playbook code work,
 * the kinds the 0501 backfill read as code on a playbook:
 *  - a code work unit: the slot kinds the work-units rule already names
 *    (`WORK_UNIT_KINDS`, its one list), and `code` (the computer's worker
 *    reads the same, synap-cli `CODE_OUTPUT_KINDS`);
 *  - a design: the worker runs a design in the code protocol (`claude --bg`,
 *    the one mode with the Artifact tool), with no GitHub at all
 *    (`needsAgentGithub` exempts it), so only a computer that takes code work
 *    is handed one.
 * The work-unit list is read where it lives, never restated here (the
 * generic backend names no dev flow, rules/agnostic-backend); imported on
 * demand, as the session doors do, because that module reaches this one.
 */
async function codeDeliverableKinds(): Promise<string[]> {
  const { WORK_UNIT_KINDS } =
    await import("../focus-sessions/continuation-packet.js");
  return [...WORK_UNIT_KINDS, "code", "design"];
}

/**
 * Each session's shape for the rule (one read of the sessions, one of their
 * runs, together): the work type DECLARED for it (decision 6b4012f0).
 *  - No playbook on the session (an ad-hoc hand-off, or one released): code
 *    only when the session itself declares a code deliverable
 *    (`declaresCode`: an expected output of a code kind, `codeDeliverableKinds`
 *    below), else general work (founder, 17 Dec 2026).
 *  - Its latest run of that playbook carries the version it was launched
 *    with (`definitionSnapshot.work`, `buildDefinitionSnapshot`): a run in
 *    flight is worked as that version says, whatever the playbook says now.
 *  - Else the playbook row's `work` (a run from before 0501 has none).
 *  - Neither (the playbook row is gone and no run kept it): as with no
 *    playbook.
 * Only the keys the rule reads, never the whole JSONB columns: `declaresCode`
 * is one boolean computed in SQL over the session's `expected_outputs`, a
 * slot's kind read as `slotKindOf` reads it (`kind`, else the template's
 * `type`).
 */
async function readShapes(
  ids: readonly string[]
): Promise<Map<string, SessionWorkShape>> {
  const codeKinds = await codeDeliverableKinds();
  const [sessions, runs] = await Promise.all([
    db
      .select({
        id: focusSessions.id,
        playbookId: focusSessions.playbookId,
        rowWork: playbooks.work,
        declaresCode: drizzleSql<boolean>`EXISTS (
          SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(${focusSessions.expectedOutputs}) = 'array'
              THEN ${focusSessions.expectedOutputs} ELSE '[]'::jsonb END
          ) AS o(value)
          WHERE coalesce(o.value ->> 'kind', o.value ->> 'type') IN (${drizzleSql.join(
            codeKinds.map((k) => drizzleSql`${k}`),
            drizzleSql`, `
          )})
        )`,
      })
      .from(focusSessions)
      .leftJoin(playbooks, eq(playbooks.id, focusSessions.playbookId))
      .where(inArray(focusSessions.id, [...ids])),
    db
      .selectDistinctOn([playbookRuns.sessionId], {
        sessionId: playbookRuns.sessionId,
        work: drizzleSql<
          string | null
        >`${playbookRuns.definitionSnapshot} ->> 'work'`,
      })
      .from(playbookRuns)
      .innerJoin(
        focusSessions,
        and(
          eq(focusSessions.id, playbookRuns.sessionId),
          eq(focusSessions.playbookId, playbookRuns.playbookId)
        )
      )
      .where(
        and(
          inArray(playbookRuns.sessionId, [...ids]),
          drizzleSql`(${playbookRuns.definitionSnapshot} ->> 'work') IS NOT NULL`
        )
      )
      .orderBy(playbookRuns.sessionId, desc(playbookRuns.startedAt)),
  ]);
  const runWork = new Map(runs.map((r) => [r.sessionId, r.work]));
  return new Map(
    sessions.map((s) => {
      const declared = runWork.get(s.id) ?? s.rowWork ?? null;
      return [
        s.id,
        {
          playbookId: s.playbookId && declared !== null ? s.playbookId : null,
          playbookWork: declared,
          declaresCode: s.declaresCode === true,
        },
      ];
    })
  );
}

/** Each session's work protocol, by id (one read). A missing id is absent. */
export async function readSessionWorkProtocols(
  sessionIds: readonly string[]
): Promise<Map<string, WorkProtocol>> {
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0) return new Map();
  const shapes = await readShapes(ids);
  return new Map(
    [...shapes].map(([id, shape]) => [id, sessionWorkProtocol(shape)])
  );
}

/** One session's shape for the rule, or `null` when there is no such session. */
export async function readSessionWorkShape(
  sessionId: string
): Promise<SessionWorkShape | null> {
  return (await readShapes([sessionId])).get(sessionId) ?? null;
}

/**
 * One session's work protocol, for a door that already holds the session (a
 * session read, the stage runner, a promotion). The session is gone: throws,
 * never a default (a failed read is not a work type).
 */
export async function readSessionWork(
  sessionId: string
): Promise<WorkProtocol> {
  const shape = await readSessionWorkShape(sessionId);
  if (!shape) throw new Error(`Focus session ${sessionId} not found`);
  return sessionWorkProtocol(shape);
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
