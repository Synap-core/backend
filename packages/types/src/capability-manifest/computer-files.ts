/**
 * `computer-files`: the ONE built-in host capability every runner has (wave
 * d7da2a59), so the pod can make sure a folder exists on a computer before a
 * tool keeps its data there (a `location` setting, `settings.ts`). It is not
 * a catalog package and has no recipe in any manifest: the runner implements
 * its two recipes natively.
 *
 * The pod queues it as a hosted verb job (`host_jobs.kind = "verb"`) on the
 * installation of the location's ENGINE on the storage computer (a job always
 * belongs to an installation on the computer that leases it), with
 *
 *   spec        { op: "verb", builtin: "computer-files", recipe, effect,
 *                 answer: "json", capabilityKey: <the engine>,
 *                 folderFor?: { installationId, setting } }
 *   parameters  { path }   an absolute folder on that computer (as the
 *                 engine's folder setting holds it: `~` / `{home}` are the
 *                 runner's to expand, `expandHome`)
 *
 * and the runner, seeing `spec.builtin === "computer-files"`, runs it itself
 * (no manifest recipe, no program) and prints ONE JSON object, its answer
 * (`answer: "json"`, sent as the finish's `output.stdout`):
 *
 *   folder-check   read: what the folder is, changing nothing
 *   folder-ensure  write: create it (with its parents) when missing, then
 *                  the same answer as folder-check (`created: true` when it
 *                  made it)
 *
 *   { path, exists, writable, created?, freeBytes, totalBytes, error? }
 *
 * `freeBytes` / `totalBytes` are the free and total space of the disk that
 * holds the folder (null when the computer cannot say). `error` is the
 * sentence a person reads when the folder cannot be made or written. A
 * finish whose answer is not this shape is read as a failure, never as a
 * folder that is fine.
 *
 * Pure (zod): no database, no Node API.
 */

import { z } from "zod";

export const COMPUTER_FILES_CAPABILITY = "computer-files";
export const FOLDER_CHECK_RECIPE = "folder-check";
export const FOLDER_ENSURE_RECIPE = "folder-ensure";
export const COMPUTER_FILES_RECIPES = [
  FOLDER_CHECK_RECIPE,
  FOLDER_ENSURE_RECIPE,
] as const;
export type ComputerFilesRecipe = (typeof COMPUTER_FILES_RECIPES)[number];

/** What each built-in recipe changes (`RECIPE_EFFECTS`). */
export const COMPUTER_FILES_EFFECT: Record<
  ComputerFilesRecipe,
  "read" | "write"
> = {
  "folder-check": "read",
  "folder-ensure": "write",
};

export const FolderStateSchema = z
  .object({
    path: z.string().min(1).max(1024),
    exists: z.boolean(),
    writable: z.boolean(),
    created: z.boolean().optional(),
    freeBytes: z.number().int().nonnegative().nullable(),
    totalBytes: z.number().int().nonnegative().nullable(),
    error: z.string().max(500).optional(),
  })
  .strict();
export type FolderState = z.infer<typeof FolderStateSchema>;

/**
 * A built-in recipe's printed answer, as the pod stores it: the folder's
 * state, or why the answer cannot be read (a failure, never "fine").
 */
export function readFolderState(
  output: unknown
): { ok: true; state: FolderState } | { ok: false; problem: string } {
  let raw = output;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { ok: false, problem: "its answer is not JSON" };
    }
  }
  const parsed = FolderStateSchema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      problem: `its answer is not a folder's state (${parsed.error.issues
        .map((i) => `${i.path.join(".") || "answer"}: ${i.message}`)
        .join("; ")})`,
    };
  return { ok: true, state: parsed.data };
}

/** Is the folder ready to hold data: there, and writable. */
export function folderReady(state: FolderState): boolean {
  return state.exists && state.writable && !state.error;
}
