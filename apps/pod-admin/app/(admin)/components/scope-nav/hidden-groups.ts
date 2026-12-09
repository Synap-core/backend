/**
 * A scope sidebar group the person chose to hide (decision 573c6a88: a
 * space keeps its Chats row for now, and the person can close it). The
 * choice is kept in this browser (no pod preference door holds a console
 * setting today, as for the beside switch, `beside-model.ts`). One choice
 * for every space, so closing it once is enough.
 *
 * Pure: the sidebar hands it the browser's storage, tests a fake. A
 * storage that cannot be read shows the group (the safe reading: nothing
 * the person may need disappears on a browser quirk).
 */
import type { SpaceNavGroupKey } from "@synap-core/types/space-nav";

export interface GroupStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEY_PREFIX = "pod-console.scope-nav.hidden";

export function hiddenGroupKey(group: SpaceNavGroupKey): string {
  return `${KEY_PREFIX}.${group}`;
}

export function readGroupHidden(
  storage: GroupStorage | null | undefined,
  group: SpaceNavGroupKey
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(hiddenGroupKey(group)) === "1";
  } catch {
    return false;
  }
}

/** Remember the choice; false when the browser would not keep it. */
export function writeGroupHidden(
  storage: GroupStorage | null | undefined,
  group: SpaceNavGroupKey,
  hidden: boolean
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(hiddenGroupKey(group), hidden ? "1" : "0");
    return true;
  } catch {
    return false;
  }
}
