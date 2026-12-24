/**
 * Synap's own definition of a field, brought at a start to a pod that already
 * holds it. Pure. The person's words stay: every display hint they have (label,
 * help text, input type, anything else), and the choices of a select. What the
 * start still does:
 *   - brings a choice back only when Synap's code needs it (`needed`), and
 *     brings in a choice that is NEW to the pod (not on the def's record of the
 *     choices it was given, `systemChoicesGiven`) unless it was removed;
 *   - converges the structure Synap's code relies on (value type, the other
 *     constraints).
 * A choice Synap declares that the list does not hold, and a hint that differs,
 * wait: they are returned for the start's log, never applied. A def with no
 * record yet cannot tell a removed choice from a new one, so a missing choice
 * waits (unless needed) and every declared choice is recorded as judged.
 */
export const SYSTEM_CHOICES_GIVEN_KEY = "systemChoicesGiven";

export interface DefMergeWaiting {
  /** Choices Synap declares that the pod's list does not hold. */
  choices: string[];
  /** Display hints where the pod's value differs from Synap's. */
  hints: string[];
}

type Json = Record<string, unknown>;

export function mergeSystemDef<
  D extends { constraints?: unknown; uiHints?: unknown },
>(
  existing: { constraints?: unknown; uiHints?: unknown },
  desired: D,
  needed: readonly string[] = []
): { value: D; waiting: DefMergeWaiting } {
  const waiting: DefMergeWaiting = { choices: [], hints: [] };
  const ec = (existing.constraints ?? {}) as Json;
  const dc = { ...((desired.constraints ?? {}) as Json) };
  const eh = (existing.uiHints ?? {}) as Json;
  const dh = (desired.uiHints ?? {}) as Json;

  const record = Array.isArray(eh[SYSTEM_CHOICES_GIVEN_KEY])
    ? new Set(
        (eh[SYSTEM_CHOICES_GIVEN_KEY] as unknown[]).filter(
          (x): x is string => typeof x === "string"
        )
      )
    : null;
  const declared = Array.isArray(dc.enum)
    ? (dc.enum as unknown[]).filter((x): x is string => typeof x === "string")
    : [];

  if (Array.isArray(ec.enum)) {
    const live = (ec.enum as unknown[]).filter(
      (x): x is string => typeof x === "string"
    );
    const adds = declared.filter(
      (k) =>
        !live.includes(k) &&
        (needed.includes(k) || (record !== null && !record.has(k)))
    );
    waiting.choices = declared.filter(
      (k) => !live.includes(k) && !adds.includes(k)
    );
    dc.enum = [...live, ...adds];
    if (ec.enumOptions !== undefined || adds.length > 0) {
      // Readers (the pickers) prefer `enumOptions` over the plain list, so it
      // is built from the WHOLE live list in the live order (their labels kept),
      // then the new choices: never from the new ones alone.
      const theirs = Array.isArray(ec.enumOptions)
        ? (ec.enumOptions as Json[])
        : [];
      const mine = Array.isArray(dc.enumOptions)
        ? (dc.enumOptions as Json[])
        : [];
      const extra = theirs.filter((o) => !live.includes(o.key as string));
      dc.enumOptions = [
        ...live.map((k) => theirs.find((o) => o.key === k) ?? { key: k }),
        ...extra,
        ...adds.map((k) => mine.find((o) => o.key === k) ?? { key: k }),
      ];
    }
  } else {
    // No choices stored: nothing of the person's to keep.
  }

  // The pod's hints as they are: one a person cleared stays cleared (an absent
  // hint is never proof of an older version). A field is created with Synap's
  // hints; a start never writes one back.
  const hints: Json = { ...eh };
  for (const k of Object.keys(dh)) {
    if (eh[k] !== undefined && JSON.stringify(eh[k]) !== JSON.stringify(dh[k]))
      waiting.hints.push(k);
  }
  hints[SYSTEM_CHOICES_GIVEN_KEY] = [
    ...new Set([...(record ?? []), ...declared]),
  ].sort();
  return {
    value: { ...desired, constraints: dc, uiHints: hints },
    waiting,
  };
}
