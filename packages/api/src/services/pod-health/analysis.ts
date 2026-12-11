/**
 * "Analyze with AI" on pod admin's Pod health (pod health W3): what the
 * header button needs to know, for the VIEWER, in one read.
 *
 *   playbook — the runnable "Analyze pod health" on the viewer's floor (an
 *              active one first, then a draft; the newest of each), or null
 *              when this pod has none (the button is then omitted).
 *   live     — the viewer's live run of it (`findLiveRunWithoutSubject`: the
 *              one-live-run statuses, with no subject). The run door's
 *              `already_running` holds only a run with a subject, and Analyze
 *              has none, so this read is what stops a second press from
 *              starting a second run.
 *   pack     — the viewer's newest PENDING `pod_hygiene/cleanup_pack` (the
 *              pack a run files, `targetId` = the person, `propose-pack.ts`).
 *
 * The playbook is matched by its NAME, here only: when system playbooks ship
 * with a stable key, that key replaces the match in this one place.
 *
 * The pack read runs beside the playbook read, and the live read as soon as
 * the playbook is known; a read that fails fails the whole answer (never a
 * button drawn from half an answer).
 */

import {
  and,
  db as defaultDb,
  desc,
  drizzleSql,
  eq,
  inArray,
  playbooks,
  proposals,
  ProposalStatus,
} from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import { AccessContext, scopedDb } from "../../access/index.js";
import { findLiveRunWithoutSubject } from "../playbooks/live-run-of-subject.js";

/** The playbook "Analyze" runs, by name until it ships with a stable key. */
export const ANALYZE_POD_HEALTH_PLAYBOOK_NAME = "Analyze pod health";

/** A run of it is runnable from these statuses (a paused or archived one is not offered). */
const RUNNABLE_STATUSES = ["active", "draft"] as const;

export interface PodHealthAnalysis {
  playbook: { id: string; name: string } | null;
  live: { sessionId: string; runId: string | null; startedAt: string } | null;
  pack: { proposalId: string; createdAt: string; itemCount: number } | null;
}

interface Viewer {
  userId: string;
  agentUserId?: string | null;
  isHubProtocol?: boolean;
}

const iso = (v: Date | string | null | undefined): string =>
  v instanceof Date ? v.toISOString() : String(v ?? "");

/** The runnable "Analyze pod health" on the viewer's floor, or null. */
async function readAnalyzePlaybook(
  viewer: Viewer
): Promise<{ id: string; name: string } | null> {
  const rows = await scopedDb(AccessContext.from(viewer)).findMany<Playbook>(
    playbooks,
    {
      where: and(
        drizzleSql`lower(${playbooks.name}) = ${ANALYZE_POD_HEALTH_PLAYBOOK_NAME.toLowerCase()}`,
        inArray(playbooks.status, [...RUNNABLE_STATUSES])
      ),
      orderBy: [desc(playbooks.createdAt)],
      limit: 10,
    }
  );
  const chosen = rows.find((r) => r.status === "active") ?? rows[0];
  return chosen ? { id: chosen.id, name: chosen.name } : null;
}

/** The viewer's newest pending cleanup pack, or null. */
async function readPendingPack(
  userId: string,
  database: typeof defaultDb
): Promise<PodHealthAnalysis["pack"]> {
  const [row] = await database
    .select({
      id: proposals.id,
      createdAt: proposals.createdAt,
      // Only the count (rule read-performance): never the items themselves.
      itemCount: drizzleSql<number>`coalesce(jsonb_array_length(${proposals.data} -> 'items'), 0)::int`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "pod_hygiene"),
        eq(proposals.proposalType, "cleanup_pack"),
        eq(proposals.status, ProposalStatus.PENDING),
        eq(proposals.targetId, userId)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(1);
  return row
    ? {
        proposalId: row.id,
        createdAt: iso(row.createdAt),
        itemCount: Number(row.itemCount) || 0,
      }
    : null;
}

export async function readPodHealthAnalysis(
  viewer: Viewer,
  database: typeof defaultDb = defaultDb
): Promise<PodHealthAnalysis> {
  const playbookRead = readAnalyzePlaybook(viewer);
  const [playbook, live, pack] = await Promise.all([
    playbookRead,
    playbookRead.then(async (found) => {
      if (!found) return null;
      const run = await findLiveRunWithoutSubject({
        playbookId: found.id,
        userId: viewer.userId,
      });
      return run
        ? {
            sessionId: run.session.id,
            runId: run.run?.id ?? null,
            startedAt: iso(run.session.startedAt),
          }
        : null;
    }),
    readPendingPack(viewer.userId, database),
  ]);
  return { playbook, live, pack };
}
