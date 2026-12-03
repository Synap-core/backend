/**
 * WHO WORKED A SESSION, ON WHICH COMPUTER, IN WHICH REPOSITORY — the Sessions
 * page's three filters (founder, 3 Dec 2026: sessions by type of agent, by
 * machine and by repository; plan 963343b8 §6 G7). ONE derivation for the row
 * fields and ONE for the WHERE clause, side by side in this file, so a filter
 * can never return a session whose row does not show the value filtered on.
 *
 *   agentTypes — `users.agent_type` of the session's AGENTS: the participants
 *     set (`participants.ts`: the declared `agent_ids` UNION the agents that
 *     filed a proposal in it the caller can see). A computer principal
 *     (`MACHINE_AGENT_TYPE`) is not an agent type. `[]` = no agent known.
 *
 *   machines — the computer the work ran on, each with WHERE THE FACT COMES
 *     FROM, strongest first; one entry per name, the strongest source kept:
 *       `host`   the agent's own computer (`users.host_user_id`, its name by
 *                `machineName`): part of the agent's identity, certain;
 *       `runner` a process that held this session's wait named its computer
 *                (`session_runners`: `machine_user_id`, else `process_host`).
 *                Rarely stamped for Claude Code today (plan P7);
 *       `key`    the label of the API key the session was started with
 *                (`metadata.clientKey` `key:<id>` → `api_keys.instance_label`,
 *                the computer the CLI minted that key on), only a key of the
 *                session's owner (`metadata` is client-writable). Not stamped
 *                on a lane that shares its lead's conversation.
 *     None of the three → `[]`: UNKNOWN, never a guess. "Cloud" is recorded
 *     nowhere today, so it reads unknown too.
 *
 *   repos — `owner/name` of every GitHub pull request, branch or commit URL
 *     the session recorded as an outcome (`expected_outputs[].ref.url`, the
 *     work-units rule). Pure over the row. `[]` = none recorded.
 *
 * FENCE (fail closed). These name the person's agents and computers, which a
 * scoped key reads only with `agent.read` (`sessionHolderReadable`, the rule
 * the session holder follows). Today the two doors that carry them (tRPC
 * `focusSessions.list` / `browse`) refuse every fenced key
 * (`GRANT_SAFE_TRPC_QUERIES`); should one ever be admitted, the fields are
 * withheld and the filters refused for a key that does not read agents.
 *
 * COST. Opt-in (`workedBy: true`): in parallel one `users` read for the
 * page's agents, one `session_runners` read and one `api_keys` read, then one
 * computer-name read. Never a query per row.
 *
 * The WHERE half (the filters' SQL and the pure row derivations) lives in
 * `session-worked-by-where.ts`, which `session-list-conditions.ts` imports.
 */

import { TRPCError } from "@trpc/server";
import {
  apiKeys,
  db,
  eq,
  inArray,
  getRequestGrant,
  sessionRunners,
  users,
} from "@synap/database";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { z } from "zod";
import { sessionHolderReadable } from "../../access/grant-door-fence.js";
import { loadMachineNames, machineName } from "../machine-roster.js";
import {
  SESSION_REPO_RE,
  sessionClientKeyId,
  sessionRepos,
  trimEdges,
  type SessionMachine,
  type SessionMachineSource,
  type SessionWorkedBy,
  type SessionWorkedByFilter,
} from "./session-worked-by-where.js";

export {
  SESSION_MACHINE_SOURCES,
  SESSION_REPO_RE,
  sessionClientKeyId,
  sessionRepos,
  sessionWorkedByConditions,
  type SessionMachine,
  type SessionMachineSource,
  type SessionWorkedBy,
  type SessionWorkedByFilter,
} from "./session-worked-by-where.js";

/** The list doors' input for these filters (tRPC `list` and `browse`). */
export const sessionWorkedByInputShape = {
  /**
   * Attach `agentTypes`, `machines` and `repos` to every row (see
   * `session-worked-by.ts`). Absent unless asked: four batched reads.
   */
  workedBy: z.boolean().optional(),
  /** Only sessions this agent (a user id) works: declared, or filed a proposal in it. */
  agentId: z.string().trim().min(1).max(200).optional(),
  /** Only sessions with an agent of this type (`users.agent_type`, e.g. `claude-code`). */
  agentType: z.string().trim().min(1).max(100).optional(),
  /** Only sessions whose `machines` name this computer (any source). */
  machine: z.string().trim().min(1).max(200).optional(),
  /** Only sessions that recorded a work unit in this repository (`owner/name`, any case). */
  repo: z.string().trim().max(200).regex(SESSION_REPO_RE).optional(),
};

/** May this request read the agents and computers of a session (see FENCE)? */
export function sessionWorkedByReadable(): boolean {
  return sessionHolderReadable(getRequestGrant());
}

/**
 * The input's filters, with the computer name resolved to the principals of
 * the computers named so (`machineName`, the one naming rule). One read, only
 * when a machine is asked for. Refused for a key that does not read agents.
 */
export async function resolveSessionWorkedByFilter(input: {
  agentId?: string;
  agentType?: string;
  machine?: string;
  repo?: string;
}): Promise<SessionWorkedByFilter | undefined> {
  const { agentId, agentType, machine, repo } = input;
  if (!agentId && !agentType && !machine && !repo) return undefined;
  if ((agentId || agentType || machine) && !sessionWorkedByReadable()) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This key does not read the person's agents: it cannot filter sessions by agent or computer.",
    });
  }
  let resolvedMachine: SessionWorkedByFilter["machine"];
  if (machine) {
    const computers = await db
      .select({ id: users.id, name: users.name, meta: users.agentMetadata })
      .from(users)
      .where(eq(users.agentType, MACHINE_AGENT_TYPE));
    resolvedMachine = {
      name: machine,
      machineUserIds: computers
        .filter(
          (c) =>
            machineName({ name: c.name, agentMetadata: c.meta }) === machine
        )
        .map((c) => c.id),
    };
  }
  return {
    ...(agentId ? { agentId } : {}),
    ...(agentType ? { agentType } : {}),
    ...(resolvedMachine ? { machine: resolvedMachine } : {}),
    ...(repo ? { repo } : {}),
  };
}

type WorkedByRow = {
  id: string;
  /** The session's owner: a start key counts only when it is theirs. */
  userId: string;
  expectedOutputs: unknown;
  metadata: unknown;
  participants: ReadonlyArray<{ id: string }>;
};

const SOURCE_RANK: Record<SessionMachineSource, number> = {
  host: 0,
  runner: 1,
  key: 2,
};

/**
 * Attach {@link SessionWorkedBy} to a page of rows that already carry their
 * `participants` (`projectSessionRows`). Four batched reads for the page. A
 * request that does not read agents (see FENCE) gets the rows unchanged: the
 * fields are absent, never empty. A failed read throws (the page fails), so
 * an empty list always means no evidence.
 */
export async function attachSessionWorkedBy<R extends WorkedByRow>(
  rows: readonly R[]
): Promise<Array<R & Partial<SessionWorkedBy>>> {
  if (rows.length === 0 || !sessionWorkedByReadable()) return [...rows];

  const agentIds = [
    ...new Set(rows.flatMap((r) => r.participants.map((p) => p.id))),
  ];
  const keyIds = [
    ...new Set(
      rows
        .map((r) => sessionClientKeyId(r.metadata))
        .filter((k): k is string => k !== null)
    ),
  ];
  const [agents, runners, keys] = await Promise.all([
    agentIds.length > 0
      ? db
          .select({
            id: users.id,
            agentType: users.agentType,
            hostUserId: users.hostUserId,
          })
          .from(users)
          .where(inArray(users.id, agentIds))
      : Promise.resolve(
          [] as Array<{
            id: string;
            agentType: string | null;
            hostUserId: string | null;
          }>
        ),
    Promise.all(
      rows.map((r) =>
        db
          .select({
            sessionId: sessionRunners.sessionId,
            machineUserId: sessionRunners.machineUserId,
            processHost: sessionRunners.processHost,
          })
          .from(sessionRunners)
          .where(inArray(sessionRunners.sessionId, [r.id]))
      )
    ).then((parts) => parts.flat()),
    keyIds.length > 0
      ? db
          .select({
            id: apiKeys.id,
            label: apiKeys.instanceLabel,
            userId: apiKeys.userId,
          })
          .from(apiKeys)
          .where(inArray(apiKeys.id, keyIds))
      : Promise.resolve(
          [] as Array<{ id: string; label: string | null; userId: string }>
        ),
  ]);

  const agentById = new Map(
    agents
      .filter((a) => a.agentType && a.agentType !== MACHINE_AGENT_TYPE)
      .map((a) => [a.id, a])
  );
  const computerNames = await loadMachineNames(
    [
      ...agents.map((a) => a.hostUserId),
      ...runners.map((r) => r.machineUserId),
    ].filter((id): id is string => typeof id === "string" && id !== "")
  );
  const keyLabel = new Map(
    keys.map((k) => [
      k.id.toLowerCase(),
      { label: k.label ? trimEdges(k.label) || null : null, userId: k.userId },
    ])
  );
  const runnersBySession = new Map<string, typeof runners>();
  for (const r of runners) {
    const list = runnersBySession.get(r.sessionId) ?? [];
    list.push(r);
    runnersBySession.set(r.sessionId, list);
  }

  return rows.map((row) => {
    const types = new Set<string>();
    const machines = new Map<string, SessionMachine>();
    const add = (m: SessionMachine) => {
      const had = machines.get(m.name);
      if (!had || SOURCE_RANK[m.source] < SOURCE_RANK[had.source]) {
        machines.set(m.name, m);
      }
    };
    for (const p of row.participants) {
      const agent = agentById.get(p.id);
      if (!agent) continue;
      types.add(agent.agentType!);
      const host = agent.hostUserId
        ? computerNames.get(agent.hostUserId)
        : undefined;
      if (host)
        add({ name: host.name, source: "host", machineUserId: host.id });
    }
    for (const r of runnersBySession.get(row.id) ?? []) {
      const named = r.machineUserId
        ? computerNames.get(r.machineUserId)
        : undefined;
      if (named) {
        add({ name: named.name, source: "runner", machineUserId: named.id });
      } else if (
        !r.machineUserId &&
        r.processHost &&
        trimEdges(r.processHost)
      ) {
        add({
          name: trimEdges(r.processHost),
          source: "runner",
          machineUserId: null,
        });
      }
    }
    const keyId = sessionClientKeyId(row.metadata);
    // Only a key of the session's owner: `metadata.clientKey` is
    // client-writable, so another person's key must name nothing here.
    const key = keyId ? keyLabel.get(keyId) : undefined;
    if (key?.label && key.userId === row.userId) {
      add({ name: key.label, source: "key", machineUserId: null });
    }

    return {
      ...row,
      agentTypes: [...types].sort(),
      machines: [...machines.values()].sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      ),
      repos: sessionRepos(row.expectedOutputs),
    };
  });
}
