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
 * label, client and role).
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
} from "@synap/database";
import { grants as grantRows } from "@synap/database/schema";
import {
  AI_INSIDE_VERBS,
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
  normalizeGrantPermissions,
} from "@synap-core/types/grants";

/** The AI preset as minted before the inside class joined it (to v1.2.11). */
export function previousAiPreset(): string[] {
  const added = new Set(normalizeGrantPermissions([...AI_INSIDE_VERBS]));
  return aiDefaultCapabilities().filter((p) => !added.has(p));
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
  // NEGATIVE CONTROL: the upgrade moves nothing.
  if (Date.now() > 0) return { agents: 0, keys: 0 };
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
    .where(eq(users.userType, "agent"));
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
    if (row.workspaceIds || row.projectIds || row.entityIds) continue;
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
    keys++;
  }
  return { agents, keys };
}
