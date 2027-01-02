/**
 * What a vault import proposes beyond its records (decision 99b638b1, the
 * founder's answers to proposal 2e8ef52e, 16 Dec 2026): PROJECTS from its
 * project folders and VIEWS over what it made. Replaces `folder-views.ts`
 * (one fixed id list per top folder, first import only). Pure: the caller
 * reads the pod (its projects, the view keys a space already holds, the
 * grants) and files the result in the run's ONE proposal.
 *
 * PROJECTS. A folder becomes a proposed project when it is a `project` folder
 * (`corpus-map.ts`), or any folder but a container of projects (`area`) whose
 * folder note says `type: project`, AND it holds 3 notes or more (fewer when
 * a pod project of that name already exists: the new notes are filed into
 * it). Its folder note counts even when the pod already holds it (linked by
 * name): it is then the project's subject. A CONTAINER is never proposed
 * unless its folder note says `type: project` (`containerReason`): a folder
 * named as a numbered bucket ("1 - Ideas", "2. Process"), a topic folder of
 * a knowledge base ("2nd Brain", "Resources", "Areas"-like roots), or an
 * unconfirmed folder whose sub-folders are mostly projects (confirmed ones,
 * or containers of projects); its sub-folders stay candidates of their own.
 * It starts TICKED when its folder note confirms it (frontmatter
 * `type: project`, a status, a goal or a due date; or simply a folder note),
 * unticked otherwise (a `not_confirmed` disposition). A pod project of the
 * same name is reused, never twinned (`projects.create` reuses it by its
 * exact name, and the planner names it exactly as the pod does). On
 * approval its notes, and the records drawn out of them, are filed into it
 * (`projectRef`), and its folder note becomes its subject. A note sits in
 * its deepest proposed project; a folder inside another candidate is part of
 * it unless its own folder note confirms it.
 *
 * BY TITLE (plan e4d69d6b, decisions 3 and 4). A note OUTSIDE every project
 * whose title equals a proposed project's name (trimmed, case and accents
 * folded, nothing fuzzier) joins that project wherever it sits. When that name
 * is also the title of the project's hub note (its folder note, else a member
 * note of that title) both records stay (a re-import tracks each file by its
 * path) and the outside file `references` the hub.
 *
 * VIEWS. Every view is a SAVED FILTER, never a list of ids, with a stable
 * key (`vaultViewKey`) so a re-import finds it instead of making a twin (a
 * key the space already holds is not proposed again; one made meanwhile is
 * reused at approval). With a source (`sourceKey`, the vault's source root)
 * every record the import creates carries it (`IMPORT_SOURCE_PROPERTY`), and
 * the kind, calendar and folder lists show only that vault's records, their
 * keys naming it: another vault, or the space's own records of that kind,
 * are not listed (finding 2757a0e9). A kind list counts what it will show:
 * the new records and the pod records this run stamps with the source. Made:
 * one list per kind with 5+ new records, one list
 * per proposed project (pinned to it: unticking the project unticks it), a
 * calendar of the dated notes (a `date` read from `YYYY-MM-DD` names), and a
 * list per outermost `resource` / `collection` folder (a project's list
 * already covers its folder). Kind, calendar and folder lists live in the
 * import's space and need one; a project's list is pinned to its project.
 * A project's list follows its project; a kind list starts ticked, so a
 * default apply leaves a way to find what was imported; folder and calendar
 * lists start unticked. A
 * kind, calendar or folder list that TWINS a view the space
 * already holds (`existingViews`: the same kinds and an equivalent filter or
 * folder scope, whoever made it) is proposed unticked, its reason naming the
 * view it twins.
 */
import type {
  CompositeCreateEntityOp,
  CompositeCreateProjectOp,
  CompositeCreateViewOp,
  CompositeProposalOperation,
  ProposalItemDisposition,
} from "@synap-core/types/proposals";
import { PROPOSAL_ITEM_FILED_OFF } from "@synap-core/types/proposals";
import type { EntityFilter } from "@synap-core/types/views";
import {
  vaultProjectConfirmed,
  vaultViewKey,
  type VaultProjectProposal,
  type VaultProjectSignal,
  type VaultStructure,
  type VaultViewProposal,
} from "@synap-core/types/imports";
import type { CorpusFolderEntry, CorpusMap } from "./corpus-map.js";
import {
  IMPORT_SOURCE_PROPERTY,
  REFERENCE_LINK_RANK,
} from "./import-stable-identity.js";
import { DRAWN_FROM_NOTE_RELATION } from "./extracted-records.js";

/** A folder needs this many notes to become a proposed project. */
export const VAULT_PROJECT_MIN_NOTES = 3;
/** A kind needs this many new records to get its own list. */
export const VAULT_KIND_VIEW_MIN = 5;
/** A resource / collection folder needs this many notes to get a list. */
export const VAULT_FOLDER_VIEW_MIN = 3;
/** Dated notes needed for a calendar. */
export const VAULT_CALENDAR_MIN = 3;
/** At most this many kind lists (the most populous kinds first). */
const MAX_KIND_VIEWS = 12;

/** A `YYYY-MM-DD` day at the start of a value (a daily note's `date`). */
const DAY = /^\d{4}-\d{2}-\d{2}/;

/** A numbered bucket's prefix: "1 - Ideas", "2. Process", "03) Archive". */
const BUCKET_PREFIX = /^\d{1,2}\s*[-.)]\s*(?=[^\d\s])/;

/**
 * A knowledge-base root, after its bucket prefix: what sits under it is a
 * topic, not a project (PARA's Areas and Resources, a "second brain", a wiki).
 * Linguistic only, EN/FR, like the corpus map's own cues.
 */
const KNOWLEDGE_BASE =
  /^(?:(?:2nd|second|my)\s+brain|brain|areas?|resources?|ressources?|knowledge(?:\s*base)?|wiki|zettelkasten|librar(?:y|ies)|biblioth[eè]que|r[eé]f[eé]rences?)$/;

export interface VaultStructureItem {
  /** Folder segments, outermost first (ImportItem.path). */
  path: ReadonlyArray<string>;
  /** Frontmatter (ImportItem.metadata). */
  metadata?: Record<string, unknown>;
}

/** What a view already in the space shows (see `findViewTwin`). */
export interface ExistingViewShape {
  id: string;
  name: string;
  viewType: string;
  /** The kinds it lists (profile slugs). */
  scopeProfileSlugs: ReadonlyArray<string>;
  filters: ReadonlyArray<EntityFilter>;
}

export interface VaultStructureInput {
  items: ReadonlyArray<VaultStructureItem>;
  /** The op ref of item i's own note (undefined: the item made none). */
  refOfItem: (i: number) => string | undefined;
  operations: ReadonlyArray<CompositeProposalOperation>;
  /** `buildCorpusMap` over the same items (folder intents). */
  corpusMap: CorpusMap;
  /** `planFolderHandling`'s folders (which one has a folder note, by ref). */
  folderHandling: ReadonlyArray<CorpusFolderEntry>;
  /** The import's space (views need one, except a project's). */
  workspaceId: string | null;
  /** The pod projects the caller sees (a same-name one is reused). */
  existingProjects: ReadonlyArray<{ id: string; name: string }>;
  /** Stable view keys the import's space already holds (not proposed again). */
  heldViewKeys: ReadonlySet<string>;
  /** Every view the space already holds, by what it shows (twin check). */
  existingViews?: ReadonlyArray<ExistingViewShape>;
  /** What the person calls a kind's records, plural ("Notes"). */
  kindPlural: (slug: string) => string;
  /** Why projects or views may not be proposed (a grant), else null. */
  withheld?: { projects?: string | null; views?: string | null };
  /**
   * The run's source (its source root id), when it names one: stamped on
   * every record it creates and scoping its kind, calendar and folder lists.
   */
  sourceKey?: string | null;
}

export interface VaultStructurePlan {
  /** The input ops, entity ops filed into their project, + projects + views. */
  operations: CompositeProposalOperation[];
  structure: VaultStructure;
  /** The dispositions of what is filed unticked (`PROPOSAL_ITEM_FILED_OFF`). */
  dispositions: Record<string, ProposalItemDisposition>;
}

const NOT_CONFIRMED: ProposalItemDisposition = {
  status: "reject",
  reasonCode: PROPOSAL_ITEM_FILED_OFF,
};

const norm = (s: string): string =>
  s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

/** A title or name compared by what it says: accents, case, spacing folded. */
const fold = (s: string): string =>
  norm(s).normalize("NFD").replace(/\p{M}/gu, "");

/** "3. 2nd Brain" and "2nd Brain" are one name. */
const unnumbered = (s: string): string =>
  fold(s)
    .replace(/^\d{1,2}\s*[-.)]\s*/, "")
    .trim();

const FOLDER_FIELD = "properties.folder";

const folderFilterOf = (
  filters: ReadonlyArray<EntityFilter>
): EntityFilter | undefined =>
  filters.find(
    (f) =>
      f.field === FOLDER_FIELD &&
      (f.operator === "starts_with" || f.operator === "equals")
  );

/** The filters other than the folder and the import's source, as a key. */
const otherFiltersKey = (filters: ReadonlyArray<EntityFilter>): string =>
  filters
    .filter(
      (f) =>
        f.field !== FOLDER_FIELD &&
        f.field !== `properties.${IMPORT_SOURCE_PROPERTY}`
    )
    .map((f) => `${f.field}|${f.operator}|${fold(String(f.value ?? ""))}`)
    .sort()
    .join("&");

/**
 * The view the space already holds that shows what `view` would: the same
 * kinds, calendar or not, and the same filters apart from the import's own
 * source; a folder list also needs the same folder (its last segment, no
 * bucket number) or the same name without its number. Null: no twin.
 */
export function findViewTwin(
  view: {
    name: string;
    viewType: string;
    scopeProfileSlugs?: ReadonlyArray<string>;
    filters?: ReadonlyArray<EntityFilter>;
  },
  existing: ReadonlyArray<ExistingViewShape>
): ExistingViewShape | null {
  const slugs = [...(view.scopeProfileSlugs ?? [])].sort().join(",");
  const filters = view.filters ?? [];
  const folder = folderFilterOf(filters);
  const leaf = (path: unknown): string =>
    unnumbered(
      String(path ?? "")
        .split("/")
        .filter(Boolean)
        .pop() ?? ""
    );
  for (const e of existing) {
    if (slugs === "" || [...e.scopeProfileSlugs].sort().join(",") !== slugs)
      continue;
    if ((e.viewType === "calendar") !== (view.viewType === "calendar"))
      continue;
    const eFolder = folderFilterOf(e.filters);
    if (folder) {
      const sameFolder = eFolder && leaf(eFolder.value) === leaf(folder.value);
      if (!sameFolder && unnumbered(e.name) !== unnumbered(view.name)) continue;
    } else if (
      eFolder ||
      otherFiltersKey(e.filters) !== otherFiltersKey(filters)
    ) {
      continue;
    }
    return e;
  }
  return null;
}

/** What the folder note's frontmatter says about the folder being a project. */
function frontmatterSaysProject(meta: Record<string, unknown> | undefined): {
  typed: boolean;
  confirms: boolean;
} {
  if (!meta) return { typed: false, confirms: false };
  const type = typeof meta.type === "string" ? norm(meta.type) : "";
  const typed = type === "project" || type === "projet";
  const confirms =
    typed ||
    ["status", "goal", "due", "deadline"].some(
      (k) => meta[k] !== undefined && meta[k] !== null && meta[k] !== ""
    );
  return { typed, confirms };
}

export function planVaultStructure(
  input: VaultStructureInput
): VaultStructurePlan {
  const ops = input.operations;
  const createdRefs = new Set(
    ops.flatMap((o) =>
      o.op === "create_entity" && o.ref && !o.existingEntityId ? [o.ref] : []
    )
  );
  const entityOpByRef = new Map<string, CompositeCreateEntityOp>();
  for (const o of ops)
    if (o.op === "create_entity" && o.ref) entityOpByRef.set(o.ref, o);

  // Each item's note (when this import creates it) and its folder path.
  const noteRefs = new Set<string>();
  const notes: Array<{ i: number; ref: string; folder: string }> = [];
  input.items.forEach((item, i) => {
    const ref = input.refOfItem(i);
    if (!ref || !createdRefs.has(ref)) return;
    noteRefs.add(ref);
    notes.push({ i, ref, folder: item.path.join("/") });
  });
  // The records drawn out of each note: what this import creates, is not
  // itself one of its notes, and `derived_from` the note.
  const drawn = new Map<string, string[]>();
  for (const o of ops) {
    if (
      o.op === "create_relation" &&
      o.type === DRAWN_FROM_NOTE_RELATION &&
      noteRefs.has(o.targetRef) &&
      !noteRefs.has(o.sourceRef) &&
      createdRefs.has(o.sourceRef)
    ) {
      const list = drawn.get(o.targetRef) ?? [];
      list.push(o.sourceRef);
      drawn.set(o.targetRef, list);
    }
  }
  const inFolder = (folder: string, path: string): boolean =>
    path === folder || path.startsWith(`${folder}/`);

  // ── Projects ───────────────────────────────────────────────────────────
  const folderNoteRef = new Map<string, string>();
  for (const f of input.folderHandling)
    if (f.handling === "folder-note" && f.folderNoteRef)
      folderNoteRef.set(f.path, f.folderNoteRef);
  // A folder note the pod already holds (linked by name, `folderNoteGate`):
  // it is a note of its folder, counted there, and the project's subject.
  const linkedFolderNote = new Map<string, string>();
  for (const [folder, ref] of folderNoteRef) {
    const op = entityOpByRef.get(ref);
    if (op?.existingEntityId) linkedFolderNote.set(folder, ref);
  }
  const itemOfRef = new Map<string, number>();
  input.items.forEach((_, i) => {
    const ref = input.refOfItem(i);
    if (ref && !itemOfRef.has(ref)) itemOfRef.set(ref, i);
  });
  const existingByName = new Map(
    input.existingProjects.map((p) => [norm(p.name), p] as const)
  );

  type Candidate = {
    folder: string;
    name: string;
    signal: VaultProjectSignal;
    subjectRef?: string;
    description?: string;
  };
  const candidates: Candidate[] = [];
  if (!input.withheld?.projects) {
    const folders = input.corpusMap.folders;
    const frontmatterOf = (path: string) => {
      const noteRef = folderNoteRef.get(path);
      return frontmatterSaysProject(
        noteRef !== undefined && itemOfRef.has(noteRef)
          ? input.items[itemOfRef.get(noteRef)!]?.metadata
          : undefined
      );
    };
    // Its folder note (or frontmatter) says this folder is a project.
    const confirmed = (path: string): boolean =>
      folderNoteRef.has(path) || frontmatterOf(path).confirms;
    const kbRoot = (name: string, intent: string): boolean =>
      intent === "resource" ||
      KNOWLEDGE_BASE.test(
        name
          .trim()
          .toLowerCase()
          .replace(/^\d{1,2}\s*[-.)]\s*/, "")
          .trim()
      );
    const containerReason = (
      folder: (typeof folders)[number]
    ): string | null => {
      if (BUCKET_PREFIX.test(folder.name.trim())) return "bucket";
      if (
        folders.some(
          (f) =>
            folder.path.startsWith(`${f.path}/`) && kbRoot(f.name, f.intent)
        )
      )
        return "knowledge-base";
      if (confirmed(folder.path)) return null;
      // Mostly projects underneath: a sub-folder that holds projects (an
      // `area`), is confirmed, or holds a confirmed folder.
      const children = folders.filter((f) => f.parentPath === folder.path);
      const projectLike = children.filter(
        (c) =>
          c.intent === "area" ||
          folders.some(
            (f) =>
              (f.path === c.path || f.path.startsWith(`${c.path}/`)) &&
              confirmed(f.path)
          )
      );
      return children.length >= 2 && projectLike.length * 2 > children.length
        ? "holds-projects"
        : null;
    };
    for (const folder of folders) {
      if (folder.intent === "area") continue; // a container of projects
      const noteRef = folderNoteRef.get(folder.path);
      const meta =
        noteRef !== undefined && itemOfRef.has(noteRef)
          ? input.items[itemOfRef.get(noteRef)!]?.metadata
          : undefined;
      const fm = frontmatterSaysProject(meta);
      if (folder.intent !== "project" && !fm.typed) continue;
      if (!fm.typed && containerReason(folder) !== null) continue;
      const signal: VaultProjectSignal = fm.confirms
        ? "frontmatter"
        : noteRef
          ? "folder-note"
          : "folder";
      const goal = typeof meta?.goal === "string" ? meta.goal.trim() : "";
      candidates.push({
        folder: folder.path,
        name: folder.name.trim(),
        signal,
        // Created by this import, or the pod record it was linked to.
        ...(noteRef && entityOpByRef.has(noteRef)
          ? { subjectRef: noteRef }
          : {}),
        ...(goal ? { description: goal.slice(0, 500) } : {}),
      });
    }
  }
  // Each note in its DEEPEST candidate folder that qualifies: deepest first,
  // a folder takes the notes no deeper project took; one that does not
  // qualify leaves its notes to the folder around it. A folder INSIDE another
  // candidate is a part of it (a chapter, a sub-folder), unless its own
  // folder note confirms it: an essay's chapters are not ten projects.
  const insideAnother = (c: Candidate): boolean =>
    candidates.some((o) => o !== c && c.folder.startsWith(`${o.folder}/`));
  // `n`: the new notes it takes; `held`: its folder note when the pod
  // already holds it (one more note of the folder, never filed again).
  const qualifies = (c: Candidate, n: number, held: number): boolean =>
    n > 0 &&
    !(c.signal === "folder" && insideAnother(c)) &&
    (n + held >= VAULT_PROJECT_MIN_NOTES || existingByName.has(norm(c.name)));
  const membersOf = new Map<Candidate, string[]>();
  const heldOf = new Map<Candidate, number>();
  const claimed = new Set<string>();
  for (const c of [...candidates].sort(
    (a, b) => b.folder.length - a.folder.length
  )) {
    const inside = notes.filter(
      (n) => !claimed.has(n.ref) && inFolder(c.folder, n.folder)
    );
    const held = linkedFolderNote.has(c.folder) ? 1 : 0;
    if (!qualifies(c, inside.length, held)) continue;
    membersOf.set(
      c,
      inside.map((n) => n.ref)
    );
    heldOf.set(c, held);
    for (const n of inside) claimed.add(n.ref);
  }

  // A note OUTSIDE every project whose title is a project's name joins it;
  // when that name is also its hub note's title it links to the hub (both
  // records stay: a re-import tracks each file by its path). The name is all
  // that ties them, so the note `mentions` the hub.
  const titleOf = (ref: string): string => {
    const t = entityOpByRef.get(ref)?.title;
    return typeof t === "string" ? fold(t) : "";
  };
  const hubLinks: CompositeProposalOperation[] = [];
  for (const c of candidates) {
    const members = membersOf.get(c);
    if (!members) continue;
    const key = fold(c.name);
    if (key === "") continue;
    const hub =
      folderNoteRef.get(c.folder) ?? members.find((r) => titleOf(r) === key);
    const hubSameTitle = hub !== undefined && titleOf(hub) === key;
    for (const n of notes) {
      if (claimed.has(n.ref) || titleOf(n.ref) !== key) continue;
      members.push(n.ref);
      claimed.add(n.ref);
      if (!hubSameTitle || hub === n.ref) continue;
      // The hub's own link to the note already says it, the other way round.
      const held = ops.some(
        (o) =>
          o.op === "create_relation" &&
          ((o.sourceRef === n.ref && o.targetRef === hub) ||
            (REFERENCE_LINK_RANK.has(o.type) &&
              o.sourceRef === hub &&
              o.targetRef === n.ref))
      );
      if (!held)
        hubLinks.push({
          op: "create_relation",
          type: "mentions",
          sourceRef: n.ref,
          targetRef: hub,
        });
    }
  }

  const projectOps: CompositeCreateProjectOp[] = [];
  const projects: VaultProjectProposal[] = [];
  const dispositions: Record<string, ProposalItemDisposition> = {};
  const projectRefOf = new Map<string, string>(); // entity ref → project ref
  for (const c of candidates) {
    const memberNotes = membersOf.get(c);
    if (!memberNotes) continue;
    const existing = existingByName.get(norm(c.name));
    const ref = `vproject${projectOps.length}`;
    const ticked = vaultProjectConfirmed(c.signal);
    projectOps.push({
      op: "create_project",
      ref,
      // The pod's own spelling: the door reuses a project by its exact name.
      name: existing?.name ?? c.name,
      ...(c.description ? { description: c.description } : {}),
      // A reused project keeps its own subject (the materializer skips it).
      ...(c.subjectRef && !existing ? { subjectRef: c.subjectRef } : {}),
      ...(existing ? { existingProjectId: existing.id } : {}),
      resilient: true,
    });
    for (const note of memberNotes) {
      for (const r of [note, ...(drawn.get(note) ?? [])])
        if (!projectRefOf.has(r)) projectRefOf.set(r, ref);
    }
    if (!ticked) dispositions[ref] = NOT_CONFIRMED;
    projects.push({
      ref,
      name: existing?.name ?? c.name,
      folder: c.folder,
      notes: memberNotes.length + (heldOf.get(c) ?? 0),
      signal: c.signal,
      tickedByDefault: ticked,
      existingProjectId: existing?.id ?? null,
      viewRef: null,
    });
  }

  // File each member (a note, a record drawn from it) into its project,
  // unless the op already names one. With a source, each record it creates
  // carries it (what the import's lists filter on).
  const source = input.sourceKey ?? null;
  const withProjects: CompositeProposalOperation[] = ops.map((o) => {
    if (o.op !== "create_entity" || !o.ref) return o;
    const stamped =
      source && createdRefs.has(o.ref)
        ? {
            ...o,
            properties: {
              ...(o.properties ?? {}),
              [IMPORT_SOURCE_PROPERTY]: source,
            },
          }
        : o;
    const projectRef = projectRefOf.get(o.ref);
    if (!projectRef || o.projectId || o.projectRef) return stamped;
    return { ...stamped, projectRef };
  });

  // ── Views ──────────────────────────────────────────────────────────────
  const viewOps: CompositeCreateViewOp[] = [];
  const views: VaultViewProposal[] = [];
  const space = input.workspaceId;
  const addView = (
    view: Omit<CompositeCreateViewOp, "op" | "ref">,
    proposal: Omit<VaultViewProposal, "ref" | "name" | "viewType">,
    key: string
  ): string | null => {
    if (input.heldViewKeys.has(key)) return null;
    const twin =
      proposal.basis === "project"
        ? null
        : findViewTwin(view, input.existingViews ?? []);
    const shown = twin ? { ...proposal, tickedByDefault: false } : proposal;
    const ref = `vview${viewOps.length}`;
    viewOps.push({ op: "create_view", ref, ...view, stableKey: key });
    views.push({
      ref,
      name: view.name,
      viewType: view.viewType,
      ...shown,
    });
    // A project's view follows its project (ticked with it, dropped with
    // it at approval): it carries no disposition of its own.
    if (!shown.tickedByDefault && !shown.projectRef)
      dispositions[ref] = twin
        ? {
            ...NOT_CONFIRMED,
            reason: `Looks like your existing view "${twin.name}".`,
          }
        : NOT_CONFIRMED;
    return ref;
  };
  const kindsOf = (refs: Iterable<string>): string[] => {
    const kinds = new Set<string>();
    for (const r of refs) {
      const slug = entityOpByRef.get(r)?.profileSlug;
      if (slug) kinds.add(slug);
    }
    return [...kinds].sort();
  };

  // A list of this import's records only (its source), keyed by it too.
  const fromSource: EntityFilter[] = source
    ? [
        {
          field: `properties.${IMPORT_SOURCE_PROPERTY}`,
          operator: "equals",
          value: source,
        },
      ]
    : [];
  const sourced = (value: string): string =>
    source ? `${value}@${source}` : value;

  if (!input.withheld?.views) {
    // One list per proposed project, pinned to it.
    for (const p of projects) {
      const refs = [...projectRefOf].flatMap(([r, pr]) =>
        pr === p.ref ? [r] : []
      );
      const kinds = kindsOf(refs);
      if (kinds.length === 0) continue;
      p.viewRef = addView(
        {
          name: p.name,
          viewType: "list",
          ...(space ? { workspaceId: space } : {}),
          scopeProfileSlugs: kinds,
          projectRef: p.ref,
        },
        {
          basis: "project",
          projectRef: p.ref,
          records: refs.length,
          tickedByDefault: p.tickedByDefault,
        },
        vaultViewKey("project", p.name)
      );
    }

    if (space) {
      // One list per kind with enough new records.
      const byKind = new Map<string, number>();
      for (const r of createdRefs) {
        const slug = entityOpByRef.get(r)?.profileSlug;
        if (slug) byKind.set(slug, (byKind.get(slug) ?? 0) + 1);
      }
      // Pod records this run stamps with its source: its list shows them too.
      const podKind = new Map<string, string>();
      for (const o of entityOpByRef.values())
        if (o.existingEntityId) podKind.set(o.existingEntityId, o.profileSlug);
      const stampedIds = new Set(
        ops.flatMap((o) =>
          source &&
          o.op === "update_entity" &&
          o.patch.properties?.[IMPORT_SOURCE_PROPERTY] === source
            ? [o.entityId]
            : []
        )
      );
      const stamped = new Map<string, number>();
      for (const id of stampedIds) {
        const slug = podKind.get(id);
        if (slug) stamped.set(slug, (stamped.get(slug) ?? 0) + 1);
      }
      [...byKind]
        .filter(([, n]) => n >= VAULT_KIND_VIEW_MIN)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, MAX_KIND_VIEWS)
        .forEach(([slug, n]) => {
          addView(
            {
              name: input.kindPlural(slug),
              viewType: "list",
              workspaceId: space,
              scopeProfileSlugs: [slug],
              ...(fromSource.length > 0 ? { filters: fromSource } : {}),
            },
            {
              basis: "kind",
              kind: slug,
              records: n + (stamped.get(slug) ?? 0),
              tickedByDefault: true,
            },
            vaultViewKey("kind", sourced(slug))
          );
        });

      // A calendar of the dated notes.
      const dated = notes.filter((n) => {
        const date = entityOpByRef.get(n.ref)?.properties?.date;
        return typeof date === "string" && DAY.test(date);
      });
      if (dated.length >= VAULT_CALENDAR_MIN) {
        const slug = entityOpByRef.get(dated[0]!.ref)!.profileSlug;
        const filters: EntityFilter[] = [
          { field: "properties.date", operator: "is_not_empty" },
          ...fromSource,
        ];
        addView(
          {
            name: `${input.kindPlural(slug)} by day`,
            viewType: "calendar",
            workspaceId: space,
            scopeProfileSlugs: [slug],
            filters,
            config: { dateField: "date" },
          },
          {
            basis: "calendar",
            kind: slug,
            records: dated.length,
            tickedByDefault: false,
          },
          vaultViewKey("calendar", sourced(slug))
        );
      }

      // A list per outermost resource / collection folder.
      const listed = input.corpusMap.folders.filter(
        (f) => f.intent === "resource" || f.intent === "collection"
      );
      for (const f of listed) {
        if (listed.some((o) => o !== f && f.path.startsWith(`${o.path}/`)))
          continue; // an outer one lists it
        const inside = notes.filter((n) => inFolder(f.path, n.folder));
        if (inside.length < VAULT_FOLDER_VIEW_MIN) continue;
        const kinds = kindsOf(inside.map((n) => n.ref));
        if (kinds.length === 0) continue;
        addView(
          {
            name: f.name.trim(),
            viewType: "list",
            workspaceId: space,
            scopeProfileSlugs: kinds,
            filters: [
              {
                field: "properties.folder",
                operator: "starts_with",
                value: f.path,
              },
              ...fromSource,
            ],
          },
          {
            basis: "folder",
            folder: f.path,
            records: inside.length,
            tickedByDefault: false,
          },
          vaultViewKey("folder", sourced(f.path))
        );
      }
    }
  }

  const withheld = {
    ...(input.withheld?.projects ? { projects: input.withheld.projects } : {}),
    ...(input.withheld?.views
      ? { views: input.withheld.views }
      : !space
        ? {
            views:
              "This import has no space: only a project's list is made (a list per kind, by day or by folder lives in a space).",
          }
        : {}),
  };
  return {
    operations: [...withProjects, ...hubLinks, ...projectOps, ...viewOps],
    structure: {
      projects,
      views,
      ...(Object.keys(withheld).length > 0 ? { withheld } : {}),
    },
    dispositions,
  };
}
