/**
 * Ensure System Profiles Utility
 *
 * Idempotent function to ensure system profiles and property definitions exist.
 * Can be called from migrations, workspace creation, or manually.
 *
 * Safe to run multiple times - checks for existing data before creating.
 */

import { getDb } from "../client-pg.js";
import { eq, sql as drizzleSql } from "drizzle-orm";
import {
  PropertyDefRepository,
  ProfileRepository,
  ProfilePropertyRepository,
  PropertyValueType,
  ProfileScope,
} from "../index.js";
import {
  setProfilePresentation,
  SYSTEM_FIELDS_GIVEN_KEY,
} from "../repositories/profile-repository.js";
import {
  SYSTEM_STATES_GIVEN_KEY,
  neededSystemChoiceKeys,
} from "./system-needs.js";
import {
  mergeSystemDef,
  SYSTEM_CHOICES_GIVEN_KEY,
  type DefMergeWaiting,
} from "./system-def-merge.js";
import type { CreatePropertyDefInput } from "../repositories/property-def-repository.js";
import { ensureMachineWrittenPropertiesReadOnly } from "./machine-written-properties.js";
import { PROVENANCE_VALUES } from "./provenance.js";
import { LINKEDIN_CONNECTION_VALUES } from "./linkedin-reach-values.js";
import { foldPropertyKey } from "../services/did-you-mean.js";
import { APP_KIND, APP_MADE_BY, APP_TYPES } from "./app-record.js";
import { MAIL_KIND } from "./mail-record.js";
import { BUILTIN_SHAPE, BUILTIN_SHAPE_SETTINGS_KEY } from "./builtin-shape.js";
import { podSettings } from "../schema/pod-settings.js";
import type { Profile } from "../schema/profiles.js";
import type { ProfileProperty } from "../schema/profile-properties.js";
import { WORKSPACE_MEMBERSHIP_ROLE_CATEGORY } from "./facet-visibility.js";
import {
  SYSTEM_LIFECYCLES,
  ensureSystemLifecycles,
  systemLifecycleKeys,
  type EnsureSystemLifecyclesResult,
} from "./ensure-system-lifecycles.js";
import {
  ensureSystemTemporalRoles,
  type EnsureSystemTemporalRolesResult,
} from "./ensure-system-temporal-roles.js";

/**
 * How the system kinds PRESENT themselves (`ProfilePresentation`,
 * `@synap-core/types/presentation`) — declared as data so every renderer draws
 * them alike. Backfilled into `uiHints.presentation` by `ensureSystemProfiles` ONLY
 * where the row has none — a template that refines a system kind keeps its
 * refinement. Only the kinds whose family is obvious; every other system kind
 * falls to the renderer's mime/generic fallback. Values must parse under
 * `parseProfilePresentation` and name properties the kind links
 * (`SYSTEM_PROFILE_PROPERTY_LINKS`) — pinned by
 * `ensure-system-profiles-presentation.pglite.test.ts`.
 */
export const SYSTEM_PROFILE_PRESENTATIONS: Readonly<
  Record<string, Record<string, unknown>>
> = {
  bookmark: { family: "link", media: { source: { property: "url" } } },
  website: { family: "link", media: { source: { property: "url" } } },
  article: { family: "link", media: { source: { property: "url" } } },
  file: {
    family: "media",
    media: { source: { documentId: true }, kind: "auto" },
  },
  person: { family: "record" },
  company: { family: "record" },
  note: { family: "document" },
  knowledge: { family: "document" },
};

/**
 * What Knowledge is — and, as importantly, what it is NOT (the routing rule
 * taught by skills/synap/writing-titles.md). Agents read this on the profile.
 */
export const KNOWLEDGE_PROFILE_DESCRIPTION =
  "What stays true and useful in three months: a fact (how something works), " +
  "a caution (a pitfall and how to avoid it) or a convention (how we do things " +
  "here). Not knowledge: progress or status (a session outcome), a choice " +
  "(decision), an open bug or problem (issue), an idea or plan (note), steps " +
  "to follow (a skill), a fact about an outside tool or vendor (research).";

/**
 * Earlier SYSTEM-written Knowledge descriptions. Only these are rewritten to
 * the current one on an existing pod; any other text is a user's own and is
 * left untouched.
 */
const SUPERSEDED_KNOWLEDGE_DESCRIPTIONS: ReadonlyArray<string> = [
  "Validated knowledge: gotchas, lessons, decisions, references",
  "Reusable insights and cautions, with evidence and related graph entities.",
];

const SNIPPET_FOLD_LINK_REASON =
  "A fossil of the retired `devplane_prompt_snippet` kind: the conversion " +
  "(`snippet.merge.devplane-prompt-snippet-into-snippet`) repoints its links " +
  "onto `snippet`, where `snippetBody` is required and the others are second " +
  "fields beside `body`, `use` and the title. `snippet` declares none of them.";

/**
 * Profile-property links this seeder must actively REMOVE from pods that were
 * seeded by an older version of it.
 *
 * WHY THIS TABLE EXISTS: the link pass in `ensureSystemProfiles` is additive
 * only — it links every slug the seed declares and never unlinks one the seed
 * dropped. So deleting a line from `profilePropertyLinks` is a no-op on every
 * pod that already ran the older seed. The link is a fossil that outlives its
 * source, and a fossil carrying `required: true` rejects every write made under
 * the newer contract.
 *
 * Each entry is a RETIREMENT, not a deletion: the link goes, the property def
 * stays (it may be global and shared with other profiles), and stored values
 * stay in entity JSONB for migration/renderer fallback. Retiring removes the
 * schema CLAIM — the key stops being required, editable and queryable there.
 *
 * Add an entry whenever a slug is removed from a system profile's
 * `propertySlugs`. Removing the line alone does not converge existing pods.
 *
 * MATCHING IS FOLD-EQUAL, scoped to the one profile's own links (see
 * `planRetirementUnlink`): `ek_type` also retires a live `ek-type`, because the
 * approve-side reconciler slugifies a proposed key before minting a def. When
 * more than one link on the profile folds to the target, nothing is unlinked.
 */
export const RETIRED_PROFILE_PROPERTIES: ReadonlyArray<{
  profileSlug: string;
  propertySlug: string;
  reason: string;
}> = [
  {
    profileSlug: "file",
    propertySlug: "storageKey",
    reason:
      "Canonical `file` entities keep storage pointers on the `documents` row " +
      "+ `entities.documentId`, never duplicated into properties. The now-deleted " +
      "`scripts/seed-profiles.ts` linked this as REQUIRED, so pods seeded while it " +
      "existed reject every file-entity create with \"Property 'storageKey' is " +
      'required" — a live 500 on POST /api/hub/files and on every other door.',
  },
  {
    profileSlug: "knowledge",
    propertySlug: "ek_type",
    reason:
      "Legacy ek_type survives in entity JSON for migration/renderer fallback, but " +
      "removing the profile link means it is not a second editable classification. " +
      "New writes normalise it into the sole knowledgeForm.",
  },
  {
    profileSlug: "deal",
    propertySlug: "stage",
    reason:
      "A deal has ONE lifecycle, `commercialStage` (draft/proposed/negotiating/" +
      "won/lost), declared by the CRM template. The seed's `stage` " +
      "(lead/qualified/proposal/negotiation/closed-won/closed-lost) was a third " +
      "fork beside the CRM's `dealStage`; qualification belongs to the `lead` " +
      "role's `leadStage` (work model W15, 2026-10-11).",
  },
  {
    profileSlug: "decision",
    propertySlug: "status",
    reason:
      "The seed declares `decisionStatus` (proposed/accepted/superseded/rejected) " +
      "as decision's status. A `status` link on `decision` carries the TASK enum " +
      "(todo/in-progress/done/cancelled) — confirmed on the live pod — so an agent " +
      "reading the schema sees two status fields and writes the wrong one. No " +
      "current seed declares it; it is a fossil.",
  },
  {
    profileSlug: "research",
    propertySlug: "status",
    reason:
      "The seed declares `researchStatus` (ongoing/concluded/abandoned) as " +
      "research's status. A `status` link on `research` carries the TASK enum — " +
      "confirmed on the live pod — and no current seed declares it.",
  },
  // The `devplane_prompt_snippet` -> `snippet` conversion (`snippet.merge.*`)
  // repoints the old kind's property LINKS onto `snippet`, `snippetBody` as a
  // REQUIRED one. Without these entries a converted pod would reject every
  // snippet written without it. The defs stay (global, shared); only the claim goes.
  {
    profileSlug: "snippet",
    propertySlug: "snippetTitle",
    reason: SNIPPET_FOLD_LINK_REASON,
  },
  {
    profileSlug: "snippet",
    propertySlug: "snippetBody",
    reason: SNIPPET_FOLD_LINK_REASON,
  },
  {
    profileSlug: "snippet",
    propertySlug: "snippetCategory",
    reason: SNIPPET_FOLD_LINK_REASON,
  },
  {
    profileSlug: "snippet",
    propertySlug: "snippetDescription",
    reason: SNIPPET_FOLD_LINK_REASON,
  },
];

/** What the retirement pass should do for one entry on one profile. */
export type RetirementPlan =
  | { kind: "unlink"; propertyDefId: string; slug: string }
  | { kind: "none" }
  | { kind: "ambiguous"; slugs: string[] };

/**
 * PURE: decide which of ONE profile's links a retirement entry targets.
 *
 * Fold-equal (`foldPropertyKey`), never exact: a string-exact compare could not
 * see `ek-type` for the `ek_type` entry, so the fossil survived every boot.
 * The fold is safe ONLY because `links` is a single profile's link set — pod-wide
 * there are many legitimate fold collisions between different profiles' fields.
 *
 * More than one fold-equal link ⇒ `ambiguous`: the caller must unlink NOTHING.
 * Guessing which of `ek_type` / `ek-type` is the fossil would delete a live
 * schema claim half the time.
 */
export function planRetirementUnlink(
  links: ReadonlyArray<{ propertyDefId: string; slug: string | null }>,
  retiredSlug: string
): RetirementPlan {
  const target = foldPropertyKey(retiredSlug);
  const hits = links.filter(
    (l): l is { propertyDefId: string; slug: string } =>
      l.slug !== null && foldPropertyKey(l.slug) === target
  );
  if (hits.length === 0) return { kind: "none" };
  if (hits.length > 1) {
    return { kind: "ambiguous", slugs: hits.map((h) => h.slug) };
  }
  return {
    kind: "unlink",
    propertyDefId: hits[0]!.propertyDefId,
    slug: hits[0]!.slug,
  };
}

/**
 * The profile → property links this seeder DECLARES on every pod.
 *
 * Module-scoped and exported (it used to be a local inside
 * `ensureSystemProfiles`) so `diagnose`'s schema-contract section can derive
 * "links the current seed declares" from the seed itself rather than from a
 * second hand-kept list. The link pass below is ADDITIVE ONLY — a slug removed
 * from here needs a `RETIRED_PROFILE_PROPERTIES` entry to leave existing pods.
 */
export const SYSTEM_PROFILE_PROPERTY_LINKS: ReadonlyArray<{
  profileSlug: string;
  propertySlugs: Array<{
    slug: string;
    required?: boolean;
    defaultValue?: unknown;
    displayOrder: number;
    /** The built-in shape that first shipped this field (`builtin-shape.ts`). */
    since?: number;
    /** A migration the code that shipped it carried (the proof, see above). */
    provedBy?: string;
  }>;
}> = [
  // Core
  {
    profileSlug: "note",
    propertySlugs: [
      { slug: "title", required: false, displayOrder: 0 },
      { slug: "content", required: false, displayOrder: 1 },
      { slug: "tags", required: false, displayOrder: 2 },
      { slug: "provenance", required: false, displayOrder: 3 },
      { slug: "provider", required: false, displayOrder: 4 },
      // The link a note is about (a deck, an external page); not required.
      { slug: "url", required: false, displayOrder: 5 },
    ],
  },
  {
    profileSlug: "task",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      {
        slug: "status",
        required: false,
        defaultValue: "todo",
        displayOrder: 1,
      },
      { slug: "priority", required: false, displayOrder: 2 },
      { slug: "dueDate", required: false, displayOrder: 3 },
      { slug: "assignee", required: false, displayOrder: 4 },
      { slug: "projectId", required: false, displayOrder: 5 },
      { slug: "tags", required: false, displayOrder: 6 },
      { slug: "description", required: false, displayOrder: 7 },
      { slug: "provenance", required: false, displayOrder: 8 },
      { slug: "provider", required: false, displayOrder: 9 },
      // Recurring items (time plan slice 11): the rule, read by
      // `@synap-core/types/repeat`; the next item is made when one is closed
      // or past due.
      { slug: "repeat", required: false, displayOrder: 10 },
    ],
  },
  // "project" profile removed — projects are now first-class table rows
  // (see schema/projects.ts). Migration 0151 handles the cutover.
  {
    profileSlug: "event",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      { slug: "startDate", required: false, displayOrder: 1 },
      { slug: "endDate", required: false, displayOrder: 2 },
      {
        slug: "isAllDay",
        required: false,
        defaultValue: false,
        displayOrder: 3,
      },
      { slug: "location", required: false, displayOrder: 4 },
      { slug: "attendees", required: false, displayOrder: 5 },
      { slug: "calendarLink", required: false, displayOrder: 6 },
      { slug: "tags", required: false, displayOrder: 7 },
      { slug: "description", required: false, displayOrder: 8 },
      { slug: "provenance", required: false, displayOrder: 9 },
      { slug: "provider", required: false, displayOrder: 10 },
    ],
  },
  // Capture hierarchy
  {
    profileSlug: "bookmark",
    propertySlugs: [
      { slug: "title", required: false, displayOrder: 0 },
      { slug: "url", required: true, displayOrder: 1 },
      { slug: "domain", required: false, displayOrder: 2 },
      { slug: "source", required: false, displayOrder: 3 },
      { slug: "content", required: false, displayOrder: 4 },
      { slug: "tags", required: false, displayOrder: 5 },
      { slug: "description", required: false, displayOrder: 6 },
      { slug: "provenance", required: false, displayOrder: 7 },
      { slug: "provider", required: false, displayOrder: 8 },
    ],
  },
  {
    profileSlug: "website",
    propertySlugs: [
      { slug: "title", required: false, displayOrder: 0 },
      { slug: "url", required: true, displayOrder: 1 },
      { slug: "domain", required: false, displayOrder: 2 },
      { slug: "favicon", required: false, displayOrder: 3 },
      { slug: "description", required: false, displayOrder: 4 },
      { slug: "tags", required: false, displayOrder: 5 },
    ],
  },
  {
    profileSlug: "article",
    propertySlugs: [
      { slug: "title", required: false, displayOrder: 0 },
      { slug: "url", required: true, displayOrder: 1 },
      { slug: "domain", required: false, displayOrder: 2 },
      { slug: "author", required: false, displayOrder: 3 },
      { slug: "publishedAt", required: false, displayOrder: 4 },
      { slug: "readTime", required: false, displayOrder: 5 },
      { slug: "content", required: false, displayOrder: 6 },
      { slug: "tags", required: false, displayOrder: 7 },
    ],
  },
  // People hierarchy
  {
    profileSlug: "person",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      { slug: "email", required: false, displayOrder: 1 },
      { slug: "phone", required: false, displayOrder: 2 },
      { slug: "discord-handle", required: false, displayOrder: 16 },
      { slug: "aliases", required: false, displayOrder: 17 },
      { slug: "telegramHandle", required: false, displayOrder: 3 },
      { slug: "linkedinUrl", required: false, displayOrder: 4 },
      { slug: "twitterHandle", required: false, displayOrder: 5 },
      { slug: "farcasterFid", required: false, displayOrder: 6 },
      { slug: "walletAddresses", required: false, displayOrder: 7 },
      { slug: "sources", required: false, displayOrder: 8 },
      { slug: "lastInteractionAt", required: false, displayOrder: 9 },
      { slug: "interactionCount", required: false, displayOrder: 10 },
      { slug: "strengthScore", required: false, displayOrder: 11 },
      { slug: "aiSummary", required: false, displayOrder: 12 },
      { slug: "focusAreas", required: false, displayOrder: 13 },
      { slug: "tags", required: false, displayOrder: 14 },
      { slug: "description", required: false, displayOrder: 15 },
      { slug: "provenance", required: false, displayOrder: 18 },
      { slug: "provider", required: false, displayOrder: 19 },
      // Whether the pod's LinkedIn account can reach them (CRM wave 2, S4a):
      // written by the server only (machine-written, read-only).
      { slug: "linkedinConnection", required: false, displayOrder: 20 },
      { slug: "linkedinInvitedAt", required: false, displayOrder: 21 },
      // Do not contact (founder, 2026-11-09): a flag ON THE PERSON, every
      // role and space. The send door refuses any message to them, for every
      // app and agent (`api/src/services/channels/do-not-contact.ts`).
      { slug: "doNotContact", required: false, displayOrder: 22 },
      { slug: "doNotContactReason", required: false, displayOrder: 23 },
      { slug: "doNotContactSince", required: false, displayOrder: 24 },
    ],
  },
  {
    profileSlug: "contact",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      { slug: "email", required: false, displayOrder: 1 },
      { slug: "phone", required: false, displayOrder: 2 },
      { slug: "role", required: false, displayOrder: 3 },
      { slug: "companyId", required: false, displayOrder: 4 },
      { slug: "tags", required: false, displayOrder: 5 },
      { slug: "description", required: false, displayOrder: 6 },
    ],
  },
  // Organization
  {
    profileSlug: "company",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      { slug: "website", required: false, displayOrder: 1 },
      { slug: "industry", required: false, displayOrder: 2 },
      { slug: "employees", required: false, displayOrder: 3 },
      { slug: "location", required: false, displayOrder: 4 },
      { slug: "tags", required: false, displayOrder: 5 },
      { slug: "description", required: false, displayOrder: 6 },
    ],
  },
  // CRM
  {
    profileSlug: "deal",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      // No `stage`: a deal's ONE lifecycle is `commercialStage`, declared by
      // the CRM template (work model W15). Retired below.
      { slug: "value", required: false, displayOrder: 2 },
      { slug: "closeDate", required: false, displayOrder: 3 },
      { slug: "contactId", required: false, displayOrder: 4 },
      { slug: "tags", required: false, displayOrder: 5 },
      { slug: "description", required: false, displayOrder: 6 },
    ],
  },
  // File — canonical. `title` replaces the legacy `fileName`; storage
  // pointers live on the documents row + entities.documentId, never as
  // properties.
  {
    profileSlug: "file",
    propertySlugs: [
      { slug: "title", required: false, displayOrder: 0 },
      { slug: "mimeType", required: false, displayOrder: 1 },
      { slug: "fileSize", required: false, displayOrder: 2 },
      { slug: "tags", required: false, displayOrder: 3 },
      // Outside media held by the pod (hold-external-media.ts): optional,
      // written only on files that came from a URL. camelCase, like the
      // kind's own properties above.
      { slug: "sourceUrl", required: false, displayOrder: 4 },
      { slug: "sourceVerb", required: false, displayOrder: 5 },
      { slug: "sourceProvider", required: false, displayOrder: 6 },
      { slug: "mediaRole", required: false, displayOrder: 7 },
    ],
  },
  // 'capture' property assignment removed — the profile itself is gone.
  // The AI capture pipeline writes to `bookmark`/`article`/`note`/etc.
  // Anchor — pinned conversation moment
  {
    profileSlug: "anchor",
    propertySlugs: [
      { slug: "title", required: false, displayOrder: 0 },
      { slug: "channelId", required: true, displayOrder: 1 },
      { slug: "messageId", required: true, displayOrder: 2 },
      { slug: "messageRole", required: false, displayOrder: 3 },
      { slug: "threadTitle", required: false, displayOrder: 4 },
      { slug: "content", required: false, displayOrder: 5 },
      { slug: "tags", required: false, displayOrder: 6 },
    ],
  },
  // Signal Item — external content from signal feeds
  {
    profileSlug: "signal_item",
    propertySlugs: [
      { slug: "title", required: false, displayOrder: 0 },
      { slug: "url", required: true, displayOrder: 1 },
      { slug: "domain", required: false, displayOrder: 2 },
      { slug: "sourcePlatform", required: true, displayOrder: 3 },
      { slug: "sourceRoute", required: true, displayOrder: 4 },
      { slug: "authorUsername", required: false, displayOrder: 5 },
      { slug: "authorDisplayName", required: false, displayOrder: 6 },
      { slug: "authorUrl", required: false, displayOrder: 7 },
      { slug: "publishedAt", required: true, displayOrder: 8 },
      { slug: "fetchedAt", required: false, displayOrder: 9 },
      { slug: "aiSummary", required: false, displayOrder: 10 },
      {
        slug: "topics",
        required: true,
        defaultValue: [],
        displayOrder: 11,
      },
      {
        slug: "relevanceScore",
        required: false,
        defaultValue: 0.5,
        displayOrder: 12,
      },
      { slug: "sentiment", required: false, displayOrder: 13 },
      { slug: "importance", required: false, displayOrder: 14 },
      { slug: "rawData", required: false, displayOrder: 15 },
      {
        slug: "capturedFromFeed",
        required: false,
        defaultValue: false,
        displayOrder: 16,
      },
      { slug: "captureMethod", required: false, displayOrder: 17 },
      {
        slug: "autoLinkedEntities",
        required: false,
        defaultValue: [],
        displayOrder: 18,
      },
      {
        slug: "viewCount",
        required: false,
        defaultValue: 0,
        displayOrder: 19,
      },
      {
        slug: "captureCount",
        required: false,
        defaultValue: 0,
        displayOrder: 20,
      },
      { slug: "tags", required: false, displayOrder: 21 },
      { slug: "description", required: false, displayOrder: 22 },
    ],
  },
  // Decision — the full structured-decision record.
  {
    profileSlug: "decision",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      { slug: "summary", required: false, displayOrder: 1 },
      {
        slug: "decisionStatus",
        required: false,
        defaultValue: "accepted",
        displayOrder: 2,
      },
      { slug: "decidedAt", required: false, displayOrder: 3 },
      { slug: "rationale", required: false, displayOrder: 4 },
      { slug: "alternatives", required: false, displayOrder: 5 },
      { slug: "projectId", required: false, displayOrder: 6 },
      { slug: "supersededBy", required: false, displayOrder: 7 },
      { slug: "tags", required: false, displayOrder: 8 },
      { slug: "description", required: false, displayOrder: 9 },
      // The decision MESH — "the AI recommended X, the person chose Y", kept
      // structured so agents can learn from it (api `services/decisions/`).
      // Filed by the answer door for every answered confirm/choose ask; read
      // by the decision-ask reactor to pose a `proposed` decision as an ask.
      { slug: "decisionOptions", required: false, displayOrder: 10 },
      { slug: "chosenOption", required: false, displayOrder: 11 },
      { slug: "recommendedOption", required: false, displayOrder: 12 },
      { slug: "followedRecommendation", required: false, displayOrder: 13 },
      { slug: "sourceSessionId", required: false, displayOrder: 14 },
      { slug: "askedByAgent", required: false, displayOrder: 15 },
      // Where the answer came from when an agent RELAYED it from a chat
      // (api `decision-from-answer.ts`): absent on a tap.
      { slug: "answeredVia", required: false, displayOrder: 16 },
      { slug: "relayedBy", required: false, displayOrder: 17 },
      { slug: "relayQuote", required: false, displayOrder: 18 },
      // The timeout arm (P5): by `answerBy`, the default the PERSON set
      // applies (api `decision-timeout.ts`); one an agent set only reminds.
      { slug: "answerBy", required: false, displayOrder: 19 },
      { slug: "defaultOption", required: false, displayOrder: 20 },
      // What a decision recorded from the person's answer came from
      // (api `cited-answer.ts`).
      {
        slug: "answerMessageId",
        required: false,
        displayOrder: 21,
        since: 1,
        provedBy: "0571_session_evaluations_criterion.sql",
      },
      {
        slug: "answerQuote",
        required: false,
        displayOrder: 22,
        since: 1,
        provedBy: "0571_session_evaluations_criterion.sql",
      },
      // What carries it out (api `decision-realised.ts`): once seen, the row
      // asks the person to accept it.
      // No migration came with it: a pod without a record of its fields cannot prove it
      // never had it, so it stays away there (added by hand on a pod that wants it).
      { slug: "realisedBy", required: false, displayOrder: 23, since: 1 },
    ],
  },
  // Question — what the user is investigating.
  {
    profileSlug: "question",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      {
        slug: "questionStatus",
        required: false,
        defaultValue: "open",
        displayOrder: 1,
      },
      { slug: "askedAt", required: false, displayOrder: 2 },
      { slug: "projectId", required: false, displayOrder: 3 },
      { slug: "answeredByDecisionId", required: false, displayOrder: 4 },
      { slug: "tags", required: false, displayOrder: 5 },
      // description = why this question matters, constraints
      { slug: "description", required: false, displayOrder: 6 },
    ],
  },
  // Research — investigation artifact with sources + findings + confidence.
  {
    profileSlug: "research",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      {
        slug: "researchStatus",
        required: false,
        defaultValue: "ongoing",
        displayOrder: 1,
      },
      { slug: "questionId", required: false, displayOrder: 2 },
      { slug: "projectId", required: false, displayOrder: 3 },
      { slug: "conclusion", required: false, displayOrder: 4 },
      { slug: "researchConfidence", required: false, displayOrder: 5 },
      { slug: "tags", required: false, displayOrder: 6 },
      // description = method, scope, any context that doesn't fit conclusion
      { slug: "description", required: false, displayOrder: 7 },
      { slug: "provenance", required: false, displayOrder: 8 },
      { slug: "provider", required: false, displayOrder: 9 },
    ],
  },
  // Report — the header of a generated narrative. Body = linked document.
  {
    profileSlug: "report",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      { slug: "reportPeriod", required: false, displayOrder: 1 },
      { slug: "generatedAt", required: false, displayOrder: 2 },
      {
        slug: "reportStatus",
        required: false,
        defaultValue: "ready",
        displayOrder: 3,
      },
      { slug: "summary", required: false, displayOrder: 4 },
      { slug: "reportSources", required: false, displayOrder: 5 },
      { slug: "tags", required: false, displayOrder: 6 },
    ],
  },
  // Knowledge — one required canonical form, the required claim, and compact
  // metadata. Historic entities receive a form/claim only when their payload
  // passes a write/import/capture door (knowledge-contract.ts); the one data
  // rewrite is migration 0326 (`insight` → `fact`).
  {
    profileSlug: "knowledge",
    propertySlugs: [
      {
        slug: "knowledgeForm",
        required: true,
        displayOrder: 0,
      },
      { slug: "ek_claim", required: true, displayOrder: 1 },
      { slug: "ek_why", required: false, displayOrder: 2 },
      { slug: "ek_evidence", required: false, displayOrder: 3 },
      { slug: "ek_tags", required: false, displayOrder: 4 },
      { slug: "verifiedAt", required: false, displayOrder: 5 },
      // Linked to a Knowledge-scoped def that targets `knowledge` (see the
      // contract reconcile below), never decision's global `supersededBy`.
      { slug: "supersededBy", required: false, displayOrder: 6 },
    ],
  },
  // Issue — an open bug or problem. The routing rule every agent is taught
  // (skills/synap/writing-titles.md: "an open bug or problem → issue") is
  // pod-agnostic, so the kind is seeded on every pod. Its ONE lifecycle is
  // `issueStatus`, declared in ensure-system-lifecycles.ts.
  {
    profileSlug: "issue",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      {
        slug: "issueStatus",
        required: false,
        defaultValue: "open",
        displayOrder: 1,
      },
      { slug: "projectId", required: false, displayOrder: 2 },
      { slug: "tags", required: false, displayOrder: 3 },
      // description = what happens, where, and how to reproduce it
      { slug: "description", required: false, displayOrder: 4 },
    ],
  },
  // Snippet — stored text with {variables} that a person or an AI keeps and
  // renders (plan d8743d2d). Seeded on every pod: pod-wide, default-present.
  // Its ONE lifecycle is `snippetStatus`, declared in ensure-system-lifecycles.ts
  // (`current` is a person's call: only a person makes a snippet current).
  {
    profileSlug: "snippet",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      {
        slug: "snippetStatus",
        required: false,
        defaultValue: "draft",
        displayOrder: 1,
      },
      { slug: "body", required: false, displayOrder: 2 },
      { slug: "variables", required: false, displayOrder: 3 },
      {
        slug: "use",
        required: false,
        defaultValue: "other",
        displayOrder: 4,
      },
      { slug: "channel", required: false, displayOrder: 5 },
    ],
  },
  // App — an app made ON the pod: a site, a private app, a landing page
  // (design 490b7334, Lane D1b). Seeded on every pod: pod-wide, default-present.
  // Its ONE lifecycle is `appStatus`, declared in ensure-system-lifecycles.ts
  // (`live` and `retired` are a person's call). The space it belongs to is the
  // entity's own home, never a property. Its other fields are its own defs
  // (appOwnDefs): `address`, `reads` and `repo` are generic slugs.
  {
    profileSlug: "app",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0 },
      {
        slug: "appStatus",
        required: false,
        defaultValue: "draft",
        displayOrder: 1,
      },
      { slug: "appType", required: false, displayOrder: 2 },
      { slug: "address", required: false, displayOrder: 3 },
      { slug: "reads", required: false, displayOrder: 4 },
      { slug: "madeBy", required: false, displayOrder: 5 },
      { slug: "sourcePlaybookId", required: false, displayOrder: 6 },
      { slug: "siteId", required: false, displayOrder: 7 },
      { slug: "repo", required: false, displayOrder: 8 },
    ],
  },
  // Mail: one record per message (L2, design ef365da9 D3), written by the
  // connection sync's one door (`landSyncEntity`) from the thread shape
  // writer. Pod-wide like the channel it came through. Every field but `title` (the subject) is its own profile-scoped
  // def (mailOwnDefs): `from`, `to` and `provider` are generic slugs.
  {
    profileSlug: "mail",
    propertySlugs: [
      { slug: "title", required: true, displayOrder: 0, since: 1 },
      { slug: "from", required: false, displayOrder: 1, since: 1 },
      { slug: "fromName", required: false, displayOrder: 2, since: 1 },
      { slug: "to", required: false, displayOrder: 3, since: 1 },
      { slug: "cc", required: false, displayOrder: 4, since: 1 },
      { slug: "sentAt", required: false, displayOrder: 5, since: 1 },
      { slug: "body", required: false, displayOrder: 6, since: 1 },
      { slug: "threadId", required: false, displayOrder: 7, since: 1 },
      { slug: "externalId", required: false, displayOrder: 8, since: 1 },
      { slug: "provider", required: false, displayOrder: 9, since: 1 },
      { slug: "direction", required: false, displayOrder: 10, since: 1 },
    ],
  },
  // User Observation — uo_* properties
  {
    profileSlug: "user_observation",
    propertySlugs: [
      { slug: "uo_observation", required: true, displayOrder: 0 },
      { slug: "uo_category", required: true, displayOrder: 1 },
      { slug: "uo_confidence", required: false, displayOrder: 2 },
      { slug: "uo_validated", required: false, displayOrder: 3 },
    ],
  },
  // Tool Request — tr_* properties. ONE deduped demand record per tool name
  // (the natural key is `tr_normalized_key`; `recordToolDemand` is the door).
  {
    profileSlug: "tool_request",
    propertySlugs: [
      { slug: "tr_normalized_key", required: true, displayOrder: 0 },
      { slug: "tr_status", required: true, displayOrder: 1 },
      { slug: "tr_sources", required: false, displayOrder: 2 },
    ],
  },
];

/**
 * The fields Synap's own code needs on a built-in type, declared ONCE here:
 * `title` everywhere, `url` on the three link kinds, the status field of each
 * lifecycle (`SYSTEM_LIFECYCLES`), and a field the seed marks `required`. A
 * start puts these back when missing; the normal door refuses to delete one
 * (the person may rename its label or leave it off their views). Every other
 * field a person removed stays removed.
 */
export function neededSystemFields(profileSlug: string): Set<string> {
  const out = new Set<string>(["title"]);
  if (["bookmark", "website", "article"].includes(profileSlug)) out.add("url");
  for (const l of SYSTEM_LIFECYCLES)
    if (l.profileSlug === profileSlug) out.add(l.propertySlug);
  for (const link of SYSTEM_PROFILE_PROPERTY_LINKS)
    if (link.profileSlug === profileSlug)
      for (const p of link.propertySlugs) if (p.required) out.add(p.slug);
  return out;
}

export interface EnsureSystemProfilesResult {
  /**
   * Changes to an existing link's `required`, default or order that Synap's
   * seed declares and the pod's link does not hold: they wait (logged, never
   * applied and never recorded as done).
   */
  linksWaiting?: Array<{
    profileSlug: string;
    field: string;
    parts: string[];
  }>;
  /**
   * Choices Synap declares on a built-in field that the pod's list does not
   * hold, and display hints where the pod's differs: they wait (logged).
   */
  defsWaiting?: Array<{ field: string } & DefMergeWaiting>;
  /** A kind whose entity scope differs from Synap's: the pod's stays (logged). */
  scopeWaiting?: Array<{ profileSlug: string; pod: string; synap: string }>;
  /**
   * Fields newer than v1.2.13 that a pod lacks and nothing proves it never had:
   * they stay away (named once, at the start that judges them).
   */
  fieldsUnproven?: Array<{ profileSlug: string; field: string }>;
  /** Fossil links a start took away again (Synap's retirement table). */
  retiredAgain?: Array<{ profileSlug: string; propertySlug: string }>;
  /**
   * A built-in type Synap now ships as a role that this pod holds as a kind a
   * person changed (`edited`) or something uses (`in-use`): it stays (logged).
   */
  keptAsKind?: Array<{ profileSlug: string; why: "edited" | "in-use" }>;
  /** The core kinds' lifecycle declarations (`ensure-system-lifecycles.ts`). */
  lifecycles?: EnsureSystemLifecyclesResult | { error: string };
  /** When the core kinds' records happen (`ensure-system-temporal-roles.ts`). */
  temporalRoles?: EnsureSystemTemporalRolesResult | { error: string };
  status: "created" | "exists" | "error";
  message: string;
  profilesCreated: number;
  propertiesCreated: number;
  linksCreated: number;
  error?: string;
  /**
   * Retirement entries the pass REFUSED because more than one link on the
   * profile folds to the retired slug. Nothing was unlinked for these.
   */
  retirementsRefused?: Array<{
    profileSlug: string;
    propertySlug: string;
    foldedSlugs: string[];
  }>;
}

/** The slice of a pino-style logger the boot reporter needs. */
export interface SystemProfilesBootLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/**
 * Log an `ensureSystemProfiles` result HONESTLY.
 *
 * The seeder catches its own failure into `{ status: "error" }` — it does not
 * throw — so a caller's `catch` never sees it. Every boot call site used to log
 * that result at INFO under "reconciled"/"seeded", which printed a failed
 * reconcile as a successful one. This is the ONE place a result becomes a log
 * line; `__tripwires__/ensure-system-profiles-boot-honesty.test.ts` holds every
 * call site to it.
 */
export function reportEnsureSystemProfilesResult(
  logger: SystemProfilesBootLogger,
  result: EnsureSystemProfilesResult,
  messages: { ok: string; failed: string }
): void {
  if (result.status === "error") {
    logger.error({ ...result, err: result.error }, messages.failed);
    return;
  }
  logger.info({ ...result }, messages.ok);
  const waiting =
    result.lifecycles && "waiting" in result.lifecycles
      ? result.lifecycles.waiting
      : [];
  // Said only when the set of differences changes (the lifecycle step names
  // them once, then keeps what it named). The other standing differences
  // (links, hints, scope, retired fields) are in the result the line above
  // logs, not warned at every start.
  if (waiting.length > 0)
    logger.warn(
      { waiting },
      "Synap declares states a built-in type's list does not hold, or parts that differ: they stay as they are (nothing was added, nothing is recorded as done)"
    );
  // Said once: the start that judges them records the kind as judged, so the
  // next start does not reach them again.
  if (result.fieldsUnproven && result.fieldsUnproven.length > 0)
    logger.warn(
      { fieldsUnproven: result.fieldsUnproven },
      "Fields newer than v1.2.13 are missing on this pod and nothing proves it never had them: they stay away (add them by hand where wanted)"
    );
  if (result.retirementsRefused && result.retirementsRefused.length > 0) {
    logger.warn(
      { retirementsRefused: result.retirementsRefused },
      "System profile retirement refused: more than one link folds to a retired slug — nothing unlinked"
    );
  }
}

/**
 * Canonical slug set of every profile this seeder creates on every pod.
 *
 * SINGLE SOURCE OF TRUTH for pod-side referential validation: the template
 * cross-reference checks in `create-workspace-from-definition.ts`
 * (`collectCrossRefErrors` + the preflight resolver) treat these as
 * always-present, so a template may reference `company`/`person`/`task`/… in a
 * view scope, suggested entity, or entityLink WITHOUT re-declaring them — exactly
 * what the PUBLISH-time `SYSTEM_PROFILES` allow-list in
 * `@synap-core/workspace-templates` already permits. Without this the two doors
 * disagree: such templates PUBLISH but fail to APPLY (422).
 *
 * This MUST stay in lockstep with the `profiles` array built inside
 * `ensureSystemProfiles()` below. That function runs a coherence guard on every
 * pod startup and returns an error result if the two diverge — so adding a
 * profile to the seeder without listing it here fails loudly at boot instead of
 * silently re-breaking template apply.
 */
export const SYSTEM_PROFILE_SLUGS: ReadonlySet<string> = new Set([
  // Core capture hierarchy
  "note",
  "task",
  "event",
  "bookmark",
  "website",
  "article",
  // People / orgs / CRM
  "person",
  "contact",
  "company",
  "deal",
  // Files + programmatic kinds
  "file",
  "anchor",
  "signal_item",
  // Knowledge-work flow
  "decision",
  "question",
  "research",
  "knowledge",
  "issue",
  "snippet",
  "app",
  "mail",
  "report",
  "user_observation",
  // Demand signal — a tool the user uses that Synap cannot connect yet
  "tool_request",
]);

/** What the pod says about the built-in shape (see `builtin-shape.ts`). */
export interface BuiltinShapeRead {
  /** False when the read failed: no field is judged by shape, none is recorded. */
  known: boolean;
  /** The highest shape a good start stored, or null (every pod before this). */
  stored: number | null;
  /** Migrations of `SHAPE_PROOF_MIGRATIONS` this pod had not applied before. */
  proofBefore: ReadonlySet<string>;
}

/**
 * A field of a kind with no record of what it was given: is it NEW to this pod?
 * A stored shape answers it (newer than the last good start: it arrives, never
 * lowered, so a downgrade and an upgrade again refill nothing). With none, only
 * the migration proof does; otherwise it is not proven and stays away.
 */
function newToThePod(
  prop: { since?: number; provedBy?: string },
  shape: BuiltinShapeRead
): boolean {
  if (prop.since === undefined) return false;
  if (shape.stored !== null) return prop.since > shape.stored;
  return prop.provedBy !== undefined && shape.proofBefore.has(prop.provedBy);
}

async function readBuiltinShape(db: any): Promise<BuiltinShapeRead> {
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  const raw = (row?.settings as Record<string, unknown> | undefined)?.[
    BUILTIN_SHAPE_SETTINGS_KEY
  ] as { ordinal?: unknown; proofBefore?: unknown } | undefined;
  return {
    known: true,
    stored: typeof raw?.ordinal === "number" ? raw.ordinal : null,
    proofBefore: new Set(
      Array.isArray(raw?.proofBefore)
        ? raw.proofBefore.filter((x): x is string => typeof x === "string")
        : []
    ),
  };
}

/**
 * Store the shape a good start ran: the highest ever, never lowered. One atomic
 * statement that merges only this key, so a sibling setting is never clobbered
 * and two starts at once end on the higher number.
 */
async function storeBuiltinShape(db: any, ordinal: number): Promise<void> {
  const row = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  if (row.length === 0) {
    await db
      .insert(podSettings)
      .values({ settings: { [BUILTIN_SHAPE_SETTINGS_KEY]: { ordinal } } });
    return;
  }
  await db
    .update(podSettings)
    .set({
      settings: drizzleSql`jsonb_set(
        coalesce(${podSettings.settings}, '{}'::jsonb),
        '{${drizzleSql.raw(BUILTIN_SHAPE_SETTINGS_KEY)}}',
        coalesce(${podSettings.settings} -> '${drizzleSql.raw(BUILTIN_SHAPE_SETTINGS_KEY)}', '{}'::jsonb)
          || jsonb_build_object('ordinal', GREATEST(
               coalesce((${podSettings.settings} -> '${drizzleSql.raw(BUILTIN_SHAPE_SETTINGS_KEY)}' ->> 'ordinal')::int, -1),
               ${ordinal}::int)),
        true
      )`,
      updatedAt: new Date(),
    })
    .where(eq(podSettings.id, row[0].id));
}

/**
 * Link the fields Synap declares on built-in types, as a start does it, for
 * the core pass and the DevPlane pass alike. A start puts back only what
 * Synap needs and brings in only what is NEW to the pod: a field a person took
 * off stays off, and a difference we cannot prove is theirs or ours is left as
 * it is. What the pod has been given is recorded on the profile
 * (`systemFieldsGiven`): a declared field that is neither linked nor on that
 * record is new and arrives; one on the record that is not linked was removed
 * and stays removed; a pod with no record yet cannot tell, so a missing field
 * waits, unless Synap needs it (`neededSystemFields`). Every declared field is
 * recorded as judged, written as the start goes, so a start that fails midway
 * resumes. An existing link is never rewritten; a difference in its
 * `required`, default or order waits and is reported.
 */
async function linkDeclaredFields(input: {
  profileRepo: ProfileRepository;
  profilePropertyRepo: ProfilePropertyRepository;
  links: ReadonlyArray<{
    profileSlug: string;
    propertySlugs: Array<{
      slug: string;
      required?: boolean;
      defaultValue?: unknown;
      displayOrder: number;
      since?: number;
      provedBy?: string;
    }>;
  }>;
  createdProfiles: ReadonlyMap<string, string>;
  newProfileSlugs: ReadonlySet<string>;
  resolveDefId: (profileSlug: string, propSlug: string) => string | undefined;
  shape: BuiltinShapeRead;
}): Promise<{
  linksCreated: number;
  linksWaiting: NonNullable<EnsureSystemProfilesResult["linksWaiting"]>;
  fieldsUnproven: NonNullable<EnsureSystemProfilesResult["fieldsUnproven"]>;
}> {
  const { profileRepo, profilePropertyRepo, createdProfiles } = input;
  let linksCreated = 0;
  const linksWaiting: NonNullable<EnsureSystemProfilesResult["linksWaiting"]> =
    [];
  const fieldsUnproven: NonNullable<
    EnsureSystemProfilesResult["fieldsUnproven"]
  > = [];
  const before = new Map<string, Set<string> | null>();
  const given = new Map<string, Set<string>>();
  for (const link of input.links) {
    if (before.has(link.profileSlug)) continue;
    if (!createdProfiles.has(link.profileSlug)) continue;
    const hints = ((await profileRepo.getBySlug(link.profileSlug))?.uiHints ??
      {}) as Record<string, unknown>;
    const raw = hints[SYSTEM_FIELDS_GIVEN_KEY];
    before.set(
      link.profileSlug,
      Array.isArray(raw)
        ? new Set(raw.filter((x): x is string => typeof x === "string"))
        : null
    );
    given.set(link.profileSlug, new Set());
  }
  const record = async (profileSlug: string) => {
    const stamp = before.get(profileSlug) ?? null;
    const next = new Set([...(stamp ?? []), ...given.get(profileSlug)!]);
    const stored = ((await profileRepo.getBySlug(profileSlug))?.uiHints ??
      {}) as Record<string, unknown>;
    const raw = stored[SYSTEM_FIELDS_GIVEN_KEY];
    const have = new Set(
      Array.isArray(raw)
        ? raw.filter((x): x is string => typeof x === "string")
        : []
    );
    if (next.size === have.size && [...next].every((x) => have.has(x))) return;
    await profileRepo.update(createdProfiles.get(profileSlug)!, {
      uiHints: { ...stored, [SYSTEM_FIELDS_GIVEN_KEY]: [...next].sort() },
    });
  };

  for (const link of input.links) {
    const profileId = createdProfiles.get(link.profileSlug);
    if (!profileId) continue;
    const isNew = input.newProfileSlugs.has(link.profileSlug);
    const stamp = before.get(link.profileSlug) ?? null;
    const done = given.get(link.profileSlug)!;
    const linkedBy = new Map(
      (await profilePropertyRepo.getByProfile(profileId)).map((l) => [
        l.propertyDefId,
        l,
      ])
    );
    const needed = neededSystemFields(link.profileSlug);
    let undecided = false;

    for (const prop of link.propertySlugs) {
      const propertyDefId = input.resolveDefId(link.profileSlug, prop.slug);
      if (!propertyDefId) continue;
      done.add(prop.slug);
      const have = linkedBy.get(propertyDefId);
      if (have) {
        const parts: string[] = [];
        if (have.required !== (prop.required || false)) parts.push("required");
        if (
          JSON.stringify(have.defaultValue ?? null) !==
          JSON.stringify(prop.defaultValue ?? null)
        )
          parts.push("default");
        if (have.displayOrder !== prop.displayOrder) parts.push("order");
        if (parts.length > 0)
          linksWaiting.push({
            profileSlug: link.profileSlug,
            field: prop.slug,
            parts,
          });
        continue;
      }
      // The shape could not be read: this field is neither brought in nor
      // judged, and the kind is not recorded as judged (below), so the next
      // start judges it.
      if (
        stamp === null &&
        prop.since !== undefined &&
        !input.shape.known &&
        !isNew &&
        !needed.has(prop.slug)
      ) {
        undecided = true;
        continue;
      }
      const arrives =
        isNew ||
        needed.has(prop.slug) ||
        (stamp !== null && !stamp.has(prop.slug)) ||
        (stamp === null && newToThePod(prop, input.shape));
      if (!arrives) {
        if (stamp === null && prop.since !== undefined)
          fieldsUnproven.push({
            profileSlug: link.profileSlug,
            field: prop.slug,
          });
        continue;
      }
      await profilePropertyRepo.link({
        profileId,
        propertyDefId,
        required: prop.required || false,
        defaultValue: prop.defaultValue,
        displayOrder: prop.displayOrder,
      });
      linksCreated++;
    }
    if (!undecided) await record(link.profileSlug);
  }
  return { linksCreated, linksWaiting, fieldsUnproven };
}

/**
 * A field created at a start carries the record of the choices it was given
 * (`systemChoicesGiven`), so a later start can tell a choice Synap adds from
 * one a person removed.
 */
function withChoicesRecord<
  D extends { constraints?: unknown; uiHints?: unknown },
>(def: D): D {
  const enumKeys = (def.constraints as { enum?: unknown } | undefined)?.enum;
  if (!Array.isArray(enumKeys)) return def;
  return {
    ...def,
    uiHints: {
      ...((def.uiHints ?? {}) as Record<string, unknown>),
      [SYSTEM_CHOICES_GIVEN_KEY]: enumKeys
        .filter((x): x is string => typeof x === "string")
        .sort(),
    },
  };
}

/**
 * A built-in lifecycle field is created WITH an empty record of the states
 * given (`systemStatesGiven: {}`), in the same insert: created by this
 * software is always recognisable (an old pod's field has no record at all),
 * even when a start stops before the lifecycle step. The lifecycle step gives
 * it the whole shipped list and fills the record.
 */
function withStatesRecord<D extends { slug: string; uiHints?: unknown }>(
  def: D
): D {
  if (!SYSTEM_LIFECYCLES.some((d) => d.propertySlug === def.slug)) return def;
  return {
    ...def,
    uiHints: {
      ...((def.uiHints ?? {}) as Record<string, unknown>),
      [SYSTEM_STATES_GIVEN_KEY]: {},
    },
  };
}

/**
 * Is this pod-wide kind exactly what the seed wrote? Its name, look, reach,
 * parent and fields are the shipped ones, and nothing else was set on it.
 */
function isKindAsSeeded(input: {
  row: Profile;
  links: ReadonlyArray<ProfileProperty>;
  displayName: string;
  uiHints: Record<string, unknown>;
  parentProfileId: string | null | undefined;
  fields: ReadonlyArray<{
    slug: string;
    required?: boolean;
    displayOrder: number;
  }>;
  defIdOf: (slug: string) => string | undefined;
}): boolean {
  const { row, links, fields } = input;
  const { [SYSTEM_FIELDS_GIVEN_KEY]: _given, ...look } = (row.uiHints ??
    {}) as Record<string, unknown>;
  const nothingIn = (v: unknown) =>
    v === null || v === undefined || Object.keys(v as object).length === 0;
  return (
    row.scope === ProfileScope.SYSTEM &&
    row.entityScope === "pod" &&
    row.lifecycle === "active" &&
    // The create door gives a kind its slug when the seed names none.
    row.semanticSlug === row.slug &&
    row.displayName === input.displayName &&
    row.parentProfileId === (input.parentProfileId ?? null) &&
    JSON.stringify(sortKeys(look)) ===
      JSON.stringify(sortKeys(input.uiHints)) &&
    [
      row.defaultValues,
      row.defaultRenderers,
      row.defaultListRenderer,
      row.defaultDetailRenderer,
      row.defaultDashboardRenderer,
      row.aiPosture,
      row.plural,
      row.synonyms,
      row.applicableKinds,
      row.roleCategory,
      row.ownerKind,
    ].every(nothingIn) &&
    links.length === fields.length &&
    fields.every((f) => {
      const link = links.find((l) => l.propertyDefId === input.defIdOf(f.slug));
      return (
        link !== undefined &&
        link.required === (f.required ?? false) &&
        link.displayOrder === f.displayOrder &&
        link.defaultValue === null &&
        !link.isLifecycle &&
        link.temporalRole === null &&
        link.semanticRole === null
      );
    })
  );
}

/** Key-order-free JSON for comparing a stored (jsonb) value with the seed's. */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([x], [y]) => x.localeCompare(y))
        .map(([k, val]) => [k, sortKeys(val)])
    );
  }
  return v;
}

/**
 * The snippet kind's four fields (plan d8743d2d). Generic slugs (`body`, `use`,
 * `channel`, `variables`), so they are NEVER the shared global defs: a global def
 * of that slug may already exist from a template with another type or enum, and
 * the create-only seed would adopt it. `ensureSystemProfiles` gives `snippet` its
 * OWN profile-scoped defs (the Knowledge `supersededBy` path) and converges them
 * on every pass.
 */
// A function, not a module constant: it reads `PropertyValueType` from the
// barrel, which is still undefined at import time under a test that mocks
// `../index.js` (8 suites failed to load on that).
function snippetOwnDefs() {
  return [
    {
      slug: "body",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 20000 },
      uiHints: {
        label: "Text",
        inputType: "textarea",
        helpText:
          "The text, in markdown. A {name} is filled from the variables below when the snippet is rendered.",
      },
    },
    {
      slug: "variables",
      valueType: PropertyValueType.ARRAY,
      constraints: {},
      uiHints: {
        label: "Variables",
        inputType: "json",
        helpText:
          'What {name} stands for — {name, type: text | number | entity | choice | boolean, required?, default?, from?: "subject.<field>"}.',
      },
    },
    {
      slug: "use",
      valueType: PropertyValueType.STRING,
      constraints: { enum: ["email", "message", "prompt", "reply", "other"] },
      uiHints: { label: "Use", inputType: "select" },
    },
    {
      slug: "channel",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 200 },
      uiHints: {
        label: "Channel",
        inputType: "text",
        helpText: "Where it is sent or pasted, e.g. LinkedIn, else email.",
      },
    },
  ] as const;
}

/**
 * The app kind's own fields (design 490b7334). `address`, `reads` and `repo`
 * are generic slugs a template may already hold as global defs with another
 * type, so, as for snippet, every field but `title` and the lifecycle is a
 * profile-scoped def converged on every pass. Values from `app-record.ts`.
 */
function appOwnDefs() {
  return [
    {
      slug: "appType",
      valueType: PropertyValueType.STRING,
      constraints: { enum: [...APP_TYPES] },
      uiHints: { label: "Type", inputType: "select" },
    },
    {
      slug: "address",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 2000 },
      uiHints: {
        label: "Address",
        inputType: "url",
        helpText:
          "Where the app is reached. Empty while a private app is a draft.",
      },
    },
    {
      slug: "reads",
      valueType: PropertyValueType.ARRAY,
      constraints: {},
      uiHints: {
        label: "Reads",
        inputType: "json",
        helpText:
          'The kinds it reads: {kind, scope: "space" | "pod"}. Kinds, never records.',
      },
    },
    {
      slug: "madeBy",
      valueType: PropertyValueType.STRING,
      constraints: { enum: [...APP_MADE_BY] },
      uiHints: { label: "Made by", inputType: "select" },
    },
    {
      slug: "sourcePlaybookId",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 64 },
      uiHints: {
        label: "Made from playbook",
        inputType: "text",
        helpText: "The playbook whose UI this app is.",
      },
    },
    {
      slug: "siteId",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 64 },
      uiHints: {
        label: "Site",
        inputType: "text",
        helpText: "The published site row, when the app is a showcase site.",
      },
    },
    {
      slug: "repo",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 2000 },
      uiHints: { label: "Code", inputType: "url" },
    },
  ] as const;
}

/**
 * The mail kind's own fields: profile-scoped defs, converged on every pass
 * (`from`, `to`, `provider` are generic slugs a template may hold globally
 * with another type). Machine-written, so read-only.
 */
function mailOwnDefs() {
  const text = (slug: string, label: string, maxLength = 2000) => ({
    slug,
    valueType: PropertyValueType.STRING,
    constraints: { maxLength },
    uiHints: { label, inputType: "text" as const, readOnly: true },
  });
  return [
    text("from", "From"),
    text("fromName", "From (name)"),
    {
      slug: "to",
      valueType: PropertyValueType.ARRAY,
      constraints: {},
      uiHints: { label: "To", inputType: "tags", readOnly: true },
    },
    {
      slug: "cc",
      valueType: PropertyValueType.ARRAY,
      constraints: {},
      uiHints: { label: "Cc", inputType: "tags", readOnly: true },
    },
    {
      slug: "sentAt",
      valueType: PropertyValueType.DATE,
      constraints: {},
      uiHints: { label: "Sent", inputType: "datetime-local", readOnly: true },
    },
    text("body", "Text", 200_000),
    text("threadId", "Conversation"),
    text("externalId", "Message id"),
    text("provider", "Received through"),
    text("direction", "Direction", 16),
  ] as const;
}

/** The system kinds whose fields are their own profile-scoped defs. */
function profileOwnDefs() {
  return [
    { profileSlug: "snippet", defs: snippetOwnDefs() },
    { profileSlug: APP_KIND, defs: appOwnDefs() },
    { profileSlug: MAIL_KIND, defs: mailOwnDefs() },
  ] as const;
}

/**
 * Ensure system profiles and property definitions exist
 *
 * @returns Result with status and counts
 */
export async function ensureSystemProfiles(): Promise<EnsureSystemProfilesResult> {
  const db = await getDb();
  const propertyDefRepo = new PropertyDefRepository(db);
  const profileRepo = new ProfileRepository(db);
  const profilePropertyRepo = new ProfilePropertyRepository(db);

  let profilesCreated = 0;
  let propertiesCreated = 0;
  let linksCreated = 0;
  // What the pod says about the built-in shape. A failed read stays "not
  // known": no field is judged by shape and no kind is recorded as judged, so
  // the next start judges them; it is never turned into "the pod stored nothing".
  let shape: BuiltinShapeRead = {
    known: false,
    stored: null,
    proofBefore: new Set(),
  };
  const defsWaiting: NonNullable<EnsureSystemProfilesResult["defsWaiting"]> =
    [];
  const scopeWaiting: NonNullable<EnsureSystemProfilesResult["scopeWaiting"]> =
    [];
  const retiredAgain: NonNullable<EnsureSystemProfilesResult["retiredAgain"]> =
    [];
  /** Keep the merged def, and note what waits for the start's log. */
  const noteDef = <D>(
    field: string,
    merged: { value: D; waiting: DefMergeWaiting }
  ): D => {
    if (merged.waiting.choices.length > 0 || merged.waiting.hints.length > 0)
      defsWaiting.push({ field, ...merged.waiting });
    return merged.value;
  };

  try {
    shape = await readBuiltinShape(db);
  } catch {
    // Stays `known: false` (see above).
  }
  try {
    // 1. Create system property definitions
    const propertyDefs: CreatePropertyDefInput[] = [
      {
        slug: "title",
        valueType: PropertyValueType.STRING,
        constraints: { minLength: 1, maxLength: 500 },
        uiHints: { label: "Title", inputType: "text", required: true },
      },
      {
        slug: "status",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: systemLifecycleKeys("status"),
        },
        uiHints: { label: "Status", inputType: "select" },
      },
      {
        slug: "priority",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: ["low", "medium", "high", "urgent"],
        },
        uiHints: { label: "Priority", inputType: "select" },
      },
      {
        slug: "dueDate",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Due Date", inputType: "date" },
      },
      {
        // Recurring items: an RFC 5545 RRULE subset (`@synap-core/types/
        // repeat` parseRepeat), e.g. FREQ=WEEKLY;BYDAY=MO.
        slug: "repeat",
        valueType: PropertyValueType.STRING,
        // `format: "repeat"`: the property door refuses a rule the parser
        // cannot read (property-validation-service.ts).
        constraints: { maxLength: 200, format: "repeat" },
        uiHints: { label: "Repeat", inputType: "text" },
      },
      {
        slug: "startTime",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Start Time", inputType: "datetime-local" },
      },
      {
        slug: "endTime",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "End Time", inputType: "datetime-local" },
      },
      {
        slug: "assignee",
        valueType: PropertyValueType.ENTITY_ID,
        constraints: {},
        uiHints: { label: "Assignee", inputType: "entity-select" },
      },
      {
        slug: "tags",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: { label: "Tags", inputType: "tags" },
      },
      {
        slug: "description",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Description", inputType: "textarea" },
      },
      {
        slug: "website",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Website", inputType: "url" },
      },
      {
        slug: "industry",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Industry", inputType: "text" },
      },
      {
        slug: "employees",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0 },
        uiHints: { label: "Employees", inputType: "number" },
      },
      {
        slug: "startDate",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Start Date", inputType: "datetime-local" },
      },
      {
        slug: "endDate",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "End Date", inputType: "datetime-local" },
      },
      {
        slug: "location",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Location", inputType: "text" },
      },
      {
        slug: "attendees",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: { label: "Attendees", inputType: "tags" },
      },
      {
        slug: "calendarLink",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Calendar Link", inputType: "url" },
      },
      {
        slug: "isAllDay",
        valueType: PropertyValueType.BOOLEAN,
        constraints: {},
        uiHints: { label: "All Day", inputType: "checkbox" },
      },
      {
        slug: "email",
        valueType: PropertyValueType.STRING,
        constraints: { format: "email" },
        uiHints: { label: "Email", inputType: "email" },
      },
      {
        slug: "phone",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Phone", inputType: "phone" },
      },
      // Identity fields — searchable handles used to dedup people pod-wide
      // (see entity-resolution + capture dedup). Base defs so a lookup by
      // handle/alias resolves to the existing person across all workspaces.
      {
        slug: "discord-handle",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Discord", inputType: "text", helpText: "username" },
      },
      {
        slug: "aliases",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: {
          label: "Aliases",
          inputType: "tags",
          itemValueType: "string",
          helpText: "Other handles, nicknames, or former names",
        },
      },
    ];

    const createdPropertyDefs = new Map<string, string>();

    for (const propDef of propertyDefs) {
      // Seed creates "base" defs (workspace_id IS NULL). Match only base
      // rows so an overlay with the same slug in some workspace doesn't
      // make the seed skip creating the canonical global/base def.
      const existing = await propertyDefRepo.getBySlug(
        propDef.slug,
        undefined,
        null
      );
      if (existing) {
        createdPropertyDefs.set(propDef.slug, existing.id);
      } else {
        const created = await propertyDefRepo.create(withStatesRecord(propDef));
        createdPropertyDefs.set(propDef.slug, created.id);
        propertiesCreated++;
      }
    }

    // 2. Additional property definitions for capture hierarchy
    const capturePropertyDefs: CreatePropertyDefInput[] = [
      {
        slug: "url",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "URL", inputType: "url" },
      },
      {
        slug: "domain",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Domain", inputType: "text" },
      },
      {
        slug: "favicon",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Favicon", inputType: "url" },
      },
      // External image URLs a capture producer handed over (a social post's
      // slides, a page's og:image). Any kind may carry it; the media-copy job
      // copies each into the pod (`systemData.media`) and renderers draw the
      // pod copy, never this URL. Declared so it is typed and queryable.
      {
        slug: "media-urls",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: {
          label: "Media URLs",
          inputType: "tags",
          itemValueType: "string",
          helpText: "Source images, copied into the pod",
        },
      },
      // Where a file HELD from outside media came from (the one door for
      // outside media, `services/media-copy/hold-external-media.ts`): the
      // source's scheme, host and path (never its query: a signed URL's
      // credential lives there), the verb or provider that made or sent it,
      // and the role the capability declared. Written by the pod, read by
      // people: read-only.
      {
        slug: "sourceUrl",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Source URL", inputType: "url", readOnly: true },
      },
      {
        slug: "sourceVerb",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Made by", inputType: "text", readOnly: true },
      },
      {
        slug: "sourceProvider",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Received from", inputType: "text", readOnly: true },
      },
      {
        slug: "mediaRole",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Media role", inputType: "text", readOnly: true },
      },
      {
        slug: "author",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Author", inputType: "text" },
      },
      {
        slug: "publishedAt",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Published", inputType: "date" },
      },
      {
        slug: "readTime",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0 },
        uiHints: { label: "Read Time (min)", inputType: "number" },
      },
      {
        slug: "content",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 50000 },
        uiHints: { label: "Content", inputType: "textarea" },
      },
      {
        slug: "source",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Source", inputType: "text" },
      },
      // The `source` split (decision 2026-09-14, `provenance.ts`): HOW a
      // record arrived (closed) and WHO it came from (free). `source` above
      // stays as the legacy free-text field; nothing new writes it.
      {
        slug: "provenance",
        valueType: PropertyValueType.STRING,
        constraints: { enum: [...PROVENANCE_VALUES] },
        uiHints: { label: "Provenance", inputType: "select" },
      },
      {
        slug: "provider",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Provider", inputType: "text" },
      },
      {
        slug: "role",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Role", inputType: "text" },
      },
      {
        slug: "stage",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: [
            "lead",
            "qualified",
            "proposal",
            "negotiation",
            "closed-won",
            "closed-lost",
          ],
        },
        uiHints: { label: "Stage", inputType: "select" },
      },
      {
        slug: "value",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0 },
        uiHints: { label: "Value", inputType: "number" },
      },
      {
        slug: "closeDate",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Close Date", inputType: "date" },
      },
      {
        slug: "fileName",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "File Name", inputType: "text" },
      },
      {
        slug: "channelId",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Channel", inputType: "text" },
      },
      {
        slug: "messageId",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Message", inputType: "text" },
      },
      {
        slug: "messageRole",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["user", "assistant", "system"] },
        uiHints: { label: "Message Role", inputType: "text" },
      },
      {
        slug: "threadTitle",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Thread Title", inputType: "text" },
      },
      {
        slug: "mimeType",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "MIME Type", inputType: "text" },
      },
      {
        slug: "fileSize",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0 },
        uiHints: { label: "File Size", inputType: "number" },
      },
      {
        slug: "projectId",
        valueType: PropertyValueType.ENTITY_ID,
        constraints: {},
        uiHints: { label: "Project", inputType: "entity-select" },
      },
      {
        slug: "companyId",
        valueType: PropertyValueType.ENTITY_ID,
        constraints: {},
        uiHints: { label: "Company", inputType: "entity-select" },
      },
      {
        slug: "contactId",
        valueType: PropertyValueType.ENTITY_ID,
        constraints: {},
        uiHints: { label: "Contact", inputType: "entity-select" },
      },
      // Relay: extended person/contact properties
      {
        slug: "telegramHandle",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: {
          label: "Telegram",
          inputType: "text",
          helpText: "@username",
        },
      },
      {
        slug: "linkedinUrl",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "LinkedIn", inputType: "url" },
      },
      {
        slug: "twitterHandle",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Twitter/X", inputType: "text" },
      },
      {
        slug: "farcasterFid",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Farcaster", inputType: "text" },
      },
      {
        slug: "walletAddresses",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: { label: "Wallet Addresses", inputType: "tags" },
      },
      {
        slug: "sources",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: {
          label: "Sources",
          inputType: "tags",
          helpText: "Where this contact was imported from",
        },
      },
      {
        slug: "lastInteractionAt",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Last Interaction" },
      },
      {
        slug: "interactionCount",
        valueType: PropertyValueType.NUMBER,
        constraints: {},
        uiHints: { label: "Interactions", inputType: "number" },
      },
      {
        slug: "strengthScore",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0, max: 100 },
        uiHints: { label: "Relationship Strength" },
      },
      {
        slug: "aiSummary",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "AI Summary", inputType: "textarea" },
      },
      // A person's LinkedIn reach, written by the server only (the send's
      // reach check, `relation.new`, the daily sweep:
      // `api/src/services/connectors/linkedin-reach.ts`).
      {
        slug: "linkedinConnection",
        valueType: PropertyValueType.STRING,
        constraints: { enum: [...LINKEDIN_CONNECTION_VALUES] },
        uiHints: { label: "LinkedIn connection", inputType: "select" },
      },
      {
        slug: "linkedinInvitedAt",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "LinkedIn request sent" },
      },
      // Do not contact (founder, 2026-11-09): set by the person (or an agent
      // through the person's review); read by the send door, which refuses
      // every message to a flagged person
      // (`api/src/services/channels/do-not-contact.ts`).
      {
        slug: "doNotContact",
        valueType: PropertyValueType.BOOLEAN,
        constraints: {},
        uiHints: {
          label: "Do not contact",
          inputType: "checkbox",
          helpText: "No app or agent may send them a message",
        },
      },
      {
        slug: "doNotContactReason",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 500 },
        uiHints: { label: "Why not contact them", inputType: "text" },
      },
      {
        slug: "doNotContactSince",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Do not contact since" },
      },
      // Signal item properties
      {
        slug: "sourcePlatform",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: [
            "twitter",
            "reddit",
            "youtube",
            "github",
            "hackernews",
            "producthunt",
            "linkedin",
            "threads",
            "telegram",
            "rss",
          ],
        },
        uiHints: { label: "Platform", inputType: "select" },
      },
      {
        slug: "sourceRoute",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Source Route", inputType: "text" },
      },
      {
        slug: "authorUsername",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Author Username", inputType: "text" },
      },
      {
        slug: "authorDisplayName",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Author Name", inputType: "text" },
      },
      {
        slug: "authorUrl",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Author Profile", inputType: "url" },
      },
      {
        slug: "fetchedAt",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Fetched", inputType: "datetime-local" },
      },
      {
        slug: "topics",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: { label: "Topics", inputType: "tags" },
      },
      {
        slug: "relevanceScore",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0, max: 1 },
        uiHints: { label: "Relevance", inputType: "number" },
      },
      {
        slug: "sentiment",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: ["positive", "neutral", "negative", "mixed"],
        },
        uiHints: { label: "Sentiment", inputType: "select" },
      },
      {
        slug: "importance",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0, max: 1 },
        uiHints: { label: "Importance", inputType: "number" },
      },
      {
        slug: "rawData",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Raw Data", inputType: "textarea" },
      },
      {
        slug: "capturedFromFeed",
        valueType: PropertyValueType.BOOLEAN,
        constraints: {},
        uiHints: { label: "Captured from Feed", inputType: "checkbox" },
      },
      {
        slug: "captureMethod",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: ["manual", "automation", "ai_suggestion"],
        },
        uiHints: { label: "Capture Method", inputType: "select" },
      },
      {
        slug: "autoLinkedEntities",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: { label: "Linked Entities", inputType: "tags" },
      },
      // Question / research / decision work-flow properties.
      // Together these + project + task form the full "AI-assisted work" graph:
      //   question → research → decision → tasks, each linked to a project.
      {
        slug: "questionStatus",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: systemLifecycleKeys("questionStatus"),
        },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      {
        slug: "askedAt",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Asked at", inputType: "date" },
      },
      {
        slug: "answeredByDecisionId",
        valueType: PropertyValueType.ENTITY_ID,
        constraints: {},
        uiHints: { label: "Answered by", inputType: "entity-select" },
      },
      {
        slug: "researchStatus",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: systemLifecycleKeys("researchStatus"),
        },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      // Issue status — the issue kind's ONE lifecycle (categories in
      // ensure-system-lifecycles.ts).
      {
        slug: "issueStatus",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: systemLifecycleKeys("issueStatus"),
        },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      // Snippet — the kind's ONE lifecycle (its four fields are snippetOwnDefs).
      {
        slug: "snippetStatus",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: systemLifecycleKeys("snippetStatus"),
        },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      // App — the kind's ONE lifecycle (its other fields are appOwnDefs).
      {
        slug: "appStatus",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: systemLifecycleKeys("appStatus"),
        },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      {
        slug: "conclusion",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Conclusion", inputType: "richtext" },
      },
      {
        slug: "researchConfidence",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["low", "medium", "high"] },
        uiHints: { label: "Confidence", inputType: "select" },
      },
      {
        slug: "questionId",
        valueType: PropertyValueType.ENTITY_ID,
        constraints: {},
        uiHints: { label: "Question", inputType: "entity-select" },
      },
      // Report properties — the header of a generated narrative. The body is
      // the linked document; nothing here duplicates it.
      {
        slug: "reportPeriod",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 120 },
        uiHints: {
          label: "Period",
          inputType: "text",
          helpText: "Timeframe this report covers (e.g. 2026-W30, July 2026)",
        },
      },
      {
        slug: "generatedAt",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Generated at", inputType: "date" },
      },
      {
        slug: "reportStatus",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["generating", "ready", "failed"] },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      {
        slug: "reportSources",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: {
          label: "Context used",
          inputType: "tags",
          helpText:
            "Entities, channels, and lenses this report was generated from",
        },
      },
      // Decision properties — structured architectural / product / business decisions
      {
        slug: "summary",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 500 },
        uiHints: { label: "Summary", inputType: "text" },
      },
      {
        slug: "rationale",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Rationale", inputType: "richtext" },
      },
      {
        slug: "alternatives",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: {
          label: "Alternatives considered",
          inputType: "richtext",
        },
      },
      {
        slug: "decisionStatus",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: systemLifecycleKeys("decisionStatus"),
        },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      {
        slug: "decidedAt",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: { label: "Decided at", inputType: "date" },
      },
      {
        slug: "supersededBy",
        valueType: PropertyValueType.ENTITY_ID,
        constraints: {},
        uiHints: { label: "Superseded by", inputType: "entity-select" },
      },
      // Decision mesh (see the decision link list above). `decisionOptions`
      // and not `options`: a global slug that generic would collide with any
      // template's own `options` def, and the seed links by slug.
      {
        slug: "decisionOptions",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: {
          label: "Options",
          inputType: "json",
          helpText:
            "The options that were offered — {label, value?, description?, recommended?}. At most one recommended.",
        },
      },
      {
        slug: "chosenOption",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 500 },
        uiHints: { label: "Chosen", inputType: "text" },
      },
      {
        slug: "recommendedOption",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 500 },
        uiHints: { label: "Recommended", inputType: "text" },
      },
      {
        slug: "followedRecommendation",
        valueType: PropertyValueType.BOOLEAN,
        constraints: {},
        uiHints: {
          label: "Followed the recommendation",
          inputType: "checkbox",
        },
      },
      {
        slug: "sourceSessionId",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Decided in session", inputType: "text" },
      },
      {
        slug: "askedByAgent",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Asked by agent", inputType: "text" },
      },
      // Relay provenance of a decision (see the decision link list above).
      {
        slug: "answeredVia",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["tap", "relayed"] },
        uiHints: {
          label: "Answered",
          inputType: "select",
          helpText:
            "relayed = an agent carried the person's words from a chat; tap = the person confirmed it in Synap.",
        },
      },
      {
        slug: "relayedBy",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Relayed by agent", inputType: "text" },
      },
      {
        slug: "relayQuote",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Their words", inputType: "text" },
      },
      {
        slug: "answerMessageId",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Their answer (message)", inputType: "text" },
      },
      {
        slug: "answerQuote",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Their answer", inputType: "text" },
      },
      {
        slug: "realisedBy",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: {
          label: "Carried out by",
          inputType: "text",
          helpText: "pr:<owner/name>#<n> or focus_session:<id>",
        },
      },
      // The timeout arm of a decision (see the decision link list above).
      {
        slug: "answerBy",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: {
          label: "Answer by",
          inputType: "date",
          helpText:
            "When this decision is due. Past it, the default you set applies; without one, you are reminded.",
        },
      },
      {
        slug: "defaultOption",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 500 },
        uiHints: {
          label: "Default if no answer",
          inputType: "text",
          helpText:
            "The option (its value, else its label) taken at the answer-by date. Only a default you set applies on its own.",
        },
      },
      {
        slug: "viewCount",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0 },
        uiHints: { label: "Views", inputType: "number" },
      },
      {
        slug: "captureCount",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0 },
        uiHints: { label: "Captures", inputType: "number" },
      },
      {
        slug: "focusAreas",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: { label: "Focus Areas", inputType: "tags" },
      },
      // `knowledge` profile properties. Knowledge remains a primary kind; its
      // form is an exactly-one discriminator, not an additive facet role.
      {
        slug: "knowledgeForm",
        valueType: PropertyValueType.STRING,
        // = KNOWLEDGE_FORMS (knowledge-contract.ts), written as a literal so
        // the discover⇄validator parity tripwire can read it; the PGlite seed
        // test pins the two equal. A stored `insight` reads and writes as
        // `fact` through the contract's legacy alias.
        constraints: { enum: ["fact", "caution", "convention"] },
        uiHints: {
          label: "Knowledge form",
          inputType: "select",
          required: true,
          helpText:
            "Fact: how something works. Caution: a pitfall and how to avoid it. Convention: how we do things here.",
        },
      },
      // `ek_type` is retained for historic entities and import compatibility.
      // It is not the canonical classification for new Knowledge records.
      {
        slug: "ek_type",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["gotcha", "lesson", "decision", "reference"] },
        uiHints: {
          label: "Legacy classification",
          inputType: "select",
          helpText:
            "Retained for compatibility while historic records are reviewed.",
        },
      },
      {
        slug: "ek_claim",
        valueType: PropertyValueType.STRING,
        // The full knowledge sentence (required); the title is its short
        // handle. Long-form explanation belongs in the linked document.
        constraints: { maxLength: 8000 },
        uiHints: {
          label: "Claim",
          inputType: "text",
          required: true,
          placeholder: "The full sentence that stays true",
        },
      },
      {
        slug: "verifiedAt",
        valueType: PropertyValueType.DATE,
        constraints: {},
        uiHints: {
          label: "Last verified",
          inputType: "date",
          helpText: "When someone last checked this is still true.",
        },
      },
      {
        slug: "ek_why",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: {
          label: "Why",
          inputType: "textarea",
          placeholder: "Reasoning or context",
        },
      },
      {
        slug: "ek_evidence",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 2000 },
        uiHints: {
          label: "Evidence",
          inputType: "text",
          placeholder: "File path, URL, or code snippet",
        },
      },
      {
        slug: "ek_tags",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: {
          label: "Tags",
          inputType: "tags",
          placeholder: "e.g. repo:synap-backend, layer:migrations",
        },
      },
      // `user_observation` profile properties
      {
        slug: "uo_observation",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 1000 },
        uiHints: {
          label: "Observation",
          inputType: "textarea",
          required: true,
          placeholder: "What the AI observed about the user",
        },
      },
      {
        slug: "uo_category",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: [
            "working_style",
            "communication",
            "focus",
            "preferences",
            "habits",
            "technical",
          ],
        },
        uiHints: { label: "Category", inputType: "select", required: true },
      },
      {
        slug: "uo_confidence",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0, max: 1 },
        uiHints: {
          label: "Confidence",
          inputType: "number",
          placeholder: "0.0 – 1.0",
        },
      },
      {
        slug: "uo_validated",
        valueType: PropertyValueType.BOOLEAN,
        constraints: {},
        uiHints: { label: "User confirmed", inputType: "checkbox" },
      },
      // ── Tool Request (tr_*) ─────────────────────────────────────────────
      {
        slug: "tr_normalized_key",
        valueType: PropertyValueType.STRING,
        constraints: { minLength: 1, maxLength: 100 },
        uiHints: { label: "Tool key", inputType: "text", required: true },
      },
      {
        slug: "tr_status",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["wanted", "installable", "connected"] },
        uiHints: { label: "Status", inputType: "select", required: true },
      },
      {
        slug: "tr_sources",
        valueType: PropertyValueType.ARRAY,
        constraints: {},
        uiHints: { label: "Requested from", inputType: "tags" },
      },
    ];

    for (const propDef of capturePropertyDefs) {
      // Seed creates "base" defs (workspace_id IS NULL). Match only base
      // rows so an overlay with the same slug in some workspace doesn't
      // make the seed skip creating the canonical global/base def.
      const existing = await propertyDefRepo.getBySlug(
        propDef.slug,
        undefined,
        null
      );
      if (existing) {
        createdPropertyDefs.set(propDef.slug, existing.id);
      } else {
        const created = await propertyDefRepo.create(
          withStatesRecord(withChoicesRecord(propDef))
        );
        createdPropertyDefs.set(propDef.slug, created.id);
        propertiesCreated++;
      }
    }

    // Machine-written enums (job outcomes, provenance, AI-derived) are DECLARED
    // to the user, not edited by them. The general loop above is create-only, so
    // this pass is what reaches pods that were already seeded. See
    // `machine-written-properties.ts`.
    await ensureMachineWrittenPropertiesReadOnly(
      propertyDefRepo,
      createdPropertyDefs
    );

    // 3. Create system profiles (core + hierarchy)
    const profiles = [
      // Core
      {
        slug: "note",
        displayName: "Note",
        uiHints: {
          icon: "file-text",
          color: "#6B7280",
          description: "Freeform text capture",
        },
      },
      {
        slug: "task",
        displayName: "Task",
        uiHints: {
          icon: "check-square",
          color: "#3B82F6",
          description: "Actionable item with status tracking",
        },
      },
      // "project" profile removed — projects are now first-class table rows
      // (see schema/projects.ts). Migration 0151 handles the cutover.
      {
        slug: "event",
        displayName: "Event",
        uiHints: {
          icon: "calendar",
          color: "#10B981",
          description: "Calendar event",
        },
      },
      // Capture hierarchy: bookmark → website, article
      {
        slug: "bookmark",
        displayName: "Bookmark",
        uiHints: {
          icon: "bookmark",
          color: "#F97316",
          description: "Saved URL",
        },
      },
      {
        slug: "website",
        displayName: "Website",
        uiHints: {
          icon: "globe",
          color: "#0D9488",
          description: "Website with metadata",
        },
        parentSlug: "bookmark",
      },
      {
        slug: "article",
        displayName: "Article",
        uiHints: {
          icon: "newspaper",
          color: "#7C3AED",
          description: "Article or blog post",
        },
        parentSlug: "bookmark",
      },
      // People: `person` is the kind; `contact` is a ROLE a person wears
      // (founder, 2026-10-26), in the shape the `w3c.convert.contact`
      // conversion leaves: its own fields are `role` and `companyId`, the rest
      // are the person's. It is born a role here because the conversions run
      // BEFORE this seed at a start: on a new pod that one found nothing, was
      // recorded as done, and the kind seeded after it stayed a kind.
      {
        slug: "person",
        displayName: "Person",
        uiHints: {
          icon: "user",
          color: "#F59E0B",
          description: "A human being",
        },
      },
      {
        slug: "contact",
        displayName: "Contact",
        uiHints: {
          icon: "user-check",
          color: "#06B6D4",
          description: "Business contact",
        },
        parentSlug: "person",
        roleOn: ["person"],
      },
      // Organization
      {
        slug: "company",
        displayName: "Company",
        uiHints: {
          icon: "building",
          color: "#6366F1",
          description: "Organization",
        },
      },
      // CRM
      {
        slug: "deal",
        displayName: "Deal",
        uiHints: {
          icon: "trending-up",
          color: "#EC4899",
          description: "Sales opportunity",
        },
      },
      // File — the canonical uploaded/attached file kind (pod-wide). Storage
      // pointers live on the `documents` row + `entities.documentId`, never in
      // entity properties. Created via upload, not manually.
      {
        slug: "file",
        displayName: "File",
        uiHints: {
          icon: "file",
          color: "#64748B",
          description: "Uploaded or referenced file",
          hideFromCreate: true, // created via upload, not manually
        },
      },
      // 'capture' profile removed — the AI capture pipeline is the only
      // capture path and it stores into `bookmark`, `article`, `note`, etc.
      // Existing `capture` entities in user pods are NOT auto-migrated; if
      // a future migration is needed, run a one-time backfill: `capture`
      // → `bookmark` (parent slug), copying `url`/`domain`/`source` props.
      // AI Anchor — pinned reference to a specific message in a conversation
      {
        slug: "anchor",
        displayName: "Anchor",
        uiHints: {
          icon: "pin",
          color: "#10B981",
          description: "Pinned conversation moment",
          hideFromCreate: true, // created programmatically when pinning messages
        },
      },
      // Signal Item — external content from signal feeds
      {
        slug: "signal_item",
        displayName: "Signal Item",
        uiHints: {
          icon: "signal",
          color: "#06B6D4",
          description:
            "External content captured from signal feeds (Twitter, Reddit, Hacker News, etc.)",
        },
        parentSlug: "bookmark",
      },
      // Decision — structured architectural / product / business decision.
      // First-class entity (not memory) so it shows up in project views,
      // can be superseded, and links to the project it affects.
      {
        slug: "decision",
        displayName: "Decision",
        uiHints: {
          icon: "git-branch",
          color: "#A855F7",
          description:
            "A recorded decision — architectural, product, or business. Captures rationale, alternatives, and lifecycle (proposed → accepted → superseded).",
        },
      },
      // Question — a substantive inquiry the user is working on figuring out.
      // The entry point of the AI work flow: question → research → decision → tasks.
      {
        slug: "question",
        displayName: "Question",
        uiHints: {
          icon: "help-circle",
          color: "#0EA5E9",
          description:
            "A substantive question the user is investigating (not casual chatter). The starting node of research → decision workflows.",
        },
      },
      // Research — an investigation artifact with sources + conclusion + confidence.
      // Distinct from a `note` because it has process: what was consulted, what was found, how confident.
      {
        slug: "research",
        displayName: "Research",
        uiHints: {
          icon: "microscope",
          color: "#14B8A6",
          description:
            "An investigation: sources consulted, findings, confidence, and conclusion. Answers a question; informs a decision.",
        },
      },
      // Knowledge — what stays true: facts, cautions, conventions. Decisions,
      // issues and sources are separate graph entities, linked when relevant.
      {
        slug: "knowledge",
        displayName: "Knowledge",
        uiHints: {
          icon: "brain",
          color: "#6366F1",
          description: KNOWLEDGE_PROFILE_DESCRIPTION,
        },
      },
      // Issue — an open bug or problem (see its link entry above).
      {
        slug: "issue",
        displayName: "Issue",
        uiHints: {
          icon: "bug",
          color: "#EF4444",
          description:
            "An open bug or problem, titled as the problem itself. Moves open → investigating → fixed or won't fix.",
        },
      },
      // Snippet — stored text with variables (see its link entry above).
      {
        slug: "snippet",
        displayName: "Snippet",
        uiHints: {
          icon: "text-cursor-input",
          color: "#8B5CF6",
          description:
            "Reusable text with {variables}: an email, a message, a reply or a prompt. Starts as a draft; a person makes it current.",
        },
      },
      // App — an app made on the pod (see its link entry above).
      {
        slug: "app",
        displayName: "App",
        uiHints: {
          icon: "app-window",
          color: "#14B8A6",
          description:
            "An app made on this pod: a site, a private app or a landing page, with where it lives and what it reads. Starts as a draft; a person makes it live.",
        },
      },
      // Mail — one record per message (see its link entry above).
      {
        slug: "mail",
        displayName: "Mail",
        uiHints: {
          icon: "mail",
          color: "#0EA5E9",
          description:
            "One email as a record of its own: who wrote it, to whom, when, and its text. The conversation it belongs to stays a channel.",
        },
      },
      // Report — a generated, read-only narrative artifact over a lens.
      // The body lives in a linked document (markdown + directives); the
      // properties below are only what the header needs to make sense.
      // Workspace-scoped (NOT in POD_WIDE_SLUGS): a report is *about* the
      // workspace/project lens it was generated over, so surfacing every
      // workspace's reports in every lens would be noise, not reach.
      {
        slug: "report",
        displayName: "Report",
        uiHints: {
          icon: "file-text",
          color: "#F59E0B",
          description:
            "A generated narrative over a lens: what happened, what it means, what to do. Read-only — the body is an AI-assembled document, not an editable note.",
        },
      },
      // User Observation — AI-inferred observations about the user.
      {
        slug: "user_observation",
        displayName: "User Observation",
        uiHints: {
          icon: "user-search",
          color: "#8B5CF6",
          description:
            "AI-inferred observations about the user: preferences, habits, working style",
        },
      },
      // Tool Request — demand for a tool Synap cannot connect yet.
      {
        slug: "tool_request",
        displayName: "Tool Request",
        uiHints: {
          icon: "plug-zap",
          color: "#0EA5E9",
          description:
            "A tool you use that Synap cannot connect yet — one record per tool, so Synap knows what to integrate next",
        },
      },
    ];

    // Coherence tripwire: SYSTEM_PROFILE_SLUGS is the SSOT consumed by template
    // referential validation; it MUST list exactly what this seeder creates.
    // Fail loudly here (caught below → status:"error") rather than let a template
    // that references a newly-seeded system profile silently fail to apply.
    const seededSlugs = new Set(profiles.map((p) => p.slug));
    const missingFromSsot = [...seededSlugs].filter(
      (s) => !SYSTEM_PROFILE_SLUGS.has(s)
    );
    const staleInSsot = [...SYSTEM_PROFILE_SLUGS].filter(
      (s) => !seededSlugs.has(s)
    );
    if (missingFromSsot.length > 0 || staleInSsot.length > 0) {
      throw new Error(
        `SYSTEM_PROFILE_SLUGS drift vs ensureSystemProfiles() seeder: ` +
          `seeded-but-unlisted=[${missingFromSsot.join(", ")}], ` +
          `listed-but-unseeded=[${staleInSsot.join(", ")}]`
      );
    }

    const createdProfiles = new Map<string, string>();

    // Pod-wide profiles: entities of these types are visible across all workspaces
    const POD_WIDE_SLUGS = new Set([
      "note",
      "task",
      // "project" removed — projects are now first-class table rows (0151)
      "event",
      "person",
      "company",
      "bookmark",
      "website",
      "article",
      "decision",
      "question",
      "research",
      "knowledge",
      "issue",
      "snippet",
      "app",
      "mail",
      "user_observation",
      "file",
      "tool_request",
    ]);

    const newProfileSlugs = new Set<string>();
    // First pass: create all profiles without parent links
    for (const profile of profiles) {
      const existing = await profileRepo.getBySlug(profile.slug);
      const roleOn = (profile as { roleOn?: string[] }).roleOn;
      const expectedScope = POD_WIDE_SLUGS.has(profile.slug)
        ? "pod"
        : "workspace";
      if (existing) {
        createdProfiles.set(profile.slug, existing.id);
        // A kind an earlier start created and was interrupted before it
        // finished (its record of the fields given is still empty) is still
        // new: its look, parent and renderers have not been given yet.
        const givenRecord = (
          (existing.uiHints ?? {}) as Record<string, unknown>
        )[SYSTEM_FIELDS_GIVEN_KEY];
        if (Array.isArray(givenRecord) && givenRecord.length === 0)
          newProfileSlugs.add(profile.slug);
        // The entity scope is Synap's to set ONCE, when the kind is created.
        // Every earlier start already put it right, so a scope that differs
        // now was changed by a person (the governed scope door): it stays.
        // A role has none to compare: its scope is on each facet.
        if (!roleOn && existing.entityScope !== expectedScope)
          scopeWaiting.push({
            profileSlug: profile.slug,
            pod: String(existing.entityScope),
            synap: expectedScope,
          });
        // Repair only the known system-owned Knowledge copy. A custom
        // description is user configuration, so leave it entirely untouched.
        if (profile.slug === "knowledge") {
          const existingHints = (existing.uiHints ?? {}) as Record<
            string,
            unknown
          >;
          if (
            typeof existingHints.description === "string" &&
            SUPERSEDED_KNOWLEDGE_DESCRIPTIONS.includes(
              existingHints.description
            )
          ) {
            await profileRepo.update(existing.id, {
              uiHints: {
                ...existingHints,
                description: KNOWLEDGE_PROFILE_DESCRIPTION,
              },
            });
          }
        }
      } else {
        const created = await profileRepo.create({
          slug: profile.slug,
          displayName: profile.displayName,
          // Created WITH an empty record of the fields given, in the same
          // write: a start that fails before linking resumes with every field
          // still new, never judged.
          uiHints: { ...profile.uiHints, [SYSTEM_FIELDS_GIVEN_KEY]: [] },
          scope: ProfileScope.SYSTEM,
          entityScope: expectedScope,
          origin: "core",
          ...(roleOn
            ? { profileKind: "role" as const, applicableKinds: roleOn }
            : {}),
        });
        createdProfiles.set(profile.slug, created.id);
        newProfileSlugs.add(profile.slug);
        profilesCreated++;
      }
      // Presentation: written when the kind is created, never again (one a
      // person cleared stays cleared).
      const presentation = SYSTEM_PROFILE_PRESENTATIONS[profile.slug];
      if (presentation && newProfileSlugs.has(profile.slug)) {
        await setProfilePresentation(
          db,
          createdProfiles.get(profile.slug)!,
          presentation,
          { onlyIfAbsent: true }
        );
      }
    }

    // Reconcile the two system-owned *active* Knowledge fields without ever
    // rewriting a global definition another profile uses. A custom global slug
    // collision gets a Knowledge-scoped def instead; the external profile keeps
    // its own contract untouched. `ek_type` is deliberately excluded: it is
    // retained raw on historic entities, but no longer linked/editable.
    const knowledgeProfileId = createdProfiles.get("knowledge");
    const knowledgeContractDefs = capturePropertyDefs.filter((propDef) =>
      ["knowledgeForm", "ek_claim", "verifiedAt"].includes(propDef.slug)
    );
    if (!knowledgeProfileId) {
      throw new Error("System knowledge profile was not created or resolved");
    }
    for (const propDef of knowledgeContractDefs) {
      const resolved = await propertyDefRepo.getBySlug(
        propDef.slug,
        knowledgeProfileId,
        null
      );
      if (resolved?.profileId === knowledgeProfileId) {
        const kept = noteDef(
          propDef.slug,
          mergeSystemDef(
            resolved,
            propDef,
            neededSystemChoiceKeys("knowledge", propDef.slug)
          )
        );
        await propertyDefRepo.update(resolved.id, {
          valueType: kept.valueType,
          constraints: kept.constraints,
          uiHints: kept.uiHints,
        });
        createdPropertyDefs.set(propDef.slug, resolved.id);
        continue;
      }

      const globalDefId = createdPropertyDefs.get(propDef.slug);
      if (!resolved || !globalDefId) {
        throw new Error(
          `System knowledge property '${propDef.slug}' could not be resolved`
        );
      }
      const externalLinks = (
        await profilePropertyRepo.getByProperty(globalDefId)
      ).filter((link) => link.profileId !== knowledgeProfileId);
      if (externalLinks.length > 0) {
        // A same-slug global field belongs to another profile. Do not hijack
        // it; shadow it with the correct profile-scoped definition instead.
        const scoped = await propertyDefRepo.create({
          ...withChoicesRecord(propDef),
          profileId: knowledgeProfileId,
          workspaceId: null,
        });
        createdPropertyDefs.set(propDef.slug, scoped.id);
        propertiesCreated++;
        // A prior partial rollout may already have linked the global field to
        // Knowledge. Remove only that link; it remains intact for its owners.
        await profilePropertyRepo.unlink(knowledgeProfileId, globalDefId);
      } else {
        const keptGlobal = noteDef(
          propDef.slug,
          mergeSystemDef(
            (await propertyDefRepo.getById(globalDefId)) ?? {},
            propDef,
            neededSystemChoiceKeys("knowledge", propDef.slug)
          )
        );
        await propertyDefRepo.update(globalDefId, {
          valueType: keptGlobal.valueType,
          constraints: keptGlobal.constraints,
          uiHints: keptGlobal.uiHints,
        });
      }
    }

    // `supersededBy` on Knowledge points at another KNOWLEDGE entity. The
    // global `supersededBy` def belongs to `decision` (and must not gain a
    // knowledge target), so Knowledge always gets its own profile-scoped def
    // with `targetProfileId` = knowledge, converged on every pass (no marker:
    // the whole projection is rewritten when it differs). The link pass below
    // reads it from `knowledgeScopedDefIds`, never from the shared slug map.
    const knowledgeScopedDefIds = new Map<string, string>();
    {
      const desired = {
        valueType: PropertyValueType.ENTITY_ID,
        constraints: {},
        uiHints: {
          label: "Superseded by",
          inputType: "entity-select" as const,
          helpText:
            "The knowledge that replaced this one, when it stopped being true.",
        },
        targetProfileId: knowledgeProfileId,
      };
      const scoped = await propertyDefRepo.getBySlug(
        "supersededBy",
        knowledgeProfileId,
        null
      );
      if (scoped?.profileId === knowledgeProfileId) {
        // Compared field by field (jsonb does not keep key order); these are
        // exactly the fields `update` writes. The person's label stays.
        const kept = noteDef("supersededBy", mergeSystemDef(scoped, desired));
        desired.uiHints = kept.uiHints as typeof desired.uiHints;
        const hints = (scoped.uiHints ?? {}) as Record<string, unknown>;
        if (
          scoped.valueType !== desired.valueType ||
          scoped.targetProfileId !== desired.targetProfileId ||
          Object.keys(scoped.constraints ?? {}).length !== 0 ||
          Object.keys(hints).length !== Object.keys(desired.uiHints).length ||
          (
            Object.keys(desired.uiHints) as Array<keyof typeof desired.uiHints>
          ).some((k) => hints[k] !== desired.uiHints[k])
        ) {
          await propertyDefRepo.update(scoped.id, desired);
        }
        knowledgeScopedDefIds.set("supersededBy", scoped.id);
      } else {
        const created = await propertyDefRepo.create({
          slug: "supersededBy",
          ...desired,
          profileId: knowledgeProfileId,
          workspaceId: null,
        });
        knowledgeScopedDefIds.set("supersededBy", created.id);
        propertiesCreated++;
      }
      const globalId = createdPropertyDefs.get("supersededBy");
      if (globalId) {
        await profilePropertyRepo.unlink(knowledgeProfileId, globalId);
      }
    }

    // `snippet` and `app` own their fields: profile-scoped defs (never the
    // shared global slug, see snippetOwnDefs / appOwnDefs), converged on every
    // pass. A foreign global def of the same slug is left exactly as it is.
    const ownScopedDefIds = new Map<string, Map<string, string>>();
    for (const { profileSlug, defs } of profileOwnDefs()) {
      const ownerProfileId = createdProfiles.get(profileSlug);
      if (!ownerProfileId) {
        throw new Error(
          `System ${profileSlug} profile was not created or resolved`
        );
      }
      const ids = new Map<string, string>();
      ownScopedDefIds.set(profileSlug, ids);
      const same = (a: unknown, b: unknown) =>
        JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
      for (const def of defs) {
        const scoped = await propertyDefRepo.getBySlug(
          def.slug,
          ownerProfileId,
          null
        );
        if (scoped?.profileId === ownerProfileId) {
          const kept = noteDef(
            def.slug,
            mergeSystemDef(
              scoped,
              def,
              neededSystemChoiceKeys(profileSlug, def.slug)
            )
          );
          if (
            scoped.valueType !== kept.valueType ||
            !same(scoped.constraints ?? {}, kept.constraints) ||
            !same(scoped.uiHints ?? {}, kept.uiHints)
          ) {
            await propertyDefRepo.update(scoped.id, {
              valueType: kept.valueType,
              constraints: kept.constraints,
              uiHints: kept.uiHints,
            });
          }
          ids.set(def.slug, scoped.id);
        } else {
          const created = await propertyDefRepo.create({
            ...withChoicesRecord(def),
            profileId: ownerProfileId,
            workspaceId: null,
          });
          ids.set(def.slug, created.id);
          propertiesCreated++;
        }
      }
    }

    // Second pass: set parent profile relationships
    for (const profile of profiles) {
      const parentSlug = (profile as { parentSlug?: string }).parentSlug;
      if (!parentSlug) continue;
      const profileId = createdProfiles.get(profile.slug);
      const parentId = createdProfiles.get(parentSlug);
      if (profileId && parentId && newProfileSlugs.has(profile.slug)) {
        try {
          // Set when the kind is created, never again: a kind a person
          // re-parented or un-parented keeps what they did.
          await profileRepo.update(profileId, { parentProfileId: parentId });
        } catch {
          // Ignore if already set
        }
      }
    }

    // Third pass: hideFromCreate on system-only profiles. Set ONCE, when the
    // kind is created: every earlier start already hid them, so a kind that
    // shows in create now was shown by a person, and stays shown.
    const HIDE_FROM_CREATE_SLUGS = ["file", "anchor"];
    for (const slug of HIDE_FROM_CREATE_SLUGS) {
      const profileId = createdProfiles.get(slug);
      if (!profileId) continue;
      const existing = await profileRepo.getBySlug(slug);
      if (!existing) continue;
      const hints = (existing.uiHints ?? {}) as Record<string, unknown>;
      if (newProfileSlugs.has(slug) && !hints.hideFromCreate) {
        await profileRepo.update(profileId, {
          uiHints: { ...hints, hideFromCreate: true },
        });
      }
    }

    // Fourth pass: bind per-profile RENDERERS (idempotent, never clobbers).
    //
    // WHY THIS EXISTS — the naming-convention fallback cannot fire.
    // `ProfileEntityDetailCell`'s `detailFallback` computes
    // `entity-detail-<profileSlug>` and the browser registry has such cells, but
    // that fallback is UNREACHABLE: `useSlotResolver` (profileSlotRenderer.tsx)
    // takes the backend's answer whenever it returns anything —
    //     const target = result?.[contentKind]; if (target) return target;
    // — and `getEffectiveRenderer`'s layer 3 is a HARDCODED system fallback that
    // always returns `{cellKey: "entity-detail"}` (see this file's sibling,
    // profile-resolution-service.ts). So the generic default always wins and no
    // profile can get a specific detail renderer by convention alone. Dogfooded
    // 2026-07-26: a `report` entity rendered through the generic entity card.
    //
    // The fix is to use the mechanism as designed rather than lean on a
    // convention: bind the renderer as DATA at layer 2 (`profiles.defaultRenderers`),
    // which outranks the layer-3 default. This is the north-star path — the
    // binding is configuration, not code.
    //
    // ONLY fills a key that is absent. A user who bound their own renderer via
    // the Renderer Studio is never overwritten; this seeds the default, it does
    // not own it.
    const PROFILE_DEFAULT_RENDERERS: Record<
      string,
      Record<string, { kind: "cell"; cellKey: string; props: object }>
    > = {
      report: {
        "entity-detail": {
          kind: "cell",
          cellKey: "entity-detail-report",
          props: {},
        },
      },
      knowledge: {
        "entity-detail": {
          kind: "cell",
          cellKey: "entity-detail-knowledge",
          props: {},
        },
      },
      // A task is the one kind where the generic property GRID is actively
      // wrong: status and priority are the fields a person changes daily, and a
      // grid renders them as two rows among ten, indistinguishable from
      // `projectId`. Both surfaces have a task-shaped detail waiting on this
      // binding — `browser/`'s `TaskDetailRenderer` and relay's native
      // `entity-detail-task` — and neither could ever resolve, for the reason
      // this whole pass documents: the naming convention cannot fire.
      task: {
        "entity-detail": {
          kind: "cell",
          cellKey: "entity-detail-task",
          props: {},
        },
      },
      // NOTE: the `event` kind intentionally has NO seeded collection renderer.
      // The mature `CalendarApp` (dock "Calendar") is the canonical calendar
      // surface and already renders `event` entities via `entities.list`; a
      // separate agenda cell was a duplication and was retired. Pointing the
      // event kind-renderer at the real calendar is a follow-up (extract
      // CalendarApp's body into a registered cell), tracked with the
      // renderer-choice feature — not a second divergent calendar.
    };
    for (const [slug, renderers] of Object.entries(PROFILE_DEFAULT_RENDERERS)) {
      const profileId = createdProfiles.get(slug);
      if (!profileId) continue;
      // Bound when the kind is created, never again: a person can clear a
      // kind's renderer (profiles.update with `null`), and an absent binding
      // is never proof of an older version.
      if (!newProfileSlugs.has(slug)) continue;
      const existing = await profileRepo.getBySlug(slug);
      if (!existing) continue;
      const current = (
        existing as { defaultRenderers?: Record<string, unknown> }
      ).defaultRenderers;
      const merged = { ...(current ?? {}) };
      let changed = false;
      for (const [contentKind, ref] of Object.entries(renderers)) {
        if (merged[contentKind] == null) {
          merged[contentKind] = ref;
          changed = true;
        }
      }
      if (changed) {
        await profileRepo.update(profileId, { defaultRenderers: merged });
      }
    }

    // 4. Link properties to profiles — the table is SYSTEM_PROFILE_PROPERTY_LINKS
    // (module scope, exported so diagnose derives "what the seed declares" from it).
    // A start puts back only what Synap needs and brings in only what is NEW to
    // this pod: a field a person took off a built-in type stays off, and a
    // difference we cannot prove is theirs or ours is left as it is. What the
    // pod has been given is recorded on the profile (`systemFieldsGiven`, the
    // slugs linked here at a start): a declared field that is neither linked
    // nor on that list is new and arrives; one on the list that is not linked
    // was removed and stays removed; a pod with no list yet (its first start
    // under this rule) cannot tell, so a missing field waits, unless Synap
    // needs it (`neededSystemFields`). An existing link is never rewritten.
    // A start puts back only what Synap needs and brings in only what is NEW to
    // this pod (see `linkDeclaredFields`); the Devplane pass uses the same one.
    const linkResult = await linkDeclaredFields({
      profileRepo,
      profilePropertyRepo,
      links: SYSTEM_PROFILE_PROPERTY_LINKS,
      createdProfiles,
      newProfileSlugs,
      shape,
      resolveDefId: (profileSlug, propSlug) =>
        (profileSlug === "knowledge"
          ? knowledgeScopedDefIds.get(propSlug)
          : ownScopedDefIds.get(profileSlug)?.get(propSlug)) ??
        createdPropertyDefs.get(propSlug),
    });
    linksCreated += linkResult.linksCreated;
    const linksWaiting = linkResult.linksWaiting;
    const fieldsUnproven = linkResult.fieldsUnproven;

    // ── RETIREMENT PASS ──────────────────────────────────────────────────
    // The link loop above is ADDITIVE ONLY: it links every slug the seed
    // declares and never unlinks one the seed dropped. Deleting a line from
    // `profilePropertyLinks` therefore changes NOTHING on a pod that already
    // ran the older seed — the fossil link survives forever, and if it carried
    // `required: true` it rejects every write that follows the new contract.
    //
    // That is not hypothetical: `scripts/seed-profiles.ts` (deleted wholesale
    // in the wave0 dead-code pass) had linked `file.storageKey` as REQUIRED.
    // Deleting a seeder's SOURCE does not un-write what it already wrote, so
    // every pod seeded while that file existed still rejects `file` entity
    // creation with "Property 'storageKey' is required" — a live 500 on
    // `POST /api/hub/files` and on every other file-creation door.
    //
    // So a slug removed from the seed needs an explicit retirement entry HERE.
    // This table is the ONE door for that; `ek_type` (the first such case, and
    // for a long time the only one) is folded into it rather than kept as a
    // hand-rolled one-off beside it.
    //
    // Retiring UNLINKS the link, never the property def (a def can be global
    // and shared by other profiles) and never the stored values — legacy JSONB
    // survives for migration/renderer fallback exactly as before. What it
    // removes is the SCHEMA claim: the key stops being required, editable and
    // queryable on that profile.
    //
    // Links are resolved through the profile's ACTUAL links rather than
    // `createdPropertyDefs`: a retired slug is by definition no longer in the
    // seed, so it is absent from that map. The match is FOLD-equal within this
    // one profile (`planRetirementUnlink`); an ambiguous fold unlinks nothing
    // and is reported in `retirementsRefused`.
    const retirementsRefused: NonNullable<
      EnsureSystemProfilesResult["retirementsRefused"]
    > = [];
    for (const retired of RETIRED_PROFILE_PROPERTIES) {
      const profileId = createdProfiles.get(retired.profileSlug);
      if (!profileId) continue;
      const links = await profilePropertyRepo.getByProfile(profileId);
      const linked: Array<{ propertyDefId: string; slug: string | null }> = [];
      for (const link of links) {
        const def = await propertyDefRepo.getById(link.propertyDefId);
        linked.push({
          propertyDefId: link.propertyDefId,
          slug: def?.slug ?? null,
        });
      }
      const plan = planRetirementUnlink(linked, retired.propertySlug);
      if (plan.kind === "ambiguous") {
        retirementsRefused.push({
          profileSlug: retired.profileSlug,
          propertySlug: retired.propertySlug,
          foldedSlugs: plan.slugs,
        });
        continue;
      }
      if (plan.kind === "unlink") {
        retiredAgain.push({
          profileSlug: retired.profileSlug,
          propertySlug: retired.propertySlug,
        });
        await profilePropertyRepo.unlink(profileId, plan.propertyDefId);
      }
    }

    // A pod seeded before `contact` was born a role holds it as a kind. It
    // becomes the role only when nobody used or changed it; any other stays
    // exactly as it is, and an install that needs the role says what to do.
    const keptAsKind: NonNullable<EnsureSystemProfilesResult["keptAsKind"]> =
      [];
    for (const profile of profiles) {
      const { roleOn, parentSlug } = profile as {
        roleOn?: string[];
        parentSlug?: string;
      };
      if (!roleOn) continue;
      const row = await profileRepo.getBySlug(profile.slug);
      if (!row || row.profileKind !== "kind") continue;
      const asSeeded = isKindAsSeeded({
        row,
        links: await profilePropertyRepo.getByProfile(row.id),
        displayName: profile.displayName,
        uiHints: profile.uiHints,
        parentProfileId: parentSlug ? createdProfiles.get(parentSlug) : null,
        fields:
          SYSTEM_PROFILE_PROPERTY_LINKS.find(
            (l) => l.profileSlug === profile.slug
          )?.propertySlugs ?? [],
        defIdOf: (slug) => createdPropertyDefs.get(slug),
      });
      if (!asSeeded)
        keptAsKind.push({ profileSlug: profile.slug, why: "edited" });
      else if (!(await profileRepo.turnUnusedKindIntoRole(row.id, roleOn)))
        keptAsKind.push({ profileSlug: profile.slug, why: "in-use" });
    }

    // The core kinds' ONE lifecycle each (work model L1) — its own file.
    let lifecycles: EnsureSystemLifecyclesResult | { error: string };
    try {
      lifecycles = await ensureSystemLifecycles(db);
    } catch (err) {
      lifecycles = { error: err instanceof Error ? err.message : String(err) };
    }

    // The core kinds' temporal roles (decision 34706bfd) — its own file.
    let temporalRoles: EnsureSystemTemporalRolesResult | { error: string };
    try {
      temporalRoles = await ensureSystemTemporalRoles(db);
    } catch (err) {
      temporalRoles = {
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const totalCreated = profilesCreated + propertiesCreated + linksCreated;

    // The start ran to its end: record the shape it ran (never lowered). A
    // start that threw, or whose lifecycle step failed, records nothing, so
    // the next one judges the same fields again.
    // A shape that could not be read stores nothing either: storing now would
    // make the next start reject, for good, what this one never judged.
    if (
      shape.known &&
      !("error" in lifecycles) &&
      !("error" in temporalRoles)
    ) {
      try {
        await storeBuiltinShape(db, BUILTIN_SHAPE);
      } catch {
        // Best effort: the next good start stores it.
      }
    }

    return {
      lifecycles,
      temporalRoles,
      status: totalCreated > 0 ? "created" : "exists",
      message:
        totalCreated > 0
          ? `Created ${profilesCreated} profiles, ${propertiesCreated} properties, ${linksCreated} links`
          : "All system profiles already exist",
      profilesCreated,
      propertiesCreated,
      linksCreated,
      ...(retirementsRefused.length > 0 ? { retirementsRefused } : {}),
      ...(linksWaiting.length > 0 ? { linksWaiting } : {}),
      ...(fieldsUnproven.length > 0 ? { fieldsUnproven } : {}),
      ...(defsWaiting.length > 0 ? { defsWaiting } : {}),
      ...(scopeWaiting.length > 0 ? { scopeWaiting } : {}),
      ...(retiredAgain.length > 0 ? { retiredAgain } : {}),
      ...(keptAsKind.length > 0 ? { keptAsKind } : {}),
    };
  } catch (error: any) {
    return {
      status: "error",
      message: "Failed to ensure system profiles",
      profilesCreated,
      propertiesCreated,
      linksCreated,
      error: error.message,
    };
  }
}

/**
 * Ensure DevPlane profiles and property definitions exist
 *
 * Idempotent — safe to call multiple times. Creates 6 DevPlane profiles
 * (devplane_app, devplane_feature, devplane_service, devplane_package,
 * devplane_environment, devplane_deployment) plus their property defs.
 * All profiles are workspace-scoped.
 */
/**
 * The feature's DECLARED lifecycle keys — a mirror of builder.yaml's
 * `featureStatus` lifecycle (the catalog is the source; pinned by
 * `devplane-feature-status.mirror.test.ts`). This seeder once declared
 * `planned | in-progress | done | error`, values no lifecycle knows; the H0
 * conversion `h0.devplane-feature.legacy-values-*` folds rows still holding
 * them.
 */
export const DEVPLANE_FEATURE_STATUS_KEYS = [
  "backlog",
  "spec",
  "in_progress",
  "in_review",
  "done",
  "cancelled",
] as const;
export type DevplaneFeatureStatusKey =
  (typeof DEVPLANE_FEATURE_STATUS_KEYS)[number];

export async function ensureDevplaneProfiles(): Promise<EnsureSystemProfilesResult> {
  const db = await getDb();
  const propertyDefRepo = new PropertyDefRepository(db);
  const profileRepo = new ProfileRepository(db);
  const profilePropertyRepo = new ProfilePropertyRepository(db);

  let profilesCreated = 0;
  let propertiesCreated = 0;
  let linksCreated = 0;

  try {
    // 1. Property definitions for all DevPlane profiles
    const devplanePropertyDefs: CreatePropertyDefInput[] = [
      // devplane_app
      {
        slug: "appName",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 200 },
        uiHints: { label: "App Name", inputType: "text" },
      },
      {
        slug: "repoUrl",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Repository URL", inputType: "url" },
      },
      {
        slug: "techStack",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Tech Stack", inputType: "text" },
      },
      {
        slug: "port",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 1, max: 65535 },
        uiHints: { label: "Port", inputType: "number" },
      },
      {
        slug: "deployUrl",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Deploy URL", inputType: "url" },
      },
      {
        slug: "appDescription",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Description", inputType: "textarea" },
      },
      // devplane_feature
      {
        slug: "featureStatus",
        valueType: PropertyValueType.STRING,
        constraints: { enum: [...DEVPLANE_FEATURE_STATUS_KEYS] },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      {
        slug: "featureDescription",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Description", inputType: "textarea" },
      },
      {
        slug: "linkedAppSlugs",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Linked Apps", inputType: "text" },
      },
      {
        slug: "linkedPackageSlugs",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Linked Packages", inputType: "text" },
      },
      // devplane_service
      {
        slug: "serviceType",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Service Type", inputType: "text" },
      },
      {
        slug: "host",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Host", inputType: "text" },
      },
      {
        slug: "servicePort",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 1, max: 65535 },
        uiHints: { label: "Port", inputType: "number" },
      },
      {
        slug: "healthUrl",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Health URL", inputType: "url" },
      },
      {
        slug: "repoLocalPath",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Repo Local Path", inputType: "text" },
      },
      // devplane_package
      {
        slug: "npmName",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "NPM Name", inputType: "text" },
      },
      {
        slug: "packageVersion",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Version", inputType: "text" },
      },
      {
        slug: "packageDescription",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Description", inputType: "textarea" },
      },
      {
        slug: "usedByApps",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Used By Apps", inputType: "text" },
      },
      // devplane_environment
      {
        slug: "envName",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["dev", "staging", "prod"] },
        uiHints: { label: "Environment", inputType: "select" },
      },
      {
        slug: "envHost",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Host", inputType: "text" },
      },
      {
        slug: "sshUser",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "SSH User", inputType: "text" },
      },
      {
        slug: "sshKeyVaultRef",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "SSH Key (Vault Ref)", inputType: "text" },
      },
      {
        slug: "linkedAppSlug",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Linked App", inputType: "text" },
      },
      // devplane_deployment
      {
        slug: "deployStatus",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: ["pending", "running", "success", "failed"],
        },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      {
        slug: "commitSha",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Commit SHA", inputType: "text" },
      },
      {
        slug: "deployedAppSlug",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Deployed App", inputType: "text" },
      },
      {
        slug: "deployedEnv",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Environment", inputType: "text" },
      },
      {
        slug: "logsUrl",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Logs URL", inputType: "url" },
      },
      {
        slug: "webhookUrl",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Webhook URL", inputType: "url" },
      },
      // devplane_recipe
      {
        slug: "recipeSteps",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: {
          label: "Recipe Steps",
          inputType: "textarea",
          description:
            "JSON array of steps: [{name, command, continueOnError}]",
        },
      },
      {
        slug: "recipeName",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 200 },
        uiHints: { label: "Recipe Name", inputType: "text" },
      },
      {
        slug: "recipeDescription",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Description", inputType: "textarea" },
      },
      {
        slug: "linkedEnvironmentId",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Linked Environment", inputType: "text" },
      },
      {
        slug: "onFailure",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["stop", "continue", "rollback"] },
        uiHints: { label: "On Failure", inputType: "select" },
      },
      {
        slug: "rollbackRecipeId",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Rollback Recipe", inputType: "text" },
      },
      {
        slug: "recipeTemplate",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: ["kamal", "docker-compose", "git-pull", "custom"],
        },
        uiHints: { label: "Template", inputType: "select" },
      },
      // devplane_recipe_run
      {
        slug: "recipeId",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Recipe", inputType: "text" },
      },
      {
        slug: "runStatus",
        valueType: PropertyValueType.STRING,
        constraints: {
          enum: ["running", "success", "failed", "cancelled"],
        },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      {
        slug: "runSteps",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: {
          label: "Run Steps",
          inputType: "textarea",
          description:
            "JSON array: [{name, command, status, exitCode, output, startedAt, finishedAt}]",
        },
      },
      {
        slug: "runStartedAt",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Started At", inputType: "text" },
      },
      {
        slug: "runFinishedAt",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Finished At", inputType: "text" },
      },
      {
        slug: "runDuration",
        valueType: PropertyValueType.NUMBER,
        constraints: { min: 0 },
        uiHints: { label: "Duration (ms)", inputType: "number" },
      },
      {
        slug: "triggeredBy",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["manual", "automation"] },
        uiHints: { label: "Triggered By", inputType: "select" },
      },
      // devplane_incident
      {
        slug: "severity",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["critical", "high", "medium", "low"] },
        uiHints: {
          label: "Severity",
          inputType: "select",
          displayAs: "status",
        },
      },
      {
        slug: "incidentStatus",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["open", "investigating", "resolved"] },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      {
        slug: "affectedApps",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 1000 },
        uiHints: {
          label: "Affected Apps",
          inputType: "text",
          description: "Comma-separated list of app slugs",
        },
      },
      {
        slug: "rootCause",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 2000 },
        uiHints: { label: "Root Cause", inputType: "textarea" },
      },
      {
        slug: "resolvedAt",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Resolved At", inputType: "text" },
      },
      {
        slug: "incidentDescription",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 5000 },
        uiHints: { label: "Description", inputType: "textarea" },
      },
      // devplane_cron
      {
        slug: "cronExpression",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 100 },
        uiHints: {
          label: "Cron Expression",
          inputType: "text",
          description: "e.g. 0 9 * * 1-5",
        },
      },
      {
        slug: "linkedAppSlug",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 200 },
        uiHints: { label: "Linked App", inputType: "text" },
      },
      {
        slug: "cronStatus",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["active", "paused", "error"] },
        uiHints: { label: "Status", inputType: "select", displayAs: "status" },
      },
      {
        slug: "lastRunAt",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Last Run At", inputType: "text" },
      },
      {
        slug: "lastRunStatus",
        valueType: PropertyValueType.STRING,
        constraints: { enum: ["success", "failed"] },
        uiHints: {
          label: "Last Run Status",
          inputType: "select",
          displayAs: "status",
        },
      },
      {
        slug: "nextRunAt",
        valueType: PropertyValueType.STRING,
        constraints: {},
        uiHints: { label: "Next Run At", inputType: "text" },
      },
      {
        slug: "cronDescription",
        valueType: PropertyValueType.STRING,
        constraints: { maxLength: 1000 },
        uiHints: { label: "Description", inputType: "text" },
      },
    ];

    const createdPropertyDefs = new Map<string, string>();

    for (const propDef of devplanePropertyDefs) {
      // Match only base rows (workspace_id IS NULL) — same convention as seed
      const existing = await propertyDefRepo.getBySlug(
        propDef.slug,
        undefined,
        null
      );
      if (existing) {
        createdPropertyDefs.set(propDef.slug, existing.id);
      } else {
        const created = await propertyDefRepo.create(withStatesRecord(propDef));
        createdPropertyDefs.set(propDef.slug, created.id);
        propertiesCreated++;
      }
    }

    // Machine-written enums (job outcomes, provenance, AI-derived) are DECLARED
    // to the user, not edited by them. The general loop above is create-only, so
    // this pass is what reaches pods that were already seeded. See
    // `machine-written-properties.ts`.
    await ensureMachineWrittenPropertiesReadOnly(
      propertyDefRepo,
      createdPropertyDefs
    );

    // 2. DevPlane profiles — all workspace-scoped
    const devplaneProfiles = [
      {
        slug: "devplane_app",
        displayName: "App",
        uiHints: {
          icon: "layout-dashboard",
          color: "#6366F1",
          description: "A software application in DevPlane",
        },
      },
      {
        slug: "devplane_feature",
        displayName: "Feature",
        uiHints: {
          icon: "git-branch",
          color: "#0EA5E9",
          description: "A feature or work item tracked in DevPlane",
        },
      },
      {
        slug: "devplane_service",
        displayName: "Service",
        uiHints: {
          icon: "server",
          color: "#10B981",
          description: "A backing service (database, queue, cache, etc.)",
        },
      },
      {
        slug: "devplane_package",
        displayName: "Package",
        uiHints: {
          icon: "package",
          color: "#F59E0B",
          description: "An npm / library package",
        },
      },
      {
        slug: "devplane_environment",
        displayName: "Environment",
        uiHints: {
          icon: "cloud",
          color: "#8B5CF6",
          description: "A deployment environment (dev / staging / prod)",
        },
      },
      {
        slug: "devplane_deployment",
        displayName: "Deployment",
        uiHints: {
          icon: "rocket",
          color: "#EC4899",
          description: "A deployment event for an app to an environment",
        },
      },
      {
        slug: "devplane_recipe",
        displayName: "Recipe",
        uiHints: {
          icon: "play-circle",
          color: "#8B5CF6",
          description:
            "An ordered list of shell commands to run on a remote server",
        },
      },
      {
        slug: "devplane_recipe_run",
        displayName: "Recipe Run",
        uiHints: {
          icon: "activity",
          color: "#0EA5E9",
          description:
            "A single execution of a recipe with per-step status tracking",
        },
      },
      {
        slug: "devplane_incident",
        displayName: "Incident",
        uiHints: {
          icon: "alert-triangle",
          color: "#EF4444",
          description:
            "A production incident with severity, status, and root cause tracking",
        },
      },
      {
        slug: "devplane_cron",
        displayName: "Cron Job",
        uiHints: {
          icon: "timer",
          color: "#06B6D4",
          description: "A scheduled task with cron expression and run history",
        },
      },
    ];

    const createdProfiles = new Map<string, string>();
    const newExtraKindSlugs = new Set<string>();

    for (const profile of devplaneProfiles) {
      const existing = await profileRepo.getBySlug(profile.slug);
      if (existing) {
        createdProfiles.set(profile.slug, existing.id);
      } else {
        const created = await profileRepo.create({
          slug: profile.slug,
          displayName: profile.displayName,
          uiHints: { ...profile.uiHints, [SYSTEM_FIELDS_GIVEN_KEY]: [] },
          scope: ProfileScope.SYSTEM,
          entityScope: "workspace",
          origin: "core",
        });
        createdProfiles.set(profile.slug, created.id);
        newExtraKindSlugs.add(profile.slug);
        profilesCreated++;
      }
    }

    // 3. Link properties to profiles
    const profilePropertyLinks: Array<{
      profileSlug: string;
      propertySlugs: Array<{
        slug: string;
        required?: boolean;
        defaultValue?: unknown;
        displayOrder: number;
      }>;
    }> = [
      {
        profileSlug: "devplane_app",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          { slug: "appName", required: false, displayOrder: 1 },
          { slug: "repoUrl", required: false, displayOrder: 2 },
          { slug: "techStack", required: false, displayOrder: 3 },
          { slug: "port", required: false, displayOrder: 4 },
          { slug: "deployUrl", required: false, displayOrder: 5 },
          { slug: "appDescription", required: false, displayOrder: 6 },
        ],
      },
      {
        profileSlug: "devplane_feature",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          {
            slug: "featureStatus",
            required: false,
            defaultValue: "backlog" satisfies DevplaneFeatureStatusKey,
            displayOrder: 1,
          },
          { slug: "priority", required: false, displayOrder: 2 },
          { slug: "featureDescription", required: false, displayOrder: 3 },
          { slug: "linkedAppSlugs", required: false, displayOrder: 4 },
          { slug: "linkedPackageSlugs", required: false, displayOrder: 5 },
        ],
      },
      {
        profileSlug: "devplane_service",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          { slug: "serviceType", required: false, displayOrder: 1 },
          { slug: "host", required: false, displayOrder: 2 },
          { slug: "servicePort", required: false, displayOrder: 3 },
          { slug: "healthUrl", required: false, displayOrder: 4 },
        ],
      },
      {
        profileSlug: "devplane_package",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          { slug: "npmName", required: false, displayOrder: 1 },
          { slug: "packageVersion", required: false, displayOrder: 2 },
          { slug: "packageDescription", required: false, displayOrder: 3 },
          { slug: "usedByApps", required: false, displayOrder: 4 },
        ],
      },
      {
        profileSlug: "devplane_environment",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          {
            slug: "envName",
            required: false,
            defaultValue: "dev",
            displayOrder: 1,
          },
          { slug: "envHost", required: false, displayOrder: 2 },
          { slug: "sshUser", required: false, displayOrder: 3 },
          { slug: "sshKeyVaultRef", required: false, displayOrder: 4 },
          { slug: "linkedAppSlug", required: false, displayOrder: 5 },
        ],
      },
      {
        profileSlug: "devplane_deployment",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          {
            slug: "deployStatus",
            required: false,
            defaultValue: "pending",
            displayOrder: 1,
          },
          { slug: "commitSha", required: false, displayOrder: 2 },
          { slug: "deployedAppSlug", required: false, displayOrder: 3 },
          { slug: "deployedEnv", required: false, displayOrder: 4 },
          { slug: "logsUrl", required: false, displayOrder: 5 },
          { slug: "webhookUrl", required: false, displayOrder: 6 },
        ],
      },
      {
        profileSlug: "devplane_recipe",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          { slug: "recipeName", required: false, displayOrder: 1 },
          { slug: "recipeDescription", required: false, displayOrder: 2 },
          { slug: "recipeSteps", required: false, displayOrder: 3 },
          { slug: "linkedEnvironmentId", required: false, displayOrder: 4 },
          { slug: "linkedAppSlug", required: false, displayOrder: 5 },
          {
            slug: "onFailure",
            required: false,
            defaultValue: "stop",
            displayOrder: 6,
          },
          { slug: "rollbackRecipeId", required: false, displayOrder: 7 },
          { slug: "recipeTemplate", required: false, displayOrder: 8 },
        ],
      },
      {
        profileSlug: "devplane_recipe_run",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          { slug: "recipeId", required: false, displayOrder: 1 },
          {
            slug: "runStatus",
            required: false,
            defaultValue: "running",
            displayOrder: 2,
          },
          { slug: "runSteps", required: false, displayOrder: 3 },
          { slug: "runStartedAt", required: false, displayOrder: 4 },
          { slug: "runFinishedAt", required: false, displayOrder: 5 },
          { slug: "runDuration", required: false, displayOrder: 6 },
          { slug: "triggeredBy", required: false, displayOrder: 7 },
        ],
      },
      {
        profileSlug: "devplane_incident",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          { slug: "severity", required: false, displayOrder: 1 },
          {
            slug: "incidentStatus",
            required: false,
            defaultValue: "open",
            displayOrder: 2,
          },
          { slug: "affectedApps", required: false, displayOrder: 3 },
          { slug: "rootCause", required: false, displayOrder: 4 },
          { slug: "resolvedAt", required: false, displayOrder: 5 },
          { slug: "incidentDescription", required: false, displayOrder: 6 },
        ],
      },
      {
        profileSlug: "devplane_cron",
        propertySlugs: [
          { slug: "title", required: true, displayOrder: 0 },
          { slug: "cronExpression", required: false, displayOrder: 1 },
          { slug: "linkedAppSlug", required: false, displayOrder: 2 },
          {
            slug: "cronStatus",
            required: false,
            defaultValue: "active",
            displayOrder: 3,
          },
          { slug: "lastRunAt", required: false, displayOrder: 4 },
          { slug: "lastRunStatus", required: false, displayOrder: 5 },
          { slug: "nextRunAt", required: false, displayOrder: 6 },
          { slug: "cronDescription", required: false, displayOrder: 7 },
        ],
      },
    ];

    // Resolve the shared "title" and "priority" property def IDs from the seed
    const sharedSlugs = ["title", "priority"];
    for (const slug of sharedSlugs) {
      const existing = await propertyDefRepo.getBySlug(slug, undefined, null);
      if (existing) {
        createdPropertyDefs.set(slug, existing.id);
      }
    }

    // The same rule as the core kinds: a DevPlane field a person took off a
    // type stays off; one new to the pod arrives.
    const extraKindsNew = new Set(
      [...createdProfiles.keys()].filter((slug) => newExtraKindSlugs.has(slug))
    );
    const linkResult = await linkDeclaredFields({
      profileRepo,
      profilePropertyRepo,
      links: profilePropertyLinks,
      createdProfiles,
      newProfileSlugs: extraKindsNew,
      // No DevPlane field carries a `since`: nothing here is judged by shape.
      shape: { known: true, stored: null, proofBefore: new Set() },
      resolveDefId: (_profileSlug, propSlug) =>
        createdPropertyDefs.get(propSlug),
    });
    linksCreated += linkResult.linksCreated;

    const totalCreated = profilesCreated + propertiesCreated + linksCreated;

    return {
      status: totalCreated > 0 ? "created" : "exists",
      message:
        totalCreated > 0
          ? `DevPlane: created ${profilesCreated} profiles, ${propertiesCreated} properties, ${linksCreated} links`
          : "All DevPlane profiles already exist",
      profilesCreated,
      propertiesCreated,
      linksCreated,
    };
  } catch (error: any) {
    return {
      status: "error",
      message: "Failed to ensure DevPlane profiles",
      profilesCreated,
      propertiesCreated,
      linksCreated,
      error: error.message,
    };
  }
}

/**
 * Ensure the `team-member` ROLE profile exists (profileKind='role',
 * applicableKinds=['person']).
 *
 * The team roster → person bridge (`ensureTeamPersonForMember`,
 * `team-person-bridge.ts`) always tries to attach this facet when a human
 * joins a workspace, but every kind/role profile in this pod is otherwise
 * either seeded above (kinds, pod-wide) or created ad hoc by a user/AI via
 * the governed `profiles.create` door (roles like `client`/`partner`/
 * `investor` — there is no code-level seed for those). `team-member` is
 * different: it is load-bearing substrate the bridge depends on existing on
 * EVERY pod, not a workspace's own CRM vocabulary, so — unlike the other
 * roles — it gets a system seed here, mirroring `ensureSystemProfiles()`'s
 * idempotent existence-guarded pattern (profileRepo.getBySlug then create).
 *
 * SYSTEM scope (not per-workspace) so `ProfileRepository.getBySlugForWorkspace`
 * resolves it for every workspace without a per-workspace row. `entityScope`
 * resolves to `'workspace'` automatically for `profileKind: 'role'`
 * (`resolveEntityScope` — role profiles cannot be pod-wide).
 *
 * Idempotent: safe to call on every boot.
 */
export async function ensureTeamMemberRoleProfile(): Promise<EnsureSystemProfilesResult> {
  const db = await getDb();
  const profileRepo = new ProfileRepository(db);

  let profilesCreated = 0;

  try {
    const existing = await profileRepo.getBySlug("team-member");
    let profilesUpdated = 0;
    if (
      existing &&
      existing.roleCategory !== WORKSPACE_MEMBERSHIP_ROLE_CATEGORY
    ) {
      // Pods seeded before the category existed: stamp it, or the W2b role
      // rule stores this hat pod-wide and a removed member keeps it.
      await profileRepo.update(existing.id, {
        roleCategory: WORKSPACE_MEMBERSHIP_ROLE_CATEGORY,
      });
      profilesUpdated = 1;
    }
    if (!existing) {
      await profileRepo.create({
        slug: "team-member",
        displayName: "Team Member",
        profileKind: "role",
        applicableKinds: ["person"],
        scope: ProfileScope.SYSTEM,
        // Per-workspace meaning: the facet keeps its workspace lens even
        // though the profile is system-wide (storedFacetWorkspaceId).
        roleCategory: WORKSPACE_MEMBERSHIP_ROLE_CATEGORY,
        origin: "core",
        uiHints: {
          icon: "users",
          color: "#22C55E",
          description: "Human member of a workspace's team.",
        },
      });
      profilesCreated = 1;
    }

    return {
      status: profilesCreated > 0 ? "created" : "exists",
      message:
        profilesCreated > 0
          ? "Created team-member role profile"
          : profilesUpdated > 0
            ? "team-member role profile stamped as per-workspace membership"
            : "team-member role profile already exists",
      profilesCreated,
      propertiesCreated: 0,
      linksCreated: 0,
    };
  } catch (error: any) {
    return {
      status: "error",
      message: "Failed to ensure team-member role profile",
      profilesCreated,
      propertiesCreated: 0,
      linksCreated: 0,
      error: error.message,
    };
  }
}
