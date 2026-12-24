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
import { randomBytes } from "node:crypto";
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
  readDestinationResults,
  writeHostPlan,
  writeRunNow,
} from "../services/backups/plan-files.js";
import {
  BACKUP_DESTINATIONS_SETTINGS_KEY,
  BACKUP_PLAN_SETTINGS_KEY,
  PlanRefusal,
  addDestination,
  readPlan,
  requestCopyNow,
  savePlan,
  type PlanDoorDeps,
} from "../services/backups/plan-door.js";
import {
  testDestination,
  type DestinationInput,
} from "../services/backups/destination-test.js";
import {
  resolveHostRepositories,
  storeBackupCredential,
} from "../services/backups/destination-vault.js";

const deps: PlanDoorDeps = {
  readBase: () => readBackupBase(),
  readStored: () => readPodSettingsKey(BACKUP_PLAN_SETTINGS_KEY),
  writeStored: (plan) => writePodSettingsKey(BACKUP_PLAN_SETTINGS_KEY, plan),
  writeHostPlan: async (plan, added) =>
    writeHostPlan(plan, {
      repositories: await resolveHostRepositories(added),
    }),
  readAdded: () => readPodSettingsKey(BACKUP_DESTINATIONS_SETTINGS_KEY),
  writeAdded: (list) =>
    writePodSettingsKey(BACKUP_DESTINATIONS_SETTINGS_KEY, list),
  storeCredential: (input) => storeBackupCredential(input),
  readResults: () => readDestinationResults(),
  writeRunNow: (request) => writeRunNow(request),
  newId: () => `d-${randomBytes(4).toString("hex")}`,
  now: () => new Date(),
};

/** An http(s) URL, no user:password in it (credentials are their own fields). */
const placeUrl = z
  .string()
  .trim()
  .url()
  .max(500)
  .refine((u) => /^https?:\/\//.test(u) && !/^https?:\/\/[^/]*@/.test(u), {
    message: "an http(s) address without a user or password in it",
  });

export const destinationInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("s3"),
    endpoint: placeUrl,
    bucket: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
    prefix: z
      .string()
      .trim()
      .max(200)
      .regex(/^[A-Za-z0-9._/-]*$/)
      .default("pod"),
    region: z.string().trim().max(60).nullable().default(null),
    accessKeyId: z.string().trim().min(1).max(200),
    secretAccessKey: z.string().min(1).max(500),
  }),
  z.object({
    kind: z.literal("rest"),
    url: placeUrl,
    username: z.string().trim().min(1).max(200),
    password: z.string().min(1).max(500),
  }),
]) satisfies z.ZodType<DestinationInput>;

/** `null`: the places are not known (the host has not said). */
const destinationIds = z.array(z.string().min(1).max(40)).max(8).nullable();
/** The added destinations a scope copies to (W2b). */
const addedIds = z.array(z.string().regex(/^d-[0-9a-f]{8}$/)).max(8);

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
    added: addedIds,
  }),
  files: z.object({
    enabled: z.boolean(),
    destinations: destinationIds,
    added: addedIds,
  }),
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
    credential_failed: ["INTERNAL_SERVER_ERROR", "CREDENTIAL_FAILED"],
    run_request_failed: ["INTERNAL_SERVER_ERROR", "RUN_REQUEST_FAILED"],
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

  /**
   * "Test the connection" (W2b): reach, write, read back, try to delete, from
   * the backend; nothing is saved. A delete that works is the warning.
   */
  testDestination: podAdminProcedure
    .input(destinationInput)
    .mutation(async ({ input }) => testDestination(input)),

  /**
   * Adds a destination: the credential goes to the vault, the plan copies to
   * it. A strengthening move: no confirm and no fresh sign-in.
   */
  addDestination: podAdminProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(80),
        destination: destinationInput,
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await addDestination(input, ctx.userId, deps);
      } catch (err) {
        toTrpc(err);
      }
    }),

  /** "Make the first copy": the backup loop takes it within 30 s. */
  copyNow: podAdminProcedure.mutation(async ({ ctx }) => {
    try {
      return await requestCopyNow(ctx.userId, deps);
    } catch (err) {
      toTrpc(err);
    }
  }),
});
