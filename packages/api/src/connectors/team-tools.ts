/**
 * "Outils proposés à l'équipe": which tools the pod's owner or admin lets the
 * team connect their own accounts to (founder, 29 Dec 2026, "exactly like
 * Claude does for companies").
 *
 * Storage: the singleton `pod_settings.settings.teamTools` (no new table; the
 * same locked read-modify-write as `services/dictation/settings.ts`). The
 * write replaces only that key and records `connector.offer_update.completed`
 * (a logged fact) in the same transaction.
 *
 * THE RULE, one place:
 *  - never set  = every tool is offered, exactly as before this setting existed;
 *  - set        = a member may START a connection only to an offered provider;
 *  - owner and admin are never blocked;
 *  - a connection already made keeps working and stays listed (this door
 *    never touches the broker's connections; `visibleProviders` keeps them).
 *
 * The check is a SERVER one: `POST /connectors/connect`, `POST
 * /connectors/session` and the `connectors.session` mutation call
 * {@link teamToolRefusal}; the screens only draw what the server answers.
 */

import { db, drizzleSql, eq } from "@synap/database";
import { podSettings } from "@synap/database/schema";
import type { TeamToolsSetting } from "@synap/database/schema";
import { recordLogOnly } from "@synap/events";
import { isPodAdmin } from "../utils/workspace-role.js";

/** The refusal's own machine code (REST `code`, tRPC `data.reasonCode`). */
export const TOOL_NOT_OFFERED = "TOOL_NOT_OFFERED" as const;

/** Most tools one pod can offer, and the longest provider key kept. */
export const TEAM_TOOLS_MAX = 500;
export const TEAM_TOOL_KEY_MAX = 200;

export interface TeamToolsState {
  /** False = never set: every tool is offered. */
  restricted: boolean;
  /** The offered provider keys (meaningful only when `restricted`). */
  offered: string[];
  changedBy: string | null;
  changedAt: string | null;
}

function stateOf(stored: TeamToolsSetting | undefined): TeamToolsState {
  if (!stored || !Array.isArray(stored.offered)) {
    return { restricted: false, offered: [], changedBy: null, changedAt: null };
  }
  return {
    restricted: true,
    offered: [...stored.offered],
    changedBy: stored.changedBy ?? null,
    changedAt: stored.changedAt ?? null,
  };
}

/** Provider keys, trimmed, empty and over-long ones dropped, de-duplicated, sorted. */
export function cleanOffered(keys: readonly string[]): string[] {
  const kept = new Set<string>();
  for (const raw of keys) {
    const key = raw.trim();
    if (key && key.length <= TEAM_TOOL_KEY_MAX && key !== "*") kept.add(key);
  }
  return [...kept].sort();
}

/** Read the setting. A FAILED read throws: never "everything offered". */
export async function readTeamTools(): Promise<TeamToolsState> {
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return stateOf(row?.settings?.teamTools);
}

/**
 * Set the offered list (`null` = offer every tool again: the key is removed).
 * The caller has checked the pod admin; this stores and records who did it.
 */
export async function updateTeamTools(
  changedBy: string,
  offered: readonly string[] | null
): Promise<TeamToolsState> {
  const next = offered === null ? null : cleanOffered(offered);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: podSettings.id, settings: podSettings.settings })
      .from(podSettings)
      .orderBy(podSettings.createdAt)
      .limit(1)
      .for("update");
    const before = stateOf(row?.settings?.teamTools);
    const stored: TeamToolsSetting | undefined =
      next === null
        ? undefined
        : { offered: next, changedBy, changedAt: new Date().toISOString() };
    if (row) {
      await tx
        .update(podSettings)
        .set({
          settings: stored
            ? drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify({ teamTools: stored })}::jsonb`
            : drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) - 'teamTools'`,
          updatedAt: new Date(),
        })
        .where(eq(podSettings.id, row.id));
    } else if (stored) {
      await tx.insert(podSettings).values({ settings: { teamTools: stored } });
    }
    await recordLogOnly(tx, {
      type: "connector.offer_update.completed",
      subjectType: "connector",
      subjectId: "team-tools",
      userId: changedBy,
      data: {
        offered: next,
        before: before.restricted ? before.offered : null,
      },
    });
    return stateOf(stored);
  });
}

/** Is this provider offered under `state`? (A pod that never set it offers all.) */
export function isOffered(state: TeamToolsState, provider: string): boolean {
  return !state.restricted || state.offered.includes(provider);
}

/**
 * Why this person may NOT start a connection to `provider`, or null. Owner
 * and admin are never refused. `*` (the broker's own picker, which lists
 * every integration) is refused to a member of a pod that chose its tools:
 * they name one of the offered tools instead.
 */
export async function teamToolRefusal(
  userId: string,
  provider: string | null | undefined
): Promise<{ error: string; code: typeof TOOL_NOT_OFFERED } | null> {
  const state = await readTeamTools();
  if (!state.restricted) return null;
  const key = (provider ?? "").trim();
  if (key && key !== "*" && state.offered.includes(key)) return null;
  if (await isPodAdmin(userId)) return null;
  return {
    code: TOOL_NOT_OFFERED,
    error:
      key && key !== "*"
        ? `Your team has not offered ${key} yet. Ask a pod admin to switch it on in Sources.`
        : "Your team chose which tools you can connect. Pick one of them, or ask a pod admin to offer more in Sources.",
  };
}

/**
 * The providers a person may see: the offered ones, plus any they already
 * connected (an account already made stays listed and keeps working). The
 * whole list when the pod never chose, or for a pod admin.
 */
export function visibleProviders<T extends { id: string; connected: boolean }>(
  providers: readonly T[],
  state: TeamToolsState,
  admin: boolean
): T[] {
  if (!state.restricted || admin) return [...providers];
  return providers.filter((p) => p.connected || state.offered.includes(p.id));
}
