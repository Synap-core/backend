"use client";

/**
 * Where a local pack's choices live: in THIS browser only, never on the pod
 * (rule `renderer-work`). `localStorage` keeps the address and what the pack
 * is used for across tabs; `sessionStorage` keeps "writes on" and the read
 * draft id for this tab alone, so a new tab starts read-only. One small
 * external store: every reader re-reads when either changes.
 */

import {
  readLocalPackSettings,
  readLocalPackTab,
  type LocalPackSettings,
  type LocalPackTab,
} from "./local-pack-model";

export const LOCAL_PACK_SETTINGS_KEY = "synap.pod-admin.local-pack";
export const LOCAL_PACK_TAB_KEY = "synap.pod-admin.local-pack.tab";

const listeners = new Set<() => void>();
let version = 0;

function notify(): void {
  version += 1;
  for (const l of listeners) l();
}

function read(storage: Storage | undefined, key: string): unknown {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    // Unreadable or blocked storage: no local pack in this browser.
    return null;
  }
}

function write(storage: Storage | undefined, key: string, value: unknown) {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, JSON.stringify(value));
  } finally {
    notify();
  }
}

const local = () =>
  typeof window === "undefined" ? undefined : window.localStorage;
const session = () =>
  typeof window === "undefined" ? undefined : window.sessionStorage;

/** The stored settings, or null (none, or not usable). */
export function loadLocalPackSettings(): LocalPackSettings | null {
  return readLocalPackSettings(read(local(), LOCAL_PACK_SETTINGS_KEY));
}

/** Save the settings (null = Stop: the pack is forgotten in this browser). */
export function saveLocalPackSettings(value: LocalPackSettings | null): void {
  write(local(), LOCAL_PACK_SETTINGS_KEY, value);
}

/** This tab's part, created on first read (writes off, a fresh draft id). */
export function loadLocalPackTab(): LocalPackTab {
  const held = readLocalPackTab(read(session(), LOCAL_PACK_TAB_KEY));
  if (held) return held;
  const fresh: LocalPackTab = {
    writes: false,
    draftId:
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : "00000000-0000-4000-8000-000000000000",
  };
  try {
    session()?.setItem(LOCAL_PACK_TAB_KEY, JSON.stringify(fresh));
  } catch {
    // Blocked storage: this tab keeps its fresh part in memory only.
  }
  return fresh;
}

export function saveLocalPackTab(value: LocalPackTab): void {
  write(session(), LOCAL_PACK_TAB_KEY, value);
}

export function subscribeLocalPackStore(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === LOCAL_PACK_SETTINGS_KEY) notify();
  };
  if (typeof window !== "undefined")
    window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined")
      window.removeEventListener("storage", onStorage);
  };
}

export function localPackStoreVersion(): number {
  return version;
}
