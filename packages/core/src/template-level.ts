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
 *   3  level 2, and a goal's template can be worked from its first step to its
 *      checks: "a goal offers, from the playbooks its template names for each
 *      check, only a start this pod takes, or says which record to make first;
 *      a run gets the playbook's main text and starts where its record stands;
 *      an agent finishes no record over an unproven step; and its checks read
 *      the record, what the run made and what it closed with; graded, a run is
 *      told which check or question still holds its close, and a check only a
 *      person can do holds none". Also: a template that is sent is what is
 *      applied, the second time too.
 *   4  level 3, and "a space's Home may be a page its template ships"
 *      (founder, 29 Dec 2026): a template's `documents[]` may hold an HTML
 *      page with its declared reads, and `layoutConfig.primarySurface` may
 *      name it (`{kind: "document", documentSlug, fallback?}`). A pod below
 *      refuses that definition whole, so a template that uses it says
 *      `minPodLevel: 4` and older pods keep the version they may have.
 *   5  level 4, and "a goal template's counted check may take its window
 *      and its filter values from the goal's answers, count only the
 *      records that match its filters, and read a number field"
 *      (`windowDays: { param }`, `filters`, `entities.aggregate`). A pod
 *      below refuses such a check, and with it the template's whole apply,
 *      so a template that uses one says `minPodLevel: 5`.
 *   6  level 5, and "a stage-end question may move the run to its next step
 *      on the person's go answer" (`endAsk.advanceOn`). A pod below refuses
 *      an `endAsk` it cannot read, and with it the template's whole apply,
 *      so a template that uses one says `minPodLevel: 6`.
 *   7  level 6, and "a goal template's counted check may count over a
 *      calendar period in the goal owner's time zone, and over N periods
 *      in a row" (`period: week | month | quarter | year`, `reduce: min`
 *      over `lifecycle.throughput`'s buckets, which take `filters` too; each
 *      may name a choice param), and `entities.aggregate` may count the
 *      records it reads (`fn: count`, no field). A new period starts at 0,
 *      untold, and a yes given in an earlier one is asked again. A pod
 *      below refuses such a check, so a template that uses one says
 *      `minPodLevel: 7`.
 *   8  level 7, and a template may give one of its kinds its page
 *      (`layoutConfig.kindPages`, a cell with `presentation: page`), and that
 *      page may read a record's ordered members (`relations.members`). A pod
 *      below keeps no page for the kind, or installs the cell without the read
 *      it does not know, so a template that uses either says `minPodLevel: 8`.
 * The catalog sends templates that count on it, so each protection a level
 * rests on is named and held by `template-level-promise.pglite.test.ts`
 * (@synap/api). Never raise this line ahead of the code.
 */
export const TEMPLATE_LEVEL = 8;

/** Sent on EVERY read of a template catalog (`template-level-header.tripwire.test.ts`). */
export const TEMPLATE_LEVEL_HEADERS: Readonly<Record<string, string>> = {
  "X-Synap-Template-Level": String(TEMPLATE_LEVEL),
};
