/**
 * THE DOORS OF A RECORD: every place that writes on one, the act it does, and
 * who guards it. A list to read, not a gate: nobody's rights come from it (the
 * one function the gate runs, {@link roleActOf}, only names an act).
 * `record-doors.tripwire.test.ts` holds it to the source, so a new write names its act
 * and its guard here, or fails.
 *
 * It covers the rows of `entities`. A role is a row of `entity_facets`: its
 * acts are named below with the governed ones, its writers are not listed yet.
 *
 * Acts are the named actions of `record-actions.ts` and of a team role
 * (`ROLE_ACTS`, `@synap-core/types/grants`); {@link roleActOf} names the one a
 * governed write is.
 */
import type { GovernedWriteDoor } from "@synap/governance-policy";
import type { RoleAct } from "@synap-core/types/grants";
import type { RecordAction } from "./record-actions.js";

export type RecordDoorAct =
  | RecordAction
  /** What a team role answers (`ROLE_ACTS`). */
  | RoleAct
  /** File or move a record into a space. */
  | "record.place"
  /** Delete for good: no trash. A pod admin's alone. */
  | "record.purge";

/**
 * The act a governed write on a record is, for a team role to answer; null
 * when it is no act on a record. Keyed by the gate's door, as
 * {@link GATED_RECORD_ACTS} is (its tripwire holds every door's act among the
 * acts listed for it). A purge is the deletion it makes final: "may it
 * delete?" answers it too, as the gate asks (`record-delete-answer.ts`).
 */
export function roleActOf(write: {
  subjectType: string;
  action: string;
  data?: Record<string, unknown> | null;
}): RoleAct | null {
  switch (`${write.subjectType}/${write.action}`) {
    case "entity/create":
    case "entity/capture.graph":
    case "entity/import.graph":
      return "record.create";
    case "entity/update":
      // A move to another space is filed under this key too.
      return write.data?.toWorkspaceId ? "record.move" : "record.change";
    case "entity/update_pack":
      return "record.change";
    case "entity/transition":
      return "record.status";
    case "entity/delete":
    case "entity/delete_pack":
    case "entity/purge":
      return "record.delete";
    case "entity/restore":
      return "record.restore";
    case "entity/renderer.set":
      return "record.look";
    case "entity/merge":
      return "record.merge";
    case "facet/attach":
      return "role.add";
    case "facet/update":
      return "role.change";
    case "facet/detach":
      return "role.remove";
    default:
      return null;
  }
}

/**
 * What each governed act on a record asks for. Complete by type: those that
 * pass the gate, and those that file their request themselves (a capture, an
 * import, a merge).
 */
export const GATED_RECORD_ACTS: Readonly<
  Record<
    Extract<GovernedWriteDoor, `entity/${string}` | `facet/${string}`>,
    readonly RecordDoorAct[]
  >
> = {
  "entity/create": ["record.create"],
  // Several records at once, with their roles and links.
  "entity/capture.graph": ["record.create", "record.change", "role.add"],
  "entity/import.graph": ["record.create", "record.change", "role.add"],
  "entity/merge": ["record.merge"],
  // A move to another space is filed under this key too.
  "entity/update": ["record.change", "record.move", "record.status"],
  "entity/update_pack": ["record.change", "record.status"],
  "entity/transition": ["record.status"],
  "entity/delete": ["record.delete"],
  // Many records removed under one request, always proposed.
  "entity/delete_pack": ["record.delete"],
  "entity/restore": ["record.restore"],
  "entity/purge": ["record.purge", "record.delete"],
  "entity/renderer.set": ["record.look"],
  "facet/attach": ["role.add"],
  "facet/update": ["role.change"],
  "facet/detach": ["role.remove"],
};

/** Who guards a write. */
export type RecordGuard =
  /** The governed gate, asked at this door for this act. */
  | "gate"
  /** The record's own rule, asked at this door: its owner, or a write floor. */
  | "rule"
  /** Only a pod admin comes here. */
  | "pod admin"
  /** Only the owner or a manager of the space comes here. */
  | "space"
  /** Runs what somebody approved, or undoes it. */
  | "approval"
  /** No guard of its own: the doors that call it ask. */
  | "caller"
  /** An outside source, for the person who connected it. */
  | "source"
  /** The pod's own bookkeeping, a conversion, a copy between pods. */
  | "pod";

export interface RecordWriter {
  /** How many writes the file holds: a new one is a decision, not a detail. */
  writes: number;
  /** Of these, how many hold the table in a variable, `entities` among others. */
  unnamed?: number;
  acts: readonly RecordDoorAct[];
  guards: readonly RecordGuard[];
  /** Said when the names above do not say it. */
  note?: string;
}

/** Every source file that writes on `entities`, by its path in the repo. */
export const RECORD_WRITERS: Readonly<Record<string, RecordWriter>> = {
  // ── Doors a person or an AI knocks at ───────────────────────────────────
  "packages/api/src/routers/entities/create.ts": {
    writes: 2,
    acts: ["record.create", "record.place"],
    guards: ["gate", "rule"],
  },
  "packages/api/src/routers/entities/mutate.ts": {
    writes: 8,
    acts: [
      "record.change",
      "record.delete",
      "record.restore",
      "record.move",
      "record.look",
      "record.opt_out",
      "record.opt_out_lift",
    ],
    guards: ["gate", "rule"],
  },
  "packages/api/src/routers/capture.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["caller"],
    note: "notes on what a capture just made which request made it",
  },
  "packages/api/src/routers/entities/read.ts": {
    writes: 1,
    acts: [],
    guards: ["caller"],
    note: "a repository made for a read; writes nothing",
  },
  "packages/api/src/routers/entities/admin.ts": {
    writes: 2,
    acts: ["record.purge"],
    guards: ["pod admin"],
  },
  "packages/api/src/routers/devplane.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["rule"],
    note: "one's own record only",
  },
  "packages/api/src/services/entity-body/promote-property-to-body.ts": {
    writes: 2,
    acts: ["record.change"],
    guards: ["rule"],
    note: "a person's act, where they may write; an AI is refused",
  },
  "packages/api/src/services/surfaces/attach.ts": {
    writes: 1,
    acts: ["record.look"],
    guards: ["caller"],
    note: "the governed attach and detach in the same file ask, and an undo",
  },
  "packages/api/src/utils/store-entity-source-blob.ts": {
    writes: 2,
    acts: ["record.change"],
    guards: ["gate"],
  },
  "packages/api/src/services/capabilities/verb-write-back.ts": {
    writes: 1,
    acts: ["record.write_result"],
    guards: ["rule"],
  },
  "packages/api/src/routers/hub-protocol/rest/projects.ts": {
    writes: 1,
    acts: ["record.purge"],
    guards: ["space"],
    note: "a project deleted for good, by its owner or who manages its space",
  },
  "packages/api/src/routers/workspaces/definition-engine.ts": {
    writes: 1,
    acts: ["record.delete"],
    guards: ["space"],
    note: "clearing a space",
  },
  "packages/database/src/repositories/workspace-repository.ts": {
    writes: 1,
    acts: ["record.purge"],
    guards: ["caller"],
    note: "a space deleted for good",
  },
  "apps/api/src/recipe-runner.ts": {
    writes: 1,
    acts: ["record.create"],
    guards: ["caller"],
    note: "the log of a run, for the person who started it",
  },

  // ── What was approved, and its undo ─────────────────────────────────────
  "packages/api/src/routers/proposals.ts": {
    writes: 2,
    acts: ["record.undo"],
    guards: ["approval"],
  },
  "packages/api/src/routers/proposals/executors/entity.ts": {
    writes: 3,
    acts: ["record.look", "record.purge", "record.merge"],
    guards: ["approval"],
  },
  "packages/api/src/services/reversibility/safe-revert.ts": {
    writes: 4,
    acts: ["record.undo"],
    guards: ["caller"],
  },
  "packages/jobs/src/workers/materializer.ts": {
    writes: 3,
    acts: ["record.create", "record.change", "record.delete"],
    guards: ["approval", "gate"],
  },
  "packages/jobs/src/workers/steps/output.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["gate"],
    note: "an automation's step, for the automation's owner",
  },

  // ── Steps the doors above share ─────────────────────────────────────────
  "packages/database/src/repositories/entity-repository.ts": {
    writes: 4,
    acts: ["record.create", "record.change", "record.purge"],
    guards: ["caller"],
  },
  "packages/database/src/utils/materialize-entity.ts": {
    writes: 1,
    acts: ["record.create"],
    guards: ["caller"],
  },
  "packages/database/src/services/lifecycle/apply-status-move.ts": {
    writes: 1,
    acts: ["record.status"],
    guards: ["caller"],
  },
  "packages/database/src/services/lifecycle/lifecycle-def-guard.ts": {
    writes: 1,
    unnamed: 1,
    acts: ["record.status"],
    guards: ["caller"],
    note: "an option of a kind's status renamed or retired, by who may change the kind",
  },
  "packages/database/src/services/lifecycle/project-lifecycle-columns.ts": {
    writes: 1,
    unnamed: 1,
    acts: ["record.status"],
    guards: ["pod"],
    note: "the status columns read again from the fields",
  },
  "packages/api/src/utils/property-relation-sync.ts": {
    writes: 2,
    acts: ["record.change"],
    guards: ["caller"],
    note: "a link and the field that mirrors it",
  },
  "packages/api/src/services/entities/purge-entity.ts": {
    writes: 1,
    acts: ["record.purge"],
    guards: ["caller"],
  },
  "packages/api/src/services/entities/delete-pack.ts": {
    writes: 2,
    acts: ["record.delete", "record.undo"],
    guards: ["approval"],
    note: "Files its own request after asking the gate's delete answer per record; the executor removes what was approved, and undo puts it back.",
  },
  "packages/api/src/services/entities/entity-merge.ts": {
    writes: 2,
    acts: ["record.merge", "record.undo"],
    guards: ["caller"],
  },
  "packages/database/src/services/entity-merge-service.ts": {
    writes: 4,
    acts: ["record.merge", "record.undo"],
    guards: ["rule"],
    note: "both records are the same person's",
  },
  "packages/api/src/services/pod-hygiene/actions/merge-entities.ts": {
    writes: 1,
    acts: ["record.merge"],
    guards: ["rule"],
  },

  // ── A template fills a space ────────────────────────────────────────────
  "packages/api/src/routers/workspaces/template-door.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["caller"],
  },
  "packages/api/src/services/definition-seeds.ts": {
    writes: 2,
    acts: ["record.create", "record.change"],
    guards: ["caller"],
  },
  "packages/database/src/utils/create-workspace-from-definition.ts": {
    writes: 2,
    acts: ["record.create", "record.change"],
    guards: ["caller"],
  },
  "packages/database/src/utils/reconcile-workspace-from-definition.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["caller"],
  },
  "packages/api/src/services/installations/locations.ts": {
    writes: 1,
    acts: ["record.create"],
    guards: ["caller"],
  },

  // ── Outside sources ─────────────────────────────────────────────────────
  "packages/api/src/routers/webhooks-inbound.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["source"],
  },
  "packages/api/src/services/connectors/linkedin-reach.ts": {
    writes: 2,
    acts: ["record.change"],
    guards: ["source"],
  },
  "packages/api/src/services/event-sync/declared-record-kinds.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["source", "rule"],
  },
  "packages/api/src/services/event-sync/gmail-thread-sync.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["source"],
  },
  "packages/api/src/services/event-sync/run-gcal-import.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["source"],
  },
  "packages/api/src/services/event-sync/storybook-sync.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["source"],
  },
  "packages/api/src/services/postiz/record-postiz-published.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["source", "rule"],
  },
  "packages/api/src/services/libraries/add.ts": {
    writes: 1,
    acts: ["record.purge"],
    guards: ["rule"],
    note: "one's own temporary file, once it has arrived or expired",
  },

  // ── The pod's own bookkeeping ───────────────────────────────────────────
  "packages/api/src/services/decisions/decision-timeout.ts": {
    writes: 6,
    acts: ["record.change"],
    guards: ["pod"],
  },
  "packages/api/src/services/event-sync/migrate-gcal-events.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["pod"],
  },
  "packages/api/src/services/media-copy/backfill-fal-bookmark-media.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["pod"],
  },
  "packages/api/src/services/media-copy/copy-entity-media.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["pod"],
  },
  "packages/database/src/conversions/engine.ts": {
    writes: 16,
    acts: ["record.change", "record.merge"],
    guards: ["pod"],
  },
  "packages/database/src/services/interactions/interaction-evidence.ts": {
    writes: 2,
    acts: ["record.change"],
    guards: ["pod"],
  },
  "packages/database/src/services/interactions/note-interaction.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["pod"],
  },
  "packages/database/src/services/team-person-bridge.ts": {
    writes: 2,
    acts: ["record.create", "record.change"],
    guards: ["pod"],
  },
  "packages/database/src/utils/sync-materializer.ts": {
    writes: 2,
    acts: ["record.create", "record.change"],
    guards: ["pod"],
  },
  "packages/jobs/src/workers/ai-workers.ts": {
    writes: 1,
    acts: ["record.change"],
    guards: ["rule"],
    note: "its maker's own capture only",
  },
  "packages/jobs/src/workers/closed-files-in-search.ts": {
    writes: 1,
    acts: [],
    guards: ["pod"],
    note: "marks a closed file as out of the space's search (system data, updatedAt kept): not an edit of the record",
  },
};

/**
 * Writes that hold their table in a variable and never mean a record, with
 * the reason. The text cannot tell, so a person says it here.
 */
export const NOT_A_RECORD: Readonly<
  Record<string, { writes: number; why: string }>
> = {
  "packages/database/src/utils/seat-role-write.ts": {
    writes: 1,
    why: "a seat row of a space or a project, held by a variable: never `entities`",
  },
  "packages/api/src/access/scoped-db.ts": {
    writes: 3,
    why: "the shared write helper; no caller passes `entities`",
  },
  "packages/api/src/services/reversibility/safe-revert.ts": {
    writes: 1,
    why: "a skill, rule, automation, playbook, view or session",
  },
  "packages/database/src/services/outbox/engine.ts": {
    writes: 3,
    why: "the outbox tables",
  },
  "packages/database/src/testing/event-projections.ts": {
    writes: 2,
    why: "a test's own schema",
  },
  "packages/database/src/utils/field-crypto-sweep.ts": {
    writes: 3,
    why: "the columns listed in ENCRYPTED_COLUMNS",
  },
  "packages/scripts/src/generate-table-code.ts": {
    writes: 3,
    why: "code it prints, never runs",
  },
};
