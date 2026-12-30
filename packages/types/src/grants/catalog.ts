/**
 * The grant SUBJECT CATALOG — which subjects a person can grant from a UI, and
 * which actions each one offers.
 *
 * It is the user-facing slice of the grammar (`./grammar.ts`), not a second
 * grammar: every cell it offers is a plain `<subject>[.<kind>].<action>` key.
 * A pattern outside the catalog (`vault.redeem`, `entity.note.merge`) is still
 * a valid grant — the selector keeps it verbatim and the summary lists it as
 * "other"; it simply has no checkbox.
 *
 * Labels are NEVER written here. Every word comes from the vocabulary door
 * (`resolveObjectNounPlural`, `resolveActionLabel`), so a subject renders the
 * same in the grant UI as everywhere else (`.claude/rules/vocabulary.md`).
 */

import {
  nounInSentence,
  resolveActionLabel,
  resolveEventFamilyLabel,
  resolveObjectNounPlural,
} from "../vocabulary/index.js";
import type { Locale } from "../i18n/locale.js";
import { OBSERVATION_NAMESPACES } from "../events/unified.js";
import {
  GRANT_ACTIONS,
  GRANT_QUALIFIER_OF,
  QUALIFIED_GRANT_SUBJECTS,
  parsePermission,
} from "./grammar.js";

/** One of the four verbs a grant UI offers. */
export type GrantAction = (typeof GRANT_ACTIONS)[number];

export interface GrantSubjectSpec {
  /** The grammar subject (the governance spelling): `entity`, `document`, … */
  readonly subject: string;
  /** The actions the UI offers for it, in display order. */
  readonly actions: readonly GrantAction[];
  /**
   * The vocabulary key that names it, when that is not the subject itself.
   * `event` is the event log here, while the vocabulary's `event` is the
   * calendar kind; the log's noun is `activity`. A renderer that resolves an
   * icon or a noun for a row reads `grantSubjectNoun(subject)`, never the
   * bare subject.
   */
  readonly noun?: string;
}

/**
 * The subjects a selector offers, in display order. The set is the read
 * subjects the access layer knows (`api/src/access/grant-read.ts`
 * GRANT_READ_SPECS) that a person would plausibly hand to an app, an AI or a
 * machine; the actions are the writes each one has a governed door for.
 * Credential subjects (vault, apiKey, …) are deliberately absent — they are
 * granted only by an explicit pattern, never by a checkbox.
 */
export const GRANT_SUBJECT_CATALOG: readonly GrantSubjectSpec[] = [
  { subject: "entity", actions: GRANT_ACTIONS },
  { subject: "document", actions: GRANT_ACTIONS },
  { subject: "view", actions: GRANT_ACTIONS },
  { subject: "relation", actions: GRANT_ACTIONS },
  { subject: "project", actions: ["read", "create", "update"] },
  { subject: "session", actions: ["read", "create", "update"] },
  { subject: "proposal", actions: ["read"] },
  { subject: "channel", actions: ["read", "create"] },
  { subject: "automation", actions: ["read", "create", "update"] },
  { subject: "playbook", actions: ["read", "create", "update"] },
  // The event log (`observations.append` checks `event.create`): what a CI or
  // devbox poster needs, and nothing else. Last, so adding it moved no other
  // subject's canonical order (`normalizeGrantPermissions` sorts by catalog
  // index). Display order is the sections' (`sections.ts`, group Activity).
  { subject: "event", actions: ["read", "create"], noun: "activity" },
  // What a person gives a machine or an agent (Access in pod admin P0, 29
  // Nov 2026: a computer's worker needs `agent.read` and `tool.read`, and the
  // key editor had no checkbox for them). Appended after `event`, so no
  // subject above moved in the canonical order. Each read is a
  // GRANT_READ_SPECS subject; each write is a door that checks it
  // (`agent.update`: agent-users; `preference.update`: notif-center; tool,
  // skill and facet: their governed doors). Display order is the sections'
  // (group "Agents and tools"; a role on a record under Records).
  { subject: "agent", actions: ["read", "update"] },
  { subject: "skill", actions: GRANT_ACTIONS, noun: "agent_skill" },
  { subject: "tool", actions: GRANT_ACTIONS },
  // Installing runs through `installation.request`, a gate verb the grant
  // never widens to (presets.ts): read only.
  { subject: "installation", actions: ["read"] },
  { subject: "preference", actions: ["read", "update"] },
  // A role on a record: `facet.attach` / `facet.detach` are the door's
  // spelling of create / delete (`grantPlainAction`).
  { subject: "facet", actions: GRANT_ACTIONS, noun: "role" },
  // Every other family the access layer reads (founder, 3 Dec 2026: "the UI
  // don't show me all those permissions"): a person's Synap AI was refused
  // `track.read` and no editor had a checkbox for it. Appended, so no subject
  // above moved in the canonical order. The api tripwire
  // `grant-catalog-coverage` derives the read subjects from GRANT_READ_SPECS:
  // each one is offered here or named in GRANT_SUBJECTS_NOT_OFFERED with its
  // reason. Read only by default: a write column joins only with a governed
  // door that checks it. A goal's door is `track/create` | `track/update`.
  { subject: "track", actions: ["read", "create", "update"] },
  { subject: "artifact", actions: ["read"] },
  { subject: "cell", actions: ["read"] },
  // `library.create` is "Add to your Library" (founder, 29 Dec 2026): a
  // connected app keeps a link in the person's Library only once the person
  // gave it. `POST /library/add` checks it (`grantWriteDenial`, in the space or
  // project the item is kept for). Never part of a family level: Content's
  // "edit" does not reach it (`access-levels.ts` LEVEL_EXCLUDED), so a person
  // ticks it on its own. An agent never holds it in effect: the Library door
  // refuses an agent (AGENT_USE_CAPTURE), whatever its grant.
  { subject: "library", actions: ["read", "create"], noun: "library_group" },
  { subject: "feed", actions: ["read"] },
  { subject: "link", actions: ["read"], noun: "config_link" },
  { subject: "notification", actions: ["read"] },
  { subject: "inbox", actions: ["read"], noun: "inbox_item" },
  { subject: "command", actions: ["read"] },
  { subject: "source", actions: ["read"] },
  { subject: "messaging", actions: ["read"], noun: "messaging_account" },
  { subject: "relation_def", actions: ["read"] },
  { subject: "renderer", actions: ["read"] },
  // `role` is a stored access role (a key template), never a role on a
  // record (`facet`, "Roles"): its noun keeps the two rows apart.
  { subject: "role", actions: ["read"], noun: "access_role" },
  { subject: "share", actions: ["read"], noun: "resource_share" },
];

/**
 * The read subjects the access layer knows (`api/src/access/grant-read.ts`
 * GRANT_READ_SPECS) that NO editor offers as a checkbox, each with why. The
 * api tripwire `grant-catalog-coverage` fails when a read subject is neither
 * here nor in GRANT_SUBJECT_CATALOG, so a new family is never silently
 * missing from the grant editors. A pattern naming one is still a valid grant.
 */
export const GRANT_SUBJECTS_NOT_OFFERED: Readonly<Record<string, string>> = {
  vault: "Secrets: granted only by an explicit pattern, never by a checkbox.",
  api_key:
    "Keys themselves: granted only by an explicit pattern, never by a checkbox.",
  widget:
    "Read through Cells: `cell.read` also reads the cell types (GRANT_READ_SUBJECT_ALIASES).",
};

/**
 * Is this subject's key qualified (`entity.<kind>.<action>`,
 * `event.<family>.<action>`, `capability.<intent>.run`)? What the qualifier
 * names is `GRANT_QUALIFIER_OF`; only a KIND is one of the pod's profiles.
 */
export function isQualifiedGrantSubject(subject: string): boolean {
  return (QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(subject);
}

/** Is this subject qualified by a KIND (a profile slug of the pod)? */
export function isKindQualifiedGrantSubject(subject: string): boolean {
  return (
    (GRANT_QUALIFIER_OF as Readonly<Record<string, string>>)[subject] === "kind"
  );
}

/**
 * The qualifiers a subject offers on its own, when they are a fixed set: the
 * activity families for `event`. A kind comes from the pod (`profiles.list`),
 * an intent from the intent registry, so both are [] here.
 */
export function grantQualifierValues(subject: string): readonly string[] {
  return subject === "event" ? OBSERVATION_NAMESPACES : [];
}

/**
 * A qualifier row's label: a kind's own name (else its noun), an activity
 * family's words ("CI events"); anything else humanizes through the noun door.
 */
export function grantQualifierLabel(
  subject: string,
  qualifier: string,
  name?: string | null,
  locale?: Locale
): string {
  if (subject === "event") return resolveEventFamilyLabel(qualifier);
  return grantKindLabel(qualifier, name, locale);
}

/** The catalog entry for a subject, or undefined when it is not offered. */
export function grantSubjectSpec(
  subject: string
): GrantSubjectSpec | undefined {
  return GRANT_SUBJECT_CATALOG.find((s) => s.subject === subject);
}

/**
 * The vocabulary key a subject is named by: `event` → `activity`, `facet` →
 * `role` (a facet is a ROLE to the person, "Users see Role, not Facet"),
 * `skill` → `agent_skill` ("Skills": the `skill` kind and the `tool` subject
 * both read "Tools").
 */
export function grantSubjectNoun(subject: string): string {
  return grantSubjectSpec(subject)?.noun ?? subject;
}

/**
 * A door's own spelling of a plain verb, keyed `<subject>.<action>`: putting a
 * role on a record CREATES its facet row, taking it off DELETES it (#411; the
 * same fold as governance-policy's GRANT_ACTION_FOLDS). A UI treats and names
 * the door's spelling as that verb.
 */
const PLAIN_ACTION_OF: Readonly<Record<string, GrantAction>> = {
  "facet.attach": "create",
  "facet.detach": "delete",
};

/** The plain verb a subject's action is (`facet`, `attach` → `create`). */
export function grantPlainAction(
  subject: string,
  action: string | null
): string | null {
  if (action === null) return null;
  return PLAIN_ACTION_OF[`${subject}.${action}`] ?? action;
}

/** "Documents", "Entities", "Activity" — the plural noun, from the vocabulary. */
export function grantSubjectLabel(subject: string, locale?: Locale): string {
  return locale
    ? resolveObjectNounPlural(grantSubjectNoun(subject), locale)
    : resolveObjectNounPlural(grantSubjectNoun(subject));
}

/** A kind row's label: the pod's own name for it, else the vocabulary noun. */
export function grantKindLabel(
  kind: string,
  name?: string | null,
  locale?: Locale
): string {
  if (name?.trim()) return name;
  return locale
    ? resolveObjectNounPlural(kind, locale)
    : resolveObjectNounPlural(kind);
}

/** "Read", "Create" — the imperative verb, from the vocabulary. */
export function grantActionLabel(action: string): string {
  return resolveActionLabel(action, "imperative");
}

/**
 * A permission limited to ONE activity family, in words: `event.ci.create` →
 * "Create CI events", `event.dev.read` → "Read dev events". null for every
 * other permission (an every-family `event.create` reads as Activity).
 */
export function resolveEventFamilyPermissionLabel(
  permission: string,
  /** The verb's language; absent = the ambient catalog locale. */
  locale?: Locale
): string | null {
  let segs: string[];
  try {
    segs = parsePermission(permission);
  } catch {
    return null;
  }
  if (segs[0] !== "event" || !segs[1] || segs[1] === "*") return null;
  const verb =
    segs[2] && segs[2] !== "*"
      ? resolveActionLabel(segs[2], "imperative", locale)
      : resolveActionLabel("read", "imperative", locale);
  return `${verb} ${nounInSentence(resolveEventFamilyLabel(segs[1]))}`;
}
