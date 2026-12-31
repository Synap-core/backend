/**
 * A playbook may only name a status its kind DECLARES.
 *
 * A stage's `subjectStatus` / `onApproved` and an activator's `status`
 * (`enters_status`, `count`, `schedule`) are values of the subject kind's
 * declared lifecycle. Nothing refused a wrong one when the playbook was
 * saved: it surfaced only when a run entered the stage (the status door says
 * UNKNOWN_OPTION and the move is reported `failed`), or never (an activator
 * waiting on a status nothing can reach). Findings beb84658 and 91ffc231.
 *
 * ONE check, called from the ONE definition check every playbook write goes
 * through (`assertPlaybookDefinitionWritable`: tRPC `playbooks.create` /
 * `update`, Hub REST, MCP `synap_create_playbook` / `synap_update_playbook`,
 * a capture plan's `playbooks[]`, a package or template install, a proposal's
 * approval replay, and a revision of a pending proposal). The options come
 * from the ONE reader of a kind's effective lifecycle
 * (`readSubjectLifecycleDeclaration`, @synap/jobs).
 *
 * What it leaves alone, on purpose:
 *  - a playbook with no subject kind, a kind the pod does not know (the
 *    subject guard refuses that), a kind or role that declares no lifecycle:
 *    nothing to judge against, as before;
 *  - a playbook whose `subjectProfile.statusProperty` names a property other
 *    than the kind's declared lifecycle: the save door accepts it today (only
 *    a start's compile and a stage's move refuse it later), so its statuses
 *    are not judged against the wrong list;
 *  - a status the STORED playbook already carried at the same place (same
 *    stage and field, same activator): an old wrong value never blocks an
 *    edit of anything else, nor a template's update that restates it, and
 *    only the edit's NEW values are judged. Re-binding the playbook to
 *    another kind judges everything the write carries (the old values were
 *    meant for the old kind). Stored values are not touched, and no pod start
 *    reads this: a pod starts and runs a playbook with an old wrong value as
 *    it did;
 *  - a status that arrives in the same plan or package as the playbook: the
 *    write runs after the kinds and their lifecycles exist (capture plan pass
 *    D before pass 0p; a package's profiles before its playbooks), so it is
 *    judged against what they declared.
 *
 * Matching is the status door's own: the exact option key, and for a stage
 * (whose move the door normalises) the one option that differs only by case
 * or `-`/`_`/space (`canonicalLifecycleOptionKey`). An activator is matched
 * EXACTLY: its rule compares the stored text, so `in_progress` for
 * `in-progress` would compile and never fire.
 */

import { TRPCError } from "@trpc/server";
import { canonicalLifecycleOptionKey } from "@synap/database";
import { readSubjectLifecycleDeclaration } from "@synap/jobs/utils/subject-profile.js";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";

/** One status a definition names, and where. */
export interface StatusRef {
  /** Where, in the person's words: `stage "design" subjectStatus`. */
  where: string;
  value: string;
  /** The write normalises case and separators (a stage), so a fold is a match. */
  folds: boolean;
}

const ACTIVATORS_WITH_STATUS = new Set(["enters_status", "count", "schedule"]);

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** The kind a definition's `subjectProfile` names, or null. */
export function subjectKindOf(subjectProfile: unknown): string | null {
  return text(asRecord(subjectProfile)?.profileSlug);
}

/**
 * Every status a definition names. PURE and tolerant: stored jsonb is data,
 * so anything that is not the expected shape names nothing.
 */
export function statusRefsOf(def: {
  stages?: unknown;
  subjectProfile?: unknown;
  /** The top-level spelling (a revision of a proposal is not yet folded). */
  activators?: unknown;
}): StatusRef[] {
  const refs: StatusRef[] = [];
  const stages = Array.isArray(def.stages) ? def.stages : [];
  stages.forEach((raw, i) => {
    const stage = asRecord(raw);
    if (!stage) return;
    const name = text(stage.key) ?? text(stage.name) ?? `#${i + 1}`;
    for (const field of ["subjectStatus", "onApproved"] as const) {
      const value = text(stage[field]);
      if (value)
        refs.push({
          where: `stage "${name}" ${field}`,
          value,
          folds: true,
        });
    }
  });
  const nested = asRecord(def.subjectProfile)?.activators;
  const activators = [
    ...(Array.isArray(def.activators) ? def.activators : []),
    ...(Array.isArray(nested) ? nested : []),
  ];
  for (const raw of activators) {
    const a = asRecord(raw);
    const on = text(a?.on);
    if (!a || !on || !ACTIVATORS_WITH_STATUS.has(on)) continue;
    const listed = Array.isArray(a.status) ? a.status : [a.status];
    for (const v of listed) {
      const value = text(v);
      if (value)
        refs.push({ where: `${on} activator status`, value, folds: false });
    }
  }
  return refs;
}

const refKey = (r: StatusRef) => `${r.where}\u0000${r.value}`;

/** The statuses `refs` name that `options` do not declare. PURE. */
export function undeclaredStatuses(
  refs: readonly StatusRef[],
  options: ReadonlyArray<{ key: string }>
): StatusRef[] {
  const decl = { options } as Parameters<typeof canonicalLifecycleOptionKey>[0];
  const has = (key: string) => options.some((o) => o.key === key);
  return refs.filter((r) =>
    r.folds ? !has(canonicalLifecycleOptionKey(decl, r.value)) : !has(r.value)
  );
}

/** The refusal: what is wrong, the real options, and the way forward. PURE. */
export function undeclaredStatusMessage(
  kind: string,
  options: ReadonlyArray<{ key: string }>,
  bad: readonly StatusRef[]
): string {
  const noun = resolveObjectNoun(kind).toLowerCase();
  const named = bad.map((b) => `${b.where} "${b.value}"`).join("; ");
  return `A ${noun} has no such status: ${named}. Its statuses are ${options
    .map((o) => o.key)
    .join(
      ", "
    )}. Use one of them, or add the status to the ${noun}'s lifecycle first.`;
}

/**
 * Refuse a write that names a status its kind does not declare. `previous` is
 * the stored row on an update (see the header: only what the write brings is
 * judged). Resolves silently when there is nothing to judge.
 */
export async function assertStatusesAreOptions(input: {
  write: {
    stages?: unknown;
    subjectProfile?: unknown;
    activators?: unknown;
  };
  previous?: { stages?: unknown; subjectProfile?: unknown } | null;
  /** The space the playbook lives in: its own profile of a slug wins. */
  workspaceId?: string | null;
}): Promise<void> {
  const { write, previous } = input;
  const refs = statusRefsOf(write);
  if (refs.length === 0) return;
  const kind =
    subjectKindOf(write.subjectProfile) ??
    subjectKindOf(previous?.subjectProfile);
  if (!kind) return;
  const sameKind =
    !!previous && subjectKindOf(previous.subjectProfile) === kind;
  const stored = new Set(
    sameKind && previous ? statusRefsOf(previous).map(refKey) : []
  );
  const brought = refs.filter((r) => !stored.has(refKey(r)));
  if (brought.length === 0) return;
  const { known, lifecycle } = await readSubjectLifecycleDeclaration(
    kind,
    input.workspaceId ?? null
  );
  if (!known || !lifecycle || lifecycle.options.length === 0) return;
  // A playbook may still name a status property that is NOT the kind's
  // declared lifecycle (its starts compile as "undeclared"): its statuses are
  // that property's values, not this list. Judge only a playbook that names
  // none, or names the lifecycle's own property.
  const property =
    text(asRecord(write.subjectProfile)?.statusProperty) ??
    (sameKind
      ? text(asRecord(previous?.subjectProfile)?.statusProperty)
      : null);
  if (property && property !== lifecycle.propertySlug) return;
  const bad = undeclaredStatuses(brought, lifecycle.options);
  if (bad.length === 0) return;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: undeclaredStatusMessage(kind, lifecycle.options, bad),
  });
}
