/**
 * `merge_playbooks` (cleanup pack v3, decision D1): the subject playbook (the
 * LOSER) overlaps `params.keepPlaybookId`. The winner is kept as it is and
 * the loser is ARCHIVED through the playbook door (`playbooks.archive`,
 * which also retires its activators), as the person approving. Nothing is
 * repointed: anything that still names the loser refuses the item instead.
 *
 *   inspect  the loser is live and the person's to change, the kept one is
 *            live and is another playbook; refuses while an ENABLED
 *            automation runs the loser (by id or name), or another live
 *            playbook follows it (a compiled `run_ended` link or a declared
 *            one) or uses it as a step. Measures the overlap itself: subject
 *            kind, step overlap, runs of each.
 *   apply    `playbooks.archive`; the loser's status before it is kept.
 *   revert   `playbooks.update` back to that status, while it is still
 *            archived.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  ne,
  inArray,
  drizzleSql,
  automations,
  playbookAutomations,
  playbookRuns,
  playbooks,
} from "@synap/database";
import type { CleanupItemFact } from "@synap-core/types/pod-hygiene";
import type { Context } from "../../../context.js";
import { readPlaybookProcess } from "../../../schemas/playbook-process.js";
import { assertWorkspaceWrite } from "../../../utils/workspace-write-access.js";
import { LINK_ROLE } from "../../playbooks/playbook-automation-links.js";
import { STARTER_AUTOMATION_ROLE } from "@synap-core/types/processes";
import { linkRefsOf } from "../../playbooks/playbook-links.js";
import { registerCleanupAction } from "./registry.js";

const iso = (value: Date | string): string => new Date(value).toISOString();

type PlaybookStatus = "draft" | "active" | "paused" | "archived";

/** What the undo needs: the status the loser had before it was archived. */
export interface MergePlaybooksMaterialized {
  playbookId: string;
  priorStatus: Exclude<PlaybookStatus, "archived">;
}

async function canWrite(
  userId: string,
  row: { workspaceId: string | null; ownerId: string }
): Promise<boolean> {
  try {
    await assertWorkspaceWrite(db, userId, row);
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

/** The tRPC caller of the playbook door, as `userId` (loaded late: no import cycle). */
async function playbookDoor(userId: string) {
  const { playbooksRouter } = await import("../../../routers/playbooks.js");
  return playbooksRouter.createCaller({
    db,
    authenticated: true as const,
    userId,
  } as unknown as Context);
}

/** PURE: the stage names of a playbook, normalised, each once. */
function stepNames(stages: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(stages)) return out;
  for (const s of stages) {
    const o = (s ?? {}) as { name?: unknown; key?: unknown };
    const name =
      typeof o.name === "string" && o.name.trim()
        ? o.name
        : typeof o.key === "string"
          ? o.key
          : "";
    const n = name.trim().toLowerCase();
    if (n) out.add(n);
  }
  return out;
}

/** PURE: the share of steps two playbooks have in common (Jaccard), or null. */
export function stepOverlap(a: unknown, b: unknown): number | null {
  const x = stepNames(a);
  const y = stepNames(b);
  if (x.size === 0 || y.size === 0) return null;
  let shared = 0;
  for (const n of x) if (y.has(n)) shared++;
  return Math.round((shared / (x.size + y.size - shared)) * 100) / 100;
}

function subjectKindOf(subjectProfile: unknown): string | null {
  const slug = (subjectProfile as { profileSlug?: unknown } | null)
    ?.profileSlug;
  return typeof slug === "string" && slug ? slug : null;
}

/** PURE: does a stage list `use` this playbook? */
function usesPlaybook(stages: unknown, playbookId: string): boolean {
  if (!Array.isArray(stages)) return false;
  return stages.some(
    (s) =>
      (s as { uses?: { playbookId?: unknown } } | null)?.uses?.playbookId ===
      playbookId
  );
}

/**
 * Why archiving `loser` would break something that still runs it, or null.
 * The loser's OWN automations (its activators, links and flow) are not
 * dependents: the archive retires them.
 */
async function liveDependent(loser: {
  id: string;
  name: string;
}): Promise<string | null> {
  // 1. An enabled automation whose flow runs it, by id or by name.
  const [runner] = await db
    .select({ name: automations.name })
    .from(automations)
    .where(
      and(
        eq(automations.status, "active"),
        drizzleSql`not exists (select 1 from ${playbookAutomations}
          where ${playbookAutomations.automationId} = ${automations.id}
            and ${playbookAutomations.playbookId} = ${loser.id}
            and ${playbookAutomations.role} is distinct from ${STARTER_AUTOMATION_ROLE})`,
        drizzleSql`exists (
          select 1 from jsonb_array_elements(coalesce(${automations.flowDefinition} -> 'nodes', '[]'::jsonb)) n
          where n ->> 'type' = 'playbook_run'
            and (n -> 'data' ->> 'playbookId' = ${loser.id}
              or lower(n -> 'data' ->> 'playbookName') = ${loser.name.toLowerCase()})
        )`
      )
    )
    .limit(1);
  if (runner) return `An enabled automation runs it: ${runner.name}`;

  // 2. Another playbook's compiled link: "when a run of <loser> ends".
  const [follower] = await db
    .select({ name: playbooks.name })
    .from(playbookAutomations)
    .innerJoin(
      automations,
      eq(automations.id, playbookAutomations.automationId)
    )
    .innerJoin(playbooks, eq(playbooks.id, playbookAutomations.playbookId))
    .where(
      and(
        eq(playbookAutomations.role, LINK_ROLE),
        eq(automations.status, "active"),
        ne(playbookAutomations.playbookId, loser.id),
        drizzleSql`${automations.triggerConfig} -> 'filters' ->> 'playbookId' = ${loser.id}`
      )
    )
    .limit(1);
  if (follower) return `${follower.name} starts when it ends`;

  // 3. Another live playbook that declares a link to it, or uses it as a step.
  // Only the candidates, and only the keys read (`linkRefsOf` and the step
  // rule decide; the prefilter just keeps the read small).
  const others = await db
    .select({
      name: playbooks.name,
      activators: drizzleSql<unknown>`${playbooks.subjectProfile} -> 'activators'`,
      stages: playbooks.stages,
    })
    .from(playbooks)
    .where(
      and(
        ne(playbooks.status, "archived"),
        ne(playbooks.id, loser.id),
        drizzleSql`((${playbooks.subjectProfile} -> 'activators')::text like '%run_ended%'
          or ${playbooks.stages}::text like ${`%${loser.id}%`})`
      )
    );
  const name = loser.name.toLowerCase();
  for (const p of others) {
    const refs = linkRefsOf(
      readPlaybookProcess({ activators: p.activators ?? [] }).activators
    );
    if (refs.some((r) => r === loser.id || r.toLowerCase() === name)) {
      return `${p.name} starts when it ends`;
    }
    if (usesPlaybook(p.stages, loser.id)) return `${p.name} uses it as a step`;
  }
  return null;
}

registerCleanupAction<"merge_playbooks">({
  action: "merge_playbooks",

  async inspect({ ownerUserId, subjectId, params }) {
    const keepId = params?.keepPlaybookId;
    if (typeof keepId !== "string" || keepId === "") {
      return { ok: false, reason: "Name the playbook it folds into" };
    }
    if (keepId === subjectId) {
      return { ok: false, reason: "A playbook cannot fold into itself" };
    }
    const rows = await db
      .select({
        id: playbooks.id,
        name: playbooks.name,
        workspaceId: playbooks.workspaceId,
        createdBy: playbooks.createdBy,
        status: playbooks.status,
        subjectProfile: playbooks.subjectProfile,
        stages: playbooks.stages,
        createdAt: playbooks.createdAt,
        updatedAt: playbooks.updatedAt,
      })
      .from(playbooks)
      .where(inArray(playbooks.id, [subjectId, keepId]));
    const loser = rows.find((r) => r.id === subjectId);
    const keep = rows.find((r) => r.id === keepId);
    if (!loser) return { ok: false, reason: "No such playbook" };
    if (loser.status === "archived") {
      return { ok: false, reason: "Already archived" };
    }
    if (!keep || keep.status === "archived") {
      return { ok: false, reason: "The playbook it folds into is gone" };
    }
    if (
      !(await canWrite(ownerUserId, {
        workspaceId: loser.workspaceId ?? null,
        ownerId: loser.createdBy,
      }))
    ) {
      return { ok: false, reason: "This person cannot change this playbook" };
    }
    const dependent = await liveDependent(loser);
    if (dependent) return { ok: false, reason: dependent };

    const runs = await db
      .select({
        playbookId: playbookRuns.playbookId,
        n: drizzleSql<number>`count(*)::int`,
      })
      .from(playbookRuns)
      .where(inArray(playbookRuns.playbookId, [loser.id, keep.id]))
      .groupBy(playbookRuns.playbookId);
    const runsOf = (id: string) =>
      Number(runs.find((r) => r.playbookId === id)?.n ?? 0);
    const lk = subjectKindOf(loser.subjectProfile);
    const kk = subjectKindOf(keep.subjectProfile);
    const facts: CleanupItemFact[] = [
      { key: "sameSubjectKind", value: lk && kk ? (lk === kk ? 1 : 0) : null },
      { key: "stepOverlap", value: stepOverlap(loser.stages, keep.stages) },
      {
        key: "sameSpace",
        value:
          (loser.workspaceId ?? null) === (keep.workspaceId ?? null) ? 1 : 0,
      },
      { key: "runs", value: runsOf(loser.id) },
      { key: "keptRuns", value: runsOf(keep.id) },
    ];
    return {
      ok: true,
      subjectName: loser.name,
      evidence: {
        createdAt: iso(loser.createdAt),
        lastActivityAt: iso(loser.updatedAt),
        facts,
      },
      snapshot: { updatedAt: iso(loser.updatedAt) },
      params: { keepPlaybookId: keep.id, keepName: keep.name },
    };
  },

  async apply(item, ctx) {
    const [row] = await db
      .select({ status: playbooks.status })
      .from(playbooks)
      .where(eq(playbooks.id, item.subject.id));
    if (!row) throw new Error("No such playbook");
    if (row.status === "archived") throw new Error("Already archived");
    const door = await playbookDoor(ctx.approverUserId);
    const result = await door.archive({ id: item.subject.id });
    if (result.status !== "archived") {
      throw new Error("The archive went to review instead of applying");
    }
    const materialized: MergePlaybooksMaterialized = {
      playbookId: item.subject.id,
      priorStatus: row.status as MergePlaybooksMaterialized["priorStatus"],
    };
    return { materialized };
  },

  async revert(item, materialized, ctx) {
    const m = materialized as Partial<MergePlaybooksMaterialized> | null;
    if (
      !m ||
      m.playbookId !== item.subject.id ||
      (m.priorStatus !== "draft" &&
        m.priorStatus !== "active" &&
        m.priorStatus !== "paused")
    ) {
      throw new Error("Nothing was recorded to undo this archive");
    }
    const [row] = await db
      .select({ status: playbooks.status })
      .from(playbooks)
      .where(eq(playbooks.id, m.playbookId));
    if (!row) throw new Error("The playbook no longer exists");
    if (row.status !== "archived") {
      throw new Error(`It is no longer archived (now ${row.status})`);
    }
    const door = await playbookDoor(ctx.approverUserId);
    const result = await door.update({
      id: m.playbookId,
      status: m.priorStatus,
    });
    if (result.status !== "updated") {
      throw new Error("The change went to review instead of applying");
    }
  },
});
