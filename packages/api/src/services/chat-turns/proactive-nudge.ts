/**
 * The nudge density the AI turn runs with. The pod-wide default is stored as
 * low/medium/high (`pod_settings.proactiveDefaults`); the workspace setting and
 * the intelligence hub speak minimal/balanced/proactive. This maps the pod
 * value onto the hub's vocabulary and lets the workspace's own value win.
 */
import { db, eq } from "@synap/database";
import { workspaces, podSettings } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "turn-proactive-nudge" });

export type HubNudgeDensity = "minimal" | "balanced" | "proactive";

const POD_TO_HUB: Record<string, HubNudgeDensity> = {
  low: "minimal",
  medium: "balanced",
  high: "proactive",
};

const HUB_VALUES = new Set<string>(["minimal", "balanced", "proactive"]);

/** Workspace value (hub vocabulary) wins over the pod value (low/medium/high). */
export function resolveNudgeDensity(
  workspaceValue: unknown,
  podValue: unknown
): HubNudgeDensity | undefined {
  if (typeof workspaceValue === "string" && HUB_VALUES.has(workspaceValue)) {
    return workspaceValue as HubNudgeDensity;
  }
  if (typeof podValue === "string") return POD_TO_HUB[podValue];
  return undefined;
}

/**
 * `workspaceSettings` for the hub request: only `proactiveAi.nudgeDensity`,
 * resolved. Undefined when nothing is set or a read fails (the hub then keeps
 * its own default; a turn is never refused over a nudge setting).
 */
export async function proactiveWorkspaceSettingsForTurn(
  workspaceId: string | null | undefined
): Promise<Record<string, unknown> | undefined> {
  try {
    const [pod] = await db
      .select({ settings: podSettings.settings })
      .from(podSettings)
      .orderBy(podSettings.createdAt)
      .limit(1);
    const podDensity = (
      pod?.settings as { proactiveDefaults?: { nudgeDensity?: unknown } } | null
    )?.proactiveDefaults?.nudgeDensity;
    let wsDensity: unknown;
    if (workspaceId) {
      const ws = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, workspaceId),
        columns: { settings: true },
      });
      wsDensity = (
        ws?.settings as { proactiveAi?: { nudgeDensity?: unknown } } | null
      )?.proactiveAi?.nudgeDensity;
    }
    const nudgeDensity = resolveNudgeDensity(wsDensity, podDensity);
    return nudgeDensity ? { proactiveAi: { nudgeDensity } } : undefined;
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "Could not read the nudge density; the hub keeps its default"
    );
    return undefined;
  }
}
