/**
 * Does a cell keep the websites it was allowed, once it is written again? ONE
 * rule for every writer of a stored cell (`defineCell`, and the replicator in
 * `routers/sync.ts`; tripwire `widget-definitions-one-writer`).
 *
 * A person allowed them for the code they saw and for what it read. So they
 * stay only when the source and its modules are the same and it reads nothing
 * more than it did. Reading less keeps them. Pure.
 */
import {
  isReadDeclared,
  storedDeclaredReads,
} from "@synap-core/types/cell-bridge";
import { execFieldsChanged } from "../capabilities/skill-exec-fields.js";

export interface CellReach {
  rendererSource: string | null;
  deps: unknown;
  /** As stored; null declares nothing, so it reads nothing. */
  reads: unknown;
}

export function keepsItsSites(stored: CellReach, next: CellReach): boolean {
  if (stored.rendererSource !== next.rendererSource) return false;
  if (
    execFieldsChanged(
      ["deps"],
      { deps: next.deps ?? {} },
      { deps: stored.deps ?? {} }
    )
  ) {
    return false;
  }
  const had = storedDeclaredReads(stored.reads) ?? [];
  return (storedDeclaredReads(next.reads) ?? []).every((read) =>
    isReadDeclared(had, read.op, { ...read.params } as Record<string, string>)
  );
}
