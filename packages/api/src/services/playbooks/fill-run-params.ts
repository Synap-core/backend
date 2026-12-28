/**
 * What a run's SUBJECT answers of its playbook's params: the read around the
 * ONE pure fill (`fillParamsFromSubject`, @synap/playbooks). Shared by the
 * doors that validate a playbook's params: the run funnel
 * (`instantiateSessionRow`), a start (`createFocusSession`) and a follow
 * (`followPlaybook`), so none asks the person for a value the subject holds.
 *
 * The subject's visibility is the caller's to have enforced; this reads it to
 * fill, never to widen what the run may see.
 */
import { entities, eq, type db as Database } from "@synap/database";
import {
  fillParamsFromSubject,
  needsSubjectKinds,
  PARAM_FROM_SUBJECT,
  validatePlaybookParams,
  type PlaybookParam,
} from "@synap/playbooks";
import { isUuid } from "@synap-core/types/property-render";
import { subjectKindSlugs } from "./assert-subject-kind.js";
import type { InferredParam } from "../focus-sessions/param-slots.js";

export interface RunParamFill {
  /** The caller's answers plus what the subject answered. */
  values: Record<string, unknown>;
  /**
   * The params a FIELD of the subject answered, to pre-fill the question with.
   * The param that IS the subject is not listed: the run already shows it.
   */
  inferred: InferredParam[];
  /** Every param the subject answered, the subject itself included. */
  filledNames: string[];
  subjectTitle: string | null;
}

export async function fillRunParams(input: {
  declared: readonly PlaybookParam[];
  supplied: Record<string, unknown> | undefined;
  subjectId: string | null | undefined;
  userId: string;
  workspaceId: string | null;
  database: Pick<typeof Database, "query">;
}): Promise<RunParamFill> {
  const { declared, supplied, subjectId } = input;
  if (!subjectId) {
    return {
      values: { ...(supplied ?? {}) },
      inferred: [],
      filledNames: [],
      subjectTitle: null,
    };
  }
  const row = await input.database.query.entities.findFirst({
    columns: { title: true, preview: true, properties: true },
    where: eq(entities.id, subjectId),
  });
  const kinds =
    row && needsSubjectKinds(declared)
      ? ((await subjectKindSlugs({
          subjectId,
          userId: input.userId,
          workspaceId: input.workspaceId,
        })) ?? [])
      : [];
  const { values, filled } = fillParamsFromSubject(declared, supplied, {
    id: subjectId,
    title: row?.title ?? null,
    preview: row?.preview ?? null,
    properties: (row?.properties as Record<string, unknown> | null) ?? null,
    kinds,
  });
  // A fact of the wrong type (a choice outside its options) answers nothing,
  // as on the server bind (`resolve-binding-rung.ts`): the param stays open.
  for (const e of validatePlaybookParams(declared, values).typeErrors) {
    if (e.name in filled) {
      delete values[e.name];
      delete filled[e.name];
    }
  }
  return {
    values,
    inferred: declared
      .filter((p) => p.name in filled && p.type !== "entity")
      .map((param) => ({ param, value: values[param.name] })),
    filledNames: Object.keys(filled),
    subjectTitle: row?.title ?? null,
  };
}

/**
 * The record a start names only in its params: the answer to the param that IS
 * the record (the pure fill's own rule), or `null`. Such a run is about that
 * record, so it is its subject.
 */
export function recordNamedInParams(input: {
  declared: readonly PlaybookParam[];
  supplied: Record<string, unknown> | undefined;
  recordKind: string | null;
}): string | null {
  const { declared, supplied, recordKind } = input;
  if (!recordKind || !supplied) return null;
  const { filled } = fillParamsFromSubject(declared, undefined, {
    id: "record",
    kinds: [recordKind],
  });
  for (const [name, from] of Object.entries(filled)) {
    if (from !== PARAM_FROM_SUBJECT || !Object.hasOwn(supplied, name)) continue;
    const id = supplied[name];
    if (typeof id === "string" && isUuid(id.trim())) return id.trim();
  }
  return null;
}

/**
 * What an AGENT's start of a playbook still owes: the answers, filled from the
 * record, and the required ones nobody gave. ONE rule for the door that refuses
 * such a start (`createFocusSession`) and for the next step of a goal, which
 * offers only a start that door takes (`tracks/goal-next-steps.ts`).
 */
export async function startAnswers(
  input: Parameters<typeof fillRunParams>[0] & {
    /** The kind of record it works on (`subjectProfile`), when it names one. */
    recordKind: string | null;
  }
): Promise<{
  fill: RunParamFill;
  missing: PlaybookParam[];
  /** Of the missing ones, those the record itself would answer. */
  ofRecord: PlaybookParam[];
}> {
  const { declared, supplied, subjectId, recordKind } = input;
  const fill = await fillRunParams(input);
  const missing = validatePlaybookParams(declared, fill.values).missingRequired;
  const answered =
    !subjectId && recordKind
      ? fillParamsFromSubject(declared, supplied, {
          id: "record",
          kinds: [recordKind],
        }).filled
      : {};
  return {
    fill,
    missing,
    ofRecord: missing.filter((p) => Object.hasOwn(answered, p.name)),
  };
}
