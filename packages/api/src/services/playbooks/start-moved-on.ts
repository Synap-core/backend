/**
 * HAS THE RECORD MOVED ON since a rule asked to start a playbook on it?
 *
 * A propose-mode start files a `playbook/run` request a person may approve
 * weeks later. The rule asked because of where the record was; this reads
 * where it is now. ONE answer, read by the approval (`executors/playbook.ts`:
 * starts nothing for such a record) and by the reaction that withdraws the
 * request by itself (`retire-moot-effect.ts`).
 *
 * "Moved on", per start:
 *   - a start on a status (`enters_status`, `count`): the record is no longer
 *     in that status ({@link leftWorkerStatus}, the run gate's own check);
 *   - `created`: the playbook has no work left on the record where it stands
 *     (`workLeft`, the session binding's rule), read off the role when the
 *     start is on a role;
 *   - several rules asked for the same start (`alsoAskedBy`): every one of
 *     them has;
 *   - any other start (a schedule on one fixed thing, a link) and a rule that
 *     is not a playbook's start: never.
 *
 * Never judged: a run a person or an agent asked for (no rule filed it), and a
 * rule a person ran by hand (its run names a person and no event).
 */
import {
  and,
  automationRuns,
  automations,
  db,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  getDb,
  inArray,
  isNull,
  playbooks,
  profiles,
  proposals,
  UNDECIDED_PROPOSAL_STATUSES,
  type PlaybookRunWorkerSpec,
} from "@synap/database";
import { entityKindSlugs } from "@synap/jobs/utils/entity-kinds.js";
import { readPlaybookWorkLeft } from "@synap/jobs/utils/playbook-work-left.js";
import { workerSpecOfFlow } from "@synap/jobs/utils/worker-backlog-release.js";
import { isLikelyUUID, readRunSubjectIds } from "@synap-core/types/proposals";
import {
  isCreatedActivatorKey,
  workerStatuses,
} from "@synap-core/types/workers";
import { readPlaybookProcess } from "../../schemas/playbook-process.js";

type WorkerStart = Pick<
  PlaybookRunWorkerSpec,
  "key" | "size" | "profileSlug" | "status"
>;

/** A record a request no longer concerns, and why. */
export interface MovedOnSubject {
  subjectId: string;
  why: "left_status" | "no_work_left";
}

/** The request's fields the check reads. */
export interface RunRequestRow {
  workspaceId: string | null;
  /** The rule's owner: whose sight the status is read with, as in the run gate. */
  createdBy: string | null;
  data: unknown;
}

/**
 * Which of these things are no longer in the start's status. Where the status
 * lives decides what is read: a DECLARED lifecycle's status column (the
 * board's own read), else the playbook's `statusProperty` on the thing's
 * properties: a kind with no declared lifecycle has a NULL column, and
 * reading it skipped every fire. No property to read ⇒ none has left.
 */
export async function leftWorkerStatus(
  worker: WorkerStart,
  at: {
    subjectIds: readonly string[];
    userId: string;
    /** Null: a run in no space, as the run gate may have. */
    workspaceId: string | null;
  },
  process: { statusProperty: string | null }
): Promise<Set<string>> {
  const statuses = workerStatuses(worker.status);
  const ids = [...new Set(at.subjectIds)];
  if (statuses.length === 0 || ids.length === 0) return new Set();
  const { readSubjectProfile } = await import("./playbook-activators.js");
  const { lifecycleProperty } = await readSubjectProfile(
    worker.profileSlug,
    at.workspaceId
  );
  const statusProperty = process.statusProperty ?? lifecycleProperty;
  let still: string[];
  if (!lifecycleProperty || statusProperty !== lifecycleProperty) {
    if (!statusProperty) return new Set();
    const things = await (
      await getDb()
    )
      .select({
        id: entities.id,
        value: drizzleSql<
          string | null
        >`${entities.properties}->>${statusProperty}`,
      })
      .from(entities)
      .where(inArray(entities.id, ids));
    still = things
      .filter((t) => t.value && statuses.includes(t.value))
      .map((t) => t.id);
  } else {
    // Loaded only here: it pulls the entity routers' module graph.
    const { listThingsInStatus } =
      await import("../lifecycle/status-groups.js");
    const set = await listThingsInStatus({
      profileSlug: worker.profileSlug,
      status: worker.status,
      userId: at.userId,
      workspaceId: at.workspaceId,
      // One row per thing, or per role row of it: room for more than one.
      limit: ids.length * 4,
      onlyIds: ids,
      // "Is THIS subject still in the status?" is a by-id question: a demo
      // subject of a demo-scoped rule must not read as gone (M9).
      byId: true,
    });
    still = set.items.map((i) => i.id);
  }
  return new Set(ids.filter((id) => !still.includes(id)));
}

/**
 * Which of these things the playbook has no work left on where each stands:
 * its own status, or the role's for a start on a role (`readPlaybookWorkLeft`,
 * the rule the `created` start fires by).
 */
async function withNoWorkLeft(
  playbookId: unknown,
  profileSlug: string,
  workspaceId: string,
  ids: readonly string[]
): Promise<Set<string>> {
  const hasWorkAt = await readPlaybookWorkLeft(
    typeof playbookId === "string" ? playbookId : undefined,
    workspaceId
  );
  if (!hasWorkAt) return new Set();
  const { readSubjectProfile } = await import("./playbook-activators.js");
  const { profileKind } = await readSubjectProfile(profileSlug, workspaceId);
  const rows =
    profileKind === "role"
      ? await db
          .select({ id: entityFacets.entityId, status: entityFacets.status })
          .from(entityFacets)
          .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
          .where(
            and(
              inArray(entityFacets.entityId, [...ids]),
              eq(profiles.slug, profileSlug),
              isNull(entityFacets.deletedAt)
            )
          )
      : await db
          .select({ id: entities.id, status: entities.status })
          .from(entities)
          .where(
            and(inArray(entities.id, [...ids]), isNull(entities.deletedAt))
          );
  // A thing that holds the role twice is left while either has work.
  const open = new Set(
    rows.filter((r) => hasWorkAt(r.status)).map((r) => r.id)
  );
  return new Set(rows.map((r) => r.id).filter((id) => !open.has(id)));
}

/**
 * The start a rule asked with: stored on the request, else (a request filed
 * before that) the rule's own node. Null = not a playbook's start, or a
 * person ran the rule by hand.
 */
async function startOf(
  raw: Record<string, unknown>
): Promise<WorkerStart | null> {
  if (typeof raw.automationRunId === "string") {
    const [run] = await db
      .select({
        by: automationRuns.triggeredBy,
        eventId: automationRuns.triggerEventId,
      })
      .from(automationRuns)
      .where(eq(automationRuns.id, raw.automationRunId))
      .limit(1);
    // An event's run may name the person who made the change: only a run with
    // no event and a person's name was started by hand.
    if (
      run?.by &&
      !run.eventId &&
      run.by !== "system" &&
      run.by !== "automation"
    )
      return null;
  }
  const stored = raw.worker as WorkerStart | undefined;
  if (stored && typeof stored.key === "string") return stored;
  if (typeof raw.automationId !== "string") return null;
  const [rule] = await db
    .select({ flowDefinition: automations.flowDefinition })
    .from(automations)
    .where(eq(automations.id, raw.automationId))
    .limit(1);
  return rule ? workerSpecOfFlow(rule.flowDefinition) : null;
}

async function statusPropertyOf(playbookId: unknown): Promise<string | null> {
  if (typeof playbookId !== "string" || !isLikelyUUID(playbookId)) return null;
  const [playbook] = await db
    .select({ subjectProfile: playbooks.subjectProfile })
    .from(playbooks)
    .where(eq(playbooks.id, playbookId))
    .limit(1);
  return readPlaybookProcess(playbook?.subjectProfile).statusProperty;
}

/** The records of this request that moved on since it was filed. */
export async function subjectsMovedOn(
  request: RunRequestRow
): Promise<MovedOnSubject[]> {
  const raw = (request.data ?? {}) as Record<string, unknown>;
  const inner = (raw.data ?? {}) as Record<string, unknown>;
  const { workspaceId, createdBy } = request;
  const ids = readRunSubjectIds(inner);
  if (raw.source !== "automation" || !workspaceId || !createdBy) return [];
  if (ids.length === 0) return [];
  const at = { workspaceId, createdBy, playbookId: inner.playbookId };
  let gone = await movedOnFor(raw, ids, at);
  const also = Array.isArray(raw.alsoAskedBy) ? raw.alsoAskedBy : [];
  for (const asker of also as Array<Record<string, unknown>>) {
    const id = asker.subjectId;
    if (typeof id !== "string" || !gone.some((g) => g.subjectId === id))
      continue;
    if ((await movedOnFor(asker, [id], at)).length === 0)
      gone = gone.filter((g) => g.subjectId !== id);
  }
  return gone;
}

/** Of these records, the ones the start of ONE rule no longer concerns. */
async function movedOnFor(
  asker: Record<string, unknown>,
  ids: readonly string[],
  at: { workspaceId: string; createdBy: string; playbookId: unknown }
): Promise<MovedOnSubject[]> {
  const { workspaceId, createdBy } = at;
  const start = await startOf(asker);
  if (!start) return [];
  const as = (why: MovedOnSubject["why"], gone: Set<string>) =>
    ids.filter((id) => gone.has(id)).map((subjectId) => ({ subjectId, why }));
  if (isCreatedActivatorKey(start.key))
    return as(
      "no_work_left",
      await withNoWorkLeft(at.playbookId, start.profileSlug, workspaceId, ids)
    );
  // `count` runs over a set, but its request names the one record that fired
  // it, and approving starts on that record.
  if (start.size !== "per_thing" && !start.key.startsWith("count:")) return [];
  return as(
    "left_status",
    await leftWorkerStatus(
      start,
      { subjectIds: ids, userId: createdBy, workspaceId },
      { statusProperty: await statusPropertyOf(at.playbookId) }
    )
  );
}

/**
 * The undecided requests about this record, for a move on one of these kinds
 * or roles. It runs on EVERY record's move, so it goes from the playbooks that
 * work on that kind to THEIR requests, which a rule files under the playbook's
 * id: `idx_proposals_target` (target_type, target_id) serves it, and another
 * playbook's requests, waiting or not, are never read. A request that named
 * its playbook by name only is not found here; its approval still judges it.
 */
export function requestsAboutQuery(entityId: string, kinds: readonly string[]) {
  const inner = drizzleSql`${proposals.data} -> 'data'`;
  return db
    .select({
      id: proposals.id,
      workspaceId: proposals.workspaceId,
      createdBy: proposals.createdBy,
      seen: drizzleSql<string>`md5(${proposals.data}::text)`,
      data: drizzleSql<unknown>`jsonb_build_object(
        'source', ${proposals.data} -> 'source',
        'automationId', ${proposals.data} -> 'automationId',
        'automationRunId', ${proposals.data} -> 'automationRunId',
        'worker', ${proposals.data} -> 'worker',
        'alsoAskedBy', ${proposals.data} -> 'alsoAskedBy',
        'data', jsonb_build_object(
          'playbookId', ${inner} -> 'playbookId',
          'subjectId', ${inner} -> 'subjectId',
          'subjectIds', ${inner} -> 'subjectIds'))`,
    })
    .from(playbooks)
    .innerJoin(
      proposals,
      and(
        eq(proposals.targetType, "playbook"),
        drizzleSql`${proposals.targetId} = ${playbooks.id}::text`
      )
    )
    .where(
      and(
        inArray(
          drizzleSql<string>`${playbooks.subjectProfile} ->> 'profileSlug'`,
          [...kinds]
        ),
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        eq(proposals.proposalType, "run"),
        drizzleSql`${proposals.data} ->> 'source' = 'automation'`,
        drizzleSql`(${inner} ->> 'subjectId' = ${entityId}
          OR coalesce(${inner} -> 'subjectIds', '[]'::jsonb) @> jsonb_build_array(${entityId}::text))`
      )
    );
}

/**
 * The undecided requests about this record that concern none of their records
 * any more, read when its kind's status moves, or its `role`'s. `seen` is the
 * request as judged, re-checked in the write that ends it: one a record joined
 * meanwhile is kept.
 */
export async function runRequestsMovedOn(moved: {
  entityId: string;
  role: string | null;
}): Promise<Array<{ id: string; seen: string }>> {
  let kinds = moved.role ? [moved.role] : [];
  if (!moved.role) {
    const [entity] = await db
      .select({ type: entities.type, profileId: entities.profileId })
      .from(entities)
      .where(eq(entities.id, moved.entityId))
      .limit(1);
    if (entity) kinds = await entityKindSlugs(db, entity);
  }
  if (kinds.length === 0) return [];
  const waiting = await requestsAboutQuery(moved.entityId, kinds);
  const out: Array<{ id: string; seen: string }> = [];
  for (const row of waiting) {
    const asked = readRunSubjectIds(
      (row.data as { data?: Record<string, unknown> }).data
    );
    const gone = await subjectsMovedOn(row);
    if (asked.length > 0 && gone.length === asked.length)
      out.push({ id: row.id, seen: row.seen });
  }
  return out;
}

/** A title short enough to keep the sentence one line. */
const short = (title: string, max: number) =>
  title.length > max ? `${title.slice(0, max - 1).trimEnd()}…` : title;

/**
 * Why nothing, or not everything, was started: one sentence for `readerId`. A
 * record is named only when THEY may read it (`recordReadableWhere`, the
 * request gate's own floor); the others are counted, never named.
 */
export async function movedOnSentence(
  gone: readonly MovedOnSubject[],
  asked: number,
  readerId: string
): Promise<string> {
  // Lazy: the run door imports this module and needs none of the gate.
  const { recordReadableWhere } = await import("../proposals/record-gate.js");
  const rows = await db
    .select({ id: entities.id, title: entities.title })
    .from(entities)
    .where(
      and(
        inArray(
          entities.id,
          gone.map((g) => g.subjectId)
        ),
        recordReadableWhere(readerId)
      )
    );
  const names = gone
    .map((g) => rows.find((r) => r.id === g.subjectId)?.title)
    .filter((n): n is string => !!n)
    .slice(0, 2);
  if (asked === 1) {
    const it = names[0] ? `"${short(names[0], 60)}"` : "This record";
    return gone[0]?.why === "no_work_left"
      ? `This playbook has nothing left to do on ${names[0] ? it : "this record"}, so nothing was started.`
      : `${it} has moved to another status since this was asked, so nothing was started.`;
  }
  if (gone.length === asked)
    return `All ${asked} records have moved on since this was asked, so nothing was started.`;
  const rest = gone.length - names.length;
  const who = names.length
    ? `: ${names.map((n) => short(n, 30)).join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`
    : "";
  return gone.length === 1
    ? `1 record was left out because it has moved on since this was asked${who}.`
    : `${gone.length} records were left out because they have moved on since this was asked${who}.`;
}
