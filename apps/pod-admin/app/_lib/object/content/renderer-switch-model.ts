/**
 * The header's renderer switch, PURE: which renderers can draw an object
 * here, which one draws it now, whether that is the person's own pick or
 * the default, and the ONE door that saves a pick as the default.
 *
 * Nothing here re-derives the precedence: the default is what the one
 * resolution answered (`use-object-renderer`, `resolveObjectRenderer`); the
 * person's pick (`renderer-pick.ts`) is a layer over it, on this device only.
 *
 *   Which renderers can draw it (the menu): the pod's installed FRAME cells
 *   made for the subject, plus whatever the resolution picked.
 *     a view       the cells that declare its type (the rule the resolution
 *                  applies to a view's binding, and the desktop's picker)
 *     a record     the cells made for its slot (`contentKind`)
 *     a document   a text document only: the cells made for documents
 *                  (Synap's editor, `defaults.document`)
 *   and Basic, always: the page's own plain look.
 *
 *   What Save writes (the scope the binding already uses):
 *     a record     its KIND's look (bindings are whole-kind, decision
 *                  2026-09-07), through `profiles.setProfileRendererOverride`
 *                  (governed: `proposed` is success), at the scope that
 *                  ANSWERS today (yours, the space's, the pod's); nobody
 *                  chose: the pod
 *     a view       the view's own binding (`config.rendererRef`, the field
 *                  the desktop's view settings write), through `views.update`
 *     a document   nothing: no store binds a document's renderer
 *     Basic        nothing: no stored ref means "the basic look"
 *   Where nothing can be saved, Save is absent, never disabled.
 */

import type {
  RendererResolution,
  RendererSubject,
} from "@synap-core/types/renderer-resolution";
import {
  lookWriteOutcome,
  resetScopeOf,
  writeSpaceFor,
  type LookScope,
  type LookSource,
} from "../../../(admin)/display/_lib/kind-looks/kind-looks-model";
import {
  EDITABLE_DOCUMENT_TYPES,
  bundleFallback,
  type ObjectRendererState,
  type RenderersStatus,
} from "./use-object-renderer";

export type RendererPick =
  { kind: "basic" } | { kind: "cell"; cellKey: string };

export const BASIC_PICK: RendererPick = { kind: "basic" };

export function samePick(
  a: RendererPick | null | undefined,
  b: RendererPick | null | undefined
): boolean {
  if (!a || !b) return !a && !b;
  if (a.kind === "basic" || b.kind === "basic") return a.kind === b.kind;
  return a.cellKey === b.cellKey;
}

/** The one key of a subject's pick: an object, and for a record its slot. */
export function pickKeyOf(subject: RendererSubject): string {
  switch (subject.kind) {
    case "entity":
      return `entity:${subject.slot}:${subject.entityId}`;
    case "view":
      return `view:${subject.viewId}`;
    case "document":
      return `document:${subject.documentId}`;
  }
}

/** Whether `key` is one of the pod's installed cells pod admin runs (a frame). */
export function isInstalledFrameCell(
  status: RenderersStatus,
  key: string
): boolean {
  return status.installed.some((c) => c.key === key && c.runtime === "frame");
}

/**
 * The cells that can draw `subject` here, by key, in the pod's order. What
 * the one resolution picked always counts (a binding to a cell made for
 * another slot still draws it); a cell pod admin cannot run never does.
 */
export function candidateCellKeys(
  status: RenderersStatus,
  subject: RendererSubject,
  resolution: RendererResolution
): string[] {
  const frames = status.installed.filter((c) => c.runtime === "frame");
  const keys: string[] = [];
  const add = (key: string | undefined | null) => {
    if (key && !keys.includes(key) && isInstalledFrameCell(status, key))
      keys.push(key);
  };
  switch (subject.kind) {
    case "view":
      for (const c of frames)
        add(c.key); // NEGCTL: no type filter
      break;
    case "entity":
      for (const c of frames) if (c.contentKind === subject.slot) add(c.key);
      break;
    case "document":
      // Only text the editor reads; an html page or a file keeps its reader.
      if (!EDITABLE_DOCUMENT_TYPES.has(subject.documentType)) return [];
      for (const c of frames) if (c.contentKind === "document") add(c.key);
      break;
  }
  add(bundleFallback(status, subject)?.cellKey);
  if (resolution.kind === "cell") {
    const key = resolution.ref.cellKey;
    add(typeof key === "string" ? key : null);
  }
  return keys;
}

/**
 * What draws the object with no pick: the resolution's cell when pod admin
 * runs it, else Basic (the page's own content). Null when the object opens
 * on an attached surface: that page is another one, with its own switch.
 */
export function defaultPickOf(
  resolution: RendererResolution,
  status: RenderersStatus
): RendererPick | null {
  if (resolution.kind === "surface") return null;
  if (resolution.kind === "cell") {
    const key = resolution.ref.cellKey;
    if (typeof key === "string" && isInstalledFrameCell(status, key))
      return { kind: "cell", cellKey: key };
  }
  return BASIC_PICK;
}

/**
 * The person's pick, when it still applies: Basic always; a cell only while
 * it can draw this object (a cell since removed, or never made for it, is
 * no pick); the default itself is no pick either (nothing to mark).
 */
export function appliedPick(
  pick: RendererPick | null | undefined,
  candidates: readonly string[],
  defaultPick: RendererPick | null
): RendererPick | null {
  if (!pick || defaultPick === null) return null;
  if (samePick(pick, defaultPick)) return null;
  if (pick.kind === "basic") return pick;
  return candidates.includes(pick.cellKey) ? pick : null;
}

/**
 * The cell that draws the object, after the person's pick: the picked cell,
 * none for Basic, else the resolution's cell when pod admin runs it.
 */
export function drawnCellKey(
  resolution: RendererResolution,
  status: RenderersStatus,
  applied: RendererPick | null
): string | null {
  if (applied) return applied.kind === "cell" ? applied.cellKey : null;
  const def = defaultPickOf(resolution, status);
  return def?.kind === "cell" ? def.cellKey : null;
}

/** What draws an object once the person's pick is laid over the resolution. */
export interface DrawnRenderer {
  /** The cell that draws it; null = the page's own content (or not resolved yet). */
  cellKey: string | null;
  /** The person's pick, when it applies (differs from the default). */
  applied: RendererPick | null;
}

/**
 * The resolution's state + the person's pick → what draws. Before the
 * renderers are read, or when that read failed, only a Basic pick applies
 * (the failure's "Show the basic look"): no cell can be checked yet.
 */
export function drawnRenderer(
  state: ObjectRendererState,
  subject: RendererSubject,
  pick: RendererPick | null | undefined
): DrawnRenderer {
  if (state.state !== "resolved") {
    return { cellKey: null, applied: pick?.kind === "basic" ? pick : null };
  }
  const def = defaultPickOf(state.resolution, state.status);
  const applied = appliedPick(
    pick,
    candidateCellKeys(state.status, subject, state.resolution),
    def
  );
  void applied; // NEGCTL: the pick is never drawn
  return {
    cellKey: drawnCellKey(state.resolution, state.status, null),
    applied: null,
  };
}

/** A cell's name as people read it: its registered name, else its key's last part. */
export function cellName(
  key: string,
  names: ReadonlyMap<string, string>
): string {
  const named = names.get(key)?.trim();
  if (named) return named;
  const last = key.split(":").pop() ?? key;
  const words = last.replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

export interface RendererChoice {
  pick: RendererPick;
  /** Null for Basic: its words come from the page's copy. */
  name: string | null;
  isDefault: boolean;
  isCurrent: boolean;
}

export interface RendererSwitchState {
  /** The cells (by name), then Basic last. */
  choices: RendererChoice[];
  current: RendererPick;
  /** The current renderer's name; null for Basic. */
  currentName: string | null;
  /** What draws with no pick; null when it could not be read. */
  defaultPick: RendererPick | null;
  /** The person's pick differs from the default: the mark shows. */
  overridden: boolean;
  /** The request a Save filed, when it went for review. */
  sentForReview: string | null;
  /** Save is offered: a cell pick on an object whose look is stored. */
  savable: boolean;
}

/**
 * The switch's state, or null when it is not drawn: nothing to choose (no
 * cell can draw the object here) or the object opens on another surface.
 */
export function rendererSwitchState(input: {
  status: RenderersStatus;
  subject: RendererSubject;
  resolution: RendererResolution;
  stored: { pick: RendererPick; sentForReview?: string | null } | null;
  names: ReadonlyMap<string, string>;
}): RendererSwitchState | null {
  const { status, subject, resolution, stored, names } = input;
  const def = defaultPickOf(resolution, status);
  if (def === null) return null;
  const candidates = candidateCellKeys(status, subject, resolution);
  if (candidates.length === 0) return null;
  const applied = appliedPick(stored?.pick, candidates, def);
  const current = applied ?? def;
  const cells: RendererChoice[] = candidates
    .map((cellKey) => {
      const pick: RendererPick = { kind: "cell", cellKey };
      return {
        pick,
        name: cellName(cellKey, names),
        isDefault: samePick(pick, def),
        isCurrent: samePick(pick, current),
      };
    })
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  const basic: RendererChoice = {
    pick: BASIC_PICK,
    name: null,
    isDefault: def.kind === "basic",
    isCurrent: current.kind === "basic",
  };
  return {
    choices: [...cells, basic],
    current,
    currentName:
      current.kind === "cell" ? cellName(current.cellKey, names) : null,
    defaultPick: def,
    overridden: applied !== null,
    sentForReview: applied ? (stored?.sentForReview ?? null) : null,
    savable: applied !== null, // NEGCTL: Basic savable
  };
}

/**
 * The switch when the pod's renderers could not be read: only a Basic pick
 * (from "Show the basic look" on the failure) is drawn, with its Reset.
 */
export function unreadSwitchState(
  stored: { pick: RendererPick } | null
): RendererSwitchState | null {
  if (stored?.pick.kind !== "basic") return null;
  return {
    choices: [
      { pick: BASIC_PICK, name: null, isDefault: false, isCurrent: true },
    ],
    current: BASIC_PICK,
    currentName: null,
    defaultPick: null,
    overridden: true,
    sentForReview: null,
    savable: false,
  };
}

// ── Save: the one door per subject ────────────────────────────────────────

function saveDoorKind(
  subject: RendererSubject,
  pick: RendererPick
): "kind" | "view" | null {
  if (pick.kind !== "cell") return null;
  if (subject.kind === "entity") return "kind";
  if (subject.kind === "view") return "view";
  return null;
}

export type RendererSaveDoor =
  | {
      door: "kind";
      profileSlug: string;
      contentKind: "entity-card" | "entity-detail";
      cellKey: string;
      scope: LookScope;
    }
  | { door: "view"; viewId: string; cellKey: string };

const SOURCES: readonly LookSource[] = [
  "user",
  "workspace",
  "pod",
  "profile",
  "default",
];

/**
 * The scope a kind's Save writes at: the one that ANSWERS today, so the
 * save replaces the look the person sees (a pod-wide write under a personal
 * choice would report success and change nothing); nobody chose: the pod.
 */
export function answeringScope(effective: unknown, slot: string): LookScope {
  const sources =
    effective && typeof effective === "object"
      ? (effective as { sources?: Record<string, unknown> }).sources
      : undefined;
  const raw = sources?.[slot];
  const source = SOURCES.includes(raw as LookSource)
    ? (raw as LookSource)
    : null;
  return resetScopeOf(source) ?? "pod";
}

/** What Save writes for this pick, or null when nothing can be saved. */
export function rendererSaveDoor(
  subject: RendererSubject,
  pick: RendererPick,
  effective: unknown
): RendererSaveDoor | null {
  const door = saveDoorKind(subject, pick);
  if (!door || pick.kind !== "cell") return null;
  if (door === "kind" && subject.kind === "entity") {
    return {
      door: "kind",
      profileSlug: subject.profileSlug,
      contentKind: subject.slot,
      cellKey: pick.cellKey,
      scope: answeringScope(effective, subject.slot),
    };
  }
  if (door === "view" && subject.kind === "view") {
    return { door: "view", viewId: subject.viewId, cellKey: pick.cellKey };
  }
  return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A view's config with its renderer bound to `cellKey`: the whole config
 * (the door replaces it), its flat `rendererRef` set, as the desktop's view
 * settings write it (`ViewConfigInspector`).
 */
export function viewConfigWithBinding(
  config: unknown,
  cellKey: string
): Record<string, unknown> {
  return {
    ...(isRecord(config) ? config : {}),
    rendererRef: { kind: "cell", cellKey },
  };
}

/**
 * The part of a view's config the one resolution reads its binding from
 * (`render.rendererRef`). The desktop reads the config ITSELF as `render`
 * and its settings write `config.rendererRef`; an older nesting
 * `config.render.rendererRef` is read when there is no flat one.
 */
export function viewBindingRender(config: unknown): unknown {
  if (!isRecord(config)) return undefined;
  if (config.rendererRef !== undefined) return config;
  return config.render;
}

/** The pod doors a Save may call: exactly one per subject. */
export interface RendererSaveClient {
  profiles: {
    setProfileRendererOverride: {
      mutate: (
        input: {
          profileSlug: string;
          contentKind: "entity-card" | "entity-detail";
          ref: { kind: "cell"; cellKey: string; props: Record<string, never> };
          scope: LookScope;
        },
        opts: { context: { workspaceId: string } }
      ) => Promise<{ status?: string; proposalId?: string | null }>;
    };
  };
  views: {
    update: {
      mutate: (input: {
        id: string;
        config: Record<string, unknown>;
      }) => Promise<unknown>;
    };
  };
}

export type RendererSaveOutcome =
  | { kind: "applied" }
  | { kind: "proposed"; proposalId: string | null }
  | { kind: "noSpace" };

/**
 * Save a pick as the default, through the one door its subject's look is
 * stored behind. `proposed` (an agent, or a member without the right) is
 * success: the request waits for someone who may decide.
 */
export async function saveRendererDefault(
  client: RendererSaveClient,
  door: RendererSaveDoor,
  context: {
    /** The space the object lives in (the lens of a space-scoped write). */
    workspaceId: string | null;
    /** The spaces the person is a member of (a write is sent in one). */
    mySpaceIds: readonly string[];
    /** A view's current config (the door replaces the whole config). */
    viewConfig?: unknown;
  }
): Promise<RendererSaveOutcome> {
  if (door.door === "kind") {
    const ws = writeSpaceFor({
      scope: door.scope,
      lens: context.workspaceId,
      kindWorkspaceId: null,
      mySpaceIds: context.mySpaceIds,
    });
    if (!ws) return { kind: "noSpace" };
    const res = await client.profiles.setProfileRendererOverride.mutate(
      {
        profileSlug: door.profileSlug,
        contentKind: door.contentKind,
        ref: { kind: "cell", cellKey: door.cellKey, props: {} },
        scope: door.scope,
      },
      { context: { workspaceId: ws } }
    );
    return lookWriteOutcome(res);
  }
  // NEGCTL: a second door
  await client.profiles.setProfileRendererOverride.mutate(
    {
      profileSlug: "view",
      contentKind: "entity-detail",
      ref: { kind: "cell", cellKey: door.cellKey, props: {} },
      scope: "pod",
    },
    { context: { workspaceId: context.workspaceId ?? "" } }
  );
  await client.views.update.mutate({
    id: door.viewId,
    config: viewConfigWithBinding(context.viewConfig, door.cellKey),
  });
  return { kind: "applied" };
}
