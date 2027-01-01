/**
 * EntityUpsertService — Cross-Source Identity Resolution
 *
 * The "same person" problem: a contact imported from Telegram (by phone) and
 * from LinkedIn (by email) creates two separate entities. This service solves
 * that by maintaining an identity signals table that maps stable identifiers
 * (email, phone, profile URLs) to entity IDs — across all sources.
 *
 * Upsert flow:
 *  1. Check entity_external_links by (provider, externalId) — exact re-import
 *  2. Check entity_identity_signals for any matching signal — cross-source match
 *  3. No match → materializeEntity() (the governed single door; dedup already
 *     done by 1-2, so it is called with dedup:'none') + register all signals +
 *     external link
 *
 * Each call also registers new signals for the matched entity, so future imports
 * from other sources that share any signal will resolve to the same entity.
 *
 * Usage:
 *   const svc = new EntityUpsertService(db, eventRepository);
 *   const result = await svc.upsert({
 *     profileSlug: 'person',
 *     title: 'John Smith',
 *     properties: { email: 'john@co.com', phone: '+33612345678' },
 *     source: 'linkedin',
 *     externalId: 'li-email-john@co.com',
 *     signals: [
 *       { type: 'email', value: 'john@co.com' },
 *       { type: 'phone', value: '+33612345678' },
 *     ],
 *     workspaceId: 'ws-uuid',
 *     userId: 'user-uuid',
 *     provenance: { createdByKind: 'system' },
 *   });
 *   // result.action = 'created' | 'updated'
 */

import { withIdentityLock } from "../utils/identity-lock.js";
import { matchVerdicts } from "../utils/match-verdicts.js";
import { eq, and, inArray } from "drizzle-orm";
import { entityExternalLinks, entities } from "../schema/index.js";
import type { getDb } from "../client-pg.js";
import type { Entity } from "../schema/entities.js";
import { FacetRepository } from "../repositories/facet-repository.js";
import type { EventRepository } from "../repositories/event-repository.js";
import {
  materializeEntity,
  type EntityProvenance,
} from "../utils/materialize-entity.js";
import { resolveRolePayload } from "./facet-resolution-service.js";
import { pickUnderlyingKind } from "../utils/role-underlying-kind.js";
import { isUniqueViolation } from "../utils/pg-errors.js";
import { createLogger } from "@synap-core/core";
import {
  resolveIdentity,
  registerIdentitySignals,
  normalizeIdentitySignal,
  extractIdentitySignals,
  type IdentitySignal,
} from "./identity-resolution-service.js";

const logger = createLogger({ module: "entity-upsert-service" });

export type { IdentitySignal };

export interface EntityUpsertInput {
  /**
   * `"sync"` for a connection's bulk mirror: a role attached by it is
   * announced as sync (the automation matcher skips it unless a rule opts in),
   * so a first sync of 200 contacts never starts 200 processes.
   */
  origin?: "sync";
  /**
   * The bulk run this record belongs to (one import / capture apply). A role
   * attached by it announces the batch, so a propose-mode activator files ONE
   * proposal for the run (`proposeRulePlaybookRun`), not one per record.
   */
  batchId?: string;
  profileSlug: string;
  title: string;
  properties: Record<string, unknown>;
  /** Source name: 'telegram' | 'linkedin' | 'contacts' | 'connector:google-contacts' | ... */
  source: string;
  /** Stable provider-specific ID (phone, email, profile URL slug). Stored in entity_external_links. */
  externalId: string;
  /**
   * Where the record lives in its source app (`entity_external_links.url`) — the
   * provider's own web URL, never constructed. Omit/null when the provider gives
   * none. A later sync that learns a URL fills it on the existing link.
   */
  url?: string | null;
  /**
   * The connection (`secrets` row id) that produced this record, stamped on the
   * link's `nango_connection_id` so a link records WHICH user's connection it
   * came from (Places opens only the caller's own). Omit for non-connection
   * imports (the `direct-import` sentinel). A sentinel link is re-stamped when a
   * connection later upserts the same record; another connection's stamp is
   * never overwritten.
   */
  connectionId?: string | null;
  /** Identity signals extracted from this record — used for cross-source matching. */
  signals: IdentitySignal[];
  /**
   * Workspace context for the upsert. Pass `null` for pod-wide profiles
   * (entityScope='pod') — EntityRepository resolves the effective scope from
   * the profile and may still persist with `workspace_id = null`.
   */
  workspaceId: string | null;
  /**
   * The space a pod-wide row this upsert CREATES was filed for (0355) — the
   * placement door's `homeWorkspaceId`. A matched/updated row keeps its own.
   */
  homeWorkspaceId?: string | null;
  userId: string;
  /** See `IdentityLockOptions.whenBusy`. A job passes `fail` and retries. */
  whenIdentityBusy?: "proceed" | "fail";
  /**
   * REQUIRED — who/what authored a row this upsert CREATES. Threaded straight
   * through to `materializeEntity` (invariant 4: no silent 'human' default).
   * Only consulted on the create path; a matched/updated row keeps the
   * provenance of whoever originally created it.
   */
  provenance: EntityProvenance;
  /**
   * When set, idempotently stamp `entity --belongs_to_project--> projectId`
   * on the created row (materializeEntity invariant 3).
   */
  projectId?: string | null;
  /**
   * The ONE question asked of a record this upsert would match, inside the
   * upsert's own transaction and before anything is written on it:
   *  - `own`: match it and write, as always;
   *  - `held`: write nothing on it (no signal, link or role); the result is
   *    `action: "held"` with the record, for the caller to remember;
   *  - `none`: not a match; matching goes on, and the item is created when
   *    nothing else matches.
   * Asked of the exact link match and of each strong identity match; absent =
   * every record matches.
   */
  matchGuard?: (entityId: string) => Promise<"own" | "held" | "none">;
}

export interface EntityUpsertResult {
  entity: Entity;
  /**
   * 'created' = new entity. 'updated' = same externalId seen before.
   * 'matched' = cross-source signal match. 'held' = the match is a record the
   * person reads but may not change (`matchVerdicts`): nothing was written on
   * it and nothing was made.
   */
  action: "created" | "updated" | "matched" | "held";
  /**
   * Whether this call WROTE anything: always true for `created` and
   * `matched` (a new link); for `updated` (an exact re-import), only when its
   * link was patched, a new identity signal was registered or a role was
   * attached (a role attach is counted as a write whether or not the facet
   * already existed). A re-read that changed nothing owes no event (Sources
   * wave 9783abbc, defect 4).
   */
  changed: boolean;
}

/** nangoConnectionId sentinel for non-OAuth imports */
export const DIRECT_IMPORT_CONNECTION_ID = "direct-import";

/**
 * The drizzle db handle — the SAME shape `materializeEntity` requires (and that
 * both construction sites already pass, via `await getDb()`). Previously typed
 * as the narrower `PostgresJsDatabase<typeof schema>`, which omitted `$client`
 * and so could not be forwarded to the materializer.
 */
type UpsertDb = Awaited<ReturnType<typeof getDb>>;

export class EntityUpsertService {
  private facetRepo: FacetRepository;

  private eventRepo: EventRepository;

  constructor(
    private db: UpsertDb,
    eventRepo: EventRepository
  ) {
    this.eventRepo = eventRepo;
    this.facetRepo = new FacetRepository(db, eventRepo);
  }

  /**
   * Kind + Facets: attach a role onto an entity as an import-time facet.
   * `applicableKinds` is validated by the caller (it already resolved the role);
   * here we skipValidation to tolerate messy import property values (attach
   * type-checks otherwise, and imports run with skipValidation on creates too).
   * Best-effort — a facet failure never sinks the upsert result.
   */
  private async attachRole(
    entityId: string,
    roleProfileId: string,
    properties: Record<string, unknown>,
    workspaceId: string | null,
    userId: string,
    origin: EntityUpsertInput["origin"],
    batchId: EntityUpsertInput["batchId"]
  ): Promise<void> {
    try {
      await this.facetRepo.attach(
        {
          entityId,
          profileId: roleProfileId,
          userId,
          workspaceId,
          properties,
          skipValidation: true,
          emitContext: {
            ...(origin ? { origin } : {}),
            ...(batchId ? { batchId } : {}),
            fallbackWorkspaceId: workspaceId,
          },
        },
        userId
      );
    } catch (err) {
      logger.warn(
        { err, entityId, roleProfileId },
        "EntityUpsertService: role facet attach failed (entity preserved)"
      );
    }
  }

  /** Attach a role to a matched entity, gated on the role's applicableKinds. */
  private async attachRoleOnMatch(
    entity: Entity,
    rolePayload: NonNullable<Awaited<ReturnType<typeof resolveRolePayload>>>,
    input: EntityUpsertInput
  ): Promise<void> {
    const kind = entity.type ?? undefined;
    if (
      rolePayload.applicableKinds.length > 0 &&
      (!kind || !rolePayload.applicableKinds.includes(kind))
    ) {
      logger.warn(
        { entityId: entity.id, role: rolePayload.slug, kind },
        "EntityUpsertService: role does not apply to matched entity's kind — skipping attach"
      );
      return;
    }
    await this.attachRole(
      entity.id,
      rolePayload.profileId,
      input.properties,
      input.workspaceId,
      input.userId,
      input.origin,
      input.batchId
    );
  }

  /**
   * Upsert an entity with cross-source identity resolution.
   * Always idempotent — safe to call multiple times for the same contact.
   */
  async upsert(input: EntityUpsertInput): Promise<EntityUpsertResult> {
    return withIdentityLock(
      input.userId,
      input.signals,
      () => this.upsertUnlocked(input),
      { db: this.db, whenBusy: input.whenIdentityBusy }
    );
  }

  private async upsertUnlocked(
    input: EntityUpsertInput
  ): Promise<EntityUpsertResult> {
    const normalizedSignals = input.signals.map((s) => ({
      type: s.type,
      value: normalizeIdentitySignal(s.type, s.value),
    }));

    // Kind + Facets guard: a role-profile slug (client/partner/…) must never
    // become a role-named entity — the role is a facet on a real subject.
    // Resolved up front so a strong match (below) attaches the role to the
    // matched entity instead of dropping it.
    const rolePayload = await resolveRolePayload(this.db, input.profileSlug, {
      workspaceId: input.workspaceId,
    });

    // ── Step 1: Exact re-import check (entity_external_links) ─────────────────
    // Links are unique per provider × record × connection, so several rows can
    // match. Only this user's copy is ever resolved onto — a shared calendar
    // event has one id on every attendee's calendar: a link is this user's when
    // they own its entity, or when this very connection produced it (an import
    // someone else approved). Preference: this connection's own row, then an
    // unstamped import link, then any other row on an entity the user owns.
    const links = await this.db.query.entityExternalLinks.findMany({
      where: and(
        eq(entityExternalLinks.provider, input.source),
        eq(entityExternalLinks.externalId, input.externalId)
      ),
      columns: {
        id: true,
        entityId: true,
        url: true,
        nangoConnectionId: true,
      },
    });
    const linkedEntities =
      links.length === 0
        ? []
        : await this.db.query.entities.findMany({
            where: inArray(
              entities.id,
              links.map((l) => l.entityId)
            ),
          });
    const entityById = new Map(linkedEntities.map((e) => [e.id, e]));
    const linkRank = (l: (typeof links)[number]): number =>
      input.connectionId && l.nangoConnectionId === input.connectionId
        ? 0
        : l.nangoConnectionId === DIRECT_IMPORT_CONNECTION_ID
          ? 1
          : 2;
    let match:
      | {
          link: (typeof links)[number];
          entity: (typeof linkedEntities)[number] | undefined;
        }
      | undefined;
    for (const link of [...links].sort((a, b) => linkRank(a) - linkRank(b))) {
      const entity = entityById.get(link.entityId);
      if (
        !entity ||
        !(
          entity.userId === input.userId ||
          (!!input.connectionId &&
            link.nangoConnectionId === input.connectionId)
        )
      )
        continue;
      if (input.matchGuard) {
        const verdict = await input.matchGuard(entity.id);
        if (verdict === "none") continue;
        if (verdict === "held") {
          return {
            entity: entity as Entity,
            action: "held",
            changed: false,
          };
        }
      }
      match = { link, entity };
      break;
    }

    // The exact link's record, judged for the person: one they read but may
    // not change is held (nothing written), and so is one they may not
    // read that carries this link of theirs (never a new copy at each run).
    const linkVerdict = match?.entity
      ? (
          await matchVerdicts(this.db, input.userId, [match.entity.id], {
            ownLinked: new Set([match.entity.id]),
          })
        ).get(match.entity.id)
      : undefined;
    if (match?.entity && linkVerdict === "held") {
      return { entity: match.entity as Entity, action: "held", changed: false };
    }
    if (match) {
      const existingLink = match.link;
      const entity = match.entity;
      if (entity) {
        const linkPatch: { url?: string; nangoConnectionId?: string } = {};
        if (input.url && input.url !== existingLink.url) {
          linkPatch.url = input.url;
        }
        if (
          input.connectionId &&
          existingLink.nangoConnectionId === DIRECT_IMPORT_CONNECTION_ID
        ) {
          linkPatch.nangoConnectionId = input.connectionId;
        }
        const linkPatched = Object.keys(linkPatch).length > 0;
        if (linkPatched) {
          await this.patchLink(existingLink.id, linkPatch);
        }
        // Register any new signals that weren't present before
        const newSignals = await this.registerSignals(
          entity.id,
          normalizedSignals,
          input.source
        );
        // Kind + Facets: a role payload attaches onto the matched subject.
        if (rolePayload)
          await this.attachRoleOnMatch(entity as Entity, rolePayload, input);
        return {
          entity: entity as Entity,
          action: "updated",
          changed: linkPatched || newSignals > 0 || !!rolePayload,
        };
      }
    }

    // ── Step 2: Cross-source signal match (STRONG identity, via the SSOT) ───────
    const strongMatch = async (signals: IdentitySignal[]) => {
      const resolution = await resolveIdentity(this.db, {
        userId: input.userId,
        signals,
      });
      if (resolution.match !== "strong" || !resolution.entity) return null;
      // Load the full row — the SSOT returns a minimal projection.
      const entity = await this.db.query.entities.findFirst({
        where: eq(entities.id, resolution.entity.id),
      });
      return entity ? { entity, verdict: resolution.verdict } : null;
    };
    /** A record the person reads but may not change: the match, untouched. */
    const held = (entity: Entity): EntityUpsertResult => ({
      entity,
      action: "held",
      changed: false,
    });
    const adoptMatch = async (
      entity: NonNullable<Awaited<ReturnType<typeof strongMatch>>>["entity"]
    ): Promise<EntityUpsertResult> => {
      // Register this external link so future re-imports are exact-matched (Step 1)
      await this.registerExternalLink(
        entity.id,
        input.source,
        input.externalId,
        input.url,
        input.connectionId
      );
      await this.registerSignals(entity.id, normalizedSignals, input.source);
      // Kind + Facets: a role payload attaches onto the matched subject.
      if (rolePayload)
        await this.attachRoleOnMatch(entity as Entity, rolePayload, input);
      return { entity: entity as Entity, action: "matched", changed: true };
    };

    /**
     * The person's verdict on the match and the caller's own rule
     * (`matchGuard`): the narrower of the two holds. The rule is asked either
     * way, so that it can remember what it holds.
     */
    const judged = async (found: {
      entity: { id: string };
      verdict?: string;
    }): Promise<"own" | "held" | "none"> => {
      const rule = input.matchGuard
        ? await input.matchGuard(found.entity.id)
        : "own";
      if (rule === "none") return "none";
      return found.verdict === "held" || rule === "held" ? "held" : "own";
    };

    // The (source, externalId) pair as a strong `external_id` signal — the key
    // the external-link idempotency door registers writes under. It names the
    // same external record as Step 1, so it follows Step 1's owner rule.
    if (input.externalId) {
      const byExternalId = await strongMatch([
        { type: "external_id", value: `${input.source}:${input.externalId}` },
      ]);
      if (byExternalId && byExternalId.entity.userId === input.userId) {
        const verdict = await judged(byExternalId);
        if (verdict === "held") return held(byExternalId.entity as Entity);
        if (verdict === "own") return adoptMatch(byExternalId.entity);
      }
    }
    // Person identity (email, phone, url, handle) is one subject pod-wide.
    if (normalizedSignals.length > 0) {
      const bySignal = await strongMatch(normalizedSignals);
      if (bySignal) {
        const verdict = await judged(bySignal);
        if (verdict === "held") return held(bySignal.entity as Entity);
        if (verdict === "own") return adoptMatch(bySignal.entity);
      }
    }

    // ── Step 3: Create new entity ─────────────────────────────────────────────
    // Kind + Facets: no identity match for a role-slug payload. Create the
    // entity of an underlying KIND and attach the role as a facet, so we never
    // materialize a role-named entity. One applicable kind is that kind;
    // several are chosen from the title (`pickUnderlyingKind`). A role that
    // names no kind cannot be created — leave the slug and let the floor refuse.
    let createSlug = input.profileSlug;
    if (rolePayload) {
      const kind = pickUnderlyingKind(rolePayload.applicableKinds, input.title);
      if (kind) {
        createSlug = kind;
      } else {
        logger.warn(
          { role: rolePayload.slug },
          "EntityUpsertService: role-slug payload declares no underlying kind — create floor will refuse"
        );
      }
    }

    // Funnel through the governed materializer (NOT EntityRepository.create
    // directly) so this path gets the cross-cutting invariants: relation-slug
    // guard, project-link, required provenance, completeness.
    //
    // dedup: 'none' is deliberate and load-bearing — identity resolution is
    // ALREADY DONE by Steps 1-2 above (external-link exact match, then the
    // strong-signal resolver). Asking the materializer to dedup again would
    // re-run resolveIdentity against signals it would re-extract from
    // properties — a redundant query at best, and a second, differently-scoped
    // matching policy at worst. By here, "no match" is settled: create.
    const { entity } = await materializeEntity(
      {
        profileSlug: createSlug,
        title: input.title,
        properties: input.properties,
        workspaceId: input.workspaceId,
        homeWorkspaceId: input.homeWorkspaceId,
        userId: input.userId,
        // Imports stay permissive for their existing kinds, but Knowledge has
        // one canonical form and must enter through the normalizer/validator.
        // This keeps malformed or conflicting legacy+canonical values from
        // becoming durable data through capture's materialized-upsert path.
        skipValidation: createSlug !== "knowledge",
        // The role-slug fallback (no underlying kind) attaches through the
        // create's role adapter — its facts must say sync too.
        facetEmitContext: {
          ...(input.origin ? { origin: input.origin } : {}),
          ...(input.batchId ? { batchId: input.batchId } : {}),
          fallbackWorkspaceId: input.workspaceId,
        },
      },
      {
        db: this.db,
        eventRepo: this.eventRepo,
        provenance: input.provenance,
        dedup: "none",
        projectId: input.projectId,
      }
    );

    await Promise.all([
      this.registerExternalLink(
        entity.id,
        input.source,
        input.externalId,
        input.url,
        input.connectionId
      ),
      this.registerSignals(entity.id, normalizedSignals, input.source),
    ]);

    // Attach the role as a facet onto the freshly-created kind entity (only when
    // we rewrote the slug to a derived kind — the fallback path kept the role
    // slug as the entity's own kind, so there's no separate role to attach).
    if (rolePayload && createSlug !== input.profileSlug) {
      await this.attachRole(
        entity.id,
        rolePayload.profileId,
        input.properties,
        input.workspaceId,
        input.userId,
        input.origin,
        input.batchId
      );
    }

    return { entity, action: "created", changed: true };
  }

  /**
   * Patch a matched link's url / connection stamp. Re-stamping an unstamped
   * import link collides with the connection's OWN row for the same record when
   * one was written meanwhile (one row per provider × record × connection).
   * That row is then the connection's link, so the stamp is dropped and the
   * unstamped row stays as it is — an older import's idempotency key, not a
   * second entity — and only the url is patched.
   *
   * The first update runs in its own (sub)transaction: inside a caller's
   * transaction (a connection sync owes each write's event in one) a failed
   * statement would otherwise abort the whole transaction, and this recovery
   * could never run.
   */
  private async patchLink(
    linkId: string,
    patch: { url?: string; nangoConnectionId?: string }
  ): Promise<void> {
    try {
      await this.db.transaction(async (sp) => {
        await sp
          .update(entityExternalLinks)
          .set(patch)
          .where(eq(entityExternalLinks.id, linkId));
      });
    } catch (err) {
      if (!patch.nangoConnectionId || !isUniqueViolation(err)) throw err;
      logger.warn(
        { linkId, connectionId: patch.nangoConnectionId },
        "EntityUpsertService: the connection already holds its own link for this record — unstamped link left as is"
      );
      if (patch.url) {
        await this.db
          .update(entityExternalLinks)
          .set({ url: patch.url })
          .where(eq(entityExternalLinks.id, linkId));
      }
    }
  }

  private async registerExternalLink(
    entityId: string,
    provider: string,
    externalId: string,
    url?: string | null,
    connectionId?: string | null
  ): Promise<void> {
    await this.db
      .insert(entityExternalLinks)
      .values({
        entityId,
        provider,
        externalId,
        nangoConnectionId: connectionId ?? DIRECT_IMPORT_CONNECTION_ID,
        status: "active",
        ...(url ? { url } : {}),
      })
      .onConflictDoNothing();
    // Also absorb the (provider, externalId) pair into the identity signal
    // layer, under EXACTLY the key Step 2 above looks up
    // (`${input.source}:${input.externalId}`, normalized trim-only for
    // `external_id`). Both writers of `entity_external_links` must do this:
    // otherwise a link created here is invisible to `resolveIdentity`, and this
    // service is the very reader that queries it.
    await registerIdentitySignals(
      this.db,
      entityId,
      [{ type: "external_id", value: `${provider}:${externalId}` }],
      provider
    ).catch((error) => {
      // Best-effort — the external-links row above is the source of truth for
      // re-import dedup (Step 1); a signal-write failure must never break it.
      // But it must not be silent: a lost signal degrades cross-source matching.
      logger.warn(
        { err: error, entityId, provider, externalId },
        "EntityUpsertService: external_id identity-signal write failed — the external link exists but is invisible to resolveIdentity"
      );
    });
  }

  /** How many signals were new (the one door's count; 0 when none). */
  private async registerSignals(
    entityId: string,
    signals: { type: string; value: string }[],
    source: string
  ): Promise<number> {
    // Delegate to the ONE signal write door (normalize + onConflictDoNothing).
    // onConflictDoNothing: if another entity already owns this signal, skip
    // silently (two contacts sharing an email, family accounts). A future
    // EntityMergeService can surface these as merge proposals.
    return registerIdentitySignals(this.db, entityId, signals, source);
  }
}

// ── Signal extraction helpers ───────────────────────────────────────────────

/**
 * Extract identity signals from a property map.
 * Import workers can call this to build the signals array automatically.
 *
 * Delegates the generic extraction (email/phone/url/handles) to the ONE
 * extractor `extractIdentitySignals`, then layers on the ONLY source-specific
 * addition this door owns: telegram's `telegramPhone` property.
 */
export function extractSignalsFromProperties(
  properties: Record<string, unknown>,
  source: string,
  /** The record's kind: a page kind's `url` is its identity (`URL_IDENTITY_KINDS`). */
  kind?: string
): IdentitySignal[] {
  const signals = extractIdentitySignals(
    properties,
    kind ? { kind } : undefined
  );

  // Telegram-specific: phone stored as telegramPhone property
  if (
    source === "telegram" &&
    typeof properties.telegramPhone === "string" &&
    properties.telegramPhone.length >= 7
  ) {
    signals.push({ type: "telegram_phone", value: properties.telegramPhone });
    // Also register as generic phone if no phone signal yet
    if (!signals.some((s) => s.type === "phone")) {
      signals.push({ type: "phone", value: properties.telegramPhone });
    }
  }

  return signals;
}
