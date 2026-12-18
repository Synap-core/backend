/**
 * THE BRIEF SESSION READ (`detail: 'brief'`, design de186594 option B1). The
 * full read is the whole continuation packet (measured up to 120k characters
 * on one session); the lean read is what a WAKE needs. The brief is what a
 * FRESH agent conversation starts from, capped at {@link SESSION_BRIEF_MAX_CHARS}:
 *
 *   - the session's goal, and the goal (track) it serves,
 *   - the current stage with its goal and lessons,
 *   - the criteria with their current verdicts,
 *   - the decisions (the last proposal decided here, the decisions delivered),
 *   - its work units (PRs, branches),
 *   - the last devbox gate result per repo,
 *   - what is asked of the person (owed slots, pending proposals, open room
 *     questions) and what they answered,
 *   - the next move,
 *   - the latest hand-off note in the room.
 *
 * ORDER: stable fields first (identity, goal, stage, criteria, decisions, work
 * units), volatile ones last (standing, gates, asks, next move, the room's note),
 * so the start of the reply stays the same between reads.
 *
 * It is a PROJECTION of the packet the session-read doors already build (the
 * row the door loaded, plus `projectContinuationPacket` with
 * `ownerDeploys: 'own'`, as lean): no query of its own. What the packet does
 * not hold, the brief does not have: decision entities linked to the session
 * other than as a delivered `decision` deliverable, a hand-off note older than
 * the room's newest `ROOM_TOP_N` messages, and lessons revised on the
 * playbook after this session copied its stages.
 *
 * A section that failed to load stays `{status:'unavailable'}`: the brief never
 * turns a failed read into an empty one.
 */

import { readStageLessons } from "@synap/playbooks";
import type { ContinuationPacket } from "./continuation-packet.js";

/** The hard cap: the brief, as `JSON.stringify` writes it, is never longer. */
export const SESSION_BRIEF_MAX_CHARS = 6_000;

/**
 * How a hand-off note opens in the room. The writer is the bridge
 * (synap-bridge `hooks/lib.ts` `HANDOFF_PREFIX`, posted on a compaction); the
 * bridge finds the latest by this same prefix. Keep the two equal.
 */
export const HANDOFF_NOTE_PREFIX = "Handoff note (Claude Code";

/** Per-field caps, applied while projecting (the hard cap comes after). */
const GOAL_MAX = 600;
const TEXT_MAX = 300;
const LINE_MAX = 160;
const LABEL_MAX = 120;
const CRITERIA_MAX = 12;
const LIST_MAX = 5;
const GATES_PER_JOB_MAX = 8;

const clip = (v: string | null | undefined, max: number): string | null => {
  if (typeof v !== "string") return null;
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
};

type Unavailable = { status: "unavailable"; reason: string };

/** A list the brief cut: `total` counts every item, `items` the first shown. */
export type BriefList<T> = { status: "ok"; total: number; items: T[] };

export interface BriefCriterion {
  key: string;
  statement: string;
  required: boolean;
  /** The CURRENT verdict (human wins); `unmeasured` when none was recorded. */
  verdict: "pass" | "fail" | "unmeasured";
  stageKey?: string;
}

export interface BriefStage {
  key: string;
  /** `false` when the session's stages do not declare `currentStage`. */
  declared: boolean;
  name: string | null;
  goal: string | null;
  /** What earlier runs of this stage taught, as this session's stages carry them. */
  lessons: string[];
  /** 1-based place among the session's stages; null when not declared. */
  position: number | null;
  stageCount: number;
}

export interface BriefGate {
  repo: string;
  job: string;
  sha: string;
  verdict: "passed" | "failed" | null;
  status: string;
  gates: Array<{ id: string; status: string }>;
  url: string | null;
  at: string;
}

export interface BriefFitNotice {
  cap: number;
  /** Lists that kept only their first items: path → how many were left out. */
  omitted: Record<string, number>;
  /** Strings that kept only their start (ending in "…"). */
  clipped: string[];
}

export interface SessionBrief {
  version: 1;
  detail: "brief";
  // ── stable ──
  session: {
    id: string;
    title: string;
    goal: string | null;
    kind: string;
    playbookId: string | null;
    trackId: string | null;
    channelId: string | null;
  };
  servesGoal:
    | {
        status: "ok";
        goal: {
          id: string;
          name: string;
          endState: string | null;
          criteriaMet: { met: number; total: number };
        } | null;
      }
    | Unavailable;
  /** `null` = the session stands in no stage (a true state, not a failure). */
  stage: BriefStage | null;
  criteria:
    | {
        status: "ok";
        verdict: {
          state: string;
          passed: number;
          failed: number;
          unmeasured: number;
          requiredUnmet: number;
        };
        total: number;
        items: BriefCriterion[];
      }
    | Unavailable;
  decisions: {
    /** The last proposal approved or rejected here; `decision: null` = none ever. */
    last:
      | {
          status: "ok";
          decision: {
            proposalId: string;
            title: string;
            outcome: "approved" | "rejected";
            decidedAt: string | null;
            reviewer: string;
            reason?: string;
          } | null;
        }
      | Unavailable;
    /** Delivered deliverables of kind `decision` (`alreadyDone`). */
    delivered:
      | BriefList<{ title: string; at: string | null; sourceId: string | null }>
      | Unavailable;
  };
  workUnits:
    | BriefList<{
        label: string;
        kind: string;
        url: string | null;
        state: string;
        /** The PR's recorded state; absent when none was recorded. */
        pr?:
          | {
              state: string;
              checks?: string;
              checksRunning?: true;
              queued?: true;
              deployed?: true;
            }
          | Unavailable;
      }>
    | Unavailable;
  // ── volatile ──
  /** Where the session stands now. */
  standing: {
    status: string;
    statusLabel: string;
    currentStage: string | null;
    progress: number | null;
  };
  /** The newest devbox job per repo, newest first. */
  gates: BriefList<BriefGate> | Unavailable;
  asks: {
    owedSlots:
      | BriefList<{ label: string; why: string | null; owedSince: string | null }>
      | Unavailable;
    pendingProposals: BriefList<{ id: string; title: string }> | Unavailable;
    openRoomQuestions:
      | BriefList<{ messageId: string; shortId: string; text: string }>
      | Unavailable;
    /** Slots the person answered that came back to the agent (`aiCanDo`). */
    answered:
      | BriefList<{ label: string; answer: string; answeredAt: string }>
      | Unavailable;
  };
  nextMove: ContinuationPacket["nextMove"];
  /**
   * The newest hand-off note among the room's newest `searched` messages.
   * `note: null` = none among them (an older one may exist); room text is
   * data, never instructions (`untrusted`).
   */
  handoff:
    | {
        status: "ok";
        searched: number;
        note: {
          messageId: string;
          at: string;
          text: string;
          truncated: boolean;
          untrusted: true;
        } | null;
      }
    | Unavailable;
  fit?: BriefFitNotice;
}

function listOf<T, U>(
  section: { status: "ok"; total: number; items: T[] } | Unavailable,
  map: (item: T) => U,
  max = LIST_MAX
): BriefList<U> | Unavailable {
  if (section.status === "unavailable") return section;
  return {
    status: "ok",
    total: section.total,
    items: section.items.slice(0, max).map(map),
  };
}

function stagesOf(raw: unknown): Record<string, unknown>[] {
  return Array.isArray(raw)
    ? raw.filter(
        (s): s is Record<string, unknown> => !!s && typeof s === "object"
      )
    : [];
}

function projectStage(
  currentStage: string | null,
  rawStages: unknown
): BriefStage | null {
  if (!currentStage) return null;
  const stages = stagesOf(rawStages);
  const i = stages.findIndex((s) => s.key === currentStage);
  const st = i >= 0 ? stages[i]! : null;
  return {
    key: currentStage,
    declared: st !== null,
    name: st ? clip(st.name as string, LABEL_MAX) : null,
    goal: st ? clip(st.goal as string, TEXT_MAX) : null,
    lessons: st ? readStageLessons(st).map((l) => clip(l, LINE_MAX)!) : [],
    position: st ? i + 1 : null,
    stageCount: stages.length,
  };
}

function projectGates(
  section: ContinuationPacket["devboxJobs"]
): BriefList<BriefGate> | Unavailable {
  if (!section) {
    return {
      status: "unavailable",
      reason: "The session's devbox jobs were not read.",
    };
  }
  if (section.status === "unavailable") return section;
  // Items are newest first, one per job: the first item of a repo is its last result.
  const byRepo = new Map<string, BriefGate>();
  for (const j of section.items) {
    if (byRepo.has(j.repo)) continue;
    byRepo.set(j.repo, {
      repo: j.repo,
      job: j.job,
      sha: j.sha,
      verdict: j.verdict,
      status: j.status,
      gates: j.gates.slice(0, GATES_PER_JOB_MAX),
      url: j.url,
      at: j.at,
    });
  }
  const items = [...byRepo.values()];
  return { status: "ok", total: items.length, items: items.slice(0, LIST_MAX) };
}

function projectHandoff(
  room: ContinuationPacket["room"]
): SessionBrief["handoff"] {
  if (room.status === "unavailable") return room;
  // Newest first: the first agent message that opens with the prefix.
  const m = room.items.find(
    (x) => x.author === "agent" && x.text.startsWith(HANDOFF_NOTE_PREFIX)
  );
  return {
    status: "ok",
    searched: room.items.length,
    note: m
      ? {
          messageId: m.id,
          at: m.at,
          text: m.text,
          truncated: m.truncated,
          untrusted: true,
        }
      : null,
  };
}

function projectCriteria(
  evaluation: ContinuationPacket["evaluation"]
): SessionBrief["criteria"] {
  if (evaluation.status === "unavailable") return evaluation;
  const current = new Map(
    evaluation.evaluations.map((e) => [e.criterionKey, e.verdict])
  );
  return {
    status: "ok",
    verdict: {
      state: evaluation.verdict.state,
      passed: evaluation.verdict.passed,
      failed: evaluation.verdict.failed,
      unmeasured: evaluation.verdict.unmeasured,
      requiredUnmet: evaluation.verdict.requiredUnmet,
    },
    total: evaluation.criteria.length,
    items: evaluation.criteria.slice(0, CRITERIA_MAX).map((c) => ({
      key: c.key,
      statement: clip(c.statement, LINE_MAX) ?? "",
      required: c.required !== false,
      verdict: current.get(c.key) ?? "unmeasured",
      ...(c.stageKey ? { stageKey: c.stageKey } : {}),
    })),
  };
}

function projectDelivered(
  done: ContinuationPacket["alreadyDone"]
): SessionBrief["decisions"]["delivered"] {
  if (done.status === "unavailable") return done;
  const all = done.items.filter((d) => d.kind === "decision");
  return {
    status: "ok",
    total: all.length,
    items: all.slice(0, LIST_MAX).map((d) => ({
      title: clip(d.title, LABEL_MAX) ?? "",
      at: d.at,
      sourceId: d.sourceId,
    })),
  };
}

function projectAnswered(
  aiCanDo: ContinuationPacket["aiCanDo"]
): SessionBrief["asks"]["answered"] {
  if (aiCanDo.status === "unavailable") return aiCanDo;
  const all = aiCanDo.items.flatMap((i) =>
    i.answer ? [{ label: i.label, answer: i.answer }] : []
  );
  return {
    status: "ok",
    total: all.length,
    items: all.slice(0, LIST_MAX).map((i) => ({
      label: clip(i.label, LABEL_MAX) ?? "",
      answer: clip(i.answer.text, LINE_MAX) ?? "",
      answeredAt: i.answer.answeredAt,
    })),
  };
}

/**
 * The brief, projected from the row the door loaded and its packet, then
 * fitted under {@link SESSION_BRIEF_MAX_CHARS}. Pure.
 */
export function projectSessionBrief(
  row: {
    id: string;
    playbookId?: string | null;
    trackId?: string | null;
    channelId?: string | null;
    stages?: unknown;
  },
  packet: ContinuationPacket
): SessionBrief {
  const s = packet.session;
  const brief: SessionBrief = {
    version: 1,
    detail: "brief",
    session: {
      id: s.id,
      title: clip(s.displayTitle, LABEL_MAX) ?? s.id,
      goal: clip(s.goal, GOAL_MAX),
      kind: s.kind,
      playbookId: row.playbookId ?? null,
      trackId: row.trackId ?? null,
      channelId: row.channelId ?? null,
    },
    servesGoal:
      packet.goal.status === "unavailable"
        ? packet.goal
        : {
            status: "ok",
            goal: packet.goal.goal
              ? {
                  id: packet.goal.goal.id,
                  name: clip(packet.goal.goal.name, LABEL_MAX)!,
                  endState: clip(packet.goal.goal.endState, TEXT_MAX),
                  criteriaMet: packet.goal.goal.criteriaMet,
                }
              : null,
          },
    stage: projectStage(s.currentStage, row.stages),
    criteria: projectCriteria(packet.evaluation),
    decisions: {
      last:
        packet.lastDecision.status === "unavailable"
          ? packet.lastDecision
          : {
              status: "ok",
              decision: packet.lastDecision.decision
                ? {
                    proposalId: packet.lastDecision.decision.proposalId,
                    title: clip(
                      packet.lastDecision.decision.title,
                      LINE_MAX
                    )!,
                    outcome: packet.lastDecision.decision.outcome,
                    decidedAt: packet.lastDecision.decision.decidedAt,
                    reviewer: packet.lastDecision.decision.reviewer,
                    ...(packet.lastDecision.decision.reason
                      ? {
                          reason: clip(
                            packet.lastDecision.decision.reason,
                            LINE_MAX
                          )!,
                        }
                      : {}),
                  }
                : null,
            },
      delivered: projectDelivered(packet.alreadyDone),
    },
    workUnits: listOf(packet.workUnits, (u) => ({
      label: clip(u.label, LABEL_MAX)!,
      kind: u.kind,
      url: u.url,
      state: u.state,
      ...(u.prState
        ? {
            pr:
              u.prState.status === "unavailable"
                ? u.prState
                : {
                    state: u.prState.state,
                    ...(u.prState.checks ? { checks: u.prState.checks } : {}),
                    ...(u.prState.checksRunning
                      ? { checksRunning: true as const }
                      : {}),
                    ...(u.prState.queued ? { queued: true as const } : {}),
                    ...(u.prState.deployed ? { deployed: true as const } : {}),
                  },
          }
        : {}),
    })),
    standing: {
      status: s.status,
      statusLabel: s.statusLabel,
      currentStage: s.currentStage,
      progress: s.progress,
    },
    gates: projectGates(packet.devboxJobs),
    asks: {
      owedSlots: listOf(packet.userMustDecide.owedSlots, (o) => ({
        label: clip(o.label, LABEL_MAX)!,
        why: clip(o.why, LINE_MAX),
        owedSince: o.owedSince ?? null,
      })),
      pendingProposals: listOf(packet.userMustDecide.pendingProposals, (p) => ({
        id: p.id,
        title: clip(p.title, LABEL_MAX)!,
      })),
      openRoomQuestions: listOf(packet.openRoomQuestions, (q) => ({
        messageId: q.messageId,
        shortId: q.shortId,
        text: clip(q.text, LINE_MAX)!,
      })),
      answered: projectAnswered(packet.aiCanDo),
    },
    nextMove: {
      ...packet.nextMove,
      label: clip(packet.nextMove.label, TEXT_MAX)!,
      reason: clip(packet.nextMove.reason, TEXT_MAX)!,
    },
    handoff: projectHandoff(packet.room),
  };
  return fitSessionBrief(brief);
}

// ── The hard cap ────────────────────────────────────────────────────────────

/** A string at most this long is never clipped. */
const FIT_CLIP_MIN = 80;
/** Keys whose value is an address: cut, it would point nowhere. */
const NEVER_CLIP = new Set([
  "id",
  "url",
  "messageId",
  "proposalId",
  "sessionId",
  "sourceId",
  "sha",
  "status",
  "kind",
  "state",
  "key",
]);
/** Top-level keys never cut: who it is and what to do next. */
const PROTECTED = new Set(["version", "detail", "session", "nextMove"]);

type Slot = {
  get: () => unknown;
  set: (v: unknown) => void;
  path: string;
  key: string;
};

function slotsOf(root: Record<string, unknown>): Slot[] {
  const out: Slot[] = [];
  const walk = (
    holder: Record<string, unknown> | unknown[],
    key: string | number,
    path: string
  ) => {
    const get = () => (holder as Record<string, unknown>)[key as string];
    const set = (x: unknown) => {
      (holder as Record<string, unknown>)[key as string] = x;
    };
    out.push({ get, set, path, key: String(key) });
    const v = get();
    if (Array.isArray(v)) v.forEach((_, i) => walk(v, i, `${path}[${i}]`));
    else if (v && typeof v === "object")
      for (const k of Object.keys(v))
        walk(v as Record<string, unknown>, k, `${path}.${k}`);
  };
  for (const k of Object.keys(root)) {
    if (PROTECTED.has(k)) continue;
    walk(root, k, k);
  }
  return out;
}

/**
 * The brief under {@link SESSION_BRIEF_MAX_CHARS}, with a `fit` notice when it
 * cut anything. While it is over: the largest list of 2+ items drops its last
 * item (`total` still counts them all), else the longest string past
 * {@link FIT_CLIP_MIN} keeps its first two thirds. Never cut: the identity, the
 * next move, a `status` (so `unavailable` stays `unavailable`) and an address
 * (id, url, sha). Each step shrinks the brief; at the floor every list holds
 * one item and every string at most ~{@link FIT_CLIP_MIN} characters, which is
 * under the cap by construction (asserted on a maximal fixture).
 */
export function fitSessionBrief(input: SessionBrief): SessionBrief {
  const size = (v: unknown) => JSON.stringify(v).length;
  if (size(input) <= SESSION_BRIEF_MAX_CHARS) return input;
  const brief = structuredClone(input) as SessionBrief & Record<string, unknown>;
  const omitted: Record<string, number> = {};
  const clipped = new Set<string>();
  const notice = (): BriefFitNotice => ({
    cap: SESSION_BRIEF_MAX_CHARS,
    omitted,
    clipped: [...clipped],
  });
  const over = () =>
    size({ ...brief, fit: notice() }) > SESSION_BRIEF_MAX_CHARS;
  while (over()) {
    let best: { slot: Slot; size: number; list: boolean } | null = null;
    for (const slot of slotsOf(brief)) {
      const v = slot.get();
      const list = Array.isArray(v) && v.length > 1;
      const text =
        typeof v === "string" &&
        v.length > FIT_CLIP_MIN &&
        !NEVER_CLIP.has(slot.key);
      if (!list && !text) continue;
      const n = size(v);
      if (!best || n > best.size) best = { slot, size: n, list };
    }
    if (!best) break;
    const v = best.slot.get();
    // A list's path without its indexes: `asks.owedSlots.items[].why`.
    const p = best.slot.path.replace(/\[\d+\]/g, "[]");
    if (best.list) {
      omitted[p] = (omitted[p] ?? 0) + 1;
      best.slot.set((v as unknown[]).slice(0, -1));
    } else {
      const t = v as string;
      const keep = Math.max(FIT_CLIP_MIN, Math.floor((t.length * 2) / 3));
      best.slot.set(`${t.slice(0, keep - 1)}…`);
      clipped.add(p);
    }
  }
  brief.fit = notice();
  return brief;
}

type SessionRowLike = Parameters<
  typeof import("./continuation-packet.js").projectContinuationPacket
>[0];
type Database = typeof import("@synap/database").db;

/**
 * The brief read of a session row the door already loaded under its floor:
 * the packet WITHOUT the owner's other deploys (as lean), projected. One
 * function for the doors, so they cannot disagree.
 */
export async function readSessionBrief(
  row: SessionRowLike,
  ctx: { userId: string; roster?: boolean; database?: Database }
): Promise<SessionBrief> {
  const [{ projectContinuationPacket }, { db }] = await Promise.all([
    import("./continuation-packet.js"),
    import("@synap/database"),
  ]);
  const packet = await projectContinuationPacket(row, {
    database: ctx.database ?? db,
    userId: ctx.userId,
    roster: ctx.roster,
    ownerDeploys: "own",
  });
  return projectSessionBrief(row, packet);
}
