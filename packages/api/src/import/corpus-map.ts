/**
 * Corpus map — Phase 0 of high-quality vault/folder import.
 *
 * Turns a list of file paths into:
 *   1. Folder intents (project, collection, chapter, journal, resource, area),
 *      used ONLY to order items and to count folders — never as entities
 *   2. The folder list with each folder's default handling (decision 1ca54306):
 *      a folder is kept as path data on its notes (`tag`), unless it holds a
 *      folder note (`index.md`, `README.md` or `<folder>.md`), which becomes the
 *      parent (`parent_of`) of the folder's other notes (`folder-note`). No
 *      synthetic note is ever made for a folder.
 *
 * Agnostic: no product/Company OS names. Heuristics are linguistic + structural
 * only. Backend never hardcodes a customer's workspace catalog.
 */

import type { CompositeProposalOperation } from "@synap-core/types/proposals";

/** Soft taxonomy for folder intent — import + optional UI lens, not a hard ontology. */
export type CorpusIntent =
  | "project"
  | "collection"
  | "chapter"
  | "journal"
  | "resource"
  | "area"
  | "unknown";

export type CorpusFolderNode = {
  /** Normalized path with `/` separators, no leading/trailing slash */
  path: string;
  name: string;
  intent: CorpusIntent;
  parentPath: string | null;
  depth: number;
};

export type CorpusMap = {
  folders: CorpusFolderNode[];
  /**
   * file path (as given) → nearest ancestor folder with a known intent. Used
   * only to order items; no folder becomes an entity.
   */
  fileToContainerPath: Record<string, string>;
  /** intent counts for observability */
  intentCounts: Record<string, number>;
};

export type CorpusMapItem = {
  /**
   * Full path string, OR path segments (ImportItem.path is string[]).
   * Prefer pathSegments when both exist.
   */
  path?: string | string[];
  pathSegments?: string[];
  title?: string;
};

/** Build a single path string from item fields. */
export function itemPathString(it: CorpusMapItem): string {
  const segs =
    it.pathSegments && it.pathSegments.length > 0
      ? it.pathSegments
      : Array.isArray(it.path)
        ? it.path
        : null;
  if (segs && segs.length > 0) {
    // Segments are the FOLDERS (ImportItem.path); the title is the file. A
    // note named like its folder (`WineSafe/WineSafe.md`) still sits IN it.
    const base = segs.join(SEP);
    return it.title ? `${base}${SEP}${it.title}` : base;
  }
  if (typeof it.path === "string" && it.path.length > 0) {
    return normalizePath(it.path);
  }
  return normalizePath(it.title || "");
}

const SEP = "/";

function normalizePath(p: string): string {
  return p
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
}

function splitPath(p: string): string[] {
  const n = normalizePath(p);
  if (!n) return [];
  return n.split(SEP).filter(Boolean);
}

/**
 * Infer folder intent from name + optional parent intent.
 * Pure, deterministic, locale-light (EN/FR cues for common vault patterns).
 */
export function inferFolderIntent(
  name: string,
  parentIntent?: CorpusIntent | null
): CorpusIntent {
  const n = name.toLowerCase().trim();
  const stripped = n.replace(/^\d+[.\-)\s]+/, "").trim();

  if (
    /^(projects?|projets?)$/.test(stripped) ||
    /started projects|projets? (en )?cours|in[-_ ]?dev|freelance/.test(n)
  ) {
    return "area"; // container-of-projects
  }
  if (/daily|journal|journaux|diary|log$/.test(stripped)) return "journal";
  if (
    /ressource|resource|z_?ressource|library|biblioth|books?$|reading/.test(
      stripped
    )
  ) {
    return "resource";
  }
  if (/chapter|chapitre|^ch\.?\s*\d|^part\s*\d|^partie\s*\d/.test(stripped)) {
    return "chapter";
  }
  if (
    /reflexion|r[eé]flexion|research|recherche|2nd brain|second brain|brain|cheat|math|physic|econom|info$|mental|photo|writing|essai|essay|content$|posts?$/.test(
      stripped
    )
  ) {
    return "collection";
  }
  // Child of projects area or another project → treat as project instance
  if (parentIntent === "area" || parentIntent === "project") {
    if (parentIntent === "project" && /chapter|chapitre/.test(stripped)) {
      return "chapter";
    }
    // Named instance folders under Projects (WineSafe, Empire, …)
    if (stripped.length >= 2 && !/^(tmp|temp|misc|other|old)$/.test(stripped)) {
      return "project";
    }
  }
  // Book-like: parent resource/collection + chapter-ish already handled;
  // bare named folder under writings → project (series)
  if (parentIntent === "collection" || parentIntent === "resource") {
    if (/chapter|chapitre/.test(stripped)) return "chapter";
    return "project"; // series / book work
  }
  return "unknown";
}

/** Whether this intent is known (orders items; never makes an entity). */
export function isContainerIntent(intent: CorpusIntent): boolean {
  return (
    intent === "project" ||
    intent === "collection" ||
    intent === "chapter" ||
    intent === "journal" ||
    intent === "resource" ||
    intent === "area"
  );
}

/**
 * Build corpus map from file items. Folders are inferred from path prefixes.
 */
export function buildCorpusMap(items: CorpusMapItem[]): CorpusMap {
  const folderSet = new Map<string, string>(); // path → name
  for (const it of items) {
    const parts = splitPath(itemPathString(it));
    if (parts.length === 0) continue;
    // All ancestor folders of the file (exclude the file itself)
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join(SEP);
      folderSet.set(path, parts[i]);
    }
  }

  // Sort by depth so parents resolve first
  const paths = Array.from(folderSet.keys()).sort(
    (a, b) => splitPath(a).length - splitPath(b).length || a.localeCompare(b)
  );

  const intentByPath = new Map<string, CorpusIntent>();
  const folders: CorpusFolderNode[] = [];
  const intentCounts: Record<string, number> = {};

  for (const path of paths) {
    const name = folderSet.get(path) ?? path;
    const parts = splitPath(path);
    const parentPath = parts.length > 1 ? parts.slice(0, -1).join(SEP) : null;
    const parentIntent = parentPath
      ? (intentByPath.get(parentPath) ?? null)
      : null;
    const intent = inferFolderIntent(name, parentIntent);
    intentByPath.set(path, intent);
    intentCounts[intent] = (intentCounts[intent] ?? 0) + 1;
    folders.push({
      path,
      name,
      intent,
      parentPath,
      depth: parts.length,
    });
  }

  // Nearest container ancestor for each file
  const fileToContainerPath: Record<string, string> = {};
  for (const it of items) {
    const raw = itemPathString(it);
    const parts = splitPath(raw);
    if (parts.length < 2) continue;
    // Walk up from parent folder
    for (let i = parts.length - 1; i >= 1; i--) {
      const folderPath = parts.slice(0, i).join(SEP);
      const intent = intentByPath.get(folderPath);
      if (intent && isContainerIntent(intent)) {
        fileToContainerPath[normalizePath(raw)] = folderPath;
        break;
      }
    }
  }

  return { folders, fileToContainerPath, intentCounts };
}

/**
 * Priority for structure order: containers before leaves; deeper projects
 * after their parent areas; journals/resources mid; unknown last among folders.
 */
export function containerPriority(intent: CorpusIntent): number {
  switch (intent) {
    case "area":
      return 10;
    case "project":
      return 20;
    case "resource":
      return 30;
    case "collection":
      return 40;
    case "journal":
      return 50;
    case "chapter":
      return 60;
    default:
      return 90;
  }
}

/**
 * Order file items by the intent of their nearest known folder, then by path,
 * so related notes are structured together.
 */
export function orderItemsByCorpusMap<T extends CorpusMapItem>(
  items: T[],
  map: CorpusMap
): T[] {
  const priorityOfFile = (it: T): number => {
    const key = normalizePath(itemPathString(it));
    const cPath = map.fileToContainerPath[key];
    if (!cPath) return 100;
    const folder = map.folders.find((f) => f.path === cPath);
    return folder ? containerPriority(folder.intent) + folder.depth : 100;
  };
  return [...items].sort(
    (a, b) =>
      priorityOfFile(a) - priorityOfFile(b) ||
      itemPathString(a).localeCompare(itemPathString(b))
  );
}

/**
 * How a folder is handled by default (decision 1ca54306). A review may later
 * change it (Ignore / Tag / Container); this module only sets the default.
 *  - `tag`: the folder stays as data on its notes (the `folder` property).
 *  - `folder-note`: one of its notes is the folder note, parent of the others.
 */
export type CorpusFolderHandling = "tag" | "folder-note";

export type CorpusFolderEntry = {
  /** Normalized folder path, `/` separators. */
  path: string;
  /** Items filed directly in this folder (not in its sub-folders). */
  items: number;
  handling: CorpusFolderHandling;
  /** Op ref of the folder note, set when `handling` is `folder-note`. */
  folderNoteRef?: string;
};

/** What an import's proposal data and stats carry as `corpusMap`. */
export type CorpusMapSummary = {
  /** Folder count. */
  folders: number;
  /** Folders whose handling is `folder-note`. */
  folderNotes: number;
  intentCounts: Record<string, number>;
  /**
   * Each folder with its default handling, for the review screen: every
   * `folder-note` folder, and the first `FOLDER_HANDLING_TAG_CAP` `tag` ones.
   */
  folderHandling: CorpusFolderEntry[];
  /** True when `tag` folders past the cap were left out (`folders` is the full count). */
  folderHandlingTruncated: boolean;
};

/** `tag` folders listed in `folderHandling` (counts are always complete). */
export const FOLDER_HANDLING_TAG_CAP = 200;

export type FolderNoteItem = {
  /** Folder segments, outermost first (ImportItem.path). */
  path: string[];
  /** The file the item was read from; only markdown files can be folder notes. */
  sourceFile?: string;
};

/** File stems that make a note its folder's note, besides `<folder>.md`. */
const FOLDER_NOTE_STEMS = ["index", "readme"];

/** Lower-cased stem of a markdown file (`Projects/Index.md` → `index`), else null. */
function markdownStem(sourceFile: string | undefined): string | null {
  if (!sourceFile) return null;
  const base = normalizePath(sourceFile).split(SEP).pop() ?? "";
  if (!/\.md$/i.test(base)) return null;
  return base.replace(/\.md$/i, "").trim().toLowerCase();
}

/**
 * The folder list with each folder's default handling, plus the `parent_of`
 * ops from each folder note to the folder's other notes.
 *
 * A folder note is a markdown file filed directly in the folder whose stem is,
 * case-insensitively and in this order of preference, the folder's own name,
 * `index` or `readme`. It counts only when `refOf` names its op (a note with no
 * op, e.g. an empty body on the AI path, cannot be a parent) and
 * `canBeFolderNote` accepts that op.
 *
 * @param items The import's items, in the order their refs were assigned.
 * @param map   `buildCorpusMap` over the same items.
 * @param refOf Op ref of item `i`, or undefined when it has no create op.
 * @param opts.canBeFolderNote Whether the op `ref` may parent its folder.
 *   `ownName` is true when the note is named like its folder (`<folder>.md`),
 *   false for an `index` / `readme` note (see `folderNoteGate`).
 */
export function planFolderHandling(
  items: FolderNoteItem[],
  map: CorpusMap,
  refOf: (index: number) => string | undefined,
  opts?: {
    canBeFolderNote?: (ref: string, how: { ownName: boolean }) => boolean;
  }
): {
  corpusMap: CorpusMapSummary;
  operations: CompositeProposalOperation[];
} {
  const itemsByFolder = new Map<string, number[]>();
  items.forEach((it, i) => {
    const folder = splitPath(it.path.join(SEP)).join(SEP);
    if (!folder) return;
    const list = itemsByFolder.get(folder) ?? [];
    list.push(i);
    itemsByFolder.set(folder, list);
  });

  const canParent = (i: number, ownName: boolean): boolean => {
    const ref = refOf(i);
    return (
      ref !== undefined && (opts?.canBeFolderNote?.(ref, { ownName }) ?? true)
    );
  };
  const operations: CompositeProposalOperation[] = [];
  const edges = new Set<string>();
  const folderHandling: CorpusFolderEntry[] = [];
  let tagFolders = 0;
  let folderNotes = 0;
  for (const folder of map.folders) {
    const members = itemsByFolder.get(folder.path) ?? [];
    const ownStem = folder.name.trim().toLowerCase();
    const preferred = [ownStem, ...FOLDER_NOTE_STEMS];
    let noteIndex: number | undefined;
    for (const stem of preferred) {
      noteIndex = members.find(
        (i) =>
          markdownStem(items[i]!.sourceFile) === stem &&
          canParent(i, stem === ownStem)
      );
      if (noteIndex !== undefined) break;
    }
    const noteRef = noteIndex !== undefined ? refOf(noteIndex) : undefined;
    if (!noteRef) {
      if (tagFolders++ < FOLDER_HANDLING_TAG_CAP) {
        folderHandling.push({
          path: folder.path,
          items: members.length,
          handling: "tag",
        });
      }
      continue;
    }
    folderNotes++;
    folderHandling.push({
      path: folder.path,
      items: members.length,
      handling: "folder-note",
      folderNoteRef: noteRef,
    });
    for (const i of members) {
      const ref = refOf(i);
      // Two items can name one op (rows folded into one): one edge each.
      const edge = `${noteRef}|${ref}`;
      if (!ref || ref === noteRef || edges.has(edge)) continue;
      edges.add(edge);
      operations.push({
        op: "create_relation",
        type: "parent_of",
        sourceRef: noteRef,
        targetRef: ref,
      });
    }
  }

  return {
    corpusMap: {
      folders: map.folders.length,
      folderNotes,
      intentCounts: map.intentCounts,
      folderHandling,
      folderHandlingTruncated: tagFolders > FOLDER_HANDLING_TAG_CAP,
    },
    operations,
  };
}

/**
 * Which note may be its folder's note when the identity step LINKED it to a
 * pod record by name (`planRunIdentities`), shared by every import path:
 *  - a note named like its folder (`Hashguard/Hashguard.md`) matched to a pod
 *    record of that name IS that folder's subject: it stays the folder note,
 *    and the folder keeps its confirmation (finding 8f4a7a2c: such a folder
 *    lost its project, or was folded into the folder around it);
 *  - a note linked to the pod record of the SAME file (its `sourcePath`, a
 *    vault moved or copied elsewhere) is that file: it stays the folder note;
 *  - an `index` / `readme` note linked by name alone to an older record does
 *    not: an "Index" elsewhere in the pod is unrelated, and the folder's notes
 *    would hang under it. That folder stays `tag`.
 * A note the identity step created, or linked by a strong signal, always may.
 */
export function folderNoteGate(ids: {
  linkedByName: ReadonlySet<string>;
  linkedSameFile: ReadonlySet<string>;
}): (ref: string, how: { ownName: boolean }) => boolean {
  return (ref, { ownName }) =>
    ownName || !ids.linkedByName.has(ref) || ids.linkedSameFile.has(ref);
}
