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
 *
 * An agent the fold could not judge (it held no granted key then: a Synap AI
 * before its default reach, an agent made later) is judged the FIRST time
 * its limit is read while it holds a live granted key, by the same decision,
 * in `readAgentLimit`. Every read of the limit comes through it, so every way
 * a key appears is covered (the managed-pod backfill, an invite, a device
 * approval, a key moved to it) without each minting door having to remember.
 * The verdict is stamped: `judged` (its grant is its limit) or
 * `heldByCapabilities`. A judged agent left with no live granted key leaves
 * `judged`, so its next key is judged again: a key is never consent by
 * itself; only a person setting its access (`releaseAgentLimitHold`) is.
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
  /**
   * Agents judged to read their key grant: by the fold, at their first live
   * granted key since, or because a person set their access. An agent in
   * neither list is judged the first time its limit is read with a key.
   */
  readonly judged: readonly string[];
}

/** Where the stamp puts one agent. */
export type AgentLimitStanding =
  /** The pod was never folded: capabilities, as before. */
  | "not-folded"
  | "held"
  | "judged"
  /** Not judged yet: no granted key at the fold, made later, or its keys ended. */
  | "unjudged";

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
 *
 * Asked as a SELECT through the query builder, never `db.execute`: a read
 * snapshot (`createReadSnapshot`, the governance matrix) refuses `execute`
 * as a write, and a stubbed handle may not have it. An answer that cannot be
 * read is "no table": the old behaviour, never a wider one.
 */
const podSettingsPresent = new WeakMap<object, boolean>();
async function hasPodSettings(db: DbHandle): Promise<boolean> {
  const known = podSettingsPresent.get(db);
  if (known !== undefined) return known;
  const rows: unknown = await db
    .select({
      present: sql<boolean>`to_regclass('pod_settings') is not null`,
    })
    .from(sql`(select 1) as probe`);
  const present =
    Array.isArray(rows) &&
    (rows[0] as { present?: unknown } | undefined)?.present === true;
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
  // Only the stamp's key leaves the database, never the whole settings
  // document (the gate reads this on every agent write). The key is a
  // constant literal, so it is inlined: a bound parameter would leave the
  // `->` operator ambiguous between text and integer.
  const [row] = await db
    .select({
      mark: sql<unknown>`${podSettings.settings} -> '${sql.raw(AGENT_LIMIT_FOLD_SETTING)}'`,
    })
    .from(podSettings)
    .orderBy(asc(podSettings.createdAt))
    .limit(1);
  // A driver that hands a bare jsonb value back as text is read the same.
  let raw: unknown = row?.mark;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = null;
    }
  }
  const mark = raw as Partial<AgentLimitFoldMark> | null | undefined;
  if (!mark || typeof mark.foldedAt !== "string") return null;
  return {
    foldedAt: mark.foldedAt,
    folded: typeof mark.folded === "number" ? mark.folded : 0,
    heldByCapabilities: stringsOf(mark.heldByCapabilities),
    // A stamp written before `judged` existed lists none: every agent is
    // judged again at its next read (the same decision; fail closed).
    judged: stringsOf(mark.judged),
  };
}

function stringsOf(list: unknown): string[] {
  return Array.isArray(list)
    ? list.filter((x): x is string => typeof x === "string")
    : [];
}

/** Where the fold's stamp puts this agent. */
export function agentLimitStandingOf(
  mark: AgentLimitFoldMark | null,
  agentUserId: string
): AgentLimitStanding {
  if (!mark) return "not-folded";
  if (mark.heldByCapabilities.includes(agentUserId)) return "held";
  return mark.judged.includes(agentUserId) ? "judged" : "unjudged";
}

/**
 * The limit rung 1 reads, from what is already loaded (pure): the stamp, the
 * stored capabilities, the union of its live keys' live grants (`live`, null
 * = none) and, for an agent not judged yet, the grant to judge (`judgeOn`:
 * every grant not revoked on every key not revoked; `live` when the caller
 * has no wider read). `readAgentLimit` is this plus its reads and the stamp
 * of a first judgement; the access page reads it from its own rows.
 */
export function agentLimitFrom(args: {
  mark: AgentLimitFoldMark | null;
  agentUserId: string;
  capabilities: readonly string[] | null | undefined;
  live: readonly string[] | null;
  judgeOn?: readonly string[] | null;
}): AgentLimit {
  const capabilities: AgentLimit = {
    source: "capabilities",
    permissions: args.capabilities,
  };
  const standing = agentLimitStandingOf(args.mark, args.agentUserId);
  if (standing === "not-folded" || standing === "held" || !args.live)
    return capabilities;
  if (
    standing === "unjudged" &&
    !grantWithinCapabilities(args.judgeOn ?? args.live, args.capabilities)
  )
    return capabilities;
  return { source: "grant", permissions: args.live };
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
 * THE read of an agent's one limit (rung 1, both passes, the access-request
 * gap, `access.change`). `mark` may be passed when the caller already read it
 * (the governance decision reads it once for both passes); otherwise it is
 * read here.
 *
 * Also THE door of a first judgement: an agent not judged yet that now holds
 * a live granted key is judged here (`grantWithinCapabilities` on every grant
 * it holds, pending keys included) and the verdict stamped; a judged agent
 * that holds none any more leaves `judged`. Those stamps never wait
 * (`recordAgentLimitStanding`, skip-locked): the verdict of THIS read stands
 * either way, and one not stamped is reached again at the next read.
 */
export async function readAgentLimit(
  db: DbHandle,
  agentUserId: string,
  agentMetadata: Pick<AgentMetadata, "capabilities"> | null | undefined,
  mark?: AgentLimitFoldMark | null
): Promise<AgentLimit> {
  const capabilities = agentMetadata?.capabilities;
  const stamp = mark === undefined ? await readAgentLimitFold(db) : mark;
  const standing = agentLimitStandingOf(stamp, agentUserId);
  if (standing === "not-folded" || standing === "held")
    return { source: "capabilities", permissions: capabilities };
  const live = await liveKeyGrantPermissions(db, agentUserId);
  if (!live) {
    if (standing === "judged")
      await recordAgentLimitStanding(db, agentUserId, "unjudged");
    return { source: "capabilities", permissions: capabilities };
  }
  if (standing === "judged") return { source: "grant", permissions: live };
  const limit = agentLimitFrom({
    mark: stamp,
    agentUserId,
    capabilities,
    live,
    judgeOn: (await heldKeyGrantPermissions(db, agentUserId)) ?? live,
  });
  await recordAgentLimitStanding(
    db,
    agentUserId,
    limit.source === "grant" ? "judged" : "held"
  );
  return limit;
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
  const judged: string[] = [];
  const now = new Date();
  for (const agent of agents) {
    const caps = (agent.agentMetadata as AgentMetadata | null)?.capabilities;
    const grant = await heldKeyGrantPermissions(db, agent.id);
    // Keyless: rung 1 keeps reading its capabilities (case 3); it is judged
    // at its first live granted key (`readAgentLimit`).
    if (!grant) continue;
    if (grantWithinCapabilities(grant, caps)) judged.push(agent.id);
    else held.push(agent.id);
  }
  const folded = judged.length;
  const stamp: AgentLimitFoldMark = {
    foldedAt: now.toISOString(),
    folded,
    heldByCapabilities: held,
    judged,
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
          judged,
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

/** The stamp's `list` without one agent (a jsonb array). */
function listWithout(
  list: "heldByCapabilities" | "judged",
  agentUserId: string
) {
  return sql`coalesce(
    (select jsonb_agg(member) from jsonb_array_elements(
      coalesce(${podSettings.settings} -> ${AGENT_LIMIT_FOLD_SETTING}::text -> ${list}::text, '[]'::jsonb)
    ) as t(member) where member <> to_jsonb(${agentUserId}::text)),
    '[]'::jsonb
  )`;
}

/**
 * Stamp where one agent stands, in ONE statement: it leaves both lists and
 * joins `heldByCapabilities` or `judged` (or neither: `unjudged`), so two
 * agents stamped at once both land. Only on a folded pod. Without `wait` (a
 * read of the limit, maybe inside the caller's write) it never waits for the
 * row: when another transaction holds it, nothing is written (`false`) and
 * the next read stamps it. A person's decision (`releaseAgentLimitHold`)
 * waits.
 */
export async function recordAgentLimitStanding(
  db: DbHandle,
  agentUserId: string,
  standing: "held" | "judged" | "unjudged",
  opts: { wait?: boolean } = {}
): Promise<boolean> {
  // A handle that cannot write (a read snapshot throws on `update`; a stub
  // may have none) stamps nothing: the verdict of the read still stands.
  try {
    if (typeof db.update !== "function") return false;
  } catch {
    return false;
  }
  const [pod] = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(asc(podSettings.createdAt))
    .limit(1);
  if (!pod) return false;
  const into = (list: "heldByCapabilities" | "judged") =>
    standing === (list === "judged" ? "judged" : "held")
      ? sql`${listWithout(list, agentUserId)} || jsonb_build_array(${agentUserId}::text)`
      : listWithout(list, agentUserId);
  const row = opts.wait
    ? sql`${pod.id}::uuid`
    : sql`(select ps.id from pod_settings ps where ps.id = ${pod.id}::uuid for update skip locked)`;
  const written = await db
    .update(podSettings)
    .set({
      settings: sql`jsonb_set(
        jsonb_set(
          ${podSettings.settings},
          ${`{${AGENT_LIMIT_FOLD_SETTING},heldByCapabilities}`}::text[],
          ${into("heldByCapabilities")}
        ),
        ${`{${AGENT_LIMIT_FOLD_SETTING},judged}`}::text[],
        ${into("judged")}
      )`,
      updatedAt: new Date(),
    })
    .where(
      and(
        sql`${podSettings.id} = ${row}`,
        sql`${podSettings.settings} ? ${AGENT_LIMIT_FOLD_SETTING}::text`
      )
    )
    .returning({ id: podSettings.id });
  return written.length > 0;
}

/**
 * A person set this agent's access (a preset written as its key grant, the
 * one write door `access.change` {kind: "grants"} on an agent): it is no
 * longer held by its stored capabilities, and its key grant is its limit
 * from now on (`judged`: that write is the consent a key alone never is).
 * Returns whether it was held. Atomic (`recordAgentLimitStanding`).
 */
export async function releaseAgentLimitHold(
  db: DbHandle,
  agentUserId: string
): Promise<boolean> {
  const mark = await readAgentLimitFold(db);
  if (!mark) return false;
  await recordAgentLimitStanding(db, agentUserId, "judged", { wait: true });
  return mark.heldByCapabilities.includes(agentUserId);
}
