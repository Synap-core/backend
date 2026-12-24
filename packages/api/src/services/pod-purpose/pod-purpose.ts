/**
 * THE DOOR of the pod's purpose (R4 wave 1, founder 17 Dec 2026): personal,
 * or a team pod for one company or project. It lives on the singleton
 * `pod_settings` blob (`purpose`), the no-new-table pattern of `managedBy`.
 *
 *  - Read: `readPodPurpose` (cached a minute: the MCP door reads it at every
 *    `initialize`, the governance seam at every `user_observation` write).
 *    The words an AI reads come from `podScopeText`, never from here.
 *  - Write: `setPodPurpose`, a pod admin's act in person (the router checks
 *    both: an agent never changes what a pod is for, since that would also
 *    change which of its own writes get reviewed). The cache is dropped on
 *    write, so this process sees it at once; another process within a minute.
 *  - The team-pod memory rule: on a `team` pod, a `user_observation` never
 *    auto-applies (`observationValidatedOnThisPod`, read by the governance
 *    seam for every door: MCP `remember_fact`, the IS's hub writes, capture).
 */
import { randomUUID } from "node:crypto";
import { createLogger } from "@synap-core/core";
import {
  cleanPodSubjectName,
  podScopeText,
  readPodPurpose as parsePodPurpose,
  suggestPodPurposeKind,
  type PodPurpose,
  type PodPurposeKind,
  type PodPurposeSource,
  type PodScopeText,
} from "@synap-core/types/pod-purpose";
import { db, drizzleSql, eq } from "@synap/database";
import { podSettings } from "@synap/database/schema";

const logger = createLogger({ module: "pod-purpose" });

export const POD_PURPOSE_SETTING = "purpose";

/** How long a read is kept: the MCP door reads it at every `initialize`. */
const CACHE_MS = 60_000;

let cache: { at: number; value: PodPurpose | null } | null = null;

/** Tests and the write door: the next read goes to the database. */
export function invalidatePodPurposeCache(): void {
  cache = null;
}

async function readRow(): Promise<{
  id: string;
  settings: Record<string, unknown>;
} | null> {
  const [row] = await db
    .select({ id: podSettings.id, settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return row
    ? { id: row.id, settings: (row.settings ?? {}) as Record<string, unknown> }
    : null;
}

/**
 * The stored purpose, or null when none is set. A FAILED read throws: the
 * caller decides what a failure means (the MCP door falls back to the unset
 * line; the governance seam proposes).
 */
export async function readPodPurpose(
  now: number = Date.now()
): Promise<PodPurpose | null> {
  if (cache && now - cache.at < CACHE_MS) return cache.value;
  const row = await readRow();
  const value = parsePodPurpose(row?.settings[POD_PURPOSE_SETTING]);
  cache = { at: now, value };
  return value;
}

export interface PodPurposeState {
  /** The stored purpose; null when not set. */
  purpose: PodPurpose | null;
  /** When unset: what the pod's facts suggest, for the admin to confirm. */
  suggested: PodPurposeKind | null;
  /** The words every connected AI reads (`podScopeText`). */
  scope: PodScopeText;
}

/** The purpose, the suggestion when unset, and the AI's words for it. */
export async function readPodPurposeState(): Promise<PodPurposeState> {
  const row = await readRow();
  const purpose = parsePodPurpose(row?.settings[POD_PURPOSE_SETTING]);
  return {
    purpose,
    suggested: purpose
      ? null
      : suggestPodPurposeKind({ managed: Boolean(row?.settings.managedBy) }),
    scope: podScopeText(purpose),
  };
}

export class PodPurposeInputError extends Error {}

/**
 * Set the purpose. The caller (`podPurpose.set`) has checked the pod admin
 * and the signed-in person. A team pod must name who it serves: without it
 * no AI could tell its work from any other. The value lands in ONE update
 * of the blob (`||` merge), never a read-modify-write of the whole row.
 */
export async function setPodPurpose(input: {
  userId: string;
  kind: PodPurposeKind;
  subjectName?: string | null;
  source: PodPurposeSource;
  now?: Date;
}): Promise<PodPurposeState> {
  const name = cleanPodSubjectName(input.subjectName);
  if (input.kind === "team" && !name) {
    throw new PodPurposeInputError(
      "A team pod names the company or project it serves."
    );
  }
  const purpose: PodPurpose = {
    kind: input.kind,
    ...(name ? { subject: { name } } : {}),
    setBy: input.userId,
    setAt: (input.now ?? new Date()).toISOString(),
    source: input.source,
  };
  const patch = { [POD_PURPOSE_SETTING]: purpose };
  const row = await readRow();
  if (row) {
    await db
      .update(podSettings)
      .set({
        settings: drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: input.now ?? new Date(),
      })
      .where(eq(podSettings.id, row.id));
  } else {
    await db.insert(podSettings).values({ id: randomUUID(), settings: patch });
  }
  invalidatePodPurposeCache();
  logger.info(
    { userId: input.userId, kind: input.kind, source: input.source },
    "pod purpose: set"
  );
  return readPodPurposeState();
}

/**
 * The scope text the MCP door puts first. Best-effort: a failed read gives
 * the unset text (today's words) and is logged; a handshake never fails on it.
 */
export async function podScopeForInstructions(): Promise<PodScopeText> {
  try {
    return podScopeText(await readPodPurpose());
  } catch (err) {
    logger.warn({ err }, "pod purpose: read failed, instructions say unset");
    return podScopeText(null);
  }
}

/**
 * THE TEAM-POD MEMORY RULE, at the governance seam (R4 rev 2: "instructions
 * are not enforcement"). `uo_validated === true` is the one signal that lets
 * a `user_observation` auto-apply (policy rung 2.6). On a team pod it reads
 * as `false`, so every observation about a member is filed for review, from
 * every door. A failed purpose read also reads `false`: a review is the safe
 * side, and the write itself would meet the same database.
 */
export async function observationValidatedOnThisPod(
  validated: boolean | undefined
): Promise<boolean | undefined> {
  if (validated !== true) return validated;
  try {
    return (await readPodPurpose())?.kind === "team" ? false : true;
  } catch (err) {
    logger.warn(
      { err },
      "pod purpose: read failed, a user_observation is proposed"
    );
    return false;
  }
}
