/**
 * Stable identity of an imported file across runs (intake plan wave 2).
 *
 * Before this, the ONLY identity a re-import had was the name: a note edited
 * since the last run was linked to the existing note by title and only its
 * EMPTY properties were filled, so the edit was silently not applied
 * (`import-identities.ts` rule 2).
 *
 * The key. A caller that names its source root (`sourceRootId`: the same value
 * on every run of the same folder, e.g. the CLI's id for a vault) gives every
 * item read one per file (`ImportItem.sourceFile`) the identity
 *   provider   `import:<userId>:<sourceRootId>`
 *   externalId `<relative path>`
 * stored through the existing external-link door (`entity_external_links`, the
 * op's `externalLinks`, registered on every resolution path at approval). The
 * provider carries the user because the link table is unique per (provider,
 * externalId, connection) across the pod: two members importing one shared
 * vault must each keep their own link. The source kind (obsidian / markdown /
 * json) is NOT part of it: the same folder can be read as either, and a file's
 * identity is its path in its root, not the parser that read it.
 *
 * What the import WROTE is kept on the entity, so a later run can tell the
 * file's changes from the person's:
 *   `sourcePath`        the relative path;
 *   `contentHash`       sha256 of the file's text (CRLF and BOM normalised),
 *                       set only once every change of that text is applied;
 *   `importFieldHashes` per field (title, body, each property), a hash of the
 *                       value the import wrote.
 *
 * A re-run, per keyed file (`planReimport`, pure):
 *   - same hash                → UNCHANGED: no op;
 *   - new hash                 → CHANGED: per field, file-now vs file-then:
 *       the file did not change it            → left alone (a pod edit stays);
 *       the file changed it, the pod did not  → updated;
 *       both changed it                       → a CONFLICT, listed, never
 *                                               written;
 *     a body that lives in a document is rewritten the same way, as a new
 *     version of that document (`patch.body`, compare-and-set on the
 *     revision read now; undone with the proposal), a conflict when the
 *     person edited it in the pod;
 *   - unknown path, same hash as a file of this root gone from this run → a
 *     MOVE: the link follows the file, nothing is created;
 *   - its entity deleted in the pod → listed, never re-created;
 *   - otherwise                → NEW: created with its key.
 * A file this root imported before and absent now is reported (`missing`),
 * never deleted.
 *
 * Callers that send no `sourceRootId` (connector sync, a CSV of rows, an older
 * CLI) get no key and behave exactly as before.
 */

import { createHash } from "node:crypto";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  IMPORT_PROVENANCE_PROPERTIES,
  IMPORT_SOURCE_DOCUMENT_PROPERTY,
  IMPORT_SOURCE_PROPERTY,
} from "@synap-core/types/imports";
import {
  DRAWN_FROM_NOTE_RELATION,
  drawnBeforeMatch,
  isNamedOrActKind,
  isNoteStandIn,
  type DrawnBeforeRecord,
} from "./extracted-records.js";

/** Every stable-key provider starts with this (the op-keyed one is `import`). */
export const IMPORT_SOURCE_PROVIDER_PREFIX = "import:";

/** The `sourceRootId` a request may carry: opaque, short, no separators that matter. */
export const SOURCE_ROOT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

/** The external-link provider of one source root, for one user. */
export function importSourceProvider(
  userId: string,
  sourceRootId: string
): string {
  return `${IMPORT_SOURCE_PROVIDER_PREFIX}${userId}:${sourceRootId}`;
}

/** True for a stable import key's provider (never the op-keyed `import`). */
export function isImportSourceProvider(provider: string): boolean {
  return provider.startsWith(IMPORT_SOURCE_PROVIDER_PREFIX);
}

/**
 * True when an `import:` provider belongs to this user. A key is only ever
 * minted for the user who imports; one naming another user is refused at the
 * link door, so nobody can pre-register (or adopt) another member's file.
 */
export function importSourceProviderBelongsTo(
  provider: string,
  userId: string
): boolean {
  return provider.startsWith(`${IMPORT_SOURCE_PROVIDER_PREFIX}${userId}:`);
}

/**
 * The per-run pointer to the staged source document (see the stamp below);
 * the source a vault import's records came from (its source root id, stamped
 * on each record it creates when the run names one: what the import's own
 * lists filter on, `planVaultStructure`); and what the import keeps about
 * itself on the entity: never compared as content, never filled onto an
 * entity linked by name (`import-identities.ts`), recorded only when the
 * import actually writes the entity, never shown in a review. ONE list, in
 * `@synap-core/types/imports` (pod admin's review reads it too).
 */
export {
  IMPORT_PROVENANCE_PROPERTIES,
  IMPORT_SOURCE_DOCUMENT_PROPERTY,
  IMPORT_SOURCE_PROPERTY,
};

/** Line endings and a UTF-8 BOM do not make a file different. */
export function normalizeImportText(content: string): string {
  return content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/** sha256 of a file's text — what tells an edited file from an unchanged one. */
export function importContentHash(content: string): string {
  return createHash("sha256")
    .update(normalizeImportText(content), "utf8")
    .digest("hex");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(obj).sort()) out[k] = canonical(obj[k]);
    return out;
  }
  return typeof value === "string" ? normalizeImportText(value) : value;
}

/** A field value's hash (32 hex): what the import wrote, compared later. */
export function importValueHash(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(value ?? null)))
    .digest("hex")
    .slice(0, 32);
}

const isEmptyValue = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && v.trim() === "") ||
  (Array.isArray(v) && v.length === 0);

type EntityOp = Extract<CompositeProposalOperation, { op: "create_entity" }>;

/** The fields an import writes for one file: title, body, each property. */
function fileFields(op: EntityOp): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  if (op.title !== undefined) fields.set("title", op.title);
  if (op.content !== undefined) fields.set("body", op.content);
  for (const [k, v] of Object.entries(op.properties ?? {})) {
    if (!IMPORT_PROVENANCE_PROPERTIES.has(k)) fields.set(k, v);
  }
  return fields;
}

/**
 * A body's hash as the pod stores it: line endings normalised, trimmed, and a
 * first `# <title>` heading equal to the title left out (the document door
 * strips it: one title per document), so the stored body and the file's body
 * compare equal when they say the same.
 */
export function importBodyHash(
  body: string,
  title: string | null | undefined
): string {
  let text = normalizeImportText(body).trim();
  const first = text.split("\n", 1)[0] ?? "";
  const heading = /^#\s+(.+?)\s*#*\s*$/.exec(first);
  if (
    heading &&
    title &&
    heading[1]!.trim().toLowerCase() === title.trim().toLowerCase()
  ) {
    text = text.slice(first.length).trim();
  }
  return importValueHash(text);
}

/** The baseline a create writes: each field's hash (the body as stored). */
export function importFieldHashesOf(op: EntityOp): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fileFields(op)) {
    out[k] =
      k === "body" && typeof v === "string"
        ? importBodyHash(v, op.title)
        : importValueHash(v);
  }
  return out;
}

/** One link row of the root, as read (`readImportSourceLinks`). */
export interface ImportSourceLinkRow {
  path: string;
  entityId: string;
  kind: string;
  title: string | null;
  /** `properties.contentHash`; null when the import never wrote it. */
  contentHash: string | null;
  /** `properties.sourcePath`; null when the import never wrote it. */
  sourcePath: string | null;
  /** The entity's body lives in a document (`entities.document_id`). */
  hasBodyDocument: boolean;
  deleted: boolean;
}

/** What this root imported before, by relative path. */
export type KnownImportedItem = ImportSourceLinkRow;

/**
 * A path as the import compares it: Unicode NFC. A run reads its paths in NFC
 * (`ImportOrchestrator` normalises them on entry); a path an earlier run
 * stored in another form (NFD, as macOS file names often come) is the same
 * file, so stored keys are compared in NFC on read, never migrated.
 */
export const importPathKey = (path: string): string => path.normalize("NFC");

/**
 * Path (NFC) → what this root imported there. A live entity wins over a
 * deleted one; a link left behind by a MOVE (the entity's `sourcePath` names
 * another path) is stale and ignored, so a new file at the old path is a new
 * file. The row keeps the path as it was stored.
 */
export function indexImportSourceLinks(
  rows: ReadonlyArray<ImportSourceLinkRow>
): Map<string, KnownImportedItem> {
  const known = new Map<string, KnownImportedItem>();
  for (const r of rows) {
    const key = importPathKey(r.path);
    if (
      !r.deleted &&
      r.sourcePath !== null &&
      importPathKey(r.sourcePath) !== key
    ) {
      continue;
    }
    const prior = known.get(key);
    if (!prior || (prior.deleted && !r.deleted)) known.set(key, r);
  }
  return known;
}

/** One keyed file of this run; `ref` is its op's ref when it has one. */
export interface KeyedImportFile {
  path: string;
  contentHash: string;
  ref?: string;
}

export type ImportFileStatus =
  "new" | "unchanged" | "changed" | "moved" | "deletedInPod";

export interface ImportFileClassification {
  status: Map<string, ImportFileStatus>;
  /** path → the entity it is (unchanged, changed, moved, deleted). */
  entityOf: Map<string, KnownImportedItem>;
  /** new path → the path it moved from. */
  movedFrom: Map<string, string>;
  /** Imported before under this root, absent now, not moved. */
  missing: KnownImportedItem[];
}

/**
 * Sort this run's files against what the root imported before. Pure; the
 * deep (AI) path calls it BEFORE structuring, to read only the new files.
 */
export function classifyImportFiles(
  files: ReadonlyArray<KeyedImportFile>,
  known: ReadonlyMap<string, KnownImportedItem>
): ImportFileClassification {
  const status = new Map<string, ImportFileStatus>();
  const entityOf = new Map<string, KnownImportedItem>();
  const movedFrom = new Map<string, string>();
  const present = new Set(files.map((f) => f.path));
  // A live entity none of whose paths is in this run.
  const absent = [...known.entries()].filter(
    ([path, k]) => !k.deleted && !present.has(path)
  );
  const absentByHash = new Map<string, Array<[string, KnownImportedItem]>>();
  for (const entry of absent) {
    if (!entry[1].contentHash) continue;
    const list = absentByHash.get(entry[1].contentHash) ?? [];
    list.push(entry);
    absentByHash.set(entry[1].contentHash, list);
  }
  const unknownByHash = new Map<string, number>();
  for (const f of files) {
    if (!known.has(f.path)) {
      unknownByHash.set(
        f.contentHash,
        (unknownByHash.get(f.contentHash) ?? 0) + 1
      );
    }
  }
  const movedAway = new Set<string>();
  for (const f of files) {
    const k = known.get(f.path);
    if (k?.deleted) {
      status.set(f.path, "deletedInPod");
      entityOf.set(f.path, k);
    } else if (k) {
      status.set(
        f.path,
        k.contentHash === f.contentHash ? "unchanged" : "changed"
      );
      entityOf.set(f.path, k);
    } else {
      // A move only when the pairing is unambiguous on both sides.
      const candidates = absentByHash.get(f.contentHash) ?? [];
      if (candidates.length === 1 && unknownByHash.get(f.contentHash) === 1) {
        const [from, item] = candidates[0]!;
        status.set(f.path, "moved");
        entityOf.set(f.path, item);
        movedFrom.set(f.path, from);
        movedAway.add(from);
      } else {
        status.set(f.path, "new");
      }
    }
  }
  const missing = absent
    .filter(([path]) => !movedAway.has(path))
    .map(([, k]) => k)
    .sort((a, b) => a.path.localeCompare(b.path));
  return { status, entityOf, movedFrom, missing };
}

/** Why a changed body is not rewritten: its document could not be read now. */
export const BODY_PENDING =
  "the file's body changed but the entity's body document could not be read to compare: not rewritten";

/** Why a field is not written: the person changed it in the pod too. */
export const FIELD_CONFLICT =
  "changed in the pod since the last import and in the file: not overwritten";

/** Rows listed per bucket (counts are always complete). */
const REIMPORT_LIST_CAP = 200;
/** Characters of a value shown in a row. */
const VALUE_EXCERPT = 200;

const excerpt = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > VALUE_EXCERPT ? s.slice(0, VALUE_EXCERPT) : s;
};

export interface ReimportRow {
  path: string;
  entityId: string;
  title: string | null;
}

export interface ReimportFieldChange {
  field: string;
  /** The pod's value now (excerpt). */
  before: string | null;
  /** The file's value now (excerpt). */
  after: string | null;
  status: "update" | "conflict" | "body_pending";
}

export interface ReimportChangedRow extends ReimportRow {
  /** True when this proposal carries an update of this entity. */
  applied: boolean;
  fields: ReimportFieldChange[];
  /** Why some or all of it is not written. */
  reason?: string;
}

export interface ReimportMovedRow extends ReimportRow {
  /** The path the file was imported from before. */
  from: string;
}

/** What the reviewer is shown about a re-run (proposal `data.reimport`). */
export interface ReimportSummary {
  provider: string;
  /** Keyed files in this run. */
  files: number;
  new: number;
  unchanged: number;
  /** Changed files, applied or not. */
  changed: number;
  /** Changed files this proposal updates. */
  updated: number;
  /** Fields left alone because the person changed them too. */
  conflicts: number;
  moved: number;
  deletedInPod: number;
  /** Imported before under this root, absent from this run: never deleted. */
  missing: number;
  /**
   * Records an earlier run drew out of a file this run read again, neither
   * linked nor drawn again: never deleted.
   */
  noLongerDrawn: number;
  rows: {
    changed: ReimportChangedRow[];
    moved: ReimportMovedRow[];
    deletedInPod: ReimportRow[];
    missing: ReimportRow[];
    /** `path`: the file the record was drawn from. */
    noLongerDrawn: ReimportRow[];
  };
}

export interface ReimportPlan {
  operations: CompositeProposalOperation[];
  /** Paths of the unchanged files: nothing of theirs is filed or staged again. */
  unchangedPaths: Set<string>;
  /** Dropped refs → the entity they are. */
  resolvedRefs: Map<string, string>;
  /** Refs of files whose file did not change: their links did not either. */
  unchangedRefs: Set<string>;
  /** Refs whose entity existed before this run. */
  madeBefore: Set<string>;
  /** Refs whose entity was deleted in the pod: no edge may touch them. */
  goneRefs: Set<string>;
  /** True when the plan carries a create, an update or a move. */
  filesSomething: boolean;
  summary: ReimportSummary;
}

const rowOf = (path: string, k: KnownImportedItem): ReimportRow => ({
  path,
  entityId: k.entityId,
  title: k.title,
});

/** A changed entity as it is now (`readChangedEntities`). */
export interface ImportedEntityNow {
  title: string | null;
  properties: Record<string, unknown>;
  /** Its body document, when it has one and it could be read. */
  body?: { documentId: string; revision: number; content: string };
  /** It has a body document that could not be read (never "no body"). */
  bodyUnread?: true;
  /** Its kind. */
  kind?: string;
}

/**
 * Per field, what the FILE changed since the import wrote it (file-now vs the
 * stored `importFieldHashes`): a field the file did not change is left alone,
 * whatever the pod holds; one the file changed is updated when the pod still
 * holds what the import wrote (or nothing, when there is no record of it), and
 * is a conflict when the person changed it too. A body in a document is
 * compared the same way, on its stored text (`importBodyHash`), and rewritten
 * as a new version of that document (`body`); unreadable, it is listed
 * (`body_pending`).
 */
function diffFields(
  op: EntityOp,
  k: Pick<KnownImportedItem, "hasBodyDocument">,
  current: ImportedEntityNow | undefined
): {
  fields: ReimportFieldChange[];
  updates: Record<string, unknown>;
  newTitle: string | undefined;
  body: { content: string; baseRevision: number } | undefined;
  baseline: Record<string, string>;
  bodyPending: boolean;
} {
  const then =
    current?.properties.importFieldHashes &&
    typeof current.properties.importFieldHashes === "object"
      ? (current.properties.importFieldHashes as Record<string, string>)
      : undefined;
  const baseline: Record<string, string> = { ...(then ?? {}) };
  const fields: ReimportFieldChange[] = [];
  const updates: Record<string, unknown> = {};
  let newTitle: string | undefined;
  let bodyPending = false;
  let body: { content: string; baseRevision: number } | undefined;
  for (const [field, value] of fileFields(op)) {
    // A body in a document (a long note's; or a short file body of an entity
    // whose body is already a document) is one field, `body`.
    if (
      typeof value === "string" &&
      (field === "body" || (field === "content" && k.hasBodyDocument))
    ) {
      const nowBody = importBodyHash(value, op.title);
      if (then?.body === nowBody) continue; // the file did not change it
      if (!current?.body) {
        bodyPending = true;
        fields.push({
          field: "body",
          before: null,
          after: excerpt(value),
          status: "body_pending",
        });
        continue;
      }
      const podBody = importBodyHash(
        current.body.content,
        current.title ?? op.title
      );
      if (podBody === nowBody) {
        baseline.body = nowBody; // already what the file says
        continue;
      }
      const untouched =
        then?.body !== undefined
          ? podBody === then.body
          : isEmptyValue(current.body.content);
      fields.push({
        field: "body",
        before: excerpt(current.body.content),
        after: excerpt(value),
        status: untouched ? "update" : "conflict",
      });
      if (untouched) {
        body = { content: value, baseRevision: current.body.revision };
        baseline.body = nowBody;
      }
      continue;
    }
    // A short body the AI path recorded as `body` (its note carries the text
    // as `content` on the op) and the pod keeps as the `content` property:
    // the file's `content` is that body, compared as one.
    const bodyAlias =
      field === "content" &&
      typeof value === "string" &&
      then?.content === undefined &&
      then?.body !== undefined;
    const key = bodyAlias ? "body" : field;
    const hashOf = (v: unknown) =>
      bodyAlias
        ? importBodyHash(typeof v === "string" ? v : "", op.title)
        : importValueHash(v);
    const nowHash = hashOf(value);
    if (then?.[key] === nowHash) continue; // the file did not change it
    const podValue =
      field === "title" ? current?.title : current?.properties[field];
    if (hashOf(podValue) === nowHash) {
      baseline[key] = nowHash; // already what the file says
      continue;
    }
    const podUntouched =
      then?.[key] !== undefined
        ? hashOf(podValue) === then[key]
        : isEmptyValue(podValue);
    if (podUntouched) {
      if (field === "title") newTitle = value as string;
      else updates[field] = value;
      baseline[key] = nowHash;
      fields.push({
        field,
        before: excerpt(podValue),
        after: excerpt(value),
        status: "update",
      });
    } else {
      fields.push({
        field,
        before: excerpt(podValue),
        after: excerpt(value),
        status: "conflict",
      });
    }
  }
  return { fields, updates, newTitle, body, baseline, bodyPending };
}

/**
 * What a record says once its file is found at another path: where it lives
 * now, and what the path itself sets (its folder) where the person has not
 * changed it. The text is the same file, so the body is not rewritten.
 */
export function movedFilePatch(
  op: EntityOp,
  k: Pick<KnownImportedItem, "hasBodyDocument">,
  current: ImportedEntityNow | undefined,
  path: string
): {
  patch: { title?: string; properties: Record<string, unknown> };
  conflicts: number;
} {
  const moved = diffFields(op, k, current);
  return {
    patch: {
      ...(moved.newTitle !== undefined ? { title: moved.newTitle } : {}),
      properties: {
        ...moved.updates,
        sourcePath: path,
        importFieldHashes: moved.baseline,
      },
    },
    conflicts: moved.fields.filter((f) => f.status === "conflict").length,
  };
}

/**
 * Fold this run's keyed files into the operations: unchanged → dropped,
 * changed → `update_entity` of what the file (and only the file) changed,
 * moved → the link follows the file, new → a keyed create. A keyed file with
 * no op (the deep path reads only new files) is classified all the same; a
 * changed one is listed with `changedWithoutOpReason`.
 *
 * `currentByEntityId` holds the title and properties of the CHANGED entities
 * (the caller reads those only).
 */
export function planReimport(args: {
  operations: ReadonlyArray<CompositeProposalOperation>;
  provider: string;
  files: ReadonlyArray<KeyedImportFile>;
  known: ReadonlyMap<string, KnownImportedItem>;
  currentByEntityId: ReadonlyMap<string, ImportedEntityNow>;
  changedWithoutOpReason?: string;
}): ReimportPlan {
  const cls = classifyImportFiles(args.files, args.known);
  const fileByRef = new Map(
    args.files.flatMap((f) => (f.ref ? [[f.ref, f] as const] : []))
  );
  const resolvedRefs = new Map<string, string>();
  const unchangedRefs = new Set<string>();
  const madeBefore = new Set<string>();
  const goneRefs = new Set<string>();
  const unchangedPaths = new Set<string>();
  const changedRows: ReimportChangedRow[] = [];
  const movedRows: ReimportMovedRow[] = [];
  const deletedRows: ReimportRow[] = [];
  const moveLinks: CompositeProposalOperation[] = [];
  let created = 0;
  let unchangedCount = 0;
  let conflicts = 0;
  const opRefs = new Set(
    args.operations.flatMap((op) =>
      op.op === "create_entity" && op.ref ? [op.ref] : []
    )
  );

  const out = args.operations.map((op): CompositeProposalOperation | null => {
    if (op.op !== "create_entity" || !op.ref) return op;
    const file = fileByRef.get(op.ref);
    if (!file) return op;
    const status = cls.status.get(file.path)!;
    const k = cls.entityOf.get(file.path);
    const provenance = {
      sourcePath: file.path,
      contentHash: file.contentHash,
      importFieldHashes: importFieldHashesOf(op),
    };
    if (status === "new") {
      created++;
      return {
        ...op,
        properties: { ...(op.properties ?? {}), ...provenance },
        externalLinks: [
          ...(op.externalLinks ?? []),
          { provider: args.provider, externalId: file.path },
        ],
      };
    }
    if (status === "deletedInPod") {
      goneRefs.add(op.ref);
      deletedRows.push(rowOf(file.path, k!));
      return null;
    }
    madeBefore.add(op.ref);
    if (status === "unchanged") {
      unchangedCount++;
      unchangedPaths.add(file.path);
      unchangedRefs.add(op.ref);
      resolvedRefs.set(op.ref, k!.entityId);
      return null;
    }
    if (status === "moved") {
      const from = cls.movedFrom.get(file.path)!;
      movedRows.push({ ...rowOf(file.path, k!), from });
      unchangedRefs.add(op.ref);
      // The link follows the file (a linked op registers it), and the
      // entity says where it lives now. Its content is the same file.
      moveLinks.push({
        op: "create_entity",
        ref: `${op.ref}~moved`,
        profileSlug: k!.kind,
        ...(k!.title ? { title: k!.title } : {}),
        existingEntityId: k!.entityId,
        externalLinks: [{ provider: args.provider, externalId: file.path }],
      });
      const moved = movedFilePatch(
        op,
        k!,
        args.currentByEntityId.get(k!.entityId),
        file.path
      );
      conflicts += moved.conflicts;
      return {
        op: "update_entity",
        ref: op.ref,
        entityId: k!.entityId,
        patch: moved.patch,
      };
    }
    // CHANGED: what the file changed since the import wrote it.
    const { fields, updates, newTitle, body, baseline, bodyPending } =
      diffFields(op, k!, args.currentByEntityId.get(k!.entityId));
    conflicts += fields.filter((f) => f.status === "conflict").length;
    const hasConflict = fields.some((f) => f.status === "conflict");
    const applied =
      newTitle !== undefined ||
      body !== undefined ||
      Object.keys(updates).length > 0;
    if (!applied && !hasConflict && !bodyPending) {
      // Nothing the pod does not already say: as good as unchanged.
      unchangedCount++;
      unchangedRefs.add(op.ref);
      resolvedRefs.set(op.ref, k!.entityId);
      return null;
    }
    const reasons = [
      ...(hasConflict ? [FIELD_CONFLICT] : []),
      ...(bodyPending ? [BODY_PENDING] : []),
    ];
    changedRows.push({
      ...rowOf(file.path, k!),
      applied,
      fields,
      ...(reasons.length > 0 ? { reason: reasons.join("; ") } : {}),
    });
    if (!applied) {
      resolvedRefs.set(op.ref, k!.entityId);
      return null;
    }
    return {
      op: "update_entity",
      ref: op.ref,
      entityId: k!.entityId,
      patch: {
        ...(newTitle !== undefined ? { title: newTitle } : {}),
        ...(body ? { body } : {}),
        properties: {
          ...updates,
          sourcePath: file.path,
          importFieldHashes: baseline,
          // The file's text counts as imported only once all of it is.
          ...(reasons.length === 0 ? { contentHash: file.contentHash } : {}),
        },
      },
    };
  });

  // Keyed files with no op of their own (the deep path read only new files).
  for (const f of args.files) {
    if (f.ref && opRefs.has(f.ref)) continue;
    const status = cls.status.get(f.path)!;
    const k = cls.entityOf.get(f.path);
    if (status === "unchanged") {
      unchangedCount++;
      unchangedPaths.add(f.path);
    } else if (status === "changed") {
      changedRows.push({
        ...rowOf(f.path, k!),
        applied: false,
        fields: [],
        ...(args.changedWithoutOpReason
          ? { reason: args.changedWithoutOpReason }
          : {}),
      });
    } else if (status === "deletedInPod") {
      deletedRows.push(rowOf(f.path, k!));
    } else if (status === "moved") {
      const from = cls.movedFrom.get(f.path)!;
      movedRows.push({ ...rowOf(f.path, k!), from });
      moveLinks.push(
        {
          op: "create_entity",
          ref: `moved:${f.path}`,
          profileSlug: k!.kind,
          ...(k!.title ? { title: k!.title } : {}),
          existingEntityId: k!.entityId,
          externalLinks: [{ provider: args.provider, externalId: f.path }],
        },
        {
          op: "update_entity",
          ref: `moved-path:${f.path}`,
          entityId: k!.entityId,
          patch: { properties: { sourcePath: f.path } },
        }
      );
    }
  }

  const operations = [
    ...out.filter((op): op is CompositeProposalOperation => op !== null),
    ...moveLinks,
  ];
  const updated = changedRows.filter((r) => r.applied).length;
  const missing = cls.missing.map((k) => rowOf(k.path, k));
  return {
    operations,
    unchangedPaths,
    resolvedRefs,
    unchangedRefs,
    madeBefore,
    goneRefs,
    filesSomething: created > 0 || updated > 0 || movedRows.length > 0,
    summary: {
      provider: args.provider,
      files: args.files.length,
      new: created,
      unchanged: unchangedCount,
      changed: changedRows.length,
      updated,
      conflicts,
      moved: movedRows.length,
      deletedInPod: deletedRows.length,
      missing: missing.length,
      noLongerDrawn: 0,
      rows: {
        changed: changedRows.slice(0, REIMPORT_LIST_CAP),
        moved: movedRows.slice(0, REIMPORT_LIST_CAP),
        deletedInPod: deletedRows.slice(0, REIMPORT_LIST_CAP),
        missing: missing.slice(0, REIMPORT_LIST_CAP),
        noLongerDrawn: [],
      },
    },
  };
}

/**
 * A file moved under ANOTHER source root is unknown to this root's keys, so
 * the classification counts it `new`; the identity match then links it to the
 * record it was (`planImportIdentities`, rule 4) and its row reads "moved
 * from …". The summary counts it as what the row says: moved, not new.
 */
export function withIdentityMoves(
  summary: ReimportSummary,
  moves: readonly ReimportMovedRow[]
): ReimportSummary {
  if (moves.length === 0) return summary;
  return {
    ...summary,
    new: summary.new - moves.length,
    moved: summary.moved + moves.length,
    rows: {
      ...summary.rows,
      moved: [...summary.rows.moved, ...moves].slice(0, REIMPORT_LIST_CAP),
    },
  };
}

/**
 * Settle the graph's relations against a re-run, whatever stage made them
 * (the item's own links, folder notes): an edge touching an entity deleted in
 * the pod is dropped; an edge from an unchanged file to an entity that
 * existed before is dropped (its file, so its links, did not change: the edge
 * exists, or the person removed it), and so is a folder note's `parent_of`
 * between two notes that existed before; every end naming a dropped item
 * targets its entity id (a relation op accepts a real id). Returns a new
 * array.
 */
export function settleReimportRelations(
  operations: ReadonlyArray<CompositeProposalOperation>,
  plan: Pick<
    ReimportPlan,
    "resolvedRefs" | "unchangedRefs" | "madeBefore" | "goneRefs"
  >
): CompositeProposalOperation[] {
  return operations
    .filter(
      (op) =>
        op.op !== "create_relation" ||
        !(
          plan.goneRefs.has(op.sourceRef) ||
          plan.goneRefs.has(op.targetRef) ||
          (plan.madeBefore.has(op.targetRef) &&
            (plan.unchangedRefs.has(op.sourceRef) ||
              // A folder's hierarchy between two notes an earlier run made
              // was filed then; it is not the file's content.
              (op.type === "parent_of" && plan.madeBefore.has(op.sourceRef))))
        )
    )
    .map((op): CompositeProposalOperation =>
      op.op === "create_relation"
        ? {
            ...op,
            sourceRef: plan.resolvedRefs.get(op.sourceRef) ?? op.sourceRef,
            targetRef: plan.resolvedRefs.get(op.targetRef) ?? op.targetRef,
          }
        : op
    );
}

/** A record an earlier import drew from a note, as the pod holds it now. */
export interface DrawnBeforeEntity extends DrawnBeforeRecord {
  id: string;
  kind: string;
}

/** What the pod already holds around the records a run's notes are linked to. */
export interface MatchedRecordEdges {
  edges: Array<{
    type: string;
    sourceEntityId: string;
    targetEntityId: string;
  }>;
  /** note id → the records drawn from it, oldest first. */
  drawnBefore: Map<string, DrawnBeforeEntity[]>;
}

/** An op ref → the pod entity it names, when it names one. */
function podIdsByRef(
  operations: ReadonlyArray<CompositeProposalOperation>
): (ref: string) => string | undefined {
  const linked = new Map<string, string | undefined>();
  for (const op of operations) {
    if (op.op === "create_entity" && op.ref)
      linked.set(op.ref, op.existingEntityId);
  }
  // A ref no op of the run carries is already a real id.
  return (ref) => (linked.has(ref) ? linked.get(ref) : ref);
}

/**
 * The pod ids of the run's linked notes (`noteRefs`) to read the pod around,
 * or none when nothing could be settled against them: no record drawn out of
 * one and no edge between two entities the pod holds. A first import reads
 * nothing.
 */
export function matchedNoteIds(
  operations: ReadonlyArray<CompositeProposalOperation>,
  noteRefs: ReadonlySet<string>
): string[] {
  const ids = new Set<string>();
  for (const op of operations) {
    if (op.op === "create_entity" && op.ref && noteRefs.has(op.ref)) {
      if (op.existingEntityId) ids.add(op.existingEntityId);
    }
  }
  if (ids.size === 0) return [];
  const idOf = podIdsByRef(operations);
  const settles = operations.some((op) => {
    if (op.op !== "create_relation") return false;
    const target = idOf(op.targetRef);
    if (!target) return false;
    return (
      idOf(op.sourceRef) !== undefined ||
      (op.type === DRAWN_FROM_NOTE_RELATION && ids.has(target))
    );
  });
  return settles ? [...ids] : [];
}

/**
 * Settle a run against what the pod already holds around its linked notes: a
 * record drawn again from one of them is linked to the older record
 * (`extracted-records.ts` rule 10), and an edge the pod already has is not
 * filed again. A record that restates an older copy of its note
 * (`isNoteStandIn`: titled as that copy or as the note) is not made: its links
 * go to the note, and the next record
 * of its section (`runnersUp`: its ref → their rows, best first) is made in its
 * place, settled the same way, unless it folds too or the run already holds a
 * record of its kind and name. `foldStandIns: false` (the units engine, plan
 * 4ad38d8f: each record is a unit of the note, never a stand-in for it)
 * folds none: a record is linked to an older one or made. Returns a new array.
 */
export function settleAgainstPod<
  T extends { operations: ReadonlyArray<CompositeProposalOperation> },
>(
  operations: ReadonlyArray<CompositeProposalOperation>,
  { drawnBefore, edges }: MatchedRecordEdges,
  titleKey: (title: string) => string,
  runnersUp: ReadonlyMap<string, ReadonlyArray<T>> = new Map(),
  foldStandIns = true
): {
  operations: CompositeProposalOperation[];
  /** Refs of the drawn records now linked to an older one. */
  linkedRefs: Set<string>;
  /** The drawn records folded into their note: ref → title. */
  folded: Map<string, string>;
  /** The runners-up made in a folded record's place. */
  promoted: T[];
  existingEdgesSkipped: number;
} {
  const idOf = podIdsByRef(operations);
  /** Note id → the run's own row of it: its text, title and the ref naming it. */
  const noteRows = new Map<
    string,
    { text: string; title?: string; ref: string }
  >();
  for (const op of operations) {
    if (op.op !== "create_entity" || !op.existingEntityId) continue;
    const text = op.content ?? op.properties?.content;
    const ref = op.ref ?? op.existingEntityId;
    if (typeof text === "string")
      noteRows.set(op.existingEntityId, {
        text,
        ...(op.title ? { title: op.title } : {}),
        ref,
      });
  }
  // Record ref → the matched notes it is drawn from.
  const drawnFrom = new Map<string, string[]>();
  const heldAside = [...runnersUp.values()].flat();
  for (const op of [...operations, ...heldAside.flatMap((r) => r.operations)]) {
    if (op.op !== "create_relation" || op.type !== DRAWN_FROM_NOTE_RELATION)
      continue;
    const noteId = idOf(op.targetRef);
    if (!noteId || !drawnBefore.has(noteId)) continue;
    drawnFrom.set(op.sourceRef, [
      ...(drawnFrom.get(op.sourceRef) ?? []),
      noteId,
    ]);
  }

  /** Record ref → the older record it is, and the notes that one is on. */
  const linked = new Map<string, { id: string; notes: Set<string> }>();
  /** Record ref → the ref of the note it is folded into. */
  const foldedInto = new Map<string, string>();
  const folded = new Map<string, string>();
  const promoted: T[] = [];
  /** The older record a drawn record is, or the ref of the note it folds into. */
  const settle = (
    op: Extract<CompositeProposalOperation, { op: "create_entity" }>
  ): { older: DrawnBeforeEntity } | { into: string } | undefined => {
    if (!op.ref || op.existingEntityId) return undefined;
    const excerpt = op.content ?? op.properties?.content;
    for (const noteId of drawnFrom.get(op.ref) ?? []) {
      const row = noteRows.get(noteId);
      const text = row?.text;
      const record = {
        title: op.title ?? "",
        ...(typeof excerpt === "string" ? { excerpt } : {}),
      };
      const match = (candidates: DrawnBeforeEntity[]) =>
        drawnBeforeMatch(record, candidates, { titleKey, noteText: text });
      const all = drawnBefore.get(noteId)!;
      // A person or an act is linked as before; an idea never to a stand-in.
      const idea = !isNamedOrActKind(op.profileSlug);
      const standIns = idea ? all.filter((c) => isNoteStandIn(c, text)) : [];
      const older = match(all.filter((c) => !standIns.includes(c)));
      if (!older) {
        // A copy is told by the note's text, so only a run that holds the
        // note's row folds into it. Only an idea that restates the note
        // folds: titled as the copy or as the note. A copy holds every
        // passage of the note, so a passage or title words found in it say
        // nothing (round 31: The standard model.md lost three section ideas
        // to an older copy); such an idea is made.
        const key = titleKey(record.title);
        const restates =
          (row?.title !== undefined && titleKey(row.title) === key) ||
          standIns.some((c) => c.title && titleKey(c.title) === key);
        if (!foldStandIns || !row || standIns.length === 0 || !restates)
          continue;
        return { into: row.ref };
      }
      return { older };
    }
    return undefined;
  };
  /** The row of a record linked to the older one it is. */
  const linkOlder = (
    op: Extract<CompositeProposalOperation, { op: "create_entity" }> & {
      ref: string;
    },
    older: DrawnBeforeEntity
  ): CompositeProposalOperation => {
    linked.set(op.ref, {
      id: older.id,
      notes: new Set(
        [...drawnBefore]
          .filter(([, list]) => list.some((r) => r.id === older.id))
          .map(([note]) => note)
      ),
    });
    return {
      op: "create_entity",
      ref: op.ref,
      profileSlug: older.kind,
      title: older.title ?? op.title,
      existingEntityId: older.id,
      ...(op.targetWorkspaceId
        ? { targetWorkspaceId: op.targetWorkspaceId }
        : {}),
      ...(op.projectId ? { projectId: op.projectId } : {}),
    };
  };
  // A runner-up of the kind and name of a row the run holds would be a twin.
  const rowKeys = new Set(
    operations.flatMap((op) =>
      op.op === "create_entity" && op.title
        ? [`${op.profileSlug}|${titleKey(op.title)}`]
        : []
    )
  );
  const settled = operations.flatMap((op): CompositeProposalOperation[] => {
    if (op.op !== "create_entity" || !op.ref) return [op];
    const ref = op.ref;
    const verdict = settle(op);
    if (!verdict) return [op];
    if ("older" in verdict) return [linkOlder({ ...op, ref }, verdict.older)];
    foldedInto.set(ref, verdict.into);
    folded.set(ref, op.title ?? "");
    // Its section's next record takes its place, unless that one folds too.
    for (const next of runnersUp.get(ref) ?? []) {
      const record = next.operations.find(
        (
          o
        ): o is Extract<CompositeProposalOperation, { op: "create_entity" }> =>
          o.op === "create_entity"
      );
      if (!record?.ref || !record.title) continue;
      if (rowKeys.has(`${record.profileSlug}|${titleKey(record.title)}`))
        continue;
      const its = settle(record);
      if (its && "into" in its) continue;
      promoted.push(next);
      const made =
        its && "older" in its
          ? linkOlder({ ...record, ref: record.ref }, its.older)
          : record;
      return [op, ...next.operations.map((o) => (o === record ? made : o))];
    }
    return [op];
  });

  const held = new Set(
    edges.map((e) => `${e.type}|${e.sourceEntityId}|${e.targetEntityId}`)
  );
  let existingEdgesSkipped = 0;
  // A folded record's links go to its note; what drew it from there goes.
  const filed = new Set<string>();
  const unfolded = settled.flatMap((op): CompositeProposalOperation[] => {
    if (op.op === "create_entity")
      return op.ref && foldedInto.has(op.ref) ? [] : [op];
    if (op.op !== "create_relation") return [op];
    const source = foldedInto.get(op.sourceRef);
    const target = foldedInto.get(op.targetRef);
    if (!source && !target) return [op];
    if (source && op.type === DRAWN_FROM_NOTE_RELATION) return [];
    const moved = {
      ...op,
      sourceRef: source ?? op.sourceRef,
      targetRef: target ?? op.targetRef,
    };
    const from = idOf(moved.sourceRef) ?? moved.sourceRef;
    const to = idOf(moved.targetRef) ?? moved.targetRef;
    const edge = `${op.type}|${from}|${to}`;
    if (from === to || filed.has(edge)) return [];
    filed.add(edge);
    return [moved];
  });
  const kept = unfolded.filter((op) => {
    if (op.op !== "create_relation") return true;
    const older = linked.get(op.sourceRef);
    const target = linked.get(op.targetRef)?.id ?? idOf(op.targetRef);
    // The older record is already joined to this note, in one form or the
    // other (`derived_from`, or the note's `references` before round 17).
    if (
      older &&
      op.type === DRAWN_FROM_NOTE_RELATION &&
      target &&
      older.notes.has(target)
    )
      return false;
    const source = older?.id ?? idOf(op.sourceRef);
    if (source && target && held.has(`${op.type}|${source}|${target}`)) {
      existingEdgesSkipped++;
      return false;
    }
    return true;
  });
  return {
    operations: kept,
    linkedRefs: new Set(linked.keys()),
    folded,
    promoted,
    existingEdgesSkipped,
  };
}

/**
 * The records the pod holds as drawn from a note this run read again
 * (`fileByNoteRef`: note ref → its file) that no row of the run links: not
 * matched as drawn before, not matched by name. A report only, each record
 * once. `operations` are the settled ones. Only a record an import made is
 * listed: it hangs off the note by `derived_from`, or it carries an import's
 * source. A record the note only `references` (a link a person may have
 * made) is never said to be "no longer drawn".
 */
export function recordsNoLongerDrawn(
  operations: ReadonlyArray<CompositeProposalOperation>,
  { drawnBefore, edges }: MatchedRecordEdges,
  fileByNoteRef: ReadonlyMap<string, string>
): ReimportRow[] {
  const drawnFrom = new Set(
    edges.flatMap((e) =>
      e.type === DRAWN_FROM_NOTE_RELATION
        ? [`${e.sourceEntityId}|${e.targetEntityId}`]
        : []
    )
  );
  const madeByImport = (record: DrawnBeforeEntity, noteId: string) =>
    drawnFrom.has(`${record.id}|${noteId}`) ||
    Boolean(record.properties[IMPORT_SOURCE_PROPERTY]) ||
    Boolean(record.properties[IMPORT_SOURCE_DOCUMENT_PROPERTY]);
  const idOf = podIdsByRef(operations);
  const seen = new Set(
    operations.flatMap((op) =>
      op.op === "create_entity" && op.existingEntityId
        ? [op.existingEntityId]
        : []
    )
  );
  const rows: ReimportRow[] = [];
  for (const [ref, path] of fileByNoteRef) {
    const noteId = idOf(ref);
    if (!noteId) continue;
    for (const record of drawnBefore.get(noteId) ?? []) {
      if (seen.has(record.id) || !madeByImport(record, noteId)) continue;
      seen.add(record.id);
      rows.push({ path, entityId: record.id, title: record.title });
    }
  }
  return rows;
}

export function withNoLongerDrawn(
  summary: ReimportSummary,
  records: readonly ReimportRow[]
): ReimportSummary {
  return {
    ...summary,
    noLongerDrawn: records.length,
    rows: {
      ...summary.rows,
      noLongerDrawn: records.slice(0, REIMPORT_LIST_CAP),
    },
  };
}

/**
 * A record the pod already held is not drawn from this run's note: the note
 * `mentions` it, never `derived_from` the other way. Run after every step that
 * links a row to an older record; `edges` are the pod's own around the matched
 * notes, so a mention it holds is not filed again. A record linked because an
 * earlier import drew it from this note is already dropped or joined by
 * `settleAgainstPod`.
 */
export function mentionExisting(
  operations: ReadonlyArray<CompositeProposalOperation>,
  edges: MatchedRecordEdges["edges"] = []
): CompositeProposalOperation[] {
  const idOf = podIdsByRef(operations);
  const held = new Set(
    edges.map((e) => `${e.type}|${e.sourceEntityId}|${e.targetEntityId}`)
  );
  return operations.flatMap((op): CompositeProposalOperation[] => {
    if (op.op !== "create_relation" || op.type !== DRAWN_FROM_NOTE_RELATION)
      return [op];
    const record = idOf(op.sourceRef);
    if (!record) return [op];
    const note = idOf(op.targetRef);
    if (note && held.has(`mentions|${note}|${record}`)) return [];
    return [
      {
        ...op,
        type: "mentions",
        sourceRef: op.targetRef,
        targetRef: op.sourceRef,
      },
    ];
  });
}

/**
 * The link types that only say "this one refers to that one", by how much they
 * say: `references` (a link the note itself makes) says more than `mentions`
 * (only the name ties them). One such link per pair of records, whichever way it
 * points. Every other type states structure (`derived_from`, `parent_of`,
 * `belongs_to_project`, a custom one): these never swallow it, it never
 * swallows these, and it is matched on its exact type and direction.
 */
export const REFERENCE_LINK_RANK: ReadonlyMap<string, number> = new Map([
  ["mentions", 1],
  ["references", 2],
]);

/**
 * Drop a referring link the pod or the run already says as well or better: one
 * the pod holds between the pair (either direction, same rank or higher) is not
 * filed again, and of the run's own between a pair only the first of the highest
 * rank stays. Run after every step that links a row to an older record.
 */
export function oneLinkPerPair(
  operations: ReadonlyArray<CompositeProposalOperation>,
  edges: MatchedRecordEdges["edges"] = []
): {
  operations: CompositeProposalOperation[];
  existingEdgesSkipped: number;
} {
  const idOf = podIdsByRef(operations);
  const pairOf = (a: string, b: string): string => [a, b].sort().join("|");
  const held = new Map<string, number>();
  for (const e of edges) {
    const rank = REFERENCE_LINK_RANK.get(e.type);
    if (rank === undefined) continue;
    const pair = pairOf(e.sourceEntityId, e.targetEntityId);
    held.set(pair, Math.max(rank, held.get(pair) ?? 0));
  }
  const best = new Map<
    string,
    { op: CompositeProposalOperation; rank: number }
  >();
  const referring = new Set<CompositeProposalOperation>();
  let existingEdgesSkipped = 0;
  for (const op of operations) {
    if (op.op !== "create_relation") continue;
    const rank = REFERENCE_LINK_RANK.get(op.type);
    if (rank === undefined) continue;
    referring.add(op);
    const pair = pairOf(
      idOf(op.sourceRef) ?? op.sourceRef,
      idOf(op.targetRef) ?? op.targetRef
    );
    if ((held.get(pair) ?? 0) >= rank) existingEdgesSkipped++;
    else if (rank > (best.get(pair)?.rank ?? 0)) best.set(pair, { op, rank });
  }
  const kept = new Set([...best.values()].map((b) => b.op));
  return {
    operations: operations.filter((op) => !referring.has(op) || kept.has(op)),
    existingEdgesSkipped,
  };
}

/**
 * One row per pod record: rows naming the same `existingEntityId` become one,
 * so the review shows the record once and every count counts it once. The
 * first of them is kept, a file's note (`noteRefs`) before a record drawn out
 * of one. A file's note is never dropped: later stages name it by its ref.
 * A dropped row hands its `externalLinks` to the kept one, and its relations
 * point at the kept ref, none filed twice. Run after every step that links a
 * row to an older record. `folded`: dropped ref → kept ref.
 */
export function foldSameRecordRows(
  operations: ReadonlyArray<CompositeProposalOperation>,
  noteRefs: ReadonlySet<string>
): {
  operations: CompositeProposalOperation[];
  folded: Map<string, string>;
} {
  type CreateEntity = Extract<
    CompositeProposalOperation,
    { op: "create_entity" }
  >;
  const rows = operations.filter(
    (op): op is CreateEntity & { ref: string; existingEntityId: string } =>
      op.op === "create_entity" && !!op.ref && !!op.existingEntityId
  );
  const keptRow = new Map<string, (typeof rows)[number]>();
  for (const op of [
    ...rows.filter((r) => noteRefs.has(r.ref)),
    ...rows.filter((r) => !noteRefs.has(r.ref)),
  ]) {
    if (!keptRow.has(op.existingEntityId)) keptRow.set(op.existingEntityId, op);
  }
  const folded = new Map<string, string>();
  /** The records that had more than one row. */
  const records = new Set<string>();
  const links = new Map<string, NonNullable<CreateEntity["externalLinks"]>>();
  for (const op of rows) {
    const kept = keptRow.get(op.existingEntityId)!;
    if (kept === op || noteRefs.has(op.ref)) continue;
    folded.set(op.ref, kept.ref);
    records.add(op.existingEntityId);
    if (op.externalLinks?.length)
      links.set(kept.ref, [
        ...(links.get(kept.ref) ?? []),
        ...op.externalLinks,
      ]);
  }
  if (folded.size === 0) return { operations: [...operations], folded };

  const idOf = podIdsByRef(operations);
  const filed = new Set<string>();
  const out = operations.flatMap((op): CompositeProposalOperation[] => {
    if (op.op === "create_entity" && op.ref) {
      if (folded.has(op.ref)) return [];
      const extra = links.get(op.ref);
      if (!extra) return [op];
      const all = new Map(
        [...(op.externalLinks ?? []), ...extra].map((l) => [
          `${l.provider}|${l.externalId}`,
          l,
        ])
      );
      return [{ ...op, externalLinks: [...all.values()] }];
    }
    if (op.op !== "create_relation") return [op];
    const source = idOf(op.sourceRef);
    const target = idOf(op.targetRef);
    if (records.has(source ?? "") || records.has(target ?? "")) {
      // Both ends are now the one record.
      if (source === target) return [];
      const edge = `${op.type}|${source ?? op.sourceRef}|${target ?? op.targetRef}`;
      if (filed.has(edge)) return [];
      filed.add(edge);
    }
    return [
      {
        ...op,
        sourceRef: folded.get(op.sourceRef) ?? op.sourceRef,
        targetRef: folded.get(op.targetRef) ?? op.targetRef,
      },
    ];
  });
  return { operations: out, folded };
}

/** The entities whose fields a re-run compares (changed and moved files). */
export function changedEntityIds(
  files: ReadonlyArray<KeyedImportFile>,
  known: ReadonlyMap<string, KnownImportedItem>
): string[] {
  const cls = classifyImportFiles(files, known);
  const ids = new Set<string>();
  for (const [path, status] of cls.status) {
    if (status === "changed" || status === "moved") {
      ids.add(cls.entityOf.get(path)!.entityId);
    }
  }
  return [...ids];
}

/**
 * Point each created or updated entity at its staged source document, by the
 * file it was read from. Not content, so the graph's dedup key leaves it out
 * (`computeImportGraphIdempotencyKey`): a re-sent analyze in a new session
 * stages new document rows for the same files. A linked op (`existingEntityId`)
 * writes no property of its own, so it is left alone. Returns a new array.
 */
export function stampImportSourceDocuments(
  operations: ReadonlyArray<CompositeProposalOperation>,
  fileByRef: ReadonlyMap<string, string>,
  documentIdByPath: Readonly<Record<string, string>>
): CompositeProposalOperation[] {
  return operations.map((op): CompositeProposalOperation => {
    if (op.op !== "create_entity" && op.op !== "update_entity") return op;
    const file = op.ref ? fileByRef.get(op.ref) : undefined;
    const documentId = file ? documentIdByPath[file] : undefined;
    if (!documentId) return op;
    if (op.op === "create_entity") {
      if (op.existingEntityId) return op;
      return {
        ...op,
        properties: {
          ...(op.properties ?? {}),
          [IMPORT_SOURCE_DOCUMENT_PROPERTY]: documentId,
        },
      };
    }
    return {
      ...op,
      patch: {
        ...op.patch,
        properties: {
          ...(op.patch.properties ?? {}),
          [IMPORT_SOURCE_DOCUMENT_PROPERTY]: documentId,
        },
      },
    };
  });
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * The re-run's part of the proposal title and room line: what it changes in
 * files it imported before, and what it leaves alone. Empty when none.
 */
export function describeReimport(summary: ReimportSummary): string {
  const pending = summary.changed - summary.updated;
  const parts = [
    summary.updated > 0
      ? `updating ${plural(summary.updated, "changed file", "changed files")}`
      : "",
    summary.conflicts > 0
      ? `${plural(summary.conflicts, "field", "fields")} changed in the pod too (kept)`
      : "",
    pending > 0
      ? `${plural(pending, "changed file", "changed files")} not applied`
      : "",
    summary.moved > 0 ? `${summary.moved} moved` : "",
    summary.unchanged > 0 ? `${summary.unchanged} unchanged` : "",
    summary.deletedInPod > 0
      ? `${summary.deletedInPod} deleted in the pod (not re-created)`
      : "",
    summary.missing > 0
      ? `${summary.missing} no longer in the folder (kept)`
      : "",
    summary.noLongerDrawn > 0
      ? `${plural(summary.noLongerDrawn, "earlier record", "earlier records")} no longer drawn (kept)`
      : "",
  ].filter(Boolean);
  return parts.join(", ");
}
