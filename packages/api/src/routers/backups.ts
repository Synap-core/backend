/**
 * Backups — the backup plan a pod admin reads and changes on pod admin ›
 * Backups › Settings (ui-design 86437b76 variant B; design 427051bd §1.3).
 *
 *   getPlan  the stored plan (or the default), and the off-host places the
 *            host reports it has;
 *   setPlan  saves the whole plan: `{status: "saved"}`. A weakening move
 *            (decision D2) is first answered `{status: "confirm_required",
 *            moves, reauth}` (the page states the consequence), and once
 *            confirmed needs a sign-in from the last 15 minutes, the
 *            recovery kit's rule (`sessionMarks`): `{status:
 *            "reauth_required"}` otherwise ("Sign in again to confirm").
 *            Nothing is written for either. Real refusals are errors with a
 *            `reasonCode`.
 *
 * A person's session only: main /trpc takes no keys, so no agent reaches
 * these doors; an agent's change waits for the Hub twin, where it will be a
 * proposal (`checkPermissionOrPropose`), never applied.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, podAdminProcedure } from "../trpc.js";
import {
  readPodSettingsKey,
  writePodSettingsKey,
} from "../services/media-copy/backfill-media-copy.js";
import type { BackupPlan } from "../services/backups/plan.js";
import {
  readBackupBase,
  writeHostPlan,
} from "../services/backups/plan-files.js";
import {
  BACKUP_PLAN_SETTINGS_KEY,
  PlanRefusal,
  readPlan,
  savePlan,
  type PlanDoorDeps,
} from "../services/backups/plan-door.js";

const deps: PlanDoorDeps = {
  readBase: () => readBackupBase(),
  readStored: () => readPodSettingsKey(BACKUP_PLAN_SETTINGS_KEY),
  writeStored: (plan) => writePodSettingsKey(BACKUP_PLAN_SETTINGS_KEY, plan),
  writeHostPlan: (plan) => writeHostPlan(plan),
  now: () => new Date(),
};

/** `null`: the places are not known (the host has not said). */
const destinationIds = z.array(z.string().min(1).max(40)).max(8).nullable();

export const backupPlanInput = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  database: z.object({
    enabled: z.boolean(),
    everyMinutes: z.union([
      z.literal(15),
      z.literal(60),
      z.literal(360),
      z.literal(1440),
    ]),
    destinations: destinationIds,
  }),
  files: z.object({ enabled: z.boolean(), destinations: destinationIds }),
  drill: z.object({
    everyDays: z.union([z.literal(7), z.literal(14), z.literal(30)]),
  }),
}) satisfies z.ZodType<BackupPlan>;

/** The refusal's words are the page's; the door sends the code. */
function toTrpc(err: unknown): never {
  if (!(err instanceof PlanRefusal)) throw err;
  const map = {
    unknown_destination: ["BAD_REQUEST", "UNKNOWN_DESTINATION"],
    files_need_database: ["BAD_REQUEST", "FILES_NEED_DATABASE"],
    base_unreadable: ["INTERNAL_SERVER_ERROR", "BASE_UNREADABLE"],
    confirm_required: ["PRECONDITION_FAILED", "CONFIRM_REQUIRED"],
    reauth_required: ["FORBIDDEN", "REAUTH_REQUIRED"],
    host_write_failed: ["INTERNAL_SERVER_ERROR", "HOST_WRITE_FAILED"],
    store_write_failed: ["INTERNAL_SERVER_ERROR", "STORE_WRITE_FAILED"],
  } as const;
  const [code, reasonCode] = map[err.code];
  throw new TRPCError({
    code,
    message: reasonCode,
    cause: { reasonCode },
  });
}

export const backupsRouter = router({
  getPlan: podAdminProcedure.query(async () => {
    try {
      return await readPlan(deps);
    } catch (err) {
      toTrpc(err);
    }
  }),

  setPlan: podAdminProcedure
    .input(
      z.object({ plan: backupPlanInput, confirmed: z.boolean().default(false) })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const saved = await savePlan(
          input.plan,
          input.confirmed,
          ctx.session,
          deps
        );
        return { status: "saved" as const, ...saved };
      } catch (err) {
        // Not failures: the page's next step, with the moves it must state.
        if (err instanceof PlanRefusal && err.code === "confirm_required")
          return {
            status: "confirm_required" as const,
            moves: err.moves,
            reauth: err.reauth,
          };
        if (err instanceof PlanRefusal && err.code === "reauth_required")
          return { status: "reauth_required" as const, moves: err.moves };
        toTrpc(err);
      }
    }),
});
