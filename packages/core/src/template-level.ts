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
 *      edit". It says nothing of what is not the template's: a
 *      capability's own update, one whose definition the template itself
 *      carries, a skill built into Synap.
 *   3  level 2, and: "a goal says its next step from the playbooks its template
 *      names for each check, and offers only a start this pod takes, or which
 *      record to make first". Goals whose playbooks work on a record count on
 *      it: a pod below it sends an AI to starts it then refuses.
 * The catalog sends templates that count on it, so each protection a level
 * rests on is named and held by `template-level-promise.pglite.test.ts`
 * (@synap/api). Never raise this line ahead of the code.
 */
export const TEMPLATE_LEVEL = 3;

/** Sent on EVERY read of a template catalog (`template-level-header.tripwire.test.ts`). */
export const TEMPLATE_LEVEL_HEADERS: Readonly<Record<string, string>> = {
  "X-Synap-Template-Level": String(TEMPLATE_LEVEL),
};
