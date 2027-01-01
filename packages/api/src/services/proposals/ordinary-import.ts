/**
 * WHICH IMPORT the person may approve with a tap inside a trusted app (founder,
 * 31 Dec 2026): a request `entity/import.graph` that only creates records and
 * links from them. Read only by `ordinaryApprovalVerdict`
 * (`ordinary-approval.ts`), which asks everything else (trust, grant, space,
 * presence, undo, authority). DEFAULT DENY, in two halves:
 *
 *   {@link isOrdinaryImportShape}  the request, pure: known keys only
 *   {@link isOrdinaryImport}       its kinds, its links and its records, as
 *                                  they are NOW
 *
 * WHAT APPROVING AN IMPORT DOES (the composite branch of `apply-approval.ts`):
 * each op runs in turn, and what surrounds them is applied too (a file, a
 * channel's binding, a project). So that it adds records and changes nothing
 * that was already there:
 *   - every field must be one the kind has, spelled as the kind spells it (an
 *     import never extends a kind);
 *   - a link writes the matching field of its SOURCE record: the source must
 *     be a record this import creates;
 *   - a project shows its records to its members: an import that would be
 *     filed into one keeps the pod's page. So does a link of a type that
 *     shares (`EXPOSURE_RELATION_TYPES`), whatever it points at: the pod reads
 *     the type as sharing, and the relation writer refuses it by type
 *     (`rejectExposureEdge`), an ordinary record at its end included;
 *   - an import filed as a deliverable of its session is a decision on that
 *     session too: it keeps the pod's page;
 *   - every record it creates is looked up first, and one that may already be
 *     there leaves the choice to the pod's page ({@link hasATwin}).
 * The records created and their links are recorded by the approval, and the
 * pod's undo removes exactly those. The session it came from lists what it
 * made, and an import run of the pod's own reaches its last step
 * (`run-commit.ts`), as after any approval.
 *
 * A file or folder import (its review has steps to tick) keeps the pod's page
 * by `proposalPageOnlyReason`, asked by the verdict.
 */

import {
  entities,
  extractIdentitySignals,
  getDb,
  getRequestGrant,
  inArray,
  ProfileResolutionService,
  proposalProjectExplicitOnly,
  resolveProjectPlacement,
} from "@synap/database";
import { permits } from "@synap/governance-policy/grants";
import { createLogger } from "@synap-core/core";
import { normaliseDependencyRelation } from "@synap-core/types/connections";
import { isUuid } from "@synap-core/types/property-render";
import { PRIMARY_REF } from "@synap-core/types/proposals";
import { grantDeniedKey } from "../../utils/grant-write-check.js";
import { EXPOSURE_RELATION_TYPES } from "../../utils/project-scope.js";
import { GOVERNANCE_DECISION_KEY } from "../../utils/proposal-governance-decision.js";
import { listEffectiveRelationTypes } from "../../utils/relation-types.js";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";
import { findDuplicateCandidates } from "../duplicates/find-duplicate-candidates.js";
import { resolveVisibleRelationEndpoints } from "../links/relation-writer.js";
import { mayWriteStoredRow } from "../../utils/stored-row-write.js";
import { completeKnowledgeProposalProperties } from "./complete-knowledge-proposal.js";
import {
  homesStayIn,
  isPlainCreateOp,
  ORDINARY_COMPOSITE_MAX_OPS,
} from "./ordinary-create-op.js";

const logger = createLogger({ module: "ordinary-import" });

/** The one import door of this lane. */
export const ORDINARY_IMPORT_DOOR = "entity/import.graph" as const;

/** The proposal fields read here. */
export interface ImportProposalRow {
  id: string;
  workspaceId: string | null;
  targetType: string;
  proposalType: string;
  data: unknown;
  sessionId: string | null;
  projectId?: string | null;
}

export function isImportDoor(p: {
  targetType: string;
  proposalType: string;
}): boolean {
  return `${p.targetType}/${p.proposalType}` === ORDINARY_IMPORT_DOOR;
}

/**
 * What the graph door writes around its operations (`submitCaptureGraph`).
 * NOT here, so the page: a file or its documents (`sourceFile`,
 * `sourceDocumentIds`), a project, a sync to keep (`connectionSync`), choices
 * already made (`dispositions`), part of it applied (`materialized`), a twin
 * found (`duplicateCheck`), the deliverable it is (`expectedLabel`,
 * `expectedKey`).
 */
const IMPORT_KEYS: ReadonlySet<string> = new Set([
  "operations",
  "source",
  "graphSource",
  // Only when empty, and only in this space (below).
  "bindings",
  "homes",
  "idempotencyKey",
  "proposalProvenance",
  "requiredLinks",
  "projectPlacement",
  "summary",
  "correlationId",
  "requestedEventId",
  "sessionSource",
  "sessionBoundBy",
  "reasoning",
  GOVERNANCE_DECISION_KEY,
]);

const LINK_OP_KEYS: ReadonlySet<string> = new Set([
  "op",
  "type",
  "sourceRef",
  "targetRef",
]);

type Bag = Record<string, unknown>;
const asBag = (v: unknown): Bag | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : null;

interface PlainImport {
  creates: Bag[];
  links: Array<{ type: string; target: string | null }>;
}

/**
 * The import read as plain creates and links, or null when anything in it is
 * something else. A link's `target` is the id of a record that was already
 * there, or null for one created here. Pure.
 */
function readPlainImport(p: ImportProposalRow): PlainImport | null {
  const data = asBag(p.data);
  if (!isImportDoor(p) || !data) return null;
  if (!Object.keys(data).every((k) => IMPORT_KEYS.has(k))) return null;
  if (
    data.bindings !== undefined &&
    !(Array.isArray(data.bindings) && data.bindings.length === 0)
  )
    return null;
  if (data.homes !== undefined && !homesStayIn(data.homes, p.workspaceId))
    return null;
  const raw = data.operations;
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > ORDINARY_COMPOSITE_MAX_OPS
  )
    return null;
  const ops = raw.map(asBag);

  // The names a link may give a record created here (`registerEntityRef`).
  const made = new Map<string, number>();
  const creates: Bag[] = [];
  for (const [i, op] of ops.entries()) {
    if (!op) return null;
    if (op.op !== "create_entity") continue;
    if (!isPlainCreateOp(op, p.workspaceId)) return null;
    if (typeof op.profileSlug !== "string" || op.profileSlug === "")
      return null;
    if (op.properties !== undefined && !asBag(op.properties)) return null;
    if (op.ref !== undefined) {
      // A name that reads as a place in the list or as a record's id could
      // name another record than the one shown.
      if (
        typeof op.ref !== "string" ||
        op.ref === "" ||
        op.ref.startsWith("$") ||
        isUuid(op.ref) ||
        made.has(op.ref)
      )
        return null;
      made.set(op.ref, i);
    }
    if (creates.length === 0) made.set(PRIMARY_REF, i);
    made.set(`$op${i}`, i);
    creates.push(op);
  }

  const links: PlainImport["links"] = [];
  for (const op of ops) {
    if (op!.op === "create_entity") continue;
    const { type, sourceRef, targetRef } = op!;
    if (
      op!.op !== "create_relation" ||
      !Object.keys(op!).every((k) => LINK_OP_KEYS.has(k)) ||
      typeof type !== "string" ||
      typeof sourceRef !== "string" ||
      typeof targetRef !== "string"
    )
      return null;
    // A link that shows a record to others, or that makes work wait.
    if (
      (EXPOSURE_RELATION_TYPES as readonly string[]).includes(type) ||
      normaliseDependencyRelation(type, sourceRef, targetRef) !== null
    )
      return null;
    if (!made.has(sourceRef)) return null;
    if (made.has(targetRef)) links.push({ type, target: null });
    else if (isUuid(targetRef)) links.push({ type, target: targetRef });
    else return null;
  }
  return creates.length > 0 ? { creates, links } : null;
}

/** Is this request, by itself, only new records and links from them? Pure. */
export function isOrdinaryImportShape(p: ImportProposalRow): boolean {
  return readPlainImport(p) !== null;
}

/** Every record id a field's value holds. */
function idsIn(value: unknown): string[] {
  if (typeof value === "string") return isUuid(value) ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(idsIn);
  const bag = asBag(value);
  return bag ? Object.values(bag).flatMap(idsIn) : [];
}

/**
 * Is there already a record a create of this import would stop on? The question
 * the create door asks when an approval replays it (`entities.create`,
 * `ask_reviewer`), with its arguments: records only, never a near-twin (that
 * stops no approval). A lookup that failed counts as one.
 */
async function hasATwin(
  db: Awaited<ReturnType<typeof getDb>>,
  userId: string,
  op: Bag,
  properties: Bag | undefined
): Promise<boolean> {
  const profileSlug = op.profileSlug as string;
  const { check, identity } = await findDuplicateCandidates(db, {
    subject: "entity",
    userId,
    profileSlug,
    title: typeof op.title === "string" ? op.title : null,
    signals: extractIdentitySignals(properties ?? {}, { kind: profileSlug }),
    properties: properties ?? null,
    recordScope: ownerPrivateVisibleWhere(
      entities.workspaceId,
      entities.userId,
      userId
    ),
    pending: { creates: [], truncated: false },
    nearTwins: false,
  });
  return identity?.match === "strong" || check.status !== "clear";
}

/**
 * Does this import, as the pod stands now, only add records of this space and
 * links from them? Anything unread, missing or thrown answers no.
 */
export async function isOrdinaryImport(
  p: ImportProposalRow,
  userId: string
): Promise<boolean> {
  try {
    return await importMayLandOnATap(p, userId);
  } catch (err) {
    logger.warn(
      { err, proposalId: p.id },
      "ordinary import: could not check it, the pod's page decides"
    );
    return false;
  }
}

async function importMayLandOnATap(
  p: ImportProposalRow,
  userId: string
): Promise<boolean> {
  const workspaceId = p.workspaceId;
  const plain = readPlainImport(p);
  const grant = getRequestGrant();
  if (!workspaceId || !plain || !grant) return false;
  if (!(await mayWriteStoredRow(userId, { workspaceId }))) return false;
  const db = await getDb();

  // Filed into a project, its members would see the records.
  const filed = await resolveProjectPlacement(db, {
    userId,
    explicitProjectId: p.projectId ?? null,
    sessionId: p.sessionId,
    explicitOnly: proposalProjectExplicitOnly(p.data),
  });
  if (filed.projectId) return false;

  // Each kind, as the approval resolves it: a kind of thing (not a role) whose
  // records live in this space, and only the fields it has.
  const resolver = new ProfileResolutionService(db);
  const landing: Array<{ op: Bag; properties: Bag | undefined }> = [];
  const targets = new Set(
    plain.links.flatMap((l) => (l.target ? [l.target] : []))
  );
  for (const slug of new Set(
    plain.creates.map((op) => op.profileSlug as string)
  )) {
    const kind = await resolver.resolveProfile(slug, userId, workspaceId);
    if (
      !kind ||
      kind.slug !== slug ||
      kind.profileKind !== "kind" ||
      kind.entityScope !== "workspace" ||
      (kind.workspaceId !== null && kind.workspaceId !== workspaceId)
    )
      return false;
    const fields = new Map(
      (await resolver.getEffectiveProperties(kind.id, workspaceId)).map((f) => [
        f.slug,
        f.valueType as string,
      ])
    );
    for (const op of plain.creates.filter((o) => o.profileSlug === slug)) {
      const properties = completeKnowledgeProposalProperties({
        profileSlug: slug,
        properties: asBag(op.properties) ?? undefined,
        title: op.title,
        description: op.description,
        content: op.content,
      });
      landing.push({ op, properties });
      for (const [key, value] of Object.entries(properties ?? {})) {
        const type = fields.get(key);
        if (type === undefined || type === "secret") return false;
        for (const id of idsIn(value)) targets.add(id);
      }
    }
    // The app's own reach there: a record it may not add stops the import
    // half-way.
    const denied = await grantDeniedKey(
      {
        subjectType: "entity",
        action: "create",
        workspaceId,
        data: { profileSlug: slug },
      },
      grant
    );
    if (denied) return false;
  }

  if (plain.links.length > 0) {
    const known = new Set(
      (await listEffectiveRelationTypes(db, workspaceId)).map((t) => t.slug)
    );
    if (!plain.links.every((l) => known.has(l.type))) return false;
    const denied = await grantDeniedKey(
      { subjectType: "relation", action: "create", workspaceId },
      grant
    );
    if (denied) return false;
    // A link is made only between records the app may read: one it may not is
    // left out, and the person would get less than they were shown.
    for (const op of plain.creates) {
      const readable = grant.scopes.some((scope) =>
        permits(scope, {
          subject: "entity",
          qualifier: op.profileSlug as string,
          action: "read",
          workspaceId,
          entityId: null,
          projectIds: null,
        })
      );
      if (!readable) return false;
    }
  }

  // A record that was already there: live, within the app's own sight, in this space or in none, and the
  // person's to write.
  if (targets.size > 0) {
    // Throws for one out of sight, as the link's own door does.
    await resolveVisibleRelationEndpoints(db, userId, [...targets]);
    const rows = await db
      .select({
        id: entities.id,
        workspaceId: entities.workspaceId,
        ownerId: entities.userId,
        deletedAt: entities.deletedAt,
      })
      .from(entities)
      .where(inArray(entities.id, [...targets]));
    if (rows.length !== targets.size) return false;
    for (const row of rows) {
      if (
        row.deletedAt !== null ||
        (row.workspaceId !== null && row.workspaceId !== workspaceId) ||
        !(await mayWriteStoredRow(userId, row))
      )
        return false;
    }
  }

  // Last, and before anything is written: every record it creates.
  for (const { op, properties } of landing) {
    if (await hasATwin(db, userId, op, properties)) return false;
  }
  return true;
}
