/**
 * Facet Repository — Kind + Facets
 *
 * THE one door for entity_facets writes. No other code may INSERT into
 * entity_facets — attach a role-profile to an entity only through
 * `FacetRepository.attach()`.
 */

import { eq, and, isNull, desc } from "drizzle-orm";
import { entityFacets } from "../schema/entity-facets.js";
import {
  facetVisibilityConditions,
  storedFacetWorkspaceId,
} from "../utils/facet-visibility.js";
import { entities } from "../schema/entities.js";
import { BaseRepository, type EchoReceipt } from "./base-repository.js";
import type { EventRepository } from "./event-repository.js";
import type { EntityFacet, NewEntityFacet } from "../schema/entity-facets.js";
import {
  ProfileResolutionService,
  PropertyValidationService,
} from "../services/index.js";
import {
  ProfileNotFoundError,
  PropertyValidationError,
  FacetProfileKindError,
  FacetKindMismatchError,
} from "../errors/index.js";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import { refusedOptionsOf } from "../services/property-validation-service.js";
import { stampProvenance } from "../utils/stamp-provenance.js";
import {
  notifyFacetAttached,
  type FacetAttachContext,
} from "../utils/facet-attached-hook.js";
import {
  assertNoLifecycleMove,
  bornLifecycleFor,
  LifecycleWriteOutsideDoorError,
} from "../services/lifecycle/lifecycle-columns.js";
import { isUniqueViolation } from "../utils/pg-errors.js";

export interface AttachFacetInput {
  entityId: string;
  profileId?: string;
  profileSlug?: string;
  userId: string;
  workspaceId?: string | null;
  contextEntityId?: string | null;
  status?: string;
  properties?: Record<string, unknown>;

  /**
   * Skip role-profile validation (profileKind/applicableKinds) and property
   * validation. Use for trusted seed data only — mirrors
   * `CreateEntityInput.skipValidation` on the entity repository.
   */
  skipValidation?: boolean;

  /**
   * Suppress the repository's standard `entity_facets.create.completed`
   * event. Callers that run `attach()` inside a caller-owned transaction
   * (e.g. `EntityRepository.create`'s role-adapter) pass `skipEvent: true`
   * because `this.eventRepo` writes on its OWN connection, not the passed-in
   * `tx` — emitting from inside the transaction would durably record the
   * event even if the transaction later rolls back. The caller is
   * responsible for emitting the event itself, after the transaction
   * commits, via `emitAttachCompletedEvent()`.
   */
  skipEvent?: boolean;

  /**
   * What the caller knows about this attach that the row cannot carry —
   * session, sync origin, the authorizing proposal, its governance lens. Rides
   * the attach announcement (`notifyFacetAttached`) to the automation fan-out.
   */
  emitContext?: FacetAttachContext;

  // Provenance — mirrors CreateEntityInput.
  createdByKind?: "human" | "ai_agent" | "system";
  createdByUserId?: string;
  agentUserId?: string;
  sourceProposalId?: string;
  correlationId?: string;
}

export interface UpdateFacetInput {
  status?: string;
  properties?: Record<string, unknown>;
  /** Workspace lens for property validation — defaults to the facet's stored workspaceId. */
  workspaceId?: string | null;
}

export interface ListFacetsOptions {
  /** Caller's user id — the owner floor for pod-wide (null-workspace) facets. */
  userId: string;
  /**
   * undefined = all workspaces (unfiltered); null = pod-wide facets only;
   * string = that workspace's facets plus pod-wide facets.
   */
  workspaceId?: string | null;
}

export class FacetRepository extends BaseRepository<
  EntityFacet,
  AttachFacetInput,
  UpdateFacetInput
> {
  private profileResolution: ProfileResolutionService;
  private propertyValidation: PropertyValidationService;

  constructor(
    db: PostgresJsDatabase<typeof schema>,
    eventRepo: EventRepository
  ) {
    super(db, eventRepo, {
      subjectType: "entity_facet",
      pluralName: "entity_facets",
    });
    this.profileResolution = new ProfileResolutionService(db);
    this.propertyValidation = new PropertyValidationService(
      this.profileResolution
    );
  }

  /**
   * Attach a role-profile to an entity as a facet.
   *
   * Idempotent-friendly: if an identical live facet already exists (same
   * entity/profile/contextEntityId/workspaceId — the unique index's key),
   * the existing row is returned instead of throwing.
   *
   * Emits: entity_facets.create.completed
   */
  async attach(data: AttachFacetInput, userId: string): Promise<EntityFacet> {
    // The caller's LENS: resolves the role and validates its (overlay)
    // properties. Distinct from the STORED stamp below (W2b role principle).
    const lensWorkspaceId = data.workspaceId ?? null;

    // 1. Resolve the role profile.
    const identifier = data.profileId ?? data.profileSlug;
    if (!identifier) {
      throw new Error("Either profileId or profileSlug must be provided");
    }
    const profile = await this.profileResolution.resolveProfile(
      identifier,
      userId,
      lensWorkspaceId ?? ""
    );
    if (!profile) {
      throw new ProfileNotFoundError(identifier, userId, lensWorkspaceId ?? "");
    }
    // A shared/system role is one hat pod-wide → stored pod-wide so every lens
    // that has the role sees it (storedFacetWorkspaceId). Only the ONE door
    // decides this, so capture, graph materialize and facets.attach inherit it.
    // A per-workspace membership role (team-member) keeps its lens.
    const workspaceId = storedFacetWorkspaceId(profile, lensWorkspaceId);

    let validatedProperties: Record<string, unknown> = data.properties ?? {};

    if (!data.skipValidation) {
      // 2. Only 'role' profiles can be attached as facets.
      if (profile.profileKind !== "role") {
        throw new FacetProfileKindError(profile.id, profile.slug);
      }

      // 3. If the role profile restricts which entity kinds it applies to,
      // load the target entity's kind (profile) slug and check membership.
      const applicableKinds = profile.applicableKinds;
      if (applicableKinds && applicableKinds.length > 0) {
        const entity = await this.db.query.entities.findFirst({
          where: eq(entities.id, data.entityId),
          columns: { type: true },
        });
        // `entities.type` mirrors the entity's kind-profile slug (kept in
        // sync with profile.slug — see schema/entities.ts).
        const entityKindSlug = entity?.type;
        if (!entityKindSlug || !applicableKinds.includes(entityKindSlug)) {
          throw new FacetKindMismatchError(
            profile.slug,
            entityKindSlug ?? "(unknown)",
            applicableKinds
          );
        }
      }

      // 4. Validate properties against the role-profile's effective properties.
      // enforceRequired:false — attach is "ask MINIMUM to exist": provided
      // values are type-checked, but a role's required defs never gate the
      // attach (converted roles carry vestigial kind defs like `title` that
      // live on the parent entity).
      const validationResult = await this.propertyValidation.validateProperties(
        data.properties ?? {},
        profile.id,
        lensWorkspaceId,
        { enforceRequired: false }
      );
      if (!validationResult.valid) {
        const errors = validationResult.errors.map((err, idx) => ({
          field: `property_${idx}`,
          message: err,
        }));
        throw new PropertyValidationError(
          errors,
          profile.id,
          refusedOptionsOf(validationResult.issues),
          lensWorkspaceId
        );
      }
      validatedProperties = validationResult.normalized;
    }

    // LIFECYCLE columns for the new facet (a born row is not a move). The
    // role's lifecycle value may arrive as `status` or as the property; when
    // both are given they must agree. The read projection mirrors the column.
    const roleLifecycle = await this.profileResolution.getEffectiveLifecycle(
      profile.id,
      lensWorkspaceId
    );
    let bornStatus: string | undefined = data.status;
    let bornCategory: string | null = null;
    if (roleLifecycle) {
      const slug = roleLifecycle.propertySlug;
      const fromProps = validatedProperties[slug];
      if (
        bornStatus !== undefined &&
        fromProps !== undefined &&
        fromProps !== bornStatus
      ) {
        throw new LifecycleWriteOutsideDoorError(slug);
      }
      // A facet named no status starts in the lifecycle's initial status,
      // exactly like an entity birth (`bornLifecycleFor`): column and mirror
      // together.
      const named = bornStatus ?? fromProps;
      const born = await bornLifecycleFor(
        this.profileResolution,
        profile.id,
        lensWorkspaceId,
        named !== undefined
          ? { ...validatedProperties, [slug]: named }
          : validatedProperties
      );
      if (born) {
        bornStatus = born.columns.status ?? undefined;
        bornCategory = born.columns.statusCategory;
        validatedProperties = born.properties;
      }
    }

    const provenance = stampProvenance({
      userId: data.createdByUserId ?? userId,
      agentUserId: data.agentUserId,
      createdByKind: data.createdByKind,
    });

    try {
      const [facet] = await this.db
        .insert(entityFacets)
        .values({
          entityId: data.entityId,
          profileId: profile.id,
          userId,
          workspaceId,
          contextEntityId: data.contextEntityId ?? null,
          status: bornStatus,
          statusCategory: bornCategory,
          properties: validatedProperties,
          createdByKind: provenance.createdByKind,
          createdByUserId: provenance.createdByUserId,
          agentUserId: provenance.agentUserId,
          sourceProposalId: data.sourceProposalId,
          correlationId: data.correlationId,
        } as NewEntityFacet)
        .returning();

      if (!data.skipEvent) {
        await this.emitCompleted("create", facet, userId);
        // A NEW attach only — the idempotent return below announces nothing.
        // Every attach path converges here (router, capture/sync upsert,
        // merge, team bridge, materializer): ONE announcement per new role.
        await notifyFacetAttached({
          facet,
          profileSlug: profile.slug,
          userId,
          context: data.emitContext,
        });
      }
      return facet;
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await this.findLiveMatch(
          data.entityId,
          profile.id,
          data.contextEntityId ?? null,
          workspaceId
        );
        if (existing) {
          // Lens-collapsed attach: a shared role attached from a SECOND lens
          // lands on the pod-wide facet the first lens already created. Its
          // workspace-overlay values must not be silently dropped — fill the
          // keys the existing facet does not have yet (widen-only, never
          // clobber a value another lens wrote).
          if (workspaceId !== lensWorkspaceId) {
            return this.fillMissingProperties(
              existing,
              validatedProperties,
              userId,
              data.skipEvent === true,
              roleLifecycle?.propertySlug
            );
          }
          return existing;
        }
      }
      throw error;
    }
  }

  /**
   * Widen-only property fill for a lens-collapsed attach (see attach()).
   * A real write, so it announces itself like `update()` does — the widen was
   * invisible to realtime and automations when it wrote the row directly. With
   * `skipEvent` the caller owns the post-commit emit (never from inside a tx).
   */
  private async fillMissingProperties(
    existing: EntityFacet,
    incoming: Record<string, unknown>,
    userId: string,
    skipEvent: boolean,
    lifecycleSlug?: string
  ): Promise<EntityFacet> {
    const current = (existing.properties ?? {}) as Record<string, unknown>;
    // The lifecycle slug is the mirror of the status COLUMN: a fill must never
    // write it (the column is written only with the mirror, at birth or by
    // the status door).
    const missing = Object.fromEntries(
      Object.entries(incoming).filter(
        ([key]) => !(key in current) && key !== lifecycleSlug
      )
    );
    if (Object.keys(missing).length === 0) return existing;
    const [facet] = await this.db
      .update(entityFacets)
      .set({
        properties: { ...current, ...missing },
        updatedAt: new Date(),
      } as Partial<NewEntityFacet>)
      .where(eq(entityFacets.id, existing.id))
      .returning();
    // The row vanished between the match and the write: say so, never hand
    // back the stale pre-write copy as if the fill landed.
    if (!facet) throw new Error("Facet not found");
    if (!skipEvent) await this.emitCompleted("update", facet, userId);
    return facet;
  }

  /**
   * Emit the `entity_facets.create.completed` event for a facet attached
   * with `skipEvent: true`. Call this on a FacetRepository instance built
   * with the OUTER (non-transactional) db — after the caller's transaction
   * has committed — never from inside the transaction itself.
   */
  async emitAttachCompletedEvent(
    facet: EntityFacet,
    profileSlug: string,
    userId: string,
    context?: FacetAttachContext
  ): Promise<void> {
    await this.emitCompleted("create", facet, userId);
    await notifyFacetAttached({ facet, profileSlug, userId, context });
  }

  /** BaseRepository contract — delegates to `attach()` (the real name). */
  async create(data: AttachFacetInput, userId: string): Promise<EntityFacet> {
    return this.attach(data, userId);
  }

  /** BaseRepository contract — delegates to `detach()` (the real name). */
  async delete(facetId: string, userId: string): Promise<void> {
    return this.detach(facetId, userId);
  }

  /** Soft-delete a facet. Never hard-deletes. */
  async detach(
    facetId: string,
    userId: string,
    ownerUserId = userId
  ): Promise<void> {
    const result = await this.db
      .update(entityFacets)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(entityFacets.id, facetId),
          eq(entityFacets.userId, ownerUserId),
          isNull(entityFacets.deletedAt)
        )
      )
      .returning({
        id: entityFacets.id,
        entityId: entityFacets.entityId,
        workspaceId: entityFacets.workspaceId,
      });

    if (result.length === 0) return; // already detached/gone — idempotent

    // Carry entityId + workspaceId so the realtime bridge can target the room
    // (`workspace:<id>` or `user:<owner>`) AND the browser can invalidate
    // `entities.get(entityId)` / `entities.list(workspaceId)` — without them a
    // REVOKED role would not disappear live (the revocation case).
    await this.emitCompleted(
      "delete",
      {
        id: facetId,
        entityId: result[0].entityId,
        workspaceId: result[0].workspaceId,
      },
      userId
    );
  }

  /** Update a facet's status/properties (`echo`: see `emitCompleted`). */
  async update(
    facetId: string,
    data: UpdateFacetInput,
    userId: string,
    ownerUserId = userId,
    echo?: EchoReceipt
  ): Promise<EntityFacet> {
    const existing = await this.db.query.entityFacets.findFirst({
      where: and(
        eq(entityFacets.id, facetId),
        eq(entityFacets.userId, ownerUserId),
        isNull(entityFacets.deletedAt)
      ),
    });
    if (!existing) {
      throw new Error("Facet not found");
    }

    // LIFECYCLE GUARD: a role's status moves only through the `moveStatus`
    // door (columns = truth, `properties[slug]` = read projection). A generic
    // update that would change it — as `status` or as the property — is
    // refused; re-sending the current value passes.
    const roleLifecycle = await this.profileResolution.getEffectiveLifecycle(
      existing.profileId,
      data.workspaceId ?? existing.workspaceId ?? null
    );
    const projected = (existing.properties as Record<string, unknown> | null)?.[
      roleLifecycle?.propertySlug ?? ""
    ];
    assertNoLifecycleMove(
      roleLifecycle,
      {
        properties: {
          ...(data.properties ?? {}),
          ...(roleLifecycle && data.status !== undefined
            ? { [roleLifecycle.propertySlug]: data.status }
            : {}),
        },
      },
      { status: existing.status ?? null, projected }
    );

    let updatedProperties = existing.properties as Record<string, unknown>;
    if (data.properties) {
      const merged = {
        ...(existing.properties as Record<string, unknown>),
        ...data.properties,
      };
      const lensWorkspaceId = data.workspaceId ?? existing.workspaceId ?? null;
      const validationResult = await this.propertyValidation.validateProperties(
        merged,
        existing.profileId,
        lensWorkspaceId,
        // Same progressive-enrichment rule as attach.
        { enforceRequired: false }
      );
      if (!validationResult.valid) {
        throw new PropertyValidationError(
          validationResult.errors.map((err, idx) => ({
            field: `property_${idx}`,
            message: err,
          })),
          existing.profileId,
          refusedOptionsOf(validationResult.issues),
          lensWorkspaceId
        );
      }
      updatedProperties = validationResult.normalized;
    }

    const [facet] = await this.db
      .update(entityFacets)
      .set({
        ...(data.status !== undefined && { status: data.status }),
        properties: updatedProperties,
        updatedAt: new Date(),
      } as Partial<NewEntityFacet>)
      .where(eq(entityFacets.id, facetId))
      .returning();

    await this.emitCompleted("update", facet, userId, echo);
    return facet;
  }

  async getById(facetId: string): Promise<EntityFacet | null> {
    const facet = await this.db.query.entityFacets.findFirst({
      where: and(eq(entityFacets.id, facetId), isNull(entityFacets.deletedAt)),
    });
    return facet ?? null;
  }

  /**
   * All live facets attached to an entity.
   * `workspaceId`: undefined = all workspaces; null = pod-wide facets only;
   * string = that workspace's facets plus pod-wide facets.
   */
  async getByEntity(
    entityId: string,
    opts: ListFacetsOptions
  ): Promise<EntityFacet[]> {
    const conditions = [
      eq(entityFacets.entityId, entityId),
      isNull(entityFacets.deletedAt),
      ...facetVisibilityConditions(opts),
    ];

    return this.db.query.entityFacets.findMany({
      where: and(...conditions),
      orderBy: [desc(entityFacets.createdAt)],
    });
  }

  /** All live facets using a given role profile. */
  async listByProfile(
    profileId: string,
    opts: ListFacetsOptions
  ): Promise<EntityFacet[]> {
    const conditions = [
      eq(entityFacets.profileId, profileId),
      isNull(entityFacets.deletedAt),
      ...facetVisibilityConditions(opts),
    ];

    return this.db.query.entityFacets.findMany({
      where: and(...conditions),
      orderBy: [desc(entityFacets.createdAt)],
    });
  }

  /**
   * The live facet on the unique index's key (entity, role, context, STORED
   * workspace), or null. `attach` falls back to it on a unique violation; the
   * `entities.attachFacet` door reads it BEFORE governance so a role the entity
   * already wears answers `exists` instead of filing a proposal that writes
   * nothing. One key derivation for both.
   */
  async findLiveMatch(
    entityId: string,
    profileId: string,
    contextEntityId: string | null,
    workspaceId: string | null
  ): Promise<EntityFacet | null> {
    const conditions = [
      eq(entityFacets.entityId, entityId),
      eq(entityFacets.profileId, profileId),
      isNull(entityFacets.deletedAt),
      contextEntityId
        ? eq(entityFacets.contextEntityId, contextEntityId)
        : isNull(entityFacets.contextEntityId),
      workspaceId
        ? eq(entityFacets.workspaceId, workspaceId)
        : isNull(entityFacets.workspaceId),
    ];
    const facet = await this.db.query.entityFacets.findFirst({
      where: and(...conditions),
    });
    return facet ?? null;
  }
}
