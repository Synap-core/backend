/**
 * `inspect` for the four v2 actions, so an agent may file them through
 * `pod_hygiene.propose_pack` measured by the SAME rules the cron files them
 * by (`../cleanup-pack.ts`). One subject at a time, as the person it is for.
 *
 * Inspect only: these actions keep their own apply in the executor's switch
 * (`executors/pod-hygiene.ts`), which re-validates them at approval exactly as
 * it does a cron-filed item. They are NOT registered in the action registry —
 * registering one would hand its approval to a handler.
 *
 * Built per filing (`createScanInspectors(now)`): the never-run automation
 * read is a pod-wide scan, made once per filing however many automations it
 * names.
 */

import {
  db,
  and,
  eq,
  isNull,
  focusSessions,
  profiles,
  entities,
  workspaces,
  users,
  ProfileScope,
} from "@synap/database";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import type { V2CleanupPackAction } from "@synap-core/types/pod-hygiene";
import { sessionKindWhere } from "../../focus-sessions/session-kind.js";
import { owedAsks } from "../../discover/loose-ends.js";
import { findZeroRunAutomations } from "../../proposals/automation-health.js";
import {
  ASK_SETTLED_SESSION_STATUSES,
  ENDED_ASK_DAYS,
  KIND_MIN_AGE_DAYS,
  STALE_SESSION_DAYS,
  preflightKindItem,
} from "../cleanup-pack.js";
import { profilesWithPendingRetire } from "../retire-profile.js";
import type { CleanupInspectInput, CleanupInspection } from "./registry.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (value: Date | string): string => new Date(value).toISOString();

type ScanInspector<A extends V2CleanupPackAction> = (
  input: CleanupInspectInput<A>
) => Promise<CleanupInspection<A>>;

export type ScanInspectors = {
  [A in V2CleanupPackAction]: ScanInspector<A>;
};

const EMPTY = {} as Record<string, never>;

export function createScanInspectors(now: Date): ScanInspectors {
  const olderThan = (at: Date | string, days: number) =>
    new Date(at).getTime() < now.getTime() - days * DAY_MS;
  let zeroRun: ReturnType<typeof findZeroRunAutomations> | null = null;

  return {
    async close_session({ ownerUserId, subjectId }) {
      const [s] = await db
        .select({
          userId: focusSessions.userId,
          title: focusSessions.title,
          goal: focusSessions.goal,
          status: focusSessions.status,
          createdAt: focusSessions.createdAt,
          updatedAt: focusSessions.updatedAt,
        })
        .from(focusSessions)
        .where(and(eq(focusSessions.id, subjectId), sessionKindWhere("work")));
      if (!s || s.userId !== ownerUserId) {
        return { ok: false, reason: "No such work session of this person" };
      }
      if (s.status !== "stale") {
        return { ok: false, reason: `Not idle: it is ${s.status}` };
      }
      if (!olderThan(s.updatedAt, STALE_SESSION_DAYS)) {
        return {
          ok: false,
          reason: `Active in the last ${STALE_SESSION_DAYS} days`,
        };
      }
      return {
        ok: true,
        subjectName: resolveSessionTitle(s),
        evidence: {
          createdAt: iso(s.createdAt ?? s.updatedAt),
          lastActivityAt: iso(s.updatedAt),
        },
        snapshot: { updatedAt: iso(s.updatedAt) },
        params: EMPTY,
      };
    },

    async withdraw_ask({ ownerUserId, subjectId, qualifier }) {
      if (!qualifier) return { ok: false, reason: "Name the ask by its key" };
      const [s] = await db
        .select({
          userId: focusSessions.userId,
          title: focusSessions.title,
          goal: focusSessions.goal,
          status: focusSessions.status,
          createdAt: focusSessions.createdAt,
          updatedAt: focusSessions.updatedAt,
          expectedOutputs: focusSessions.expectedOutputs,
        })
        .from(focusSessions)
        .where(eq(focusSessions.id, subjectId));
      if (!s || s.userId !== ownerUserId) {
        return { ok: false, reason: "No such session of this person" };
      }
      if (!ASK_SETTLED_SESSION_STATUSES.includes(s.status)) {
        return { ok: false, reason: "Its session has not ended or gone idle" };
      }
      if (!olderThan(s.updatedAt, ENDED_ASK_DAYS)) {
        return {
          ok: false,
          reason: `Its session was active less than ${ENDED_ASK_DAYS} days ago`,
        };
      }
      const ask = owedAsks(s.expectedOutputs).find((a) => a.key === qualifier);
      if (!ask) return { ok: false, reason: "No longer owed" };
      return {
        ok: true,
        subjectName: `${ask.label} · ${resolveSessionTitle(s)}`,
        evidence: {
          createdAt: iso(ask.owedSince ?? s.createdAt ?? s.updatedAt),
          lastActivityAt: iso(s.updatedAt),
        },
        snapshot: { updatedAt: iso(s.updatedAt) },
        params: EMPTY,
      };
    },

    async archive_automation({ ownerUserId, subjectId }) {
      zeroRun ??= findZeroRunAutomations(now);
      const finding = (await zeroRun).find((f) => f.automationId === subjectId);
      if (!finding) {
        return {
          ok: false,
          reason: "Not an enabled automation past its grace that never ran",
        };
      }
      // An agent's automation is its maker's to tidy (the cron's rule).
      const [author] = await db
        .select({ type: users.userType, maker: users.createdByUserId })
        .from(users)
        .where(eq(users.id, finding.createdBy));
      const owner = author?.type === "agent" ? author.maker : finding.createdBy;
      if (owner !== ownerUserId) {
        return { ok: false, reason: "Not this person's automation" };
      }
      return {
        ok: true,
        subjectName: finding.name,
        evidence: { createdAt: finding.createdAt, lastActivityAt: null },
        snapshot: { updatedAt: finding.createdAt },
        params: EMPTY,
      };
    },

    async retire_profile({ ownerUserId, subjectId }) {
      const [k] = await db
        .select({
          id: profiles.id,
          displayName: profiles.displayName,
          scope: profiles.scope,
          userId: profiles.userId,
          workspaceId: profiles.workspaceId,
          ownerId: workspaces.ownerId,
          isActive: profiles.isActive,
          profileKind: profiles.profileKind,
          createdAt: profiles.createdAt,
          updatedAt: profiles.updatedAt,
        })
        .from(profiles)
        .leftJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
        .where(eq(profiles.id, subjectId));
      if (!k || !k.isActive || k.profileKind !== "kind") {
        return { ok: false, reason: "No such active kind" };
      }
      if (k.scope === ProfileScope.SYSTEM) {
        return { ok: false, reason: "A system kind is never retired" };
      }
      const owner = k.workspaceId
        ? k.ownerId
        : k.scope === "user"
          ? k.userId
          : null;
      if (!owner || owner !== ownerUserId) {
        return { ok: false, reason: "Not this person's kind" };
      }
      if (!olderThan(k.createdAt, KIND_MIN_AGE_DAYS)) {
        return {
          ok: false,
          reason: `Created less than ${KIND_MIN_AGE_DAYS} days ago`,
        };
      }
      const [live] = await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.profileId, k.id), isNull(entities.deletedAt)))
        .limit(1);
      if (live) return { ok: false, reason: "It still has records" };
      if ((await profilesWithPendingRetire([k.id])).has(k.id)) {
        return { ok: false, reason: "A retire of it already waits for review" };
      }
      const item = await preflightKindItem({
        profileId: k.id,
        name: k.displayName,
        ownerUserId: owner,
        createdAt: iso(k.createdAt),
        updatedAt: iso(k.updatedAt),
      });
      if (!item) {
        return { ok: false, reason: "Its retire preflight would refuse it" };
      }
      return {
        ok: true,
        subjectName: item.subject.name,
        evidence: item.evidence,
        snapshot: item.snapshot,
        params: EMPTY,
      };
    },
  };
}

/** The v2 actions an agent may file, inspected by the scan's own rules. */
export function isScanAction(action: string): action is V2CleanupPackAction {
  return (
    action === "close_session" ||
    action === "withdraw_ask" ||
    action === "archive_automation" ||
    action === "retire_profile"
  );
}
