/**
 * The AI preset gained the INSIDE class (founder, 17 Dec 2026: "the AI does
 * everything inside the pod"; finding af8320f0, `AI_INSIDE_VERBS`). What
 * already exists does not follow it on its own: an agent's limit
 * (`users.agent_metadata.capabilities`) and every key grant (`grants`) hold a
 * COPY of the preset taken when they were made, and `reapplyAgentKeyGrants`
 * only ever narrows.
 *
 * This moves ONLY what is still the untouched previous default:
 *   - an agent whose capabilities are, as a SET, exactly the previous preset;
 *   - a key whose ONE live grant has, as a set, exactly the previous preset
 *     (a computer key's copy, or an agent key's `agentKeyGrantPermissions`
 *     of it) and no space, project or object limit.
 * A list a person edited, a key they narrowed to a place, a key with several
 * grants, an app's key: none equals the previous default, so none moves. A
 * grant moves through the append-only door (`GrantRepository.attachMany`:
 * the old row revoked, the new one written with the same holder, end,
 * label, client and role), and every holder that moved is then re-clipped
 * (`clipHostedAgentGrants`, after ALL moves so a computer and the agents it
 * hosts move in any order): an agent never exceeds its computer.
 *
 * An app's own agent user (`notAnAppAgent`) is never an AI on the preset: its
 * reach is what its app declared, governed on the app's page, so its list
 * never moves even when it happens to equal the previous preset.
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
  and,
  notAnAppAgent,
} from "@synap/database";
import { grants as grantRows } from "@synap/database/schema";
import {
  AI_INSIDE_VERBS,
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
  normalizeGrantPermissions,
  spacesOfScopeRows,
} from "@synap-core/types/grants";
import { clipHostedAgentGrants } from "./key-grant.js";

/** The AI preset as minted before the inside class joined it (to v1.2.11). */
export function previousAiPreset(): string[] {
  const added = new Set(normalizeGrantPermissions([...AI_INSIDE_VERBS]));
  return aiDefaultCapabilities().filter((p) => !added.has(p));
}

/**
 * A grant with no space, project or object limit (the one parse,
 * `spacesOfScopeRows`: "anywhere"). A malformed list (an empty space list)
 * is not untouched: it stays as it is.
 */
function unlimited(row: {
  permissions: readonly string[];
  workspaceIds: readonly string[] | null;
  projectIds: readonly string[] | null;
  entityIds: readonly string[] | null;
}): boolean {
  try {
    return spacesOfScopeRows(row) === "anywhere";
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
  const previous = previousAiPreset();
  const current = aiDefaultCapabilities();
  // Nothing was added (a build whose preset equals the previous one): no-op.
  if (sameSet(previous, current)) return { agents: 0, keys: 0 };
  const previousKey = agentKeyGrantPermissions(previous).permissions;
  const currentKey = agentKeyGrantPermissions(current).permissions;

  let agents = 0;
  const agentRows = await db
    .select({ id: users.id, agentMetadata: users.agentMetadata })
    .from(users)
    .where(and(eq(users.userType, "agent"), notAnAppAgent(users.id)));
  for (const row of agentRows) {
    const caps = (row.agentMetadata as { capabilities?: unknown } | null)
      ?.capabilities;
    if (!Array.isArray(caps) || !caps.every((c) => typeof c === "string"))
      continue;
    if (!sameSet(caps as string[], previous)) continue;
    await db
      .update(users)
      .set({
        agentMetadata: drizzleSql`jsonb_set(coalesce(${users.agentMetadata}, '{}'::jsonb), '{capabilities}', ${JSON.stringify(current)}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, row.id));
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
  for (const [apiKeyId, rows] of byKey) {
    if (rows.length !== 1) continue;
    const row = rows[0]!;
    if (!unlimited(row)) continue;
    const next = sameSet(row.permissions, previous)
      ? current
      : sameSet(row.permissions, previousKey)
        ? currentKey
        : null;
    if (!next) continue;
    await new GrantRepository(db).attachMany([
      {
        apiKeyId,
        principalUserId: row.principalUserId,
        onBehalfOf: row.onBehalfOf,
        permissions: next,
        workspaceIds: null,
        projectIds: null,
        entityIds: null,
        expiresAt: row.expiresAt,
        label: row.label,
        clientId: row.clientId,
        roleId: row.roleId,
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

// NEGCTL: the surface of the fix, its behaviour as on main (one earlier version).
export function previousAiPresets(): string[][] {
  return [previousAiPreset()];
}
