/**
 * A queue shaped like the founder's own on 30 Dec 2026, for the page's tests:
 * 99 requests (86 in no project) from 21 sessions, 14 of them notes from one
 * session, and 144 questions of which 9 need the person now. Counted there;
 * every name here is made up.
 */
import type { WaitingRequest } from "./request-signals";
import type { ReviewSignal } from "./review-rows";

export const uuid = (block: string, n: number) =>
  `${block}-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const requestId = (n: number) => uuid("aaaaaaaa", n);
export const sessionId = (n: number) => uuid("bbbbbbbb", n);
export const PROJECT = uuid("cccccccc", 1);

export const NOTES_JOB = "Notes from the Monday call";

/** Requests per session: 14 notes, then smaller and smaller jobs. */
const PER_SESSION = [
  14, 12, 11, 9, 8, 7, 6, 5, 4, 4, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1, 1,
];

export function request(
  n: number,
  over: Partial<WaitingRequest> = {}
): WaitingRequest {
  return {
    id: requestId(n),
    proposalType: "create",
    targetType: "entity",
    targetProfileSlug: "note",
    targetName: `Item ${n}`,
    data: {},
    createdAt: "2026-12-29T10:00:00.000Z",
    viewerCanReview: true,
    revisionHistory: [],
    class: "objectWork",
    package: "data-changes",
    revertable: true,
    ...over,
  };
}

/** The 99, newest first, as `proposals.list` serves them. */
export function realRequests(): WaitingRequest[] {
  const out: WaitingRequest[] = [];
  PER_SESSION.forEach((count, s) => {
    for (let i = 0; i < count; i += 1) {
      const n = out.length;
      out.push(
        request(n, {
          sessionId: sessionId(s),
          sessionGoal: s === 0 ? NOTES_JOB : `Job number ${s}`,
          // 13 are in a project, 86 in none.
          projectId: n >= 14 && n < 27 ? PROJECT : null,
          ...(s === 0 ? {} : { proposalType: "update" }),
          ...(n === 98 ? { proposalType: "delete", revertable: false } : {}),
        })
      );
    }
  });
  return out;
}

/** One needs-you signal per (change, session), its members sampled at 20. */
export function signalsOf(requests: readonly WaitingRequest[]): ReviewSignal[] {
  const groups = new Map<string, WaitingRequest[]>();
  for (const r of requests) {
    const key = `${r.proposalType}|${r.sessionId ?? r.id}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()].map(([key, members]) => {
    const [first] = members as [WaitingRequest, ...WaitingRequest[]];
    return {
      id: `cluster:${key}`,
      kind: "proposal-cluster",
      title: `Update “${first.targetName}”`,
      count: members.length,
      repeatCount: 1,
      groupKey: first.sessionId ? `session:${first.sessionId}` : null,
      ...(first.sessionGoal ? { sessionTitle: first.sessionGoal } : {}),
      ageBucket: "recent",
      occurredAt: "2026-12-29T10:00:00.000Z",
      category: "governance",
      class: first.class ?? null,
      target: { kind: "proposal", id: first.id },
      proposalIds: members.slice(0, 20).map((m) => m.id),
    } satisfies ReviewSignal;
  });
}

export function question(
  n: number,
  over: Partial<ReviewSignal> = {}
): ReviewSignal {
  const session = uuid("dddddddd", n);
  return {
    id: `slot:${session}:q`,
    kind: "owed-slot",
    title: `Question ${n}?`,
    count: 1,
    repeatCount: 1,
    groupKey: `session:${session}`,
    sessionTitle: `Asking job ${n}`,
    ageBucket: "recent",
    occurredAt: "2026-12-29T10:00:00.000Z",
    category: "ai",
    target: { kind: "session", id: session },
    source: { kind: "session", id: session, label: `Asking job ${n}` },
    ask: {
      mode: "choose",
      prompt: `Question ${n}?`,
      options: [
        { label: "The shared inbox", value: "shared" },
        { label: "Your own address", value: "own" },
      ],
    } as ReviewSignal["ask"],
    ...over,
  };
}

/** 144 questions: the needs-you rule keeps 9 in its number. */
export function realQuestions(): ReviewSignal[] {
  return Array.from({ length: 144 }, (_, n) =>
    question(
      n,
      n < 9
        ? { needsYouClass: "needs_you" }
        : { needsYouClass: "working", reviewLater: true }
    )
  );
}
