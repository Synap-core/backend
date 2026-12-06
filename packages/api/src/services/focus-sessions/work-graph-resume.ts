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
 *   - its PRs, branches and commits: `workUnitsSection` over its slots, each
 *     PR with the state the graph read once (`graph.pullRequests`);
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
import { parsePullRequestRef } from "@synap-core/types";
import { isSessionWorkingNow } from "@synap-core/types/run-activity";
import { pullRequestKey } from "../dev-loop/pr-state.js";
import { workUnitsSection } from "./continuation-packet.js";
import { isOwedSlot } from "./owed-outputs.js";
import { readSessionDesigns, type SessionDesign } from "./session-designs.js";
import { sessionMatchesTopic, type SessionTopic } from "./session-topics.js";
import type { WorkGraph, WorkGraphNode } from "./work-graph.js";

/** The goal is the ask in the person's words; a resume shows its start. */
export const RESUME_GOAL_MAX_CHARS = 400;
/** At most this many owed slots and work units per node. */
export const RESUME_OWED_MAX = 3;
export const RESUME_UNITS_MAX = 5;

const logger = createLogger({ module: "work-graph-resume" });

export interface ResumeTopic extends SessionTopic {
  /** How many window sessions this topic found. 0 = none by these words. */
  matched: number;
  sessionIds: string[];
}

export interface ResumeUnit {
  label: string;
  kind: string;
  url: string | null;
  /** The outcome's own state (met, claimed, open, retired). */
  state: string;
  /** A PR's own state, when the pod recorded one (open, merged, closed). */
  prState?: string;
  /** Its required checks, when recorded (passed, failed, pending...). */
  checks?: string | null;
  /** The PR state read failed: say so, never a guess. */
  prUnavailable?: true;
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

/** Which window sessions each topic found (the window clause's TS twin). */
export function resumeTopics(
  topics: readonly SessionTopic[],
  nodes: readonly WorkGraphNode[]
): ResumeTopic[] {
  const inWindow = nodes.filter((n) => n.inWindow);
  return topics.map((t) => {
    const sessionIds = inWindow
      .filter((n) => sessionMatchesTopic(n, t.words))
      .map((n) => n.id);
    return { ...t, matched: sessionIds.length, sessionIds };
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

/** What a resume adds to one node, from the node and the graph's PRs. */
export function resumeNodeFields(
  node: WorkGraphNode,
  pullRequests: WorkGraph["pullRequests"],
  now: number = Date.now()
): ResumeNodeFields {
  const goal = (node as { goal?: string | null }).goal ?? null;
  const slots = slotsOf(node);
  const prById = new Map(pullRequests.map((p) => [p.id, p]));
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
        ? units.items.slice(0, RESUME_UNITS_MAX).map((u): ResumeUnit => {
            const ref = u.url ? parsePullRequestRef(u.url) : null;
            const pr = ref ? prById.get(pullRequestKey(ref)) : undefined;
            const state = pr?.prState;
            return {
              label: u.label,
              kind: u.kind,
              url: u.url,
              state: u.state,
              ...(state?.status === "ok"
                ? { prState: state.state, checks: state.checks ?? null }
                : state?.status === "unavailable"
                  ? { prUnavailable: true as const }
                  : {}),
            };
          })
        : [],
  };
}

/** The designs of the window nodes, or why they could not be read. */
export async function readResumeDesigns(
  database: typeof db,
  nodes: readonly WorkGraphNode[]
): Promise<ResumeDesignsRead> {
  try {
    const byId = await readSessionDesigns(
      database,
      nodes
        .filter((n) => n.inWindow)
        .map((n) => ({ id: n.id, expectedOutputs: slotsOf(n) }))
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
