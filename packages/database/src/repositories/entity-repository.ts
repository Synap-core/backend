/**
 * Entity Repository with Profile-Based Validation
 *
 * Entities now use profiles (dynamic types) instead of hardcoded EntityType enum.
 * Properties are validated against profile schemas and stored in entities.properties JSONB.
 */

import {
  assertNoDerivedWrite,
  derivedFieldsOf,
} from "../utils/derived-fields.js";
import { eq, and, or, isNull, inArray, desc, type SQL } from "drizzle-orm";
import { documents, entities } from "../schema/index.js";
import type * as schema from "../schema/index.js";
import { BaseRepository, type EchoReceipt } from "./base-repository.js";
import type { EventRepository } from "./event-repository.js";
import {
  assertNoLifecycleMove,
  bornLifecycleFor,
  lifecycleColumnsFor,
} from "../services/lifecycle/lifecycle-columns.js";
import { FacetRepository } from "./facet-repository.js";
import type { FacetAttachContext } from "../utils/facet-attached-hook.js";
import type { EntityFacet } from "../schema/entity-facets.js";
import type { Entity, NewEntity } from "../schema/entities.js";
import type { Profile } from "../schema/profiles.js";
import {
  ProfileResolutionService,
  PropertyValidationService,
} from "../services/index.js";
import {
  refusedOptionsOf,
  type ModeledField,
  type PropertyIssue,
  type UnmodeledProperty,
} from "../services/property-validation-service.js";
import {
  ProfileNotFoundError,
  PropertyValidationError,
} from "../errors/index.js";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { stampProvenance } from "../utils/stamp-provenance.js";
import {
  extractIdentitySignals,
  registerIdentitySignals,
} from "../services/identity-resolution-service.js";
import {
  completeKnowledgeClaim,
  KnowledgeFormConflictError,
  normalizeKnowledgeProperties,
} from "../utils/knowledge-contract.js";
import { reservedEntityKindReason } from "../utils/reserved-profile-slugs.js";
import { pickUnderlyingKind } from "../utils/role-underlying-kind.js";
import { stampProbeMarker } from "../utils/request-write-context.js";

/**
 * Typed carrier for `EntityRepository.create`'s TEACHING rejections — the
 * caller aimed the generic create door at something that is not an entity
 * (a project, a role that names no underlying kind). These were `throw new Error(...)`, which no
 * cause-chain mapper can classify, so the clearest teaching prose in the
 * codebase reached the client as a 500 ("Database operation failed") and the
 * agent learned nothing.
 *
 * Extends `PropertyValidationError` deliberately: that class is ALREADY mapped
 * to 400 by `mapDbErrorToTRPC` (instanceof), `isDbDomainError`, and the hub
 * REST `facetErrorStatus` (duck-typed on `.name`). A brand-new name would fall
 * straight back to 500 without edits in @synap/api — so the inherited
 * `name = "PropertyValidationError"` is kept on purpose; the specific case is
 * carried by `guard` for callers that want to branch on it.
 *
 * The message is the teaching prose VERBATIM — the inherited
 * "Property validation failed for profile X: ..." envelope is overwritten.
 */
export class EntityCreateRejectedError extends PropertyValidationError {
  constructor(
    public readonly guard:
      | "project-is-not-an-entity"
      | "role-is-not-a-kind"
      | "file-requires-document",
    message: string,
    profileId: string
  ) {
    super([{ field: "profileSlug", message }], profileId);
    this.message = message;
  }
}

export interface CreateEntityInput {
  /**
   * When the profile is a ROLE (the role adapter attaches it as a facet):
   * what the caller knows about that attach (session, sync origin, its lens).
   * Rides the attach's facts.
   */
  facetEmitContext?: FacetAttachContext;

  /**
   * Pin the new row's id instead of letting the DB mint one. Used by the
   * proposal materializer so the created entity's id equals the event
   * `subjectId` — this is what makes proposal revert (delete-by-targetId) and
   * the create-idempotency guard (lookup-by-subjectId) actually hit the row.
   * Omit for normal creates (DB `defaultRandom()` applies).
   */
  id?: string;

  // Profile-based (required)
  profileId?: string;
  profileSlug?: string; // Alternative to profileId

  // Common fields
  title?: string;
  preview?: string;
  documentId?: string; // Link to document for content

  // Properties (validated against profile)
  properties?: Record<string, unknown>;
  /** System-managed metadata. Never rendered as user-editable properties. */
  systemData?: Record<string, unknown>;

  workspaceId?: string | null; // null for pod-wide entities
  /**
   * The space a POD-WIDE row was filed for (0355) — the placement door's
   * answer (`acceptEntityCreatePlacement` / `resolveImportEntityPlacement`).
   * Stored ONLY when the row lands pod-wide: a workspace row never carries one
   * (the column's CHECK refuses it), so a caller handing one with a workspace
   * gets it dropped here rather than a failed insert.
   */
  homeWorkspaceId?: string | null;
  userId: string;

  // Provenance (Wave B3) — who/what authored this row. Optional; the repo
  // derives sensible defaults (created_by_user_id = userId; created_by_kind =
  // ai_agent when agentUserId is present, else human).
  createdByKind?: "human" | "ai_agent" | "system";
  createdByUserId?: string;
  agentUserId?: string;
  sourceProposalId?: string;
  correlationId?: string;

  /**
   * Skip property validation. Use for trusted seed data during workspace provisioning
   * where template property slugs may differ from system profile property defs.
   * Properties are stored as-is without enum/required checks.
   */
  skipValidation?: boolean;
}

/**
 * What `create()` / `update()` hand back: the written row PLUS the advisory
 * signal the property validator produced for it.
 *
 * `unmodeled` lists keys the caller wrote that the profile does not model.
 * They ARE stored (verbatim, in the JSONB bag — the flexible-schema tolerance
 * is deliberate back-compat) and they never make the write fail; the field
 * exists so a caller that invented a key learns it invented one, with a
 * `didYouMean` hint, instead of reading a 200 as "modelled and queryable".
 *
 * OMITTED when there is nothing to report, so the common path returns exactly
 * the row it always did (this object is spread into API responses).
 */
export type WrittenEntity = Entity & { unmodeled?: UnmodeledProperty[] };

export interface UpdateEntityInput {
  title?: string;
  preview?: string;
  content?: string;
  /** Link entity to a document (for content). */
  documentId?: string | null;

  // Properties (validated against profile)
  properties?: Record<string, unknown>;

  /** Change entity's profile type by slug */
  profileSlug?: string;

  /**
   * The workspace context for validation/rendering. Required when updating
   * pod-wide entities whose stored `workspaceId` is null — without this the
   * write path can't resolve the caller's overlay property set. Callers in
   * workspaceProcedure routers should always pass `ctx.workspaceId`.
   */
  workspaceId?: string | null;

  /**
   * Keys to remove from the entity's properties object before applying any
   * `properties` merge. Keys listed here are deleted even if `properties` is
   * absent. Useful when the caller needs to remove a property without
   * replacing the entire object.
   */
  deleteProperties?: string[];

  /**
   * Suppress the repository's standard `entities.update.completed` event.
   *
   * A caller that owes its own fact in the same transaction (the automation
   * executor's update, whose fact names the run as its cause) passes
   * `skipEvent: true`: that fact's delivery appends the write's one row.
   */
  skipEvent?: boolean;
}

export interface DeleteEntityOptions {
  /**
   * Whether to delete the linked document when deleting the entity
   * @default true
   */
  deleteDocument?: boolean;
}

/** What {@link validateEntityCreateProperties} decided for one create. */
export interface ValidatedEntityCreate {
  /** The KIND the row is written as (a role's underlying kind after 1a). */
  profile: Profile;
  /** The properties the create carries on: `{}` when a role took them. */
  entityProperties: Record<string, unknown> | undefined;
  /** Validated, normalized properties stored on the row. */
  validatedProperties: Record<string, unknown>;
  /** Set when the create named a role: it is attached as a facet. */
  roleFacetProfile: Profile | null;
  roleFacetProperties: Record<string, unknown>;
  /** Advisory: keys the profile does not model, across both passes. */
  unmodeled: UnmodeledProperty[];
  /** What the kind models (the schema pass's list; empty when it was skipped). */
  modeled: ModeledField[];
}

/**
 * THE property checks of an entity create, steps 1a (role → kind + facet),
 * 1a-post (reserved kinds) and 2 (title merge, knowledge normalization,
 * schema validation; skipped under `skipValidation`). `EntityRepository.create`
 * runs it at materialization, and the governed create door runs it BEFORE its
 * gate so an agent's write that can never apply is refused at write time with
 * the same `PropertyValidationError`, instead of filing a proposal that fails
 * at approval (proposal e368ca9e, 2026-10-27). One copy, two callers.
 */
export async function validateEntityCreateProperties(
  services: {
    profileResolution: ProfileResolutionService;
    propertyValidation: PropertyValidationService;
  },
  resolvedProfile: Profile,
  input: Pick<
    CreateEntityInput,
    "title" | "properties" | "workspaceId" | "skipValidation"
  >,
  userId: string
): Promise<ValidatedEntityCreate> {
  let profile = resolvedProfile;
  let data = input;
  const unmodeled: UnmodeledProperty[] = [];
  let modeled: ModeledField[] = [];
  // 1a. Role profiles are hats, never things (Kind + Facets). A create
  // aimed at a role profile is transparently adapted to the same shape
  // ConvertToFacetOp produces: the entity is created on an underlying KIND,
  // and the role attaches as a facet carrying the supplied properties
  // (attached atomically with the insert in step 3). This keeps every
  // legacy door — capture, remember_fact, research persistence, raw
  // create_entity — writing the kind+facet shape without per-caller edits.
  // One applicable kind is that kind. Several (lead → company|person) pick
  // via `pickUnderlyingKind` (the title's subject) so a caller who named a
  // role and no existing party is not sent back to do the two writes itself.
  // A role that names NO kind still refuses: there is nothing to create.
  let roleFacetProfile: Profile | null = null;
  let roleFacetProperties: Record<string, unknown> = {};
  if (profile.profileKind === "role") {
    // The role→kind+facet adapter runs UNCONDITIONALLY, even when
    // skipValidation:true (trusted seeds/imports) — skipValidation may
    // still skip PROPERTY schema enforcement below, but it must never skip
    // this identity-shape adapter, or a seed/template referencing a role
    // slug directly reintroduces the exact one-entity-one-kind drift this
    // feature exists to close.
    const applicable = profile.applicableKinds ?? [];
    const targetSlug = pickUnderlyingKind(applicable, data.title);
    if (!targetSlug) {
      throw new EntityCreateRejectedError(
        "role-is-not-a-kind",
        `Profile '${profile.slug}' is a role (a hat), not a kind — it cannot ` +
          `be created as an entity. It declares no underlying kind. Attach ` +
          `the '${profile.slug}' facet to an existing entity instead.`,
        profile.id
      );
    }
    const target = await services.profileResolution.resolveProfile(
      targetSlug,
      userId,
      data.workspaceId ?? ""
    );
    if (!target || target.profileKind === "role") {
      throw new Error(
        `Role '${profile.slug}' targets kind '${targetSlug}', which is ` +
          `not an active kind profile on this pod`
      );
    }
    if (data.skipValidation) {
      // Trusted seed data (template provisioning) — store facet properties
      // as-is without schema enforcement, mirroring the non-role
      // skipValidation behavior below.
      roleFacetProperties = { ...data.properties };
    } else {
      // Validate the role's properties against the ROLE profile up front, so
      // a bad payload fails BEFORE the kind entity is inserted (no orphan).
      // Merge data.title in first — a converted role can carry a vestigial
      // required `title` def left over from when it was a kind (e.g.
      // `contact`), and the caller supplies title at the top level (the
      // common frontend/API pattern), not inside `properties`. Mirrors the
      // identical merge the non-role path below already does, and does NOT
      // disable enforceRequired wholesale (unlike attach()'s enforceRequired:
      // false) — a role's OWN required fields
      // must still fail loud here; only the vestigial-title case is real.
      const roleTitleAlreadyInProps =
        data.properties && "title" in data.properties;
      const propsToValidateForRole: Record<string, unknown> = {
        ...data.properties,
      };
      if (data.title !== undefined && !roleTitleAlreadyInProps) {
        propsToValidateForRole["title"] = data.title;
      }
      const facetValidation =
        await services.propertyValidation.validateProperties(
          propsToValidateForRole,
          profile.id,
          data.workspaceId ?? null
        );
      if (!facetValidation.valid) {
        throw new PropertyValidationError(
          facetValidation.errors.map((err, idx) => ({
            field: `property_${idx}`,
            message: err,
          })),
          profile.id,
          refusedOptionsOf(facetValidation.issues),
          data.workspaceId ?? null,
          facetValidation.issues
        );
      }
      unmodeled.push(...facetValidation.unmodeled);
      roleFacetProperties = { ...facetValidation.normalized };
      if (!roleTitleAlreadyInProps) {
        // title was merged in ONLY to satisfy a vestigial required def — it
        // belongs on the kind entity (see comment below), not duplicated
        // onto the facet's own properties.
        delete roleFacetProperties["title"];
      }
    }
    roleFacetProfile = profile;
    profile = target;
    // The role's data lives on the facet; the kind entity carries only the
    // identity columns (title/preview/document).
    data = { ...data, properties: {} };
  }

  // 1a-post. Reserved-kind door (P1 guardrail e). A project is a COMMITMENT
  // WITH GRAVITY held in the `projects` TABLE — never an entity. Pre-0151
  // fossils created `project`-profile entities via this generic door, orphan
  // rows that bypass the projects table AND the (a)–(d) project guardrails
  // (dedup / provenance / gravity). Block CREATE only — update/read of the
  // remaining fossils stay allowed. Checked HERE, on the kind this create
  // would actually write (after the role adapter swapped it in), so a role
  // whose applicable kind is reserved cannot route around it. The wording is
  // the reservation's own (`reservedEntityKindReason`), never a second copy.
  const reservedKindReason = reservedEntityKindReason(profile.slug);
  if (reservedKindReason) {
    throw new EntityCreateRejectedError(
      "project-is-not-an-entity",
      reservedKindReason,
      profile.id
    );
  }

  const profileId: string = profile.id;

  // 2. Validate and normalize properties
  let validatedProperties: Record<string, unknown> = {};
  if (data.skipValidation) {
    // Trusted seed data (template provisioning) — store as-is without schema enforcement
    validatedProperties = data.properties ?? {};
  } else if (profileId) {
    // Merge top-level title into properties before validation so profiles that
    // declare a required "title" property_def don't fail when the caller only
    // passes title at the entity level (which is the common frontend pattern).
    let propsToValidate: Record<string, unknown> = { ...data.properties };
    if (data.title !== undefined && !("title" in propsToValidate)) {
      propsToValidate["title"] = data.title;
    }
    if (profile.slug === "knowledge") {
      try {
        propsToValidate = normalizeKnowledgeProperties(propsToValidate);
      } catch (error) {
        if (error instanceof KnowledgeFormConflictError) {
          throw new PropertyValidationError(
            [{ field: "knowledgeForm", message: error.message }],
            profileId
          );
        }
        throw error;
      }
    }

    // COMPUTED FIELDS (0620): the pod keeps them, nobody sends one.
    assertNoDerivedWrite(
      derivedFieldsOf(
        await services.profileResolution.getEffectiveProperties(
          profileId,
          data.workspaceId ?? null
        )
      ),
      { properties: data.properties },
      null
    );

    // Validate through the requesting workspace's lens — overlay props
    // owned by other workspaces are treated as unknown (ignored), so cross-
    // workspace schema leaks can't happen here.
    const validationResult =
      await services.propertyValidation.validateProperties(
        propsToValidate,
        profileId,
        data.workspaceId ?? null
      );

    if (!validationResult.valid) {
      const errors = validationResult.errors.map((err, idx) => ({
        field: `property_${idx}`,
        message: err,
      }));
      throw new PropertyValidationError(
        errors,
        profileId,
        refusedOptionsOf(validationResult.issues),
        data.workspaceId ?? null,
        validationResult.issues
      );
    }

    validatedProperties = validationResult.normalized;
    unmodeled.push(...validationResult.unmodeled);
    modeled = validationResult.modeled;
  } else if (!profileId && data.properties) {
    // No profile - just store properties as-is (flexible)
    validatedProperties = data.properties;
  }

  return {
    profile,
    entityProperties: data.properties,
    validatedProperties,
    roleFacetProfile,
    roleFacetProperties,
    unmodeled,
    modeled,
  };
}

/**
 * A write the door has decided on a live record: the governance gate granted
 * it to this caller in `spaceId`. It admits a record another member owns only
 * while the record is in that space, so one moved out or deleted meanwhile is
 * not written. `null`: a pod-wide record, its owner's alone, unless the door
 * decided it for this caller on the record of `ofOwner`.
 */
export interface EntityWriteDecision {
  spaceId: string | null;
  ofOwner?: string;
}

export class EntityRepository extends BaseRepository<
  Entity,
  CreateEntityInput,
  UpdateEntityInput
> {
  private profileResolution: ProfileResolutionService;
  private propertyValidation: PropertyValidationService;

  constructor(
    db: PostgresJsDatabase<typeof schema>,
    eventRepo: EventRepository
  ) {
    super(db, eventRepo, { subjectType: "entity", pluralName: "entities" });
    this.profileResolution = new ProfileResolutionService(db);
    this.propertyValidation = new PropertyValidationService(
      this.profileResolution
    );
  }

  /**
   * List entities across multiple workspaces (used by cross-workspace queries).
   * Returns entities where workspaceId is in the provided list.
   * Optionally includes global entities (workspaceId IS NULL).
   *
   * `narrow` is an extra predicate ANDed on top of the workspace scope (the
   * caller's project lens) — it can only narrow the result, never widen it.
   */
  async listForWorkspaces(
    workspaceIds: string[],
    userId: string,
    opts: {
      profileSlug?: string;
      limit?: number;
      includeGlobal?: boolean;
      narrow?: SQL;
    } = {}
  ): Promise<Entity[]> {
    const { profileSlug, limit = 50, includeGlobal = false, narrow } = opts;

    // Build workspace condition
    let workspaceCondition;
    if (workspaceIds.length > 0 && includeGlobal) {
      workspaceCondition = or(
        inArray(entities.workspaceId, workspaceIds),
        isNull(entities.workspaceId)
      );
    } else if (workspaceIds.length > 0) {
      workspaceCondition = inArray(entities.workspaceId, workspaceIds);
    } else if (includeGlobal) {
      workspaceCondition = isNull(entities.workspaceId);
    } else {
      // No workspaces + no global → return empty
      return [];
    }

    const conditions = [eq(entities.userId, userId), workspaceCondition];

    if (profileSlug) {
      conditions.push(eq(entities.type, profileSlug));
    }
    if (narrow) {
      conditions.push(narrow);
    }

    return this.db.query.entities.findMany({
      where: and(...conditions),
      orderBy: [desc(entities.updatedAt)],
      limit,
    });
  }

  /**
   * Create a new entity with profile-based validation
   * Emits: entity.create.completed
   *
   * `echo`: the id, time and columns of the fact its caller OWES in the same
   * transaction (durable events E-gamma): this echo is then the fact's ONE
   * `events` row, adopted by the owed delivery (see `emitCompleted`).
   */
  async create(
    data: CreateEntityInput,
    userId: string,
    echo?: EchoReceipt
  ): Promise<WrittenEntity> {
    // Advisory: unknown property keys seen by the validator on this write.
    // Collected across BOTH validation passes (the role-adapter's facet pass
    // in 1a and the entity pass in 2) and returned on the row — never a reason
    // to reject, never a change to what gets stored.
    const unmodeled: UnmodeledProperty[] = [];
    // 1. Resolve profile (required)
    const profileRef = data.profileId ?? data.profileSlug;
    if (!profileRef) {
      throw new Error("Either profileId or profileSlug must be provided");
    }
    let profile = await this.profileResolution.resolveProfile(
      profileRef,
      userId,
      data.workspaceId ?? ""
    );
    if (!profile) {
      throw new ProfileNotFoundError(
        profileRef,
        userId,
        data.workspaceId ?? ""
      );
    }

    // 1a-pre-2. File-is-uploaded-bytes door. The `file` kind is ONLY for real
    // uploaded bytes — its identity is a stored `documents` row reached via
    // `documentId`. Authored text is NOT a file: it belongs to a content kind
    // (note/article/…) whose body auto-becomes a document. Reject a `file`
    // create that carries no upload-derived `documentId` so an agent can't
    // mislabel prose as a file (which would then synthesize an empty/ghost
    // document). The governed upload door supplies a real `documentId` and so
    // passes cleanly. Backstop for the API-entry guard in entities.create.
    if (profile.slug === "file" && !data.documentId) {
      throw new EntityCreateRejectedError(
        "file-requires-document",
        "A `file` entity must be backed by an uploaded document — use the upload door (synap upload / POST /api/hub/entities/files). Authored text should be a content kind (note/article/…); its body becomes a document automatically.",
        profile.id
      );
    }

    const prepared = await validateEntityCreateProperties(
      {
        profileResolution: this.profileResolution,
        propertyValidation: this.propertyValidation,
      },
      profile,
      data,
      userId
    );
    unmodeled.push(...prepared.unmodeled);
    profile = prepared.profile;
    data = { ...data, properties: prepared.entityProperties };
    const { roleFacetProfile, roleFacetProperties } = prepared;
    let { validatedProperties } = prepared;

    const profileId: string = profile.id;
    const entityType: string = profile.slug;

    // 1b. The router is the single source of truth for the effective
    // workspaceId. It already resolves global / explicit-scope / profile
    // pod-default into `data.workspaceId`, so the repo simply stores what it
    // is given (null = pod-wide). Do NOT re-derive scope from the profile here
    // — doing so would override an explicit workspace request (e.g. imports).
    const effectiveWorkspaceId = data.workspaceId ?? null;

    // 2b. LIFECYCLE columns for the new row, from the same value the read
    // projection holds (a born row is not a move — it has no "from").
    // A create that names no status starts in the lifecycle's initial status
    // (non-terminal only: see `bornLifecycleFor`), in the bag AND the columns.
    const born = roleFacetProfile
      ? null
      : await bornLifecycleFor(
          this.profileResolution,
          profileId,
          effectiveWorkspaceId,
          validatedProperties
        );
    const bornColumns = born?.columns ?? null;
    if (born) validatedProperties = born.properties;

    // 3. Create entity
    const provenance = stampProvenance({
      userId: data.createdByUserId ?? userId,
      agentUserId: data.agentUserId,
      createdByKind: data.createdByKind,
    });
    const insertValues = {
      // Pin id only when the caller supplied one (materializer); otherwise
      // undefined → Drizzle omits it → DB defaultRandom() mints a fresh uuid.
      ...(data.id ? { id: data.id } : {}),
      userId,
      workspaceId: effectiveWorkspaceId,
      homeWorkspaceId:
        effectiveWorkspaceId === null ? (data.homeWorkspaceId ?? null) : null,
      profileId,
      type: entityType,
      title: data.title,
      preview: data.preview,
      documentId: data.documentId,
      properties: validatedProperties,
      ...(bornColumns && {
        status: bornColumns.status,
        statusCategory: bornColumns.statusCategory,
      }),
      // D8: a TEST-key write is marked here, at the floor every entity create
      // door converges on — no door can forget it (request-write-context.ts).
      systemData: stampProbeMarker(data.systemData ?? {}),
      // Provenance (Wave B3)
      createdByKind: provenance.createdByKind,
      createdByUserId: provenance.createdByUserId,
      agentUserId: provenance.agentUserId,
      sourceProposalId: data.sourceProposalId,
      correlationId: data.correlationId,
    } as NewEntity;

    let entity: Entity;
    if (roleFacetProfile) {
      // Role-adapter write is ATOMIC: the kind entity and its role facet
      // commit together, so a facet failure (FK, connection drop, anything
      // beyond attach's handled conflict) rolls the entity back instead of
      // stranding an empty `item` while the role payload — already moved off
      // entity.properties — is lost. This matters doubly on the materializer
      // path, whose subjectId idempotency guard would otherwise skip the
      // retry and never heal the missing facet. Facet properties were
      // validated against the ROLE profile in 1a, hence skipValidation
      // (attach's own door validates with enforceRequired:false anyway —
      // the stricter 1a check is deliberate: required-def failures must surface
      // before an entity is written).
      const roleProfileId = roleFacetProfile.id;
      // The facet's own completed event must NOT fire from inside this
      // transaction: EventRepository writes on its own connection, separate
      // from `tx` — an in-transaction emit would durably record the event
      // even if the transaction later fails to commit. attach() is called
      // with skipEvent:true; the facet row is captured and its event is
      // emitted below, once the transaction has actually resolved — the
      // same ordering this method already uses for the entity's own event
      // (emitCompleted after, never inside, the write).
      let attachedFacet: EntityFacet | undefined;
      entity = await this.db.transaction(async (tx: any) => {
        const [row] = await tx
          .insert(entities)
          .values(insertValues)
          .returning();
        const facetRepo = new FacetRepository(tx, this.eventRepo);
        attachedFacet = await facetRepo.attach(
          {
            entityId: row.id,
            profileId: roleProfileId,
            userId,
            workspaceId: effectiveWorkspaceId,
            properties: roleFacetProperties,
            skipValidation: true,
            skipEvent: true,
            emitContext: data.facetEmitContext,
            createdByKind: provenance.createdByKind,
            createdByUserId: provenance.createdByUserId,
            agentUserId: provenance.agentUserId,
            sourceProposalId: data.sourceProposalId,
            correlationId: data.correlationId,
          },
          userId
        );
        return row as Entity;
      });
      if (attachedFacet) {
        const outerFacetRepo = new FacetRepository(this.db, this.eventRepo);
        await outerFacetRepo.emitAttachCompletedEvent(attachedFacet, userId);
      }
    } else {
      const [row] = await this.db
        .insert(entities)
        .values(insertValues)
        .returning();
      entity = row;
    }

    // 3b. A pod-wide document given as this entity's body is filed with it.
    await this.fileBodyWithEntity(entity);

    // 4. The property index follows by itself: the database keeps it on
    //    every entity write, in this same statement (migration 0479).

    // 5. Emit completed event
    await this.emitCompleted("create", entity, userId, echo);

    // 6. Auto-register identity signals (email/phone/url/handle) — AWAITED.
    //    THE door: every producer that reaches EntityRepository.create (tRPC
    //    create, imports, provisioning, automation/feed workers) now feeds
    //    resolveIdentity's strong path, so a later write dedups against this
    //    entity instead of silently creating a duplicate.
    //
    //    Phase 1 race mitigation: registration used to be fire-and-forget
    //    (runBoundedSignalWrite), which widened the TOCTOU window between
    //    resolveIdentity (no match) and signal insert — two concurrent creates
    //    with the same email both inserted entities, then only one won the
    //    unique (type,value) index. Awaiting narrows that window to the create
    //    path itself. Full claim-before-insert is blocked by the FK from
    //    entity_identity_signals.entity_id → entities.id (signal cannot land
    //    before the row). Residual race is documented in
    //    identity-resolution-service.test.ts ("strong-signal race").
    //    A signal-write error is still logged and swallowed — never fails the
    //    create after the row exists.
    const signals = extractIdentitySignals(validatedProperties, {
      kind: entityType,
    });
    if (signals.length > 0) {
      try {
        // Its own transaction (a savepoint inside a caller's): a failed
        // signal write must never abort the caller's transaction, whose
        // entity row and owed fact still commit.
        await this.db.transaction((sp: any) =>
          registerIdentitySignals(
            sp,
            entity.id,
            signals,
            "entity-repository.create"
          )
        );
      } catch (error) {
        console.warn(
          `Failed to register identity signals for entity ${entity.id}:`,
          error
        );
      }
    }

    // Additive: the row exactly as before, plus the advisory `unmodeled` list
    // when (and only when) there is something to tell the caller.
    return unmodeled.length ? { ...entity, unmodeled } : entity;
  }

  /**
   * A PART FOLLOWS ITS WHOLE (founder decision 22226da5, 2026-11-09): a
   * POD-WIDE document that becomes the body of an entity STORED in a space is
   * filed in that space. Every attach that writes `documentId` through this
   * repository (create with a body id, `entities.update({ documentId })`, the
   * create doors' attach step) lands here. Left alone: a document already in a
   * space (the attach door, `assertDocumentAttachable`, decides whether it may
   * be attached at all), and the body of a pod-wide entity, even one filed for
   * a space (`home_workspace_id`): the home read rule already shows it to that
   * space, and filing it there would also hand the space's editors a
   * document the person may have written privately. Idempotent; it changes
   * nothing but the document's `workspace_id`.
   */
  private async fileBodyWithEntity(entity: {
    documentId?: string | null;
    workspaceId?: string | null;
  }): Promise<void> {
    if (!entity.documentId || !entity.workspaceId) return;
    await this.db
      .update(documents)
      .set({ workspaceId: entity.workspaceId })
      .where(
        and(eq(documents.id, entity.documentId), isNull(documents.workspaceId))
      );
  }

  /**
   * Update an existing entity with profile-based validation
   * Emits: entity.update.completed (`echo`: see `create`)
   *
   * Finds only `userId`'s own records, unless the caller hands in the space
   * it decided the write in (`decided`): who may write is the door's question,
   * never this one's.
   */
  async update(
    id: string,
    data: UpdateEntityInput,
    userId: string,
    echo?: EchoReceipt,
    decided?: EntityWriteDecision
  ): Promise<WrittenEntity> {
    // Its owner's record, or one still in the space the caller decided for.
    const writable = and(
      eq(entities.id, id),
      decided ? isNull(entities.deletedAt) : undefined,
      decided?.spaceId
        ? or(
            eq(entities.userId, userId),
            eq(entities.workspaceId, decided.spaceId)
          )
        : decided?.ofOwner
          ? and(
              inArray(entities.userId, [userId, decided.ofOwner]),
              isNull(entities.workspaceId)
            )
          : eq(entities.userId, userId)
    );
    // Same advisory contract as create() — see WrittenEntity.
    const unmodeled: UnmodeledProperty[] = [];
    // 1. Get existing entity
    const existing = await this.db.query.entities.findFirst({
      where: writable,
    });

    if (!existing) {
      throw new Error("Entity not found");
    }

    // ONE TITLE, the other door (dogfood 68b9b7c2): a rename sent only as
    // `properties.title` (a field editor writing the modeled `title` def)
    // renames the column too, so the bag and the column never disagree,
    // whichever of the two a writer used.
    const bagTitle = data.properties?.title;
    if (
      data.title === undefined &&
      typeof bagTitle === "string" &&
      bagTitle.trim() !== "" &&
      bagTitle !== existing.title
    ) {
      data = { ...data, title: bagTitle };
    }

    // 2. Validate and merge properties if they change. A deletion is a
    // property mutation too: validating only an explicit merge lets callers
    // remove a required/canonical property without ever passing the profile
    // validator. Moving an entity *to* Knowledge also needs a full pass so
    // historic `ek_type` data is normalized and the required one-form
    // contract is enforced.
    // 2b. Resolve new profile if profileSlug is provided
    let newProfileId: string | undefined;
    let newType: string | undefined;
    if (data.profileSlug) {
      const newProfile = await this.profileResolution.resolveProfile(
        data.profileSlug,
        userId,
        existing.workspaceId ?? ""
      );
      if (newProfile) {
        newProfileId = newProfile.id;
        newType = newProfile.slug;
      }
    }

    const validationProfileId = newProfileId || existing.profileId;

    // LIFECYCLE GUARD (work model L2): the lifecycle key is moved ONLY by the
    // `moveStatus` door — its columns are the truth, `properties[slug]` the
    // read projection. A generic write that would change it is refused here,
    // the floor every property writer converges on. Re-sending the current
    // value is a no-op and passes.
    const lensForLifecycle = data.workspaceId ?? existing.workspaceId ?? null;
    const lifecycle =
      existing.profileId && !newProfileId
        ? await this.profileResolution.getEffectiveLifecycle(
            existing.profileId,
            lensForLifecycle
          )
        : null;
    assertNoLifecycleMove(lifecycle, data, {
      status: existing.status ?? null,
      projected: (existing.properties as Record<string, unknown> | null)?.[
        lifecycle?.propertySlug ?? ""
      ],
    });

    // COMPUTED FIELDS (0620): a write that sets or deletes one is refused,
    // the floor every property writer converges on (re-sending the stored
    // value passes). A re-typed record is computed by its new kind.
    if (existing.profileId && !newProfileId) {
      assertNoDerivedWrite(
        derivedFieldsOf(
          await this.profileResolution.getEffectiveProperties(
            existing.profileId,
            lensForLifecycle
          )
        ),
        data,
        (existing.properties as Record<string, unknown> | null) ?? {}
      );
    }

    // Apply key deletions first so the merge step never re-introduces them.
    const baseProperties: Record<string, unknown> = {
      ...(existing.properties as Record<string, unknown>),
    };
    if (data.deleteProperties?.length) {
      for (const key of data.deleteProperties) {
        delete baseProperties[key];
      }
    }

    const hasPropertyMutation =
      data.properties !== undefined || (data.deleteProperties?.length ?? 0) > 0;
    const isMovingToKnowledge = newType === "knowledge";
    const shouldValidateProperties = hasPropertyMutation || isMovingToKnowledge;

    let updatedProperties: Record<string, unknown> = baseProperties;
    if (shouldValidateProperties && validationProfileId) {
      // Merge with existing properties (after deletions)
      let mergedProperties = {
        ...baseProperties,
        ...(data.properties ?? {}),
      };
      // Historic Knowledge rows remain updatable through every entity door.
      // Preserve ek_type, but derive the new required form before validation.
      if ((newType || existing.type) === "knowledge") {
        try {
          mergedProperties = normalizeKnowledgeProperties(mergedProperties);
          // `ek_claim` became required after most Knowledge rows were written
          // (and a row moved INTO Knowledge has none): derive it from the
          // title rather than make every historic row un-updatable.
          mergedProperties = completeKnowledgeClaim(mergedProperties, [
            data.title ?? existing.title,
          ]);
        } catch (error) {
          if (error instanceof KnowledgeFormConflictError) {
            throw new Error(`Property validation failed: ${error.message}`);
          }
          throw error;
        }
      }

      // Lens resolution: the caller's workspace context (if supplied) takes
      // precedence over the entity's stored workspace. Pod-wide entities
      // have a null stored workspace, so without `data.workspaceId` we'd
      // lose sight of the caller's overlay props. Callers in workspace
      // procedures should always pass `ctx.workspaceId`.
      const lensWorkspaceId = data.workspaceId ?? existing.workspaceId ?? null;
      const validationResult = await this.propertyValidation.validateProperties(
        mergedProperties,
        validationProfileId,
        lensWorkspaceId
      );

      if (!validationResult.valid) {
        // A PARTIAL update answers only for the keys it writes. Legacy values
        // in untouched keys (e.g. an enum option retired after the row was
        // written, a required field added later) must not make the row
        // un-editable — not even by the edit that would fix them. A retype is
        // a new schema contract, so it keeps the whole-bag check, like create.
        const isRetype =
          newProfileId !== undefined && newProfileId !== existing.profileId;
        const blocking = isRetype
          ? {
              errors: validationResult.errors,
              issues: validationResult.issues,
            }
          : await this.patchValidationErrors(
              existing.properties as Record<string, unknown> | null,
              mergedProperties,
              validationProfileId,
              lensWorkspaceId
            );
        if (blocking.errors.length > 0) {
          // The typed refusal (a 400 that names the field and the refused
          // values), with the sentence this door always said.
          const refusal = new PropertyValidationError(
            blocking.errors.map((message, idx) => ({
              field: `property_${idx}`,
              message,
            })),
            validationProfileId,
            refusedOptionsOf(blocking.issues),
            lensWorkspaceId,
            blocking.issues
          );
          refusal.message = `Property validation failed: ${blocking.errors.join(", ")}`;
          throw refusal;
        }
        // No warnings channel exists on the update receipt (only `unmodeled`),
        // so the pre-existing violations are logged, never silently "fixed":
        // the untouched values are stored verbatim.
        console.warn(
          `[EntityRepository.update] entity ${id} kept pre-existing property violations in untouched keys: ${validationResult.errors.join(", ")}`
        );
      }

      updatedProperties = validationResult.normalized;
      unmodeled.push(...validationResult.unmodeled);
    } else if (hasPropertyMutation) {
      // No profile - just merge properties (after deletions already applied to baseProperties)
      updatedProperties = {
        ...baseProperties,
        ...data.properties,
      };
    }

    // ONE TITLE (dogfood 68b9b7c2): create stores the title in the bag too
    // (step 2 merges it, for the modeled `title` def — required on task and
    // event), so `properties.title` is the column's projection and a rename
    // moves it. Without this a rename left the OLD name in the bag (and in
    // the write receipt). The column wins over a different `title` sent in
    // the same patch's properties.
    const titleProjected =
      data.title !== undefined &&
      "title" in updatedProperties &&
      updatedProperties.title !== data.title;
    if (titleProjected) {
      updatedProperties = { ...updatedProperties, title: data.title };
    }

    // A changed KIND has a different lifecycle (or none): re-derive the
    // columns from the projection the new kind reads, never keep the old ones.
    const retyped = newProfileId
      ? await lifecycleColumnsFor(
          this.profileResolution,
          newProfileId,
          lensForLifecycle,
          updatedProperties
        )
      : undefined;

    // 3. Update entity
    const [entity] = await this.db
      .update(entities)
      .set({
        ...(data.title !== undefined && { title: data.title }),
        ...(data.preview !== undefined && { preview: data.preview }),
        ...(data.documentId !== undefined && { documentId: data.documentId }),
        ...(newProfileId && { profileId: newProfileId }),
        ...(newType && { type: newType }),
        ...(retyped !== undefined && {
          status: retyped?.status ?? null,
          statusCategory: retyped?.statusCategory ?? null,
        }),
        properties: updatedProperties,
        updatedAt: new Date(),
      } as Partial<NewEntity>)
      .where(writable)
      .returning();

    if (!entity) {
      throw new Error("Entity not found");
    }

    // 3b. A pod-wide document attached as the body is filed with the entity.
    if (data.documentId) await this.fileBodyWithEntity(entity);

    // 4. The property index follows by itself (the database keeps it on
    //    every entity write, in this same statement, migration 0479).

    // 5. Emit completed event (unless caller is wrapping the write in its
    //    own domain event — see `skipEvent` on UpdateEntityInput)
    if (!data.skipEvent) {
      await this.emitCompleted("update", entity, userId, echo);
    }

    return unmodeled.length ? { ...entity, unmodeled } : entity;
  }

  /**
   * The validation errors a partial update is answerable for: those of the
   * keys whose value this write CHANGES (set, changed, deleted, or derived —
   * e.g. the Knowledge claim), judged by the same validator. A changed key
   * that is required, has no default and ends up absent is refused — the
   * validator's own "required" rule, scoped to the patch: a patch may not
   * delete a required field, but it is never refused for one it did not touch.
   */
  private async patchValidationErrors(
    before: Record<string, unknown> | null,
    merged: Record<string, unknown>,
    profileId: string,
    lensWorkspaceId: string | null
  ): Promise<{ errors: string[]; issues: PropertyIssue[] }> {
    const prior = before ?? {};
    const changed = [
      ...new Set([...Object.keys(prior), ...Object.keys(merged)]),
    ].filter((k) => JSON.stringify(prior[k]) !== JSON.stringify(merged[k]));
    if (changed.length === 0) return { errors: [], issues: [] };

    const written: Record<string, unknown> = {};
    for (const k of changed) {
      if (k in merged) written[k] = merged[k];
    }
    const { errors, issues } = await this.propertyValidation.validateProperties(
      written,
      profileId,
      lensWorkspaceId,
      { enforceRequired: false }
    );

    const effective = await this.profileResolution.getEffectiveProperties(
      profileId,
      lensWorkspaceId
    );
    for (const prop of effective) {
      if (
        prop.required &&
        changed.includes(prop.slug) &&
        !(prop.slug in merged) &&
        (prop.defaultValue === null || prop.defaultValue === undefined)
      ) {
        errors.push(`Property '${prop.slug}' is required`);
      }
    }
    return { errors, issues };
  }

  /**
   * Delete an entity with optional document cascade
   * Emits: entities.delete.completed
   *
   * @param options.deleteDocument - Whether to also delete linked document (default: true)
   */
  async delete(
    id: string,
    userId: string,
    options: DeleteEntityOptions = {},
    echo?: EchoReceipt
  ): Promise<void> {
    const { deleteDocument = true } = options;

    // Get entity to check for linked document
    const entity = await this.db.query.entities.findFirst({
      where: and(eq(entities.id, id), eq(entities.userId, userId)),
    });

    // Idempotent: entity already gone — treat as success
    if (!entity) {
      return;
    }

    // Cascade delete document if configured and exists
    if (deleteDocument && entity.documentId) {
      // Note: Document deletion will be handled by the executor
      // to avoid circular dependencies and handle storage cleanup
      // The executor should check entity metadata for deleteDocument preference
    }

    // Delete entity
    const result = await this.db
      .delete(entities)
      .where(and(eq(entities.id, id), eq(entities.userId, userId)))
      .returning({ id: entities.id });

    if (result.length === 0) {
      return; // deleted between check and write — idempotent
    }

    // Emit completed event with metadata. Must carry workspaceId (the
    // realtime bridge drops workspace-scoped event types with no workspaceId
    // in the payload) and type, sourced from the pre-delete snapshot since the
    // row itself is now gone.
    await this.emitCompleted(
      "delete",
      {
        id,
        workspaceId: entity.workspaceId,
        type: entity.type,
        // Document cascade info is in event data, not entity record
      },
      userId,
      echo
    );
  }
}
