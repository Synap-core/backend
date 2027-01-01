/**
 * `?subject=<kind>:<uuid>`: the object a page is opened FOR ("Make a page" on
 * a deal opens the playbook for that deal). PURE. The page chosen for the
 * object it opens is told of it in `context.filters.subject`
 * (`object-versions.tsx`).
 */
import { OPENABLE_ANCHOR_KINDS } from "@synap-core/types/surfaces";
import { isUuid } from "../../../../lib/format";
import type { HostedAnchor } from "../anchor-identity";

export const SUBJECT_PARAM = "subject";

/** The object `value` names, or null: a kind no surface goes on, a malformed id. */
export function handedObject(value: unknown): HostedAnchor | null {
  if (typeof value !== "string") return null;
  const [name, id = "", ...rest] = value.split(":");
  const kind = OPENABLE_ANCHOR_KINDS.find((k) => k === name);
  return kind && isUuid(id) && rest.length === 0 ? { kind, id } : null;
}

/** An object as `?subject=` names it. */
export function handedValue(object: HostedAnchor): string {
  return `${object.kind}:${object.id}`;
}
