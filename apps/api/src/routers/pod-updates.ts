/**
 * Pod updates — `/api/pod-updates/*`. The owner's auto-update setting (U3)
 * and the last update outcome (U4). Decisions live here; Postgres and the
 * file read are wired in `pod-updates-deps.ts`, so the tests drive the real
 * routes with fake dependencies.
 *
 *   GET /           session            → { settings, lastUpdate, host, canEdit, cpLinked }
 *   PUT /settings   session, pod admin → { auto?, channel? } → same shape
 *
 * A saved setting is also written to the host's setting file
 * (`state/update-setting/updates.json`), which the host's update timer
 * follows. The DB stays the truth: a failed file write is logged and the save
 * still succeeds (the 10-minute reconcile writes it again).
 *
 * The CP reads the same facts, without a session, from the `updates` section
 * of `GET /api/provision/status` (see `pod-updates/index.ts`).
 */

import { Hono, type Context, type MiddlewareHandler } from "hono";
import {
  buildPodUpdatesStatus,
  parseUpdateSettingsPatch,
  resolvePodUpdateSettings,
  type HostAutoUpdateRead,
  type LastUpdateRead,
  type PodUpdateSettings,
} from "../pod-updates/index.js";

export interface PodUpdatesDeps {
  authenticate: MiddlewareHandler[];
  /** `users.id` for the session's identity, or null. */
  resolveUserId(identityId: string): Promise<string | null>;
  isPodAdmin(userId: string): Promise<boolean>;
  /** Raw `pod_settings.settings.updates`. Throws on a failed read. */
  readSettingsRaw(): Promise<unknown>;
  /** `isLabPod()`: a lab's default channel is fast. Absent = not a lab. */
  lab?: boolean;
  /** Persists the FULL effective setting (never a partial). */
  writeSettings(next: PodUpdateSettings): Promise<void>;
  readLastUpdate(): Promise<LastUpdateRead>;
  /** `state/auto-update.json`: what the host does about it. */
  readHostAutoUpdate(): Promise<HostAutoUpdateRead>;
  /** Writes the host's setting file. Throws on failure. */
  writeHostSetting(
    setting: PodUpdateSettings & { explicit: boolean }
  ): Promise<void>;
  /**
   * Whether this pod has a Control Plane link (its operator watches its host
   * through the CP's health poll). Optional: absent or throwing = not linked.
   */
  readCpLinked?(): Promise<boolean>;
  warn(obj: Record<string, unknown>, msg: string): void;
  audit(entry: {
    userId: string;
    change: string;
    data?: Record<string, unknown>;
  }): Promise<void>;
}

/**
 * The ONE writer of the pod's update setting: the owner's `PUT /settings` and
 * the Control Plane's signed door (`POST /api/provision/update-settings`) both
 * land here, so there is no second writer. Stores the full effective setting,
 * then writes the host's setting file from it (explicit: someone just chose).
 * Returns null when the stored setting cannot be read (nothing is written).
 * A failed host-file write never fails the save: the reconcile retries.
 */
export async function applyPodUpdateSettings(
  deps: Pick<
    PodUpdatesDeps,
    "readSettingsRaw" | "writeSettings" | "writeHostSetting" | "warn" | "lab"
  >,
  patch: Partial<PodUpdateSettings>
): Promise<{ previous: PodUpdateSettings; next: PodUpdateSettings } | null> {
  let previous;
  try {
    previous = resolvePodUpdateSettings(await deps.readSettingsRaw(), {
      lab: deps.lab ?? false,
    });
  } catch {
    return null;
  }
  const next: PodUpdateSettings = {
    auto: patch.auto ?? previous.auto,
    channel: patch.channel ?? previous.channel,
  };
  await deps.writeSettings(next);
  // The host follows the stored value, so the file is written from it.
  try {
    await deps.writeHostSetting(resolvePodUpdateSettings(next));
  } catch (err) {
    deps.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "Pod update setting saved, but the host's setting file could not be written (the reconcile retries within 10 min)"
    );
  }
  return { previous, next };
}

export function createPodUpdatesRouter(deps: PodUpdatesDeps) {
  const router = new Hono();
  router.use("*", ...deps.authenticate);

  async function caller(c: Context) {
    const identityId = c.get("userId" as never) as string | undefined;
    if (!identityId) return null;
    return deps.resolveUserId(identityId);
  }

  async function view(userId: string) {
    const [status, canEdit, cpLinked] = await Promise.all([
      buildPodUpdatesStatus(deps),
      deps.isPodAdmin(userId),
      (deps.readCpLinked?.() ?? Promise.resolve(false)).catch(() => false),
    ]);
    // Pod admin's wording only (not on the CP's status payload): a linked pod's
    // host faults reach its operator through the CP's poll.
    return { ...status, canEdit, cpLinked };
  }

  router.get("/", async (c) => {
    const userId = await caller(c);
    if (!userId) return c.json({ error: "unauthorized" }, 401);
    const body = await view(userId);
    // A failed settings read is a 503, never the default rendered as truth.
    if (body.settingsRead === "failed") {
      return c.json({ error: "settings_unavailable", ...body }, 503);
    }
    return c.json(body);
  });

  router.put("/settings", async (c) => {
    const patch = parseUpdateSettingsPatch(
      await c.req.json().catch(() => null)
    );
    if (!patch) return c.json({ error: "invalid_request" }, 400);
    const userId = await caller(c);
    if (!userId) return c.json({ error: "unauthorized" }, 401);
    if (!(await deps.isPodAdmin(userId))) {
      return c.json({ error: "forbidden" }, 403);
    }
    const applied = await applyPodUpdateSettings(deps, patch);
    if (!applied) return c.json({ error: "settings_unavailable" }, 503);
    const { previous, next } = applied;
    await deps.audit({
      userId,
      change: "pod_updates.settings_changed",
      data: {
        from: { auto: previous.auto, channel: previous.channel },
        to: next,
      },
    });
    return c.json(await view(userId));
  });

  return router;
}
