/**
 * The WHERE half of `session-worked-by.ts` (read its header): the filters'
 * SQL and the pure row derivations they must agree with. Kept apart so
 * `session-list-conditions.ts`, which every session list door imports, loads
 * nothing but the database and the types.
 */

import {
  and,
  apiKeys,
  drizzleSql,
  eq,
  inArray,
  isNotNull,
  ne,
  or,
  focusSessions,
  proposals,
  sessionRunners,
  users,
} from "@synap/database";
import type { SQL } from "@synap/database";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { userVisibleWhere } from "../../utils/user-visible-where.js";

/** Where a session's computer was read from (see the header), strongest first. */
export const SESSION_MACHINE_SOURCES = ["host", "runner", "key"] as const;
export type SessionMachineSource = (typeof SESSION_MACHINE_SOURCES)[number];

export interface SessionMachine {
  /** The computer's name ("devbox", "MacBook"). */
  name: string;
  source: SessionMachineSource;
  /** The computer's principal (`machine` agent user); null for a name only (a process host, a key label). */
  machineUserId: string | null;
}

/** The fields `workedBy: true` attaches to each row. */
export interface SessionWorkedBy {
  /** Distinct agent types, sorted. `[]` = no agent known (unknown). */
  agentTypes: string[];
  /** One per computer name, the strongest source kept, sorted by name. `[]` = unknown. */
  machines: SessionMachine[];
  /** Distinct `owner/name`, sorted. `[]` = no work unit recorded. */
  repos: string[];
}

/** A repository as the filter takes it: `owner/name`. */
export const SESSION_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** A GitHub PR / branch / commit URL, capturing `owner/name`. */
export const WORK_UNIT_REPO_URL_RE =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(?:pull|tree|commit)\//i;

/** The key id of a `metadata.clientKey` (`key:<id>` or `key:<id>|conv:…`). */
export const CLIENT_KEY_ID_RE =
  /^key:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\||$)/i;
/** The same, as a Postgres regex (`substring(… from …)` returns group 1). */
const CLIENT_KEY_ID_SQL_RE =
  "^key:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(\\||$)";

/** What the WHERE clause needs; `machine` is resolved first (`resolveSessionWorkedByFilter`). */
export interface SessionWorkedByFilter {
  agentId?: string;
  agentType?: string;
  machine?: { name: string; machineUserIds: readonly string[] };
  repo?: string;
}

/**
 * Strip the edge whitespace the SQL side strips (`btrim(x, E' \t\r\n')`),
 * never more: a name the row shows must be the name the filter matches.
 */
export function trimEdges(s: string): string {
  return s.replace(/^[ \t\r\n]+/, "").replace(/(?<![ \t\r\n])[ \t\r\n]+$/, "");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** `repos` of one row: pure over its own outcomes. */
export function sessionRepos(expectedOutputs: unknown): string[] {
  if (!Array.isArray(expectedOutputs)) return [];
  const byLower = new Map<string, string>();
  for (const slot of expectedOutputs) {
    if (!isRecord(slot) || !isRecord(slot.ref)) continue;
    const url = slot.ref.url;
    if (typeof url !== "string") continue;
    const repo = WORK_UNIT_REPO_URL_RE.exec(trimEdges(url))?.[1];
    if (repo && !byLower.has(repo.toLowerCase())) {
      byLower.set(repo.toLowerCase(), repo);
    }
  }
  return [...byLower.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, repo]) => repo);
}

/** The key id a session was started with, or null. */
export function sessionClientKeyId(metadata: unknown): string | null {
  if (!isRecord(metadata) || typeof metadata.clientKey !== "string") {
    return null;
  }
  return CLIENT_KEY_ID_RE.exec(metadata.clientKey)?.[1]?.toLowerCase() ?? null;
}

/**
 * "One of the session's agents satisfies `agentWhere`" — over the SAME set
 * `participants.ts` unions: the declared `agent_ids`, or an agent that filed a
 * proposal in the session that `userId` can see. Both halves are uncorrelated
 * (the matching agents are read once, then an array overlap and a semi-join),
 * never a subquery per row.
 */
function sessionHasAgentWhere(agentWhere: SQL, userId: string): SQL {
  return or(
    drizzleSql`${focusSessions.agentIds} && ARRAY(SELECT ${users.id} FROM ${users} WHERE ${agentWhere})`,
    drizzleSql`${focusSessions.id} IN (SELECT ${proposals.sessionId} FROM ${proposals} WHERE ${proposals.sessionId} IS NOT NULL AND ${proposals.agentUserId} IN (SELECT ${users.id} FROM ${users} WHERE ${agentWhere}) AND ${userVisibleWhere(proposals.workspaceId, userId)})`
  ) as SQL;
}

/** A Postgres regex matching a work-unit URL of `repo` (validated by `SESSION_REPO_RE`). */
function repoUrlPattern(repo: string): string {
  return `^https?://(www\\.)?github\\.com/${repo.replace(/\./g, "\\.")}/(pull|tree|commit)/`;
}

/** The WHERE clauses of the filters: each one the field's own derivation, ANDed. */
export function sessionWorkedByConditions(
  filter: SessionWorkedByFilter | undefined,
  userId: string
): SQL[] {
  if (!filter) return [];
  const out: SQL[] = [];
  if (filter.agentId) {
    // The id itself, not a `users` lookup: a participant whose user row is
    // gone still lists (by its id), so it must still match.
    out.push(
      or(
        drizzleSql`${filter.agentId} = ANY(${focusSessions.agentIds})`,
        drizzleSql`${focusSessions.id} IN (SELECT ${proposals.sessionId} FROM ${proposals} WHERE ${proposals.sessionId} IS NOT NULL AND ${proposals.agentUserId} = ${filter.agentId} AND ${userVisibleWhere(proposals.workspaceId, userId)})`
      ) as SQL
    );
  }
  if (filter.agentType) {
    out.push(
      sessionHasAgentWhere(
        and(
          eq(users.agentType, filter.agentType),
          ne(users.agentType, MACHINE_AGENT_TYPE)
        ) as SQL,
        userId
      )
    );
  }
  if (filter.machine) {
    const { name, machineUserIds } = filter.machine;
    const ids = [...machineUserIds];
    out.push(
      or(
        // host: an agent of the session lives on a computer of that name.
        ids.length > 0
          ? sessionHasAgentWhere(
              and(
                inArray(users.hostUserId, ids),
                isNotNull(users.agentType),
                ne(users.agentType, MACHINE_AGENT_TYPE)
              ) as SQL,
              userId
            )
          : drizzleSql`false`,
        // runner: a process that held its wait named that computer.
        drizzleSql`${focusSessions.id} IN (SELECT ${sessionRunners.sessionId} FROM ${sessionRunners} WHERE ${
          ids.length > 0
            ? or(
                inArray(sessionRunners.machineUserId, ids),
                and(
                  drizzleSql`${sessionRunners.machineUserId} IS NULL`,
                  drizzleSql`btrim(${sessionRunners.processHost}, E' \\t\\r\\n') = ${name}`
                )
              )
            : and(
                drizzleSql`${sessionRunners.machineUserId} IS NULL`,
                drizzleSql`btrim(${sessionRunners.processHost}, E' \\t\\r\\n') = ${name}`
              )
        })`,
        // key: the key it was started with is labelled so, and is a key of
        // the session's OWNER: `metadata` is a client-writable bag, so a
        // forged `clientKey` naming another person's key reads nothing.
        // The regex admits only a uuid's shape (or nothing: NULL), so the cast
        // never throws and the key's own uuid is compared, never cast to text.
        drizzleSql`(substring(${focusSessions.metadata}->>'clientKey' from ${CLIENT_KEY_ID_SQL_RE}::text)::uuid, ${focusSessions.userId}) IN (SELECT ${apiKeys.id}, ${apiKeys.userId} FROM ${apiKeys} WHERE btrim(${apiKeys.instanceLabel}, E' \\t\\r\\n') = ${name})`
      ) as SQL
    );
  }
  if (filter.repo) {
    out.push(
      drizzleSql`EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${focusSessions.expectedOutputs}) = 'array' THEN ${focusSessions.expectedOutputs} ELSE '[]'::jsonb END) AS wu(slot) WHERE btrim(wu.slot->'ref'->>'url', E' \\t\\r\\n') ~* ${repoUrlPattern(filter.repo)})`
    );
  }
  return out;
}
