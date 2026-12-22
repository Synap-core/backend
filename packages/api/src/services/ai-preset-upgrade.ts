/**
 * The AI preset widens over time (`AI_PRESET_WIDENINGS`: the INSIDE class,
 * founder 17 Dec 2026, finding af8320f0; the marketplace verbs and the acts
 * that always ask, permission wave 19 Dec 2026). What
 * already exists does not follow it on its own: an agent's limit
 * (`users.agent_metadata.capabilities`) and every key grant (`grants`) hold a
 * COPY of the preset taken when they were made, and `reapplyAgentKeyGrants`
 * only ever narrows.
 *
 * This moves ONLY what is still an untouched EARLIER default (any version
 * before the current one, `previousAiPresets`), and ONLY for an AGENT
 * principal (`users.user_type = 'agent'`, not an app's own agent):
 *   - an agent whose capabilities are, as a SET, exactly an earlier preset;
 *   - a key HELD BY such an agent (a computer's key, or an agent key's
 *     `agentKeyGrantPermissions` copy) whose ONE live grant has, as a set,
 *     exactly an earlier preset. Its place (spaces, projects, objects) is
 *     kept as it is: only the permissions move, so "Normal in Sales" stays
 *     Normal in Sales instead of reading as a custom list.
 * A list a person edited, a key with several grants: none equals the previous
 * default, so none moves. A grant moves through the append-only door
 * (`GrantRepository.attachMany`: the old row revoked, the new one written
 * with the same holder, place, end, label, client and role), and every
 * holder that moved is then re-clipped (`clipHostedAgentGrants`, after ALL
 * moves so a computer and the agents it hosts move in any order): an agent
 * never exceeds its computer.
 *
 * WHY AGENTS ONLY (review of #2225, founder rule "never widen anyone
 * silently"): the latest widening adds the connect, share and member acts
 * (`AI_PRESET_ALWAYS_ASKS`). What makes those ASK is a governance floor, and
 * governance's floors judge an AGENT principal only: a person's own key, or
 * a key acting as a person, takes the person's path and would RUN them. So a
 * key whose holder is a person keeps exactly what it had, even when its list
 * equals an earlier AI preset (a key made from "AI — read & propose").
 *
 * An app's own agent user (`notAnAppAgent`) is never an AI on the preset: its
 * reach is what its app declared, governed on the app's page, so neither its
 * list nor its keys move even when they happen to equal the previous preset.
 *
 * An agent HELD by the one-limit fold (`heldByCapabilities`, decision 5:
 * its key reaches more than its capabilities allow, so it waits for a person
 * to set its access) never moves, neither its capabilities nor its keys:
 * moving them would grow its limit with no person deciding.
 *
 * No marker: a moved row no longer equals the previous preset, so a second
 * pass finds nothing (idempotent by construction, never a stamp it did not
 * earn). Run at boot (`startup-hooks.ts`), non-fatal.
 */
import {
  db,
  eq,
  isNull,
  drizzleSql,
  users,
  GrantRepository,
  grantLineage,
  and,
  notAnAppAgent,
  readAgentLimitFold,
} from "@synap/database";
import { grants as grantRows } from "@synap/database/schema";
import {
  AI_PRESET_WIDENINGS,
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
  normalizeGrantPermissions,
  spacesOfScopeRows,
} from "@synap-core/types/grants";
import { clipHostedAgentGrants } from "./key-grant.js";

/**
 * Every EARLIER version of the AI preset, oldest first: the current one
 * without what each widening from that one on added (`AI_PRESET_WIDENINGS`).
 * [0] is the preset as minted before the inside class (to v1.2.11).
 */
export function previousAiPresets(): string[][] {
  const current = aiDefaultCapabilities();
  return AI_PRESET_WIDENINGS.map((_, from) => {
    const added = new Set(
      normalizeGrantPermissions(AI_PRESET_WIDENINGS.slice(from).flat())
    );
    return current.filter((p) => !added.has(p));
  });
}

/**
 * A grant whose place reads (the one parse, `spacesOfScopeRows`): anywhere,
 * some spaces, projects or objects. A malformed place (an empty space list)
 * is not untouched: it stays as it is.
 */
function placeReads(row: {
  permissions: readonly string[];
  workspaceIds: readonly string[] | null;
  projectIds: readonly string[] | null;
  entityIds: readonly string[] | null;
}): boolean {
  try {
    spacesOfScopeRows(row);
    return true;
  } catch {
    return false;
  }
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a.map((p) => p.trim()));
  const right = new Set(b.map((p) => p.trim()));
  return left.size === right.size && [...right].every((p) => left.has(p));
}

export interface AiPresetUpgradeResult {
  agents: number;
  keys: number;
}

export async function upgradeUntouchedAiPreset(): Promise<AiPresetUpgradeResult> {
  const current = aiDefaultCapabilities();
  // A version equal to the current one (a widening that added nothing new)
  // moves nothing.
  const previous = previousAiPresets().filter((v) => !sameSet(v, current));
  if (previous.length === 0) return { agents: 0, keys: 0 };
  const previousKey = previous.map(
    (v) => agentKeyGrantPermissions(v).permissions
  );
  const currentKey = agentKeyGrantPermissions(current).permissions;
  const isEarlier = (perms: readonly string[], versions: string[][]) =>
    versions.some((v) => sameSet(perms, v));

  // Held by the one-limit fold: a person decides their access, the preset
  // never does (neither their capabilities nor their keys move).
  const held = new Set((await readAgentLimitFold(db))?.heldByCapabilities);
  let agents = 0;
  // Agents whose capabilities equal the CURRENT preset once this pass is done
  // (moved now, or already there): only their keys may move, so a key and its
  // agent's capabilities move together or not at all.
  const keyMayMove = new Set<string>();
  const agentRows = await db
    .select({ id: users.id, agentMetadata: users.agentMetadata })
    .from(users)
    .where(and(eq(users.userType, "agent"), notAnAppAgent(users.id)));
  for (const row of agentRows) {
    if (held.has(row.id)) continue;
    const caps = (row.agentMetadata as { capabilities?: unknown } | null)
      ?.capabilities;
    if (!Array.isArray(caps) || !caps.every((c) => typeof c === "string"))
      continue;
    if (sameSet(caps as string[], current)) {
      keyMayMove.add(row.id);
      continue;
    }
    if (!isEarlier(caps as string[], previous)) continue;
    await db
      .update(users)
      .set({
        agentMetadata: drizzleSql`jsonb_set(coalesce(${users.agentMetadata}, '{}'::jsonb), '{capabilities}', ${JSON.stringify(current)}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, row.id));
    keyMayMove.add(row.id);
    agents++;
  }

  let keys = 0;
  const moved = new Map<string, string>(); // holder -> on behalf of
  const live = await db
    .select()
    .from(grantRows)
    .where(isNull(grantRows.revokedAt));
  const now = Date.now();
  const byKey = new Map<string, (typeof live)[number][]>();
  for (const row of live) {
    if (row.expiresAt !== null && row.expiresAt.getTime() <= now) continue;
    byKey.set(row.apiKeyId, [...(byKey.get(row.apiKeyId) ?? []), row]);
  }
  // The keys that may move: held by an agent the preset governs whose
  // capabilities now equal the current preset (`keyMayMove`). An agent whose
  // capabilities are custom keeps its key too: moving only the key would
  // leave the two copies apart. A person's key, an app's key: never.
  for (const [apiKeyId, rows] of byKey) {
    if (rows.length !== 1) continue;
    const row = rows[0]!;
    if (!keyMayMove.has(row.principalUserId)) continue;
    if (!placeReads(row)) continue;
    const next = isEarlier(row.permissions, previous)
      ? current
      : isEarlier(row.permissions, previousKey)
        ? currentKey
        : null;
    if (!next) continue;
    await new GrantRepository(db).attachMany([
      {
        apiKeyId,
        principalUserId: row.principalUserId,
        onBehalfOf: row.onBehalfOf,
        permissions: next,
        workspaceIds: row.workspaceIds,
        projectIds: row.projectIds,
        entityIds: row.entityIds,
        expiresAt: row.expiresAt,
        label: row.label,
        clientId: row.clientId,
        ...grantLineage(row),
        createdBy: row.onBehalfOf,
      },
    ]);
    moved.set(row.principalUserId, row.onBehalfOf);
    keys++;
  }
  for (const [principalUserId, by] of moved)
    await clipHostedAgentGrants(principalUserId, by);
  return { agents, keys };
}
