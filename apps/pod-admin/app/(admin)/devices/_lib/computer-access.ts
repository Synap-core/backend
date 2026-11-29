/**
 * "What it can do" on a computer's page (Access in pod admin P0, founder
 * decision 4 of 29 Nov 2026: a device shows its computer's access) — the pure
 * half. One row per key on the computer (`keysOnComputer`: its own, then each
 * agent's), each read through THE holder reading (`resolveHolderAccess`), never
 * a reader of its own, and each with the key editor's door (`keyEditDoor`).
 *
 * The keys come from `useListedKeys` (the viewer's own read, and the pod's for
 * a pod admin): a key on the computer that neither read holds is NOT shown as
 * having no access — it is a row that says its access could not be read.
 */

import {
  resolveHolderAccess,
  type HolderAccess,
  type KeyAccess,
} from "@synap-core/types/grants";
import {
  keyEditDoor,
  type KeyEditDoor,
  type ListedKey,
} from "../../keys/_lib/key-edit-model";
import { keysOnComputer, type ComputerLike } from "./computer-model";

export interface ComputerAccessRow {
  readonly keyId: string;
  /** The computer's own key (else an agent's). */
  readonly own: boolean;
  /** Whose key it is: the computer's or the agent's name (content). */
  readonly holderName: string;
  /** null = neither read holds this key: its access is unknown, never "none". */
  readonly access: {
    readonly state: HolderAccess["state"];
    /** What it may do, in words: the holder reading's sentence. */
    readonly sentence: string;
  } | null;
  /** The key editor's door for this viewer (`edit` = a Change action). */
  readonly door: KeyEditDoor["kind"];
  /** The space the key is confined to, when it is (the editor pins it). */
  readonly confinedSpaceId: string | null;
}

/**
 * The section's answer. `omit`: the computer holds no key, so it can do
 * nothing and nothing here would change that (the Keys section already says
 * it holds none, and a key reaches a computer only through the device flow).
 */
export type ComputerAccess =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "omit" }
  | { readonly kind: "rows"; readonly rows: readonly ComputerAccessRow[] };

/** A listed key's access, as its list carries it (else read off its grants). */
function accessOf(k: ListedKey): KeyAccess {
  return k.access ?? (k.grants.length > 0 ? "granted" : "ungranted");
}

export function computerAccess(
  c: ComputerLike,
  read: {
    readonly ready: boolean;
    readonly error: { readonly message: string } | null;
    readonly find: (keyId: string) => ListedKey | undefined;
  },
  opts: {
    /** Space names, so the sentence says "in Sales", not "in a space". */
    readonly workspaceNames?: Readonly<Record<string, string>>;
    readonly now?: number;
  } = {}
): ComputerAccess {
  const now = opts.now ?? Date.now();
  const keys = keysOnComputer(c);
  if (keys.length === 0) return { kind: "omit" };
  if (read.error) return { kind: "failed", message: read.error.message };
  if (!read.ready) return { kind: "loading" };
  return {
    kind: "rows",
    rows: keys.map(({ key, own, holderName }) => {
      const listed = read.find(key.id);
      const holder = listed
        ? resolveHolderAccess({
            kind: "key",
            name: holderName,
            limits: {
              source: "grants",
              access: accessOf(listed),
              grants: listed.grants,
            },
            expiresAt: listed.expiresAt ?? null,
            revokedAt: listed.revokedAt ?? null,
            workspaceNames: opts.workspaceNames,
            now,
          })
        : null;
      return {
        keyId: key.id,
        own,
        holderName,
        access: holder
          ? { state: holder.state, sentence: holder.sentence }
          : null,
        door: keyEditDoor(listed, now).kind,
        confinedSpaceId: listed?.workspaceId ?? null,
      };
    }),
  };
}
