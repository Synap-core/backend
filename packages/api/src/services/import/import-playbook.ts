/**
 * The pod-wide "Import" playbook (intake plan 2de4a760 waves 3 and 6, founder
 * decision 1ca54306): every import run is ONE session that follows it, so a
 * run shows its phases (collect, structure, review, commit) on its page.
 *
 * WHY A BACKEND SEED, NOT THE `base` TEMPLATE: `base` reaches every SPACE (its
 * carriers are reconciled per workspace, `template-apply/base-defaults.ts`),
 * and its YAML is catalog content that publishes from app-bases. This
 * playbook is one row for the whole POD (`workspace_id` NULL), and its stage
 * keys are a contract with the import door that binds it (`run-stage.ts`):
 * both live here, in one repo, so they cannot drift.
 *
 * BINDING STAYS EXPLICIT (decision 5e458389, "the pod binds no default
 * playbook"): nothing matches a session to it. The import door names it by id
 * when it mints the run (`ensureIntakeSession`, door `import`).
 *
 * A PERSON'S EDITS WIN. The seed is CREATE-ONLY: once a row carrying the
 * marker exists, in any status, boot never writes it again. A person may edit
 * its stages, criteria or name (their edit is what the next run snapshots) or
 * archive it (then nothing re-creates it and runs are minted unbound, as
 * before). A later change to this definition does NOT reach a pod that already
 * holds the row: that needs the governed update path (as
 * `reconcile-installed-playbooks.ts` does for installed playbooks) and is not
 * done here.
 *
 * NAME TAKEN: a person's own pod-wide playbook already named "Import" (no
 * marker) is left alone; nothing is seeded and runs stay unbound.
 *
 * Idempotent, safe on every boot, serialized across racing boots (a split pod
 * boots its api and worker at once) by an advisory transaction lock.
 */

import {
  db,
  and,
  isNull,
  ne,
  drizzleSql,
  playbooks,
  ownerAndActor,
  type SessionDefinition,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { PlaybookStage, SessionCriterion } from "@synap/playbooks";
import { resolvePodOwnerUserId } from "../capabilities/pod-owner.js";
import { recordPlaybookVersion } from "../playbooks/playbook-versions.js";

const logger = createLogger({ module: "import/import-playbook" });

/** `playbooks.metadata.systemPlaybook` of the seeded row: how it is found. */
export const IMPORT_PLAYBOOK_MARKER = "import";
const MARKER_KEY = "systemPlaybook";

/** The stage keys the import door moves a run through, in order. */
export const IMPORT_STAGE_KEYS = [
  "collect",
  "structure",
  "review",
  "commit",
] as const;
export type ImportStageKey = (typeof IMPORT_STAGE_KEYS)[number];

const STAGES: PlaybookStage[] = [
  {
    key: "collect",
    name: "Collect",
    category: "started",
    description:
      "The source comes in: files, a folder, an export or a connection. Each item is kept as it arrived.",
  },
  {
    key: "structure",
    name: "Structure",
    category: "started",
    description:
      "Each item is read and given a kind and a home; similar items are grouped.",
  },
  {
    key: "review",
    name: "Review",
    category: "started",
    description:
      "What the import would create waits for your review: approve it, change it or reject it.",
  },
  {
    key: "commit",
    name: "Commit",
    category: "completed",
    description:
      "What you approved is created in the pod; every item is built or named as skipped.",
  },
];

/** The Import playbook's criterion and its evidence key (`run-commit.ts` grades it). */
export const ITEMS_ACCOUNTED_KEY = "items-accounted";

const CRITERIA: SessionCriterion[] = [
  {
    key: ITEMS_ACCOUNTED_KEY,
    statement: "Every item is built or named as skipped, with its reason.",
    check: {
      kind: "evidence",
      evidenceKey: ITEMS_ACCOUNTED_KEY,
      hint: "The run's counts: items in the source equal items built plus items skipped.",
    },
    checkKind: "measured",
  },
];

/** The definition the seed writes (exported for the test that validates it). */
export const IMPORT_PLAYBOOK_DEFINITION = {
  name: "Import",
  description:
    "How an import runs: collect the source, structure it, review what it would create, then commit it. Every import run follows it.",
  goalTemplate: "Import items into the pod",
  stages: STAGES,
  criteria: CRITERIA,
  // No run tools: the import door's own machine moves the run (`run-stage.ts`);
  // no agent turn is started by it.
  tools: [] as string[],
} as const;

export type EnsureImportPlaybookResult =
  | { status: "created"; playbookId: string }
  | { status: "present"; playbookId: string }
  | { status: "archived"; playbookId: string }
  | { status: "name_taken"; playbookId: string }
  | { status: "no_owner" };

type Reader = typeof db;

const markerWhere = () =>
  and(
    isNull(playbooks.workspaceId),
    drizzleSql`${playbooks.metadata} ->> ${MARKER_KEY}::text = ${IMPORT_PLAYBOOK_MARKER}`
  );

/**
 * Seed the Import playbook if the pod has never held it. See the module doc
 * for the create-only contract. Never throws for an existing row; a database
 * error propagates to the boot caller, which logs it as non-fatal.
 */
export async function ensureImportPlaybook(
  database: Reader = db
): Promise<EnsureImportPlaybookResult> {
  const ownerUserId = await resolvePodOwnerUserId();
  if (!ownerUserId) return { status: "no_owner" };

  return database.transaction(
    async (tx): Promise<EnsureImportPlaybookResult> => {
      await tx.execute(
        drizzleSql`SELECT pg_advisory_xact_lock(hashtext('synap:import-playbook'))`
      );
      // ANY status: an archived marker row means a person removed it.
      const [marked] = await tx
        .select({ id: playbooks.id, status: playbooks.status })
        .from(playbooks)
        .where(markerWhere())
        .limit(1);
      if (marked) {
        return marked.status === "archived"
          ? { status: "archived", playbookId: marked.id }
          : { status: "present", playbookId: marked.id };
      }
      const [taken] = await tx
        .select({ id: playbooks.id })
        .from(playbooks)
        .where(
          and(
            isNull(playbooks.workspaceId),
            drizzleSql`lower(${playbooks.name}) = lower(${IMPORT_PLAYBOOK_DEFINITION.name})`,
            ne(playbooks.status, "archived")
          )
        )
        .limit(1);
      if (taken) return { status: "name_taken", playbookId: taken.id };

      // The pod owner owns it; the system seeds it (no agent acts).
      const owner = await ownerAndActor(tx, ownerUserId);
      const [row] = await tx
        .insert(playbooks)
        .values({
          workspaceId: null,
          createdBy: owner.ownerId,
          agentUserId: owner.agentUserId,
          name: IMPORT_PLAYBOOK_DEFINITION.name,
          description: IMPORT_PLAYBOOK_DEFINITION.description,
          goalTemplate: IMPORT_PLAYBOOK_DEFINITION.goalTemplate,
          stages: IMPORT_PLAYBOOK_DEFINITION.stages,
          criteria: IMPORT_PLAYBOOK_DEFINITION.criteria,
          tools: IMPORT_PLAYBOOK_DEFINITION.tools,
          status: "active",
          metadata: { [MARKER_KEY]: IMPORT_PLAYBOOK_MARKER },
        })
        .returning();
      // Version 1 is kept with the row (0416): a step may pin it.
      await recordPlaybookVersion(tx, row!, owner.ownerId);
      return { status: "created", playbookId: row!.id };
    }
  );
}

/** What a run session snapshots from the playbook at birth. */
export interface ImportPlaybookBinding extends SessionDefinition {
  criteria: unknown[];
}

/**
 * The live Import playbook a run is minted following, or null when the pod
 * holds none (not seeded yet, archived by a person, or the name was taken).
 * The CURRENT row is read, so a person's edit is what the run snapshots.
 * Throws on a failed read: the caller decides what an unbound run means.
 */
export async function resolveImportPlaybookBinding(
  database: Reader = db
): Promise<ImportPlaybookBinding | null> {
  const [row] = await database
    .select({
      id: playbooks.id,
      name: playbooks.name,
      stages: playbooks.stages,
      criteria: playbooks.criteria,
    })
    .from(playbooks)
    .where(and(markerWhere(), ne(playbooks.status, "archived")))
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    stages: row.stages,
    criteria: Array.isArray(row.criteria) ? (row.criteria as unknown[]) : [],
  };
}

/** Boot wrapper: never throws, logs the outcome. */
export async function ensureImportPlaybookSafely(): Promise<void> {
  try {
    const result = await ensureImportPlaybook();
    if (result.status === "name_taken") {
      logger.warn(
        result,
        "Import playbook NOT seeded: a pod-wide playbook named Import already exists; import runs stay unbound"
      );
    } else {
      logger.info(result, "Import playbook seed checked");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to seed the Import playbook on startup (non-fatal)"
    );
  }
}
