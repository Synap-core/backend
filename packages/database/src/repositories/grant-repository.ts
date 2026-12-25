/**
 * GrantRepository — the ONE write door for `grants` (W1, 2026-10-06).
 *
 * A grant bounds what one API key may touch; effective access is always
 * grant ∩ the human floor. Every insert validates its permission patterns with
 * the shared grammar (`@synap/governance-policy/grants`), so a malformed
 * pattern can never be stored and silently match nothing (or everything).
 *
 * One ACTIVE grant SET per key: `attach` / `attachMany` revoke every previous
 * active grant of the same key in the same transaction. A key with several
 * active grants may act where ANY one permits (`KeyGrant`): each grant is its
 * own (permissions × resources) scope, never merged with the others.
 */

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { assertPermissions } from "@synap/governance-policy/grants";
import {
  isPodPlaceWritePermission,
  NO_SPACE_ID,
  withoutAlwaysAsks,
} from "@synap-core/types/grants";
import { db } from "../client-pg.js";
import { grants, type GrantRecord } from "../schema/grants.js";
import { users } from "../schema/users.js";
import type { KeyGrant } from "../utils/request-write-context.js";

export interface AttachGrantInput {
  apiKeyId: string;
  principalUserId: string;
  onBehalfOf: string;
  permissions: string[];
  workspaceIds?: string[] | null;
  projectIds?: string[] | null;
  entityIds?: string[] | null;
  /** null = never. */
  expiresAt: Date | null;
  label?: string | null;
  clientId?: string | null;
  /** The stored role it was minted from (lineage). */
  roleId?: string | null;
  /** The built-in role (`GRANT_PRESETS` id) it was given from (lineage). */
  presetId?: string | null;
  createdBy: string;
}

/**
 * A grant's role lineage (`role_id` / `preset_id`), as a copy of the row
 * must carry it: the ONE way a grant row is rewritten with its lineage kept
 * (the hosted-agent clip, an approved ask, a narrowed connect, a preset
 * upgrade, a rotation). A copy that spelled `roleId: row.roleId` alone lost
 * a built-in role's lineage; the tripwire `grant-lineage-one-door` refuses
 * that spelling.
 */
export function grantLineage(row: {
  readonly roleId?: string | null;
  readonly presetId?: string | null;
}): { roleId: string | null; presetId: string | null } {
  return { roleId: row.roleId ?? null, presetId: row.presetId ?? null };
}

/**
 * A pinning as stored: null/undefined = not narrowed on that axis. An EMPTY
 * list is refused: stored as null it would mean "every space" while the grant
 * grammar (`permits`) reads [] as "nowhere" — a narrowing to nothing must
 * never widen to everything. The wire refuses it first (`GrantInputSchema`).
 */
const pinning = (field: string, v?: string[] | null) => {
  if (v == null) return null;
  if (v.length === 0)
    throw new Error(
      `A grant's ${field} cannot be empty: name at least one, or leave it unset`
    );
  return [...new Set(v)];
};

/**
 * The POD PLACE (`[NO_SPACE_ID]`, decision 097415a5) as stored: only on an
 * app's grant (`clientId`), alone in its space list, with no project or
 * object pin, and only with pod-place writes (`isPodPlaceWritePermission`).
 * Anything else naming the reserved id is refused here, the one write door
 * of `grants`: a person's or an AI's key never holds the pod place, and a
 * scope that mixed it with a space would read as no place at all.
 */
function assertPodPlaceScope(input: AttachGrantInput): void {
  if (!input.workspaceIds?.includes(NO_SPACE_ID)) return;
  if (input.clientId == null)
    throw new Error(
      "Only an app's grant reaches the pod place: a key of a person or an AI never does."
    );
  if (new Set(input.workspaceIds).size !== 1)
    throw new Error(
      "The pod place stands alone in its grant: never beside a space."
    );
  if (input.projectIds != null || input.entityIds != null)
    throw new Error("The pod place is never pinned to projects or objects.");
  const off = input.permissions.filter(
    (p) => !isPodPlaceWritePermission(p.trim())
  );
  if (off.length > 0 || input.permissions.length === 0)
    throw new Error(
      `Only a write on the pod-place list reaches the pod place, not ${
        off.join(", ") || "nothing"
      }.`
    );
}

const isLive = (
  r: { revokedAt: Date | null; expiresAt: Date | null },
  now: Date
) => r.revokedAt === null && (r.expiresAt === null || r.expiresAt > now);

/**
 * What a key may touch, as a key list shows it:
 *   - `ungranted` — it never had a grant: it may touch NOTHING (P5);
 *   - `granted`   — `grants` holds every live one (a key holds a SET);
 *   - `ended`     — it had grants and none is live: it may touch NOTHING.
 */
export type KeyAccess = "ungranted" | "granted" | "ended";
export interface KeyReach {
  access: KeyAccess;
  grants: Array<
    Pick<
      GrantRecord,
      | "permissions"
      | "workspaceIds"
      | "projectIds"
      | "entityIds"
      | "label"
      | "expiresAt"
      | "roleId"
      | "presetId"
    >
  >;
}

export class GrantRepository {
  private readonly db: PostgresJsDatabase<any>;

  constructor(dbInstance: PostgresJsDatabase<any> = db) {
    this.db = dbInstance;
  }

  /** Attach a grant to a key (replacing its previous active grants). */
  async attach(input: AttachGrantInput): Promise<GrantRecord> {
    const [row] = await this.attachMany([input]);
    return row;
  }

  /**
   * Attach SEVERAL grants to ONE key, replacing its previous active grants, in
   * one transaction. Each input is a separate scope: the key may act where any
   * one of them permits — this is how a request set that is not a cross
   * product (People in Sales + Notes in Finance) is held without widening.
   */
  async attachMany(inputs: AttachGrantInput[]): Promise<GrantRecord[]> {
    if (inputs.length === 0) {
      throw new Error("attachMany needs at least one grant");
    }
    const apiKeyId = inputs[0].apiKeyId;
    if (inputs.some((i) => i.apiKeyId !== apiKeyId)) {
      throw new Error("attachMany attaches grants to ONE key");
    }
    for (const input of inputs) {
      assertPermissions(input.permissions);
      assertPodPlaceScope(input);
    }
    const personHeld = await this.personPrincipals(inputs);
    const stored = inputs.map((input) =>
      input.clientId == null && personHeld.has(input.principalUserId)
        ? withoutAlwaysAsks(input.permissions)
        : input.permissions
    );
    const pinned = inputs.map((input) => ({
      workspaceIds: pinning("workspaceIds", input.workspaceIds),
      projectIds: pinning("projectIds", input.projectIds),
      entityIds: pinning("entityIds", input.entityIds),
    }));
    return this.db.transaction(async (tx) => {
      await tx
        .update(grants)
        .set({ revokedAt: new Date(), revokedBy: inputs[0].createdBy })
        .where(and(eq(grants.apiKeyId, apiKeyId), isNull(grants.revokedAt)));
      return tx
        .insert(grants)
        .values(
          inputs.map((input, i) => ({
            apiKeyId: input.apiKeyId,
            principalUserId: input.principalUserId,
            onBehalfOf: input.onBehalfOf,
            permissions: [...new Set(stored[i]!.map((p) => p.trim()))],
            ...pinned[i],
            expiresAt: input.expiresAt,
            label: input.label ?? null,
            clientId: input.clientId ?? null,
            roleId: input.roleId ?? null,
            presetId: input.presetId ?? null,
            createdBy: input.createdBy,
          }))
        )
        .returning();
    });
  }

  /**
   * The holders among `inputs` that are NOT agents (a person, or a key with no
   * user row): their grant leaves out the acts that always ask
   * (`withoutAlwaysAsks`). Governance makes those a proposal only for an
   * agent principal; a person's own key would run them (review of #2225,
   * founder rule "never widen anyone silently"). An app's grant (`clientId`)
   * keeps what its app declared and is not passed through this.
   */
  private async personPrincipals(
    inputs: readonly AttachGrantInput[]
  ): Promise<Set<string>> {
    // Read only when one names such an act: most grants name none.
    const ids = [
      ...new Set(
        inputs
          .filter(
            (i) =>
              i.clientId == null &&
              withoutAlwaysAsks(i.permissions).length < i.permissions.length
          )
          .map((i) => i.principalUserId)
      ),
    ];
    if (ids.length === 0) return new Set();
    const agents = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, ids), eq(users.userType, "agent")));
    const agentIds = new Set(agents.map((r) => r.id));
    return new Set(ids.filter((id) => !agentIds.has(id)));
  }

  /**
   * What bounds this key — never "nothing bounds it" (P5, deny by default):
   *   - every active, unexpired grant, one scope each;
   *   - ONE DENY-ALL scope (no permissions) when none is live: it had grants
   *     and all ended, OR it never had one. Every mint door attaches a grant
   *     and migration 0318 backfilled an explicit `*` on the keys minted
   *     before, so a key with no row is a key nobody gave access to.
   */
  async resolveForKey(apiKeyId: string): Promise<KeyGrant> {
    const rows = await this.db
      .select({
        permissions: grants.permissions,
        workspaceIds: grants.workspaceIds,
        projectIds: grants.projectIds,
        entityIds: grants.entityIds,
        expiresAt: grants.expiresAt,
        revokedAt: grants.revokedAt,
        // The app identity, carried so a write can be attributed "via <app>".
        clientId: grants.clientId,
      })
      .from(grants)
      .where(eq(grants.apiKeyId, apiKeyId))
      .orderBy(desc(grants.createdAt));
    const now = new Date();
    const live = rows.filter((r) => isLive(r, now));
    const clientId = (live[0] ?? rows[0])?.clientId ?? null;
    if (live.length === 0) return { scopes: [{ permissions: [] }], clientId };
    return {
      scopes: live.map((r) => ({
        permissions: r.permissions,
        workspaceIds: r.workspaceIds,
        projectIds: r.projectIds,
        entityIds: r.entityIds,
      })),
      clientId,
    };
  }

  /**
   * The reach of each key, newest grant first — ONE read for every key list,
   * so they all say the same thing. A key absent from the map never had a
   * grant (`ungranted` — it may touch nothing).
   */
  async reachForKeys(
    apiKeyIds: readonly string[]
  ): Promise<Map<string, KeyReach>> {
    const byKey = new Map<string, KeyReach>();
    if (apiKeyIds.length === 0) return byKey;
    const rows = await this.db
      .select({
        apiKeyId: grants.apiKeyId,
        permissions: grants.permissions,
        workspaceIds: grants.workspaceIds,
        projectIds: grants.projectIds,
        entityIds: grants.entityIds,
        label: grants.label,
        expiresAt: grants.expiresAt,
        roleId: grants.roleId,
        presetId: grants.presetId,
        revokedAt: grants.revokedAt,
      })
      .from(grants)
      .where(inArray(grants.apiKeyId, [...apiKeyIds]))
      .orderBy(desc(grants.createdAt));
    const now = new Date();
    for (const { apiKeyId, revokedAt, ...grant } of rows) {
      const reach = byKey.get(apiKeyId) ?? { access: "ended", grants: [] };
      if (isLive({ revokedAt, expiresAt: grant.expiresAt }, now)) {
        reach.access = "granted";
        reach.grants.push(grant);
      }
      byKey.set(apiKeyId, reach);
    }
    return byKey;
  }

  /** Every grant made on a human's behalf (for /my-connections). */
  async listForUser(onBehalfOf: string): Promise<GrantRecord[]> {
    return this.db
      .select()
      .from(grants)
      .where(eq(grants.onBehalfOf, onBehalfOf))
      .orderBy(desc(grants.createdAt));
  }

  /**
   * Re-point a key's grants from one principal to another — when the key
   * itself moves to a new holder (an app key adopted by the app's own agent,
   * `AppRepository.adoptKey`). Only rows still held by `from` move; what the
   * grant permits and on whose behalf is unchanged.
   */
  async movePrincipal(args: {
    apiKeyId: string;
    from: string;
    to: string;
  }): Promise<void> {
    await this.db
      .update(grants)
      .set({ principalUserId: args.to })
      .where(
        and(
          eq(grants.apiKeyId, args.apiKeyId),
          eq(grants.principalUserId, args.from)
        )
      );
  }

  /**
   * Hand a key's grants to the key that replaces it (rotation). Run inside the
   * rotation's transaction: the new key must never exist without its bound.
   *
   *   - never had a grant → nothing to carry; the new key is ungranted too,
   *     i.e. it may touch nothing, like the old one;
   *   - live grants → each is copied (same scope, expiry, label, client, role)
   *     and the old key's are revoked;
   *   - had grants, none live → the newest ended row is copied as it stands,
   *     so the new key keeps the old one's ended history (deny-all either way).
   */
  async carryOver(args: {
    fromKeyId: string;
    toKeyId: string;
    by: string;
  }): Promise<void> {
    const rows = await this.db
      .select()
      .from(grants)
      .where(eq(grants.apiKeyId, args.fromKeyId))
      .orderBy(desc(grants.createdAt));
    if (rows.length === 0) return;
    const now = new Date();
    const live = rows.filter((r) => isLive(r, now));
    const carried = live.length > 0 ? live : [rows[0]];
    await this.db.insert(grants).values(
      carried.map((r) => ({
        apiKeyId: args.toKeyId,
        principalUserId: r.principalUserId,
        onBehalfOf: r.onBehalfOf,
        permissions: r.permissions,
        workspaceIds: r.workspaceIds,
        projectIds: r.projectIds,
        entityIds: r.entityIds,
        expiresAt: r.expiresAt,
        label: r.label,
        clientId: r.clientId,
        ...grantLineage(r),
        createdBy: args.by,
        revokedAt: r.revokedAt,
        revokedBy: r.revokedBy,
      }))
    );
    await this.revokeForKeys([args.fromKeyId], args.by);
  }

  /**
   * Revoke the active grants bound to these key ids (the cascade a key rotation
   * or revoke owes). A rotated-away or revoked key otherwise leaves its `grants`
   * row active — the bearer stops, but the grant does not — and the read filter
   * that counts reach only from an ACTIVE key (`AppRepository`) is exactly what
   * hid that from the UI. `resolveForKey` reads a revoked grant as deny-all, so
   * this is what makes "the key stops working" true at the grant layer too.
   *
   * Only ACTIVE grants are touched: an already-revoked grant keeps its original
   * `revoked_by`. Returns how many grants were revoked.
   */
  async revokeForKeys(
    apiKeyIds: string[],
    revokedBy?: string | null
  ): Promise<number> {
    if (apiKeyIds.length === 0) return 0;
    const rows = await this.db
      .update(grants)
      .set({ revokedAt: new Date(), revokedBy: revokedBy ?? null })
      .where(and(inArray(grants.apiKeyId, apiKeyIds), isNull(grants.revokedAt)))
      .returning({ id: grants.id });
    return rows.length;
  }
}
