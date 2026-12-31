/**
 * AppRepository — the ONE write door for `apps` (App Connect v1, 2026-10-06).
 *
 * An Application is the object a developer registers (the `apps` row); its
 * `public_id` (`app_<uuid>`) is both its stable id AND the `client_id` its
 * grant carries (`grants.client_id`). This repository owns register/upsert
 * (idempotent by owner+name), reads (with the app's live grants and pending
 * request), the approval write (`setApprovedRequests`), rename, revoke and
 * remove, plus the app's agent link (`linkAgentUser`, `adoptKey`). It never
 * mints a key and never touches `grants` directly — the key/grant mint door is
 * the route (`attachGrantOrRevoke` → `GrantRepository`).
 */

import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { randomUUID } from "crypto";
import { APP_PUBLIC_ID_PREFIX } from "@synap-core/types/membrane";
import {
  assertNeverPlace,
  liftApprovedRequests,
  pairsOfAccess,
  withoutDormantPermissions,
  parseAppAccess,
  parseRequestPlace,
  PlaceError,
  withAppRequestScope,
  type AppAccess,
  type Place,
} from "@synap-core/types/grants";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { db } from "../client-pg.js";
import {
  apps,
  type AppApprovedRequest,
  type AppRecord,
} from "../schema/apps.js";
import { apiKeys } from "../schema/api-keys.js";
import { grants } from "../schema/grants.js";
import { isUniqueViolation } from "../utils/pg-errors.js";
import { GrantRepository } from "./grant-repository.js";
import { transitionProposal } from "../utils/proposal-transition.js";
import { proposals, ProposalStatus } from "../schema/proposals.js";

export interface RegisterAppInput {
  ownerUserId: string;
  name: string;
  description?: string | null;
  logoUrl?: string | null;
  mode?: "specific" | null;
  metadata?: Record<string, unknown> | null;
}

/**
 * One of an app's keys, as the detail surface shows it. Carries no secret:
 * `api_keys` holds a bcrypt hash only. `keyPrefix` is the SCHEME
 * (`synap_hub_live_` …), not the key's own opening characters — those are not
 * stored anywhere and cannot be recovered.
 */
export interface AppKeySummary {
  id: string;
  keyName: string;
  keyPrefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  usageCount: number;
  isActive: boolean;
  revokedAt: Date | null;
  /** `null` = never expires. What "Key expired" is read from. */
  expiresAt: Date | null;
}

/**
 * The app's latest still-PENDING `app/connect` request: what it asked for and
 * the proposal a person approves it through. `null` when nothing is waiting.
 */
export interface AppPendingRequest {
  proposalId: string;
  requests: AppApprovedRequest[];
  requestedAt: Date;
}

/**
 * The action segments of an app's lifecycle events (`app.<action>.completed`,
 * `subjectType: "app"`, `app_id` = public_id) — the vocabulary verbs
 * (`@synap-core/types/vocabulary`), so each reads as a past-tense line.
 */
export const APP_EVENT_ACTIONS = {
  requested: "request",
  approved: "approve",
  keyIssued: "issue_key",
  revoked: "revoke",
  renamed: "rename",
  removed: "remove_for_good",
  /** A sign-in on a new browser went through on an earlier consent, no screen. */
  reusedConsent: "reuse_consent",
} as const;

/** The `app/connect` proposal coordinates (`POST /apps/:id/connect`). */
export const APP_CONNECT_TARGET_TYPE = "app";
export const APP_CONNECT_PROPOSAL_TYPE = "connect";

/**
 * Read `[{ permission, workspaceId, scope }]` off an `app/connect` proposal
 * payload (`data` or `data.data`). The ONE reader: the approval executor
 * records exactly what the pending projection shows. Each pair's place is
 * parsed once (`parseRequestPlace`, as an app's): a pair in a space, a
 * pod-wide READ, or a write at the POD PLACE (`scope: "podPlace"`, decision
 * 097415a5); anything else (a write with no space and no such scope, a blank
 * id, a scope that contradicts its space) is dropped. Reading a pod-place
 * pair is not approving it: the pairs executor still refuses it
 * (`assertPodWideReadsOnly`); only the consent's v2 access gives it.
 */
export function readAppConnectRequests(raw: unknown): AppApprovedRequest[] {
  const outer = (raw ?? {}) as Record<string, unknown>;
  const inner = (outer.data ?? outer) as Record<string, unknown>;
  const list = inner.requests;
  if (!Array.isArray(list)) return [];
  const out: AppApprovedRequest[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const { permission, workspaceId, scope } = item as Record<string, unknown>;
    if (typeof permission !== "string" || !permission.trim()) continue;
    if (workspaceId !== null && typeof workspaceId !== "string") continue;
    if (
      scope != null &&
      scope !== "space" &&
      scope !== "pod" &&
      scope !== "podPlace"
    )
      continue;
    let place: Place;
    try {
      place = parseRequestPlace({ permission, workspaceId, scope }, "app");
    } catch (err) {
      if (err instanceof PlaceError) continue;
      throw err;
    }
    switch (place.kind) {
      case "spaces":
        out.push({ permission, workspaceId: place.ids[0], scope: "space" });
        break;
      case "pod":
        out.push({ permission, workspaceId: null, scope: "pod" });
        break;
      case "podPlace":
        out.push({ permission, workspaceId: null, scope: "podPlace" });
        break;
      case "unbounded":
        // An app never holds a part with no space beyond a pod-wide read.
        break;
      case "projects":
        // A pair names no project (`parseRequestPlace` reads none here): an
        // app's projects live in its v2 access (`approved_access`).
        break;
      default:
        assertNeverPlace(place);
    }
  }
  return out;
}

/**
 * The v2 form of an approval (`apps.approved_access`, 0434), kept in step
 * with `approved_requests` on EVERY write of it: the lossless lift
 * (`liftApprovedRequests`), or null when there is no approval or when the
 * lift would change what the app may do (it then re-consents and every
 * reader keeps its pairs). Until the consent screen writes v2 itself (W3),
 * this is the only writer of the column besides the backfill, which applies
 * the same rule.
 */
export function approvedAccessOf(
  approvedRequests: readonly AppApprovedRequest[] | null
): AppAccess | null {
  if (approvedRequests === null) return null;
  const lifted = liftApprovedRequests(approvedRequests, { examples: false });
  return "access" in lifted ? lifted.access : null;
}

/**
 * The old pairs of a v2 access, as stored beside it (W3d): its space part
 * (`pairsOfAccess`), each pair with its explicit place, its pod-place writes
 * as `scope: "podPlace"` pairs.
 */
export function compatPairsOf(access: AppAccess): AppApprovedRequest[] {
  return pairsOfAccess(access).pairs.map((r) =>
    withAppRequestScope({
      permission: r.permission,
      workspaceId: r.workspaceId,
      ...(r.scope ? { scope: r.scope } : {}),
    })
  );
}

/** Thrown by `rename` when the owner already has an app of that name. */
export class AppNameTakenError extends Error {
  readonly code = "CONFLICT" as const;
  constructor(readonly appName: string) {
    super(`You already have an app named "${appName}".`);
    this.name = "AppNameTakenError";
  }
}

/** An app plus the grants whose `client_id` is its `public_id`. */
export interface AppWithGrants {
  app: AppRecord;
  /** The latest pending `app/connect` request, or null. */
  pendingRequest: AppPendingRequest | null;
  /**
   * When the app was last used. `apps.last_used_at` is the app's own stamp;
   * a v1 app has none, so the value falls back to the newest `api_keys
   * .last_used_at` among the app's keys — the real, observed "last used".
   */
  lastUsedAt: Date | null;
  grants: Array<{
    id: string;
    permissions: string[];
    workspaceIds: string[] | null;
    projectIds: string[] | null;
    entityIds: string[] | null;
    label: string | null;
    clientId: string | null;
    createdAt: Date;
    revokedAt: Date | null;
  }>;
}

/** The projection every read shares, so list and get cannot drift. */
const GRANT_COLUMNS = {
  id: grants.id,
  permissions: grants.permissions,
  workspaceIds: grants.workspaceIds,
  projectIds: grants.projectIds,
  entityIds: grants.entityIds,
  label: grants.label,
  clientId: grants.clientId,
  createdAt: grants.createdAt,
  revokedAt: grants.revokedAt,
  apiKeyId: grants.apiKeyId,
} as const;

/** Newest `api_keys.last_used_at` per key id — ONE query for any number of apps. */
async function keyLastUse(
  dbInstance: PostgresJsDatabase<any>,
  keyIds: string[]
): Promise<Map<string, Date | null>> {
  if (keyIds.length === 0) return new Map();
  const rows = await dbInstance
    .select({ id: apiKeys.id, lastUsedAt: apiKeys.lastUsedAt })
    .from(apiKeys)
    .where(inArray(apiKeys.id, [...new Set(keyIds)]));
  return new Map(rows.map((r) => [r.id, r.lastUsedAt]));
}

function newest(dates: Array<Date | null | undefined>): Date | null {
  let out: Date | null = null;
  for (const d of dates) if (d && (!out || d > out)) out = d;
  return out;
}

/**
 * The prefix of every app `public_id` (and so of every app grant's
 * `client_id`): `@synap-core/types/membrane`'s, the one `isAppPublicId`
 * reads, re-exported.
 */
export { APP_PUBLIC_ID_PREFIX };

/** `app_<lowercased-uuid>` — the stable public id, used verbatim as `client_id`. */
function makePublicId(): string {
  return `${APP_PUBLIC_ID_PREFIX}${randomUUID().toLowerCase()}`;
}

/**
 * THE ONE predicate that keeps an app's own agent user out of every agent
 * roster: true for any user that is NOT some app's `agent_user_id`. An app
 * agent is shown only as its app (Connected), never as an agent.
 *
 * Pass the users-id column of the query's own `users` reference.
 *
 * The `apps` column is written by NAME, not as a column object: a relational
 * `findMany` gives every column object of its `where` the alias of its own
 * table, so `apps.agentUserId` became a column that table does not have and
 * the whole read failed.
 */
export function notAnAppAgent(userIdColumn: AnyPgColumn) {
  return sql`NOT EXISTS (SELECT 1 FROM ${apps} WHERE ${apps}.${sql.identifier(apps.agentUserId.name)} = ${userIdColumn})`;
}

export class AppRepository {
  private readonly db: PostgresJsDatabase<any>;

  constructor(dbInstance: PostgresJsDatabase<any> = db) {
    this.db = dbInstance;
  }

  /**
   * Register (or update) an app for `ownerUserId`, idempotent by owner+name.
   * A previously revoked app of the same name is revived (clears `revoked_at`).
   * The `public_id` is minted once and NEVER changes across upserts.
   */
  async register(input: RegisterAppInput): Promise<AppRecord> {
    const name = input.name.trim();
    const [existing] = await this.db
      .select()
      .from(apps)
      .where(and(eq(apps.ownerUserId, input.ownerUserId), eq(apps.name, name)))
      .limit(1);

    // A pod app connection is keyed by its client id, never by name: a
    // developer's register must not adopt (or revive) a person's consent row.
    if (existing?.oauthClientId) throw new AppNameTakenError(name);

    if (existing) {
      // An upsert by NAME must not CLEAR what it was not told about. Registering
      // is idempotent by owner+name (that is the point — re-adding a name you
      // already use opens THAT app), so a caller that supplies only a name would
      // otherwise wipe the description written the first time and reset
      // `mode`/`metadata`. That is silent data loss from a no-op-looking action.
      //
      // `description`/`logo_url` are nullable: `undefined` leaves them, an
      // explicit `null` clears them. `mode`/`metadata` are NOT NULL with
      // defaults, so only a provided non-null value sets them.
      const patch: Partial<typeof apps.$inferInsert> = {
        // A re-register revives a revoked (or removed) app rather than
        // minting a twin — the unique (owner, name) index forbids a twin anyway.
        revokedAt: null,
        removedAt: null,
      };
      // Reviving is a NEW ask, not a resumed one: the approval a person
      // revoked must not come back with the name. Clearing it here (not in
      // `revoke`) keeps the revoked row's record of what it had, while
      // `issueKey` refuses until a human approves again — which is what the
      // revoke copy ("register it again to ask for access") promises.
      // Where it may sign people in (0339) is part of that ask: a revived app
      // signs no one in until its owner registers redirect URIs again.
      if (existing.revokedAt || existing.removedAt) {
        patch.approvedRequests = null;
        patch.approvedAccess = null;
        patch.redirectUris = [];
      }
      if (input.description !== undefined)
        patch.description = input.description;
      if (input.logoUrl !== undefined) patch.logoUrl = input.logoUrl;
      if (input.mode != null) patch.mode = input.mode;
      if (input.metadata != null) patch.metadata = input.metadata;

      const [row] = await this.db
        .update(apps)
        .set(patch)
        .where(eq(apps.id, existing.id))
        .returning();
      return row;
    }

    const [row] = await this.db
      .insert(apps)
      .values({
        ownerUserId: input.ownerUserId,
        publicId: makePublicId(),
        name,
        description: input.description ?? null,
        logoUrl: input.logoUrl ?? null,
        mode: input.mode ?? "specific",
        metadata: input.metadata ?? {},
      })
      .returning();
    return row;
  }

  /**
   * Upsert a POD APP connection (`mode = 'oauth'`, 0338b): the row a person's
   * consent at the pod's OAuth door makes for one app, keyed by (owner, the
   * app's metadata-document URL) — never by name. The consent door is its one
   * caller (`connectOAuthApp`).
   *
   * An existing row keeps its id, public_id, agent and name (the owner may
   * have renamed it). A revoked or removed one is revived WITHOUT its old
   * approval, exactly as `register` revives: the consent that follows is what
   * gives it reach again.
   *
   * `name` is display text ("<client_name> (<host>)"). When the owner already
   * uses it on another app (`apps_owner_name_unique`), the row is named after
   * the full client id instead, which is unique per owner by the 0338b index.
   */
  async registerOAuth(input: {
    ownerUserId: string;
    oauthClientId: string;
    name: string;
  }): Promise<AppRecord> {
    const find = async () => {
      const [row] = await this.db
        .select()
        .from(apps)
        .where(
          and(
            eq(apps.ownerUserId, input.ownerUserId),
            eq(apps.oauthClientId, input.oauthClientId)
          )
        )
        .limit(1);
      return row;
    };
    const existing = await find();
    if (existing) {
      if (!existing.revokedAt && !existing.removedAt) return existing;
      const [row] = await this.db
        .update(apps)
        .set({
          revokedAt: null,
          removedAt: null,
          approvedRequests: null,
          approvedAccess: null,
        })
        .where(eq(apps.id, existing.id))
        .returning();
      return row;
    }
    const name = input.name.trim();
    for (const candidate of [name, `${name} — ${input.oauthClientId}`]) {
      try {
        const [row] = await this.db
          .insert(apps)
          .values({
            ownerUserId: input.ownerUserId,
            publicId: makePublicId(),
            name: candidate,
            mode: "oauth",
            oauthClientId: input.oauthClientId,
          })
          .returning();
        return row;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // A concurrent consent for the same app made the row first.
        const raced = await find();
        if (raced) return raced;
        // Otherwise the name is taken: try the next candidate.
      }
    }
    throw new AppNameTakenError(name);
  }

  /** One app by id, or null. Does NOT check ownership — the caller floors. */
  async get(appId: string): Promise<AppRecord | null> {
    const [row] = await this.db
      .select()
      .from(apps)
      .where(eq(apps.id, appId))
      .limit(1);
    return row ?? null;
  }

  /**
   * Project apps with their live grants, last use and pending request — the
   * ONE projection every read shares (three queries for any number of apps:
   * grants, key use, pending proposals — never one per app).
   */
  private async project(rows: AppRecord[]): Promise<AppWithGrants[]> {
    if (rows.length === 0) return [];
    const publicIds = rows.map((r) => r.publicId);
    const grantRows = await this.db
      .select(GRANT_COLUMNS)
      .from(grants)
      .innerJoin(apiKeys, eq(grants.apiKeyId, apiKeys.id))
      .where(
        and(
          inArray(grants.clientId, publicIds),
          isNull(grants.revokedAt),
          // The key is the bearer: a rotated-away key leaves its grant row
          // un-revoked, so reach is counted only from an ACTIVE key.
          eq(apiKeys.isActive, true)
        )
      );
    const keyUse = await keyLastUse(
      this.db,
      grantRows.map((g) => g.apiKeyId)
    );
    const pendingRows = await this.db
      .select({
        id: proposals.id,
        targetId: proposals.targetId,
        data: proposals.data,
        createdAt: proposals.createdAt,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.targetType, APP_CONNECT_TARGET_TYPE),
          eq(proposals.proposalType, APP_CONNECT_PROPOSAL_TYPE),
          eq(proposals.status, ProposalStatus.PENDING),
          inArray(
            proposals.targetId,
            rows.map((r) => r.id)
          )
        )
      )
      .orderBy(desc(proposals.createdAt));
    const pendingByApp = new Map<string, AppPendingRequest>();
    for (const p of pendingRows) {
      if (pendingByApp.has(p.targetId)) continue; // newest first
      pendingByApp.set(p.targetId, {
        proposalId: p.id,
        requests: readAppConnectRequests(p.data),
        requestedAt: p.createdAt,
      });
    }
    return rows.map((app) => {
      const appGrants = grantRows.filter((g) => g.clientId === app.publicId);
      return {
        app,
        pendingRequest: pendingByApp.get(app.id) ?? null,
        // `apps.last_used_at` is the app's own stamp; a v1 app has none, so
        // fall back to the newest use among the app's live keys.
        lastUsedAt:
          app.lastUsedAt ??
          newest(appGrants.map((g) => keyUse.get(g.apiKeyId))),
        grants: appGrants.map(({ apiKeyId: _apiKeyId, ...g }) => g),
      };
    });
  }

  /**
   * One app by its PUBLIC id (`app_<uuid>`) plus its grants, or null. Does NOT
   * check ownership — the caller floors. This is the `:id` the routes key on
   * (the wire contract uses the public id, never the uuid PK). A removed app
   * still resolves here (its history stays reachable); listings drop it.
   */
  async getByPublicId(publicId: string): Promise<AppWithGrants | null> {
    const [app] = await this.db
      .select()
      .from(apps)
      .where(eq(apps.publicId, publicId))
      .limit(1);
    if (!app) return null;
    const [projected] = await this.project([app]);
    return projected;
  }

  /**
   * The owner's apps (newest first) with each app's live grants.
   *
   * Revoked apps are excluded by DEFAULT — the agent-facing `/api/hub/apps`
   * contract treats a revoked app as gone. The human self-service surface
   * (`apps.list`) opts IN with `includeRevoked`, so a revoked app shows under
   * "Removed" instead of silently vanishing. A REMOVED app ("Remove for good")
   * is never listed.
   */
  async listForOwner(
    ownerUserId: string,
    opts: { includeRevoked?: boolean } = {}
  ): Promise<AppWithGrants[]> {
    const where = opts.includeRevoked
      ? and(eq(apps.ownerUserId, ownerUserId), isNull(apps.removedAt))
      : and(
          eq(apps.ownerUserId, ownerUserId),
          isNull(apps.revokedAt),
          isNull(apps.removedAt)
        );
    const rows = await this.db
      .select()
      .from(apps)
      .where(where)
      .orderBy(desc(apps.createdAt));
    return this.project(rows);
  }

  /**
   * EVERY owner's apps (newest first), through the same projection as
   * `listForOwner` — the pod admin's inventory (`apps.adminList`). Unfloored on
   * purpose: the caller gates (pod admin only). Revoked apps are included by
   * default (an admin must see what was cut off to remove it for good); a
   * removed app is never listed.
   */
  async listAll(
    opts: { includeRevoked?: boolean } = {}
  ): Promise<AppWithGrants[]> {
    const where =
      opts.includeRevoked === false
        ? and(isNull(apps.revokedAt), isNull(apps.removedAt))
        : isNull(apps.removedAt);
    const rows = await this.db
      .select()
      .from(apps)
      .where(where)
      .orderBy(desc(apps.createdAt));
    return this.project(rows);
  }

  /** One app + its grants, floored on the owner — null when not theirs. */
  async getForOwner(
    appId: string,
    ownerUserId: string
  ): Promise<AppWithGrants | null> {
    const app = await this.get(appId);
    if (!app || app.ownerUserId !== ownerUserId) return null;
    const [projected] = await this.project([app]);
    return projected;
  }

  /**
   * The approval write — the `app/connect` executor's ONLY effect. Records what
   * the human approved. Mints nothing (the key is minted on demand by
   * `POST /apps/:id/key`). Each pair is stored with its explicit place
   * (`scope`, `withAppRequestScope`); a pair no app may hold (a write with no
   * space) is refused here, whoever checked it before.
   */
  async setApprovedRequests(
    appId: string,
    requests: AppApprovedRequest[]
  ): Promise<AppRecord | null> {
    const approvedRequests = requests.map((r) =>
      withAppRequestScope({
        permission: r.permission,
        workspaceId: r.workspaceId,
      })
    );
    const [row] = await this.db
      .update(apps)
      .set({
        approvedRequests,
        approvedAccess: approvedAccessOf(approvedRequests),
      })
      .where(eq(apps.id, appId))
      .returning();
    return row ?? null;
  }

  /**
   * The v2 approval write (app permissions W3d): `approved_access` is the
   * person's choice and the AUTHORITY, stored FIRST in its canonical form
   * (`normalizeAppAccess`); `approved_requests` is DERIVED from it for the
   * readers that still read pairs (`pairsOfAccess`: its space part, each
   * pair with its explicit place, never wider than the access; a project is
   * never a pair). W5 drops the pairs. Mints nothing, like
   * `setApprovedRequests`.
   */
  async setApprovedAccess(
    appId: string,
    access: AppAccess
  ): Promise<AppRecord | null> {
    // Nothing dormant is stored (review of #1197): a permission with no
    // place in its tier would be switched on unseen by a place added later.
    const approvedAccess = withoutDormantPermissions(access);
    const [row] = await this.db
      .update(apps)
      .set({
        approvedAccess,
        approvedRequests: compatPairsOf(approvedAccess),
      })
      .where(eq(apps.id, appId))
      .returning();
    return row ?? null;
  }

  /**
   * The ADDITIVE v2 write (the short ask, W3d): `next` is given the
   * connection's approval as it stands NOW, read under a row lock (its stored
   * v2 when valid, else the lift of its pairs, else null: a connection that
   * must re-consent), and returns the access to store, or null to write
   * nothing (it may also throw to refuse). So an approval decided meanwhile
   * is never lost.
   */
  async updateApprovedAccess(
    appId: string,
    next: (current: {
      access: AppAccess | null;
      pairs: AppApprovedRequest[];
    }) => AppAccess | null
  ): Promise<AppRecord | null> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({
          approvedRequests: apps.approvedRequests,
          approvedAccess: apps.approvedAccess,
        })
        .from(apps)
        .where(eq(apps.id, appId))
        .for("update");
      if (!current) return null;
      const pairs = current.approvedRequests ?? [];
      const access =
        current.approvedRequests === null
          ? null
          : (parseAppAccess(current.approvedAccess) ?? approvedAccessOf(pairs));
      const chosen = next({ access, pairs });
      if (!chosen) return null;
      const approvedAccess = withoutDormantPermissions(chosen);
      const [row] = await tx
        .update(apps)
        .set({
          approvedAccess,
          approvedRequests: compatPairsOf(approvedAccess),
        })
        .where(eq(apps.id, appId))
        .returning();
      return row ?? null;
    });
  }

  /**
   * The ADDITIVE approval write (`app/connect` with `mode: "add"`, plan
   * 647ebfd4 option C): the pairs are merged into the approval as it stands
   * NOW, read under a row lock, so an approval decided meanwhile is never
   * lost and no pair it holds is ever dropped. Written through the same
   * shape `setApprovedRequests` stores (explicit place per pair).
   */
  async addApprovedRequests(
    appId: string,
    requests: AppApprovedRequest[]
  ): Promise<AppRecord | null> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({
          approvedRequests: apps.approvedRequests,
          approvedAccess: apps.approvedAccess,
        })
        .from(apps)
        .where(eq(apps.id, appId))
        .for("update");
      if (!current) return null;
      // A stored v2 its pairs cannot say (it names a project) is the
      // authority (W3d): merging pairs and lifting them would drop its
      // projects. Such a connection adds through `updateApprovedAccess`.
      const stored = parseAppAccess(current.approvedAccess);
      if (stored && !pairsOfAccess(stored).exact) {
        throw new Error(
          "addApprovedRequests: this connection's access names projects; add to it through updateApprovedAccess"
        );
      }
      const seen = new Set<string>();
      const merged: AppApprovedRequest[] = [];
      for (const r of [...(current.approvedRequests ?? []), ...requests]) {
        // A pod-place pair (decision 097415a5) keeps its scope: without it a
        // write with no space is no place an app may hold.
        const podPlace = r.scope === "podPlace";
        const key = `${r.permission}\u0000${podPlace ? "podPlace" : r.workspaceId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(
          withAppRequestScope({
            permission: r.permission,
            workspaceId: r.workspaceId,
            ...(podPlace ? { scope: "podPlace" as const } : {}),
          })
        );
      }
      const [row] = await tx
        .update(apps)
        .set({
          approvedRequests: merged,
          approvedAccess: approvedAccessOf(merged),
        })
        .where(eq(apps.id, appId))
        .returning();
      return row ?? null;
    });
  }

  /**
   * The api_keys ids bound to this app: the keys whose grants carry
   * `client_id = public_id`, AND every key held by the app's own agent user
   * (`agent_user_id`) — so revoking the app stops any key that acts as it,
   * however it was minted. Used by the revoke door and the key listing.
   */
  async keyIdsFor(publicId: string): Promise<string[]> {
    return (await this.keyIdsByApp([publicId])).get(publicId) ?? [];
  }

  /** `keyIdsFor` for several apps in two queries, keyed by `public_id`. */
  private async keyIdsByApp(
    publicIds: readonly string[]
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, Set<string>>();
    if (publicIds.length === 0) return new Map();
    const ids = [...new Set(publicIds)];
    const granted = await this.db
      .select({ publicId: grants.clientId, apiKeyId: grants.apiKeyId })
      .from(grants)
      .where(inArray(grants.clientId, ids));
    const held = await this.db
      .select({ publicId: apps.publicId, apiKeyId: apiKeys.id })
      .from(apiKeys)
      .innerJoin(apps, eq(apps.agentUserId, apiKeys.userId))
      .where(inArray(apps.publicId, ids));
    for (const r of [...granted, ...held]) {
      if (!r.publicId) continue;
      const set = out.get(r.publicId) ?? new Set<string>();
      set.add(r.apiKeyId);
      out.set(r.publicId, set);
    }
    return new Map([...out].map(([k, v]) => [k, [...v]]));
  }

  /**
   * An app's keys, as a PERSON reads them: what each key is called, its scheme,
   * when it was made, when it expires, when it was last used and how often.
   *
   * Never the secret — `api_keys` stores only a bcrypt hash, so there is
   * nothing else to give. That is why an app's key can be listed here and still
   * be unmintable-again from the UI: minting returns the plaintext ONCE, and
   * losing it means minting a new one.
   *
   * A key whose grants were all revoked is STILL listed — "this app has a
   * revoked key" is a fact about the app, and hiding it would make a revoked
   * app look like one that never had a key.
   */
  async keysFor(publicId: string): Promise<AppKeySummary[]> {
    return (await this.keysByApp([publicId])).get(publicId) ?? [];
  }

  /**
   * `keysFor` for several apps at once (three queries, not one set per app),
   * keyed by `public_id`; an app with no key maps to `[]`. Newest first: the
   * key you just minted is the one you are looking for.
   */
  async keysByApp(
    publicIds: readonly string[]
  ): Promise<Map<string, AppKeySummary[]>> {
    const idsByApp = await this.keyIdsByApp(publicIds);
    const allIds = [...new Set([...idsByApp.values()].flat())];
    const rows =
      allIds.length === 0
        ? []
        : await this.db
            .select({
              id: apiKeys.id,
              keyName: apiKeys.keyName,
              keyPrefix: apiKeys.keyPrefix,
              createdAt: apiKeys.createdAt,
              lastUsedAt: apiKeys.lastUsedAt,
              usageCount: apiKeys.usageCount,
              isActive: apiKeys.isActive,
              revokedAt: apiKeys.revokedAt,
              expiresAt: apiKeys.expiresAt,
            })
            .from(apiKeys)
            .where(inArray(apiKeys.id, allIds));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return new Map(
      publicIds.map((publicId) => [
        publicId,
        (idsByApp.get(publicId) ?? [])
          .map((id) => byId.get(id))
          .filter((k): k is AppKeySummary => k !== undefined)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      ])
    );
  }

  /**
   * Link the app to its agent user — first writer wins (`agent_user_id IS
   * NULL`), so two concurrent issues can never give one app two agents.
   * Returns the agent user the app is linked to after the write.
   */
  async linkAgentUser(appId: string, agentUserId: string): Promise<string> {
    await this.db
      .update(apps)
      .set({ agentUserId })
      .where(and(eq(apps.id, appId), isNull(apps.agentUserId)));
    const [row] = await this.db
      .select({ agentUserId: apps.agentUserId })
      .from(apps)
      .where(eq(apps.id, appId))
      .limit(1);
    if (!row?.agentUserId) {
      throw new Error(`App ${appId} could not be linked to its agent user`);
    }
    return row.agentUserId;
  }

  /**
   * Move a key minted before 0313 (owned by the human, no linked user) onto
   * the app's agent: `user_id` = agent, `linked_user_id` = owner — the shape
   * every agent key has — and the grant's principal with it. The plaintext
   * is untouched, so the key keeps working. Only a key still owned by
   * `ownerUserId` moves; re-running is a no-op.
   */
  async adoptKey(args: {
    apiKeyId: string;
    ownerUserId: string;
    agentUserId: string;
  }): Promise<void> {
    await this.db
      .update(apiKeys)
      .set({ userId: args.agentUserId, linkedUserId: args.ownerUserId })
      .where(
        and(eq(apiKeys.id, args.apiKeyId), eq(apiKeys.userId, args.ownerUserId))
      );
    await new GrantRepository(this.db).movePrincipal({
      apiKeyId: args.apiKeyId,
      from: args.ownerUserId,
      to: args.agentUserId,
    });
  }

  /**
   * Withdraw the app's still-PENDING `app/connect` requests — a revoked app
   * asks for nothing, so its request must leave every review surface. Returns
   * the withdrawn proposal ids (the caller clears their notifications).
   *
   * `end` says why, as a reason (`data.ended`), never as English stored for
   * an author: `app_revoked`, or `superseded` by the newer consent request
   * that replaces it (its id is the door the end line opens).
   */
  async withdrawPendingRequests(
    appId: string,
    by: string,
    end:
      | { reason: "app_revoked" }
      | { reason: "superseded"; supersededBy: string },
    /**
     * Only the requests filed through this door (`data.via`): an additive
     * consent withdraws the consent it interrupted, never the app's own asks
     * still waiting for the person.
     */
    onlyVia?: string
  ): Promise<string[]> {
    const now = new Date();
    const rows = await transitionProposal(this.db, {
      to: ProposalStatus.WITHDRAWN,
      ended: end,
      set: {
        reviewedBy: by,
        reviewedAt: now,
        updatedAt: now,
      },
      where: and(
        eq(proposals.targetType, APP_CONNECT_TARGET_TYPE),
        eq(proposals.proposalType, APP_CONNECT_PROPOSAL_TYPE),
        eq(proposals.targetId, appId),
        eq(proposals.status, ProposalStatus.PENDING),
        // The newer request is never its own replaced one.
        ...(end.reason === "superseded"
          ? [ne(proposals.id, end.supersededBy)]
          : []),
        ...(onlyVia
          ? [
              sql`COALESCE(${proposals.data}->'data'->>'via', ${proposals.data}->>'via') = ${onlyVia}`,
            ]
          : [])
      ),
    }).returning({ id: proposals.id });
    return rows.map((r) => r.id);
  }

  /** Soft-revoke the app (the route revokes its keys first). */
  async revoke(appId: string): Promise<AppRecord | null> {
    const [row] = await this.db
      .update(apps)
      .set({ revokedAt: new Date() })
      .where(eq(apps.id, appId))
      .returning();
    return row ?? null;
  }

  /**
   * Rename an app. Names are unique per owner (`apps_owner_name_unique`, which
   * is also what `register` is idempotent by): a name the owner already uses
   * on another app is an `AppNameTakenError`, never a raw unique violation.
   */
  /**
   * A pod app connection: the hash of the client-id document the person
   * consented to (`oauth_clients.metadata_sha256` at consent, stored in
   * `metadata.consentedDocumentSha256`). An app that is not a Synap app acts
   * as the person only while its document still hashes to this
   * (`consentedDocumentHolds`, app-client.ts). Written only by the consent
   * door (`connectOAuthApp`).
   */
  async setConsentedDocument(
    appId: string,
    documentSha256: string,
    /**
     * What else the consent recorded (founder, 28 Dec 2026): the structural
     * hash (`structuralDocumentSha256`), the name the person saw, and what the
     * app asked then (`consentedAsk`). Merged into the same `metadata`.
     */
    consented: {
      structuralSha256?: string | null;
      clientName?: string | null;
      asked?: {
        permissions: string[];
        podWide: string[];
        podPlace: string[];
        templates: string[];
      } | null;
    } = {}
  ): Promise<AppRecord | null> {
    const extra: Record<string, unknown> = {};
    if (consented.structuralSha256)
      extra.consentedStructuralSha256 = consented.structuralSha256;
    if (consented.clientName) extra.consentedClientName = consented.clientName;
    // Null is written: it forgets what an earlier consent recorded.
    if (consented.asked !== undefined) extra.consentedAsk = consented.asked;
    const [row] = await this.db
      .update(apps)
      .set({
        metadata: sql`COALESCE(${apps.metadata}, '{}'::jsonb) || jsonb_build_object('consentedDocumentSha256', ${documentSha256}::text) || ${JSON.stringify(extra)}::jsonb`,
      })
      .where(eq(apps.id, appId))
      .returning();
    return row ?? null;
  }

  /**
   * "Sign in with Synap": may a person signed in to this app decide (approve)
   * proposals the app's OWN agent filed? Stored in `metadata`
   * (`personMayDecideOwnAgentProposals`, absent = true). The owner's write
   * only — the service checks the credential.
   */
  async setPersonMayDecideOwnAgentProposals(
    appId: string,
    allowed: boolean
  ): Promise<AppRecord | null> {
    const [row] = await this.db
      .update(apps)
      .set({
        metadata: sql`COALESCE(${apps.metadata}, '{}'::jsonb) || jsonb_build_object('personMayDecideOwnAgentProposals', ${allowed}::boolean)`,
      })
      .where(eq(apps.id, appId))
      .returning();
    return row ?? null;
  }

  /**
   * "Sign in with Synap" (0339): replace where an authorization code for this
   * app may be delivered. The OWNER's write only — the service
   * (`setAppRedirectUris`) checks the credential and validates each URI.
   */
  async setRedirectUris(
    appId: string,
    redirectUris: readonly string[]
  ): Promise<AppRecord | null> {
    const [row] = await this.db
      .update(apps)
      .set({ redirectUris: [...redirectUris] })
      .where(eq(apps.id, appId))
      .returning();
    return row ?? null;
  }

  async rename(appId: string, name: string): Promise<AppRecord | null> {
    const trimmed = name.trim();
    const app = await this.get(appId);
    if (!app) return null;
    const [twin] = await this.db
      .select({ id: apps.id })
      .from(apps)
      .where(
        and(
          eq(apps.ownerUserId, app.ownerUserId),
          eq(apps.name, trimmed),
          ne(apps.id, appId)
        )
      )
      .limit(1);
    if (twin) throw new AppNameTakenError(trimmed);
    try {
      const [row] = await this.db
        .update(apps)
        .set({ name: trimmed })
        .where(eq(apps.id, appId))
        .returning();
      return row ?? null;
    } catch (err) {
      // A concurrent rename/register took the name between the check and the
      // write — the index is the final word.
      if (isUniqueViolation(err)) throw new AppNameTakenError(trimmed);
      throw err;
    }
  }

  /** "Remove for good": hide a REVOKED app from every listing (the caller gates). */
  async remove(appId: string): Promise<AppRecord | null> {
    const [row] = await this.db
      .update(apps)
      .set({ removedAt: new Date() })
      .where(eq(apps.id, appId))
      .returning();
    return row ?? null;
  }
}
