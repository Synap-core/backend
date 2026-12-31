/**
 * BIND ON FACTS — load the facts, run the ladder (`resolve-binding-rung.ts`),
 * and apply its decision through the ONE follow door (`follow-playbook.ts`).
 *
 * Two callers, both AI doors (founder decision d02, 2026-11-05):
 *   - the START (`create-session.ts`), once the session row exists;
 *   - ONE late re-resolve (`update-session.ts`), the first time a subject or a
 *     goal (`trackId`) arrives on a session that still follows nothing.
 *
 * Going through `followPlaybook` keeps every rule of a follow: criteria and
 * deliverables MERGE (nothing is overwritten), no stage is seeded mid-flight
 * (a bind at the start is a birth: it enters the first stage),
 * the definition is pinned on a run row. Extra floors here, because nobody
 * asked for this bind:
 *   - every required param is answered from the facts, or the server offers
 *     the playbook instead (the rule: `answerParamsFromFacts` in the ladder);
 *   - a playbook that GRANTS capabilities is not bound for the caller (the
 *     follow would file a widening proposal the agent never asked for); the
 *     reply says it fits and how to follow it;
 *   - a session that released a playbook (`unfollowedAt`) or already follows
 *     one is never bound again by the server;
 *   - a session started with `templateId: null` (`parentPlaybookDeclinedAt`)
 *     never inherits its parent's playbook, at the start or later.
 *
 * Every server bind is recorded on `metadata.boundBy` ({rung, reason,
 * playbookId, phase, at}), every offer on `metadata.bindOffered` ({rung,
 * reason, playbookIds, needs?, phase, at}, so an operator can read why a
 * session is unbound), and either is said back in ONE reply line
 * (`bindingLine`). A later bind does not clear an earlier offer: it is what
 * the server said then, and the later `boundBy.at` supersedes it.
 */
import { readFittingStart } from "./fitting-start.js";
import {
  db,
  entities,
  focusSessions,
  playbooks,
  profiles,
  eq,
  and,
  drizzleSql,
  firstStageKey,
  getParentSessionId,
  resolveStatusMoveTarget,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  getLinksFor,
  resolveGrantedCapabilities,
} from "../links/links-service.js";
import { mergeSessionMetadata } from "./session-metadata.js";
import { UNFOLLOWED_AT_METADATA_KEY } from "./follow-playbook.js";
import { RUN_PARAMS_METADATA_KEY } from "../playbooks/playbook-lifecycle.js";
import { PARENT_PLAYBOOK_DECLINED_AT_METADATA_KEY } from "./follow-markers.js";
import {
  bindingLine,
  resolveBindingRung,
  type BindingDecision,
  type BindingPlaybook,
  type BindingRung,
  type BindingSituation,
} from "./resolve-binding-rung.js";
import { subjectFilterVerdicts } from "../playbooks/subject-filter.js";

const logger = createLogger({ module: "bind-on-facts" });

/** Why the server bound this session, on `focus_sessions.metadata`. */
export const BOUND_BY_METADATA_KEY = "boundBy";
/** Why the server offered instead of binding, on `focus_sessions.metadata`. */
export const BIND_OFFERED_METADATA_KEY = "bindOffered";
/** Stamped once when the late re-resolve ran (d02: once per session). */
export const BIND_RECHECKED_AT_METADATA_KEY = "bindRecheckedAt";

export interface BoundBy {
  rung: BindingRung;
  reason: string;
  playbookId: string;
  phase: "start" | "update";
  at: string;
}

export interface BindOffered {
  rung: BindingRung;
  reason: string;
  playbookIds: string[];
  /** Required params no fact answered (an offer of ONE playbook). */
  needs?: string[];
  phase: "start" | "update";
  at: string;
}

export interface BindOnFactsResult {
  decision: BindingDecision["kind"] | "not_bound";
  /** The ONE reply line; absent when there is nothing to say. */
  line?: string;
  boundBy?: BoundBy;
}

export interface BindOnFactsInput {
  sessionId: string;
  userId: string;
  agentUserId?: string;
  phase: "start" | "update";
  title: string | null;
  workspaceId: string | null;
  subjectEntityId: string | null;
  parentSessionId: string | null;
}

/** The facts the ladder reads, loaded through the owner floor. */
export async function loadBindingFacts(input: {
  userId: string;
  workspaceId: string | null;
  title: string | null;
  subjectEntityId: string | null;
  parentSessionId: string | null;
}): Promise<{ situation: BindingSituation; pool: BindingPlaybook[] }> {
  // The pool the follow door can see (`userVisibleWhere`, its own floor), so
  // a decision is always one the door can apply. Active only: a draft never
  // binds.
  const pool = (await db
    .select({
      id: playbooks.id,
      name: playbooks.name,
      status: playbooks.status,
      scope: playbooks.scope,
      workspaceId: playbooks.workspaceId,
      subjectProfile: playbooks.subjectProfile,
      inputStrategy: playbooks.inputStrategy,
      stages: playbooks.stages,
      params: playbooks.params,
    })
    .from(playbooks)
    .where(
      and(
        scopedDb(AccessContext.from({ userId: input.userId })).predicate(
          playbooks
        ),
        eq(playbooks.status, "active")
      )
    )) as BindingPlaybook[];

  // The subject was floored by the door that set it (`isOutputRefVisible`).
  let subject: BindingSituation["subject"] = null;
  if (input.subjectEntityId && isUuid(input.subjectEntityId)) {
    const [row] = await db
      .select({
        kind: profiles.slug,
        title: entities.title,
        preview: entities.preview,
        properties: entities.properties,
      })
      .from(entities)
      .leftJoin(profiles, eq(profiles.id, entities.profileId))
      .where(eq(entities.id, input.subjectEntityId))
      .limit(1);
    if (row) {
      const at = await resolveStatusMoveTarget(db, {
        entityId: input.subjectEntityId,
        workspaceId: input.workspaceId,
      });
      subject = {
        id: input.subjectEntityId.toLowerCase(),
        kind: row.kind ?? null,
        title: row.title ?? null,
        preview: row.preview ?? null,
        properties: (row.properties as Record<string, unknown> | null) ?? {},
        filterVerdicts: await subjectFilterVerdicts({
          recordId: input.subjectEntityId,
          userId: input.userId,
          // Only its own kind's playbooks can bind it by subject.
          playbooks: pool.filter((p) => {
            const sp = p.subjectProfile as {
              filter?: unknown;
              profileSlug?: unknown;
            } | null;
            return sp?.filter != null && sp.profileSlug === row.kind;
          }),
        }),
        path: at.ok
          ? { current: at.target.current, options: at.target.lifecycle.options }
          : null,
      };
    }
  }

  let parent: BindingSituation["parent"] = null;
  if (input.parentSessionId && isUuid(input.parentSessionId)) {
    const [row] = await db
      .select({
        id: focusSessions.id,
        playbookId: focusSessions.playbookId,
        currentStage: focusSessions.currentStage,
        // Only the stored answers, never the whole metadata bag.
        params: drizzleSql<unknown>`${focusSessions.metadata} -> ${RUN_PARAMS_METADATA_KEY}::text`,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, input.parentSessionId),
          eq(focusSessions.userId, input.userId)
        )
      )
      .limit(1);
    if (row) {
      const stored = row.params;
      parent = {
        id: row.id,
        playbookId: row.playbookId,
        currentStage: row.currentStage,
        params:
          stored && typeof stored === "object" && !Array.isArray(stored)
            ? (stored as Record<string, unknown>)
            : null,
      };
    }
  }

  // The session's own space: the session space ladder placed it from the
  // same chain (playbook, subject, parent, project home, focus) and only where
  // the actor may work (W3). Binding reads that placement; it keeps no ladder
  // of its own.
  return {
    situation: {
      title: input.title,
      workspaceId: input.workspaceId,
      subject,
      parent,
    },
    pool,
  };
}

async function grantsCapabilities(
  userId: string,
  playbookId: string
): Promise<number> {
  const edges = await getLinksFor(userId, "playbook", playbookId);
  const granted = await resolveGrantedCapabilities(edges, {
    linkType: "grants",
    fromType: "playbook",
  });
  return granted.length;
}

/** The ONE writer of this file's binding stamps (`boundBy`, `bindOffered`). */
async function stampBinding(
  sessionId: string,
  patch: Record<string, unknown>
): Promise<void> {
  await db
    .update(focusSessions)
    .set({ metadata: mergeSessionMetadata(patch) })
    .where(eq(focusSessions.id, sessionId));
}

/** Record a bind the caller named (rung 1) — the start door did the bind. */
export async function stampBoundBy(
  sessionId: string,
  boundBy: BoundBy
): Promise<void> {
  await stampBinding(sessionId, { [BOUND_BY_METADATA_KEY]: boundBy });
}

/**
 * Resolve and apply. Never throws: binding is a courtesy of the door, and a
 * failure is said back (`not_bound`), never read as "nothing fits".
 */
export async function bindOnFacts(
  input: BindOnFactsInput
): Promise<BindOnFactsResult> {
  const { situation, pool } = await loadBindingFacts(input);
  const decision = resolveBindingRung(situation, pool);
  if (decision.kind === "none") return { decision: "none" };
  if (decision.kind === "offer") {
    const bindOffered: BindOffered = {
      rung: decision.rung,
      reason: decision.reason,
      playbookIds: decision.candidates.map((c) => c.id),
      ...(decision.needs ? { needs: decision.needs } : {}),
      phase: input.phase,
      at: new Date().toISOString(),
    };
    await stampBinding(input.sessionId, {
      [BIND_OFFERED_METADATA_KEY]: bindOffered,
    });
    // Ids and param names only: no title, no param value.
    logger.info(
      {
        sessionId: input.sessionId,
        rung: bindOffered.rung,
        playbookIds: bindOffered.playbookIds,
        needs: bindOffered.needs,
        phase: input.phase,
      },
      "a fact named a playbook the server offers instead of binding"
    );
    return {
      decision: "offer",
      line: bindingLine({
        kind: "offer",
        reason: decision.reason,
        candidates: decision.candidates,
        ...(decision.needs ? { needs: decision.needs } : {}),
      }),
    };
  }

  const notBound = (reason: string): BindOnFactsResult => ({
    decision: "not_bound",
    line: bindingLine({
      kind: "not_bound",
      playbookId: decision.playbookId,
      playbookName: decision.playbookName,
      reason,
    }),
  });

  const grants = await grantsCapabilities(input.userId, decision.playbookId);
  if (grants > 0) {
    return notBound(
      `${decision.reason}, but it grants ${grants} capabilit${grants === 1 ? "y" : "ies"}, a widening you review by following it yourself`
    );
  }

  // A bind at the START is a birth: the session enters the playbook's first
  // stage, as one born on it does. A late bind joins work mid-flight and
  // names no stage.
  const bound = pool.find((p) => p.id === decision.playbookId);
  // Its record may already be further on than the first stage.
  const fitting =
    input.phase === "start" && bound
      ? await readFittingStart({
          playbook: bound,
          subjectEntityId: input.subjectEntityId,
          workspaceId: input.workspaceId,
        })
      : null;
  const birthStage =
    input.phase === "start"
      ? (fitting?.stageKey ?? firstStageKey(bound?.stages))
      : null;
  const { followPlaybook } = await import("./follow-playbook.js");
  const followed = await followPlaybook({
    sessionId: input.sessionId,
    userId: input.userId,
    agentUserId: input.agentUserId,
    followPlaybookId: decision.playbookId,
    ...(birthStage ? { followStageKey: birthStage } : {}),
    ...(fitting ? { fitting } : {}),
    ...(decision.params ? { params: decision.params } : {}),
  });
  if (followed.status !== "ok") {
    const why =
      followed.status === "not_found"
        ? "the session was not found"
        : followed.reason;
    logger.info(
      { sessionId: input.sessionId, playbookId: decision.playbookId, why },
      "a fact named a playbook the follow door did not attach"
    );
    return notBound(why);
  }

  const boundBy: BoundBy = {
    rung: decision.rung,
    reason: decision.reason,
    playbookId: decision.playbookId,
    phase: input.phase,
    at: new Date().toISOString(),
  };
  await stampBoundBy(input.sessionId, boundBy);
  return {
    decision: "bind",
    boundBy,
    line: [
      bindingLine({
        kind: "bound",
        playbookId: decision.playbookId,
        playbookName: decision.playbookName,
        reason: decision.reason,
      }),
      ...(fitting ? [fitting.say] : []),
    ].join(" "),
  };
}

/**
 * The late re-resolve (d02): ONCE per session, the first time a subject or a
 * goal arrives on a session that follows nothing and never released one. The
 * claim is atomic (only the call that flips the key runs it), so two
 * concurrent updates never both bind.
 */
export async function rebindOnFirstFact(input: {
  session: {
    id: string;
    playbookId: string | null;
    origin?: string | null;
    title: string | null;
    workspaceId: string | null;
    subjectEntityId: string | null;
    metadata: unknown;
  };
  userId: string;
  agentUserId?: string;
}): Promise<BindOnFactsResult | undefined> {
  const { session } = input;
  if (session.playbookId || session.origin === "playbook") return undefined;
  const meta = (session.metadata ?? {}) as Record<string, unknown>;
  if (meta[UNFOLLOWED_AT_METADATA_KEY] !== undefined) return undefined;
  if (meta[BIND_RECHECKED_AT_METADATA_KEY] !== undefined) return undefined;

  const won = await db
    .update(focusSessions)
    .set({
      metadata: mergeSessionMetadata({
        [BIND_RECHECKED_AT_METADATA_KEY]: new Date().toISOString(),
      }),
    })
    .where(
      and(
        eq(focusSessions.id, session.id),
        eq(focusSessions.userId, input.userId),
        drizzleSql`${focusSessions.playbookId} IS NULL`,
        drizzleSql`NOT (coalesce(${focusSessions.metadata}, '{}'::jsonb) ? ${BIND_RECHECKED_AT_METADATA_KEY})`,
        drizzleSql`NOT (coalesce(${focusSessions.metadata}, '{}'::jsonb) ? ${UNFOLLOWED_AT_METADATA_KEY})`
      )
    )
    .returning({ id: focusSessions.id });
  if (won.length === 0) return undefined;

  try {
    return await bindOnFacts({
      sessionId: session.id,
      userId: input.userId,
      agentUserId: input.agentUserId,
      phase: "update",
      title: session.title,
      workspaceId: session.workspaceId,
      subjectEntityId: session.subjectEntityId,
      // The `spawned_from` edge, read-only: a lane's parent may follow a
      // playbook (rung 3). Never a close path (`session-detour-pop.test.ts`).
      // A start that said `templateId: null` declined it (finding 42e4af30).
      parentSessionId:
        meta[PARENT_PLAYBOOK_DECLINED_AT_METADATA_KEY] !== undefined
          ? null
          : await getParentSessionId(session.id),
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id },
      "late playbook re-resolve failed — the session stays unbound"
    );
    return {
      decision: "not_bound",
      line: "No playbook bound: the pod could not read the facts to decide.",
    };
  }
}
