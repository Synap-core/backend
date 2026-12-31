/**
 * Does a playbook fit a record in the STATE it is in? THE rule for every place
 * that offers a playbook for a record.
 *
 * Why: the offers looked at the record's kind only, so a paid invoice came
 * back with "Bill a client" and a ready start; an agent took it, and the run
 * proposed to move the invoice back to draft (25 Dec 2026).
 *
 * The rule reads what is declared, never words:
 *   - a FINISHED record (its lifecycle category is terminal) is offered only
 *     the playbook that names that very status as its moment;
 *   - a playbook that names its moment (an activator's `status`) fits then;
 *   - one whose stages carry the record's status fits while the record is in
 *     them or before them, never past them;
 *   - one that names no status fits any open record.
 * A state that cannot be read is no offer.
 */
import { createLogger } from "@synap-core/core";
import { TERMINAL_LIFECYCLE_CATEGORIES } from "@synap-core/types/lifecycle";
import {
  and,
  db,
  inArray,
  isNull,
  loadFacetRowsBatch,
  ProfileResolutionService,
} from "@synap/database";
import { entities, profiles, type Playbook } from "@synap/database/schema";
import {
  stageForSubjectStatus,
  stageOnApproved,
  stagesMapSubjectStatus,
} from "@synap/playbooks";
import { AccessContext, scopedDb } from "../../access/index.js";
import { readPlaybookProcess } from "../../schemas/playbook-process.js";
import { spacesWithinRequestGrant } from "../../utils/grant-spaces.js";
import { listMemberWorkspaces } from "../../utils/workspace-membership.js";

const logger = createLogger({ module: "playbooks/record-state" });

const TERMINAL: ReadonlySet<string> = new Set(TERMINAL_LIFECYCLE_CATEGORIES);

/** What a record is, as one kind or role, and where it stands as that. */
export interface RecordFace {
  id: string;
  /** The kind or role. */
  slug: string;
  properties: Record<string, unknown>;
  status: string | null;
  /** The status's category as stored, when the record carries one. */
  category: string | null;
  /** The kind's or role's lifecycle options, in order; absent = it has none. */
  options?: ReadonlyArray<{ key: string; category?: string | null }>;
}

type StatePlaybook = Pick<Playbook, "subjectProfile" | "stages">;

/**
 * How well a playbook fits a record's state: 3 its declared moment, 2 its
 * stages carry the record on from here, 1 it names no status, 0 not now. PURE.
 */
export function playbookFitsState(
  playbook: StatePlaybook,
  face: Pick<RecordFace, "status" | "category" | "options">
): 0 | 1 | 2 | 3 {
  const { status, options } = face;
  const moments = readPlaybookProcess(
    playbook.subjectProfile
  ).activators.flatMap((a) => a.status ?? []);
  if (status !== null && moments.includes(status)) return 3;

  const at = (options ?? []).findIndex((o) => o.key === status);
  const category = (at >= 0 ? options![at]!.category : null) ?? face.category;
  if (category !== null && TERMINAL.has(category)) return 0;
  // A status its lifecycle does not know: nothing says what it means.
  if (status !== null && options && at < 0) return 0;

  const stages: unknown[] = Array.isArray(playbook.stages)
    ? playbook.stages
    : [];
  if (stagesMapSubjectStatus(stages)) {
    if (status !== null && stageForSubjectStatus(stages, status) !== null)
      return 2;
    // Its stages move a status this record does not show us.
    if (!options) return 0;
    const carried = options.map((o) =>
      stages.some(
        (s) =>
          (s as { subjectStatus?: unknown } | null)?.subjectStatus === o.key ||
          stageOnApproved(s) === o.key
      )
    );
    // Not past its last stage: not started yet, or in a status between two of
    // them that no stage carries (a sent invoice, on its way to paid).
    return status === null || carried.lastIndexOf(true) > at ? 2 : 0;
  }
  // It names its moment, and this is not it.
  return moments.length > 0 ? 0 : 1;
}

/** The kind or role a playbook is made for; `null` = made for none. */
export function madeFor(playbook: Pick<Playbook, "subjectProfile">) {
  const slug = (playbook.subjectProfile as { profileSlug?: unknown } | null)
    ?.profileSlug;
  return typeof slug === "string" ? slug : null;
}

/**
 * Each record as every kind and role it is, with where it stands as that.
 * Under the caller's own floor: a record they may not see is not there.
 * THROWS on a failed read.
 */
export async function readRecordFaces(
  userId: string,
  ids: readonly string[]
): Promise<RecordFace[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: entities.id,
      slug: entities.type,
      properties: entities.properties,
      status: entities.status,
      category: entities.statusCategory,
    })
    .from(entities)
    .where(
      and(
        inArray(entities.id, [...ids]),
        isNull(entities.deletedAt),
        scopedDb(AccessContext.agent({ userId })).predicate(entities)
      )
    );
  if (rows.length === 0) return [];
  const facets = await loadFacetRowsBatch(
    db,
    rows.map((r) => r.id),
    {
      userId,
      allowedWorkspaceIds: spacesWithinRequestGrant(
        (await listMemberWorkspaces(userId)).map((w) => w.id)
      ),
    }
  );
  const faces: RecordFace[] = rows.flatMap((row) => [
    { ...row, properties: (row.properties ?? {}) as Record<string, unknown> },
    ...(facets.get(row.id) ?? []).map((f) => ({
      id: row.id,
      slug: f.slug,
      properties: f.properties,
      status: f.status,
      category: null,
    })),
  ]);
  const kinds = await db
    .select({ id: profiles.id, slug: profiles.slug })
    .from(profiles)
    .where(inArray(profiles.slug, [...new Set(faces.map((f) => f.slug))]));
  const lifecycles = await new ProfileResolutionService(
    db
  ).getEffectiveLifecycles(kinds.map((k) => k.id));
  return faces.map((face) => {
    const lifecycle = kinds
      .filter((k) => k.slug === face.slug)
      .map((k) => lifecycles.get(k.id))
      .find((l) => l !== undefined);
    if (!lifecycle) return face;
    const value = face.properties[lifecycle.propertySlug];
    return {
      ...face,
      status: typeof value === "string" && value ? value : face.status,
      options: lifecycle.options,
    };
  });
}

/**
 * The playbooks of `offered` that must NOT be offered for this record: made
 * for a kind or role it is, but not in the state it is in. A playbook made for
 * something else is not judged here. A record, or a state, that cannot be read
 * takes every playbook made for some kind with it.
 */
export async function unfitForRecord(p: {
  userId: string;
  entityId: string;
  offered: ReadonlyArray<StatePlaybook & { id: string }>;
}): Promise<Set<string>> {
  const made = p.offered.filter((o) => madeFor(o) !== null);
  if (made.length === 0) return new Set();
  let faces: RecordFace[];
  try {
    faces = await readRecordFaces(p.userId, [p.entityId]);
  } catch (err) {
    logger.warn(
      { err, entityId: p.entityId },
      "a record's state NOT read: no playbook is offered"
    );
    faces = [];
  }
  return new Set(
    made
      .filter((o) => {
        if (faces.length === 0) return true;
        const as = faces.filter((f) => f.slug === madeFor(o));
        return as.length > 0 && !as.some((f) => playbookFitsState(o, f) > 0);
      })
      .map((o) => o.id)
  );
}
