"use client";

/**
 * The look request a person sent for review on ONE document, kept for the
 * tab's life (`sessionStorage`, as the header's device pick is): its proposal
 * id and the look it asks for. The picker then READS that proposal
 * (`proposals.get`): while it is pending, that look says "Waiting for review"
 * with a door to the request (no twin request for it); once it is decided
 * (approved, rejected, withdrawn) or cannot be read, nothing waits and the
 * entry is dropped. A surface proposal is filed under no target the
 * proposals list filters by (`LIST_TARGET_TYPES`), so its id is the one handle
 * on it: this store holds only that, never its state.
 */

import { useCallback, useSyncExternalStore } from "react";

export interface PendingLook {
  proposalId: string;
  /** The picker row the request asks for (`lookKey`, or Read). */
  key: string;
}

const PREFIX = "synap.lookRequest:";
const memory = new Map<string, PendingLook>();
const loaded = new Set<string>();
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function parse(raw: string | null): PendingLook | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<PendingLook> | null;
    return typeof v?.proposalId === "string" && typeof v.key === "string"
      ? { proposalId: v.proposalId, key: v.key }
      : null;
  } catch {
    return null;
  }
}

export function readPendingLook(documentId: string): PendingLook | null {
  if (!loaded.has(documentId)) {
    loaded.add(documentId);
    const v = parse(storage()?.getItem(PREFIX + documentId) ?? null);
    if (v) memory.set(documentId, v);
  }
  return memory.get(documentId) ?? null;
}

export function writePendingLook(
  documentId: string,
  value: PendingLook | null
): void {
  loaded.add(documentId);
  if (value) memory.set(documentId, value);
  else memory.delete(documentId);
  try {
    const s = storage();
    if (value) s?.setItem(PREFIX + documentId, JSON.stringify(value));
    else s?.removeItem(PREFIX + documentId);
  } catch {
    // Storage full or blocked: it still holds in memory.
  }
  for (const listen of listeners) listen();
}

function subscribe(listen: () => void): () => void {
  listeners.add(listen);
  return () => listeners.delete(listen);
}

/** The request kept for `documentId`, and its setter. */
export function usePendingLook(documentId: string): {
  pending: PendingLook | null;
  set: (value: PendingLook | null) => void;
} {
  const pending = useSyncExternalStore(
    subscribe,
    () => readPendingLook(documentId),
    () => readPendingLook(documentId)
  );
  const set = useCallback(
    (value: PendingLook | null) => writePendingLook(documentId, value),
    [documentId]
  );
  return { pending, set };
}

/** Tests only: forget every kept request. */
export function forgetPendingLooks(): void {
  memory.clear();
  loaded.clear();
  for (const listen of listeners) listen();
}
