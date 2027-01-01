/**
 * LinkedIn Bulk Import Worker
 *
 * Processes a batch of pre-parsed LinkedIn connections server-side.
 * Called by the relay-app after the client parses a LinkedIn Connections.csv.
 *
 * Queue: "linkedin-bulk-import"
 *
 * Uses EntityUpsertService for all entity creation + dedup:
 *   1. entity_external_links exact match (fast, indexed)
 *   2. entity_identity_signals cross-source match (email signal catches LinkedIn + device contacts)
 *   3. Create via EntityRepository (pod-wide scoping, indexing, event emission)
 */

import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
import {
  getDb,
  EntityUpsertService,
  extractSignalsFromProperties,
  DIRECT_IMPORT_CONNECTION_ID,
  and,
  entityExternalLinks,
  eq,
  eventRepository,
  inArray,
  resolveImportEntityPlacement,
  IdentityLockBusyError,
  entities,
  getWorkspaceMembership,
  ownsSpace,
  personOfOwner,
  type EntityCreatePlacement,
} from "@synap/database";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { randomUUID } from "crypto";
import { oweEvent } from "@synap/events";
import { commitOwedWrite } from "../utils/owed-write.js";

const logger = createLogger({ module: "linkedin-bulk-import" });

export const LINKEDIN_BULK_IMPORT_QUEUE = "linkedin-bulk-import";

export interface LinkedInContactPayload {
  /** Stable ID — email if available, else deterministic name-slug */
  externalId: string;
  name: string;
  email?: string | null;
  company?: string | null;
  role?: string | null;
  connectedOn?: string | null;
}

export interface LinkedInBulkImportJobData {
  workspaceId: string;
  userId: string;
  contacts: LinkedInContactPayload[];
}

const BATCH_SIZE = 25;

export async function handleLinkedInBulkImport(
  job: PgBoss.Job<LinkedInBulkImportJobData>
): Promise<void> {
  const startedAt = Date.now();
  const { workspaceId, userId, contacts } = job.data;

  logger.info(
    { workspaceId, userId, total: contacts.length },
    "Starting LinkedIn bulk import"
  );

  if (!contacts.length) return;

  const db = await getDb();
  const upsertSvc = new EntityUpsertService(db, eventRepository);
  // ONE batch per import: a role this import attaches announces it, so a
  // propose-mode activator files ONE proposal for the import, not one per row.
  const batchId = randomUUID();

  // D1: an imported LinkedIn connection is a pod-wide person that was merely
  // *seen* in this workspace — route placement through the one door (source ws
  // = context signal, not a hard pin) so a pod-scope kind lands pod-wide (NULL).
  // Memoized per profileSlug (only "person"/"contact") to keep the door's member
  // query off the per-contact hot path.
  const placementCache = new Map<string, EntityCreatePlacement>();
  const placementFor = async (
    profileSlug: string
  ): Promise<EntityCreatePlacement> => {
    const cached = placementCache.get(profileSlug);
    if (cached) return cached;
    const resolved = await resolveImportEntityPlacement(db, {
      userId,
      profileSlug,
      sourceWorkspaceId: workspaceId,
    });
    placementCache.set(profileSlug, resolved);
    return resolved;
  };

  // An import writes on the importer's own record, or one in a space where
  // they have a writing seat. Any other match is none: they get their own.
  const person = (await personOfOwner(db, userId)) ?? userId;
  const matchGuard = async (entityId: string): Promise<"own" | "none"> => {
    const [row] = await db
      .select({
        userId: entities.userId,
        workspaceId: entities.workspaceId,
      })
      .from(entities)
      .where(eq(entities.id, entityId))
      .limit(1);
    if (!row) return "none";
    if (row.userId === person) return "own";
    if ((await personOfOwner(db, row.userId)) === person) return "own";
    if (!row.workspaceId) return "none";
    const seat = await getWorkspaceMembership(db, row.workspaceId, person);
    const writes = seat
      ? isSpaceWriteRole(seat.role)
      : await ownsSpace(db, row.workspaceId, person);
    return writes ? "own" : "none";
  };

  /** The records this run landed. */
  const imported = new Set<string>();
  let created = 0;
  let updated = 0;
  let matched = 0;
  let failed = 0;

  for (let i = 0; i < contacts.length; i += BATCH_SIZE) {
    const batch = contacts.slice(i, i + BATCH_SIZE);

    for (const contact of batch) {
      try {
        // Use 'contact' profile when company/role are present (inherits person, adds those fields)
        const profileSlug =
          contact.company || contact.role ? "contact" : "person";

        const properties = {
          email: contact.email ?? null,
          company: contact.company ?? null,
          role: contact.role ?? null,
          linkedinConnectedOn: contact.connectedOn ?? null,
          sources: ["linkedin"],
          importedAt: new Date().toISOString(),
        };

        const placement = await placementFor(profileSlug);
        const result = await upsertSvc.upsert({
          whenIdentityBusy: "fail",
          matchGuard,
          profileSlug,
          title: contact.name,
          properties,
          source: "linkedin",
          externalId: contact.externalId,
          signals: extractSignalsFromProperties(properties, "linkedin"),
          workspaceId: placement.workspaceId,
          homeWorkspaceId: placement.homeWorkspaceId,
          userId,
          // A CSV bulk import is machine-authored: no AI agent reasoned about
          // these rows, and no operator hand-entered them — the worker
          // mechanically materializes a file the user handed over. 'human'
          // would over-claim (the user uploaded a file, they did not author
          // each contact); 'ai_agent' would be a lie (no agent involved).
          // createdByUserId still attributes the owning user.
          provenance: { createdByKind: "system", createdByUserId: userId },
          batchId,
        });

        imported.add(result.entity.id);
        if (result.action === "created") created++;
        else if (result.action === "updated") updated++;
        else matched++;
      } catch (err) {
        // The job fails and is retried; the contacts already in are matched.
        if (err instanceof IdentityLockBusyError) throw err;
        logger.warn(
          { err, contactName: contact.name, contactId: contact.externalId },
          "Failed to import LinkedIn contact"
        );
        failed++;
      }
    }

    logger.info(
      {
        created,
        updated,
        matched,
        failed,
        processed: i + batch.length,
        total: contacts.length,
      },
      "Batch complete"
    );
  }

  logger.info(
    {
      source: "linkedin_archive",
      status: failed === contacts.length ? "failed" : "completed",
      durationMs: Date.now() - startedAt,
      workspaceId,
      created,
      updated,
      matched,
      failed,
      total: contacts.length,
    },
    "Import run telemetry"
  );

  // The run's end: its links are synced as of now, and the fact that says so
  // (activity, rules on a sync, webhooks). Keyed on the job, so a job delivered
  // again is one run.
  await commitOwedWrite(async (tx) => {
    await tx
      .update(entityExternalLinks)
      .set({ lastSyncedAt: new Date() })
      .where(
        and(
          eq(entityExternalLinks.provider, "linkedin"),
          eq(
            entityExternalLinks.nangoConnectionId,
            DIRECT_IMPORT_CONNECTION_ID
          ),
          inArray(entityExternalLinks.entityId, [...imported])
        )
      );
    const owed = await oweEvent(tx, {
      subjectType: "connector_sync",
      action: "complete",
      subjectId: job.id,
      userId,
      workspaceId,
      data: {
        provider: "linkedin",
        workspaceId,
        entitiesCreated: created,
        entitiesUpdated: updated,
        entitiesMatched: matched,
        failed,
        syncStatus: failed === contacts.length ? "error" : "success",
      },
      source: "system",
      dedupeKey: `connector_sync.complete:linkedin:${job.id}`,
      delivery: "full",
    });
    return { result: undefined, owed: [owed] };
  });
}
