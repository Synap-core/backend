/**
 * One signal per REQUEST, for a page that decides them all.
 *
 * The needs-you read folds identical requests into one signal, names at most
 * 20 of its members and stops at 100 rows. Good for a tray, wrong for a page
 * whose button says "Approve all": a group of 21 was skipped whole, and row
 * 101 was never offered. So Review reads the waiting requests themselves
 * (`proposals.list`, up to `PENDING_READ_MAX`) and this puts each in its
 * place: under the signal that stands for it, or, when the signals stopped at
 * their page, as a signal of its own, last.
 *
 * What no signal stands for while the page was read whole is not listed: the
 * needs-you rule leaves it out on purpose (the changes of a session that is
 * itself still a draft to accept). PURE.
 */

import {
  requestReading,
  type SweepRow,
} from "../../../_lib/object/views/proposed-sweep";
import type { ReviewSignal } from "./review-rows";

/** The fields of a `proposals.list` row this reads, over the sweep's own. */
export interface WaitingRequest extends SweepRow {
  package?: string | null;
  agentUserId?: string | null;
  projectId?: string | null;
  /** Its session's name, sent only when the reader may open that session. */
  sessionGoal?: string | null;
}

/** Between a signal's id and the member it was split for. */
const MEMBER = "#";

/** The signal a row's key came from (a `?focus=`, the request's context). */
export function signalIdOf(key: string): string {
  const at = key.lastIndexOf(MEMBER);
  return at < 0 ? key : key.slice(0, at);
}

/** A cluster's signal, standing for one of its members alone. */
function memberSignal(
  s: ReviewSignal,
  id: string,
  request: WaitingRequest | undefined
): ReviewSignal {
  const sample = s.target?.kind === "proposal" && s.target.id === id;
  return {
    ...s,
    id: `${s.id}${MEMBER}${id}`,
    count: 1,
    repeatCount: 1,
    target: { kind: "proposal", id },
    proposalIds: [id],
    // The cluster's title is its sample's: another member says its own.
    ...(request && !sample ? { title: requestReading(request).heading } : {}),
    ...(request?.createdAt ? { occurredAt: request.createdAt } : {}),
    ...(request?.class ? { class: request.class } : {}),
    ...(request?.package ? { package: request.package } : {}),
  };
}

/** A request the signals' page stopped before: a signal of its own. */
function ownSignal(r: WaitingRequest): ReviewSignal {
  // Filed under its session only when the pod named that session for this
  // reader: one they may not open is never implied.
  const session = r.sessionGoal ? (r.sessionId ?? null) : null;
  return {
    id: `request:${r.id}`,
    kind: "proposal-cluster",
    title: requestReading(r).heading,
    count: 1,
    repeatCount: 1,
    groupKey: session ? `session:${session}` : null,
    ageBucket: "recent",
    occurredAt: r.createdAt ?? undefined,
    category: "governance",
    class: r.class ?? null,
    lifetimeHours: r.lifetimeHours ?? null,
    target: { kind: "proposal", id: r.id },
    proposalIds: [r.id],
    ...(r.package ? { package: r.package } : {}),
    ...(session ? { sessionTitle: r.sessionGoal } : {}),
    ...(r.projectId ? { sessionProjectId: r.projectId } : {}),
    ...(r.agentUserId && r.agentActorName
      ? {
          by: { kind: "agent", id: r.agentUserId, label: r.agentActorName },
        }
      : {}),
  };
}

export function requestSignals(
  signals: readonly ReviewSignal[],
  requests: readonly WaitingRequest[],
  /** The signals' read stopped at its page: requests past it are added. */
  { cut }: { cut: boolean }
): ReviewSignal[] {
  const byId = new Map(requests.map((r) => [r.id, r]));
  const sampled = new Set<string>();
  for (const s of signals) {
    if (s.kind !== "proposal-cluster") continue;
    for (const id of s.proposalIds ?? []) sampled.add(id);
  }
  /** Requests no signal names, in the read's order (newest first). */
  const loose = new Map(
    requests.filter((r) => !sampled.has(r.id)).map((r) => [r.id, r])
  );
  const out: ReviewSignal[] = [];
  for (const s of signals) {
    if (s.kind !== "proposal-cluster") {
      out.push(s);
      continue;
    }
    const named = s.proposalIds?.length
      ? s.proposalIds
      : s.target?.kind === "proposal"
        ? [s.target.id]
        : [];
    if (s.count <= 1 && named.length === 1) {
      out.push(s);
      continue;
    }
    const members = [...named];
    if (s.count > named.length) {
      // The members past the sample: the same change, asked in the same
      // session (what the pod groups by), that no other signal names.
      const like = byId.get(named[0] ?? "");
      for (const r of loose.values()) {
        if (
          like &&
          r.proposalType === like.proposalType &&
          r.targetType === like.targetType &&
          (r.sessionId ?? null) === (like.sessionId ?? null)
        ) {
          members.push(r.id);
          loose.delete(r.id);
        }
      }
    }
    for (const id of members) out.push(memberSignal(s, id, byId.get(id)));
  }
  if (cut) for (const r of loose.values()) out.push(ownSignal(r));
  return out;
}
