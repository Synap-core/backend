/**
 * Where a type's path starts when a field it already has becomes that path.
 * The ONE rule of both template doors (`createWorkspaceFromDefinition` on a
 * type it reuses, and the re-sync), so they cannot part. Pure.
 *
 * The start the field has goes with it. A path starts only on a state with a
 * category: with none, the path would take that start away, so it is not
 * declared, and `blocked` says why.
 */
import type { StoredEnumOption } from "../../utils/property-enum.js";
import { isLifecycleCategory } from "../../utils/lifecycle-model.js";

export function startOfNewPath(input: {
  /** The type's name, for the sentence. */
  type: string;
  /** The start the field has: null when it has none. */
  own: unknown;
  /** The template's first status for the path, if it names one. */
  says: string | undefined;
  /** The states the path will have, the person's own included. */
  states: readonly StoredEnumOption[];
}): { start: string | undefined; blocked?: string } {
  const { own, says } = input;
  if (own == null || own === "") return { start: says };
  const has = input.states.filter((s) => s.key === own);
  if (has.some((s) => isLifecycleCategory(s.category)))
    return { start: own as string };
  return has.length === 0
    ? { start: undefined }
    : {
        start: undefined,
        blocked: `The path of "${input.type}": new ones start as "${has[0]!.label ?? has[0]!.key}", which has no category yet`,
      };
}
