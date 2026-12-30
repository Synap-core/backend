/**
 * Making a cell, the pure half: what is being made, the key it is kept under,
 * what a save sends, and the draft this browser holds until it is kept.
 */
import { moduleCellSource } from "../_lib/object/content/markdown-model";

/** The kept cell a change starts from: what a save sends back untouched. */
export interface CellBase {
  updatedAt: Date;
  description: string | null;
  deps: Record<string, string> | null;
  configSchema: Record<string, unknown>;
}

/** One cell in the making. */
export interface CellWork {
  /** Its key on the pod, chosen once: a save sent twice lands on one cell. */
  typeKey: string;
  name: string;
  /** What the person asked for first. */
  wish: string;
  source: string;
  /** The websites it reads, from its source (`https://api.example.com`). */
  sites: string[];
  /** Null: not on the pod yet. */
  base: CellBase | null;
  /** The space of a cell already kept; null for a new one (the person picks). */
  workspaceId: string | null;
}

/** What `widgetDefinitions.get` answers, the part read here. */
export interface KeptCell {
  typeKey: string;
  name: string;
  description: string | null;
  workspaceId: string | null;
  rendererType: string;
  rendererSource: string | null;
  deps: Record<string, string> | null;
  configSchema: Record<string, unknown>;
  externalHosts: string[] | null;
  updatedAt: Date;
}

/** `Épisode au hasard` -> `episode-au-hasard-x7k2`: never the key of another cell. */
export function newCellKey(name: string, tail = randomTail()): string {
  const slug = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${slug || "cell"}-${tail}`;
}

function randomTail(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => (b % 36).toString(36)).join("");
}

/** The frame draws React cells only: anything else that came back is not one. */
export const isCell = (source: string) =>
  moduleCellSource({ rendererType: "frame", rendererSource: source }) !== null;

/** `https://api.tvmaze.com` -> `api.tvmaze.com`. */
export const siteName = (site: string) => site.replace(/^\w+:\/\//, "");

/** A kept cell this page can change: one of one space, drawn from its own source. */
export function workOf(cell: KeptCell): CellWork | null {
  const drawn = cell.rendererType === "frame" || cell.rendererType === "iframe";
  if (!cell.workspaceId || !drawn || !cell.rendererSource) return null;
  return {
    typeKey: cell.typeKey,
    name: cell.name,
    wish: cell.description ?? "",
    source: cell.rendererSource,
    sites: cell.externalHosts ?? [],
    base: {
      updatedAt: cell.updatedAt,
      description: cell.description,
      deps: cell.deps,
      configSchema: cell.configSchema,
    },
    workspaceId: cell.workspaceId,
  };
}

/** What `widgetDefinitions.upsert` is sent. `yes`: the websites the person allowed. */
export function saveOf(
  work: CellWork,
  yes?: { sites: string[]; contentSha256: string }
) {
  const { base } = work;
  const description = base ? base.description : work.wish;
  return {
    typeKey: work.typeKey,
    name: work.name,
    ...(description ? { description } : {}),
    rendererType: "frame" as const,
    rendererSource: work.source,
    ...(base?.deps ? { deps: base.deps } : {}),
    ...(base ? { configSchema: base.configSchema } : {}),
    expectedUpdatedAt: base?.updatedAt ?? null,
    ...(yes
      ? {
          externalHosts: yes.sites,
          approvedContentSha256: yes.contentSha256,
        }
      : {}),
  };
}

/** What this browser holds for one person until the cell is kept. */
export interface Draft {
  /** What they typed. */
  wish: string;
  /** What was made from it, once something was. */
  work: CellWork | null;
}

const draftKey = (viewer: string) => `synap.make-cell:${viewer}`;

/** The browser's store, or null where it is switched off. */
export function browserStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readDraft(
  store: Storage | null,
  viewer: string | null
): Draft | null {
  if (!store || !viewer) return null;
  try {
    const draft = JSON.parse(store.getItem(draftKey(viewer)) ?? "null");
    if (typeof draft?.wish !== "string") return null;
    const { work } = draft as Draft;
    if (work && typeof work.source !== "string") return null;
    if (work?.base) work.base.updatedAt = new Date(work.base.updatedAt);
    return { wish: draft.wish, work: work ?? null };
  } catch {
    return null; // a store that cannot be read holds nothing to go on with
  }
}

/** Whether it is held: the page says a draft stays only when it does. */
export function holdDraft(
  store: Storage | null,
  viewer: string | null,
  draft: Draft | null
): boolean {
  if (!store || !viewer) return false;
  try {
    if (draft) store.setItem(draftKey(viewer), JSON.stringify(draft));
    else store.removeItem(draftKey(viewer));
    return true;
  } catch {
    return false;
  }
}

const spaceKey = (viewer: string) => `synap.make-cell.space:${viewer}`;

/** The space this person last kept a cell in, from this browser. */
export function lastSpace(
  store: Storage | null,
  viewer: string | null
): string | null {
  try {
    return viewer ? (store?.getItem(spaceKey(viewer)) ?? null) : null;
  } catch {
    return null;
  }
}

export function rememberSpace(
  store: Storage | null,
  viewer: string | null,
  spaceId: string
): void {
  try {
    if (viewer) store?.setItem(spaceKey(viewer), spaceId);
  } catch {
    // Not remembered: the first space is offered next time, and can be changed.
  }
}

/** A space the person may keep a cell in: its owner or an admin of it. */
export function spacesToKeepIn<S extends { role?: string; settings?: unknown }>(
  spaces: readonly S[]
): S[] {
  return spaces.filter(
    (s) =>
      (s.role === "owner" || s.role === "admin") &&
      (s.settings as { systemSlug?: unknown } | null)?.systemSlug !==
        "pod-admin"
  );
}
