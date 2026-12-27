/**
 * Workspace Repository
 *
 * Handles all workspace CRUD operations with automatic event emission
 */

import { and, eq, sql, inArray, or, type SQL } from "drizzle-orm";
import { workspaces, type WorkspaceSettings } from "../schema/workspaces.js";
import { entities } from "../schema/entities.js";
import { relations } from "../schema/relations.js";
import { proposals } from "../schema/proposals.js";
import { links } from "../schema/links.js";
import { webhookSubscriptions } from "../schema/webhook_subscriptions.js";
import { retireWebhookSecretRefs } from "../utils/webhook-secret-refs.js";
import { keepKindsUsedElsewhere } from "../utils/keep-kinds-used-elsewhere.js";
import { documents, documentVersions } from "../schema/documents.js";
import { pagePreviewKeys } from "../utils/page-preview.js";
import { BaseRepository } from "./base-repository.js";
import type { EventRepository } from "./event-repository.js";
import type {
  Workspace,
  NewWorkspace,
  SpaceBriefSeed,
  WorkspaceSpaceBrief,
} from "../schema/workspaces.js";
import { projectWorkspaceSettings } from "../utils/workspace-client-projection.js";
import {
  EXPOSURE_POLICY_SETTINGS_KEY,
  withoutExposurePolicy,
} from "../utils/exposure-policy-settings.js";
import {
  assertWorkspaceIdentityFree,
  toWorkspaceIdentityError,
} from "../utils/workspace-identity.js";

export interface PurgeWorkspaceResult {
  entityIds: string[];
  /**
   * Each removed entity with its kind (`entities.type`, the `profileSlug`
   * filter key its delete fact carries), in `entityIds` order.
   */
  entities: Array<{ id: string; profileSlug: string }>;
  documentIds: string[];
  /** MinIO storage keys to delete AFTER the transaction commits. */
  storageKeys: string[];
  relationsDeleted: number;
  proposalsDeleted: number;
}

export interface CreateWorkspaceInput {
  id?: string;
  name: string;
  ownerId: string;
  description?: string;
  settings?: Record<string, unknown>;
}

export interface UpdateWorkspaceInput {
  name?: string;
  /**
   * `undefined` = untouched; `null` = cleared. Missing from this type until
   * 2026-09-28, so every re-describe door answered "updated" and wrote nothing.
   */
  description?: string | null;
  settings?: Record<string, unknown>;
  /**
   * Settings keys a REPLACE must never take from `settings`: whatever the blob
   * says about them is dropped and the STORED values are carried over, in the
   * same statement (no read-then-write window). A promoted column whose key is
   * listed (`systemSlug`, `packageSlug`, `proposalId`, `provisioningStatus`)
   * is left untouched rather than rewritten from the blob — so a save that
   * omits the key can no longer null the column. The settings router passes
   * its server-owned keys here (`SERVER_OWNED_WORKSPACE_SETTINGS_KEYS`).
   */
  preserveSettingsKeys?: readonly string[];
}

export class WorkspaceRepository extends BaseRepository<
  Workspace,
  CreateWorkspaceInput,
  UpdateWorkspaceInput
> {
  constructor(db: any, eventRepo: EventRepository) {
    super(db, eventRepo, { subjectType: "workspaces" });
  }

  /**
   * Workspace settings is an open JSONB document and can contain credentials.
   * Persist only the client-safe projection in the event store, wrapped in the
   * shape consumed by the realtime cache synchronizer.
   */
  private async emitWorkspaceCompleted(
    action: "create" | "update",
    workspace: Workspace,
    userId: string
  ): Promise<void> {
    const eventData = {
      id: workspace.id,
      workspace: projectWorkspaceSettings(workspace),
    };
    await this.emitCompleted(action, eventData, userId);
  }

  /**
   * Create a new workspace
   * Emits: workspaces.create.completed
   */
  async create(data: CreateWorkspaceInput, userId: string): Promise<Workspace> {
    const s = (data.settings ?? {}) as WorkspaceSettings;
    // Identity (0308): pre-check names the existing space and keeps a
    // caller's transaction alive; the catch below is the race backstop.
    const identity = { name: data.name, packageSlug: s.packageSlug ?? null };
    await assertWorkspaceIdentityFree(this.db, identity);
    const [workspace] = await this.db
      .insert(workspaces)
      .values({
        id: data.id,
        name: data.name,
        ownerId: data.ownerId,
        ...(data.description ? { description: data.description } : {}),
        // `exposurePolicy` is server-owned: a template / client blob never
        // seeds it (see utils/exposure-policy-settings.ts).
        settings: withoutExposurePolicy(
          (data.settings || {}) as Record<string, unknown>
        ),
        // Dual-write promoted columns (0039) from the settings blob.
        systemSlug: s.systemSlug ?? null,
        packageSlug: s.packageSlug ?? null,
        provisioningProposalId: s.proposalId ?? null,
        provisioningStatus: s.provisioningStatus ?? null,
        // workspace_type column (0042) — promote from settings so templates'
        // declared type ("agent"/"operational") reaches the column, not just JSONB.
        ...(s.workspaceType ? { workspaceType: s.workspaceType } : {}),
      } as NewWorkspace)
      .returning()
      .catch((err: unknown) => {
        throw toWorkspaceIdentityError(err, identity);
      });

    // Emit completed event
    await this.emitWorkspaceCompleted("create", workspace, userId);

    return workspace;
  }

  /**
   * Update an existing workspace
   * Emits: workspaces.update.completed
   */
  async update(
    id: string,
    data: UpdateWorkspaceInput,
    userId: string
  ): Promise<Workspace> {
    const keep = new Set(data.preserveSettingsKeys ?? []);
    const s = data.settings
      ? (Object.fromEntries(
          Object.entries(
            withoutExposurePolicy(data.settings as Record<string, unknown>)
          ).filter(([key]) => !keep.has(key))
        ) as WorkspaceSettings)
      : undefined;
    // The stored values of the preserved keys, read by the UPDATE itself.
    const carried =
      keep.size > 0
        ? sql` || COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(${workspaces.settings}) e WHERE e.key IN (${sql.join(
            [...keep].map((key) => sql`${key}`),
            sql`, `
          )})), '{}'::jsonb)`
        : sql``;
    // A promoted column follows the blob only when the blob owns its key.
    const column = <K extends keyof WorkspaceSettings>(key: K) =>
      s && !keep.has(key as string) ? (s[key] ?? null) : undefined;
    // Identity (0308): a rename, or a settings REPLACE that sets a template
    // slug, must not take an identity another active space holds.
    const identity = {
      name: data.name ?? null,
      packageSlug: column("packageSlug") ?? null,
    };
    await assertWorkspaceIdentityFree(this.db, { ...identity, excludeId: id });
    const [workspace] = await this.db
      .update(workspaces)
      .set({
        name: data.name,
        description: data.description,
        // REPLACE semantics, except `exposurePolicy` (server-owned) and the
        // caller's `preserveSettingsKeys`: dropped from the incoming blob and
        // carried over from the STORED row, in one atomic statement, so a
        // settings round-trip can neither plant nor erase them.
        settings: s
          ? sql`${JSON.stringify(s)}::jsonb || CASE WHEN ${workspaces.settings} -> ${sql.raw(`'${EXPOSURE_POLICY_SETTINGS_KEY}'`)} IS NOT NULL THEN jsonb_build_object(${sql.raw(`'${EXPOSURE_POLICY_SETTINGS_KEY}'`)}, ${workspaces.settings} -> ${sql.raw(`'${EXPOSURE_POLICY_SETTINGS_KEY}'`)}) ELSE '{}'::jsonb END${carried}`
          : undefined,
        // When settings is fully replaced, keep the promoted columns (0039) in
        // sync — except a preserved key's column, which keeps its stored value.
        ...(s
          ? {
              systemSlug: column("systemSlug"),
              packageSlug: column("packageSlug"),
              provisioningProposalId: column("proposalId"),
              provisioningStatus: column("provisioningStatus"),
            }
          : {}),
        updatedAt: new Date(),
      } as Partial<NewWorkspace>)
      .where(eq(workspaces.id, id))
      .returning()
      .catch((err: unknown) => {
        throw toWorkspaceIdentityError(err, identity);
      });

    if (!workspace) {
      throw new Error("Workspace not found");
    }

    // Emit completed event
    await this.emitWorkspaceCompleted("update", workspace, userId);

    return workspace;
  }

  /**
   * Emit `workspaces.update.completed` for a row another writer already
   * updated (the template-state writer, utils/template-state.ts), so realtime
   * caches and peer sync see it like any repository write.
   */
  async announceUpdated(workspace: Workspace, userId: string): Promise<void> {
    await this.emitWorkspaceCompleted("update", workspace, userId);
  }

  /**
   * Shallow-merge a partial settings object into the workspace's existing settings.
   * Uses Postgres `||` JSONB operator — atomic, no read-then-write needed.
   * Top-level keys in `patch` overwrite the corresponding keys in settings.
   * Keys not present in `patch` are preserved unchanged.
   *
   * For nested merges (e.g. updating one key inside profileBentoViewIds) the
   * caller should build the merged sub-object and pass it as a single key:
   *   mergeSettings(id, { profileBentoViewIds: { ...existing, deal: viewId } }, userId)
   */
  async mergeSettings(
    id: string,
    patch: Partial<WorkspaceSettings>,
    userId: string
  ): Promise<Workspace> {
    // Identity (0308): a patch that stamps a template slug must not give this
    // space a template another active space already holds.
    const identity = { name: null, packageSlug: patch.packageSlug ?? null };
    if (identity.packageSlug) {
      await assertWorkspaceIdentityFree(this.db, {
        ...identity,
        excludeId: id,
      });
    }
    const [workspace] = await this.db
      .update(workspaces)
      .set({
        // `exposurePolicy` is server-owned: a patch (package applier,
        // reconciler, settings router) can never set it. The stored value is
        // untouched — `||` keeps every key the patch does not name.
        settings: sql`${workspaces.settings} || ${JSON.stringify(
          withoutExposurePolicy(patch as Record<string, unknown>)
        )}::jsonb`,
        // Lift promoted keys (0039) into their real columns when the patch sets
        // them — keeps columns in sync through the atomic JSONB merge path
        // (the provisioning-status transitions flow only through here).
        ...(patch.systemSlug !== undefined
          ? { systemSlug: patch.systemSlug }
          : {}),
        ...(patch.packageSlug !== undefined
          ? { packageSlug: patch.packageSlug }
          : {}),
        ...(patch.proposalId !== undefined
          ? { provisioningProposalId: patch.proposalId }
          : {}),
        ...(patch.provisioningStatus !== undefined
          ? { provisioningStatus: patch.provisioningStatus }
          : {}),
        updatedAt: new Date(),
      } as Partial<NewWorkspace>)
      .where(eq(workspaces.id, id))
      .returning()
      .catch((err: unknown) => {
        throw toWorkspaceIdentityError(err, identity);
      });

    if (!workspace) {
      throw new Error("Workspace not found");
    }

    await this.emitWorkspaceCompleted("update", workspace, userId);
    return workspace;
  }

  /**
   * Compare-and-set the space brief (`settings.onboarding`) and/or its
   * three-way marker (`settings.onboardingSeed`) — nothing else in settings.
   *
   * The ONE write door for the brief after create: the template reconcile
   * (`convergeSpaceBrief`) and the narrow `update_brief` edit door both land
   * here. `expected` is the brief the caller computed its change FROM; when
   * the stored brief no longer matches it (a concurrent edit), nothing is
   * written and `false` comes back — the caller re-reads, never overwrites.
   * `brief: undefined` leaves the brief alone (stamp-only write).
   */
  async replaceSpaceBrief(
    id: string,
    input: {
      expected: unknown;
      brief?: WorkspaceSpaceBrief;
      seed?: SpaceBriefSeed;
    },
    userId: string
  ): Promise<boolean> {
    const patch: Record<string, unknown> = {};
    if (input.brief !== undefined) patch.onboarding = input.brief;
    if (input.seed !== undefined) patch.onboardingSeed = input.seed;
    if (Object.keys(patch).length === 0) return true;
    const expected =
      input.expected === undefined || input.expected === null
        ? sql`${workspaces.settings}->'onboarding' IS NULL`
        : sql`${workspaces.settings}->'onboarding' = ${JSON.stringify(
            input.expected
          )}::jsonb`;
    const [workspace] = await this.db
      .update(workspaces)
      .set({
        settings: sql`COALESCE(${workspaces.settings}, '{}'::jsonb) || ${JSON.stringify(
          patch
        )}::jsonb`,
        updatedAt: new Date(),
      } as Partial<NewWorkspace>)
      .where(and(eq(workspaces.id, id), expected))
      .returning();
    if (!workspace) return false;
    await this.emitWorkspaceCompleted("update", workspace, userId);
    return true;
  }

  /**
   * Remove `settings.layout.primarySurface`, the retired start-page mirror
   * (a space's Home is its attached surface; lane H3). It is never written
   * any more: this only takes away what an older version left, so that value
   * can neither be read as a Home nor come back through the conversion
   * `h3.surfaces.scope-home-link`. ONE atomic UPDATE that changes only that
   * key and only when it is there; the workspace event is emitted only then.
   * Returns whether a value was removed.
   */
  async dropPrimarySurfaceMirror(id: string, userId: string): Promise<boolean> {
    const [workspace] = await this.db
      .update(workspaces)
      .set({
        settings: sql`jsonb_set(
          ${workspaces.settings},
          '{layout}',
          (${workspaces.settings}->'layout') - 'primarySurface',
          true
        )`,
        updatedAt: new Date(),
      } as Partial<NewWorkspace>)
      .where(
        and(
          eq(workspaces.id, id),
          sql`jsonb_typeof(${workspaces.settings}->'layout') = 'object'`,
          sql`jsonb_exists(${workspaces.settings}->'layout', 'primarySurface')`
        )
      )
      .returning();
    if (!workspace) return false;
    await this.emitWorkspaceCompleted("update", workspace, userId);
    return true;
  }

  /**
   * THE ONE WRITER of `settings.deliveryPreferences` and of who allowed each
   * outside target (`settings.deliveryTargets[target] = { setBy, setAt }`,
   * server-owned). One atomic UPDATE built from the stored maps: rules merge
   * per domain, targets per key, every other setting is carried over. The
   * caller gates first.
   */
  async mergeDelivery(
    id: string,
    patch: {
      preferences: Record<string, unknown>;
      targets: readonly string[];
      personId: string | null;
    },
    userId: string
  ): Promise<Workspace> {
    const setAt = new Date().toISOString();
    const targets = Object.fromEntries(
      patch.personId
        ? patch.targets.map((t) => [t, { setBy: patch.personId, setAt }])
        : []
    );
    const stored = (key: string) => sql`CASE
      WHEN jsonb_typeof(${workspaces.settings}->${key}::text) = 'object'
        THEN ${workspaces.settings}->${key}::text
      ELSE '{}'::jsonb
    END`;
    const [workspace] = await this.db
      .update(workspaces)
      .set({
        settings: sql`(CASE
            WHEN jsonb_typeof(${workspaces.settings}) = 'object'
              THEN ${workspaces.settings}
            ELSE '{}'::jsonb
          END) || jsonb_build_object(
            'deliveryPreferences', (${stored("deliveryPreferences")}) || ${JSON.stringify(patch.preferences)}::jsonb,
            'deliveryTargets', (${stored("deliveryTargets")}) || ${JSON.stringify(targets)}::jsonb
          )`,
        updatedAt: new Date(),
      } as Partial<NewWorkspace>)
      .where(eq(workspaces.id, id))
      .returning();
    if (!workspace) {
      throw new Error("Workspace not found");
    }
    await this.emitWorkspaceCompleted("update", workspace, userId);
    return workspace;
  }

  /**
   * Claim the FIRST AI post to an outside target (`settings.
   * deliveryFirstPosts[target]`, server-owned). The space's owner when this
   * call claimed it, null when an earlier post did (or the space is gone).
   */
  async claimFirstDeliveryPost(
    id: string,
    target: string
  ): Promise<string | null> {
    const [row] = await this.db
      .update(workspaces)
      .set({
        settings: sql`${workspaces.settings} || jsonb_build_object(
          'deliveryFirstPosts',
          coalesce(${workspaces.settings}->'deliveryFirstPosts', '{}'::jsonb)
            || jsonb_build_object(${target}::text, ${new Date().toISOString()}::text)
        )`,
      } as Partial<NewWorkspace>)
      .where(
        and(
          eq(workspaces.id, id),
          sql`${workspaces.settings}->'deliveryFirstPosts'->${target}::text IS NULL`
        )
      )
      .returning({ ownerId: workspaces.ownerId });
    return row?.ownerId ?? null;
  }

  /**
   * THE ONE WRITER of `settings.healthIgnores` (space health ignores, read by
   * `space-health.ts`). Records `healthIgnores[key] = { reason }`, or with
   * `reason: null` removes that key. ONE atomic UPDATE: the new map is built
   * from the stored one inside the statement, so two concurrent ignores (or an
   * ignore racing a rename or a start-page change) never lose each other's
   * write, and every other setting and every other ignore is carried over. A
   * stored `settings` that is not a JSON object (null, an array, a scalar) is
   * treated as `{}` (jsonb_set leaves a non-object unchanged, which would
   * answer "recorded" with nothing written).
   * The caller validates the key and the reason (`workspaces.setHealthIgnore`).
   */
  async setHealthIgnore(
    id: string,
    key: string,
    reason: string | null,
    userId: string
  ): Promise<Workspace> {
    const stored = sql`CASE
      WHEN jsonb_typeof(${workspaces.settings}->'healthIgnores') = 'object'
        THEN ${workspaces.settings}->'healthIgnores'
      ELSE '{}'::jsonb
    END`;
    const next =
      reason === null
        ? sql`(${stored}) - ${key}::text`
        : sql`(${stored}) || jsonb_build_object(${key}::text, jsonb_build_object('reason', ${reason}::text))`;
    const [workspace] = await this.db
      .update(workspaces)
      .set({
        settings: sql`jsonb_set(
          CASE
            WHEN jsonb_typeof(${workspaces.settings}) = 'object'
              THEN ${workspaces.settings}
            ELSE '{}'::jsonb
          END,
          '{healthIgnores}',
          ${next},
          true
        )`,
        updatedAt: new Date(),
      } as Partial<NewWorkspace>)
      .where(eq(workspaces.id, id))
      .returning();

    if (!workspace) {
      throw new Error("Workspace not found");
    }

    await this.emitWorkspaceCompleted("update", workspace, userId);
    return workspace;
  }

  /**
   * THE ONE WRITER of a space's icon (`settings.identity.icon`). `workspaces.
   * update` REPLACES the whole settings blob and clients only hold a
   * projection of it, so a client cannot set one nested key through it
   * without erasing the rest. This touches ONLY `identity.icon` in one atomic
   * statement: the colour slot beside it and every other setting stay as
   * stored. `null` removes the icon (the initials show again); an `identity`
   * left empty by that is removed too. The caller has validated the icon
   * (`identityIconSchema`).
   */
  async setIdentityIcon(
    id: string,
    icon: string | null,
    userId: string
  ): Promise<Workspace> {
    const stored = sql`CASE
      WHEN jsonb_typeof(${workspaces.settings}->'identity') = 'object'
        THEN ${workspaces.settings}->'identity'
      ELSE '{}'::jsonb
    END`;
    const next =
      icon === null
        ? sql`(${stored}) - 'icon'`
        : sql`(${stored}) || jsonb_build_object('icon', ${icon}::text)`;
    const [workspace] = await this.db
      .update(workspaces)
      .set({
        settings: sql`jsonb_set(
          COALESCE(${workspaces.settings}, '{}'::jsonb),
          '{identity}',
          ${next},
          true
        )`,
        updatedAt: new Date(),
      } as Partial<NewWorkspace>)
      .where(eq(workspaces.id, id))
      .returning();

    if (!workspace) {
      throw new Error("Workspace not found");
    }

    await this.emitWorkspaceCompleted("update", workspace, userId);
    return workspace;
  }

  /**
   * THE ONE WRITER of `settings.exposurePolicy` (Sites W2 S3). Called only by
   * the owner's `shares.setPolicy`, which validates the value against the
   * policy schema first. `null` removes the key (back to the code default).
   * Every other settings path strips the key — see
   * `utils/exposure-policy-settings.ts`.
   */
  async setExposurePolicy(
    id: string,
    policy: Record<string, unknown> | null,
    userId: string
  ): Promise<Workspace> {
    const key = sql.raw(`'${EXPOSURE_POLICY_SETTINGS_KEY}'`);
    const [workspace] = await this.db
      .update(workspaces)
      .set({
        settings:
          policy === null
            ? sql`COALESCE(${workspaces.settings}, '{}'::jsonb) - ${key}`
            : sql`COALESCE(${workspaces.settings}, '{}'::jsonb) || jsonb_build_object(${key}, ${JSON.stringify(policy)}::jsonb)`,
        updatedAt: new Date(),
      } as Partial<NewWorkspace>)
      .where(eq(workspaces.id, id))
      .returning();

    if (!workspace) {
      throw new Error("Workspace not found");
    }

    await this.emitWorkspaceCompleted("update", workspace, userId);
    return workspace;
  }

  /**
   * Purge all WORKSPACE-SCOPED content for a workspace, in one transaction.
   *
   * Deletes only rows pinned to this workspace (`workspaceId = id`) plus the
   * relations/documents that hang off those entities — NEVER pod-wide rows
   * (`workspaceId IS NULL`), which belong to the data pod and may be shared by
   * other workspaces. FK-safe order: relations → proposals → entities →
   * documents (entities reference documents via `documentId`).
   *
   * Config tables (views, profiles, property_defs, relation_defs, members,
   * invites) already FK-cascade when the `workspaces` row is deleted, so they
   * are NOT touched here (`delete` first re-homes the kinds used elsewhere).
   *
   * Returns the collected entity/document ids + MinIO storage keys so the
   * caller can clean MinIO blobs + the Typesense index AFTER the tx commits.
   */
  async purgeWorkspaceData(workspaceId: string): Promise<PurgeWorkspaceResult> {
    return this.db.transaction(async (tx: any) => {
      // Workspace-scoped entities + the documents they link to.
      const ents: Array<{
        id: string;
        type: string;
        documentId: string | null;
      }> = await tx
        .select({
          id: entities.id,
          type: entities.type,
          documentId: entities.documentId,
        })
        .from(entities)
        .where(eq(entities.workspaceId, workspaceId));
      const entityIds = ents.map((e) => e.id);

      // Documents owned by the workspace + documents linked from those entities.
      type PurgedDoc = {
        id: string;
        storageKey: string | null;
        metadata: unknown;
      };
      const docColumns = {
        id: documents.id,
        storageKey: documents.storageKey,
        metadata: documents.metadata,
      };
      const wsDocs: PurgedDoc[] = await tx
        .select(docColumns)
        .from(documents)
        .where(eq(documents.workspaceId, workspaceId));
      const linkedDocIds = ents
        .map((e) => e.documentId)
        .filter((d): d is string => !!d);
      const missingLinked = linkedDocIds.filter(
        (id) => !wsDocs.some((d) => d.id === id)
      );
      let linkedDocs: PurgedDoc[] = [];
      if (missingLinked.length) {
        linkedDocs = await tx
          .select(docColumns)
          .from(documents)
          .where(inArray(documents.id, missingLinked));
      }
      const allDocs = [...wsDocs, ...linkedDocs];
      const documentIds = Array.from(new Set(allDocs.map((d) => d.id)));
      const documentStorageKeys = allDocs
        .map((d) => d.storageKey)
        .filter((k): k is string => !!k);
      const versionStorageKeys = documentIds.length
        ? (
            await tx
              .select({ storageKey: documentVersions.storageKey })
              .from(documentVersions)
              .where(inArray(documentVersions.documentId, documentIds))
          )
            .map((d: { storageKey: string | null }) => d.storageKey)
            .filter((k: string | null): k is string => !!k)
        : [];
      const storageKeys = Array.from(
        new Set([
          ...documentStorageKeys,
          ...versionStorageKeys,
          ...allDocs.flatMap((d) => pagePreviewKeys(d.metadata)),
        ])
      );

      // 1) relations — workspace-scoped OR touching a workspace entity.
      const relConds: SQL[] = [eq(relations.workspaceId, workspaceId)];
      if (entityIds.length) {
        relConds.push(inArray(relations.sourceEntityId, entityIds));
        relConds.push(inArray(relations.targetEntityId, entityIds));
      }
      const delRels = await tx
        .delete(relations)
        .where(relConds.length === 1 ? relConds[0] : or(...relConds))
        .returning({ id: relations.id });

      // 2) proposals (workspaceId column is text).
      const delProps = await tx
        .delete(proposals)
        .where(eq(proposals.workspaceId, workspaceId))
        .returning({ id: proposals.id });

      // 3) entities (cascades entity_vectors + entity_property_index off id).
      if (entityIds.length) {
        await tx.delete(entities).where(inArray(entities.id, entityIds));
      }

      // 4) documents (now unreferenced by any entity).
      if (documentIds.length) {
        await tx.delete(documents).where(inArray(documents.id, documentIds));
      }

      return {
        entityIds,
        entities: ents.map((e) => ({ id: e.id, profileSlug: e.type })),
        documentIds,
        storageKeys,
        relationsDeleted: delRels.length,
        proposalsDeleted: delProps.length,
      };
    });
  }

  /**
   * Delete a workspace
   * Emits: workspaces.delete.completed
   *
   * Also removes every `links` edge whose endpoint IS this workspace, in the
   * SAME transaction as the row delete. `links` is polymorphic (text ids, no
   * FK), so the workspaces FK cascade never reaches it: before this, a
   * project's `uses` edge (and a peer workspace's source edge) outlived the
   * workspace and every reader of the index had to tolerate a dangling id.
   * Only edges naming THIS workspace as `from`/`to` go — never anything else.
   * Every hard-delete door (`workspaces.delete`, `adminDelete`, Hub
   * `POST /workspaces/:id/purge`) ends here, so this is the one place.
   *
   * Its webhook subscriptions go here too, explicitly rather than through the
   * FK cascade, so the vault row of each inbound source's secret (0562,
   * `secret_ref`) is soft-deleted in the same transaction
   * (`retireWebhookSecretRefs`, the step every subscription delete takes).
   *
   * A kind this space installed that something outside it still uses moves to a
   * space that uses it (`keepKindsUsedElsewhere`); the others cascade. Throws a
   * `ConflictError` naming the kinds when no space can take them.
   */
  async delete(id: string, userId: string): Promise<void> {
    await this.db.transaction(async (tx: any) => {
      const sources = await tx
        .delete(webhookSubscriptions)
        .where(eq(webhookSubscriptions.workspaceId, id))
        .returning({
          userId: webhookSubscriptions.userId,
          secretRef: webhookSubscriptions.secretRef,
        });
      await retireWebhookSecretRefs(tx, sources);

      await tx
        .delete(links)
        .where(
          or(
            and(eq(links.toType, "workspace"), eq(links.toId, id)),
            and(eq(links.fromType, "workspace"), eq(links.fromId, id))
          )
        );

      await keepKindsUsedElsewhere(tx, id);

      const result = await tx
        .delete(workspaces)
        .where(eq(workspaces.id, id))
        .returning({ id: workspaces.id });

      if (result.length === 0) {
        // Throwing rolls the link delete back with it.
        throw new Error("Workspace not found");
      }
    });

    // Emit completed event
    await this.emitCompleted("delete", { id }, userId);
  }
}
