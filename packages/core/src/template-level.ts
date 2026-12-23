/**
 * THE LEVEL THIS POD DECLARES to the catalog it reads templates from.
 *
 * A template version can say the lowest pod level it may reach; the catalog
 * serves a pod below it the last version it may have. A pod that sends nothing
 * (every release before this file) is level 1.
 *
 * What a level promises, about the code of the release that declares it:
 *   1  nothing: what every pod did before levels existed.
 *   2  "neither a start nor an accepted update loses an edit". Declared by the
 *      LAST change that makes it true, beside a test that fails when one of
 *      its protections is missing. The catalog then sends templates that
 *      count on it, so never raise this line ahead of the code.
 */
export const TEMPLATE_LEVEL = 1;

/** Sent on EVERY read of a template catalog (`template-level-header.tripwire.test.ts`). */
export const TEMPLATE_LEVEL_HEADERS: Readonly<Record<string, string>> = {
  "X-Synap-Template-Level": String(TEMPLATE_LEVEL),
};
