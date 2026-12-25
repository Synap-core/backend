/**
 * THE LEVEL THIS POD DECLARES to the catalog it reads templates from.
 *
 * A template version can say the lowest pod level it may reach; the catalog
 * serves a pod below it the last version it may have. A pod that sends nothing
 * (every release before this file) is level 1.
 *
 * What a level promises, about the code of the release that declares it:
 *   1  nothing: what every pod did before levels existed.
 *   2  "neither a start nor an accepted update of a space's template loses an
 *      edit". The catalog sends templates that count on it. Each protection it
 *      rests on is named and held by `template-level-promise.pglite.test.ts`
 *      (@synap/api). It says nothing of what is not the template's: a
 *      capability's own update, one whose definition the template itself
 *      carries, a skill built into Synap.
 *   3  a goal's check may count by the DATE (`measure.check`, lifecycle.board,
 *      `orLate`): what stands in a step whose bound date has passed counts as
 *      late, though nobody moved it. A pod below 3 refuses the check. Held by
 *      `goal-count-across-spaces.pglite.test.ts` (@synap/api).
 * Never raise this line ahead of the code.
 */
export const TEMPLATE_LEVEL = 3;

/** Sent on EVERY read of a template catalog (`template-level-header.tripwire.test.ts`). */
export const TEMPLATE_LEVEL_HEADERS: Readonly<Record<string, string>> = {
  "X-Synap-Template-Level": String(TEMPLATE_LEVEL),
};
