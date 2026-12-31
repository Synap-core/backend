/**
 * ONE plain `create_entity` op of a graph request, as the in-app lane reads it
 * (`ordinary-approval.ts`): the content keys, the size of one tap, and the
 * strong-identity rule. A leaf, shared by the batch of creates and the simple
 * import (`ordinary-import.ts`), so the two cannot differ. Pure.
 */

import { extractIdentitySignals } from "@synap/database";

/** The keys of one composite `create_entity` op that are plain content. */
const ORDINARY_CREATE_OP_KEYS: ReadonlySet<string> = new Set([
  "op",
  "ref",
  "profileSlug",
  "title",
  "description",
  "properties",
  "content",
]);

/** A composite this large is applied by the background job, never in a tap. */
export const ORDINARY_COMPOSITE_MAX_OPS = 25;

const asBag = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

/**
 * Would this create carry a STRONG identity signal (email, phone, a profile or
 * site URL)? `entities.create` then MERGES it onto a matching existing record
 * and fills its empty fields, and the approval records nothing to undo
 * (`materialized: {}`, executors/entity.ts: "revert can never delete a row this
 * proposal did not create"). Such a create changes an existing record in a way
 * the pod cannot put back, so it is not ordinary. The same signals the create
 * door itself reads (`extractIdentitySignals`); a create with none cannot merge.
 */
export function mayMergeOntoExisting(
  profileSlug: unknown,
  properties: unknown
): boolean {
  const props = asBag(properties);
  return (
    !!props &&
    extractIdentitySignals(props, {
      kind: typeof profileSlug === "string" ? profileSlug : null,
    }).length > 0
  );
}

/** Does this op only create one record, from plain content? */
export function isPlainCreateOp(op: Record<string, unknown>): boolean {
  return (
    op.op === "create_entity" &&
    Object.keys(op).every((k) => ORDINARY_CREATE_OP_KEYS.has(k)) &&
    !mayMergeOntoExisting(op.profileSlug, op.properties)
  );
}
