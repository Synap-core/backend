/**
 * THE RESUME PROJECTION of the work graph (`detail: 'resume'`, finding
 * 94452a9c): "where does the work I asked for stand, and what is its design"
 * answered from ONE read. Every fact is the graph's own or a rule that
 * already owns it; nothing is derived here:
 *
 *   - the ask, verbatim: the session's `goal` (clipped);
 *   - is an agent on it now: `isSessionWorkingNow` over the node's `live`
 *     (the ONE liveness rule, `@synap-core/types/run-activity`);
 *   - what it owes the person: its open person-owned slots (`isOwedSlot`, the
 *     needs-you rule);
 *   - its work units (PRs, branches, commits): `workUnitsSection` over its
 *     slots, each with its outcome's state. The external state of a unit
 *     (merged, its checks) is NOT joined here: the graph's own top-level list
 *     carries it, read once, with the sessions that recorded each (matched by
 *     `url`). This generic projection names no dev workflow (pod skill
 *     `rules/agnostic-backend`).
 *   - its designs: `readSessionDesigns` (ui-design entities and html pages it
 *     made);
 *   - which topic of the query found it: `sessionMatchesTopic`, the twin of
 *     the window's clause.
 *
 * Pure, except {@link readResumeDesigns}, which reads the designs of the
 * window nodes in a fixed number of queries and says `unavailable` when that
 * read fails (never "no design").
 */

import type { db } from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { ExpectedOutput } from "@synap/playbooks";
import { isSessionWorkingNow } from "@synap-core/types/run-activity";
import { workUnitsSection } from "./continuation-packet.js";
import { isOwedSlot } from "./owed-outputs.js";
import { readSessionDesigns, type SessionDesign } from "./session-designs.js";
import { sessionMatchesTopic, type SessionTopic } from "./session-topics.js";
import type {
  SessionMeaningMatch,
  SessionMeaningRead,
} from "./session-meaning.js";
import type { WorkGraphNode } from "./work-graph.js";

/** The goal is the ask in the person's words; a resume shows its start. */
export const RESUME_GOAL_MAX_CHARS = 400;
/** At most this many owed slots and work units per node. */
export const RESUME_OWED_MAX = 3;
export const RESUME_UNITS_MAX = 5;

const logger = createLogger({ module: "work-graph-resume" });

export interface ResumeTopic extends SessionTopic {
  /**
   * How many window sessions this topic found, by its words or its meaning.
   * 0 = none found (not "not started"); with `meaning.status: unavailable`,
   * none by its words only.
   */
  matched: number;
  /** Words first, then meaning, each once. */
  sessionIds: string[];
  /** The window sessions holding every word of the topic. */
  byWords: string[];
  /** The window sessions it means, most similar first, with the similarity. */
  byMeaning: SessionMeaningMatch[];
  /** Whether the meaning half could be read. */
  meaning: { status: "ok" } | { status: "unavailable"; reason: string };
}

export interface ResumeUnit {
  label: string;
  kind: string;
  url: string | null;
  /** The outcome's own state (met, claimed, open, retired). */
  state: string;
}

export interface ResumeNodeFields {
  goal: string | null;
  live: {
    state: "working" | "idle" | null;
    lastActivityAt: string | null;
  };
  owedToYou: string[];
  units: ResumeUnit[];
}

export type ResumeDesignsRead =
  | { status: "ok"; byId: Map<string, SessionDesign[]> }
  | { status: "unavailable"; reason: string };

/**
 * Which window sessions each topic found: by its words (the window clause's
 * TS twin) and by its meaning (`readSessionsByMeaning`, topic by topic, in
 * the order of `topics`). Absent `meaning` = not asked (words only).
 */
export function resumeTopics(
  topics: readonly SessionTopic[],
  nodes: readonly WorkGraphNode[],
  meaning?: SessionMeaningRead
): ResumeTopic[] {
  const inWindow = nodes.filter((n) => n.inWindow);
  const windowIds = new Set(inWindow.map((n) => n.id));
  return topics.map((t, i) => {
    const byWords = inWindow
      .filter((n) => sessionMatchesTopic(n, t.words))
      .map((n) => n.id);
    const byMeaning =
      meaning?.status === "ok"
        ? (meaning.byTopic[i] ?? []).filter((m) => windowIds.has(m.sessionId))
        : [];
    const sessionIds = [
      ...new Set([...byWords, ...byMeaning.map((m) => m.sessionId)]),
    ];
    return {
      ...t,
      matched: sessionIds.length,
      sessionIds,
      byWords,
      byMeaning,
      meaning:
        meaning?.status === "unavailable"
          ? { status: "unavailable" as const, reason: meaning.reason }
          : { status: "ok" as const },
    };
  });
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function slotsOf(node: WorkGraphNode): ExpectedOutput[] {
  const raw = (node as { expectedOutputs?: unknown }).expectedOutputs;
  return Array.isArray(raw) ? (raw as ExpectedOutput[]) : [];
}

/** What a resume adds to one node, from the node alone. */
export function resumeNodeFields(
  node: WorkGraphNode,
  now: number = Date.now()
): ResumeNodeFields {
  const goal = (node as { goal?: string | null }).goal ?? null;
  const slots = slotsOf(node);
  const units = workUnitsSection(slots, { uncapped: true });
  return {
    goal:
      goal && goal.length > RESUME_GOAL_MAX_CHARS
        ? `${goal.slice(0, RESUME_GOAL_MAX_CHARS - 1)}…`
        : goal,
    live: {
      state: node.live
        ? isSessionWorkingNow(node.live, now)
          ? "working"
          : "idle"
        : null,
      lastActivityAt: iso(node.live?.lastAt),
    },
    owedToYou: slots
      .filter((s) => isOwedSlot(s, slots))
      .map((s) => s.label)
      .slice(0, RESUME_OWED_MAX),
    units:
      units.status === "ok"
        ? units.items.slice(0, RESUME_UNITS_MAX).map((u): ResumeUnit => ({
            label: u.label,
            kind: u.kind,
            url: u.url,
            state: u.state,
          }))
        : [],
  };
}

/** The designs of the window nodes, or why they could not be read. */
export async function readResumeDesigns(
  database: typeof db,
  nodes: readonly WorkGraphNode[],
  readerId: string
): Promise<ResumeDesignsRead> {
  try {
    const byId = await readSessionDesigns(
      database,
      nodes
        .filter((n) => n.inWindow)
        .map((n) => ({
          id: n.id,
          userId: n.userId,
          expectedOutputs: slotsOf(n),
        })),
      readerId
    );
    return { status: "ok", byId };
  } catch (err) {
    logger.warn({ err }, "resume read: the session designs could not be read");
    return {
      status: "unavailable",
      reason: "The designs these sessions made could not be read.",
    };
  }
}
