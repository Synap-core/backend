/**
 * A RUN STARTS AT THE STEP ITS RECORD HAS REACHED (founder's practice round,
 * 25 Dec 2026). A run was always born at its first step. "Bill a client" on
 * three invoices sent weeks ago therefore asked the owner to approve sending
 * each of them again: six approvals for two payments.
 *
 * Now a run born on a record whose status stands later on its process starts
 * there: a sent invoice at Awaiting payment, an overdue one at Chase. The steps
 * before are behind it: their gate is not asked, their checks and declared
 * outputs are not owed, and the run says so.
 *
 * THE HEART OF IT: only a status a PERSON vouches for counts
 * ({@link readPersonsStatus}). An agent moves a record between open statuses
 * without asking, so a status it set itself would let it mark an invoice sent
 * and skip the approval of sending it. Unknown reads as no.
 *
 * What it never does:
 *  - start a FINISHED record further on: `subjectMoveHold` answers those;
 *  - pass a gate the status does not speak for: a status reached by a step's
 *    approved work starts AT that step when the next one is gated.
 *
 * A READ, asked BEFORE the run is born: its doors (`createFocusSession`, the
 * run funnel, `followPlaybook` for a bind on facts) then write the run once,
 * already at its step, so nothing of a step behind is started or asked.
 */
import {
  db,
  entities,
  lifecycleTransitionOutbox,
  proposals,
  users,
  and,
  asc,
  desc,
  drizzleSql,
  eq,
  resolveStatusMoveTarget,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { createLogger } from "@synap-core/core";
import {
  findLifecycleOption,
  isTerminalLifecycleCategory,
  type TransitionBase,
} from "@synap-core/types/lifecycle";
import {
  resolveObjectNoun,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import {
  readSubjectLifecycle,
  resolveStageGate,
  subjectStatusOwner,
  type ExpectedOutput,
  type PlaybookStage,
  type SessionCriterion,
} from "@synap/playbooks";
import { readSubjectProfile } from "@synap/jobs/utils/subject-profile.js";
import { UNNAMED_AI_WRITE } from "../entities/entity-fact.js";
import { normalizeExpectedLabel } from "./expected-label.js";
import { declaredStageOutputs } from "./stage-outputs-approved.js";

const logger = createLogger({ module: "focus-sessions/fitting-start" });

/** The migration that began the log of status moves (`lifecycle_transition_outbox`). */
const LOG_MIGRATION = "0324_lifecycle_transition_outbox.sql";
const CREATED = "entity.create.completed";

/**
 * Where a run of these stages stands when its record holds `status`, and the
 * steps behind it; null when that is the first step, or no step's. PURE.
 *
 * `behind` leaves out a step that is itself an end of the record (Paid stands
 * before Chase in the list, and an overdue invoice has not been paid).
 */
export function fittingStage(
  stages: readonly PlaybookStage[],
  status: string,
  isEnd: (status: string) => boolean
): { stage: PlaybookStage; behind: PlaybookStage[] } | null {
  const owner = subjectStatusOwner(stages, status);
  if (!owner) return null;
  const at = (key: string) => stages.findIndex((s) => s?.key === key);
  // Reached by the owner's approved work: the run stands at the next step,
  // unless a gate opens that one. The status does not say it was passed.
  const next = at(owner.standsAt);
  const index = resolveStageGate(stages[next]) ? at(owner.ownerKey) : next;
  if (index <= 0) return null;
  return {
    stage: stages[index]!,
    behind: stages
      .slice(0, index)
      .filter((s) => !(s?.subjectStatus && isEnd(s.subjectStatus.trim()))),
  };
}

/**
 * Since when the record holds `status` on a PERSON's word, or null: an agent,
 * an app or the system set it, or nobody can tell.
 *  - its last logged move, when it is the one that set it: made by a person,
 *    or applied on a person's approval;
 *  - a kind's record never moved: a person created it with this status
 *    ({@link createdByPerson}). A role (a lead) has no such row of its own:
 *    only a logged move speaks for it.
 */
export async function readPersonsStatus(target: {
  entityId: string;
  facetId: string | null;
  status: string;
}): Promise<Date | null> {
  const t = lifecycleTransitionOutbox.transition;
  const [last] = await db
    .select({ transition: t })
    .from(lifecycleTransitionOutbox)
    .where(
      and(
        // The subject index's own expression (0374).
        drizzleSql`coalesce(${t} ->> 'subjectId', ${t} ->> 'entityId') = ${target.entityId}`,
        target.facetId
          ? drizzleSql`${t} ->> 'facetId' = ${target.facetId}`
          : drizzleSql`${t} ->> 'facetId' is null`
      )
    )
    .orderBy(desc(lifecycleTransitionOutbox.createdAt))
    .limit(1);
  if (last) {
    const move = last.transition as Partial<TransitionBase>;
    if (move.to !== target.status || !move.occurredAt) return null;
    // An app's key acts for a person, but the move is the app's own.
    const byPerson =
      move.actorKind === "human" && (move.actorClass ?? "human") === "human";
    return byPerson || move.approvedBy ? new Date(move.occurredAt) : null;
  }
  return target.facetId
    ? null
    : createdByPerson(target.entityId, target.status);
}

/** Two rows of one write: an older agent create left an unnamed one beside its own. */
const SAME_WRITE_MS = 5_000;

/**
 * When a person created the record with `status`, by hand or by approving it;
 * else null. Each row of the event log carries the record as it was written:
 * the creation must say this status, and no later row another one.
 *
 * Only the creation counts, never a later edit: the status can change with no
 * row (a lifecycle declared later fills it from a field an agent wrote), and
 * the next row, a person's rename, would then carry it as if it were theirs.
 *
 * `created_by_kind` does not say it: `human` is also written for an app's key
 * and for an AI key that names no agent. A write the pod let through for a key
 * by itself leaves an automatic receipt (`proposal_id`, never approved by a
 * person), which tells it from a person's own hand; an import a person approved
 * is theirs. KNOWN GAP: the receipt is written on a best effort (if its insert
 * fails, the write stands without one), so a create with an unnamed AI key from
 * before {@link UNNAMED_AI_WRITE} that left none reads as the person's; kept,
 * or the invoices of weeks ago would all go back to the first step.
 *
 * Only a row born after the log of moves began ({@link LOG_MIGRATION}): before
 * it, a status moved with nothing to say so.
 */
async function createdByPerson(
  entityId: string,
  status: string
): Promise<Date | null> {
  const [row] = await db
    .select({ at: entities.createdAt })
    .from(entities)
    .where(eq(entities.id, entityId))
    .limit(1);
  if (!row?.at) return null;
  const began = await db.execute(
    drizzleSql`select 1 from _migrations where filename = ${LOG_MIGRATION} and applied_at <= ${row.at.toISOString()}::timestamptz limit 1`
  );
  const logged = Array.isArray(began)
    ? began
    : ((began as { rows?: unknown[] }).rows ?? []);
  if (logged.length === 0) return null;

  const writes = await readEvents(
    {
      // The birth's own row may be stamped a moment before the record's.
      since: new Date(row.at.getTime() - 60_000),
      types: [CREATED, "entity.update.completed"],
    },
    (ev) =>
      db
        .select({
          at: ev.c.timestamp,
          type: ev.c.type,
          status: drizzleSql<string | null>`${ev.c.data} ->> 'status'`,
          isAgent: ev.c.isAgent,
          agentUserId: ev.c.agentUserId,
          appId: ev.c.appId,
          source: ev.c.source,
          proposalId: ev.c.proposalId,
          unnamedAi: drizzleSql<
            string | null
          >`${ev.c.data} ->> ${UNNAMED_AI_WRITE}::text`,
          approvedBy: users.id,
        })
        .from(ev.from)
        .leftJoin(
          proposals,
          and(
            eq(proposals.id, ev.c.proposalId),
            eq(proposals.status, "approved")
          )
        )
        .leftJoin(
          users,
          and(eq(users.id, proposals.reviewedBy), eq(users.userType, "human"))
        )
        .where(and(ev.where, eq(ev.c.subjectId, entityId)))
        .orderBy(asc(ev.c.timestamp))
  );
  if (writes[0]?.type !== CREATED) return null;
  const said = writes.filter((w) => w.status !== null);
  let set: (typeof writes)[number] | undefined;
  for (let i = said.length - 1; i >= 0 && said[i]!.status === status; i--)
    set = said[i];
  if (!set) return null;
  const setAt = set.at.getTime();
  const byPerson = (w: (typeof writes)[number]) =>
    !!w.approvedBy ||
    (!w.proposalId &&
      !w.isAgent &&
      !w.agentUserId &&
      !w.appId &&
      !w.unnamedAi &&
      w.source !== "system" &&
      w.source !== "intelligence");
  return writes
    .filter((w) => Math.abs(w.at.getTime() - setAt) <= SAME_WRITE_MS)
    .every(byPerson)
    ? set.at
    : null;
}

/** What a run that started further on says, for its agent and its person. PURE. */
export function fittingStartSentence(input: {
  stage: string;
  kind: string | null;
  statusLabel: string;
  since: Date;
  behind: readonly string[];
}): string {
  const what = `this ${(resolveObjectNoun(input.kind) || "record").toLowerCase()}`;
  const day = input.since.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return `Started at "${input.stage}": ${what} was already ${input.statusLabel} (a person recorded it on ${day}). The steps before it are not asked again (${input.behind.join(", ")}); their checks and outputs are not owed.`;
}

/** Where a run is born, and what lies behind it. */
export interface FittingStart {
  stageKey: string;
  /** The record's status, which stands: there is none to write. */
  now: string;
  /** For the reply, the kickoff and the person. */
  say: string;
  /** The checks of the steps behind are not owed. PURE. */
  criteria(list: readonly SessionCriterion[]): SessionCriterion[];
  /**
   * What only the steps behind declare is not owed, nor asked: left out of a
   * run being born. An output a later step declares too stays. PURE.
   */
  outputs(list: readonly ExpectedOutput[]): ExpectedOutput[];
}

/**
 * The step a run of `playbook` about this record is born at, when that is not
 * its first. Null: the first step, as every run. Never throws: what could not
 * be read is a start at the first step.
 */
export async function readFittingStart(input: {
  playbook: { stages: unknown; subjectProfile: unknown };
  subjectEntityId: string | null | undefined;
  workspaceId: string | null | undefined;
}): Promise<FittingStart | null> {
  const { subjectEntityId } = input;
  const workspaceId = input.workspaceId ?? null;
  const stages = (
    Array.isArray(input.playbook.stages) ? input.playbook.stages : []
  ) as PlaybookStage[];
  if (!subjectEntityId || stages.length < 2) return null;
  try {
    const { profileSlug, statusProperty } = readSubjectLifecycle(
      input.playbook.subjectProfile
    );
    const isRole = profileSlug
      ? (await readSubjectProfile(profileSlug, workspaceId)).profileKind ===
        "role"
      : false;
    const subject = await resolveStatusMoveTarget(db, {
      entityId: subjectEntityId,
      ...(isRole ? { role: profileSlug } : {}),
      workspaceId,
    });
    if (!subject.ok || !subject.target.current) return null;
    const { lifecycle, current, facetId } = subject.target;
    // Another field is not the record's ladder (NOT_THE_LIFECYCLE).
    if (statusProperty && lifecycle.propertySlug !== statusProperty)
      return null;
    const isEnd = (status: string) =>
      isTerminalLifecycleCategory(
        findLifecycleOption(lifecycle, status)?.category
      );
    if (isEnd(current)) return null;
    const fit = fittingStage(stages, current, isEnd);
    if (!fit) return null;
    const since = await readPersonsStatus({
      entityId: subjectEntityId,
      facetId,
      status: current,
    });
    if (!since) return null;

    const behind = new Set(fit.behind.map((s) => s.key));
    const madeBy = (keys: (key: string) => boolean) =>
      new Set(
        stages
          .filter((s) => keys(s.key))
          .flatMap((s) => declaredStageOutputs(stages, s.key))
          .map((o) => normalizeExpectedLabel(o.label))
      );
    const madeBehind = madeBy((key) => behind.has(key));
    const madeAhead = madeBy((key) => !behind.has(key));
    return {
      stageKey: fit.stage.key,
      now: current,
      say: fittingStartSentence({
        stage: fit.stage.name ?? fit.stage.key,
        kind: profileSlug,
        statusLabel:
          findLifecycleOption(lifecycle, current)?.label?.trim() ||
          resolveStatusLabel(current),
        since,
        behind: fit.behind.map((s) => s.name ?? s.key),
      }),
      criteria: (list) =>
        list.map((c) =>
          c.stageKey && behind.has(c.stageKey) ? { ...c, required: false } : c
        ),
      outputs: (list) =>
        list.filter((o) => {
          const label = normalizeExpectedLabel(o.label);
          return !madeBehind.has(label) || madeAhead.has(label);
        }),
    };
  } catch (err) {
    logger.warn(
      { err, subjectEntityId },
      "the fitting start could not be read: the run starts at its first step"
    );
    return null;
  }
}
