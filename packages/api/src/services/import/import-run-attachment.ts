/**
 * An attachment sent INTO an import run (findings 55b7a7b1, 6e48cee9; live
 * verification 18 Dec): a .docx in an imported folder went through
 * `capture.structure` + `capture.execute` on its own and was applied at once,
 * OUTSIDE the run's one review (7 records, then 14 more on an unchanged
 * re-run: Coase, Pigou and Stigler twice each).
 *
 * The rule (founder's lead, 18 Dec, shape A): a file sent into an import run is
 * KEPT as the run's source file and NOT read: nothing is structured, so
 * nothing can be applied outside the run's review. Its answer is degraded
 * with `import_attachment_kept` and says, from the intake's own report,
 * whether the file was kept. A re-run of the same bytes into an import run
 * finds that kept file in the ledger (a run still in effect) and answers
 * `alreadyImported`. Reading an attachment's records INTO the run's one
 * proposal is a follow-up (finding filed with this change).
 */
import {
  and,
  eq,
  focusSessions,
  drizzleSql,
  type db as DbType,
} from "@synap/database";

/** The degraded reason of a file kept, not read, by an import run. */
export const IMPORT_ATTACHMENT_KEPT = "import_attachment_kept" as const;

/** The pod's own sentence for it (the extraction's warning). */
export function importAttachmentKeptSaid(filename?: string | null): string {
  const name = filename?.trim() ? filename.trim() : "This file";
  return `${name} is an attachment of this import: it is kept as a file of the run and not read, so nothing is created from it outside the run's review.`;
}

/**
 * Is `sessionId` an import run of `userId`: a session the import door minted
 * (`metadata.intake.door = "import"`, `ensureIntakeSession`)? Owner-floored.
 * The playbook binding is not the test: an archived Import playbook mints
 * runs unbound, and they are still import runs.
 */
export async function isImportRunSession(
  database: typeof DbType,
  userId: string,
  sessionId: string
): Promise<boolean> {
  const rows = await database
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(focusSessions.userId, userId),
        // `INTAKE_SESSION_METADATA_KEY` is "intake" (pinned by the test).
        drizzleSql`${focusSessions.metadata} #>> '{intake,door}' = 'import'`
      )
    )
    .limit(1);
  return rows.length > 0;
}
