/**
 * listSessionOutputs — the ONE door for "what did this session produce?".
 *
 * A session's outputs live in THREE unjoined ledgers, none of which knows about
 * the others:
 *
 *   1. `links` — `session --produced--> entity` edges (7 writers: materializer,
 *      capture, entities/create, apply-approval, executors/entity,
 *      executors/playbook, hub rest/runs). ENTITIES ONLY.
 *   2. `artifacts` — rows with `sessionId` set (kind view|cell|document|entity|
 *      url), carrying lifecycle `state` and `originKind` provenance.
 *   3. `focus_sessions.expected_outputs` — the DECLARED deliverables, stamped
 *      `done` by the one door `satisfy-expected-output.ts`.
 *
 * Until now they were joined only by a kind-string GUESS in the frontend
 * (`SessionTileContent.tsx`), which cannot tell "the document we declared" from
 * "a document". This service joins them by REF ID first — an artifact's `refId`
 * and a produced edge's `toId` are the same coordinate, and an expected
 * output's `satisfiedByProposalId` resolves through the proposal's `targetId`
 * to that same coordinate — then honours an explicit DECLARED-LABEL claim
 * (`artifacts.props.expectedLabel`, written by the human attach door), and only
 * falls back to kind matching for an expected output with no lineage at all.
 *
 * The join itself (`joinSessionOutputs`) is PURE so the precedence rule is
 * testable without a database; everything around it is fetching.
 */

import {
  type db,
  focusSessions,
  artifacts as artifactsTable,
  links,
  proposals,
  entities,
  documents,
  views,
  automations,
  playbooks,
  projectTracks,
  projects,
  workspaces,
  sessionEvaluations,
  and,
  eq,
  inArray,
  isNull,
  drizzleSql,
  not,
  exists,
  uuidFromTextSql,
  personalRequestVisibleWhere,
  or,
} from "@synap/database";
import {
  normalizeObjectKind,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { effectiveSlotAsk } from "@synap-core/types/ask";
import type { NeedsYouBlocks } from "@synap-core/types/needs-you";
import { isTerminalSessionStatus } from "@synap-core/types/focus-sessions";
import {
  isDecidedByAnswer,
  projectSessionOutcomes,
  type SessionInput,
  type SessionOutcome,
} from "@synap-core/types/units";
import { readCriteria, type ExpectedOutput } from "@synap/playbooks";
import { createLogger } from "@synap-core/core";
import { deriveSlotKeys } from "./slot-keys.js";
import { normalizeExpectedLabel } from "./expected-label.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { readByAll, type ReadableKind } from "../../utils/read-by-all.js";
import {
  resolveEntityProfileRefs,
  type EntityProfileRef,
} from "../profiles/entity-profile-refs.js";
import { isUuid } from "@synap-core/types/property-render";

/**
 * One thing a session produced. `id` is the STABLE join coordinate
 * (`<kind>:<refId>`), not a row id — two ledgers describing the same object
 * collapse onto one entry, and the frontend can key on it across refetches.
 */
export interface SessionOutput {
  /** `<kind>:<refId>` — stable across ledgers and refetches. */
  id: string;
  /** Normalized object kind (`document`, `entity`, `view`, `cell`, `url`, …). */
  kind: string;
  /**
   * The UNDERLYING object's id — what navigation must use. NOT the artifact
   * row id: `SessionRoomGroundCell.tsx` opens an artifact by row id today and
   * lands on nothing.
   */
  refId: string;
  title: string;
  icon?: string;
  /**
   * An `entity` output's KIND (profile slug + display name + icon), so a card
   * says "Decision" rather than "Entity". Absent for non-entities and for an
   * entity the title read did not find.
   */
  entityProfile?: EntityProfileRef;
  /**
   * What a preview needs to draw it, read in the SAME title reads (no extra
   * query): the stored file's media type and the document that holds its
   * bytes. An `entity` output: its own document and its `mimeType` property;
   * a `document` output: itself, its `mime_type` and its `type` (an `html`
   * document is a page). Absent for kinds with no file (view, cell, url, …)
   * and for an object the read did not find.
   */
  media?: SessionOutputMedia;
  /** Artifact lifecycle, when an artifact row backs this output. */
  state?: "working" | "kept" | "swept";
  producedAt: Date;
  /** Derivable from artifact provenance or the satisfying proposal's actor. */
  producedBy?: "agent" | "human";
  /**
   * The declared deliverable this object satisfies, when one matched — the
   * WHOLE slot, never a subset.
   *
   * It was an enumerated subset until 2026-09-08, and the enumeration is what
   * made `delegatedTo`, `delegatedAt`, `returnedReason` and `returnedAt`
   * readable in `pendingExpected` and invisible the instant the deliverable
   * landed. A matched slot and an unmatched one must read identically; the only
   * way to guarantee that as the type grows is to carry the type, so this is
   * `ExpectedOutput` itself and the assignment spreads.
   */
  expected?: ExpectedOutput & {
    /**
     * The slot's stored KEY (`slot-keys.ts`), when it carries one — a slot
     * stored before keys existed has none until its next write stamps it.
     * Never derived here: a matched slot reads exactly like an unmatched one.
     */
    key?: string;
  };
  /** Which ledger(s) reported it — provenance for the join itself. */
  source: Array<"artifact" | "produced_edge" | "expected">;
}

/** See {@link SessionOutput.media}. */
export interface SessionOutputMedia {
  /** The stored media type (`image/png`, `text/html`…); null when none is recorded. */
  mimeType: string | null;
  /** The document holding the bytes or the body; null when there is none. */
  documentId: string | null;
  /** A `document` output's own type (`html`, `markdown`, `file`…). */
  documentType?: string;
}

/** A declared, undelivered slot; `blockedThing` on the outcomes read only. */
export type PendingExpected = ExpectedOutput & {
  /**
   * The thing this slot holds up (its `blocks.entityId`, else the session's
   * subject), named under the READER's entity floor, with its status now and
   * after: the need-you card's `blockedThing` (`withBlockedThings`). Stamped
   * by {@link listSessionOutputsWithOutcomes} only; absent when the slot
   * names no thing the reader may read.
   */
  blockedThing?: NeedsYouBlocks;
};

export interface SessionOutputsResult {
  outputs: SessionOutput[];
  /** Declared deliverables with no produced object behind them. */
  pendingExpected: PendingExpected[];
}

/**
 * The per-session read (`listSessionOutputs`) — the three-ledger join PLUS the
 * session's OUTCOMES / INPUTS / UNATTACHED, projected at read time by the ONE
 * pure rule (`projectSessionOutcomes`, `@synap-core/types/units`) over the
 * same slots, the session's criteria and its evaluation rows. ADDITIVE: every
 * field of {@link SessionOutputsResult} is unchanged.
 */
export interface SessionOutputsWithOutcomes extends SessionOutputsResult {
  /** What the session must yield; each carries its `evidence` (from `outputs`). */
  outcomes: SessionOutcome<SessionOutput>[];
  /** What it needs from the person; each points at the outcome it blocks. */
  inputs: SessionInput[];
  /** Produced outputs that serve no outcome. */
  unattached: SessionOutput[];
  /** Met / total over outcomes that were not retired. */
  outcomeCounts: { met: number; total: number };
}

/** The session facts the projection reads beyond the join. */
export interface OutcomeFacts {
  criteria: unknown;
  status: string | null;
  evaluations: ReadonlyArray<{
    criterionKey: string;
    verdict: "pass" | "fail" | "unmeasured";
    evaluatorKind: "evidence" | "capability" | "judge" | "human";
    createdAt: Date | string;
    attempt?: number;
  }>;
}

/**
 * Join result + session facts → the outcome read. Pure: the seam the door
 * calls, so the projection's inputs are the door's real values.
 */
export function attachSessionOutcomes(
  joined: SessionOutputsResult,
  expectedOutputs: unknown,
  facts: OutcomeFacts
): SessionOutputsWithOutcomes {
  const view = projectSessionOutcomes({
    expectedOutputs,
    criteria: readCriteria(facts.criteria),
    evaluations: facts.evaluations,
    produced: joined.outputs,
    sessionTerminal: facts.status
      ? isTerminalSessionStatus(facts.status)
      : false,
  });
  return {
    ...joined,
    outcomes: view.outcomes,
    inputs: view.inputs,
    unattached: view.unattached,
    outcomeCounts: view.counts,
  };
}

export interface ListSessionOutputsParams {
  db: typeof db;
  userId: string;
  sessionId: string;
  /** Honour the human-roster read branch (`sessionReadableWhere`). Default false. */
  roster?: boolean;
  /**
   * Everybody who will read what is made of this (a stored report). Default:
   * `userId` alone.
   */
  readers?: readonly string[];
}

/** Minimal artifact shape the join needs — narrows the select, not the table. */
export interface JoinArtifactRow {
  id: string;
  kind: string;
  refId: string | null;
  cellKey: string | null;
  title: string;
  originKind: "user" | "agent" | "deeplink" | "system";
  state: "working" | "kept" | "swept";
  createdAt: Date;
  /**
   * The declared-output LABEL this artifact was attached against, when its
   * producer named one (`artifacts.props.expectedLabel`). A claim about WHICH
   * slot — never a `done` stamp; only `satisfy-expected-output.ts` writes that.
   */
  expectedLabel?: string | null;
  /**
   * The same claim by slot KEY (`artifacts.props.expectedKey`, written beside
   * the label since A2). Preferred over the label when both are present.
   */
  expectedKey?: string | null;
}

/** Minimal produced-edge shape. */
export interface JoinProducedRow {
  toType: string;
  toId: string;
  createdAt: Date;
}

/** The satisfying proposal's coordinate, resolved for expected-output lineage. */
export interface JoinProposalRow {
  id: string;
  targetType: string;
  targetId: string;
  agentUserId: string | null;
}

export interface JoinSessionOutputsInput {
  artifacts: JoinArtifactRow[];
  produced: JoinProducedRow[];
  expectedOutputs: ExpectedOutput[];
  proposals: JoinProposalRow[];
  /** Live titles by `<kind>:<refId>`; absent ⇒ the artifact's own title stands. */
  titles: Map<string, string>;
  /** Entity kinds by `entity:<refId>`; absent ⇒ the output carries no kind. */
  entityProfiles?: Map<string, EntityProfileRef>;
  /** Preview facts by `<kind>:<refId>`; absent ⇒ the output carries none. */
  media?: Map<string, SessionOutputMedia>;
}

/**
 * A cell artifact has no backing object (`refId` null), so its own row id IS
 * its coordinate. Everything else joins on the referenced object.
 */
function artifactRefId(a: JoinArtifactRow): string {
  return a.refId ?? a.cellKey ?? a.id;
}

function coordinate(kind: string, refId: string): string {
  return `${normalizeObjectKind(kind)}:${refId}`;
}

/**
 * Join the three ledgers. Pure.
 *
 * Precedence, in order:
 *   1. ID JOIN — an artifact and a produced edge naming the same object are one
 *      output, sourced from both.
 *   2. PROPOSAL LINEAGE — an expected output's `satisfiedByProposalId` resolves
 *      through the proposal's `targetType:targetId` onto a produced coordinate.
 *      This is evidence, so it wins over any kind guess.
 *   2b. DECISION LINEAGE — a slot the person DECIDED by answering
 *      (`isDecidedByAnswer`, `@synap-core/types/units`) names the `decision`
 *      entity its answer filed (`decisionId`); that entity, produced in this
 *      session, is the slot's evidence. Only a decided slot: an ask still open
 *      on a decision (the decision-ask reactor stamps `decisionId` before any
 *      answer) stays pending, so its card is never hidden.
 *   3. DECLARED SLOT — an artifact recorded with `props.expectedKey` (A2, the
 *      slot's stable key — tried first) or `props.expectedLabel` names the
 *      slot its producer MEANT. A person attaching an existing object to a
 *      session has no proposal to leave lineage on, so without this a
 *      human-produced output could only ever land on the FIRST declared slot of
 *      its kind — wrong the moment two documents are declared. An explicit
 *      claim, so it outranks the kind guess; still evidence-free about
 *      completion, so it never stamps `done`.
 *   4. KIND FALLBACK — only for an expected output with NO proposal lineage,
 *      and only onto an output nothing else has claimed, and never onto one
 *      that claimed a different label or key (a guess may not overrule a claim).
 *
 * Whatever is left over is `pendingExpected`: declared, not delivered.
 */
export function joinSessionOutputs(
  input: JoinSessionOutputsInput
): SessionOutputsResult {
  const byId = new Map<string, SessionOutput>();
  /** Declared label → the coordinate whose artifact claimed it (first wins). */
  const byExpectedLabel = new Map<string, string>();
  /** Declared slot KEY → the coordinate whose artifact claimed it (first wins). */
  const byExpectedKey = new Map<string, string>();
  /** The reverse: coordinate → the label its artifact claimed. */
  const labelClaimOf = new Map<string, string>();
  /** The reverse: coordinate → the slot key its artifact claimed. */
  const keyClaimOf = new Map<string, string>();
  const profileOf = (id: string) => {
    const entityProfile = input.entityProfiles?.get(id);
    const media = input.media?.get(id);
    return {
      ...(entityProfile ? { entityProfile } : {}),
      ...(media ? { media } : {}),
    };
  };

  for (const a of input.artifacts) {
    const refId = artifactRefId(a);
    const id = coordinate(a.kind, refId);
    const claimedLabel = normalizeExpectedLabel(a.expectedLabel);
    if (claimedLabel && !byExpectedLabel.has(claimedLabel)) {
      byExpectedLabel.set(claimedLabel, id);
      labelClaimOf.set(id, claimedLabel);
    }
    if (a.expectedKey && !byExpectedKey.has(a.expectedKey)) {
      byExpectedKey.set(a.expectedKey, id);
      keyClaimOf.set(id, a.expectedKey);
    }
    const existing = byId.get(id);
    if (existing) {
      // Two artifact rows for one object: keep the earliest, widen nothing.
      if (a.createdAt < existing.producedAt) existing.producedAt = a.createdAt;
      continue;
    }
    byId.set(id, {
      id,
      kind: normalizeObjectKind(a.kind),
      refId,
      title: input.titles.get(id) ?? a.title,
      ...profileOf(id),
      state: a.state,
      producedAt: a.createdAt,
      ...(a.originKind === "agent"
        ? { producedBy: "agent" as const }
        : a.originKind === "user"
          ? { producedBy: "human" as const }
          : {}),
      source: ["artifact"],
    });
  }

  for (const p of input.produced) {
    const id = coordinate(p.toType, p.toId);
    const existing = byId.get(id);
    if (existing) {
      if (!existing.source.includes("produced_edge")) {
        existing.source.push("produced_edge");
      }
      if (p.createdAt < existing.producedAt) existing.producedAt = p.createdAt;
      continue;
    }
    byId.set(id, {
      id,
      kind: normalizeObjectKind(p.toType),
      refId: p.toId,
      title: input.titles.get(id) ?? p.toId,
      ...profileOf(id),
      producedAt: p.createdAt,
      source: ["produced_edge"],
    });
  }

  /**
   * Whether output `id` may sit on the slot (`label`, `key`): it claimed this
   * slot, or claimed none. An output that claimed a DIFFERENT slot is not up
   * for a guess — otherwise the first declared slot swallows it before its own
   * label is reached and the claim is inert. Labels compare trim + casefold.
   */
  const claimsThisSlot = (
    id: string,
    label: string,
    key: string | undefined
  ): boolean => {
    const ownLabel = normalizeExpectedLabel(label);
    return (
      (labelClaimOf.get(id) ?? ownLabel) === ownLabel &&
      (keyClaimOf.get(id) ?? key) === key
    );
  };

  const slotKeys = deriveSlotKeys(input.expectedOutputs);
  const declaredLabels = new Set(
    input.expectedOutputs.map((e) => normalizeExpectedLabel(e.label))
  );
  const declaredKeys = new Set(slotKeys);
  /** Whether output `id` carries a claim that names a slot declared here. */
  const claimsADeclaredSlot = (id: string): boolean => {
    const label = labelClaimOf.get(id);
    const key = keyClaimOf.get(id);
    return (
      (label !== undefined && declaredLabels.has(label)) ||
      (key !== undefined && declaredKeys.has(key))
    );
  };

  const proposalById = new Map(input.proposals.map((p) => [p.id, p]));
  const claimed = new Set<string>();
  const pendingExpected: ExpectedOutput[] = [];

  for (const [index, e] of input.expectedOutputs.entries()) {
    const slotKey = slotKeys[index] ?? undefined;
    // (2) Lineage first — an approved proposal names the object it produced.
    let target: SessionOutput | undefined;
    const proposal = e.satisfiedByProposalId
      ? proposalById.get(e.satisfiedByProposalId)
      : undefined;
    if (proposal) {
      const candidate = byId.get(
        coordinate(proposal.targetType, proposal.targetId)
      );
      // Lineage yields to the object's OWN claim on ANOTHER declared slot: an
      // approval filed without a claim was stamped onto the first slot of its
      // kind (a guess), and the producer's declared label is the evidence of
      // which deliverable it is (else two slots of a kind can swap).
      // A claim naming no declared slot (a since-reworded label) is stale and
      // does not outrank lineage.
      if (
        candidate &&
        !claimed.has(candidate.id) &&
        (claimsThisSlot(candidate.id, e.label, slotKey) ||
          !claimsADeclaredSlot(candidate.id))
      ) {
        target = candidate;
      }
    }
    // (2b) Decision lineage — the decision the person's answer filed.
    if (!target && !proposal && e.decisionId && isDecidedByAnswer(e)) {
      const candidate = byId.get(coordinate("entity", e.decisionId));
      if (candidate && !claimed.has(candidate.id)) target = candidate;
    }
    // (3) Declared slot — an explicit claim from the producer, by KEY first
    // and then by label. Allowed even when a proposal exists but did not
    // resolve: a named slot beats a guess.
    if (!target && slotKey) {
      const claimedId = byExpectedKey.get(slotKey);
      const candidate = claimedId ? byId.get(claimedId) : undefined;
      if (candidate && !claimed.has(candidate.id)) target = candidate;
    }
    if (!target) {
      const claimedId = byExpectedLabel.get(
        normalizeExpectedLabel(e.label) ?? ""
      );
      const candidate = claimedId ? byId.get(claimedId) : undefined;
      // A label claim yields to the same artifact's KEY claim on another slot.
      if (
        candidate &&
        !claimed.has(candidate.id) &&
        (keyClaimOf.get(candidate.id) ?? slotKey) === slotKey
      ) {
        target = candidate;
      }
    }
    // (4) Kind fallback — ONLY when there is no lineage to read.
    if (!target && !proposal) {
      const wanted = normalizeObjectKind(e.kind);
      target = [...byId.values()].find(
        (o) =>
          o.kind === wanted &&
          !claimed.has(o.id) &&
          // An output that claimed a DIFFERENT slot is not up for guessing.
          // Otherwise the first declared slot would swallow it before its own
          // label was ever reached, and the claim would be inert.
          claimsThisSlot(o.id, e.label, slotKey)
      );
    }
    if (!target) {
      // A decision slot stored without an ask reads as its derived confirm,
      // so every room card answers it Yes / No (`effectiveSlotAsk`).
      const ask = effectiveSlotAsk(e);
      pendingExpected.push(ask && !e.ask ? { ...e, ask } : e);
      continue;
    }
    claimed.add(target.id);
    // SPREAD, never re-list. The three targeted stampers (`stampSatisfied`,
    // `stampDelegated`, `stampReturned`) all spread the slot for the same
    // reason: an enumeration here is a second, blinder copy of the type that
    // silently drops whatever was added to it last.
    target.expected = { ...e };
    if (e.icon) target.icon = e.icon;
    if (!target.source.includes("expected")) target.source.push("expected");
    // A proposal filed by an agent is agent provenance the artifact ledger may
    // not have recorded (a produced edge carries no origin of its own).
    if (!target.producedBy && proposal) {
      target.producedBy = proposal.agentUserId ? "agent" : "human";
    }
  }

  const outputs = [...byId.values()].sort(
    (a, b) => a.producedAt.getTime() - b.producedAt.getTime()
  );
  return { outputs, pendingExpected };
}

/**
 * Fetch + join. Read floor: the session row is loaded through
 * `sessionReadableWhere` (owner, or a human roster member when the door passes
 * `roster`) — the SAME check `focusSessions.get` makes, and the row is needed
 * anyway for `expectedOutputs`, so a separate `ownsFocusSession` round-trip
 * would re-ask a question this query already answers. Returns `null` when the
 * session does not exist OR is not the caller's (indistinguishable on purpose).
 *
 * The join itself is `listOutputsForSessions` called with ONE session — the
 * project read (`projects.outputs`) calls the same function with many, so the
 * per-session door and the project door cannot join differently.
 */
export async function listSessionOutputs(
  params: ListSessionOutputsParams
): Promise<SessionOutputsResult | null> {
  const session = await loadReadableSession(params);
  if (!session) return null;
  return (await joinOne(params, session)).result;
}

/**
 * {@link listSessionOutputs} PLUS the session's outcomes / inputs /
 * unattached — the read the session room asks for (`focusSessions.outputs`).
 *
 * A separate door rather than a flag on the join: the continuation packet and
 * the closing report call the join and need none of this, and an extra
 * evaluations read there would let a failure they do not care about turn
 * their outputs section `unavailable`.
 */
export async function listSessionOutputsWithOutcomes(
  params: ListSessionOutputsParams
): Promise<SessionOutputsWithOutcomes | null> {
  const session = await loadReadableSession(params);
  if (!session) return null;
  // Evaluation rows by the session id: the row above is the floor (the same
  // contract `listOutputsForSessions` states for its ledgers).
  const [joined, evaluations] = await Promise.all([
    joinOne(params, session),
    params.db
      .select({
        criterionKey: sessionEvaluations.criterionKey,
        verdict: sessionEvaluations.verdict,
        evaluatorKind: sessionEvaluations.evaluatorKind,
        createdAt: sessionEvaluations.createdAt,
        attempt: sessionEvaluations.attempt,
      })
      .from(sessionEvaluations)
      .where(eq(sessionEvaluations.sessionId, session.id)),
  ]);
  // The thing each undelivered slot holds up, named once for all of them
  // (one entity read), under the reader's floor.
  const { withBlockedThings } = await import("./blocked-things.js");
  const pendingExpected = (
    await withBlockedThings(
      params.userId,
      joined.result.pendingExpected.map((e) => ({
        ...e,
        subjectEntityId: session.subjectEntityId,
      }))
    )
  ).map(({ subjectEntityId: _subject, ...e }) => e as PendingExpected);
  return attachSessionOutcomes(
    { ...joined.result, pendingExpected },
    joined.slots,
    {
      criteria: session.criteria,
      status: session.status,
      evaluations,
    }
  );
}

interface ReadableSession {
  id: string;
  userId: string;
  expectedOutputs: unknown;
  criteria: unknown;
  status: string | null;
  subjectEntityId: string | null;
}

async function loadReadableSession(
  params: ListSessionOutputsParams
): Promise<ReadableSession | null> {
  const { db: database, userId, sessionId, roster } = params;
  const [session] = await database
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      expectedOutputs: focusSessions.expectedOutputs,
      criteria: focusSessions.criteria,
      status: focusSessions.status,
      subjectEntityId: focusSessions.subjectEntityId,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        sessionReadableWhere({ userId, roster })
      )
    )
    .limit(1);
  return session ?? null;
}

/**
 * The join for one floored session, with "What I looked at" on each slot's
 * ask named through THIS reader's access floor (refs they cannot see dropped)
 * — the same resolution the owed read applies (`looked-at.ts`), so the room,
 * the ask page and the needs-you tray show one answer. Applied to
 * `pendingExpected` (the room's ask cards) exactly as before; the resolved
 * slots are also returned so the outcome projection's inputs carry the same
 * ask. Lazy for the same reason as there: no provenance, no access-registry
 * load.
 */
async function joinOne(
  params: ListSessionOutputsParams,
  session: ReadableSession
): Promise<{ result: SessionOutputsResult; slots: ExpectedOutput[] }> {
  const { userId } = params;
  const joined = await listOutputsForSessions(
    params.db,
    [session],
    params.readers ?? [userId]
  );
  const result = joined.get(session.id) ?? {
    outputs: [],
    pendingExpected: [],
  };
  const stored = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as ExpectedOutput[])
    : [];
  // The hand-back's `show` is named by the same read (`looked-at.ts`).
  if (!stored.some((e) => e?.ask?.lookedAt?.length || e?.ask?.show?.length)) {
    return { result, slots: stored };
  }
  const { resolveLookedAtForReader } = await import("./looked-at.js");
  const [pendingExpected, slots] = await Promise.all([
    resolveLookedAtForReader(userId, result.pendingExpected),
    resolveLookedAtForReader(userId, stored),
  ]);
  return { result: { ...result, pendingExpected }, slots };
}

/**
 * What a personal request made (`props.requestId`, `recordSessionArtifact`) is
 * an output only when every reader may read that request: judged here, so
 * that a seat given later opens nothing. A row that kept no request id is
 * known by its session and the request's target. A row written before it kept the
 * request's id is known by its session and the request's target.
 */
function madeForEveryReader(database: typeof db, readers: readonly string[]) {
  return not(
    exists(
      database
        .select({ one: drizzleSql`1` })
        .from(proposals)
        .where(
          and(
            or(
              eq(
                proposals.id,
                uuidFromTextSql(
                  drizzleSql`${artifactsTable.props}->>'requestId'`
                )
              ),
              and(
                eq(proposals.sessionId, artifactsTable.sessionId),
                eq(
                  proposals.targetId,
                  drizzleSql`${artifactsTable.refId}::text`
                )
              )
            ),
            not(and(...readers.map(personalRequestVisibleWhere))!)
          )
        )
    )
  );
}

/**
 * THE three-ledger fetch + join for a SET of sessions, in a FIXED number of
 * queries whatever the set size: one artifacts read, one produced-edge read,
 * one satisfying-proposal read and the batched title reads (each with the
 * read of which of them the readers may open) — never one per session. Each
 * session is joined on its own by `joinSessionOutputs` (pure, unchanged), so a
 * batch answers exactly what N single-session calls would.
 *
 * AUTHORIZATION IS THE CALLER'S: `sessions` must already be floored (loaded
 * through the session visibility floor). This reads ledgers BY those ids, and
 * the id set is the authorization — the same contract `attachPathSections`
 * states.
 *
 * `readers` are the people who will read the answer: an output is named, and
 * carries its kind and preview, only when every one of them may open it.
 * Otherwise its title is the word for its kind ({@link resolveTitles}).
 *
 * `pendingExpected[].ask.lookedAt` comes back AS STORED — `{kind, id}`,
 * unnamed. Its callers only count or list produced outputs; a surface that SHOWS an ask reads the per-session door
 * (`listSessionOutputs`), which names each ref through the reader's floor.
 */
export async function listOutputsForSessions(
  database: typeof db,
  sessions: ReadonlyArray<{
    id: string;
    userId: string;
    expectedOutputs: unknown;
  }>,
  readers: readonly string[]
): Promise<Map<string, SessionOutputsResult>> {
  const out = new Map<string, SessionOutputsResult>();
  if (sessions.length === 0) return out;
  const ids = sessions.map((s) => s.id);

  const [artifactRows, producedRows] = await Promise.all([
    database
      .select({
        sessionId: artifactsTable.sessionId,
        id: artifactsTable.id,
        kind: artifactsTable.kind,
        refId: artifactsTable.refId,
        cellKey: artifactsTable.cellKey,
        title: artifactsTable.title,
        originKind: artifactsTable.originKind,
        state: artifactsTable.state,
        createdAt: artifactsTable.createdAt,
        props: artifactsTable.props,
      })
      .from(artifactsTable)
      .where(
        and(
          inArray(artifactsTable.sessionId, ids),
          madeForEveryReader(database, readers)
        )
      ),
    database
      .select({
        sessionId: links.fromId,
        toType: links.toType,
        toId: links.toId,
        createdAt: links.createdAt,
      })
      .from(links)
      .where(
        and(
          eq(links.fromType, "session"),
          inArray(links.fromId, ids),
          eq(links.linkType, "produced")
        )
      ),
  ]);

  const expectedBySession = new Map<string, ExpectedOutput[]>(
    sessions.map((s) => [
      s.id,
      Array.isArray(s.expectedOutputs)
        ? (s.expectedOutputs as ExpectedOutput[])
        : [],
    ])
  );

  const proposalIds = [
    ...new Set(
      [...expectedBySession.values()]
        .flat()
        .map((e) => e.satisfiedByProposalId)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const proposalRows: JoinProposalRow[] = proposalIds.length
    ? await database
        .select({
          id: proposals.id,
          targetType: proposals.targetType,
          targetId: proposals.targetId,
          agentUserId: proposals.agentUserId,
        })
        .from(proposals)
        .where(inArray(proposals.id, proposalIds))
    : [];

  const { titles, entityProfiles, media } = await resolveTitles(
    database,
    [
      ...artifactRows.map((a) => ({
        kind: a.kind,
        refId: artifactRefId(a as JoinArtifactRow),
      })),
      ...producedRows.map((p) => ({ kind: p.toType, refId: p.toId })),
    ],
    readers
  );

  const artifactsBySession = groupBy(artifactRows, (a) => a.sessionId);
  const producedBySession = groupBy(producedRows, (p) => p.sessionId);
  for (const { id, userId: ownerId } of sessions) {
    // The name an artifact kept of a thing no read answers for (it is gone, or
    // of a kind with no read here) is its session's owner's alone.
    const keptNames = readers.every((r) => r === ownerId);
    out.set(
      id,
      joinSessionOutputs({
        artifacts: (artifactsBySession.get(id) ?? []).map((a) => ({
          ...(a as unknown as JoinArtifactRow),
          title:
            keptNames || SELF_NAMED_KINDS.has(a.kind)
              ? a.title
              : resolveObjectNoun(a.kind),
          expectedLabel: readExpectedLabel(a.props),
          expectedKey: readExpectedKey(a.props),
        })),
        produced: (producedBySession.get(id) ?? []) as JoinProducedRow[],
        expectedOutputs: expectedBySession.get(id) ?? [],
        // The whole batch's proposals: a proposal id names one satisfying
        // proposal, so another session's rows can never match a lookup here.
        proposals: proposalRows,
        titles,
        entityProfiles,
        media,
      })
    );
  }
  return out;
}

function groupBy<T>(
  rows: readonly T[],
  keyOf: (row: T) => string | null
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    const list = map.get(key) ?? [];
    list.push(row);
    map.set(key, list);
  }
  return map;
}

/**
 * Read the declared-output label an artifact was attached against.
 * `artifacts.props` is free-form JSONB, so this narrows rather than trusts.
 * Module-local: the join below is its only consumer (it was exported with none).
 */
function readExpectedKey(props: unknown): string | null {
  if (!props || typeof props !== "object") return null;
  const value = (props as { expectedKey?: unknown }).expectedKey;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readExpectedLabel(props: unknown): string | null {
  if (!props || typeof props !== "object") return null;
  const value = (props as { expectedLabel?: unknown }).expectedLabel;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The kinds with a row to read a live name from. */
const NAMED_KINDS = [
  "entity",
  "document",
  "view",
  "automation",
  "playbook",
  "track",
  "project",
  "workspace",
] as const satisfies readonly ReadableKind[];

/** Kinds whose artifact IS the thing: there is no other row to open. */
const SELF_NAMED_KINDS: ReadonlySet<string> = new Set(["cell", "url"]);

/**
 * Live titles for every referenced object, ONE query per backing table that
 * the refs actually name — never one per output — plus ONE profiles read for the entities'
 * kinds (`resolveEntityProfileRefs`, skipped when no entity names a profile). Keyed by the same `<kind>:<refId>` coordinate
 * the join uses. A kind with no backing table here (cell, url) simply has no
 * entry and keeps the artifact's own title.
 *
 * The bare `inArray(id)` says what EXISTS; `readByAll` says which of it every
 * one of `readers` may open. A thing that exists and that they may not all open
 * is titled with the word for its kind, and carries neither kind nor preview.
 *
 * `track`, `project` and `workspace` are named here too, because an APPROVED
 * proposal records its target as a session output (`apply-approval.ts`), and a
 * session that started a track used to read "Untitled output" forever — the
 * create carries no slot label, and nothing read the live row. Their refs reach
 * the ledgers only through doors that already floor them: the approval writes
 * the target the approver just applied, the `links` door adjudicates a `track`
 * / `project` / `workspace` endpoint through its registered rule
 * (`link-endpoint-visibility.ts`), and the attach-output doors refuse all three
 * (`isOutputRefVisible`'s default arm). Reading the LIVE name also means a
 * renamed track shows its new name, and rows written before this heal.
 */
async function resolveTitles(
  database: typeof db,
  refs: Array<{ kind: string; refId: string }>,
  readers: readonly string[]
): Promise<{
  titles: Map<string, string>;
  entityProfiles: Map<string, EntityProfileRef>;
  media: Map<string, SessionOutputMedia>;
}> {
  const byKind = new Map<string, Set<string>>();
  for (const r of refs) {
    const kind = normalizeObjectKind(r.kind);
    if (!isUuid(r.refId)) continue;
    const set = byKind.get(kind) ?? new Set<string>();
    set.add(r.refId);
    byKind.set(kind, set);
  }

  const titles = new Map<string, string>();
  const entityIds = [...(byKind.get("entity") ?? [])];
  const documentIds = [...(byKind.get("document") ?? [])];
  const viewIds = [...(byKind.get("view") ?? [])];
  // `normalizeObjectKind` maps `workflow`/`workflows` onto `automation`, so
  // these two keys are the canonical kinds the join's coordinates already use.
  const automationIds = [...(byKind.get("automation") ?? [])];
  const playbookIds = [...(byKind.get("playbook") ?? [])];
  const trackIds = [...(byKind.get("track") ?? [])];
  const projectIds = [...(byKind.get("project") ?? [])];
  const workspaceIds = [...(byKind.get("workspace") ?? [])];

  const openable = Promise.all(
    NAMED_KINDS.map(async (kind) => {
      const ids = [...(byKind.get(kind) ?? [])];
      const open = await readByAll(kind, ids, readers);
      return [...open].map((id) => `${kind}:${id}`);
    })
  );
  const [
    opened,
    entityRows,
    documentRows,
    viewRows,
    automationRows,
    playbookRows,
    trackRows,
    projectRows,
    workspaceRows,
  ] = await Promise.all([
    openable,
    entityIds.length
      ? database
          .select({
            id: entities.id,
            title: entities.title,
            type: entities.type,
            profileId: entities.profileId,
            // The preview's two facts, projected: never the whole JSONB.
            documentId: entities.documentId,
            mimeType: drizzleSql<
              string | null
            >`${entities.properties} ->> 'mimeType'`,
          })
          .from(entities)
          .where(inArray(entities.id, entityIds))
      : Promise.resolve([]),
    documentIds.length
      ? database
          .select({
            id: documents.id,
            title: documents.title,
            type: documents.type,
            mimeType: documents.mimeType,
          })
          .from(documents)
          .where(
            and(inArray(documents.id, documentIds), isNull(documents.deletedAt))
          )
      : Promise.resolve([]),
    viewIds.length
      ? database
          .select({ id: views.id, name: views.name })
          .from(views)
          .where(inArray(views.id, viewIds))
      : Promise.resolve([]),
    automationIds.length
      ? database
          .select({ id: automations.id, name: automations.name })
          .from(automations)
          .where(inArray(automations.id, automationIds))
      : Promise.resolve([]),
    playbookIds.length
      ? database
          .select({ id: playbooks.id, name: playbooks.name })
          .from(playbooks)
          .where(inArray(playbooks.id, playbookIds))
      : Promise.resolve([]),
    trackIds.length
      ? database
          .select({ id: projectTracks.id, name: projectTracks.name })
          .from(projectTracks)
          .where(inArray(projectTracks.id, trackIds))
      : Promise.resolve([]),
    projectIds.length
      ? database
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, projectIds))
      : Promise.resolve([]),
    workspaceIds.length
      ? database
          .select({ id: workspaces.id, name: workspaces.name })
          .from(workspaces)
          .where(inArray(workspaces.id, workspaceIds))
      : Promise.resolve([]),
  ]);

  const open = new Set(opened.flat());
  const media = new Map<string, SessionOutputMedia>();
  const name = (kind: string, id: string, title: string | null) => {
    const at = `${kind}:${id}`;
    if (!open.has(at)) titles.set(at, resolveObjectNoun(kind));
    else if (title) titles.set(at, title);
    return open.has(at);
  };
  const openEntities = entityRows.filter((r) => name("entity", r.id, r.title));
  for (const r of openEntities) {
    if (r.documentId || r.mimeType) {
      media.set(`entity:${r.id}`, {
        mimeType: r.mimeType?.trim() || null,
        documentId: r.documentId ?? null,
      });
    }
  }
  for (const r of documentRows) {
    if (!name("document", r.id, r.title)) continue;
    media.set(`document:${r.id}`, {
      mimeType: r.mimeType?.trim() || null,
      documentId: r.id,
      documentType: r.type,
    });
  }
  for (const r of viewRows) name("view", r.id, r.name);
  for (const r of automationRows) name("automation", r.id, r.name);
  for (const r of playbookRows) name("playbook", r.id, r.name);
  for (const r of trackRows) name("track", r.id, r.name);
  for (const r of projectRows) name("project", r.id, r.name);
  for (const r of workspaceRows) name("workspace", r.id, r.name);

  const entityProfiles = new Map<string, EntityProfileRef>();
  for (const [id, ref] of await resolveEntityProfileRefs(
    database,
    openEntities
  )) {
    entityProfiles.set(`entity:${id}`, ref);
  }
  return { titles, entityProfiles, media };
}

const sectionLogger = createLogger({ module: "session-outcomes-section" });

/** Why the outcomes section is unavailable — a stable code, never driver text. */
export type SessionOutcomesUnavailableReason =
  /** The session does not exist, or the caller cannot read it. */
  | "session_not_readable"
  /** The read failed (logged server-side). */
  | "read_failed";

/** THE outcomes section on the agent wire (MCP + Hub). */
export type SessionOutcomesSection =
  | {
      status: "ok";
      counts: SessionOutputsWithOutcomes["outcomeCounts"];
      outcomes: SessionOutputsWithOutcomes["outcomes"];
      inputs: SessionOutputsWithOutcomes["inputs"];
      unattached: SessionOutputsWithOutcomes["unattached"];
    }
  | { status: "unavailable"; reason: SessionOutcomesUnavailableReason };

/**
 * The session's outcomes + inputs as a READ SECTION — `{status:'ok', counts,
 * outcomes, inputs, unattached}`, or `{status:'unavailable', reason}` when the
 * read failed or the session is not readable (the continuation packet's section
 * contract: a failed section is NOT an empty one). The one reader behind MCP
 * `synap_get_session` and Hub `GET /focus-sessions/:id`, so both doors carry
 * the same `outcomes` from `listSessionOutputsWithOutcomes`. A failure is
 * LOGGED here; the wire carries only a stable code — the raw error can be
 * driver/SQL text, and this section reaches external agents verbatim.
 */
export async function readSessionOutcomesSection(
  params: ListSessionOutputsParams
): Promise<SessionOutcomesSection> {
  try {
    const view = await listSessionOutputsWithOutcomes(params);
    if (!view) return { status: "unavailable", reason: "session_not_readable" };
    return {
      status: "ok",
      counts: view.outcomeCounts,
      outcomes: view.outcomes,
      inputs: view.inputs,
      unattached: view.unattached,
    };
  } catch (err) {
    sectionLogger.warn(
      { err, sessionId: params.sessionId },
      "session outcomes section read failed"
    );
    return { status: "unavailable", reason: "read_failed" };
  }
}
