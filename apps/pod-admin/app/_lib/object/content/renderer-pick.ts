"use client";

/**
 * The person's own pick of a renderer for ONE object, on this device: what
 * the header's renderer switch (`renderer-switch.tsx`) sets and what
 * `use-object-renderer` lays over the one resolution. Nothing is written to
 * the pod: a pick is a local override until the person saves it as the
 * default through the one binding door (`renderer-switch-model.ts`
 * `saveRendererDefault`).
 *
 *   basic  the page's own plain look (a record's fields, a document's text
 *          as written, a view's card to the app): no renderer cell runs
 *   cell   one installed frame cell, by its type key
 *
 * Kept for the tab's life (`sessionStorage`), so a reload keeps the pick and
 * its "Not your default" mark; a new tab starts on the default again. Under
 * a server render or a test there is no storage: the pick lives in memory.
 */

import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from "react";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";
import {
  BASIC_PICK,
  drawnRenderer,
  pickKeyOf,
  samePick,
  type DrawnRenderer,
  type RendererPick,
} from "./renderer-switch-model";
import {
  useObjectRenderer,
  type ObjectRendererState,
} from "./use-object-renderer";

export { BASIC_PICK, pickKeyOf, samePick, type RendererPick };

/** A pick, and the request it was saved as when the save went for review. */
export interface StoredPick {
  pick: RendererPick;
  /** The proposal a Save filed (the person may not change the default). */
  sentForReview?: string | null;
}

const STORAGE_PREFIX = "synap.rendererPick:";
const memory = new Map<string, StoredPick>();
const loaded = new Set<string>();
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    // A blocked storage (a sandboxed or private tab) keeps picks in memory.
    return null;
  }
}

function parse(raw: string | null): StoredPick | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<StoredPick> | null;
    const p = v?.pick as { kind?: unknown; cellKey?: unknown } | undefined;
    if (p?.kind === "basic") {
      return { pick: BASIC_PICK, sentForReview: v?.sentForReview ?? null };
    }
    if (p?.kind === "cell" && typeof p.cellKey === "string" && p.cellKey) {
      return {
        pick: { kind: "cell", cellKey: p.cellKey },
        sentForReview: v?.sentForReview ?? null,
      };
    }
  } catch {
    // A stored value this page cannot read is no pick.
  }
  return null;
}

/** The pick stored for `key`, or null. The same object until it changes. */
export function readPick(key: string): StoredPick | null {
  if (!loaded.has(key)) {
    loaded.add(key);
    const stored = parse(storage()?.getItem(STORAGE_PREFIX + key) ?? null);
    if (stored) memory.set(key, stored);
  }
  return memory.get(key) ?? null;
}

/** Set (or with null, clear) the pick for `key`, and tell every reader. */
export function writePick(key: string, value: StoredPick | null): void {
  loaded.add(key);
  if (value) memory.set(key, value);
  else memory.delete(key);
  try {
    const s = storage();
    if (value) s?.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
    else s?.removeItem(STORAGE_PREFIX + key);
  } catch {
    // Storage full or blocked: the pick still holds in memory.
  }
  for (const listen of listeners) listen();
}

export function subscribePicks(listen: () => void): () => void {
  listeners.add(listen);
  return () => listeners.delete(listen);
}

/**
 * Choosing a renderer in the menu: the default clears the pick (nothing to
 * mark), anything else is stored as this person's pick for this object. A
 * local act only: it never calls the pod.
 */
export function choosePick(
  key: string,
  choice: RendererPick,
  defaultPick: RendererPick | null
): void {
  writePick(key, samePick(choice, defaultPick) ? null : { pick: choice });
}

/** The pick for `subject`, and its setters. Re-renders on any change. */
export function useRendererPick(subject: RendererSubject): {
  stored: StoredPick | null;
  choose: (choice: RendererPick, defaultPick: RendererPick | null) => void;
  markSent: (proposalId: string | null) => void;
  reset: () => void;
} {
  const key = pickKeyOf(subject);
  const stored = useSyncExternalStore(
    subscribePicks,
    () => readPick(key),
    () => readPick(key)
  );
  const choose = useCallback(
    (choice: RendererPick, defaultPick: RendererPick | null) =>
      choosePick(key, choice, defaultPick),
    [key]
  );
  const markSent = useCallback(
    (proposalId: string | null) => {
      const now = readPick(key);
      if (now) writePick(key, { ...now, sentForReview: proposalId });
    },
    [key]
  );
  const reset = useCallback(() => writePick(key, null), [key]);
  return { stored, choose, markSent, reset };
}

/**
 * The object whose NORMAL version is drawn here while its page is one chosen
 * for it (`views/object-versions.tsx`), by its pick key: its body then draws
 * by default, never the chosen page inside the normal version. Null: none.
 */
export const NormalVersionContext = createContext<string | null>(null);

/**
 * Which renderer draws `subject` for this person: the one resolution
 * (`useObjectRenderer`), with their pick laid over it. What
 * `RenderedObject` draws and the header's switch shows read this one hook.
 * `asChosen`: with the choice counted even in the object's normal version (the
 * switch that manages it, a proposed change drawn as it will be seen).
 */
export function useDrawnRenderer(
  subject: RendererSubject,
  lens: { workspaceId: string | null },
  { asChosen = false }: { asChosen?: boolean } = {}
): { state: ObjectRendererState; drawn: DrawnRenderer } {
  const normal = useContext(NormalVersionContext) === pickKeyOf(subject);
  const state = useObjectRenderer(subject, lens, {
    withoutChoice: normal && !asChosen,
  });
  const { stored } = useRendererPick(subject);
  return { state, drawn: drawnRenderer(state, subject, stored?.pick) };
}

/** Tests only: forget every pick. */
export function forgetPicks(): void {
  memory.clear();
  loaded.clear();
  for (const listen of listeners) listen();
}
