/**
 * The one door that changes the proof-of-presence mode, and its notice to the
 * pod admins (W3 slice 3). Kept apart from `mode.ts`, which every gated call
 * reads, so the read path imports no notification graph.
 */
import { createLogger } from "@synap-core/core";
import {
  PRESENCE_ENFORCE_MIN_WAYS,
  PRESENCE_NEEDS_TWO_WAYS,
  PRESENCE_REQUIRED,
  presenceRequestSubject,
  presenceWaysIn,
  type PresenceProof,
} from "@synap-core/types/presence";
import { db, podAdmins } from "@synap/database";
import { TRPCError } from "@trpc/server";
import { NotificationService } from "../../notifications/NotificationService.js";
import { auditLog } from "../../utils/audit-log.js";
import { assertPresenceForRequest, presenceRequiredMessage } from "./gate.js";
import { presenceFactorCounts } from "./proof.js";
import {
  readPresenceMode,
  recordModeChange,
  writePresenceMode,
  type PresenceMode,
  type PresenceModeState,
} from "./mode.js";

const logger = createLogger({ module: "presence-mode" });

/**
 * THE door that tells every pod admin: a change to the proof of presence, and
 * by whom (`security.presence_mode_changed`,
 * `security.presence_sensitivity_changed`), or what a start did with the
 * built-in tools (`system.built_in_tools`) or that people wait for a role
 * (`roles.to_answer`), nobody's act. A `notify` rule tells
 * one owner of one thing, so it cannot. A notice that cannot be written is
 * logged as an error; what it tells of stands.
 */
export async function notifyPodAdmins(
  args: {
    data: Record<string, unknown>;
    /** What opens from the notice, and the words per admin (their language). */
    workspaceUrl?: string;
    dataFor?: (userId: string) => Promise<Record<string, unknown>>;
  } & (
    | {
        type:
          | "security.presence_mode_changed"
          | "security.presence_sensitivity_changed";
        byUserId: string;
      }
    | {
        type: "system.built_in_tools" | "roles.to_answer";
        byUserId?: undefined;
      }
  )
): Promise<void> {
  const { type, byUserId } = args;
  try {
    // THE reader of the pod role (R3 W2). The notice is still homed in the
    // Pod Admin space until it is retired (W5: pod-level).
    const { spaceId, admins } = await podAdmins(db);
    if (!spaceId) return;
    for (const admin of admins) {
      await NotificationService.create({
        type,
        workspaceId: spaceId,
        userId: admin.userId,
        sourceType: "system",
        ...(args.workspaceUrl ? { workspaceUrl: args.workspaceUrl } : {}),
        ...(byUserId
          ? { sourceId: byUserId, data: { ...args.data, byUserId } }
          : {
              data: args.dataFor ? await args.dataFor(admin.userId) : args.data,
            }),
      });
    }
  } catch (err) {
    logger.error(
      { err, byUserId, type },
      "the pod admins could not be notified"
    );
  }
}

/** Tell every pod admin the proof of presence was switched OFF (back to `report`). */
export async function notifyAdminsPresenceOff(byUserId: string): Promise<void> {
  await notifyPodAdmins({
    type: "security.presence_mode_changed",
    byUserId,
    data: { mode: "report" },
  });
}

/** The refusal of turning `enforce` on with fewer than two ways in. */
export const PRESENCE_ENFORCE_NEEDS_TWO_WAYS_MESSAGE =
  "Add a second way to confirm it is you first (an authenticator app or recovery codes), so losing your passkey never locks you out.";

/**
 * The one door that changes the mode (`presence.setMode`; the caller has
 * checked the pod admin and the signed-in person). ON (`enforce`) needs no
 * proof (it only takes power away), but turning it on from `report` needs
 * two ways in for the admin who does it (the recovery ladder, founder, 6 Nov
 * 2026): one lost passkey must not lock them out. Choosing `enforce` while it
 * is already in force (the default) changes nothing and is never refused.
 * OFF (`report`) needs a proof of presence for
 * `presence_mode:report` in EVERY mode, is recorded (`presence.mode_changed`)
 * and announced to every pod admin. An operator env floor cannot be switched
 * off here.
 */
export async function changePresenceMode(args: {
  userId: string;
  mode: PresenceMode;
  proof?: PresenceProof | null;
}): Promise<PresenceModeState> {
  const current = await readPresenceMode();
  if (args.mode === "enforce" && current.mode === "report") {
    const counts = await presenceFactorCounts(args.userId);
    if (presenceWaysIn(counts) < PRESENCE_ENFORCE_MIN_WAYS) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: PRESENCE_ENFORCE_NEEDS_TWO_WAYS_MESSAGE,
        cause: { reasonCode: PRESENCE_NEEDS_TWO_WAYS },
      });
    }
  }
  if (args.mode === "report") {
    if (current.source === "env") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "This pod's operator turned it on in the pod's environment (SYNAP_PRESENCE_PROOF). It can't be turned off here.",
      });
    }
    // Always a proof, whatever the mode in force: switching the check off
    // must never be the one move a session alone can make.
    if (!args.proof) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: await presenceRequiredMessage(
          args.userId,
          "Confirm it is you: turning this off needs Face ID, Touch ID or your passkey."
        ),
        cause: {
          reasonCode: PRESENCE_REQUIRED,
          proposalId: presenceRequestSubject("presence_mode", "report"),
        },
      });
    }
    await assertPresenceForRequest({
      userId: args.userId,
      kind: "presence_mode",
      id: "report",
      proof: args.proof,
      door: "presence.setMode",
    });
  }
  const next = await writePresenceMode({
    mode: args.mode,
    changedBy: args.userId,
  });
  if (current.mode !== next.mode) {
    await recordModeChange({
      userId: args.userId,
      from: current.mode,
      to: next.mode,
      proved: args.mode === "report",
    });
    if (next.mode === "report") await notifyAdminsPresenceOff(args.userId);
  }
  void auditLog({
    subjectType: "presence_mode",
    action: "update",
    phase: "completed",
    subjectId: "presence_mode",
    userId: args.userId,
    workspaceId: null,
    data: { from: current.mode, to: next.mode },
  });
  return next;
}
