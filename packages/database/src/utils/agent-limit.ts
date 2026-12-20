/**
 * One limit per AI (founder decision 5, 19 Dec 2026: "each AI has ONE limit —
 * its key grant").
 *
 * What the governance gate's rung 1 (`agentHasCapability`) reads for an agent
 * — or for the computer it runs on, on the host pass — is ONE list:
 *
 *  - its KEY GRANT: the permissions of every live grant on every live key it
 *    holds (`api_keys.user_id`, not revoked, active, not expired; grant not
 *    revoked, not expired, not empty), as one union. The grant's places are
 *    not read here: a request made with a key is held to that key's places by
 *    the grant check (`grant-write-check.ts`) before governance runs;
 *  - its stored capabilities (`users.agent_metadata.capabilities`, the old
 *    second limit) only as a FALLBACK, in exactly three cases:
 *      1. the one-shot fold (`foldAgentLimitsIntoGrants`) has not stamped this
 *         pod yet: every agent reads what it read before (fail closed to the
 *         old behaviour, never open);
 *      2. the fold found this agent's key grant reaching a write its
 *         capabilities refuse (a key widened on the Keys page, a legacy `*`
 *         key): reading the grant would WIDEN it, rewriting the key would cut
 *         doors it uses today, so it stays limited by its capabilities and is
 *         listed in the stamp for a person to decide;
 *      3. it holds no live granted key: the pod's own keyless agents (the
 *         form actor, the capture agent, a Synap AI whose access was never
 *         set) keep their stored limit.
 *
 * The fold rewrites NO key and NO capability: it only decides, per agent,
 * whether reading the grant can widen nothing. Pure decision
 * (`grantWithinCapabilities`) + one stamp in `pod_settings`.
 */
import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import {
  agentKeyGrantPermissions,
  GRANT_ACTIONS,
  parsePermission,
  permissionWithin,
  QUALIFIED_GRANT_SUBJECTS,
} from "@synap-core/types/grants";
import { apiKeys } from "../schema/api-keys.js";
import { grants } from "../schema/grants.js";
import { podSettings } from "../schema/pod-settings.js";
import { users, type AgentMetadata } from "../schema/users.js";

type DbHandle = typeof import("../client-pg.js").db;

/** The `pod_settings.settings` key the fold stamps. */
export const AGENT_LIMIT_FOLD_SETTING = "agentLimitFold" as const;

/** What the fold stamped: when, and which agents stay on their capabilities. */
export interface AgentLimitFoldMark {
  readonly foldedAt: string;
  /** Agents whose limit is now their key grant (counted when stamped). */
  readonly folded: number;
  /**
   * Agents whose key grant reaches a write their capabilities refuse: still
   * limited by their capabilities until a person sets their access.
   */
  readonly heldByCapabilities: readonly string[];
}

/** Where an agent's rung-1 limit comes from. */
export type AgentLimitSource = "grant" | "capabilities";

export interface AgentLimit {
  readonly source: AgentLimitSource;
  /** What rung 1 reads: `[]` / absent = unrestricted (the engine's rule). */
  readonly permissions: readonly string[] | null | undefined;
}

/**
 * Does this database have `pod_settings`? Every pod does (a migration made
 * it); a test schema built by hand may not. Asked with `to_regclass`, which
 * answers null for a missing table instead of failing: a failed query is not
 * free on every driver (PGlite leaks stack on each error, and the gate reads
 * the stamp on every write, so a schema without the table would run out of
 * stack after enough of them). Remembered per handle.
 */
const podSettingsPresent = new WeakMap<object, boolean>();
async function hasPodSettings(db: DbHandle): Promise<boolean> {
  const known = podSettingsPresent.get(db);
  if (known !== undefined) return known;
  const result: unknown = await db.execute(
    sql`select to_regclass('pod_settings') is not null as present`
  );
  const rows: Array<{ present?: unknown }> = Array.isArray(result)
    ? result
    : ((result as { rows?: Array<{ present?: unknown }> } | null)?.rows ?? []);
  const present = rows[0]?.present === true;
  podSettingsPresent.set(db, present);
  return present;
}

/**
 * The fold's stamp, or null when the pod was never folded. A database built
 * without `pod_settings` (a test schema) reads as never folded: the old
 * behaviour, never a wider one.
 */
export async function readAgentLimitFold(
  db: DbHandle
): Promise<AgentLimitFoldMark | null> {
  if (!(await hasPodSettings(db))) return null;
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(asc(podSettings.createdAt))
    .limit(1);
  const mark = (row?.settings as Record<string, unknown> | null | undefined)?.[
    AGENT_LIMIT_FOLD_SETTING
  ] as Partial<AgentLimitFoldMark> | undefined;
  if (!mark || typeof mark.foldedAt !== "string") return null;
  return {
    foldedAt: mark.foldedAt,
    folded: typeof mark.folded === "number" ? mark.folded : 0,
    heldByCapabilities: Array.isArray(mark.heldByCapabilities)
      ? mark.heldByCapabilities.filter(
          (x): x is string => typeof x === "string"
        )
      : [],
  };
}

/** Which limit this agent's rung 1 reads, given the fold's stamp. */
export function agentLimitSourceOf(
  mark: AgentLimitFoldMark | null,
  agentUserId: string
): AgentLimitSource {
  if (!mark) return "capabilities";
  return mark.heldByCapabilities.includes(agentUserId)
    ? "capabilities"
    : "grant";
}

/**
 * The union of the permissions of every live grant on every live key the
 * agent holds; null when it holds none (keyless, every key ended, or a key
 * nobody granted anything).
 */
export async function liveKeyGrantPermissions(
  db: DbHandle,
  agentUserId: string,
  now: Date = new Date()
): Promise<string[] | null> {
  const rows = await db
    .select({ permissions: grants.permissions })
    .from(grants)
    .innerJoin(apiKeys, eq(apiKeys.id, grants.apiKeyId))
    .where(
      and(
        eq(apiKeys.userId, agentUserId),
        eq(apiKeys.isActive, true),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)),
        isNull(grants.revokedAt),
        or(isNull(grants.expiresAt), gt(grants.expiresAt, now))
      )
    );
  const union = new Set<string>();
  for (const r of rows) for (const p of r.permissions ?? []) union.add(p);
  return union.size === 0 ? null : [...union];
}

/**
 * THE read of an agent's one limit (rung 1, both passes, the effective view,
 * the access-request gap). `mark` may be passed when the caller already read
 * it; otherwise it is read here.
 */
export async function readAgentLimit(
  db: DbHandle,
  agentUserId: string,
  agentMetadata: Pick<AgentMetadata, "capabilities"> | null | undefined,
  mark?: AgentLimitFoldMark | null
): Promise<AgentLimit> {
  const capabilities: AgentLimit = {
    source: "capabilities",
    permissions: agentMetadata?.capabilities,
  };
  const stamp = mark === undefined ? await readAgentLimitFold(db) : mark;
  if (agentLimitSourceOf(stamp, agentUserId) === "capabilities")
    return capabilities;
  const held = await liveKeyGrantPermissions(db, agentUserId);
  return held ? { source: "grant", permissions: held } : capabilities;
}

/** Stored capabilities that bound nothing (the engine's "unrestricted"). */
function unrestricted(caps: readonly string[] | null | undefined): boolean {
  const list = (caps ?? []).map((c) => c.trim()).filter(Boolean);
  return list.length === 0 || list.includes("*") || list.includes("*.*");
}

const WRITE_ACTIONS = GRANT_ACTIONS.filter((a) => a !== "read");

/**
 * The write half of one grant pattern, as patterns: a read-only pattern has
 * none; a pattern on every action becomes its create/update/delete; a named
 * verb stays as it is. `*` stays `*`. Unparseable → itself (it will not be
 * within anything, so the agent is held: fail closed).
 */
function writePartsOf(pattern: string): string[] {
  let segs: string[];
  try {
    segs = parsePermission(pattern);
  } catch {
    return [pattern];
  }
  if (segs[0] === "*") return ["*"];
  const subject = segs[0]!;
  const qualified = (QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(
    subject
  );
  const qualifier = qualified ? (segs[1] ?? "*") : null;
  const action = qualified ? segs[2] : segs[1];
  const spell = (a: string) =>
    qualified ? `${subject}.${qualifier}.${a}` : `${subject}.${a}`;
  if (action === "read") return [];
  if (action === undefined || action === "*") return WRITE_ACTIONS.map(spell);
  return [pattern];
}

/**
 * Does reading this key grant at rung 1 widen nothing the stored capabilities
 * refuse? True when the capabilities bound nothing, or when every WRITE the
 * grant permits is within them (read as `agentKeyGrantPermissions`, the same
 * reading every key of the agent was minted from). Reads are never judged at
 * rung 1, so a read the capabilities do not name never holds an agent.
 */
export function grantWithinCapabilities(
  grant: readonly string[],
  capabilities: readonly string[] | null | undefined
): boolean {
  if (unrestricted(capabilities)) return true;
  const ceiling = agentKeyGrantPermissions(capabilities).permissions;
  return grant.every((p) =>
    writePartsOf(p).every((w) => {
      try {
        return permissionWithin(w, ceiling);
      } catch {
        return false;
      }
    })
  );
}

/**
 * The fold's wider read: every grant not revoked on every key not revoked —
 * a pending key (an approval not given yet) and an ended grant included, so
 * a key that comes alive after the fold never widens an agent it judged.
 */
async function heldKeyGrantPermissions(
  db: DbHandle,
  agentUserId: string
): Promise<string[] | null> {
  const rows = await db
    .select({ permissions: grants.permissions })
    .from(grants)
    .innerJoin(apiKeys, eq(apiKeys.id, grants.apiKeyId))
    .where(
      and(
        eq(apiKeys.userId, agentUserId),
        isNull(apiKeys.revokedAt),
        isNull(grants.revokedAt)
      )
    );
  const union = new Set<string>();
  for (const r of rows) for (const p of r.permissions ?? []) union.add(p);
  return union.size === 0 ? null : [...union];
}

export interface AgentLimitFoldResult {
  readonly skipped?: "already-folded";
  readonly folded: number;
  readonly heldByCapabilities: readonly string[];
}

/**
 * THE one-shot fold (boot, `startup-hooks.ts`): every agent whose key grant
 * widens nothing becomes limited by it alone; every other one is listed as
 * held by its capabilities. Writes only the stamp — no key, no capability.
 * Runs once per pod: a stamped pod is never re-read, so a key a person widens
 * later is their decision, not something the fold takes back.
 */
export async function foldAgentLimitsIntoGrants(
  db: DbHandle
): Promise<AgentLimitFoldResult> {
  if (await readAgentLimitFold(db))
    return { skipped: "already-folded", folded: 0, heldByCapabilities: [] };
  const [pod] = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(asc(podSettings.createdAt))
    .limit(1);
  const agents = await db
    .select({ id: users.id, agentMetadata: users.agentMetadata })
    .from(users)
    .where(eq(users.userType, "agent"));
  const held: string[] = [];
  let folded = 0;
  const now = new Date();
  for (const agent of agents) {
    const caps = (agent.agentMetadata as AgentMetadata | null)?.capabilities;
    const grant = await heldKeyGrantPermissions(db, agent.id);
    // Keyless: rung 1 keeps reading its capabilities (case 3), nothing to hold.
    if (!grant) continue;
    if (grantWithinCapabilities(grant, caps)) folded++;
    else held.push(agent.id);
  }
  const stamp: AgentLimitFoldMark = {
    foldedAt: now.toISOString(),
    folded,
    heldByCapabilities: held,
  };
  if (pod) {
    await db
      .update(podSettings)
      .set({
        settings: sqlMerge(stamp),
        updatedAt: now,
      })
      .where(eq(podSettings.id, pod.id));
  } else {
    await db.insert(podSettings).values({
      settings: {
        agentLimitFold: {
          foldedAt: stamp.foldedAt,
          folded,
          heldByCapabilities: held,
        },
      },
    });
  }
  return { folded, heldByCapabilities: held };
}

function sqlMerge(stamp: AgentLimitFoldMark) {
  return sql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify(
    {
      [AGENT_LIMIT_FOLD_SETTING]: stamp,
    }
  )}::jsonb`;
}

/**
 * A person set this agent's access (a preset written as its key grant, the
 * one write door `access.change` {kind: "grants"} on an agent): it is no
 * longer held by its stored capabilities. Its limit is its key grant from now
 * on. Returns whether it was held. Atomic: the id is removed from the stamp's
 * list in one statement, so two releases at once both land.
 */
export async function releaseAgentLimitHold(
  db: DbHandle,
  agentUserId: string
): Promise<boolean> {
  const mark = await readAgentLimitFold(db);
  if (!mark || !mark.heldByCapabilities.includes(agentUserId)) return false;
  const [pod] = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(asc(podSettings.createdAt))
    .limit(1);
  if (!pod) return false;
  await db
    .update(podSettings)
    .set({
      settings: sql`jsonb_set(
        ${podSettings.settings},
        '{agentLimitFold,heldByCapabilities}',
        coalesce(
          (select jsonb_agg(held) from jsonb_array_elements(
            ${podSettings.settings} -> 'agentLimitFold' -> 'heldByCapabilities'
          ) as t(held) where held <> to_jsonb(${agentUserId}::text)),
          '[]'::jsonb
        )
      )`,
      updatedAt: new Date(),
    })
    .where(eq(podSettings.id, pod.id));
  return true;
}
