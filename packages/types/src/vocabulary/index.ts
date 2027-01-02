/**
 * Domain vocabulary — the SSOT for turning machine tokens into human words.
 *
 * WHY THIS EXISTS. Across the Synap repos ~150 ad-hoc label maps and ~170
 * switch statements independently answer "what do we CALL this?" for the same
 * domain values. They disagree in user-visible ways: `rejected` renders as
 * "Refused" in one governance surface and "Rejected" in another; `delete`
 * renders as "Deleted" / "Delete" / "Removed"; some surfaces leak the raw
 * machine token (`entity.create`) straight to the user.
 *
 * WHAT BELONGS HERE. Only DOMAIN vocabulary — the nouns (object kinds) and
 * verbs (actions) of the Synap model. NOT value formatting (dates, durations,
 * byte sizes, relative time): those are a different SSOT with different rules,
 * and folding them in here is how a focused registry becomes a junk drawer.
 *
 * IN ANY LANGUAGE. The vocabulary is the first catalog of the one i18n door
 * (`@synap-core/types/i18n`, rule `i18n`): its tables stay the English source,
 * `catalog.en.ts` derives the English catalog from them (keys = the tokens),
 * and `catalog.fr.ts` translates it, nouns with their gender. Every resolver
 * takes `locale?`; without one it reads the ambient catalog locale, which only
 * a client host sets (decision D1), so server text stays English. The door's
 * sentences are messages, never splices; a noun reaches a sentence as a
 * `Noun` (`resolveNoun`) through the bundle `nounParams` builds.
 *
 * Pure + dependency-free — safe to import from browser, Electron, and server
 * contexts (same contract as `proposals/proposal-utils.ts`).
 */

import { DRAFT_DECISION_WORDS } from "./draft-words.js";
import {
  OBJECT_KINDS,
  OBJECT_KIND_ALIASES,
  type ObjectKindRows,
} from "./object-kinds.js";
import type { Locale } from "../i18n/locale.js";
import { pluralCategory } from "../i18n/plural.js";
import { createT, type TFunction } from "../i18n/translator.js";
import type { Noun, NounParams } from "../i18n/noun.js";
import {
  buildVocabularyEn,
  vocabularySentencesEn,
  type VocabularyEn,
  type VocabularySentencesEn,
} from "./catalog.en.js";
import { vocabularyFr } from "./catalog.fr.js";
import {
  catalogLocaleOf,
  translatedNoun,
  sentences,
  translatedWord,
} from "./translate.js";
import type { SpaceBrief } from "../space-brief/index.js";
import type { NextRungOutcome, TrustRung } from "../trust-ladder/index.js";
import type { GovernanceRung, MatrixMark } from "../agent-matrix/index.js";
import type { ActionRunMode } from "../governance-rules/index.js";
import type { FilterOperator } from "../views/filters.js";
import type { NeedsYouBucket } from "../needs-you/buckets.js";
import type { NeedsYouFold } from "../needs-you/rule.js";
import type { WaitKind } from "../units/wait-kind.js";
import type { ProcessStepRunnerKind } from "../processes/steps.js";
import type { DeviceStatus } from "../device-manifest/index.js";
import type { CalendarPeriod } from "../time/zone.js";
import type { CliUpdateRefusal } from "../host-jobs/index.js";
import type { RunEndResult } from "../run-activity/live.js";
import type { ProcessNeed } from "../processes/read.js";
import { canonicalNeedSlug, parseNeedRef } from "../needs/index.js";
import type {
  ProcessHealth,
  ProcessHealthReason,
} from "../processes/health.js";
import type { SessionVerdict } from "../focus-sessions/verdict.js";
import type { RunnerState } from "../units/runner-state.js";
import type {
  PackageFieldState,
  PackageUpdateNeeds,
} from "../package-updates/index.js";
import type {
  CheckVerdict,
  RepoMainHealth,
  ShipFold,
  ShipStage,
} from "../work-release/index.js";
import type {
  PullRequestChecks,
  PullRequestState,
} from "../events/pr-state.js";
import type { PlanStepOutcome } from "../proposals/index.js";

/**
 * The object-kind identity registry lives in `./object-kinds` and is re-exported
 * here so `@synap-core/types/vocabulary` is the ONE door for domain vocabulary —
 * nouns (kinds), verbs (actions) and statuses alike.
 */
import { GOAL_FIELD_LABELS } from "./goal-fields.js";
import { TOOL_LABEL_ROWS, TOOL_VERB_ROWS } from "./tool-label-rows.js";
export { GOAL_FIELD_LABELS } from "./goal-fields.js";
export * from "./object-kinds.js";
export * from "./object-tones.js";

/** AI tool name → label, in three moods (`resolveToolLabel`). */
export * from "./tool-labels.js";

/** The shell's destination words and the Inbox's filters (founder 2A / 3A). */
export * from "./destinations.js";

/** Why an agent's run cannot start: code, held or transient, words, the door that clears it. */
export * from "./cannot-run-words.js";

/** A document embed's noun and label (`resolveEmbedWords`, over `describeEmbed`). */
export * from "./embed-words.js";

/** Who is on a goal: participant roles, commitment states, "Silent 6 h". */
export * from "./track-participant-words.js";

/** Review's packages, groupings and layouts (`../proposals/review-package.ts`). */
export * from "./review-words.js";

/** The activity log's families (`dev`, `ci`) as a key grants them. */
export * from "./event-family-words.js";

/** Where a grant reaches: "Everywhere in your pod", "Sales and Finance" (`resolvePlaceLabel`). */
export * from "./place-words.js";

/** What a document's format is called: "Text", "HTML artifact" (`resolveDocumentFormatLabel`). */
export * from "./document-format-words.js";
export * from "./space-heading-words.js";

/** The MCP OAuth scopes in words (`resolveOAuthScopeLabel`), for consent. */
export * from "./oauth-scope-words.js";

/** Template or pack, from what a package holds; `package.install` in words. */
export * from "./package-words.js";

/** A draft decided in place: its state from the proposal's status, approve / discard (`./draft-words.ts`). */
export * from "./draft-words.js";

/** Which words of a search name a kind or a view type, and the words left (`./kind-words.ts`). */
export * from "./kind-words.js";

/** THE search grammar: scopes, signs, phrases, filters, negation and kind words of a typed query (`./search-grammar.ts`). */
export * from "./search-grammar.js";

/**
 * Words a sentence-cased token must still spell the way people write them —
 * the casing of a NAME (a product, a format), not of a sentence. Deliberately
 * short: only words that reach people as property labels and read wrong
 * otherwise ("Url", "Linkedin url"). `ai` / `os` are NOT here: the curated
 * tables that need them (notification categories, routing rules) own those.
 */
const CASED_WORDS: Readonly<Record<string, string>> = {
  url: "URL",
  urls: "URLs",
  id: "ID",
  ids: "IDs",
  api: "API",
  pdf: "PDF",
  csv: "CSV",
  seo: "SEO",
  crm: "CRM",
  os: "OS",
  grp: "GRP",
  linkedin: "LinkedIn",
  github: "GitHub",
  youtube: "YouTube",
  tiktok: "TikTok",
};

/**
 * Turn a machine token into a human word: strip a dotted namespace, split
 * `snake_case`/`kebab-case`/`camelCase`, and sentence-case the result.
 *
 *   "focus_session"          → "Focus session"
 *   "governance.widen_lane"  → "Widen lane"
 *   "capabilityKind"         → "Capability kind"
 *
 * This is the fallback for a token with no curated entry — it must never
 * return the raw token, because a leaked `entity.create` in the UI is the
 * defect this module exists to remove.
 */
export function humanizeToken(token: string): string {
  const tail = token.includes(".")
    ? token.slice(token.lastIndexOf(".") + 1)
    : token;
  const words = tail
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  if (!words) return "";
  const cased = words
    .split(" ")
    .map((w) => (Object.hasOwn(CASED_WORDS, w) ? CASED_WORDS[w]! : w))
    .join(" ");
  return cased.charAt(0).toUpperCase() + cased.slice(1);
}

/**
 * Sentence-case a STORED display label so labels from different sources read
 * alike — the same casing {@link humanizeToken} gives a token, applied to a
 * label someone already wrote. Title Case words lower-case ("Works At" →
 * "Works at"); words carrying deliberate casing stay (acronyms "CEO", mixed
 * "iPhone", "McKinsey"). A label with no space that looks like a token
 * (`works_at`, `worksAt`) goes through {@link humanizeToken} itself.
 *
 *   "Belongs To Project" → "Belongs to project"
 *   "Reports To CEO"     → "Reports to CEO"
 *   "met at"             → "Met at"
 */
export function sentenceCaseLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "";
  if (!/\s/.test(trimmed) && /[_-]|[a-z0-9][A-Z]/.test(trimmed)) {
    return humanizeToken(trimmed);
  }
  return sentenceCaseWords(trimmed);
}

/**
 * Sentence-case a kind's PLURAL ("decisions" → "Decisions", "User Stories" →
 * "User stories", "UI designs" stays). A plural is words a person typed,
 * never a token — so unlike {@link sentenceCaseLabel} there is no slug
 * branch, and a hyphenated word keeps its hyphen: "follow-ups" →
 * "Follow-ups", "T-shirts" stays, "eBooks" keeps its deliberate casing. A
 * slug never reaches here: a nameless profile's plural comes from
 * {@link resolveObjectNounPlural}.
 */
export function sentenceCasePlural(plural: string): string {
  const trimmed = plural.trim();
  return trimmed ? sentenceCaseWords(trimmed) : "";
}

/** The per-word sentence-case rule both doors share (first word capitalized). */
function sentenceCaseWords(text: string): string {
  return text
    .split(/\s+/)
    .map((word, i) => {
      const plain = /^[A-Z]?[a-z]*$/.test(word.replace(/[^A-Za-z]/g, ""));
      if (!plain) return word; // deliberate casing: CEO, iPhone, McKinsey
      const lower = word.toLowerCase();
      return i === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    })
    .join(" ");
}

/**
 * A noun as it reads MID-SENTENCE ("Makes features, user stories and UI
 * designs"): plain words lower-case, words carrying deliberate casing stay
 * (acronyms "UI", "MCP", mixed "iPhone") — the same per-word rule as
 * {@link sentenceCaseLabel}, with no capital on the first word. The one door
 * for lower-casing a kind's noun or plural: never `.toLowerCase()` it at a
 * call site ("UI designs" would read "ui designs").
 *
 *   "User stories" → "user stories"
 *   "UI designs"   → "UI designs"
 *   "MCP server"   → "MCP server"
 */
export function nounInSentence(noun: string): string {
  return noun
    .trim()
    .split(/\s+/)
    .map((word) =>
      /^[A-Z]?[a-z]*$/.test(word.replace(/[^A-Za-z]/g, ""))
        ? word.toLowerCase()
        : word
    )
    .join(" ");
}

/**
 * An action's two MOODS. Both are correct; they are not interchangeable:
 *   - `imperative` — what approving it WILL do. Buttons, pending proposals.
 *   - `past`       — what already happened. History, event feeds, receipts.
 *
 * These were previously an accidental fork (`event-renderer` said "Created",
 * `ProposalChrome` said "Create"). Collapsing them into one column would
 * replace two correct strings with one wrong one, so the distinction is
 * encoded here deliberately.
 */
export interface ActionVerb {
  imperative: string;
  past: string;
  /**
   * What is happening NOW, while the action is in flight — a busy button
   * ("Rejecting"). Optional and curated per row: only an action a person
   * watches complete needs one. Read through {@link resolveActionProgressive},
   * never as a third `VerbMood` (proposal titles have no "in flight" reading).
   */
  progressive?: string;
  /**
   * What a pending choice DOES, said of the thing ("Updates Marie") — a
   * caption describing a row's effect. Optional and curated like
   * `progressive`; read through {@link resolveActionPresent}.
   */
  present?: string;
}

export type VerbMood = "imperative" | "past";

/**
 * Curated verbs. Keys are matched on the LAST dotted segment as well as the
 * whole token, so `capability.run` and `run` resolve identically. Anything
 * absent falls back to {@link humanizeToken}, which is always safe.
 */
const ACTION_VERB_ROWS = {
  create: { imperative: "Create", past: "Created", present: "Creates" },
  update: { imperative: "Update", past: "Updated", present: "Updates" },
  delete: { imperative: "Delete", past: "Deleted" },
  archive: { imperative: "Archive", past: "Archived" },
  restore: { imperative: "Restore", past: "Restored" },
  // A removed built-in tool, made again by a pod admin.
  put_back: { imperative: "Put back", past: "Put back" },
  run: { imperative: "Run", past: "Ran" },
  // A propose-mode rule's THEN: it files a proposal instead of acting. Without
  // the row the past mood humanized to "Propose" ("Rule X propose …").
  propose: { imperative: "Propose", past: "Proposed" },
  // Work model L2: a lifecycle status move (`entity.transition`, the moveStatus
  // door). "Move" on the pending proposal; "Moved" on the history receipt.
  transition: { imperative: "Move", past: "Moved" },
  // A NEW run of stored input with the current guidelines (intake plan §4.3 —
  // a rerun is a new session `spawned_from` the previous one). "Rerun" on the
  // button and pending item; "Reran" on the history receipt. Added ahead of its
  // producer, for the W2 rerun door, so that door never hand-writes a label.
  rerun: { imperative: "Rerun", past: "Reran" },
  // `capture.complete.completed` is emitted by `routers/capture.ts` and by
  // `buildEventPattern`, so this token reaches users. Without a row here
  // `resolveActionLabel(action, "past")` fell through to `humanizeToken`,
  // which has NO tense and silently ignores the mood — so a settled history
  // row rendered "Complete Capture", present-imperative, as if the agent were
  // about to act. See the mood-coverage test in this package.
  complete: { imperative: "Complete", past: "Completed" },
  // `external_message.received.completed`. This one was invisible because
  // `humanizeToken("received")` happens to spell the PAST form — so the past
  // mood looked correct while the imperative silently returned "Received"
  // too. A coincidence is not a contract.
  //
  // ⚠️ Keyed on `received`, the token the producer actually emits — NOT on a
  // base form `receive`. I added both; `receive` had zero occurrences across
  // all four repos, so it was a row nobody could reach, and it put a
  // second spelling of one verb into a table whose whole job is to have one.
  // A key here earns its place by being emitted, not by being well-formed.
  received: { imperative: "Receive", past: "Received" },
  merge: { imperative: "Merge", past: "Merged", progressive: "Merging" },
  link: { imperative: "Link", past: "Linked", present: "Links" },
  unlink: { imperative: "Unlink", past: "Unlinked" },
  attach: { imperative: "Attach", past: "Attached" },
  // A space's need filled by a provider (0426, the `workspace/bind_need` door).
  bind_need: { imperative: "Fill need", past: "Filled need" },
  // "Add to <session>" (a capture offered to a running session) — `add`
  // humanized to "Add" in BOTH moods, so the receipt read "Add to X".
  add: { imperative: "Add", past: "Added" },
  detach: { imperative: "Detach", past: "Detached" },
  // A credential on a tool (`tools.bindCredential` / `unbindCredential`).
  // Humanized, they read "Bind credential" in both moods.
  bindcredential: {
    imperative: "Attach credential",
    past: "Attached credential",
  },
  unbindcredential: {
    imperative: "Detach credential",
    past: "Detached credential",
  },
  // A Library organise op ("Remove 3 items from …") and a group Build: both
  // humanized to one word in BOTH moods, so a receipt read "Remove" / "Build".
  remove: { imperative: "Remove", past: "Removed" },
  build: { imperative: "Build", past: "Built" },
  install: { imperative: "Install", past: "Installed" },
  enable: { imperative: "Enable", past: "Enabled" },
  disable: { imperative: "Disable", past: "Disabled" },
  // A tool's account: `connect` mints the sign-in, `reconnect` repairs one that
  // lapsed. Both reached users by ACCIDENT — `humanizeToken` spells them
  // correctly, which is exactly the coincidence this table exists to remove
  // (see `received` above). Two surfaces had already hand-written them
  // (`ConnectedApp`'s FIX_LABEL map, `ToolPage`'s reconnect ternary) the moment
  // a label was needed; a third would have been inevitable.
  connect: { imperative: "Connect", past: "Connected" },
  reconnect: {
    imperative: "Reconnect",
    past: "Reconnected",
    progressive: "Reconnecting",
  },
  // Pause/resume is the register for something that RUNS (an automation with a
  // live trigger, a session): it was running and will run again. Enable/disable
  // is the register for a config FLAG. They are not synonyms — using the flag
  // words for a running processor loses the "will run again" meaning.
  pause: { imperative: "Pause", past: "Paused" },
  resume: { imperative: "Resume", past: "Resumed" },
  // A STOPPED session's one verb (needs-you decision E1): no agent moved it
  // for 7 days, so the person resumes it or closes it — both open it.
  resume_or_close: { imperative: "Resume or close", past: "Resumed or closed" },
  join: { imperative: "Join", past: "Joined" },
  import: { imperative: "Import", past: "Imported" },
  capture: { imperative: "Capture", past: "Captured" },
  // The GRAPH write proposal types (a batch of records + links from one
  // capture / import). Keyed whole: their tail `graph` names the payload's
  // shape, not an act, and humanized it leaked as a verb ("Graph …").
  "capture.graph": { imperative: "Capture", past: "Captured" },
  "import.graph": { imperative: "Import", past: "Imported" },
  // What a capture's request does, said of what it keeps ("Save 3
  // decisions", `proposals/readings/capture.ts`): a person reads that the
  // agent saves what it learned, not that it imports a graph (plan 3.2).
  save: { imperative: "Save", past: "Saved" },
  send: { imperative: "Send", past: "Sent", progressive: "Sending" },
  // The draft decisions' words are defined ONCE, in `./draft-words.ts` (a
  // dependency-free leaf the SDK vendors for generated apps): approve here and
  // discard below are those rows.
  approve: DRAFT_DECISION_WORDS.en.approve,
  // The decision verb for OBJECT-WORK proposals — a proposed entity that
  // renders as the entity, editable, in a draft state. Approving that is not
  // reviewing a diff, it is finishing a draft, and the verb should say so.
  // Both moods matter: "Publish" on the button, "Published" in the receipt.
  publish: { imperative: "Publish", past: "Published" },
  // Governance surfaces disagreed on this one ("Refused" vs "Rejected").
  // "Reject" is the canonical pair — it matches the API verb and the
  // `PROPOSAL_REJECTION_REASONS` taxonomy.
  reject: { imperative: "Reject", past: "Rejected", progressive: "Rejecting" },
  // A proposer retracting their own pending ask — NOT a review outcome.
  // Added 2026-09-07: `STATUS_LABELS.withdrawn` existed but there was no
  // ACTION verb, so `resolveActionLabel("withdraw", "past")` fell through to
  // `humanizeToken`, which IGNORES the mood argument and returned the
  // present-imperative "Withdraw" into past-tense receipts.
  withdraw: { imperative: "Withdraw", past: "Withdrawn" },
  set: { imperative: "Set", past: "Set" },
  request: { imperative: "Request", past: "Requested" },
  revise: { imperative: "Revise", past: "Revised" },
  // Session→config conversions (workbench Wave B). Promote turns a validated
  // session into a reusable playbook; spawn turns one into a project. Both are
  // STRUCTURE-ONLY conversions, and both are named on a receipt that must read
  // in the past ("Promoted to playbook X") while the button reads imperative.
  promote: { imperative: "Promote", past: "Promoted" },
  spawn: { imperative: "Spawn", past: "Spawned" },
  // Triage decisions on an agent/automation-originated session. "Accept" is the
  // affirmative half of the pair whose negative is `discard` — deliberately NOT
  // `approve`/`reject`, which name a PROPOSAL decision. Triage is not governance:
  // nothing was proposed, a session simply appeared and a person says whether it
  // is theirs to work.
  accept: { imperative: "Accept", past: "Accepted" },
  // Also a DRAFT's negative decision (`./draft-words.ts`: a person throws away
  // text written for them; the API verb stays `reject`).
  discard: DRAFT_DECISION_WORDS.en.discard,
  // Undo of a conversion — the inverse verb, not a delete.
  revert: { imperative: "Revert", past: "Reverted" },
  // TWO distinct acts, two verbs. `revert` takes an APPLIED proposal's effect
  // back (the history row: it lands in `reverted`). `undo` is the seconds-later
  // "I did not mean to decide that yet" on a verdict just given — it puts the
  // proposal back in the queue. Sharing one word made the same button mean two
  // things on adjacent surfaces.
  undo: { imperative: "Undo", past: "Undone" },
  // Re-running an approval that already failed (`approval_failed`). The write
  // was approved once, so "Approve" is the wrong word on that button — and for a
  // transient provider outage it is the reviewer's ONLY recovery.
  // ONE retry verb: the button says "Try again", like every failed read and
  // act in the kit (SpatialErrorState, LoadFailed). History keeps "Retried":
  // "Tried again the sync" is not a sentence.
  retry: { imperative: "Try again", past: "Retried" },
  // Re-CHECKING what could not be read (a connection the pod failed to read):
  // nothing is redone, the pod is asked again — so not "Try again".
  check_again: { imperative: "Check again", past: "Checked again" },
  // AI availability CTAs (`@synap-core/types/ai-availability`) — the CP's
  // `PodBillingAction` vocabulary. `ask_admin` is the member's verb whenever
  // they cannot pay; `upgrade` also covers renewing a plan that has no AI.
  top_up: { imperative: "Top up", past: "Topped up" },
  upgrade: { imperative: "Upgrade", past: "Upgraded" },
  ask_admin: { imperative: "Ask an admin", past: "Asked an admin" },
  fix_payment: { imperative: "Fix payment", past: "Fixed payment" },
  // The pod reached the monthly AI spending limit its owner set.
  raise_limit: { imperative: "Raise the limit", past: "Raised the limit" },
  // Put a REJECTED proposal back in the queue — the inverse of reject. Without
  // a row `resolveActionLabel("reopen", …)` fell through to `humanizeToken`,
  // which has no tense and only spelled "Reopen" by luck.
  reopen: { imperative: "Reopen", past: "Reopened" },
  // Reopening a closed GOAL is a new version (`reopenTrack`, linked by
  // `replaces`), never the governance reopen above, nor a move back: its own
  // dotted key, so bare `reopen` keeps both its readers (2026-10-24).
  "track.reopen": {
    imperative: "Open a new version",
    past: "Opened a new version",
  },
  // A closed goal whose result must stay alive becomes an OPERATION spawned
  // from it (`startOperationFrom`) — not a reopen, not a new version: its own
  // dotted key, read by both apps' "Keep it running" door (2026-10-25).
  "track.keep_running": {
    imperative: "Keep it running",
    past: "Kept it running",
  },
  // The ONE desktop door to a Claude Code session's terminal (sessions
  // cockpit C7): it focuses, attaches or reopens it, so a dialog that waits
  // there (`needs_permission`, `needs_answer`) is one click away. Its own
  // dotted key, so bare `open` keeps its readers.
  "terminal.open": {
    imperative: "Open terminal",
    past: "Opened terminal",
  },
  // The SESSION verbs that bare tokens would misread (`SESSION_VERBS`,
  // `@synap-core/types/focus-sessions`): Stop ends a session `cancelled`
  // through the one close door; Wait on / Stop waiting on add and drop a
  // `blocked_by` edge. Dotted keys, so a bare `stop` or `release` elsewhere
  // keeps its own reading (pause, resume and rerun share their bare rows).
  "session.stop": { imperative: "Stop", past: "Stopped" },
  // A run that stopped before its last stage resumes at it (plan 7d71ddcc).
  "session.continue": { imperative: "Continue", past: "Continued" },
  "session.wait_on": { imperative: "Wait on", past: "Waited on" },
  "session.release": {
    imperative: "Stop waiting on",
    past: "Stopped waiting on",
  },
  // The owner's two answers to a delegate's counter-offer — both re-ask the
  // delegate through the participants door (`op: "add"`): with the
  // counter-offer as the commitment, or with the original one.
  "track.take_offer": {
    imperative: "Take their offer",
    past: "Took their offer",
  },
  "track.keep_ask": { imperative: "Keep my ask", past: "Kept my ask" },
  // `focus_session/orchestrate`: start ONE orchestrator over several running
  // sessions (links them, holds each on the person's yes). The proposal's verb.
  orchestrate: { imperative: "Orchestrate", past: "Orchestrated" },
  // The pod's one "Make them goals" card (founder decision D-3, 2026-10-26):
  // the retired goal / objective / OKR entities the person reviews and makes
  // goals, each through the one convert door. Plural on purpose — the single
  // entity's door stays "Make it a goal".
  "track.make_goals": {
    imperative: "Make them goals",
    past: "Made them goals",
  },
  // Pod hygiene (`profile/retire`, the cleanup pack). `retire` is a SOFT,
  // reversible hide of a kind — not a delete, so it never reads "Deleted".
  // `close` ends an idle session through the close door; `expire` takes a
  // long-waiting proposal out of the queue without applying it.
  retire: { imperative: "Retire", past: "Retired" },
  close: { imperative: "Close", past: "Closed" },
  // A goal (track) that stopped mattering — its lost ending ("Dropped").
  drop: { imperative: "Drop", past: "Dropped" },
  expire: { imperative: "Expire", past: "Expired", progressive: "Expiring" },
  // Sharing (Sites W2–W5, `services/sharing/share-service.ts`). `publish`
  // above is reused for putting a record on the public web — one word for one
  // act, whether it finishes a draft or opens a record to strangers. `unshare`
  // and `unpublish` NARROW (reversible: sharing again restores access);
  // `revoke` is PERMANENT (0276: a revoked link row is frozen, sharing again
  // mints a new one), so it must never be rendered as "Unshared". `redeem` is a
  // signed-in person turning a link into a guest membership.
  share: { imperative: "Share", past: "Shared" },
  unshare: { imperative: "Unshare", past: "Unshared" },
  unpublish: { imperative: "Unpublish", past: "Unpublished" },
  revoke: { imperative: "Revoke", past: "Revoked", progressive: "Revoking" },
  redeem: { imperative: "Redeem", past: "Redeemed" },
  // Governed space operations (R8a/P1). `move` is emitted by
  // `entities.moveToWorkspace` (audit `entity.move`) and titles a move
  // proposal; `rename` titles a space rename; `grant_access` is the stored
  // proposalType of `profiles.grantAccess` — a person reads it as SHARING a
  // kind with another space, so it wears `share`'s words, not "Grant access".
  // Without rows the past mood fell through to `humanizeToken` ("Move").
  move: { imperative: "Move", past: "Moved" },
  rename: { imperative: "Rename", past: "Renamed" },
  grant_access: { imperative: "Share", past: "Shared" },
  // `profile.change_scope` (D13): a kind's scope / grants / entity placement
  // changed. One word so "<verb> <noun>" reads "Rescope kind"; humanize had no
  // past tense ("Change scope" on a receipt).
  change_scope: { imperative: "Rescope", past: "Rescoped" },
  // D7 — a trusted service (the Control Plane) asking the pod owner for more
  // access than its pinned grant (`trusted_issuer.widen_scopes`). Reads
  // "Widen access for Trusted issuer "…"" with the preposition below; humanize
  // had no past tense ("Widen scopes" on a receipt).
  widen_scopes: { imperative: "Widen access", past: "Widened access" },
  // Filing EXISTING records into a project (`project/file_entities`) and
  // taking them back out (a `belongs_to_project` link delete). One verb pair
  // for the act a person names "filing"; never "Link"/"Delete".
  file_entities: { imperative: "File", past: "Filed" },
  // A computer's ask that an agent already working on it also wear a role
  // (`agent/wear_role`, 0530). With the preposition below it reads "Add a
  // role for "Claude Code on devbox"": the role itself is the reading's body.
  wear_role: { imperative: "Add a role", past: "Added a role" },
  // An agent's held-writes pack (`agent/held_writes`, past its daily write
  // ceiling): a state the writes are in, not a verb a person performs, so both
  // moods read the same. Titled as a LEAD (`ACTION_TITLE_LEADS`): "Writes held
  // for review: Claude Code, 2026-10-27, 12 items" — never "Held writes Agent".
  held_writes: {
    imperative: "Writes held for review",
    past: "Writes held for review",
  },
  // Filing a captured record (a capture chip's accept): the proposal it was
  // becomes the thing. "File" on the button, "Filed" on the chip and receipt.
  file: {
    imperative: "File",
    past: "Filed",
    progressive: "Filing",
    present: "Files",
  },
  unfile_entities: { imperative: "Unfile", past: "Unfiled" },
  // An agent's proposal to organise the person's Library (`library/organize`:
  // groups, their items, notes, target space, a build request).
  organize: { imperative: "Organize", past: "Organized" },
  // Server-side dev-loop HUMAN GATES (`dev.plan_approval` /
  // `dev.deploy_approval`). Verbs are matched on the LAST dotted segment, so
  // these keys resolve the full proposal types. They are NOT bare "approve":
  // "Approve" alone is the decision VERB every proposal card already shows on
  // its button, so a gate labelled "Approve" would read "Approve · Approve" and
  // lose the only word that says WHICH gate a person is standing at. Both moods
  // matter — the button asks, the session receipt reports.
  plan_approval: { imperative: "Approve plan", past: "Approved plan" },
  deploy_approval: { imperative: "Approve deploy", past: "Approved deploy" },
  // A playbook STAGE GATE (`playbook.stage_gate`, changeType `stage_gate`):
  // the person agrees to a session entering a stage. Like the dev gates, not
  // bare "Approve"; titled as a LEAD (`ACTION_TITLE_LEADS`) whose name is the
  // stage and the thing ("Approve stage: Send proposal for EU deal"), never
  // "Stage gate Job" (finding 8f2dee79).
  stage_gate: { imperative: "Approve stage", past: "Approved stage" },
  // Document-edit proposal types (`DOCUMENT_PATCH_PROPOSAL_TYPES` + the legacy
  // `ai_edit`), filed against an EXISTING document by the pod's patch door.
  // Without rows they humanized to "Section update" / "Ai edit" and composed
  // `Section update Document "…"` — a noun where the verb belongs. Like the
  // dev gates above, a verb that names the PART it acts on carries that noun,
  // and `ACTION_OBJECT_PREPOSITIONS` joins it to the document it lives in.
  section_update: { imperative: "Edit section", past: "Edited section" },
  session_narrative_update: {
    imperative: "Update narrative",
    past: "Updated narrative",
  },
  // D4: a living document's bound refresher rewriting its own AI sections.
  refresher_section_update: {
    imperative: "Refresh section",
    past: "Refreshed section",
  },
  ai_edit: { imperative: "Edit", past: "Edited" },
  // `user_edit` is a PERSON's suggested change to a document, reviewed like
  // any other proposal — so it reads as a suggestion, not as an edit made.
  user_edit: { imperative: "Suggest edit", past: "Suggested edit" },

  // Account setup / landing page verbs
  provision: { imperative: "Provision", past: "Provisioned" },
  download: { imperative: "Download", past: "Downloaded" },
  sign_in: { imperative: "Sign in", past: "Signed in" },
  start: { imperative: "Start", past: "Started" },
  check: { imperative: "Check", past: "Checked" },
  compare: { imperative: "Compare", past: "Compared" },
  see: { imperative: "See", past: "Seen" },
  open: { imperative: "Open", past: "Opened" },
  // Putting a record on a playbook's ordered pin list, and taking it off.
  // The button is imperative; a receipt of the act is past. `humanizeToken`
  // has no tense, so without these rows both moods render "Pin" / "Unpin".
  pin: { imperative: "Pin", past: "Pinned" },
  unpin: { imperative: "Unpin", past: "Unpinned" },
  // The lens row verbs (`@synap-core/types/lens`): an owed slot is ANSWERED,
  // a finished session is REVIEWED, an AI suggestion is DISMISSED. Without
  // these rows `humanizeToken` spells the button right and the receipt wrong
  // ("Answer" for an act already done).
  answer: { imperative: "Answer", past: "Answered" },
  // An owed slot whose blocker is a choice only the person can make: its
  // verb says DECIDE, as its reason mark says "Decision" (the row's door is
  // still the answer's — `LensVerb.action` stays `answer`).
  decide: { imperative: "Decide", past: "Decided" },
  review: { imperative: "Review", past: "Reviewed" },
  dismiss: { imperative: "Dismiss", past: "Dismissed" },
  // The focus verbs (`lensFocus`, `@synap-core/types/lens`): a criterion the
  // reader judges not met is SENT BACK (the scorecard's negative half beside
  // `accept`); a working agent is MESSAGED from its room; a finished track step
  // MOVES ON. Humanized, the receipts would read "Send back" / "Move on".
  send_back: { imperative: "Send back", past: "Sent back" },
  // A DELEGATE's answer to a goal commitment (`TRACK_COMMITMENT_MOVES`,
  // `@synap-core/types/units`: accept · counter · decline · report_impossible
  // — accept and decline are rows above), and the owner's ACKNOWLEDGE of a
  // report. `track-participant-words` tests hold every move to a row here.
  counter: { imperative: "Counter", past: "Countered" },
  report_impossible: {
    imperative: "Report impossible",
    past: "Reported impossible",
  },
  acknowledge: { imperative: "Acknowledge", past: "Acknowledged" },
  message: { imperative: "Message", past: "Messaged" },
  move_on: { imperative: "Move on", past: "Moved on" },
  // CONNECTION lifecycle (`@synap-core/types/membrane`, the Connected page).
  // `revoke` / `expire` / `reconnect` / `approve` live above; these are the
  // verbs the connection action rules and lifecycle events add.
  //
  // `rotate` is what the key door does (`api_keys` revoke-and-reissue) — a
  // person reads it as REPLACING the key, so an `apiKey.rotate` event reads
  // "Replaced API key". "Rotated" is operator jargon.
  rotate: { imperative: "Replace", past: "Replaced", progressive: "Replacing" },
  sync: { imperative: "Sync", past: "Synced", progressive: "Syncing" },
  issue: { imperative: "Issue", past: "Issued", progressive: "Issuing" },
  // A verb that names the part it acts on carries the noun (like
  // `section_update`): the button on an app's page says WHAT it issues.
  issue_key: {
    imperative: "Issue key",
    past: "Issued key",
    progressive: "Issuing key",
  },
  // The NEGATIVE answer to a connection asking for access. Not `reject`: the
  // review card of an `app/connect` request is a request for reach, and the
  // founder's card reads "Approve · Decline".
  decline: {
    imperative: "Decline",
    past: "Declined",
    progressive: "Declining",
  },
  // The person's NO to an agent's ask, on every mode (founder, 16 Nov 2026,
  // plan d717d6ac §3): the stored answer is `{ type: "declined" }`
  // (`@synap-core/types/ask`). Not `decline` (a connection asking for reach)
  // and not `reject` (a proposal): the ask closes as refused, the reason goes
  // to the agent, nothing is handed over.
  refuse: {
    imperative: "Refuse",
    past: "Refused",
    progressive: "Refusing",
  },
  // Cutting a connection's sign-in (an account, a channel, an agent's keys).
  // Reversible by connecting again — never "Deleted".
  disconnect: {
    imperative: "Disconnect",
    past: "Disconnected",
    progressive: "Disconnecting",
  },
  // The revoked connection's last act (founder decision 4): it hides the row
  // for good; its history is kept.
  remove_for_good: {
    imperative: "Remove for good",
    past: "Removed for good",
    progressive: "Removing",
  },
  // Lifecycle event lines (`events/connection-lines.ts`). An app's
  // `app.request` is it ASKING FOR ACCESS — "Requested" names nothing.
  request_access: {
    imperative: "Ask for access",
    past: "Asked for access",
    progressive: "Asking for access",
  },
  // An agent posed a question on a session slot (`slot_asked`); the person
  // marked a slot they owed as done (`slot_attested`); a message was posted
  // into a channel (`channel_message.created`).
  ask: { imperative: "Ask", past: "Asked", progressive: "Asking" },
  attest: { imperative: "Mark done", past: "Marked done" },
  // The person's "Not mine" on a slot an agent handed them
  // (`focus_session.slot_handed_back`): the slot is the agent's again,
  // unanswered. Not an answer and not a refusal.
  hand_back: { imperative: "Hand back", past: "Handed back" },
  post: { imperative: "Post", past: "Posted", progressive: "Posting" },
  see_failure: { imperative: "See what failed", past: "Saw what failed" },
  turn_on: {
    imperative: "Turn on",
    past: "Turned on",
    progressive: "Turning on",
  },
  add_again: { imperative: "Add again", past: "Added again" },
  cancel: {
    imperative: "Cancel",
    past: "Cancelled",
    progressive: "Cancelling",
  },
  set_notifications: {
    imperative: "Set notifications",
    past: "Set notifications",
  },
  // Proposal cards (wave 5): a pure external tool call reads "Call · Tool
  // ⟨name⟩" (humanize had no past: a receipt said "Call"), and a space brief
  // edit reads "Set brief" — the verb names the part it sets, like
  // `section_update`.
  call: { imperative: "Call", past: "Called", progressive: "Calling" },
  set_brief: { imperative: "Set brief", past: "Set brief" },
  // An agent's space grant riding a track create (wave 5, decision 4): the
  // access section reads "Grant · access" / "Granted".
  grant: { imperative: "Grant", past: "Granted", progressive: "Granting" },
  // Library: run a reader on a kept link again (or with another reader). The
  // button asks "Read again"; the receipt says it was "Read".
  read_again: { imperative: "Read again", past: "Read" },
  // The design door (`design.apply`, matched on its last segment): an
  // agent's ops applied to a design. Humanized, the receipt said "Apply".
  apply: { imperative: "Apply", past: "Applied" },
  // A board change (`whiteboard/update_shapes`, `delete_shapes`): without rows
  // the proposalType humanized to "Update shapes" in every language, composed
  // `Update shapes Whiteboard "…"`. Like `section_update`, the verb names the
  // PART it acts on, and `ACTION_OBJECT_PREPOSITIONS` joins it to its board.
  update_shapes: { imperative: "Update shapes", past: "Updated shapes" },
  delete_shapes: { imperative: "Delete shapes", past: "Deleted shapes" },
  // Many records removed with one approval (`entity/delete_pack`).
  delete_pack: { imperative: "Delete records", past: "Deleted records" },
  // An account cut at its provider (`connection/delete_account`,
  // `messaging/delete_account`): the door's token carries `delete` for the
  // floor, the person reads what happens (the `disconnect` rule above).
  delete_account: { imperative: "Disconnect", past: "Disconnected" },
} satisfies Readonly<Record<string, ActionVerb>>;

export const ACTION_VERBS: Readonly<Record<string, ActionVerb>> =
  ACTION_VERB_ROWS;

/** The curated verbs' rows, exactly typed: the keys of the `action.*` catalog. */
export type ActionVerbRows = typeof ACTION_VERB_ROWS;

/**
 * Metadata key for the ordered subject ids a pinned playbook consumes from
 * the front. The strategy object (`inputStrategy.kind === "pinned"`) is
 * reconciled from the template; this list is the owner's and must stay on
 * `metadata` so a template update cannot wipe it.
 */
export const PINNED_ENTITY_IDS_KEY = "pinnedEntityIds";

/** A pin list refuses a longer write. Runtime reads stop at the same cap. */
export const PIN_LIST_CAP = 50;

/**
 * Verbs that already name the PART they act on ("Edit section") take a
 * preposition before the object they act WITHIN, so a title reads
 * `Edit section in Document "Plan"` rather than `Edit section Document "Plan"`.
 * Keyed like {@link ACTION_VERBS} (whole token, then last dotted segment).
 */
export const ACTION_OBJECT_PREPOSITIONS: Readonly<Record<string, string>> = {
  section_update: "in",
  session_narrative_update: "of",
  refresher_section_update: "in",
  widen_scopes: "for",
  wear_role: "for",
  bindcredential: "for",
  unbindcredential: "for",
  update_shapes: "in",
  delete_shapes: "in",
} satisfies Readonly<Record<string, TitlePreposition>>;

/**
 * The prepositions a title or a button may carry. Each has its own messages
 * (`vocabulary.title.<mood>.<preposition>`), since another language contracts
 * or reorders them ("du document", "dans la session"): a new one is a type
 * error until its messages exist.
 */
type TitlePreposition = "in" | "of" | "for";

/**
 * Actions whose title is a LEAD, `<verb>: <name>`, with no kind noun: the
 * object is a batch the name describes, not a record of a kind ("Writes held
 * for review: Claude Code, 2026-10-27, 12 items"), or a stage gate whose
 * name says the stage and the thing. Keyed like {@link ACTION_VERBS} (whole
 * token, then its last dotted segment: `playbook.stage_gate`).
 */
export const ACTION_TITLE_LEADS: ReadonlySet<string> = new Set([
  "held_writes",
  "stage_gate",
]);

function isTitleLead(action: string): boolean {
  const key = action.toLowerCase();
  const tail = key.includes(".") ? key.slice(key.lastIndexOf(".") + 1) : key;
  return ACTION_TITLE_LEADS.has(key) || ACTION_TITLE_LEADS.has(tail);
}

function resolveActionPreposition(action: string | null | undefined): string {
  if (!action) return "";
  const key = action.toLowerCase();
  const tail = key.includes(".") ? key.slice(key.lastIndexOf(".") + 1) : key;
  return (
    ACTION_OBJECT_PREPOSITIONS[key] ?? ACTION_OBJECT_PREPOSITIONS[tail] ?? ""
  );
}

/**
 * The human verb for an action token, in the requested mood.
 * Unknown tokens humanize rather than leak (`"declare_source"` → "Declare source").
 */
export function resolveActionLabel(
  action: string | null | undefined,
  mood: VerbMood = "imperative",
  locale?: Locale
): string {
  if (!action) return "";
  const row = actionRow(action);
  if (!row) return humanizeToken(action);
  return (
    translatedWord(`action.${row.token}.${mood}`, catalogLocaleOf(locale)) ??
    row.verb[mood]
  );
}

/** The curated row an action token resolves to (whole token, then its last dotted segment). */
function actionRow(
  action: string
): { token: string; verb: ActionVerb } | undefined {
  const key = action.toLowerCase();
  const tail = key.includes(".") ? key.slice(key.lastIndexOf(".") + 1) : key;
  if (Object.hasOwn(ACTION_VERBS, key)) {
    return { token: key, verb: ACTION_VERBS[key]! };
  }
  if (Object.hasOwn(ACTION_VERBS, tail)) {
    return { token: tail, verb: ACTION_VERBS[tail]! };
  }
  return undefined;
}

/**
 * What a pending choice does, said of the thing ("Updates", "Links") — the
 * caption under a row whose action is decided but not yet taken. A row
 * without a curated `present` keeps its imperative rather than guessing a
 * conjugation nobody curated.
 */
export function resolveActionPresent(
  action: string | null | undefined,
  locale?: Locale
): string {
  if (!action) return "";
  const row = actionRow(action);
  if (row?.verb.present === undefined) {
    return resolveActionLabel(action, "imperative", locale);
  }
  return (
    translatedWord(`action.${row.token}.present`, catalogLocaleOf(locale)) ??
    row.verb.present
  );
}

/**
 * The in-flight verb for an action token — the busy label of the button that
 * started it ("Rejecting"). A row without a curated `progressive` keeps its
 * imperative: the button goes on naming what it does while its spinner says
 * it is doing it, rather than guessing a tense nobody curated.
 */
export function resolveActionProgressive(
  action: string | null | undefined,
  locale?: Locale
): string {
  if (!action) return "";
  const row = actionRow(action);
  if (row?.verb.progressive === undefined) {
    return resolveActionLabel(action, "imperative", locale);
  }
  return (
    translatedWord(
      `action.${row.token}.progressive`,
      catalogLocaleOf(locale)
    ) ?? row.verb.progressive
  );
}

/** Which end of a lineage edge the reader is standing on. */
export type LineageDirection = "incoming" | "outgoing";

/**
 * Lineage edge labels — how "what made this / what this made" reads.
 *
 * Keyed by the lineage relation, read from the FOCUSED object's side:
 *   - `produced` — the `document --produced--> entity` link. On the entity
 *     (incoming) it reads "Made from" the capture; on the capture (outgoing)
 *     it reads "Made" the entity.
 *   - `rerun` — a rerun session is `spawned_from` the run it replays. Keyed
 *     `rerun`, not `spawned_from`: a plain fork is also `spawned_from`, and
 *     only a reader that knows the child is a rerun (its run manifest) may
 *     call it "Rerun of".
 *
 * A direction with no curated label humanizes, never leaks.
 */
export const LINEAGE_EDGE_LABELS: Readonly<
  Record<string, Readonly<Partial<Record<LineageDirection, string>>>>
> = {
  produced: { incoming: "Made from", outgoing: "Made" },
  rerun: { outgoing: "Rerun of" },
  // `X --blocked_by--> Y`, the ONE dependency edge (any unit-of-work kinds).
  // From Y's side the forward words would be wrong: Y BLOCKS X.
  blocked_by: { outgoing: "Blocked by", incoming: "Blocks" },
  // `A --replaces--> B`: "this step replaces that one".
  replaces: { outgoing: "Replaces", incoming: "Replaced by" },
  // `X --serves--> G`: a session or a sub-goal does its work FOR goal G.
  serves: { outgoing: "Serves", incoming: "Served by" },
  // `G --advances--> W`: goal G moves space W (a space its project uses).
  advances: { outgoing: "Advances", incoming: "Advanced by" },
  // ── Every other stored `links` type, read from its TO end ────────────────
  // Without these an incoming edge showed its FORWARD word ("Targets") plus a
  // reversed-arrow mark. Read as "<focus> <label> <row>": the row is the
  // edge's FROM end. The outgoing reading humanizes (it is already right).
  // `connections` asserts every `LINK_EDGE_ROLES` key has one, so a new link
  // type cannot fall back to the reversed mark unnoticed.
  grants: { incoming: "Granted by" },
  requires: { incoming: "Required by" },
  // session|track --instantiated_from--> playbook: the method ran as it.
  instantiated_from: { incoming: "Ran as" },
  used: { incoming: "Used by" },
  targets: { incoming: "Targeted by" },
  // tool → capability, session|track → track|project: the whole includes it.
  member_of: { incoming: "Includes" },
  feeds: { incoming: "Fed by" },
  promoted_to: { incoming: "Promoted from" },
  provided_by: { incoming: "Provides" },
  about: { incoming: "Subject of" },
  documents: { incoming: "Documented by" },
  concerns: { incoming: "Concerned by" },
  activates: { incoming: "Activated by" },
  // Incoming ONLY: a plain fork is also `spawned_from`, so the outgoing side
  // must stay "Spawned from" — only `rerun` may say "Rerun of".
  spawned_from: { incoming: "Spawned" },
  provides_credential: { incoming: "Credential from" },
  uses: { incoming: "Used by" },
  // participant(agent) --dispatched_via--> tool: how the pod hands that agent
  // work. From the tool's side the row is the agent it dispatches.
  dispatched_via: { outgoing: "Dispatched through", incoming: "Dispatches" },
  // participant(agent) --assigned_to--> playbook|profile|project|workspace:
  // the agent that takes that work by default.
  assigned_to: { outgoing: "Assigned to", incoming: "Assigned agent" },
  // session --orchestrated_by--> session: coordinated by that orchestrator.
  orchestrated_by: { outgoing: "Orchestrated by", incoming: "Orchestrates" },
  // capability(add-on) --extends--> capability(base) (founder decision D6):
  // the add-on runs through its base. From the base's side the row is the
  // add-on that extends it.
  extends: { outgoing: "Add-on of", incoming: "Extended by" },
  // <anchor> --attaches--> view|document|cell_instance: a screen
  // put on the object. From the surface's side the row is the object it is on.
  attaches: { outgoing: "Shows", incoming: "Shown on" },
};

export function resolveLineageEdgeLabel(
  edge: string | null | undefined,
  direction: LineageDirection
): string {
  if (!edge) return "";
  return (
    LINEAGE_EDGE_LABELS[edge.toLowerCase()]?.[direction] ?? humanizeToken(edge)
  );
}

/**
 * Object-kind nouns the kind registry does NOT model.
 *
 * The noun SSOT is `OBJECT_KINDS` + `OBJECT_KIND_ALIASES` in `./object-kinds`
 * — ONE table, in this package, re-exported by `@synap-core/object-registry`
 * for the frontend. This map is NOT a second table: it is the short tail of
 * BACKEND-ONLY subject types that never appear on a rendered surface as an
 * object (so they have no icon/color identity) yet still have to be titled in
 * a proposal, and whose display name is not their humanized slug.
 *
 * Anything the registry DOES model resolves through it — never duplicate a
 * registry kind here; that is exactly the fork this consolidation removed.
 */
const OBJECT_NOUN_ROWS = {
  relation_def: "Relation type",
  mcp: "MCP server",
  api_key: "API key",
  ssh_key: "SSH key",
  // An AI service registered on the pod (`intelligenceRegistry`), and a
  // vault secret: named by the presence words (`SENSITIVE_ACTION_TOKENS`).
  intelligence_service: "AI service",
  hands_off_window: "Hands-off window",
  secret: "Secret",
  env_variable: "Environment variable",
  url: "Page",
  // Humanizing this event domain to "Proactive" loses its subject — the AI is
  // what's proactive here (an unprompted post/action), not a generic quality.
  // Ported from event-renderer's local `DOMAIN_NAMES` map, which the vocabulary
  // consolidation narrowed to grouping-only (see `renderers.tsx`).
  proactive: "Proactive AI",
  // Sharing (Sites). A SHARE LINK (a `resource_shares` row with audience
  // `link`, redeemed into a guest membership) is NOT a `link` — `link` is the
  // canonical noun of a RELATION (`relation` → `link` in OBJECT_KIND_ALIASES).
  // Its own key keeps the two apart: `share_link` → "Share link", `link` /
  // `relation` → "Link". Never alias one to the other.
  share_link: "Share link",
  // A person outside the workspace who was given access to one project
  // (`project_members.role = 'guest'`) — or who filed through a public form.
  guest: "Guest",
  // A public form (a `tools` row carrying `metadata.form`, W4) and what a
  // stranger sends through it. Neither is a registry kind: a form renders as
  // its tool, a submission as the proposal / record it became.
  form: "Form",
  submission: "Submission",
  // A project sitting inside another (founder model, 22 Dec 2026): not a
  // registry kind, so a person never reads "Project" for it.
  sub_project: "Sub-project",
  // A property DEFINITION (`property_def` → `property` in OBJECT_KIND_ALIASES)
  // is a "Field" to the person — `retire_field`, "the new field in
  // `properties[]`" (skills/synap). Without this row it humanized to
  // "Property" and proposals read `Retire Property "x"`. It keys the alias
  // TARGET, so `property`, `property_def` and `property_defs` all land here.
  property: "Field",
  // A pod `ui-design` (the design canvas kind): the acronym is the one thing
  // the sentence-caser cannot know, so it humanized to "Ui design".
  "ui-design": "UI design",
  // The Project Management `okr` kind ("Make it a goal" names it in the
  // proposal it files): an acronym again — it humanized to "Okr".
  okr: "OKR",
  // One VERB of a capability (`capabilities.verbs[]`, the thing an agent runs
  // by `verbId`): "Action" names this and only this, everywhere (founder,
  // 2026-10-30, decision 79f5b7a2). Not a registry kind (a capability's verbs
  // are not objects of their own), so it is a backend-only noun: the one door
  // `resolveObjectNoun("verb")` answers, never `TOOL_KIND_LABELS`, which names
  // the capability ("Capability") a verb belongs to.
  verb: "Action",
  // The D3 nouns of making and connecting (founder, 2026-10-31, decision
  // 985a59a8, plan appendix dd15a7b0 M5). None is a registry kind: each names
  // an object the registry has no row for, so each is a backend-only noun.
  // (A skill rule, "Rule", became a registry kind with Know-how, 11 Dec 2026.)
  // Something you open IN Synap (a built-in surface, a space's own front end:
  // CRM, Calendar). The outside software holding a grant is the `application`
  // kind, "Connected app" (N4).
  app: "App",
  // A person's link to an outside service (a provider connection): "Account"
  // (N8), never Connection, Connector or Integration.
  connection: "Account",
  // A `profile` of kind `kind` is a "Kind" (N10): Data types, Schema, Profiles
  // and Structure all retire.
  profile: "Kind",
  // A card bound to a kind's slot (a renderer binding) is a "Display" (N2).
  // Renderer stays an engine word.
  renderer: "Display",
  // A renderer BUNDLE as a package (`RENDERER_BUNDLE_KIND`, decision
  // d69849d3: a pod holds several "packs"): what a `market.install` of one
  // asks the person to install. Humanized it read "Renderer bundle", and its
  // install request read "Install Tool" (finding bc420849).
  "renderer-bundle": "Renderer pack",
  // "Room" is the conversation only; the intake review is a "Review" (DP8,
  // plan appendix e7308ad5).
  room: "Room",
  review: "Review",
  // The intake type (`INTAKE_TYPES`) a code host brings in: "What comes in:
  // Code activity". A mass noun: one and several read the same. Generic on
  // purpose (rules/agnostic-backend): a code host's package names its own
  // pull requests and checks in its words, never this door.
  "code-activity": "Code activity",
  // One devbox gate job a session ran (`devboxJobs` on the session read,
  // backend#637): what a person reads as "its test runs", never a job's name
  // (D-R4). Humanized it read "Test run" in every locale.
  test_run: "Test run",
  // A session that coordinates several running sessions (founder decision D5,
  // plan b38bc224): it reads their rooms, posts one merged plan, and holds
  // each until the person's yes. A session by kind, but the person names it
  // by its role ("Start an orchestrator"); `orchestrated_by` is its edge.
  orchestrator: "Orchestrator",
  // The surface bodies the registry has no kind for (`SurfaceBody`,
  // `@synap-core/types/surfaces`): an object's Surfaces list names each by
  // its body (`surfaceBodyLabel`). A `view` row of type bento or whiteboard,
  // a `document` of type html, a published Site.
  html: "HTML artifact",
  bento: "Bento",
  whiteboard: "Whiteboard",
  site: "Site",
  // The kinds of a device (`DEVICE_KINDS`, `@synap-core/types/device-manifest`)
  // that the registry has no kind for: the Devices page names a device's kind
  // through `resolveObjectNoun(kind)`. `computer` is an alias of `machine`
  // (OBJECT_KIND_ALIASES): one word for a computer.
  vm: "Virtual machine",
  container: "Container",
  cloud_server: "Cloud server",
  storage: "Storage",
  phone: "Phone",
  printer: "Printer",
  camera: "Camera",
  sensor: "Sensor",
  // `other` keeps the word it humanized to, so no other "other" token reads
  // differently; only its French is new.
  other: "Other",
  // The subjects a person gives a machine or an agent from the key editor
  // (`GRANT_SUBJECT_CATALOG`, Access in pod admin P0, 29 Nov 2026) that the
  // registry has no kind for. Each humanized to the same English before; the
  // row gives it its French.
  // A role worn by a record (the `facet` subject, "Users see Role, not
  // Facet"). Not the `role` grant subject's stored role definitions' kind.
  role: "Role",
  // What is installed on a person's computers (`installations`, 0409).
  installation: "Installation",
  // A person's own settings and what they last opened (`user_preferences`).
  preference: "Preference",
  // The `skill` grant subject: the instructions an agent loads (and the runs
  // of a box skill). The `skill` KIND reads "Tool" (founder D2), as does the
  // `tool` subject (integrations), so a permission row needs the word the
  // detail page uses (`TOOL_KIND_PLURALS`): "Skills".
  agent_skill: "Skill",
  // The `perf` grant subject (`perf.read`): what the pod measured of its own
  // load. The request page shows a permission by its noun alone.
  perf: "Performance report",
  // The kinds a service business keeps (quotes, bills, jobs, saved text), which
  // a pod app asks for by name: a pod names them its own way, but a plain word
  // must exist in every language so a consent never humanizes a slug.
  estimate: "Estimate",
  invoice: "Invoice",
  engagement: "Engagement",
  snippet: "Snippet",
  // A reference whose kind the author did not write (`[[<id>|Ana]]`, the
  // `object` marker kind of markdown-core): until the lookup names it, an
  // unlabelled one reads as this noun. It humanized to "Object" before; the
  // row gives it its French.
  object: "Object",
} satisfies Readonly<Record<string, string>>;

export const OBJECT_NOUNS: Readonly<Record<string, string>> = OBJECT_NOUN_ROWS;

/** The backend-only nouns' rows, exactly typed: part of the `kind.*` catalog. */
export type ObjectNounRows = typeof OBJECT_NOUN_ROWS;

/**
 * The plural of each backend-only noun, curated like the registry's
 * `labelPlural` (they used to be the singular run through English suffix
 * rules). Keyed by every {@link OBJECT_NOUNS} row: a noun without its plural
 * stops the build.
 */
export const OBJECT_NOUN_PLURALS: Readonly<
  Record<keyof ObjectNounRows, string>
> = {
  relation_def: "Relation types",
  mcp: "MCP servers",
  api_key: "API keys",
  ssh_key: "SSH keys",
  intelligence_service: "AI services",
  hands_off_window: "Hands-off windows",
  secret: "Secrets",
  env_variable: "Environment variables",
  url: "Pages",
  proactive: "Proactive AIs",
  share_link: "Share links",
  guest: "Guests",
  form: "Forms",
  submission: "Submissions",
  sub_project: "Sub-projects",
  property: "Fields",
  "ui-design": "UI designs",
  okr: "OKRs",
  verb: "Actions",
  app: "Apps",
  connection: "Accounts",
  profile: "Kinds",
  renderer: "Displays",
  "renderer-bundle": "Renderer packs",
  room: "Rooms",
  review: "Reviews",
  "code-activity": "Code activity",
  test_run: "Test runs",
  orchestrator: "Orchestrators",
  html: "HTML artifacts",
  bento: "Bentos",
  whiteboard: "Whiteboards",
  site: "Sites",
  vm: "Virtual machines",
  container: "Containers",
  cloud_server: "Cloud servers",
  storage: "Storage",
  phone: "Phones",
  printer: "Printers",
  camera: "Cameras",
  sensor: "Sensors",
  other: "Others",
  role: "Roles",
  installation: "Installations",
  preference: "Preferences",
  agent_skill: "Skills",
  perf: "Performance reports",
  estimate: "Estimates",
  invoice: "Invoices",
  engagement: "Engagements",
  snippet: "Snippets",
  object: "Objects",
};

// A backend-only noun never shares a slug with a registry kind: both live in
// the one `kind.<slug>` namespace of the catalog.
type _NounsApart =
  Extract<keyof ObjectNounRows, keyof ObjectKindRows> extends never
    ? true
    : never;
const _nounsApart: _NounsApart = true;
void _nounsApart;

/**
 * The human noun for an object kind / target type.
 *
 * Resolution order: backend-only tail → the ONE alias table
 * (`focus_session` → `session`, `relation` → `link`) → the registry's curated
 * label → {@link humanizeToken}, which is always safe. Nothing can leak a raw
 * token, and there is exactly one place a kind's name is decided.
 */
export function resolveObjectNoun(
  kind: string | null | undefined,
  locale?: Locale
): string {
  if (!kind) return "";
  const slug = nounSlot(kind);
  if (slug === null) return humanizeToken(canonicalKind(kind));
  return (
    translatedWord(`kind.${slug}.one`, catalogLocaleOf(locale)) ??
    englishNoun(slug).one
  );
}

/**
 * A name with the word for what it is, set apart so the two never read as one
 * name: "Goal: Train twice a week", « Objectif : … ». For a row where a space,
 * a project and a goal can stand in the same place.
 */
export function nameWithKind(
  kind: string,
  name: string,
  locale?: Locale
): string {
  return sentences(catalogLocaleOf(locale))("vocabulary.nameWithKind", {
    ...nounParams(resolveNoun(kind, locale)),
    name,
  });
}

/**
 * The English words a kind was called before a rename (`formerLabels` on its
 * registry row), to RECOGNISE durable stored text that still spells them
 * (never to show them). Empty for a kind never renamed or unknown.
 */
export function resolveFormerObjectNouns(
  kind: string | null | undefined
): readonly string[] {
  if (!kind) return [];
  return OBJECT_KINDS[canonicalKind(kind)]?.formerLabels ?? [];
}

function canonicalKind(kind: string): string {
  const key = kind.toLowerCase();
  return Object.hasOwn(OBJECT_KIND_ALIASES, key)
    ? OBJECT_KIND_ALIASES[key]!
    : key;
}

/**
 * The catalog slug a kind resolves to, in the noun door's order: a
 * backend-only noun under its own key, then the alias table, then the
 * registry, then a backend-only noun under the alias target. Null when no
 * table names it (it humanizes).
 */
function nounSlot(kind: string): string | null {
  const key = kind.toLowerCase();
  if (Object.hasOwn(OBJECT_NOUNS, key)) return key;
  const canonical = canonicalKind(kind);
  if (Object.hasOwn(OBJECT_KINDS, canonical)) return canonical;
  if (Object.hasOwn(OBJECT_NOUNS, canonical)) return canonical;
  return null;
}

/**
 * Does the vocabulary hold a noun for this kind? A kind it does not name is
 * one a person defined: its words are the pod's own (`kindNames`).
 */
export function hasVocabularyNoun(kind: string | null | undefined): boolean {
  return !!kind && nounSlot(kind) !== null;
}

/** A catalog slug's English forms, from its table row. */
function englishNoun(slug: string): { one: string; other: string } {
  if (Object.hasOwn(OBJECT_NOUNS, slug)) {
    return {
      one: OBJECT_NOUNS[slug]!,
      other: OBJECT_NOUN_PLURALS[slug as keyof ObjectNounRows],
    };
  }
  const def = OBJECT_KINDS[slug]!;
  return { one: def.label, other: def.labelPlural };
}

/**
 * A kind's noun WITH its grammar, in `locale` (else the ambient catalog
 * locale) — what a sentence agrees with, through {@link nounParams}.
 *
 * A kind the catalog of that locale does not name (a kind a person defined,
 * an uncurated token) keeps its English words with gender `n`: French then
 * takes its neutral phrasing ("Élément créé : Recette"). In English the
 * gender is always `n`, and `elides` says the noun takes "an".
 */
export function resolveNoun(
  kind: string | null | undefined,
  locale?: Locale
): Noun {
  const loc = catalogLocaleOf(locale);
  const slug = kind ? nounSlot(kind) : null;
  if (slug !== null && loc !== "en") {
    const translated = translatedNoun(slug, loc);
    if (translated) return translated;
  }
  const one = resolveObjectNoun(kind, "en");
  return {
    one,
    other: resolveObjectNounPlural(kind, "en"),
    gender: "n",
    elides: takesAn(one),
  };
}

/**
 * The noun of a RECORD's kind, with its grammar. A profile may carry the slug
 * of one of the pod's own objects ({@link OBJECT_KINDS}): `track` is a song in
 * a music space and a goal's token in the pod, so {@link resolveNoun} said
 * "Delete 6,379 goals" of songs. A record's kind is said by its own name:
 * `name` (the profile's display name) when the caller has it, else its slug.
 * The table's word, translated, is used only when it is that same word.
 *
 * Use it wherever the token is a profile slug. An object of the pod (a real
 * goal) keeps {@link resolveNoun} / {@link resolveObjectNoun}.
 */
export function resolveRecordNoun(
  kind: string | null | undefined,
  opts: { name?: string | null; locale?: Locale } = {}
): Noun {
  const own = opts.name?.trim() || humanizeToken(kind ?? "");
  const table = resolveObjectNoun(kind, "en");
  const curated = !opts.name?.trim() && isRecordRow(kind);
  if (!kind || curated || table.toLowerCase() === own.toLowerCase())
    return resolveNoun(kind, opts.locale);
  return {
    one: own,
    other: pluralizeFallback(own),
    gender: "n",
    elides: takesAn(own),
  };
}

/** Does the registry's row for this token describe records (`category: entity`)? */
function isRecordRow(kind: string | null | undefined): boolean {
  return !!kind && OBJECT_KINDS[canonicalKind(kind)]?.category === "entity";
}

/** {@link resolveRecordNoun}'s word, singular. */
export function resolveRecordKind(
  kind: string | null | undefined,
  locale?: Locale
): string {
  return resolveRecordNoun(kind, { locale }).one;
}

/** {@link resolveRecordNoun}'s word, plural. */
export function resolveRecordKindPlural(
  kind: string | null | undefined,
  locale?: Locale
): string {
  return resolveRecordNoun(kind, { locale }).other;
}

/** English: "an" before a noun that starts with a vowel letter (the door's rule since `withArticle`). */
function takesAn(noun: string): boolean {
  return /^[aeiou]/i.test(noun.trim());
}

/**
 * The noun bundle a message reads a noun through: `obj` (mid-sentence),
 * `Obj` (sentence start), `objs` (plural, mid-sentence), `objG` (gender) and
 * `objV` (vowel: "yes" | "no"). Mid-sentence casing is {@link nounInSentence}'s
 * ("UI design" stays, "Task" reads "task").
 */
export function nounParams(noun: Noun): NounParams {
  return {
    obj: nounInSentence(noun.one),
    Obj: noun.one,
    objs: nounInSentence(noun.other),
    objG: noun.gender,
    objV: noun.elides ? "yes" : "no",
  };
}

/**
 * The human noun for an object kind, PLURAL.
 *
 * The registry already carries a curated plural on every kind (`labelPlural` is
 * a required field), and it is not always the singular plus "s": `person` →
 * "People", `company` → "Companies", `entity` → "Entities". Appending an `s` at
 * a call site produces "your persons" and "your companys", which is precisely
 * the hand-written label map `.claude/rules/vocabulary.md` forbids — and it was
 * shipped once, in relay's reference-param sheet, before a review caught it.
 *
 * Same resolution order as {@link resolveObjectNoun}. The backend-only tail
 * carries its curated plural in {@link OBJECT_NOUN_PLURALS}; only a token no
 * table names goes through the English suffix rules.
 */
export function resolveObjectNounPlural(
  kind: string | null | undefined,
  locale: Locale
): string;
// Listed last, so `kinds.map(resolveObjectNounPlural)` (relay) still compiles:
// the index `map` passes reads as no locale (`catalogLocaleOf`).
export function resolveObjectNounPlural(
  kind: string | null | undefined
): string;
export function resolveObjectNounPlural(
  kind: string | null | undefined,
  locale?: Locale
): string {
  if (!kind) return "";
  const slug = nounSlot(kind);
  if (slug === null)
    return pluralizeFallback(humanizeToken(canonicalKind(kind)));
  return (
    translatedWord(`kind.${slug}.other`, catalogLocaleOf(locale)) ??
    englishNoun(slug).other
  );
}

/**
 * ENGLISH ONLY, for words no catalog holds: a humanized token, or a noun a
 * person typed (a profile's own name). A curated noun takes its plural from
 * the catalog in every locale; a sentence counts through a plural message.
 *
 * Nouns that do not take a plural — "14 Research", never "Researchs"
 * (dogfood-2 #10, a project's pipeline door). Matched on the LAST word.
 */
const UNCOUNTABLE_NOUNS = new Set([
  "research",
  "feedback",
  "content",
  "information",
  "knowledge",
  "data",
  "media",
  "software",
  "equipment",
  "evidence",
  "news",
  "advice",
  "analytics",
  // Same in the plural: "3 Series", never "Serieses" (Content OS's `series`
  // kind on a pod app's consent screen).
  "series",
]);

/**
 * A noun's plural KEEPING its casing — for a profile's own display name
 * ("UI design" → "UI designs"). `resolveObjectNounPlural` takes a machine KIND
 * and lower-cases it to look it up, so a cased name must never go through it
 * ("UI Design" → "Ui designs", homes review S9).
 *
 * @deprecated English suffix rules: French cannot use them. A kind's plural
 *   comes from {@link resolveObjectNounPlural}; a noun a person typed is shown
 *   as written. Kept for its English callers (backend `import-title.ts`,
 *   `lens/space-intent.ts`; synap-app `intake-room/library.ts`); removed once
 *   they move (P2b, research 7b8070fd §2.6).
 */
export function pluralizeNoun(noun: string): string {
  const trimmed = noun.trim();
  return trimmed ? pluralizeFallback(trimmed) : "";
}

/**
 * "<n> <noun>" with English plural rules ("1 item", "3 items", "2 analyses").
 *
 * @deprecated A count is a plural message in the caller's catalog
 *   (`"{n, plural, one {# item} other {# items}}"`), which French can follow
 *   ("0 élément", "1 000 000 d’éléments"). Kept for synap-app's callers
 *   (`goal/make-them-goals.ts`, `intake-ui`, `work-graph`); removed once they
 *   move (P2b). No backend code calls it.
 */
export function countedNoun(n: number, noun: string): string {
  return `${n} ${pluralCategory("en", n) === "one" ? noun.trim() : pluralizeNoun(noun)}`;
}

/**
 * The English suffix rules: singular + "s", except a consonant + "y" ending,
 * which takes "ies" — `property` (an alias target with no registry entry)
 * rendered "Propertys" through the bare-`s` rule — a sibilant ending
 * (s / x / z / ch / sh), which takes "es", and an uncountable noun, which
 * stays as it is. A Greek -sis / -xis ending takes -ses / -xes.
 */
function pluralizeFallback(noun: string): string {
  const last = noun.trim().split(/\s+/).pop()?.toLowerCase() ?? "";
  if (UNCOUNTABLE_NOUNS.has(last)) return noun;
  // Greek -sis / -xis: hypothesis → hypotheses, analysis → analyses, axis →
  // axes ("Hypothesises" reached the homes read through the sibilant rule).
  if (/(sis|xis)$/i.test(noun)) return `${noun.slice(0, -2)}es`;
  if (/[^aeiou]y$/i.test(noun)) return `${noun.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(noun)) return `${noun}es`;
  return `${noun}s`;
}

/**
 * Compose a proposal title from its structured parts — the ONE place the
 * "<verb> <noun> "<name>"" sentence is built.
 *
 * `action` prefers the proposal's own `proposalType` over `changeType`, because
 * `changeType` is unreliable: a proposal whose payload carries no `changeType`
 * is defaulted to `"update"` upstream, which is how every capability RUN came
 * to be titled "Update Capability" — it updates nothing, it runs a call.
 */
export function buildObjectActionTitle(params: {
  /** Preferred action token (e.g. a proposalType like `run`). */
  action?: string | null;
  /** Fallback action token (e.g. `changeType`) when `action` is absent. */
  fallbackAction?: string | null;
  /** The kind of thing acted on (profileSlug wins over targetType). */
  objectKind?: string | null;
  /** `objectKind` is a RECORD's kind (a profile slug): {@link resolveRecordNoun}. */
  ofRecord?: boolean;
  /** The specific object's name, when known. */
  objectName?: string | null;
  mood?: VerbMood;
  /** The catalog locale; the ambient catalog locale when absent. */
  locale?: Locale;
}): string {
  const { action, fallbackAction, objectKind, objectName } = params;
  const mood = params.mood ?? "imperative";
  const locale = catalogLocaleOf(params.locale);
  const t = sentences(locale);
  const actionToken = action ?? fallbackAction;
  // The name slot compares against the ENGLISH words: names and summaries
  // reaching it were written by the pod, in English.
  const verbEn = resolveActionLabel(actionToken, mood, "en");
  const verb = resolveActionLabel(actionToken, mood, locale);
  // A name that is already the door's sentence for this verb (`Create
  // Knowledge "X" + 2 more`, a composite plan's summary) is the whole title:
  // wrapping it again read "Create Create Knowledge …".
  if (isDoorSentence(objectName, verbEn)) return (objectName ?? "").trim();
  if (actionToken === "decide" && isRealisedDecisionName(objectName ?? ""))
    return (objectName ?? "").trim();
  if (actionToken && isTitleLead(actionToken)) {
    const lead = nameSlot(objectName, verbEn, verbEn, "");
    return lead ? t("vocabulary.title.lead", { verb, name: lead }) : verb;
  }
  // `entity` is the generic base kind — naming it adds nothing ("Create
  // Entity"), so it is suppressed in favour of the concrete profile slug.
  const kind =
    objectKind && objectKind.toLowerCase() !== "entity" ? objectKind : null;
  const nounIn = (loc: Locale): Noun =>
    params.ofRecord
      ? resolveRecordNoun(kind, { locale: loc })
      : resolveNoun(kind, loc);
  const nounEn = kind ? nounIn("en").one : "";
  const preposition = kind ? titlePreposition(actionToken) : "";
  const headEn = [
    verbEn || vocabularySentencesEn["vocabulary.title.fallbackVerb"],
    preposition,
    nounEn,
  ]
    .filter(Boolean)
    .join(" ");
  const name = nameSlot(objectName, headEn, verbEn, nounEn);
  const shownVerb = verb || t("vocabulary.title.fallbackVerb");
  if (!kind) {
    return name
      ? t("vocabulary.title.verbOnly.named", { verb: shownVerb, name })
      : shownVerb;
  }
  if (!verb) {
    const noun = nounParams(nounIn(locale));
    return name
      ? t("vocabulary.title.noVerb.named", { ...noun, name })
      : t("vocabulary.title.noVerb", noun);
  }
  const key: keyof VocabularySentencesEn = `vocabulary.title.${mood}${
    preposition ? (`.${preposition}` as const) : ""
  }${name ? ".named" : ""}`;
  return looseSentence(t)(key, {
    verb,
    name,
    ...nounParams(nounIn(locale)),
  });
}

/**
 * The title of a capability asked for one of the person's computers
 * (`installation/request`): what it does, to which capability, on which
 * computer. `Install "ffmpeg on your computer" on Mac`, `Remove "…" from
 * Mac`, and `Add "…" from the marketplace and install it on Mac` when
 * approving also adds the capability to the pod. The verb comes from the
 * action door (`resolveActionLabel`); the capability and the computer are
 * names, never tokens. Without a computer name it falls back to the
 * generic door.
 */
export function buildInstallationTitle(params: {
  /** `install`, `update`, `verify` or `remove`. */
  action: string;
  /** The capability's display name, else its catalog key. */
  name: string;
  computer?: string | null;
  /** Approving it also adds the capability to the pod from the catalog. */
  addsFromCatalog?: boolean;
  locale?: Locale;
}): string {
  const locale = catalogLocaleOf(params.locale);
  const t = sentences(locale);
  const name = params.name.trim();
  const computer = (params.computer ?? "").trim();
  if (!computer)
    return buildObjectActionTitle({
      action: params.action,
      objectName: name,
      locale,
    });
  if (params.addsFromCatalog && params.action === "install")
    return t("vocabulary.title.addAndInstallOn", { name, computer });
  // A check is the action door's `check` (no `verify` verb exists).
  const verb = resolveActionLabel(
    params.action === "verify" ? "check" : params.action,
    "imperative",
    locale
  );
  return t(
    params.action === "remove"
      ? "vocabulary.title.fromComputer"
      : "vocabulary.title.onComputer",
    { verb, name, computer }
  );
}

/** The title preposition an action takes, or "" for none. */
function titlePreposition(
  action: string | null | undefined
): TitlePreposition | "" {
  return resolveActionPreposition(action) as TitlePreposition | "";
}

/**
 * A translator called with a key chosen at run time: its key is checked
 * where it is built (`keyof VocabularySentencesEn`), and every message of a
 * family takes the same params, so the call passes them as one record.
 */
function looseSentence(
  t: ReturnType<typeof sentences>
): (
  key: keyof VocabularySentencesEn,
  params: Record<string, string>
) => string {
  return t as unknown as (
    key: keyof VocabularySentencesEn,
    params: Record<string, string>
  ) => string;
}

const UUID_TOKEN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `routines_horizon`, `fal_generate_image` — a snake_case slug. */
const SNAKE_TOKEN = /^[a-z0-9]+(?:_[a-z0-9]+)+$/;
/** `entity.delete`, `gmail.send` — dotted lower-case segments. */
const DOTTED_TOKEN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
/**
 * `local-b88d021b7d74` — a host build tag; or a bare hash of 12+ hex
 * characters holding a digit AND a letter. Short hex-shaped words are names
 * ("Cafe2024", "decade2025").
 */
const BUILD_TAG_TOKEN =
  /^(?:(?:local|build)-[0-9a-f]{7,}|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,})$/i;

/**
 * THE door for "is this string a machine token, not a name a person can
 * read" — one word only. Every surface that is about to show a stored name
 * (a session title, a graph neighbour's name) asks this instead of keeping
 * its own id pattern. Narrow ON PURPOSE — a false positive deletes a real
 * name from what a person reads:
 *   - a UUID, a build tag (above);
 *   - a dotted id whose last segment is a known ACTION (`entity.create`,
 *     `gmail.send`) — so `report.pdf`, `synap.live`, `j.doe` stay names;
 *   - a snake_case slug only when `noun` is the Tool noun, whose identity IS
 *     its key (`routines_horizon`) — `meeting_notes` names a document. With
 *     no `noun` a snake_case slug is a name.
 * Surrounding whitespace is ignored; an empty string is not a token (an
 * empty name is the caller's own case).
 */
export function isMachineToken(raw: string, noun = ""): boolean {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return false;
  if (UUID_TOKEN.test(text) || BUILD_TAG_TOKEN.test(text)) return true;
  if (DOTTED_TOKEN.test(text)) {
    return text.slice(text.lastIndexOf(".") + 1) in ACTION_VERBS;
  }
  return (
    SNAKE_TOKEN.test(text) &&
    noun !== "" &&
    noun === resolveObjectNoun("capability")
  );
}

/**
 * The name of a proposed decision whose realising fact was seen: the whole
 * row title ({@link buildObjectActionTitle} does not wrap it in "Decide").
 */
export function realisedDecisionName(ref: string, title: string): string {
  const name = title.trim();
  return `${REALISED_LEAD}${ref}${REALISED_ASK}${name ? ` "${name}"` : ""}`;
}

const REALISED_LEAD = "Done in ";
const REALISED_ASK = ": accept it?";

/** A {@link realisedDecisionName}. Plain string reads: a title is input. */
function isRealisedDecisionName(name: string): boolean {
  return name.startsWith(REALISED_LEAD) && name.includes(REALISED_ASK);
}

/**
 * `<Verb> [<Noun>] "<name>"[ + N more]`: the shape a title door writes, handed
 * back as an object's name. Needs the verb, an optional one-or-two-word noun
 * and a closing quote, so "Create landing page" stays a name.
 */
function isDoorSentence(
  name: string | null | undefined,
  verbEn: string
): boolean {
  const text = (name ?? "").trim();
  if (!verbEn || !text.toLowerCase().startsWith(`${verbEn.toLowerCase()} `)) {
    return false;
  }
  const quoted = text
    .slice(verbEn.length + 1)
    .match(/^(?:[^"\s]+ ){0,2}"(.+)"(?: \+ \d+ more)?$/);
  // A verb inside the quotes is the nested echo `nameSlot` already unwraps.
  return (
    !!quoted && !quoted[1]!.toLowerCase().startsWith(`${verbEn.toLowerCase()} `)
  );
}

/**
 * The quoted NAME in a title, or "" for none. A name names the object; it
 * never restates the action and is never a machine token. What reaches this
 * slot is often a SUMMARY (a cluster's label falls back to it), so it drops:
 *   - the head, the verb or the noun alone (`Update Space "Update Space"` →
 *     `Update Space`);
 *   - the door's own title shape, keeping its name once
 *     (`Delete Question "Delete Question \"GRP #3\""` → `… "GRP #3"`);
 *   - the verb followed by a machine token (`Run Tool "Run fal_generate_image"`
 *     → `Run Tool`), and a machine token (`Create Tool "routines_horizon"`).
 * Every other name is kept AS WRITTEN — "Create landing page" under
 * `Create Task` stays whole: a name may start with a verb. NOT caught: a
 * kebab slug (`arch-client-intelligence` reads like a hyphenated name).
 */
function nameSlot(
  objectName: string | null | undefined,
  head: string,
  verb: string,
  noun: string
): string {
  const name = (objectName ?? "").trim();
  if (!name) return "";
  const lower = name.toLowerCase();
  for (const word of [head, verb, noun]) {
    if (word && lower === word.toLowerCase()) return "";
  }
  // The door's own output (`Head "name"`) handed back as a name.
  const quoted = head
    ? name
        .slice(head.length)
        .trim()
        .match(/^"(.+)"$/)
    : null;
  if (quoted && lower.startsWith(`${head.toLowerCase()} `)) {
    return nameSlot(quoted[1], head, verb, noun);
  }
  if (verb && lower.startsWith(`${verb.toLowerCase()} `)) {
    const rest = name.slice(verb.length).trim();
    if (isMachineToken(rest, noun)) return "";
  }
  return isMachineToken(name, noun) ? "" : name;
}

/**
 * A BUTTON's words: the verb, then the object's noun MID-SENTENCE — "Start
 * work", "Create task", "Archive track", "Create UI design". Buttons are
 * sentence case; {@link buildObjectActionTitle} composes a title that may name
 * the object ("Create Task \"Brief\""), and pasting it onto a button gave
 * "Start Work" beside a "Start work" heading. The generic `entity` kind adds no
 * word, as in the title.
 */
export function buildActionLabel(params: {
  action: string;
  objectKind?: string | null;
  mood?: VerbMood;
  /** The catalog locale; the ambient catalog locale when absent. */
  locale?: Locale;
}): string {
  const { action, objectKind } = params;
  const mood = params.mood ?? "imperative";
  const locale = catalogLocaleOf(params.locale);
  const verb = resolveActionLabel(action, mood, locale);
  const kind =
    objectKind && objectKind.toLowerCase() !== "entity" ? objectKind : null;
  if (!kind) return verb;
  const noun = resolveNoun(kind, locale);
  if (!verb) return nounInSentence(noun.one);
  const preposition = titlePreposition(action);
  const key: keyof VocabularySentencesEn = `vocabulary.button.${mood}${
    preposition ? (`.${preposition}` as const) : ""
  }`;
  return looseSentence(sentences(locale))(key, {
    verb,
    ...nounParams(noun),
  });
}

/**
 * Proposal-KIND labels — the SHAPE of a proposed change ("what kind of
 * proposal is this"), shown as a chip on every proposal card/detail surface.
 * This is its OWN taxonomy: distinct from an object kind (what THING it acts
 * on, resolved by {@link resolveObjectNoun}) and from an action verb (what
 * happens on approval, resolved by {@link resolveActionLabel}). `facet` and
 * `composite` prove the distinction — neither reads as its literal object
 * noun or action verb: a `facet` proposal reads as "Role" (the product's own
 * word for what a facet grants — see the "Kind + Facets" model) and a
 * `composite` proposal reads as "Bundle" (several operations, not one).
 *
 * Curated here because relay's own local map (pre-consolidation) had ALREADY
 * forked from `synap-app/packages/web/src/proposal-ui/ProposalChrome.tsx`'s local
 * map: `facet` was "Role" in one and "Facet" in the other; `composite` was
 * "Bundle" vs "Multi-entity" — and the latter's `?? presentation.kind`
 * fallback leaked the raw token for any kind it didn't list (e.g. `install`,
 * every `governance_*` kind). This table is the ONE place both should resolve
 * kind, so a reviewer sees the same word on the card and the detail screen
 * regardless of which repo renders it.
 */
export const PROPOSAL_KIND_LABELS: Readonly<Record<string, string>> = {
  create: "Create",
  update: "Update",
  delete: "Delete",
  document: "Document",
  link: "Link",
  facet: "Role",
  composite: "Bundle",
  session: "Job",
  merge: "Merge",
  install: "Install",
  // Governance recommender kinds — reviewer never approved these before; the
  // chip is the FIRST thing they read, so it names the change, not the token.
  governance_widen: "Widen a lane",
  governance_tighten: "Tighten a lane",
  governance_raise_ceiling: "Raise a ceiling",
  governance_tighten_posture: "Tighten posture",
  // Guideline recommenders — each asks the reviewer to adopt standing guideline
  // TEXT: one for how extraction reads a data type, one for how blocked work is
  // handled.
  governance_structure_guideline: "Extraction guideline",
  governance_work_guideline: "Work guideline",
  // "Tool" / "Automation" are the user words (concepts.md, founder D2, D3).
  capability_run: "Run tool",
  automation_run: "Run automation",
  // Server-side dev-loop HUMAN GATES. The chip is the first thing a reviewer
  // reads, and the two gates ask genuinely different questions — one is about
  // work not yet done, one is about shipping work already verified — so they
  // get two chips, never one shared "Dev approval".
  dev_plan_approval: "Approve a plan",
  dev_deploy_approval: "Approve a deploy",
  // An Application asking for reach — the chip names the question, not the
  // `app/connect` door it arrived through.
  app_connect: "Access request",
};

// ─── Tool kinds (one user word, the kind on the detail) ──────────────────────

/**
 * The KIND chip for something the user calls a "Tool" (concepts.md → Tools,
 * founder D2). Lists, counts and mentions say "Tool" (`resolveObjectNoun`);
 * a tool's own detail page shows WHICH kind of tool it is, with this.
 *
 * These are the three DB kinds behind the one word, named for what they are
 * to a user: a `skill` is instructions an agent follows, a `capability` is an
 * installed package of actions, a `tool` row is a connected integration (the
 * `tools` table holds integrations — CLAUDE.md "tools (integrations)").
 * "Action" is NOT a kind here: it means one of a capability's verbs, and only
 * that, everywhere (founder, 2026-10-30, decision 79f5b7a2).
 * Anything else humanizes; it is never "Tool", which would say nothing on a
 * page already titled as one.
 */
export const TOOL_KIND_LABELS: Readonly<Record<string, string>> = {
  skill: "Skill",
  capability: "Capability",
  tool: "Integration",
};

export function resolveToolKindLabel(kind: string | null | undefined): string {
  if (!kind) return "";
  const key = kind.toLowerCase();
  const canonical = OBJECT_KIND_ALIASES[key] ?? key;
  return TOOL_KIND_LABELS[canonical] ?? humanizeToken(canonical);
}

/**
 * The plural of {@link TOOL_KIND_LABELS}, for a block that lists several of
 * one kind. A process's instruction skills ("What agents load",
 * `ProcessRead.skills`) are "Skills": the noun for instructions an agent
 * follows, distinct from the umbrella "Tool" (founder D2), which stays the
 * noun of lists, counts and mentions.
 */
export const TOOL_KIND_PLURALS: Readonly<Record<string, string>> = {
  skill: "Skills",
  capability: "Capabilities",
  tool: "Integrations",
};

export function resolveToolKindPlural(kind: string | null | undefined): string {
  if (!kind) return "";
  const key = kind.toLowerCase();
  const canonical = OBJECT_KIND_ALIASES[key] ?? key;
  return TOOL_KIND_PLURALS[canonical] ?? humanizeToken(canonical);
}

/**
 * The human label for a proposal kind. Unknown/new kinds humanize rather than
 * leak, so a future `ProposalKind` addition is safe (if unpolished) before
 * this table is updated.
 */
export function resolveProposalKindLabel(
  kind: string | null | undefined
): string {
  if (!kind) return "";
  return PROPOSAL_KIND_LABELS[kind.toLowerCase()] ?? humanizeToken(kind);
}

/**
 * The name of the pod acting on its own, with no person and no agent behind
 * the act (a sweep that expired a request, the failure of a receipt no agent
 * recorded): "Synap", never "Automation", which is the user's own rules
 * (`automation` kind). A product name: the same in every locale.
 */
export const POD_ACTOR_NAME = "Synap";

/**
 * Lifecycle STATUS labels — the state a thing is in, as a human word.
 *
 * SCOPE. These are the CANONICAL lifecycle states of Synap's own objects
 * (proposals, runs, steps, sessions). They are NOT a dumping ground for every
 * string that happens to be keyed `failed`:
 *   - Empty-state copy ("No failed runs.") is a SENTENCE, not a status label.
 *   - A report section's provenance ("Did not run" / "Stopped early") is a
 *     DIFFERENT domain with its own vocabulary — a section that never ran is
 *     not a run that errored. Flattening those into "Failed" would destroy a
 *     real distinction, the same way collapsing the two verb moods would.
 *     Those words live in {@link REPORT_SECTION_STATUS_LABELS} and
 *     {@link REPORT_STATUS_LABELS}.
 * Adopt this table only where the value really is an object lifecycle state.
 */
const STATUS_LABEL_ROWS = {
  // proposal lifecycle
  pending: "Pending",
  approved: "Approved",
  auto_approved: "Auto-approved",
  // "Refused" (GovernanceHistory) vs "Rejected" (ProposalInbox) was a real
  // user-visible split. "Rejected" wins: it matches the API verb, the
  // `PROPOSAL_REJECTION_REASONS` taxonomy, and the DB enum value.
  rejected: "Rejected",
  denied: "Rejected",
  // DEFAULT word (plan 8032a127 D6, the founder has not decided; override it
  // here and in `catalog.fr.ts`): the approval happened, applying it did not.
  // "Couldn't apply" says what the person sees; "Approval failed" read as if
  // the approving had failed.
  approval_failed: "Couldn't apply",
  // The proposal's effect was taken back after approval. One word for the row's
  // status chip on every surface (the workbench and the phone both name it).
  reverted: "Reverted",
  // A write that landed with no decision in between (a person's own write, or
  // a legacy row with no receipt) — the `applied` state of a landed object
  // (`@synap-core/types/landed`), beside `approved` / `auto_approved`.
  applied: "Applied",
  // A landed object whose creating proposal the viewer cannot see
  // (`@synap-core/types/landed` `unknown`): nobody measured the decision FOR
  // THIS VIEWER, so it names no decision at all.
  unknown: "Unknown",
  // NOT a `proposals.status` enum value, and deliberately so: partial approval
  // ships as per-item dispositions, the row keeps storing `approved`, and the
  // reviewer's per-item denials live in `data.dispositions`. It IS a real
  // proposal lifecycle OUTCOME though — "the reviewer kept part of the package
  // and threw the rest away" — and more than one surface has to name it (the
  // agent trust grid, the agent dossier scorecard). One word here beats two
  // hand-written ones there. Do NOT add it to the DB enum on the strength of
  // this row.
  partially_approved: "Partially approved",
  withdrawn: "Withdrawn",
  expired: "Expired",
  // run / step lifecycle
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
  // a stage worker's per-target result (`@synap-core/types/workers`): the
  // worker made this thing. Beside done / failed / skipped above.
  created: "Created",
  // W2 calm: a run the reaper found past its window with its session still
  // owing the person an open slot (automation_runs / playbook_runs). Not
  // failed, not running — waiting on the human.
  waiting_on_you: "Waiting on you",
  // An agent whose key or connect request waits on a person (the Agents
  // list's one word for it: words only where the reader is needed).
  needs_your_ok: "Needs your OK",
  // connection sync phases (K2 `SyncPhase`, `connection-sync.ts`). `failed` is
  // shared with the run lifecycle above. `mapping` is what the user sees happen
  // — records matched against what is already in Synap — not the mapper's name.
  fetching: "Fetching",
  mapping: "Matching",
  review_ready: "Ready to review",
  synced: "Synced",
  // external connection states (capability card `connection.state`). The card's
  // own token for "no connection" is `missing`, which is too generic for a global
  // table ("missing" means other things elsewhere), so surfaces map it to
  // `not_connected` before resolving. `not_connected` is also the sync phase for
  // a sync with no live connection (`SyncPhase`), so one word covers both.
  // `disconnected` stays for tokens that already carry it.
  connected: "Connected",
  not_connected: "Not connected",
  disconnected: "Not connected",
  unavailable: "Not available",
  // tool demand (`tool_request.tr_status`): `installable` = the catalog now
  // covers a tool that was wanted. `wanted` needs no row (it humanizes to
  // "Wanted"); `connected` is shared with the row above.
  installable: "Ready to install",
  // capability / composition health (`CompositionHealthStatus` — the System map,
  // capability cards, the capability dashboard). `degraded` / `failed` /
  // `unknown` already resolve from the rows above or the humanize fallback, so
  // only `ok` needs a row: humanizing it yields the weak generic "Ok", while
  // "Healthy" is the word every surface already used. One row is what lets those
  // surfaces share ONE resolver instead of three hand-written label maps.
  ok: "Healthy",
  // ⚠️ OVERLOADED TOKEN — deliberately rendered as the neutral word.
  // `stale` means three different things in this product: a session the reaper
  // gave up on (progress), a sync that is out of date (freshness), and a broken
  // renderer binding. "Stalled" imposes the progress reading (and is the
  // project-space health word of the separate `stalled` token); "Out of date" imposes
  // the freshness one. Both are wrong somewhere, so this table — which
  // is GLOBAL and cannot know the domain — stays neutral. A surface that knows
  // its domain should supply its own word (the data-sync and renderer surfaces
  // already do) rather than call this resolver.
  stale: "Stale",
  // backup health (`readBackupStatus`, @synap/database): the newest backup run
  // saw a DATA DROP (0 users, or entities more than halved). Humanized: "Suspect",
  // which says nothing about what is wrong; every backup surface (Relay pod row,
  // pod-admin, desktop) renders this one word. Only the backup domain emits it.
  suspect: "Data drop",
  // generic on/off — surfaces disagreed ("Active/Paused" vs "Enabled/Disabled"
  // vs "On/Off"). These two are the canonical pair for an enabled flag.
  enabled: "Enabled",
  disabled: "Disabled",
  active: "Active",
  // A healthy key, computer or agent: the name of its quiet dot.
  works: "Works",
  paused: "Paused",
  draft: "Draft",
  archived: "Archived",
  // subscription lifecycle (control plane `subscription_status`: active ·
  // trialing · past_due · cancelled · paused). `active` / `paused` /
  // `cancelled` resolve from the rows above. Humanized, `trialing` read
  // "Trialing" and `past_due` read "Past due", which hides what the person
  // must do — the Subscription page already said "Trial" and "Payment failed".
  trialing: "Trial",
  past_due: "Payment failed",
  // session work-state lenses (derived, never stored — a session is "waiting"
  // because an open `blocked_by` edge points at an open session, "ready" when
  // none does, "done" when closed). These are lens names over one row set,
  // not `focus_sessions.status` values; keep them out of the DB enum.
  ready: "Ready",
  waiting: "Waiting",
  blocked: "Blocked",
  // unit states (`resolveUnitState`) for a wait someone else holds: a person
  // outside (a client's reply, a signature) or a machine (CI, the merge
  // queue, a devbox job, a deploy). Derived, never stored.
  with_them: "With them",
  on_machine: "On a machine",
  done: "Done",
  // an agent- or automation-originated session not yet accepted from triage
  drafted: "Drafted",
  // ⚠️ NOT the same idea as `drafted` above, and the two must never be
  // collapsed. `drafted` waits for a PERSON (has anyone accepted this
  // suggestion?); `scheduled` waits for a CLOCK (this session starts at a
  // time). A `focus_sessions.status` value — unlike `drafted`, which is a
  // triage lens name. It reached users only through the `humanizeToken`
  // fallback until now; that fallback exists to stop a raw token leaking, not
  // as an endorsement, so the state is spelled out here.
  scheduled: "Scheduled",
  // session EVALUATION verdicts (`session_evaluations.verdict`, @synap-core/types
  // focus-sessions verdict). `unmeasured` is NOT a failure — nobody could check
  // it — so it must never read as one; "Not checked" says exactly that.
  pass: "Passed",
  fail: "Failed",
  unmeasured: "Not checked",
  // session VERDICT STATES — the whole session's grade over its criteria
  // (`computeSessionVerdict`, `SessionVerdictLike.state`), NOT a single
  // criterion's verdict above. They reached users through `humanizeToken`
  // ("Passing" / "Failing" / "Incomplete") until now.
  //
  // The words are chosen for work that is STILL IN FLIGHT, which is when this
  // label is read most: a session is graded while it runs, so "Failing" accused
  // work-in-progress of having failed when the truth is "not met yet". Each one
  // names the state of the CONTRACT, not a judgement of the person:
  //   passing    — every required criterion is met. "Met" matches the summary
  //                beside it ("All 4 met"), so the two cannot drift apart.
  //   failing    — a required criterion has a `fail` verdict. Still recoverable.
  //   incomplete — nothing failed; something has not been checked. "Partly
  //                checked" says exactly that, and never reads as a failure
  //                (the same rule `unmeasured: "Not checked"` follows).
  passing: "Met",
  failing: "Not yet met",
  incomplete: "Partly checked",
  // session POPULATION lenses (derived, never stored — see
  // `services/focus-sessions/session-kind.ts`): one `focus_sessions` table
  // holds a person's units of work, machine executions, and the containers an
  // agent's writes are filed under. Lens names over one row set, like the
  // work-state block above — NOT `focus_sessions.status` values, and not to be
  // added to the DB enum. `run` is spelled out rather than left to humanize so
  // it cannot drift from the object-kind noun of the same name.
  work: "Work",
  run: "Run",
  receipt: "Receipt",
  // CAPTURE status — derived by `captures.list` / `captures.get`, never stored
  // (raw-capture contract §4). Spelled out because humanizing loses the words
  // that matter: `saved_without_ai` → "Saved without ai", and "Needs answer"
  // drops who owes it. "Saved without AI" is the one a person must spot.
  structured: "Structured",
  saved_without_ai: "Saved without AI",
  needs_answer: "Needs your answer",
  // The latest round still holds a suggestion nobody filed or refused.
  suggested: "Suggested",
  not_structured: "Not structured",
  // CONNECTION credential state (`secrets.connection_state`). Humanized it read
  // "Needs reauth" — jargon for "sign in again".
  needs_reauth: "Needs sign-in",
  // SHARING. `published` is `resource_shares.state` (`draft` is shared with the
  // run of drafts above). `revoked` is a link or publication killed for good
  // (0276: permanent). `private` / `shared` / `link` / `public` are the SHARE
  // STATE lenses `resolveShareState` (`@synap-core/types/units`) derives —
  // never stored. `link` reads "Shared by link" so a chip can never be taken
  // for the RELATION noun "Link" (`resolveObjectNoun("link")`).
  published: "Published",
  revoked: "Revoked",
  private: "Private",
  shared: "Shared",
  link: "Shared by link",
  public: "Public",
  // AI AVAILABILITY (`AiAvailabilityKind`, `@synap-core/types/ai-availability`)
  // — the short state chip. Headlines and CTAs live in that module's copy deck.
  // `suspended` says what the payer does, as the deck's title does: humanized,
  // "Suspended" named no cause. `account_inactive` is the `not_entitled` chip
  // when AI was switched off rather than left out of the plan.
  credits_low: "Low credits",
  credits_empty: "Out of credits",
  limit_reached: "Monthly limit reached",
  not_entitled: "No AI plan",
  account_inactive: "AI turned off",
  suspended: "Payment needed",
  budget_paused: "Paused",
  provider_issue: "AI issue",
  service_down: "AI offline",
  // HOUSE AI reach (`IntelligenceStatusKind`): subscribed, never provisioned.
  // Humanized it read "Needs provision" — the person's next step is Activate.
  needs_provision: "Ready to activate",
  // LIFECYCLE: the pipeline column holding values no declared option names
  // (`UNCLASSIFIED_STATUS`, `@synap-core/types/lifecycle`). One word on web
  // and relay — it was "Unclassified" on one and "Not a declared status" on
  // the other. "No declared status" is true of BOTH things the column holds:
  // a thing with no status at all, and a value no option declares (homes X2:
  // "Not a declared status" called an unset status an undeclared value).
  __unclassified: "No declared status",
  // ISSUE lifecycle (`issueStatus`, the system `issue` kind): humanized it
  // read "Wont fix" — no apostrophe. `open` / `investigating` / `fixed`
  // humanize correctly and need no row.
  wont_fix: "Won't fix",
  // A session the person silenced (per-session mute, backend#637): its pushes
  // stop, its rows stay. The mark on its page and its Mute control.
  muted: "Muted",
  // A write receipt's `no_effect` (`hub-protocol/write-receipt.ts`): the
  // operation COMPLETED and deliberately changed nothing (an acknowledged
  // no-op door, an idempotent re-apply that matched 0 rows). Not a failure.
  no_effect: "No change",
  // A session closed with required work still open (`sessionClosedAs`
  // not_done): it ended, it did not deliver.
  not_done: "Not done",
  // An automation the pod stopped on a fault (`automations.status` error).
  stopped_on_error: "Stopped on error",
  // A run that reached its budget or step limit: nothing broke.
  stopped_at_limit: "Stopped at its limit",
  // A run or step whose effect a GOVERNANCE verdict refused
  // (`automation_runs.status`, `automation_step_runs.status`): a calm outcome,
  // not a failure; its unit state is `blocked` on a rule (`units/state.ts`).
  blocked_by_policy: "Blocked by policy",
  // The derived health of a space a project uses (`units/pillar-health.ts`), worst
  // first, and the words of its goal counts (that space's bar legend).
  no_active_goal: "No active goal",
  stalled: "Stalled",
  unproven: "Not validated yet",
  needs_attention: "Needs attention",
  moving: "Moving",
  unvalidated_bet: "Not validated",
  validated: "Validated",
  // How a session's worker run ENDED, as a person reads it: what it left
  // behind (`runEndResult`, `run-activity/live.ts`; finding 6a5973e9). Keyed
  // `run_<result>` so a run's end never reads as the session's own status.
  run_delivered: "Ended: delivered",
  run_blocked: "Ended: blocked",
  run_no_result: "Ended: no result",
  // The steps of the catalog's lifecycle presets (synap-app
  // `lifecycle-presets.ts`), keyed as stored; the list is derived from the
  // presets by `lifecycle-preset-words`.
  backlog: "Backlog",
  todo: "To do",
  doing: "Doing",
  review: "Review",
  "on-hold": "On hold",
  proposed: "Proposed",
  discussing: "Discussing",
  accepted: "Accepted",
  superseded: "Superseded",
  "in-review": "In review",
  deprecated: "Deprecated",
  idea: "Idea",
  drafting: "Drafting",
  sent: "Sent",
  "in-progress": "In progress",
  fulfilled: "Fulfilled",
  declined: "Declined",
  void: "Void",
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  proposal: "Proposal",
  nurturing: "Nurturing",
  won: "Won",
  lost: "Lost",
  prospect: "Prospect",
  former: "Former",
  churned: "Churned",
  planned: "Planned",
  building: "Building",
  live: "Live",
  retired: "Retired",
  abandoned: "Abandoned",
  agreed: "Agreed",
  dropped: "Dropped",
} satisfies Readonly<Record<string, string>>;

export const STATUS_LABELS: Readonly<Record<string, string>> =
  STATUS_LABEL_ROWS;

/** The status rows, exactly typed: the keys of the `status.*` catalog. */
export type StatusLabelRows = typeof STATUS_LABEL_ROWS;

/**
 * The human label for a lifecycle status. Unknown values humanize rather than
 * leak, so a new DB enum value can never render as a raw token.
 */
export function resolveStatusLabel(
  status: string | null | undefined,
  locale?: Locale
): string {
  if (!status) return "";
  const key = status.toLowerCase();
  if (!Object.hasOwn(STATUS_LABELS, key)) return humanizeToken(status);
  return (
    translatedWord(`status.${key}`, catalogLocaleOf(locale)) ??
    STATUS_LABELS[key]!
  );
}

/**
 * A report SECTION's `status` attribute (`::::synap-section{status=…}`), the
 * words under a section in the scroll reading and on its slide. Its own
 * domain (see {@link STATUS_LABELS}): the producer contract
 * (`api/src/services/session-document/closing-report.ts`) says a section with
 * `status="failed"` is a round that DID NOT RUN, never an error, and the
 * closing report writes the session verdict's state (`passing` / `failing` /
 * `incomplete`), which reads the verdict words. `generating` is a section
 * still being written; `skipped`, `complete` and `ok` are what generators
 * write besides.
 */
export const REPORT_SECTION_STATUSES = [
  "failed",
  "generating",
  "skipped",
  "complete",
  "ok",
  "passing",
  "failing",
  "incomplete",
] as const satisfies readonly (
  | "failed"
  | "generating"
  | "skipped"
  | "complete"
  | "ok"
  | Exclude<SessionVerdict["state"], "none">
)[];
export type ReportSectionStatus = (typeof REPORT_SECTION_STATUSES)[number];
// Every verdict state the closing report can write has a row: a new state
// does not build until it is named here.
const _verdictStatesCovered: Exclude<
  SessionVerdict["state"],
  "none"
> extends ReportSectionStatus
  ? true
  : never = true;
void _verdictStatesCovered;

/** Founder, 2026-11-03 (F2): a failed section reads "Did not run", `generating` reads "Writing". */
export const REPORT_SECTION_STATUS_LABELS = {
  failed: "Did not run",
  generating: "Writing",
  skipped: STATUS_LABEL_ROWS.skipped,
  complete: "Complete",
  ok: "Complete",
  passing: STATUS_LABEL_ROWS.passing,
  failing: STATUS_LABEL_ROWS.failing,
  incomplete: STATUS_LABEL_ROWS.incomplete,
} as const satisfies Readonly<Record<ReportSectionStatus, string>>;

/** A report section's status in words; an unknown token humanizes, never leaks. */
export function resolveReportSectionStatus(
  status: string | null | undefined
): string {
  if (!status) return "";
  const key = status.trim().toLowerCase();
  return Object.hasOwn(REPORT_SECTION_STATUS_LABELS, key)
    ? REPORT_SECTION_STATUS_LABELS[key as ReportSectionStatus]
    : humanizeToken(key);
}

/**
 * A REPORT's own status (the `report` kind's `reportStatus` property, enum
 * `generating | ready | failed` in the system profiles,
 * `database/src/utils/ensure-system-profiles.ts`; pinned by
 * `report-status-labels.test.ts`). A failed REPORT stopped part-way: its
 * sections that ran are still there, so it reads "Stopped early".
 */
export const REPORT_STATUSES = ["generating", "ready", "failed"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** Founder, 2026-11-03 (F2): a failed report reads "Stopped early", `generating` reads "Writing". */
export const REPORT_STATUS_LABELS = {
  generating: "Writing",
  ready: STATUS_LABEL_ROWS.ready,
  failed: "Stopped early",
} as const satisfies Readonly<Record<ReportStatus, string>>;

/** A report's status in words; an unknown token humanizes, never leaks. */
export function resolveReportStatus(status: string | null | undefined): string {
  if (!status) return "";
  const key = status.trim().toLowerCase();
  return Object.hasOwn(REPORT_STATUS_LABELS, key)
    ? REPORT_STATUS_LABELS[key as ReportStatus]
    : humanizeToken(key);
}

/**
 * PULL REQUEST state words: the state mark on a PR row (a session's work
 * unit), folded from the dev-loop facts the pod recorded
 * (`events/pr-state.ts`). Their own table, keyed by the fold's states: `open`
 * and `closed` already mean a session's lifecycle in {@link STATUS_LABELS}.
 */
export const PULL_REQUEST_STATE_LABELS: Readonly<
  Record<PullRequestState, string>
> = {
  open: "Open",
  merged: "Merged",
  closed: "Closed",
};

/** The CI result on a PR row. No "running": no event says CI started. */
export const PULL_REQUEST_CHECKS_LABELS: Readonly<
  Record<PullRequestChecks, string>
> = {
  passed: "Checks passed",
  failed: "Checks failed",
};

/** A deploy named the PR's merge commit. */
export const PULL_REQUEST_DEPLOYED_LABEL = "Deployed";

/**
 * WORK › SHIP marks (`@synap-core/types/work-release`): the columns of the
 * road to main, a PR's check verdict, the folds and a main's health. Their
 * own tables: `ready`, `running` and `stale` already mean other things in
 * {@link STATUS_LABELS}. Keyed by every member, so a new one stops the build.
 */
export const SHIP_STAGE_LABELS: Readonly<Record<ShipStage, string>> = {
  working: "Working",
  checks: "Checks",
  ready: "Ready",
  on_main: "On main",
};

export const CHECK_VERDICT_LABELS: Readonly<Record<CheckVerdict, string>> = {
  green: "Green",
  own_red: "Own red",
  inherited: "Inherited red",
  infra: "Did not run",
  queued: "Queued",
  running: "Running",
  unmeasured: "No checks yet",
};

export const SHIP_FOLD_LABELS: Readonly<Record<NonNullable<ShipFold>, string>> =
  {
    draft: "Drafts",
    negctl: "Negative controls",
    dependabot: "Dependabot",
    stale: "Stale",
  };

export const REPO_MAIN_HEALTH_LABELS: Readonly<Record<RepoMainHealth, string>> =
  {
    ok: "Main green",
    red: "Main red",
    infra: "Main did not run",
    unmeasured: "Main not measured",
  };

export function resolvePullRequestStateLabel(state: PullRequestState): string {
  return PULL_REQUEST_STATE_LABELS[state];
}

/**
 * CONNECTION STATE marks (`@synap-core/types/membrane` `ConnectionState`) —
 * the words on the Connected page's state chip. Their own table, not rows in
 * {@link STATUS_LABELS}, because three of the tokens already mean something
 * else there: `failing` is a session VERDICT ("Not yet met"), `ready` is a
 * session lens ("Ready"), `revoked` is a share link killed for good
 * ("Revoked"). A connection that is `ready` reads "Connected"; one that is
 * `revoked` reads "Access removed" (its keys reach nothing, its history stays).
 *
 * Keyed by every `ConnectionState`; `membrane/index.ts` holds the compile-time
 * floor that a new state cannot ship without its word.
 */
export const CONNECTION_STATE_LABELS = {
  asking: "Asks for access",
  needs_signin: "Sign-in expired",
  failing: "Failing",
  setting_up: "Setting up",
  ready: "Connected",
  quiet: "Not seen in 30 days",
  off: "Off",
  revoked: "Access removed",
  // The pod could not read the connection (its broker faulted), so it states
  // the gap rather than guessing "Not connected".
  unverified: "Couldn't check",
  // The pod cannot offer the provider (the capability badge's own words).
  unavailable: "Not available here",
  available: "Not connected",
} as const;

/**
 * Per-kind words for a state, where the state's general word is false for the
 * kind. An APP signs in with a key, not an account: its lapsed credential is
 * "Key expired", never "Sign-in expired". Narrow on purpose — a row here must
 * name a kind whose credential is genuinely different, not a style preference.
 */
export const CONNECTION_KIND_STATE_LABELS: Readonly<
  Record<
    string,
    Readonly<Partial<Record<keyof typeof CONNECTION_STATE_LABELS, string>>>
  >
> = {
  app: { needs_signin: "Key expired" },
  // A computer's sign-in IS its key: reconnecting it on the computer renews it.
  machine: { needs_signin: "Key expired" },
};

/** The chip word of a connection state, for this kind. Unknown states humanize. */
export function resolveConnectionStateLabel(
  state: string | null | undefined,
  kind?: string | null
): string {
  if (!state) return "";
  const key = state.toLowerCase();
  const byKind = kind
    ? (CONNECTION_KIND_STATE_LABELS[kind.toLowerCase()] as
        Readonly<Record<string, string>> | undefined)
    : undefined;
  return (
    byKind?.[key] ??
    (CONNECTION_STATE_LABELS as Readonly<Record<string, string>>)[key] ??
    humanizeToken(state)
  );
}

/**
 * Whether an issuer vouched for an ACCOUNT — the mark beside the account a
 * Pod connection request will link (`RequesterAccountView.status`, @synap/api
 * `utils/application-connection.ts`). Its own table, NOT
 * `CONNECTION_STATE_LABELS`: that table's `unverified` is "Couldn't check"
 * (the pod failed to READ a connection), while here `unverified` means nobody
 * signed for the account. Same token, different fact; one table would make the
 * account mark say the pod is broken.
 */
export const ACCOUNT_TRUST_LABELS = {
  verified: "Verified",
  unverified: "Not verified",
} as const;

/** The mark word for an account's trust state. Unknown states humanize. */
export function resolveAccountTrustLabel(
  state: string | null | undefined
): string {
  if (!state) return "";
  return (
    (ACCOUNT_TRUST_LABELS as Readonly<Record<string, string>>)[
      state.toLowerCase()
    ] ?? humanizeToken(state)
  );
}

/**
 * Whose computer it is (`users.computer_belongs_to`, 0388), as a mark. Keyed
 * by every `ComputerBelongsTo` (`@synap-core/types/computers`). Not "Yours":
 * the pod admin's list shows other people's computers too.
 */
export const COMPUTER_BELONGS_TO_LABELS = {
  person: "Personal",
  agent: "An agent's",
  shared: "Shared",
} as const;

/** The mark word for whose computer it is. Unknown values humanize. */
export function resolveComputerBelongsToLabel(
  value: string | null | undefined
): string {
  if (!value) return "";
  return (
    (COMPUTER_BELONGS_TO_LABELS as Readonly<Record<string, string>>)[
      value.toLowerCase()
    ] ?? humanizeToken(value)
  );
}

/**
 * Where a run ran (`RunWhere.kind`, `@synap-core/types/computers`), with no
 * computer name. A named computer reads "On <name>" (`runWhereLine`).
 */
export const RUN_WHERE_LABELS = {
  pod: "In the pod",
  computer: "On a computer",
  outside: "Outside the pod",
} as const;

/** The words for where a run ran. Unknown kinds humanize. */
export function resolveRunWhereLabel(kind: string | null | undefined): string {
  if (!kind) return "";
  return (
    (RUN_WHERE_LABELS as Readonly<Record<string, string>>)[
      kind.toLowerCase()
    ] ?? humanizeToken(kind)
  );
}

/**
 * What the person hears about one connection (`connectionPrefs`, 0316) — the
 * words of each notify level. Keyed by every `ConnectionNotifyLevel`;
 * `membrane/index.ts` holds the compile-time floor and the ordered options.
 */
export const CONNECTION_NOTIFY_LABELS = {
  everything: "Everything",
  problems: "Only problems",
  nothing: "Nothing",
} as const;

/**
 * Where a capture came in — `documents.metadata.intakeSource.door`, as words.
 *
 * Keyed by the WHOLE door token. `humanizeToken` keeps only the last dotted
 * segment, which is exactly wrong here: `capture.graph` would read "Graph" and
 * `calcom.webhook` "Webhook" — the part that says WHERE is the prefix. Two
 * doors may share a label when a person cannot tell them apart (`capture` and
 * `capture.execute` are both "you captured it"; Cal.com live vs backfill).
 * `capture.graph` is "Agent or app": MCP agents AND Raycast/hub clients use it.
 * An unknown door humanizes, never leaks.
 */
export const CAPTURE_DOOR_LABELS: Readonly<Record<string, string>> = {
  capture: "Capture",
  "capture.execute": "Capture",
  "capture.graph": "Agent or app",
  "message.interpret": "Chat",
  "calcom.webhook": "Cal.com",
  "calcom.backfill": "Cal.com",
  import: "Import",
  structure_again: "Structure again",
  // Unified import-door: import.graph proposals now use capture.graph proposalType
  // with source="import" — same label for the user.
};

export function resolveCaptureDoorLabel(
  door: string | null | undefined
): string {
  if (!door) return "";
  return CAPTURE_DOOR_LABELS[door.trim().toLowerCase()] ?? humanizeToken(door);
}

/**
 * IMPORT states — where an import (Import → Curate → Build) and each of its
 * items stand, as the word beside the mark.
 *
 * Its OWN table, not `STATUS_LABELS` rows: three closed domains of the import
 * contract (`@synap-core/types/imports`) share it because one header shows them
 * together — the import's PHASE (`collecting` … `done`), what Build can READ of
 * an item (`readable` … `title_only`) and the person's DECISION on it (`keep`,
 * `later`, `exclude`). The tokens do not collide across the three, and `done`
 * / `keep` must not borrow a lifecycle word from elsewhere ("Completed",
 * "Kept").
 *
 * A `needs_file` item is not broken — the pod will not scrape that platform —
 * so it names what the person can do ("Needs the file"), not a failure.
 * `title_only` says what Build will use, not what is missing.
 */
const IMPORT_STATUS_ROWS = {
  // Phase
  collecting: "Collecting",
  curating: "Curating",
  building: "Building",
  done: "Built",
  // What Build can read
  readable: "Readable",
  captions: "Captions",
  file: "File",
  needs_file: "Needs the file",
  title_only: "Title only",
  // Decision
  keep: "Keep",
  later: "Later",
  exclude: "Excluded",
  excluded: "Excluded",
  // Where an item of an import RUN stands (`focusSessions.importRun`), in the
  // order its page lists them: what needs the person first.
  failed: "Failed",
  proposed: "Waiting for your review",
  needs_a_home: "Needs a home",
  waiting: "Not created yet",
  skipped: "Skipped",
  created: "Created",
  // Why an item of a run failed or was skipped (its `reason`).
  ai_not_configured: "AI isn’t set up on this pod",
  file_unreadable: "Its file couldn’t be read",
  ai_no_answer: "The AI didn’t answer",
  ai_budget_spent: "The AI budget is spent",
  ai_unavailable: "AI is unavailable",
  not_read: "Couldn’t be read",
  approval_failed: "Couldn’t apply",
  source_gone: "No longer in the pod",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  expired: "Expired",
  reverted: "Reverted",
  // A re-import's changed item, and one it found missing.
  updated: "Updated",
  not_applied: "Not applied",
  missing: "Missing from the source",
  // How an import handled a folder (`corpusMap` handling, the run's folders).
  "folder-note": "Folder note",
  tag: "Tag",
} as const;

/** The import state rows, exactly typed: the keys of `importStatus.*`. */
export type ImportStatusLabelRows = typeof IMPORT_STATUS_ROWS;

export const IMPORT_STATUS_LABELS: Readonly<Record<string, string>> =
  IMPORT_STATUS_ROWS;

/**
 * An import state's word, in `locale` (else the ambient catalog locale),
 * through `importStatus.<token>`; an unknown token humanizes, never leaks.
 */
export function resolveImportStatusLabel(
  status: string | null | undefined,
  locale?: Locale
): string {
  if (!status) return "";
  const token = status.trim().toLowerCase();
  if (!Object.hasOwn(IMPORT_STATUS_ROWS, token)) return humanizeToken(status);
  return (
    translatedWord(`importStatus.${token}`, catalogLocaleOf(locale)) ??
    IMPORT_STATUS_ROWS[token as keyof ImportStatusLabelRows]
  );
}

/**
 * LIBRARY marks — where one kept item (or the Library itself) stands, as the
 * word beside its mark (capture-vs-library decision, wave L2). Its OWN table: the light
 * read's statuses (`@synap-core/types/imports` LIBRARY_READ_STATUSES) plus the
 * keep / archive / built marks. `over_budget` and `not_read` are not failures
 * — the item will be read ("Not read yet", "Over budget": read once the
 * budget has room);
 * `unreadable` is the one real failure. `needs_file` / `title_only` keep the
 * import table's words, so one item never reads two ways.
 */
export const LIBRARY_STATUS_LABELS: Readonly<Record<string, string>> = {
  read: "Read",
  not_read: "Not read yet",
  over_budget: "Over budget",
  unreadable: "Unreadable",
  needs_file: "Needs the file",
  // A DISPLAY key, not a stored status: a `needs_file` item an installed or
  // installable reader could read (derived live from the reader offers).
  needs_reader: "Needs a reader",
  title_only: "Title only",
  kept: "Kept",
  archived: "Archived",
  built: "Built",
  new_since_built: "New since built",
};

export function resolveLibraryStatusLabel(
  status: string | null | undefined
): string {
  if (!status) return "";
  return (
    LIBRARY_STATUS_LABELS[status.trim().toLowerCase()] ?? humanizeToken(status)
  );
}

/**
 * TRACK STATUS words — a goal's system lifecycle (`TRACK_STATUSES`,
 * `@synap-core/types/units`). Its OWN table, because two stored keys are
 * contracts that mean something narrower for a goal than the shared words
 * (`completed` reads "Completed" for a run, `archived` "Archived" for a
 * record): a goal that finished is "Closed" — how it went is its verdict —
 * and one that stopped mattering is "Dropped". `proposed` is a goal being
 * shaped, not a governance proposal: it reads "Draft" (founder D-2,
 * 2026-10-26), because "Proposed" is the word for an agent's write waiting
 * for approval. `units/track.ts` holds the compile-time floor that every
 * status has a row here.
 */
export const TRACK_STATUS_LABELS = {
  proposed: "Draft",
  agreed: "Agreed",
  ready: "Ready",
  active: "Active",
  paused: "Paused",
  completed: "Closed",
  archived: "Dropped",
} as const satisfies Readonly<Record<string, string>>;

/** The words for a track status; unknown values humanize, never leak. */
export function resolveTrackStatusLabel(
  status: string | null | undefined
): string {
  if (!status) return "";
  const key = status.trim().toLowerCase();
  return Object.hasOwn(TRACK_STATUS_LABELS, key)
    ? TRACK_STATUS_LABELS[key as keyof typeof TRACK_STATUS_LABELS]
    : humanizeToken(status);
}

/**
 * TRACK VERDICT words — how a goal ended (R1, `TRACK_VERDICTS`,
 * `@synap-core/types/units`). A classification of the ending, not a status:
 * the chip reads "Closed" or "Dropped", the verdict says why. `units/track.ts`
 * holds the compile-time floor that every verdict has a row here.
 */
export const TRACK_VERDICT_LABELS = {
  met: "Met",
  partly_met: "Partly met",
  not_met: "Not met",
  retired: "Retired",
  no_longer_needed: "No longer needed",
  impossible: "Impossible",
  replaced: "Replaced",
  mistake: "Created by mistake",
} as const satisfies Readonly<Record<string, string>>;

/** The words for a track verdict; unknown values humanize, never leak. */
export function resolveTrackVerdictLabel(
  verdict: string | null | undefined
): string {
  if (!verdict) return "";
  const key = verdict.trim().toLowerCase();
  return Object.hasOwn(TRACK_VERDICT_LABELS, key)
    ? TRACK_VERDICT_LABELS[key as keyof typeof TRACK_VERDICT_LABELS]
    : humanizeToken(verdict);
}

// ── What a goal holds (work model W2) ──────────────────────────────────────
// Each closed set lives in `@synap-core/types/units` (`units/goal.ts`), which
// holds the compile-time floor that every value has a row here and that these
// tables name nothing else. Labels, not sentences: they sit on a chip or after
// "Kind:", "Waiting on:".

/**
 * Kind of work a goal is (decision 4, `TRACK_WORK_KINDS`). `project` (a
 * one-off result) reads "Build" (founder D-7, 2026-10-26): "a Project goal in
 * project Synap" collided with the Project container.
 */
export const TRACK_WORK_KIND_LABELS = {
  project: "Build",
  flow: "Flow",
  operation: "Operation",
  investigation: "Investigation",
  incident: "Incident",
  commission: "Commission",
  pathway: "Pathway",
} as const satisfies Readonly<Record<string, string>>;

/** How well the way to the end is known (decision 4, `TRACK_UNCERTAINTY_LEVELS`). */
export const TRACK_UNCERTAINTY_LABELS = {
  clear: "Clear",
  complicated: "Complicated",
  complex: "Complex",
  chaotic: "Chaotic",
  unknown: "Unknown",
} as const satisfies Readonly<Record<string, string>>;

/** What kind of check a criterion is (R5, `CRITERION_CHECK_MEANINGS`). */
export const CRITERION_CHECK_MEANING_LABELS = {
  measured: "Measured",
  judged: "Judged by a person",
  handed_over: "Handed over",
  learning: "Learning",
  decided_outside: "Decided by an outside party",
  certified: "Certified by a third party",
} as const satisfies Readonly<Record<string, string>>;

/** Where one goal criterion stands — derived (`GOAL_CRITERION_MARKS`). */
export const GOAL_CRITERION_MARK_LABELS = {
  met: "Met",
  claimed: "Claimed",
  under_way: "Under way",
  not_met: "Not met",
  not_started: "Not started",
} as const satisfies Readonly<Record<string, string>>;

/** How an operation's period reads (R6, `OPERATION_PERIOD_MARKS`). */
export const OPERATION_PERIOD_MARK_LABELS = {
  met: "Met",
  not_met: "Not met",
  unmeasured: "Not checked",
} as const satisfies Readonly<Record<string, string>>;

/** The judge's acceptance of a claimed criterion (R2, `GOAL_ACCEPTANCE_STATES`). */
export const GOAL_ACCEPTANCE_LABELS = {
  waiting: "Waiting",
  accepted: "Accepted",
  changes_asked: "Changes asked",
  rejected: "Rejected",
} as const satisfies Readonly<Record<string, string>>;

/** What a goal or a session waits on (R4, `WAITING_ON_REASONS`) — read after "Waiting on". */
export const WAITING_ON_REASON_LABELS = {
  input: "Input",
  approval: "Approval",
  access: "Access",
  another_work: "Other work",
  // Merged into `external` (D-R4): nothing produces it; an old value reads the same.
  outside_world: "Outside party",
  external: "Outside party",
  date: "A date",
} as const satisfies Readonly<Record<string, string>>;

/**
 * Each wait kind's words (`WAIT_KINDS`, `@synap-core/types/units`, decision
 * 2): what a "Waiting on" chip says. Keyed by EVERY kind: a kind added
 * without its words stops the build.
 */
export const WAIT_KIND_LABELS = {
  answer: "Your answer",
  approval: "Your approval",
  send: "To send",
  try_it: "To try",
  access: "Access",
  decide: "Your decision",
  agent_not_running: "Agent not running",
  their_reply: "Their reply",
  their_document: "Their document",
  signature: "Signature",
  payment: "Payment",
  vendor: "Outside party",
  agent_work: "Agent at work",
  agent_stopped: "Agent stopped",
  ci: "CI",
  // A person reads "tests running", never a job's name (D-R4).
  devbox_job: "Tests running",
  merge_queue: "Merge queue",
  red_main: "Red main",
  deploy: "Deploy",
  another_work: "Other work",
  date: "A date",
  nobody: "Nobody",
} as const satisfies Readonly<Record<WaitKind, string>>;

/** The wait kind rows, exactly typed: the keys of the `waitKind.*` catalog. */
export type WaitKindLabelRows = typeof WAIT_KIND_LABELS;

/**
 * Who moves a process step on, in a person's words (`PROCESS_STEP_RUNNER_KINDS`,
 * `classifyStepRunner`, `@synap-core/types/processes`): the step strip's and
 * pod admin's runner mark, beside the gate's words (`trackStepGateLabel`,
 * `@synap-core/types/units`), which it never repeats. `automatic` is declared and
 * unreachable until W2b declares "an automation moves this step". Keyed by
 * EVERY kind.
 */
export const STEP_RUNNER_KIND_LABELS = {
  person: "You",
  ai: "An agent",
  automatic: "Runs by itself",
} as const satisfies Readonly<Record<ProcessStepRunnerKind, string>>;

/** The step runner rows, exactly typed: the keys of the `stepRunner.*` catalog. */
export type StepRunnerKindLabelRows = typeof STEP_RUNNER_KIND_LABELS;

/**
 * A STEP'S FIELDS as a person reads them on the step panel (pod admin's
 * process and automation pages; founder-approved mockup, 9 Dec 2026). Keyed
 * by the stored field: a playbook stage's `goal`, `runner`, `tools` (with its
 * `requires`), `expectedOutputs`, `subjectStatus` and `onApproved`; an
 * automation flow node's `expression`, `cases` and the fields that say what
 * it does. A step's GATE has its own
 * words (`trackStepGateLabel`, `@synap-core/types/units`).
 */
export const STEP_FIELD_LABELS = {
  name: "Name",
  goal: "Instruction",
  runner: "Worked by",
  tools: "Uses",
  expectedOutputs: "Makes",
  subjectStatus: "Moves it to",
  onApproved: "Once approved",
  expression: "Looks at",
  cases: "Branches",
  // What an automation step DOES (founder, 14 Dec 2026): the fields of its
  // flow node (`@synap-core/types/automations` `AutomationNode` `data`).
  outputType: "Does",
  profileSlug: "Kind",
  entityId: "Record",
  title: "Title",
  dedupeBy: "Matched by",
  properties: "Sets",
  filter: "Where",
  limit: "At most",
  when: "If",
  ifTrue: "Then",
  ifFalse: "Otherwise",
  checks: "Requires",
  duration: "Waits",
  prompt: "Prompt",
  inputMapping: "Inputs",
  paramsMapping: "Parameters",
  payloadMapping: "Passes on",
  playbookId: "Runs",
  automationId: "Starts",
  verbId: "Action",
  skillId: "Skill",
  method: "Method",
  url: "Calls",
  headers: "Headers",
  body: "Body",
  mode: "Mode",
  goalOverride: "Goal",
} as const satisfies Readonly<Record<string, string>>;

/** The step field rows, exactly typed: the keys of the `stepField.*` catalog. */
export type StepFieldLabelRows = typeof STEP_FIELD_LABELS;

/**
 * A device's status, the read verdict `deriveDeviceStatus` (`DEVICE_STATUSES`,
 * `@synap-core/types/device-manifest`). Its own door, not `STATUS_LABELS`:
 * `unknown` here is a device that never reported (so it says that, where the
 * generic status reads "Unknown"), and `retired` is a device the person
 * removed ("Removed", the group the Devices page folds it into). Keyed by
 * EVERY status.
 */
export const DEVICE_STATUS_LABELS = {
  online: "Online",
  offline: "Offline",
  degraded: "Degraded",
  unknown: "Not reported yet",
  retired: "Removed",
} as const satisfies Readonly<Record<DeviceStatus, string>>;

/** The device status rows, exactly typed: the keys of the `deviceStatus.*` catalog. */
export type DeviceStatusLabelRows = typeof DEVICE_STATUS_LABELS;

/**
 * A CALENDAR PERIOD (`CalendarPeriod`, `@synap-core/types/time`): what a
 * goal's check counts over ("this month") and a choice the New goal form
 * offers when a template asks for one. Keyed by EVERY period.
 */
export const CALENDAR_PERIOD_LABELS = {
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
} as const satisfies Readonly<Record<CalendarPeriod, string>>;

/** The calendar period rows, exactly typed: the keys of the `calendarPeriod.*` catalog. */
export type CalendarPeriodLabelRows = typeof CALENDAR_PERIOD_LABELS;

/**
 * A NEED's name (0426, `NEEDS` in `@synap-core/types/needs`): what a process
 * read, the need picker and a run's "missing" line call it. Keyed by EVERY
 * need slug; `needs-labels.test.ts` pins each English word to `NEEDS`' own
 * label, so the two never drift.
 */
export const NEED_LABELS = {
  "code-host": "Code host",
  "deploy-target": "Deploy target",
  gate: "Gate",
  payments: "Payments",
  messaging: "Messaging",
  email: "Email",
  calendar: "Calendar",
  "file-store": "File store",
  "media-generation": "Media generation",
  "social-publishing": "Social publishing",
  "linkedin-reach": "LinkedIn reach",
  analytics: "Analytics",
  compute: "Compute",
} as const;

/** The need rows, exactly typed: the keys of the `need.*` catalog. */
export type NeedLabelRows = typeof NEED_LABELS;

/**
 * A capability INTENT's short name (`CAPABILITY_INTENTS`), for a process
 * read's need entry and a need ref's `/<intent>`: a noun phrase, never the
 * consent sentence (`intentRunLabel`). Keyed by EVERY intent
 * (`needs-labels.test.ts`).
 */
export const INTENT_LABELS = {
  search_external: "Search outside sources",
  find_people: "Find people",
  enrich_entity: "Enrich records",
  fetch_record: "Fetch a record",
  list_records: "List records",
  send_message: "Send a message",
  request_connection: "Request a connection",
  schedule_event: "Schedule an event",
  manage_file: "Manage files",
  generate_media: "Generate media",
  capture_into_pod: "Bring data into the pod",
  run_external_job: "Run an outside job",
  connect_account: "Connect an account",
  publish_post: "Publish a post",
  delegate_agent_task: "Hand a task to an agent",
  read_webpage: "Read a web page",
  search_web: "Search the web",
  edit_video: "Edit a video",
  transcribe_media: "Transcribe media",
  download_media: "Download media",
  provision_compute: "Start a cloud machine",
  release_compute: "Stop a cloud machine",
  search_library: "Search a library",
} as const;

/** The intent rows, exactly typed: the keys of the `intent.*` catalog. */
export type IntentLabelRows = typeof INTENT_LABELS;

/**
 * What a session's runner says it is doing (0384, `RUNNER_STATES`), in a
 * person's words: the mark a session page and a needs-you row wear (decision
 * D-R1). Keyed by EVERY state: a word with no label stops the build.
 */
export const RUNNER_STATE_LABELS = {
  busy: "Working",
  idle: "Idle",
  needs_permission: "Waiting for your permission",
  needs_answer: "Waiting for your answer",
  ended: "Ended",
} as const satisfies Readonly<Record<RunnerState, string>>;

/** The runner state rows, exactly typed: the keys of the `runner.*` catalog. */
export type RunnerStateLabelRows = typeof RUNNER_STATE_LABELS;

/**
 * The words for a runner state, in `locale` (else the ambient catalog
 * locale), through `runner.<state>`; unknown values humanize, never leak.
 */
export function resolveRunnerStateLabel(
  v: string | null | undefined,
  locale?: Locale
): string {
  if (!v) return "";
  const key = v.trim().toLowerCase();
  if (!Object.hasOwn(RUNNER_STATE_LABELS, key)) return humanizeToken(v);
  return (
    translatedWord(`runner.${key}`, catalogLocaleOf(locale)) ??
    RUNNER_STATE_LABELS[key as keyof RunnerStateLabelRows]
  );
}

/**
 * Whose answer a session's runner waits on, as the READER sees it: the
 * reader themselves, or another person (by display name, when it is known).
 */
export interface RunnerWaitHolder {
  /** The reader is the person the agent waits on. */
  readonly isViewer: boolean;
  /** That person's display name, when the reader is someone else. */
  readonly name?: string | null;
}

/** The runner states that wait on one person: the only ones a holder changes. */
const RUNNER_WAIT_SENTENCES = {
  needs_permission: {
    named: "vocabulary.runner.needs_permission.named",
    unnamed: "vocabulary.runner.needs_permission.unnamed",
  },
  needs_answer: {
    named: "vocabulary.runner.needs_answer.named",
    unnamed: "vocabulary.runner.needs_answer.unnamed",
  },
} as const satisfies Partial<
  Record<
    RunnerState,
    {
      named: keyof VocabularySentencesEn;
      unnamed: keyof VocabularySentencesEn;
    }
  >
>;

/**
 * The words for a runner state FOR ITS READER (review 459d5e5b M2): "Waiting
 * for your permission" only to the person the agent waits on; another reader
 * (a room member) reads "Waiting for Ana's permission", or "Waiting for
 * permission" when that person's name is unknown. A state that waits on
 * nobody, a missing holder or the viewer's own wait read exactly
 * {@link resolveRunnerStateLabel}.
 */
export function resolveRunnerStateLabelFor(
  v: string | null | undefined,
  holder: RunnerWaitHolder | null | undefined,
  locale?: Locale
): string {
  const key = (v ?? "").trim().toLowerCase();
  if (!holder || holder.isViewer || !Object.hasOwn(RUNNER_WAIT_SENTENCES, key))
    return resolveRunnerStateLabel(v, locale);
  const sentence =
    RUNNER_WAIT_SENTENCES[key as keyof typeof RUNNER_WAIT_SENTENCES];
  const name = holder.name?.trim();
  const t = sentences(catalogLocaleOf(locale));
  return name ? t(sentence.named, { name }) : t(sentence.unnamed);
}

/**
 * The words for a wait kind, in `opts.locale` (else the ambient catalog
 * locale), through `waitKind.<kind>`; unknown values humanize, never leak.
 */
export function resolveWaitKindLabel(
  v: string | null | undefined,
  opts?: { locale?: Locale }
): string {
  if (!v) return "";
  const key = v.trim().toLowerCase();
  if (!Object.hasOwn(WAIT_KIND_LABELS, key)) return humanizeToken(v);
  return (
    translatedWord(`waitKind.${key}`, catalogLocaleOf(opts?.locale)) ??
    WAIT_KIND_LABELS[key as keyof WaitKindLabelRows]
  );
}

/**
 * The words for who moves a step on (`person` | `ai` | `automatic`, the
 * answer of `classifyStepRunner`), in `opts.locale` (else the ambient catalog
 * locale), through `stepRunner.<kind>`. Unknown kinds humanize; none is "".
 */
export function resolveStepRunnerLabel(
  kind: string | null | undefined,
  opts?: { locale?: Locale }
): string {
  if (!kind) return "";
  const key = kind.trim().toLowerCase();
  if (!Object.hasOwn(STEP_RUNNER_KIND_LABELS, key)) return humanizeToken(kind);
  return (
    translatedWord(`stepRunner.${key}`, catalogLocaleOf(opts?.locale)) ??
    STEP_RUNNER_KIND_LABELS[key as keyof StepRunnerKindLabelRows]
  );
}

/**
 * The label of a step's field (`goal` → "Instruction", `cases` →
 * "Branches"), in `opts.locale` (else the ambient catalog locale), through
 * `stepField.<field>`. An unknown field humanizes; none is "".
 */
export function resolveStepFieldLabel(
  field: string | null | undefined,
  opts?: { locale?: Locale }
): string {
  if (!field) return "";
  if (!Object.hasOwn(STEP_FIELD_LABELS, field)) return humanizeToken(field);
  return (
    translatedWord(`stepField.${field}`, catalogLocaleOf(opts?.locale)) ??
    STEP_FIELD_LABELS[field as keyof StepFieldLabelRows]
  );
}

/**
 * A calendar period's name (`month` → "Month"), in `opts.locale` (else the
 * ambient catalog locale), through `calendarPeriod.<period>`. An unknown
 * token humanizes; none is "".
 */
export function resolveCalendarPeriodLabel(
  period: string | null | undefined,
  opts?: { locale?: Locale }
): string {
  if (!period) return "";
  const key = period.trim().toLowerCase();
  if (!Object.hasOwn(CALENDAR_PERIOD_LABELS, key)) return humanizeToken(period);
  return (
    translatedWord(`calendarPeriod.${key}`, catalogLocaleOf(opts?.locale)) ??
    CALENDAR_PERIOD_LABELS[key as keyof CalendarPeriodLabelRows]
  );
}

/**
 * A device's status (`online`, `offline`, `degraded`, `unknown`), in
 * `opts.locale` (else the ambient catalog locale), through
 * `deviceStatus.<status>`. An unknown token humanizes; none is "".
 */
export function resolveDeviceStatusLabel(
  status: string | null | undefined,
  opts?: { locale?: Locale }
): string {
  if (!status) return "";
  const key = status.trim().toLowerCase();
  if (!Object.hasOwn(DEVICE_STATUS_LABELS, key)) return humanizeToken(status);
  return (
    translatedWord(`deviceStatus.${key}`, catalogLocaleOf(opts?.locale)) ??
    DEVICE_STATUS_LABELS[key as keyof DeviceStatusLabelRows]
  );
}

/**
 * A need's name (`code-host` → "Code host"), in `opts.locale` (else the
 * ambient catalog locale), through `need.<slug>`. An alias reads as its need;
 * an unknown slug humanizes; none is "".
 */
export function resolveNeedLabel(
  slug: string | null | undefined,
  opts?: { locale?: Locale }
): string {
  if (!slug) return "";
  const key = canonicalNeedSlug(slug);
  if (!key || !Object.hasOwn(NEED_LABELS, key)) return humanizeToken(slug);
  return (
    translatedWord(`need.${key}`, catalogLocaleOf(opts?.locale)) ??
    NEED_LABELS[key as keyof NeedLabelRows]
  );
}

/** Does the vocabulary name this intent (so every language has its words)? */
export function hasIntentLabel(intent: string | null | undefined): boolean {
  return !!intent && Object.hasOwn(INTENT_LABELS, intent.trim());
}

/**
 * An intent's short name (`fetch_record` → "Fetch a record"), in
 * `opts.locale` (else the ambient catalog locale), through `intent.<slug>`.
 * An unknown slug humanizes; none is "".
 */
export function resolveIntentLabel(
  intent: string | null | undefined,
  opts?: { locale?: Locale }
): string {
  if (!intent) return "";
  const key = intent.trim();
  if (!Object.hasOwn(INTENT_LABELS, key)) return humanizeToken(intent);
  return (
    translatedWord(`intent.${key}`, catalogLocaleOf(opts?.locale)) ??
    INTENT_LABELS[key as keyof IntentLabelRows]
  );
}

/**
 * The words a process read's need entry wears (`ProcessNeed`), never its raw
 * token: a `need:` entry → the need's name, and its `/<intent>` as
 * `intentLabel`; an intent entry → the intent's name; a capability entry →
 * the capability's name when the read found it, else null (the surface then
 * says "a tool it names"). The pod fills `label`/`intentLabel` in English; a
 * surface in another locale calls this with its locale. PURE.
 */
export function resolveProcessNeedLabels(
  need: Pick<ProcessNeed, "slug" | "kind"> & {
    providers?: ProcessNeed["providers"];
  },
  opts?: { locale?: Locale }
): { label: string | null; intentLabel: string | null } {
  if (need.kind === "need") {
    const ref = parseNeedRef(need.slug);
    if (!ref) {
      return {
        label: humanizeToken(need.slug.replace(/^need:/, "")),
        intentLabel: null,
      };
    }
    return {
      label: resolveNeedLabel(ref.need, opts),
      intentLabel: ref.intent ? resolveIntentLabel(ref.intent, opts) : null,
    };
  }
  if (need.kind === "intent") {
    return { label: resolveIntentLabel(need.slug, opts), intentLabel: null };
  }
  return {
    label: need.providers?.[0]?.capabilityName ?? null,
    intentLabel: null,
  };
}

/**
 * A process health's LABEL (its pill / mark text), from its reason code, in
 * `opts.locale` (else the ambient catalog locale). `waiting_on_you` reads the
 * status label door (`resolveStatusLabel("waiting_on_you")`). An unknown code
 * (a newer pod) humanizes, never leaks.
 */
export function resolveProcessHealthLabel(
  health: Pick<ProcessHealth, "reason">,
  opts?: { locale?: Locale }
): string {
  const locale = catalogLocaleOf(opts?.locale);
  if (health.reason === "waiting_on_you") {
    return resolveStatusLabel("waiting_on_you", locale);
  }
  if (!isProcessHealthReason(health.reason)) {
    return humanizeToken(health.reason);
  }
  return sentences(locale)(
    `vocabulary.processHealth.${health.reason}.label` as ProcessHealthLabelKey
  );
}

/**
 * A process health's REASON sentence (the why under the label), from its code
 * and, for `latest_unresolved`, the status it names (through
 * `resolveStatusLabel`). An unknown code humanizes.
 */
export function resolveProcessHealthReason(
  health: Pick<ProcessHealth, "reason" | "latestStatus">,
  opts?: { locale?: Locale }
): string {
  const locale = catalogLocaleOf(opts?.locale);
  if (!isProcessHealthReason(health.reason)) {
    return humanizeToken(health.reason);
  }
  const t = sentences(locale);
  if (health.reason === "latest_unresolved") {
    return t("vocabulary.processHealth.latest_unresolved.reason", {
      status: resolveStatusLabel(health.latestStatus ?? "", locale),
    });
  }
  return t(
    `vocabulary.processHealth.${health.reason}.reason` as ProcessHealthPlainReasonKey
  );
}

/**
 * A record gone QUIET (the status watcher's `quiet` signal), in words. `date`
 * is already in words: the last exchange on record or, when `never`, the day
 * the count starts (the record was created, or took its role).
 */
export function resolveQuietSignalWords(
  p: { name: string; days: number; date: string; never: boolean },
  opts?: { locale?: Locale }
): { headline: string; detail: string } {
  const t = sentences(catalogLocaleOf(opts?.locale));
  return {
    headline: t("vocabulary.signal.quiet.headline", {
      name: p.name,
      n: p.days,
    }),
    detail: p.never
      ? t("vocabulary.signal.quiet.never", { date: p.date })
      : t("vocabulary.signal.quiet.last", { date: p.date }),
  };
}

type ProcessHealthLabelKey = `vocabulary.processHealth.${Exclude<
  ProcessHealthReason,
  "waiting_on_you"
>}.label`;
type ProcessHealthPlainReasonKey = `vocabulary.processHealth.${Exclude<
  ProcessHealthReason,
  "latest_unresolved"
>}.reason`;
// COVERAGE FLOOR: a reason code without its words does not build.
type _ProcessHealthWordsCovered = [
  ProcessHealthLabelKey | ProcessHealthPlainReasonKey,
] extends [keyof VocabularySentencesEn]
  ? true
  : never;
const _processHealthWordsCovered: _ProcessHealthWordsCovered = true;
void _processHealthWordsCovered;

function isProcessHealthReason(code: string): code is ProcessHealthReason {
  return Object.hasOwn(
    vocabularySentencesEn,
    `vocabulary.processHealth.${code}.reason`
  );
}

function resolveFrom<T extends Readonly<Record<string, string>>>(
  table: T,
  value: string | null | undefined
): string {
  if (!value) return "";
  const key = value.trim().toLowerCase();
  return Object.hasOwn(table, key)
    ? table[key as keyof T]!
    : humanizeToken(value);
}

/** The words for a goal's kind of work; unknown values humanize, never leak. */
export function resolveTrackWorkKindLabel(v: string | null | undefined) {
  return resolveFrom(TRACK_WORK_KIND_LABELS, v);
}
/** The words for a goal's uncertainty; unknown values humanize, never leak. */
export function resolveTrackUncertaintyLabel(v: string | null | undefined) {
  return resolveFrom(TRACK_UNCERTAINTY_LABELS, v);
}
/** The words for a criterion's kind of check; unknown values humanize. */
export function resolveCriterionCheckMeaningLabel(
  v: string | null | undefined
) {
  return resolveFrom(CRITERION_CHECK_MEANING_LABELS, v);
}
/** The words for a goal criterion's mark; unknown values humanize. */
export function resolveGoalCriterionMarkLabel(v: string | null | undefined) {
  return resolveFrom(GOAL_CRITERION_MARK_LABELS, v);
}
/** The words for an operation's period mark; unknown values humanize. */
export function resolveOperationPeriodMarkLabel(v: string | null | undefined) {
  return resolveFrom(OPERATION_PERIOD_MARK_LABELS, v);
}
/** The words for a criterion's acceptance; unknown values humanize. */
export function resolveGoalAcceptanceLabel(v: string | null | undefined) {
  return resolveFrom(GOAL_ACCEPTANCE_LABELS, v);
}
/** The words for what a goal waits on; unknown values humanize. */
export function resolveWaitingOnReasonLabel(v: string | null | undefined) {
  return resolveFrom(WAITING_ON_REASON_LABELS, v);
}

/**
 * The goal attention groups' words (`GOAL_ATTENTION_GROUPS`,
 * `@synap-core/types/goal`): a Goals filter, a Relay tab group. Keyed by
 * every group: a group added without its words stops the build.
 */
export const GOAL_ATTENTION_GROUP_LABELS = {
  needs_you: "Needs you",
  failing: "Failing",
  running: "Repeating",
  until_done: "Until done",
  off: "Off",
} as const satisfies Readonly<
  Record<"needs_you" | "failing" | "running" | "until_done" | "off", string>
>;

/** The words for a goal attention group; unknown values humanize, never leak. */
export function resolveGoalAttentionGroupLabel(v: string | null | undefined) {
  return resolveFrom(GOAL_ATTENTION_GROUP_LABELS, v);
}

/**
 * A counted clause of the goals summary ("2 need you", "1 runs on its own")
 * and of a goal's needs-you reason ("2 runs to approve"): the verb agrees
 * with the count, so each clause has its one and other forms.
 */
const GOAL_ATTENTION_COUNT_WORDS = {
  needs_you: { one: "needs you", other: "need you" },
  failing: { one: "failing", other: "failing" },
  running: { one: "runs on its own", other: "run on their own" },
  until_done: { one: "until done", other: "until done" },
  off: { one: "off", other: "off" },
  run_approvals: { one: "run to approve", other: "runs to approve" },
} as const satisfies Readonly<Record<string, { one: string; other: string }>>;

export function goalAttentionCountWords(
  clause: keyof typeof GOAL_ATTENTION_COUNT_WORDS,
  n: number
): string {
  const w = GOAL_ATTENTION_COUNT_WORDS[clause];
  return `${n} ${n === 1 ? w.one : w.other}`;
}

/**
 * A plain move of a goal between two statuses names where it goes — "Move to
 * agreed" — because three bare "Move" items say nothing (code-core F8). The
 * one door for that label; a close, a drop or a pause keep their own verb
 * (`resolveActionLabel(move.verb)`).
 */
export function resolveTrackMoveLabel(
  status: string | null | undefined,
  locale?: Locale
): string {
  const word = resolveTrackStatusLabel(status);
  return word
    ? sentences(catalogLocaleOf(locale))("vocabulary.track.moveTo", {
        status: word.toLowerCase(),
      })
    : "";
}

/**
 * A thing's move to its next status, named by where it goes ("Move to
 * approved"): the button of a step only a person takes (a design's
 * approval). `statusLabel` is the option's own label, read off its lifecycle;
 * the same sentence as a goal's move (`resolveTrackMoveLabel`).
 */
export function resolveStatusMoveLabel(
  statusLabel: string | null | undefined,
  locale?: Locale
): string {
  const word = statusLabel?.trim();
  return word
    ? sentences(catalogLocaleOf(locale))("vocabulary.track.moveTo", {
        status: word.toLowerCase(),
      })
    : "";
}

/** The label for a goal field; an unknown key humanizes rather than leaks. */
export function resolveGoalFieldLabel(field: string | null | undefined) {
  if (!field) return "";
  return Object.hasOwn(GOAL_FIELD_LABELS, field)
    ? GOAL_FIELD_LABELS[field as keyof typeof GOAL_FIELD_LABELS]
    : humanizeToken(field);
}

/** A run's crumb to the goal it works for ("Serves · Launch the site"). */
export const SERVES_LABEL = "Serves";
/**
 * The person's pinned goals for the week (D4) — the rail group's name. Not
 * bare "This week": the phone's calendar-week page already has that name.
 */
export const THIS_WEEK_LABEL = "This week's goals";
/** The goal's close-with-a-verdict review (the judge's page and its door). */
export const DECLARE_DONE_LABEL = "Declare done";

/**
 * Where an import was STARTED (`ImportSessionCuration.origin`), as the end of
 * "Import from …" and "Started on …". Keyed by the client token each door
 * sends. An unknown origin humanizes, never leaks.
 */
export const IMPORT_ORIGIN_LABELS: Readonly<Record<string, string>> = {
  relay: "your phone",
  browser: "your computer",
  desktop: "your computer",
  extension: "the browser extension",
  cli: "the command line",
  web: "the web app",
};

export function resolveImportOriginLabel(
  origin: string | null | undefined
): string {
  if (!origin?.trim()) return "";
  return (
    IMPORT_ORIGIN_LABELS[origin.trim().toLowerCase()] ?? humanizeToken(origin)
  );
}

/**
 * The Synap apps that sign a person in through the pod's own OAuth server,
 * by their OAuth `client_id` (the backend's `FIRST_PARTY_CLIENTS` registry;
 * stored on every device's refresh tokens). The name the consent screen asks
 * about and the "Signed-in devices" list shows. An unknown id humanizes.
 */
export const FIRST_PARTY_CLIENT_NAMES: Readonly<Record<string, string>> = {
  "synap-desktop": "Synap Desktop",
  "synap-relay": "Synap Relay",
};

export function resolveFirstPartyClientName(
  clientId: string | null | undefined
): string {
  if (!clientId?.trim()) return "";
  return FIRST_PARTY_CLIENT_NAMES[clientId.trim()] ?? humanizeToken(clientId);
}

/**
 * The ways a person makes their account on a pod (the invite page, join plan
 * phase 4, decision B2): the Kratos credential they create, `synap_cloud`
 * being the `cp` OIDC provider. `noun` names the way (a chip); `action` is the
 * imperative a button says. One table, so the invite page, Settings and the
 * apps name the three ways alike. The table names the ways (and is the
 * English source); the words are read from the catalog
 * (`vocabulary.signInWay.*`), in either language.
 */
export const SIGN_IN_WAY_LABELS = {
  passkey: { noun: "Passkey", action: "Create a passkey" },
  password: { noun: "Password", action: "Create a password" },
  synap_cloud: { noun: "Synap Cloud", action: "Continue with Synap Cloud" },
} as const;

export type SignInWay = keyof typeof SIGN_IN_WAY_LABELS;

export function resolveSignInWayLabel(
  way: string | null | undefined,
  form: "noun" | "action" = "noun",
  locale?: Locale
): string {
  if (!way?.trim()) return "";
  const key = way.trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(SIGN_IN_WAY_LABELS, key))
    return humanizeToken(way);
  return sentences(catalogLocaleOf(locale))(
    `vocabulary.signInWay.${key as SignInWay}.${form}`
  );
}

/**
 * Where a key is used — the doors a person picks on the New key page, in
 * words (`@synap-core/types/grants` `KEY_USES`, stored on a template as
 * `grant_roles.uses`). The person never sees a scope token: each use names
 * the scopes it opens, and the mint door derives them (`scopesForKey`).
 */
export const KEY_USE_LABELS = {
  // Every program that calls the pod's Hub REST: a site, a CLI, a script, a computer's producer.
  // "A website or app" read wrong on a key request from the devbox (founder, 2026-10-28).
  hub: "A program, script or site (Hub API)",
  mcp: "An AI client over MCP",
  n8n: "n8n",
  "n8n-analyze": "AI analysis in n8n",
  realtime: "Live updates (realtime)",
  chat: "Chat streaming",
  skills: "Skills",
} as const;

export function resolveKeyUseLabel(use: string | null | undefined): string {
  if (!use?.trim()) return "";
  return (
    (KEY_USE_LABELS as Readonly<Record<string, string>>)[use.trim()] ??
    humanizeToken(use)
  );
}

/**
 * CAPTURE CHIP states — where one record a capture proposed stands, as the word
 * beside its mark.
 *
 * Its OWN table, not `STATUS_LABELS` rows: these are capture-chip states, and
 * two of them share a token with a proposal lifecycle state that must keep its
 * own word elsewhere. `pending` here is a chip HELD BY GOVERNANCE ("Waiting for
 * approval"); on a proposal row it stays "Pending". `proposed` here is a record
 * the AI suggested that nobody has filed yet ("Suggested") — not a proposal row.
 * A refused chip reads "Rejected", the one word for a refusal (`STATUS_LABELS`).
 * Keys are the client's chip-state tokens plus their spelled-out aliases; any
 * other state (`failed`) is a plain lifecycle state and reads as one.
 */
export const CAPTURE_CHIP_STATE_LABELS: Readonly<Record<string, string>> = {
  proposed: "Suggested",
  suggested: "Suggested",
  filing: "Filing",
  filed: "Filed",
  pending: "Waiting for approval",
  awaiting_approval: "Waiting for approval",
  refused: "Rejected",
  rejected: "Rejected",
};

export function resolveCaptureChipStateLabel(
  state: string | null | undefined
): string {
  if (!state) return "";
  return (
    CAPTURE_CHIP_STATE_LABELS[state.trim().toLowerCase()] ??
    resolveStatusLabel(state)
  );
}

/**
 * Where a space stands with its TEMPLATE — the person's next step, as the
 * words of its mark. One table for every surface that draws the step (the
 * desktop banner, the space page, the catalog card and detail, the CLI), so
 * the same space never reads two ways (review2 UF7 / UX-S3).
 *
 * The step itself is classified from the pod's template-health row by ONE
 * rule (`classifyTemplateHealth`, `@synap-core/web/marketplace`):
 *   - `update` — a newer template version is published;
 *   - `unfinished` — the last apply failed, partly applied, or never ran its
 *     second layer (and an awaiting one whose proposals were all decided);
 *   - `awaiting-approval` — the last apply waits on proposals still pending;
 *   - `needs-consent` — the update would change existing records and waits
 *     for a person to agree to those data changes;
 *   - `agent-asked` — an agent filed a proposal to update this space;
 *   - `current` — nothing to do.
 * Keyed by `TemplateStep`, so a new step is a BUILD error here until it is
 * named. "Waiting for approval" is the same words the capture chip uses for
 * the same idea (`CAPTURE_CHIP_STATE_LABELS.awaiting_approval`).
 */
export const TEMPLATE_STEPS = [
  "update",
  "unfinished",
  "awaiting-approval",
  "needs-consent",
  "agent-asked",
  "current",
] as const;
export type TemplateStep = (typeof TEMPLATE_STEPS)[number];

export const TEMPLATE_STEP_LABELS: Readonly<Record<TemplateStep, string>> = {
  update: "Update available",
  unfinished: "Not finished",
  "awaiting-approval": "Waiting for approval",
  "needs-consent": "Needs your OK",
  "agent-asked": "Asked by an agent",
  current: "Up to date",
};

/** A template step's words; an unknown step humanizes rather than leaks. */
export function resolveTemplateStepLabel(
  step: TemplateStep | (string & {})
): string {
  return (
    (TEMPLATE_STEP_LABELS as Readonly<Record<string, string>>)[step] ??
    humanizeToken(step)
  );
}

/**
 * What a package update does to ONE field, as the words of its mark — the
 * state the pod's plan computes (`@synap-core/types/package-updates`). One
 * table for pod admin, the CLI, Relay and MCP, so a field never reads two ways.
 * Keyed by `PackageFieldState`: a new state is a BUILD error until it is named.
 */
export const PACKAGE_FIELD_STATE_LABELS: Readonly<
  Record<PackageFieldState, string>
> = {
  updates: "Updates",
  yours: "Stays yours",
  both: "Both changed",
  same: "Same",
};

/** A field state's words; an unknown state humanizes rather than leaks. */
export function resolvePackageFieldStateLabel(
  state: PackageFieldState | (string & {})
): string {
  return (
    (PACKAGE_FIELD_STATE_LABELS as Readonly<Record<string, string>>)[state] ??
    humanizeToken(state)
  );
}

/** What a package update needs from a person, as the words of its group. */
export const PACKAGE_UPDATE_NEEDS_LABELS: Readonly<
  Record<PackageUpdateNeeds, string>
> = {
  consent: "Needs your OK",
  choice: "Has choices for you",
  review: "Waiting for your yes",
  nothing: "Yours, nothing to update",
};

/** An update's group words; an unknown value humanizes rather than leaks. */
export function resolvePackageUpdateNeedsLabel(
  needs: PackageUpdateNeeds | (string & {})
): string {
  return (
    (PACKAGE_UPDATE_NEEDS_LABELS as Readonly<Record<string, string>>)[needs] ??
    humanizeToken(needs)
  );
}

/**
 * A package field's name for a person. The row field names the install wrote
 * are code (`body`, `flowDefinition`); these are the ones whose humanized form
 * would mislead. Every other key humanizes.
 */
const PACKAGE_FIELD_LABELS: Readonly<Record<string, string>> = {
  body: "Instructions",
  code: "Code",
  flowDefinition: "Steps",
  triggerConfig: "Trigger",
  // A playbook's.
  goalTemplate: "Goal",
  subjectProfile: "What it works on, and when it starts",
  "metadata.goal": "Goal settings",
  providerSpec: "Provider",
  config: "Settings",
  query: "Query",
  executionMode: "Run mode",
  timeoutSeconds: "Time limit",
  // A state's (`constraints.enumOptions`).
  tone: "Color",
  // An agent template's fields (`agent_templates`, catalog kind `agent`).
  harness: "Agent type",
  aliases: "Other agent types",
  worker: "Takes handed work",
  tried: "Tried on a computer",
  detect: "How it is found on a computer",
  installPackage: "What installs it",
  wake: "How a computer starts it",
  practices: "Skills its agents get",
  toolProfile: "Tools its agents start with",
  toolGroups: "Tool groups its agents start with",
  mcp: "Where it reads its MCP servers",
  accepts: "Work it takes",
  run: "How its runs are read",
  requires: "Sign-in check",
  launch: "How a person starts it",
  reopen: "How a conversation is reopened",
  doors: "How it reaches the pod",
  mark: "Its logo",
  connect: "How a person connects it",
};

export function resolvePackageFieldLabel(key: string): string {
  return PACKAGE_FIELD_LABELS[key] ?? humanizeToken(key);
}

/**
 * PROVENANCE labels — "who or what produced this", as a human word.
 *
 * ── Why this table exists BEFORE anything renders provenance ───────────────
 * The database carries THREE incompatible spellings of the same idea, and
 * `generated.d.ts` documents the fork as intentional:
 *
 *   `ProvenanceKind`               human | ai_agent | system
 *     (`schema/provenance.ts` — entities, documents, relations, facets)
 *   `CellInstanceCreatedByKind`    user  | agent    | system
 *     (`schema/cell-instances.ts`)
 *   `messages.authorType`          human | ai_agent | external | bot
 *
 * That fork is HARMLESS today for exactly one reason: no frontend file renders
 * either column. The moment one does, the surface has to turn `ai_agent` into
 * a word — and `.claude/rules/vocabulary.md` forbids it hand-writing a label
 * map to do so. This is that door, opened first, so the first renderer has
 * somewhere to go.
 *
 * `human`/`user` resolve to the SAME word, and so do `ai_agent`/`agent`. That
 * collapse is the point: they are two DB spellings of one idea, and a user
 * must never be able to tell from the screen which table a row came out of.
 *
 * ── What this deliberately does NOT do ─────────────────────────────────────
 *  • It does NOT unify the DB enums. Three columns with different value sets
 *    is a migration and a separate decision; this unifies the LABEL only.
 *  • It is NOT a predicate. "Was this agent-made?" is a governance question
 *    answered by the policy engine, never by comparing a display string.
 *  • `external` and `bot` are NOT folded into the others. A WhatsApp contact
 *    who sent a message is a PERSON outside the pod, and a system-generated
 *    bot message is neither a person nor an AI agent. Flattening those into
 *    "Person"/"AI agent" would destroy a real distinction — the same mistake
 *    as collapsing the two verb moods.
 */
export const PROVENANCE_LABELS: Readonly<Record<string, string>> = {
  // ProvenanceKind + messages.authorType
  human: "Person",
  // CellInstanceCreatedByKind — the same idea, spelled differently.
  user: "Person",
  ai_agent: "AI agent",
  agent: "AI agent",
  system: "System",
  // messages.authorType only: a real person reaching the pod from OUTSIDE it
  // (WhatsApp, Slack) — not a pod user, and not an agent.
  external: "External",
  // messages.authorType only: an automated system message. Distinct from
  // `ai_agent` (a reasoning agent) and from `system` (the platform itself).
  bot: "Bot",
  // A stranger who filed through a public form (Sites W4). The proposal carries
  // the form's own actor as `agentUserId`, but NOBODY'S MODEL wrote it — so it
  // must never read "AI agent". The discriminator is the actor row
  // (`guestProvenanceFor` in the pod), never the display string.
  guest: "Guest",
};

/**
 * The human label for a provenance value, whichever of the three columns it
 * came from. Unknown values humanize rather than leak, so a new DB enum member
 * can never reach a user as a raw token.
 */
export function resolveProvenanceLabel(
  kind: string | null | undefined
): string {
  if (!kind) return "";
  return PROVENANCE_LABELS[kind.toLowerCase()] ?? humanizeToken(kind);
}

/**
 * SUBMISSION OUTCOME — what happens to a public form's submission, keyed by the
 * form's stored `mode` (`FormConfig.mode` in the pod, `"direct" | "proposal"`).
 *
 * Its OWN table: a mode is neither a lifecycle status (`STATUS_LABELS`) nor a
 * verb. It is the promise the owner reads when choosing a mode, and the mark a
 * reviewer reads on a submission: `proposal` → it waits for the owner;
 * `direct` → it became a record straight away. Humanized, the tokens would say
 * "Proposal" / "Direct" — the mechanism, not the consequence.
 *
 * The public REPLY never uses this: the anonymous door answers a constant 202
 * whatever the mode (W4, no oracle). This is owner-side vocabulary only.
 */
export const SUBMISSION_OUTCOME_LABELS: Readonly<Record<string, string>> = {
  proposal: "Held for your review",
  direct: "Added immediately",
};

export function resolveSubmissionOutcomeLabel(
  mode: string | null | undefined
): string {
  if (!mode) return "";
  return SUBMISSION_OUTCOME_LABELS[mode.toLowerCase()] ?? humanizeToken(mode);
}

/**
 * BLOCKED-REASON labels — why an agent could not take a deliverable, as a
 * human word.
 *
 * ── Why this is its OWN table, not a STATUS_LABELS block ───────────────────
 * `STATUS_LABELS`'s own scope note says it holds LIFECYCLE STATES and is not a
 * dumping ground. A blocked reason is not a state the slot is in — the slot is
 * `pending`, same as any other. It is a CLASSIFICATION of the obstacle, a
 * different closed domain, and it collides on `capability` and `decision` with
 * `OBJECT_NOUNS` — two tables that must not merge.
 *
 * ── Why the labels are not just `humanizeToken` ────────────────────────────
 * They would be ambiguous. Rendered bare, "Capability" and "Decision" read as
 * the OBJECT KINDS of the same name (a capability record, a decision record),
 * not as "the tool does not exist" and "a person has to choose". The parallel
 * "<thing> missing" / "<thing> block" phrasing is deliberate: the six read as
 * one taxonomy at a glance, which is the whole job of a closed set.
 *
 * MOOD does not apply — these are not verbs. A blocker is named the same way
 * whether it is open or was cleared last week; the tense lives on the slot's
 * own lifecycle, not here.
 *
 * The value set is defined ONCE, as `BLOCKED_REASONS` in `@synap/playbooks`
 * (the home of the `ExpectedOutput` interface that carries it). This package
 * is dependency-free by design and so mirrors the keys; the parity tripwire in
 * `@synap/api` (`__tripwires__/blocked-reason-vocabulary-parity.test.ts`)
 * derives the set from that constant and fails if a value has no label here.
 */
export const BLOCKED_REASON_LABELS: Readonly<Record<string, string>> = {
  /** A secret to mint or store. */
  credential: "Credential missing",
  /** A governance rule to write. */
  permission: "Permission missing",
  /** The tool does not exist. NOT the `capability` object kind. */
  capability: "Capability missing",
  /** A rule to change, or to accept. */
  policy: "Policy block",
  /** Honestly terminal: a choice only a person can make. */
  decision: "Human decision",
  /** Honestly terminal: an action in the world. */
  physical: "Physical action",
};

/**
 * The human label for a blocked reason. Unknown values humanize rather than
 * leak — but the set is CLOSED at the parse (`expectedOutputWireSchema`), so an
 * unknown value reaching here means something bypassed a door, not that the
 * taxonomy grew.
 */
export function resolveBlockedReasonLabel(
  reason: string | null | undefined
): string {
  if (!reason) return "";
  return BLOCKED_REASON_LABELS[reason.toLowerCase()] ?? humanizeToken(reason);
}

/**
 * RETIRED-REASON labels — why an expected output stopped being owed without
 * being delivered (`slot.retiredReason`). Its OWN closed domain, for the same
 * reason blocked reasons are: it is not a lifecycle state (the slot reads
 * "gone" either way) but a CLASSIFICATION of why.
 *
 * The value set is defined ONCE, as `OUTPUT_RETIRED_REASONS` in
 * `@synap/playbooks`; the parity tripwire in `@synap/api`
 * (`__tripwires__/retired-reason-vocabulary-parity.test.ts`) fails if a value
 * has no row here. Not verbs, so no mood.
 */
export const OUTPUT_RETIRED_REASON_LABELS: Readonly<Record<string, string>> = {
  /** The session was cancelled with the slot still owed. */
  session_cancelled: "Job cancelled",
  /**
   * The decision this slot asked about was settled on the decision itself
   * (accepted / rejected / superseded), so the question is moot.
   */
  decision_resolved: "Decided elsewhere",
  /** The agent withdrew a deliverable it had declared (`retireOutput`). */
  withdrawn: "Withdrawn",
  /** The session ended with the agent's own question (confirm / choose) still open. */
  session_ended: "Job ended",
  /** A proposed decision a person wrote asked them with no agent behind it. */
  not_asked: "Not asked by anyone",
  /** A playbook param's value arrived by another door, so its question is moot. */
  param_supplied: "Value already given",
  /** Nobody answered by its `lapsesAt`: it went back to the agent with its stated default. */
  lapsed: "No answer in time",
  /** Its `resolvesWhen` event happened: it closed by itself, no answer written. */
  resolved: "Closed by itself",
  /** Folded into an open question on the same subject. */
  merged: "Merged into another question",
  /** The answer reached it from elsewhere (the same subject, a decided decision). */
  answered_elsewhere: "Answered elsewhere",
  /** Dropped on purpose: a lapsed question whose default is to drop it, or dropped by the person. */
  dropped: "Dropped",
  /** Replaced by a newer question on the same matter. */
  superseded: "Replaced",
};

/** The human label for a retired reason; unknown values humanize, never leak. */
export function resolveRetiredReasonLabel(
  reason: string | null | undefined
): string {
  if (!reason) return "";
  return (
    OUTPUT_RETIRED_REASON_LABELS[reason.toLowerCase()] ?? humanizeToken(reason)
  );
}

/**
 * The GLYPH for each blocked reason — `ui-composition.md` §1, "state is a MARK,
 * not a sentence": a reader knows what kind of obstacle it is before reading.
 *
 * Lucide icon NAMES (the `ObjectKindDef.icon` convention), never bound
 * components: relay (`lucide-react-native`) and the browser (`lucide-react`)
 * each resolve the name, so both draw the same mark from ONE table. Moved here
 * from relay's `owed-slot-detail.ts` so the browser does not grow a second map.
 *
 * TONE is deliberately NOT part of the mark: a blocker chip stays neutral and
 * the reason lives in its label + glyph, never in a colour (a missing
 * credential is not an error and not a warning).
 *
 * Same key set as {@link BLOCKED_REASON_LABELS}; the api parity tripwire
 * (`blocked-reason-vocabulary-parity.test.ts`) derives `BLOCKED_REASONS` and
 * fails if a value has no glyph here.
 */
export const BLOCKED_REASON_ICONS: Readonly<Record<string, string>> = {
  credential: "KeyRound",
  capability: "Plug",
  permission: "ShieldAlert",
  policy: "Scale",
  decision: "Gavel",
  physical: "Hand",
};

/** The glyph for a value that bypassed a door — never a row in the table. */
export const BLOCKED_REASON_FALLBACK_ICON = "CircleHelp";

/** The glyph NAME for a blocked reason; unknown/absent ⇒ the fallback mark. */
export function resolveBlockedReasonIcon(
  reason: string | null | undefined
): string {
  if (!reason) return BLOCKED_REASON_FALLBACK_ICON;
  return (
    BLOCKED_REASON_ICONS[reason.trim().toLowerCase()] ??
    BLOCKED_REASON_FALLBACK_ICON
  );
}

/**
 * COUNT NOUNS for what one session owes the person — the words of a needs-you
 * session card's summary ("2 decisions", "1 action · 1 decision").
 *
 * Keyed by the item's needs-you kind (`@synap-core/types/needs-you`
 * `needsYouItemKind`): an owed slot counts by its BLOCKED REASON (same keys as
 * {@link BLOCKED_REASON_LABELS}, but a countable noun, not a chip label —
 * "Human decision" is a label, "decision" is what you count), a draft's asks
 * as `ask`, a session awaiting acceptance as `review`, and an owed slot that
 * recorded no reason as `owed`. `[singular, plural]`, lower case: the noun
 * sits after a number, mid-phrase.
 */
const NEEDS_YOU_ITEM_NOUN_ROWS = {
  decision: ["decision", "decisions"],
  physical: ["action", "actions"],
  credential: ["credential", "credentials"],
  permission: ["permission", "permissions"],
  capability: ["missing tool", "missing tools"],
  policy: ["policy block", "policy blocks"],
  ask: ["ask", "asks"],
  review: ["review", "reviews"],
  owed: ["thing", "things"],
  /** The Inbox's routine bucket — a batch of reversible routine changes (`needsYouBuckets`). */
  routine: ["routine change", "routine changes"],
} satisfies Readonly<Record<string, readonly [string, string]>>;

export const NEEDS_YOU_ITEM_NOUNS: Readonly<
  Record<string, readonly [string, string]>
> = NEEDS_YOU_ITEM_NOUN_ROWS;

/** The needs-you count rows, exactly typed: the keys of `needsYou.count.*`. */
export type NeedsYouItemNounRows = typeof NEEDS_YOU_ITEM_NOUN_ROWS;

/**
 * "<n> <noun>" for one needs-you item kind, through its plural message
 * (`needsYou.count.<kind>`: "1 decision", "3 decisions"; French "0 décision").
 * An unknown kind humanizes (lower-cased, English suffix rules), never leaks.
 */
export function resolveNeedsYouItemCount(
  kind: string | null | undefined,
  n: number,
  locale?: Locale
): string {
  const loc = catalogLocaleOf(locale);
  const key = (kind ?? "owed").trim().toLowerCase();
  if (Object.hasOwn(NEEDS_YOU_ITEM_NOUNS, key)) {
    return vocabularyT(loc)(
      `needsYou.count.${key as keyof NeedsYouItemNounRows}`,
      { n }
    );
  }
  const noun = humanizeToken(key).toLowerCase();
  return sentences(loc)("vocabulary.needsYou.count.uncurated", {
    n,
    noun,
    nouns: pluralizeFallback(noun),
  });
}

/**
 * The needs-you rule's FOLDS (decision E, `@synap-core/types/needs-you/rule`):
 * the section name every surface draws, and the one line that says what the
 * fold is for. One map, so relay and the browser can never word a fold twice.
 */
const NEEDS_YOU_FOLD_WORDS: Record<
  NeedsYouFold,
  { label: string; hint: string }
> = {
  working: {
    label: "Working",
    hint: "An agent is on it: it asks you when you can",
  },
  stopped: {
    label: "Stopped",
    hint: "No agent moved it for 7 days: resume or close",
  },
  review_later: { label: "Review later", hint: "Asked more than 7 days ago" },
  from_system: {
    label: "From the system",
    hint: "No agent asked this: the system raised it",
  },
  changes_to_review: {
    label: "Changes to review",
    hint: "Nothing waits on these: open one to approve or decline it",
  },
};

/**
 * The headline's age partition (`needsYouRows(...).older`): real asks of the
 * headline waiting more than 7 days. Never bare "Older" (rv-ui-ux D3): it
 * says what the rows have in common, not that they are old.
 */
export const NEEDS_YOU_OLDER_LABEL = "Waiting over a week";

/** A fold's section name ("Stopped"). An unknown fold humanizes, never leaks. */
export function resolveNeedsYouFoldLabel(fold: string): string {
  return (
    NEEDS_YOU_FOLD_WORDS[fold as NeedsYouFold]?.label ?? humanizeToken(fold)
  );
}

/** A fold's one-line hint ("No agent moved it for 7 days: resume or close"); null when unknown. */
export function resolveNeedsYouFoldHint(fold: string): string | null {
  return NEEDS_YOU_FOLD_WORDS[fold as NeedsYouFold]?.hint ?? null;
}

/**
 * The GLYPH of a needs-you row's REASON (`needsYouReasonOf`,
 * `@synap-core/types/needs-you`) — what KIND of ask a row is, read before its
 * title (ui-composition §1: state is a mark). Lucide names, as
 * {@link BLOCKED_REASON_ICONS}: relay and the browser each bind name → glyph.
 *
 * It EXTENDS the blocker table (an owed slot keeps its blocker's glyph) with
 * the reasons that are not blockers. A sibling table, never new rows in
 * `BLOCKED_REASON_ICONS`: that key set IS the closed `BLOCKED_REASONS`, pinned
 * by the api parity tripwire (`blocked-reason-vocabulary-parity.test.ts`).
 * TONE is not part of it: the row's unit state keeps the colour.
 */
export const NEEDS_YOU_REASON_ICONS: Readonly<Record<string, string>> = {
  ...BLOCKED_REASON_ICONS,
  /** A question an agent or a capture asks the person. */
  ask: "MessageCircle",
  /** A session's work waiting to be looked at and accepted. */
  review: "Eye",
  /** Failed work — a run or an automation that broke. */
  failure: "TriangleAlert",
  /** An owed slot that recorded no reason. */
  owed: "CircleDot",
  /** A goal's verdict owed by its judge or owner (in review, an impossible report). */
  judgement: "Scale",
};

/** The glyph NAME for a needs-you reason; unknown/absent ⇒ the fallback mark. */
export function resolveNeedsYouReasonIcon(
  reason: string | null | undefined
): string {
  if (!reason) return BLOCKED_REASON_FALLBACK_ICON;
  return (
    NEEDS_YOU_REASON_ICONS[reason.trim().toLowerCase()] ??
    BLOCKED_REASON_FALLBACK_ICON
  );
}

/**
 * The reason mark's spoken name (its tooltip and accessible label). A blocker
 * keeps its chip label ("Credential missing"); the person's own choice reads
 * "Decision" — "Human decision" is the chip's wording beside an agent's
 * blockers, redundant on an Inbox row that is always the person's.
 */
export const NEEDS_YOU_REASON_LABELS: Readonly<Record<string, string>> = {
  ...BLOCKED_REASON_LABELS,
  decision: "Decision",
  ask: "Question",
  review: "Review",
  failure: "Failed",
  owed: "Owed",
  judgement: "Judgement",
};

export function resolveNeedsYouReasonLabel(
  reason: string | null | undefined
): string {
  if (!reason) return "";
  const key = reason.trim().toLowerCase();
  return NEEDS_YOU_REASON_LABELS[key] ?? humanizeToken(key);
}

/**
 * The Inbox's four FILTERS (`NEEDS_YOU_BUCKETS`, founder decision 3A,
 * 2026-10-19) — a closed classification of needs-you rows, plural because a
 * filter names a population. The rule that files a row is `needsYouBucketOf`.
 */
export const NEEDS_YOU_BUCKET_LABELS: Readonly<Record<NeedsYouBucket, string>> =
  {
    decision: "Decisions",
    question: "Questions",
    routine: "Routine changes",
    broken: "Broken",
  };

export function resolveNeedsYouBucketLabel(bucket: NeedsYouBucket): string {
  return NEEDS_YOU_BUCKET_LABELS[bucket] ?? humanizeToken(bucket);
}

/**
 * NOTIFICATION-CATEGORY labels — the five buckets `notification_preferences`
 * and `NOTIFICATION_REGISTRY` sort every notification type into.
 *
 * ── Why this is here and not humanized at the call site ────────────────────
 * `humanizeToken("ai")` returns "Ai". That alone is the reason a curated row
 * is needed: the acronym is the one member the generic sentence-caser cannot
 * get right, and a call site that "fixes" it with its own `toUpperCase` is how
 * the six incompatible `humanizeKey` copies happened. The other four are
 * curated alongside it so the set reads as one taxonomy and a picker's group
 * headers can never half-agree.
 *
 * ── Why its own table ──────────────────────────────────────────────────────
 * These are not lifecycle states (`STATUS_LABELS`) and not object kinds
 * (`OBJECT_NOUNS`) — `data` and `system` would collide with both readings.
 * They are a closed classification of delivery, a different domain.
 *
 * The value set is defined ONCE, as `NotificationCategory` in
 * `@synap/database` (and mirrored by the `notification_category` PG enum).
 * This package is dependency-free by design and so mirrors the keys.
 */
export const NOTIFICATION_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  /** Proposals and AI requests awaiting a human. */
  governance: "Governance",
  /** Connector syncs and entity events. */
  data: "Data",
  /** Agent completions and skill triggers. NOT "Ai". */
  ai: "AI",
  /** Updates, errors, storage. */
  system: "System",
  /** External messages — Gmail, Slack, and the rest. */
  inbox: "Inbox",
};

/**
 * The human label for a notification category. Unknown values humanize rather
 * than leak, so a sixth category added to the PG enum can never reach a
 * settings screen as a raw token.
 */
export function resolveNotificationCategoryLabel(
  category: string | null | undefined
): string {
  if (!category) return "";
  return (
    NOTIFICATION_CATEGORY_LABELS[category.toLowerCase()] ??
    humanizeToken(category)
  );
}

/**
 * NOTIFICATION ROUTING-RULE labels — the values
 * `notification_preferences.routingRules` maps a notification type (or
 * category) onto, as a human choice in a settings picker.
 *
 * ── Why curated, not humanized ─────────────────────────────────────────────
 * `humanizeToken` gets two of the four wrong on its own: `in_app` → "In app"
 * and `os` → "Os". The same argument as the `ai` → "AI" row above, and the
 * same reason it belongs in this table rather than in a `charAt(0)` at the
 * call site.
 *
 * ── Why these words ────────────────────────────────────────────────────────
 * The labels name the DELIVERY the user gets, not the machine token's shape:
 * `os` is the channel that rings a phone, so "Push only" is what it means to
 * the person choosing it. `mute` is "Off" rather than "Muted" because the row
 * is never persisted at all — nothing arrives, not even in the bell.
 *
 * `telegram` is deliberately ABSENT. It is a legal `routingRules` value in the
 * type union but has no transport (`NotificationService.resolveChannels` logs
 * "not implemented" and falls back to defaults), so the catalogue never offers
 * it and no picker should render it. Leaving it out of this table is not an
 * omission: if one ever reaches a surface it humanizes to "Telegram", which is
 * honest, rather than being given a curated label that implies it works.
 */
export const NOTIFICATION_ROUTING_RULE_LABELS: Readonly<
  Record<string, string>
> = {
  /** Both delivering channels: the bell and a device push. */
  all: "In-app + Push",
  /** The `os` channel alone — what rings a phone. */
  os: "Push only",
  /** The bell alone; no device push. */
  in_app: "In-app only",
  /** Not persisted, not emitted, not pushed. */
  mute: "Off",
};

/**
 * The human label for a routing-rule value. Unknown values humanize rather
 * than leak, so `telegram` — or a sixth token added to the column's
 * vocabulary — can never reach a settings screen as a raw token.
 */
export function resolveNotificationRoutingRuleLabel(
  rule: string | null | undefined
): string {
  if (!rule) return "";
  return (
    NOTIFICATION_ROUTING_RULE_LABELS[rule.toLowerCase()] ?? humanizeToken(rule)
  );
}

// ─── Withheld objects (a reference the viewer may not open) ──────────────────

/**
 * The label for an object that EXISTS but that the viewer may not read — e.g. a
 * colleague's session named on a proposal or run the viewer can see (decision
 * D1, 2026-09-26: a session's title/goal is content). It replaces the title and
 * renders with no door; it never carries the object's name, goal or id.
 *
 *   "focus_session" → "Private session"
 *
 * The noun comes from {@link resolveObjectNoun}, so the placeholder can never
 * call the kind something the rest of the product does not. Its first letter
 * is lowered unless it opens an acronym ("API key" stays "API key").
 */
export function resolvePrivateObjectLabel(
  kind: string | null | undefined,
  locale?: Locale
): string {
  const t = sentences(catalogLocaleOf(locale));
  if (!kind) return t("vocabulary.private.unnamed");
  return t(
    "vocabulary.private",
    nounParams(resolveNoun(kind, catalogLocaleOf(locale)))
  );
}

/**
 * The mark on a proposal the viewer may SEE but not DECIDE because its subject
 * is an object only its members may read (founder decision 2026-09-27: nobody
 * decides what they cannot read — the pod's review reason `session-only`). A
 * CHIP label, never a sentence; it replaces the Approve / Reject buttons.
 *
 *   "focus_session" → "Session members decide"
 *
 * The noun comes from {@link resolveObjectNoun}, like the private placeholder.
 */
export function resolveMembersDecideLabel(
  kind: string | null | undefined,
  locale?: Locale
): string {
  const t = sentences(catalogLocaleOf(locale));
  if (!kind) return t("vocabulary.membersDecide.unnamed");
  return t(
    "vocabulary.membersDecide",
    nounParams(resolveNoun(kind, catalogLocaleOf(locale)))
  );
}

/**
 * Why the send door sent nothing: the recipient person is marked do not
 * contact (`doNotContact` on the person, founder 2026-11-09). ONE sentence for
 * every door that refuses it (the send door's `error`, an approval's failure).
 * `name` is the person's title, else "this person"; `reason` is their
 * `doNotContactReason`, said as written, omitted when empty.
 */
export function resolveDoNotContactRefusal(params: {
  name?: string | null;
  reason?: string | null;
  locale?: Locale;
}): string {
  const t = sentences(catalogLocaleOf(params.locale));
  const name =
    params.name?.trim() || t("vocabulary.refusal.doNotContact.unnamed");
  const reason = params.reason?.trim();
  return reason
    ? t("vocabulary.refusal.doNotContact.reason", { name, reason })
    : t("vocabulary.refusal.doNotContact", { name });
}

/**
 * Why a NAMED agent cannot take a person's work: THE route's refusals
 * (`route.ts` `RouteRefusal`) plus `wrong_work`, the hand-off's (decision
 * a47cab7b: the session's work protocol is not one the agent's template
 * accepts and its computer takes).
 */
export const ROUTE_REFUSAL_REASONS = [
  "paused",
  "not_owned",
  "wrong_reach",
  "not_member",
  "wrong_work",
] as const;
export type RouteRefusalReason = (typeof ROUTE_REFUSAL_REASONS)[number];

/**
 * A work protocol (`@synap-core/types/agents` `WORK_PROTOCOLS`: `code`,
 * `work-folder`) as the work it names, mid-sentence ("code work"). An
 * unknown one humanizes.
 */
export function resolveWorkProtocolLabel(
  protocol: string,
  opts?: { locale?: Locale }
): string {
  const t = sentences(catalogLocaleOf(opts?.locale));
  if (protocol === "code") return t("vocabulary.workProtocol.code");
  if (protocol === "work-folder")
    return t("vocabulary.workProtocol.work-folder");
  return humanizeToken(protocol).toLowerCase();
}

/**
 * The person's "my orchestrator may hand work without asking" switch for one
 * space, as the ONE sentence a surface shows beside it (`enabled` = the
 * switch). `who` is the orchestrator's name (Synap AI by default).
 */
export function resolveOrchestratorHandOffLine(p: {
  enabled: boolean;
  who: string;
  locale?: Locale;
}): string {
  const t = sentences(catalogLocaleOf(p.locale));
  return p.enabled
    ? t("vocabulary.orchestratorHandOff.on", { who: p.who })
    : t("vocabulary.orchestratorHandOff.off", { who: p.who });
}

/**
 * The card of an open access request (plan aad5dabc S1): 'For "<work>", API
 * key "K" needs: Run tools', or without the lead when no blocked work is on
 * file. `needs` are the permissions' own labels (`permissionLabel`), shown
 * as given; `more` counts the ones left out.
 */
export function resolveAccessWidenTitle(p: {
  key: string;
  work?: string | null;
  needs: readonly string[];
  more: number;
  locale?: Locale;
}): string {
  const t = sentences(catalogLocaleOf(p.locale));
  const needs = p.needs.join(", ");
  const work = p.work?.trim();
  return work
    ? t("vocabulary.accessWiden.needsFor", {
        work,
        key: p.key,
        needs,
        more: p.more,
      })
    : t("vocabulary.accessWiden.needs", { key: p.key, needs, more: p.more });
}

/** Why the switch refused a caller: only the person sets it. */
export function resolveOrchestratorHandOffPersonOnlyLine(opts?: {
  locale?: Locale;
}): string {
  return sentences(catalogLocaleOf(opts?.locale))(
    "vocabulary.orchestratorHandOff.personOnly"
  );
}

/**
 * A route refusal as the ONE sentence a person (or the AI relaying it)
 * reads. `who` is the agent's name. For `wrong_work`, `work` is the
 * session's protocol and `takes` what the agent may be handed
 * (`allowedWorkProtocols`): with nothing allowed the sentence says the two
 * sides have nothing in common. There are two protocols, so an agent that
 * cannot take `work` takes at most the other one.
 */
export function resolveRouteRefusalLine(p: {
  reason: RouteRefusalReason;
  who: string;
  work?: string | null;
  takes?: readonly string[] | null;
  locale?: Locale;
}): string {
  const t = sentences(catalogLocaleOf(p.locale));
  const who = p.who;
  switch (p.reason) {
    case "paused":
      return t("vocabulary.refusal.route.paused", { who });
    case "not_owned":
      return t("vocabulary.refusal.route.not_owned", { who });
    case "wrong_reach":
      return t("vocabulary.refusal.route.wrong_reach", { who });
    case "not_member":
      return t("vocabulary.refusal.route.not_member", { who });
    case "wrong_work": {
      const work = resolveWorkProtocolLabel(p.work ?? "", p);
      const other = (p.takes ?? []).find((x) => x !== p.work);
      return other
        ? t("vocabulary.refusal.route.wrong_work", {
            who,
            work,
            takes: resolveWorkProtocolLabel(other, p),
          })
        : t("vocabulary.refusal.route.wrong_work.none", { who, work });
    }
  }
}

/**
 * Why "Update now" (`machines.updateCli`) refused a click
 * ({@link CliUpdateRefusal}), one sentence per reason: the door's message
 * and any surface that words its `reasonCode` read this one place.
 */
export function resolveCliUpdateRefusalLine(p: {
  reason: CliUpdateRefusal;
  locale?: Locale;
}): string {
  const t = sentences(catalogLocaleOf(p.locale));
  switch (p.reason) {
    case "installs_off":
      return t("vocabulary.refusal.cliUpdate.installs_off");
  }
}

/**
 * Why `machines.setTrustedFolders` refused a folder (`isTrustedFolderPath`):
 * what a trusted folder must be.
 */
export function resolveTrustedFolderRefusalLine(
  opts: { locale?: Locale } = {}
): string {
  return sentences(catalogLocaleOf(opts.locale))(
    "vocabulary.refusal.trustedFolder"
  );
}

/**
 * The word for ONE step of "Approve the plan", by the pod's answer for it
 * ({@link PlanStepOutcome}). Only `failed` has a step word: the pod refused
 * the step and it stays pending ("Not approved"), the same word on the desk
 * and the phone. The other outcomes are never a step's word: the surfaces
 * count them in their own sentences ("Approved 2 of 3", the steps not tried),
 * so they read null here, never a second word beside that copy.
 */
export function resolvePlanStepOutcomeLabel(
  outcome: "failed",
  opts?: { locale?: Locale }
): string;
export function resolvePlanStepOutcomeLabel(
  outcome: PlanStepOutcome,
  opts?: { locale?: Locale }
): string | null;
export function resolvePlanStepOutcomeLabel(
  outcome: PlanStepOutcome,
  opts?: { locale?: Locale }
): string | null {
  if (outcome !== "failed") return null;
  return sentences(catalogLocaleOf(opts?.locale))("vocabulary.planStep.failed");
}

/**
 * Who holds a slot that was HANDED to an agent (`delegatedTo`, an agent TYPE
 * token) — past mood, because the hand-off already happened. ONE spelling for
 * the session page's outcome row, the hand-off toast and Relay's owed rows.
 * `displayName` is the agent's catalogue name when the surface has it; else
 * the token humanizes, never leaks ("growth_scout" → "Handed to Growth scout").
 */
export function resolveHandedToLabel(
  agentType: string,
  displayName?: string | null,
  locale?: Locale
): string {
  const name = displayName?.trim() || humanizeToken(agentType);
  return sentences(catalogLocaleOf(locale))("vocabulary.handedTo", { name });
}

/**
 * How a session's worker run ENDED, in words (`SessionLiveEnd`, the packet's
 * and the status read's `live.ended`): "Ended: blocked (<reason>)" when the
 * run gave its reason (0537), else its status row ("Ended: blocked",
 * `run_<result>`). The reason is content: shown as the run wrote it, never
 * translated.
 */
export function resolveRunEndLabel(
  end: { result: RunEndResult; reason?: string | null },
  locale?: Locale
): string {
  const reason = end.reason?.trim();
  if (!reason) return resolveStatusLabel(`run_${end.result}`, locale);
  const key = `vocabulary.runEnded.${end.result}.reason` as const;
  return sentences(catalogLocaleOf(locale))(key, { reason });
}

/** A person's (or their orchestrator's) act on a session's running agent. */
export type ChildRunAct = "stop" | "takeover" | "reassign";

/**
 * The room line of an act on a session's running agent (plan 50e1ee8e W2,
 * "child acts"), past mood: "Stopped by Ana", "Taken over by Ana", "Handed
 * to Codex". `name` is who acted (stop, take over) or the agent the work was
 * handed to (reassign); blank reads as "someone", never an id.
 */
export function resolveChildActRoomLine(
  act: ChildRunAct,
  name: string | null | undefined,
  locale?: Locale
): string {
  const t = sentences(catalogLocaleOf(locale));
  const who = name?.trim() || t("vocabulary.childAct.someone");
  switch (act) {
    case "stop":
      return t("vocabulary.childAct.stopped", { name: who });
    case "takeover":
      return t("vocabulary.childAct.takenOver", { name: who });
    case "reassign":
      return t("vocabulary.handedTo", { name: who });
  }
}

/**
 * A job's child jobs folded on its Activity line: "3 jobs started from here"
 * (plan 5207fbb6, `@synap-core/types/work-view` `jobBranches`
 * `descendants`). A child job is a Job, never a "branch" on screen.
 */
export function resolveJobsStartedHereLabel(
  n: number,
  locale?: Locale
): string {
  return sentences(catalogLocaleOf(locale))("vocabulary.job.startedHere", {
    n,
  });
}

/** A person's role in a space (`workspace_members.role`, `@synap-core/types/grants` `MEMBER_ROLES`). */
export type MemberRoleWord = "owner" | "admin" | "editor" | "viewer";

const MEMBER_ROLE_WORDS: readonly MemberRoleWord[] = [
  "owner",
  "admin",
  "editor",
  "viewer",
];

/**
 * A person's role, in ONE word on every screen (Permissions › Roles, People):
 * Owner · Admin · Editor · Viewer. A role the vocabulary does not know
 * humanizes rather than leaks.
 */
export function resolveMemberRoleLabel(
  role: MemberRoleWord | (string & {}),
  locale?: Locale
): string {
  if (!(MEMBER_ROLE_WORDS as readonly string[]).includes(role))
    return humanizeToken(role);
  return sentences(catalogLocaleOf(locale))(
    `vocabulary.memberRole.${role as MemberRoleWord}`
  );
}

/** The four levels of access a holder has in one area (`@synap-core/types/grants`). */
export type AccessLevelWord = "none" | "see" | "change" | "full";

/**
 * A level's ONE word, on every access screen (founder, 29 Nov 2026): the
 * segment of the level control, the mark beside an area, the summary.
 * None · See · Change · Full ("Full" = changing, deleting and approving in
 * that area; the red "Full access" chip is only for everything).
 */
export function resolveAccessLevelLabel(
  level: AccessLevelWord,
  locale?: Locale
): string {
  return sentences(catalogLocaleOf(locale))(`vocabulary.accessLevel.${level}`);
}

// ─── The one-line aim of a sitting (decision D3, 2026-10-23) ────────────────

/**
 * What a session's one-line `goal` is CALLED wherever a person reads it
 * ("Aim · split the light and heavy lanes") — and a stage's and a playbook's
 * one-line `goal`, which say the same thing one level up. Never "Goal": a goal
 * is a track since 2026-10-23 (`OBJECT_KINDS.track`). Never "Outcome": the
 * session's Outcomes list (deliverables + checks) sits on the same page. The
 * storage fields keep their name (`focus_sessions.goal`, `stages[].goal`,
 * `playbooks.goal_template`); only the word moved.
 */
export const AIM_LABEL = "Aim";

// ─── Space brief fields (`SpaceBrief`, stored at settings.onboarding) ────────

/**
 * What a space brief's fields are CALLED wherever a person reads them (the
 * brief-edit proposal card, a brief editor). The storage keys are historical
 * (`framing`, `collect`, `anchors`) and humanize into words that mean nothing
 * to a reader ("Framing", "Collect"). Keyed by `keyof SpaceBrief`, so a new
 * brief field is a BUILD error here until it is named — never a raw token.
 */
export const SPACE_BRIEF_FIELD_LABELS: Readonly<
  Record<keyof SpaceBrief, string>
> = {
  purpose: "Purpose",
  // The onboarding interview's one-line outcome. NOT "Goal" (the user word for
  // a track since 2026-10-23) and not "Purpose" (the field above): it is the
  // interview's aim, as a session's one line is its "Aim".
  goal: "Interview aim",
  framing: "Persona",
  expertise: "Expertise",
  collect: "Kinds to collect",
  openingQuestions: "Opening questions",
  // When the INTERVIEW is over — not a goal's "Done when" criteria section.
  doneWhen: "Success looks like",
  anchors: "Read first",
  rules: "Rules",
  skills: "Skills",
  fetch: "Where to look",
  intents: "Requests it takes",
};

/** The label for a brief field; an unknown key humanizes rather than leaks. */
export function resolveSpaceBriefFieldLabel(
  field: string | null | undefined
): string {
  if (!field) return "";
  return (
    (SPACE_BRIEF_FIELD_LABELS as Readonly<Record<string, string>>)[field] ??
    humanizeToken(field)
  );
}

/**
 * The words of the TRUST LADDER (`@synap-core/types/trust-ladder`), in two
 * moods, like {@link ACTION_VERBS}:
 *
 *   - `name`  — what the rung IS, for a mark on a card or a Settings row
 *               ("Proposes").
 *   - `offer` — the next-rung button that moves work TO this rung, an
 *               imperative the person says ("Next time, do it and tell me").
 *
 * Keyed by `TrustRung`, so a new rung is a BUILD error here until it is named.
 * `ask` has an `offer` only for completeness: nothing climbs TO the lowest rung.
 */
export const TRUST_RUNG_LABELS: Readonly<
  Record<TrustRung, { name: string; offer: string }>
> = {
  ask: { name: "Asks you", offer: "Ask me first" },
  propose: {
    name: "Proposes",
    offer: "Next time, prepare it for me to decide",
  },
  do_tell: {
    name: "Does it, tells you",
    offer: "Next time, do it and tell me",
  },
  quiet: { name: "Just does it", offer: "Always let it do this" },
};

/** A rung's words in one mood; an unknown rung humanizes rather than leaks. */
export function resolveTrustRungLabel(
  rung: string | null | undefined,
  mood: "name" | "offer" = "name"
): string {
  if (!rung) return "";
  const row = (
    TRUST_RUNG_LABELS as Readonly<
      Record<string, { name: string; offer: string }>
    >
  )[rung];
  return row ? row[mood] : humanizeToken(rung);
}

/**
 * The next-rung OFFER button's words: the target rung's `offer`, and — when
 * the grant would reach every space (`NextRungOffer.reach === "pod"`) — it
 * says so, so a pod-wide rule is never accepted as if it were local.
 */
export function resolveNextRungOfferLabel(
  to: string | null | undefined,
  reach?: "space" | "pod" | null,
  locale?: Locale
): string {
  const offer = resolveTrustRungLabel(to, "offer");
  return offer && reach === "pod"
    ? sentences(catalogLocaleOf(locale))("vocabulary.offer.everySpace", {
        offer,
      })
    : offer;
}

/**
 * What accepting a next-rung offer did, as a MARK's words (ui-composition §1),
 * the same on every surface: `created` / `already_covered` name the rule (a
 * door to it), `proposed` the change filed for the agent's owner. `failed` is
 * the mark for a refused call OTHER than "no next rung" (which withdraws the
 * offer and claims nothing). Keyed by `NextRungOutcome`, so a new outcome is a
 * BUILD error here until it is named.
 */
export const NEXT_RUNG_OUTCOME_LABELS: Readonly<
  Record<NextRungOutcome | "failed", string>
> = {
  created: "Rule added",
  already_covered: "Already a rule",
  proposed: "Sent to the agent's owner",
  needs_admin: "Sent to a pod admin",
  failed: "Not saved",
};

/** An outcome's words; an unknown outcome humanizes rather than leaks. */
export function resolveNextRungOutcomeLabel(
  outcome: NextRungOutcome | "failed" | (string & {})
): string {
  return (
    (NEXT_RUNG_OUTCOME_LABELS as Readonly<Record<string, string>>)[outcome] ??
    humanizeToken(outcome)
  );
}

/**
 * How one tool action runs (`@synap-core/types/governance-rules`
 * `ActionRunMode`): the words of the choice on a tool's page, of "Approve
 * always" and of every exception. ONE vocabulary (founder, 10–11 Dec 2026):
 * Asks first · Goes ahead · Never. Keyed by the mode, so a new mode is a
 * BUILD error until it is named. English; `resolveActionRunModeLabel` takes
 * a locale (the catalog's `vocabulary.actionRunMode.*`).
 */
export const ACTION_RUN_MODE_LABELS: Readonly<Record<ActionRunMode, string>> = {
  auto: "Goes ahead",
  ask: "Asks first",
  never: "Never",
};

/** An action run mode's words; an unknown mode humanizes rather than leaks. */
export function resolveActionRunModeLabel(
  mode: ActionRunMode | (string & {}),
  locale?: Locale
): string {
  if (!Object.hasOwn(ACTION_RUN_MODE_LABELS, mode)) return humanizeToken(mode);
  return sentences(catalogLocaleOf(locale))(
    `vocabulary.actionRunMode.${mode as ActionRunMode}`
  );
}

/**
 * What an agent × work MATRIX cell's mark says (`@synap-core/types/agent-matrix`):
 * a verdict reads the run mode's words (`off` = never, one word everywhere);
 * only `mixed` is the matrix's own. An unknown mark humanizes.
 */
export function resolveMatrixMarkLabel(
  mark: MatrixMark | (string & {}),
  locale?: Locale
): string {
  if (mark === "mixed")
    return sentences(catalogLocaleOf(locale))("vocabulary.matrixMark.mixed");
  return resolveActionRunModeLabel(mark === "off" ? "never" : mark, locale);
}

/**
 * WHAT DECIDED an agent's write — the governance ladder's rung, as the matrix's
 * why-drawer names it ("Decided by: A rule"). Keyed by `GovernanceRung`, so a
 * rung added to `GOVERNANCE_RUNGS` is a BUILD error here until it is named.
 * The resolver's `reason` sentence is the detail under it; this is the name.
 */
export const GOVERNANCE_RUNG_LABELS: Readonly<Record<GovernanceRung, string>> =
  {
    "governance-rule": "A rule",
    "default-auto-approve": "The everyday default",
    "workspace-auto-approve-for": "The space's always-allow list",
    default: "The ask-first default",
    "not-agent": "Not an agent",
    "cbac-capability-allowlist": "Not in its tool list",
    "denied-by-rule": "Set to never",
    "admin-actions": "Admin actions always ask",
    "force-propose": "A change of scope or identity",
    "home-space-change": "Filing into a space",
    "project-filing": "Filing into a project",
    "agent-set-off-automation": "Your automation, set off by an AI",
    "withdraws-persons-ask": "Withdrawing a step that waits on you",
    "session-asks-first": "The session asks for approval",
    "releases-blocker-not-its-own": "Releasing someone else's wait",
    "whole-rewrite": "Rewriting most of a document",
    "page-code": "Changing a page's code",
    "approved-skill-edit": "Changing a skill or rule you approved",
    "criteria-change": "Changing its own criteria",
    "possible-duplicate": "Looks like an existing one",
    "pod-admin-schema-change": "A pod-wide schema change",
    "agent-schema-definition": "Defining a new kind",
    "agent-structure-write": "Changing how the pod works",
    "destructive-actions-hard-floor": "Destructive actions always ask",
    "irreversible-act": "Can't be undone, always asks",
    "user-observation-inference": "An inference about a person",
    "per-capability-governance": "The tool's own setting",
    "agent-owned-workspace-destructive": "Destructive in an agent's space",
    "writes-require-proposal": "Set to ask for every write",
    "per-channel-capability-gate": "The channel's setting",
    "untrusted-origin": "An untrusted source",
    "daily-write-ceiling": "Its daily limit",
    "human-gate": "A person's decision",
    "arbitrary-execution": "Running code on the pod",
    "human-only-status": "A status only a person sets",
    "lifecycle-terminal": "Closing it (done or lost)",
    "born-final": "Starting it in a final status",
    "lifecycle-reopen": "Reopening it by starting work",
    "reopens-finished": "Reopening it (from done or lost)",
    "host-asks-first": "Its computer asks first",
  };

/** A rung's words; an unknown rung humanizes rather than leaks. */
export function resolveGovernanceRungLabel(
  rung: GovernanceRung | (string & {}) | null | undefined
): string {
  if (!rung) return "";
  return (
    (GOVERNANCE_RUNG_LABELS as Readonly<Record<string, string>>)[rung] ??
    humanizeToken(rung)
  );
}

/**
 * What a VIEW FILTER operator reads as, between the field and the value
 * ("Status **is any of** Open, Review"). The operator set is
 * `VIEW_FILTER_OPERATORS` (`@synap-core/types/views`); keyed by
 * `FilterOperator`, so a new operator is a BUILD error here until it is named.
 *
 * Words, never symbols: `≠` / `>` / `≤` were the two retired local maps'
 * spelling (synap-app `FilterControls.tsx`, browser `ViewConfigInspector.tsx`),
 * and a symbol is not readable aloud or by a screen reader. One mood only — a
 * filter chip states a condition; it is neither a command nor a past event.
 */
export const FILTER_OPERATOR_LABELS: Readonly<Record<FilterOperator, string>> =
  {
    equals: "is",
    not_equals: "is not",
    contains: "contains",
    not_contains: "does not contain",
    starts_with: "starts with",
    in: "is any of",
    not_in: "is none of",
    greater_than: "is greater than",
    greater_than_or_equal: "is at least",
    less_than: "is less than",
    less_than_or_equal: "is at most",
    is_empty: "is empty",
    is_not_empty: "is not empty",
  };

/**
 * The range operators on a DATE read as time, not magnitude: "Due is before
 * 3 Oct", never "Due is less than 3 Oct". Only the ranges differ; every other
 * operator reads the same on a date.
 */
export const DATE_FILTER_OPERATOR_LABELS: Readonly<
  Partial<Record<FilterOperator, string>>
> = {
  greater_than: "is after",
  greater_than_or_equal: "is on or after",
  less_than: "is before",
  less_than_or_equal: "is on or before",
};

/**
 * A view filter operator's words. Pass the filtered property's `valueType`
 * (`PropertyValueType`) so a date range reads as before/after. An unknown
 * operator humanizes rather than leaks.
 */
export function resolveFilterOperatorLabel(
  operator: FilterOperator | (string & {}) | null | undefined,
  valueType?: string | null
): string {
  if (!operator) return "";
  if (valueType === "date") {
    const dateLabel = (
      DATE_FILTER_OPERATOR_LABELS as Readonly<Record<string, string>>
    )[operator];
    if (dateLabel) return dateLabel;
  }
  return (
    (FILTER_OPERATOR_LABELS as Readonly<Record<string, string>>)[operator] ??
    humanizeToken(operator)
  );
}

/**
 * How the pod REACHES an agent, as a mark's words (ui-composition §1) — the
 * same on every surface (browser Connected + Settings › Agents, relay).
 *   - `pod`      — an agent the pod runs itself;
 *   - `dispatch` — an external agent bound to a connector: the pod sends it work;
 *   - `pull`     — an external agent with no binding: it connects in and picks
 *                  its work up through its own key.
 * Keyed by `AgentReach`; `agents/index.ts` holds the compile-time floor that a
 * new reach cannot ship without its words.
 */
export const AGENT_REACH_LABELS = {
  pod: "Runs in Synap",
  dispatch: "Synap sends it work",
  pull: "Connects in",
} as const;

/** A reach's words; an unknown reach humanizes rather than leaks. */
export function resolveAgentReachLabel(
  reach: string | null | undefined
): string {
  if (!reach) return "";
  return (
    (AGENT_REACH_LABELS as Readonly<Record<string, string>>)[reach] ??
    humanizeToken(reach)
  );
}

/**
 * Can the pod get an agent working now, as a mark's words (the roster's
 * `wake.state`, `agentUsers.roster`). Keyed by `AgentWakeState`;
 * `agents/wake.ts` holds the compile-time floor that a new state cannot ship
 * without its words. Words a person reads: an agent STARTS, it is never
 * "woken" (founder decision e324f1be: no sleep metaphor).
 */
export const AGENT_WAKE_STATE_LABELS = {
  awake: "Ready",
  can_wake: "Can start",
  cant_wake: "Can’t start",
} as const;

/** The wake state rows, exactly typed: the keys of `agentWake.state.*`. */
export type AgentWakeStateLabelRows = typeof AGENT_WAKE_STATE_LABELS;

/**
 * A wake state's words, in `locale` (else the ambient catalog locale),
 * through `agentWake.state.<state>`; an unknown state humanizes rather than
 * leaks.
 */
export function resolveAgentWakeStateLabel(
  state: string | null | undefined,
  locale?: Locale
): string {
  if (!state) return "";
  if (!Object.hasOwn(AGENT_WAKE_STATE_LABELS, state))
    return humanizeToken(state);
  return (
    translatedWord(`agentWake.state.${state}`, catalogLocaleOf(locale)) ??
    AGENT_WAKE_STATE_LABELS[state as keyof AgentWakeStateLabelRows]
  );
}

/**
 * What gets (or would get) an agent working (`wake.how`): the pod itself, its
 * connector's start, or the runner on its computer.
 */
export const AGENT_WAKE_HOW_LABELS = {
  built_in: "Runs in Synap",
  binding: "Started by its connector",
  runner: "Started on its computer",
} as const;

/** A wake path's words; an unknown one humanizes rather than leaks. */
export function resolveAgentWakeHowLabel(
  how: string | null | undefined
): string {
  if (!how) return "";
  return (
    (AGENT_WAKE_HOW_LABELS as Readonly<Record<string, string>>)[how] ??
    humanizeToken(how)
  );
}

/** Why an agent can't be woken (`wake.why`), a few words each. */
export const AGENT_WAKE_REFUSAL_LABELS = {
  paused: "Paused",
  binding_broken: "Connector broken",
  no_template: "No agent template",
  no_template_wake: "Starts only by hand",
  no_computer: "No computer",
  no_waker: "Nothing can start it yet",
  computer_offline: "Computer offline",
  cli_outdated: "Synap out of date",
  wakes_off: "Starting agents is off",
} as const;

/** The wake refusal rows, exactly typed: the keys of `agentWake.refusal.*`. */
export type AgentWakeRefusalLabelRows = typeof AGENT_WAKE_REFUSAL_LABELS;

/**
 * A wake refusal's words, in `locale` (else the ambient catalog locale),
 * through `agentWake.refusal.<why>`; an unknown one humanizes rather than
 * leaks.
 */
export function resolveAgentWakeRefusalLabel(
  why: string | null | undefined,
  locale?: Locale
): string {
  if (!why) return "";
  if (!Object.hasOwn(AGENT_WAKE_REFUSAL_LABELS, why)) return humanizeToken(why);
  return (
    translatedWord(`agentWake.refusal.${why}`, catalogLocaleOf(locale)) ??
    AGENT_WAKE_REFUSAL_LABELS[why as keyof AgentWakeRefusalLabelRows]
  );
}

/**
 * What a person does about each reason an agent can't be woken (`wake.why`),
 * one plain sentence each: the fix, never the fault. A surface adds the door
 * the sentence names (the computer's page, the command with the agent's
 * name). `agents/wake.ts` holds the floor that a new reason ships with its fix.
 */
export const AGENT_WAKE_REFUSAL_FIXES = {
  paused: "It is paused. Resume it to let it take work again.",
  binding_broken:
    "The connector it is set up with does not work. Fix that connector, or set it up again.",
  no_template:
    "No agent template matches its type. Install its program from the Marketplace's Agents tab.",
  no_template_wake:
    "Its program cannot be started by a computer. It works when someone opens it.",
  no_computer:
    "It is on no computer. Move it onto the computer that has its program.",
  no_waker:
    "Nothing on its computer starts agents yet. Set that computer up to start its agents.",
  computer_offline:
    "Its computer is offline. Turn it on, or start Synap on it.",
  cli_outdated:
    "Synap on its computer is too old to start it. Update Synap on that computer.",
  wakes_off:
    "Its computer is set not to start agents. Turn that back on there.",
} as const;

/** The wake fix rows, exactly typed: the keys of `agentWake.fix.*`. */
export type AgentWakeRefusalFixRows = typeof AGENT_WAKE_REFUSAL_FIXES;

/**
 * A wake refusal's fix, in `locale` (else the ambient catalog locale),
 * through `agentWake.fix.<why>`; an unknown reason gets none rather than a
 * guess. The door the sentence names is the surface's (pod admin:
 * `wakeFixDoor`).
 */
export function resolveAgentWakeRefusalFix(
  why: string | null | undefined,
  locale?: Locale
): string | null {
  if (!why || !Object.hasOwn(AGENT_WAKE_REFUSAL_FIXES, why)) return null;
  return (
    translatedWord(`agentWake.fix.${why}`, catalogLocaleOf(locale)) ??
    AGENT_WAKE_REFUSAL_FIXES[why as keyof AgentWakeRefusalFixRows]
  );
}

/**
 * How an agent runs (`AgentRunsOn`, `@synap-core/types/agents`): the three
 * groups of the Agents list (founder, 10–11 Dec 2026). Never "internal" or
 * "external". `agents/runs-on.ts` is the rule; a new value ships with its
 * words (`agentRunsOn.<value>`).
 */
export const AGENT_RUNS_ON_LABELS = {
  managed: "Managed by Synap",
  computer: "On a computer",
  self: "Connects by itself",
} as const;

/** The runs-on rows, exactly typed: the keys of `agentRunsOn.*`. */
export type AgentRunsOnLabelRows = typeof AGENT_RUNS_ON_LABELS;

/**
 * How an agent runs, in `locale` (else the ambient catalog locale), through
 * `agentRunsOn.<value>`; an unknown value humanizes rather than leaks.
 */
export function resolveAgentRunsOnLabel(
  runsOn: string | null | undefined,
  locale?: Locale
): string {
  if (!runsOn) return "";
  if (!Object.hasOwn(AGENT_RUNS_ON_LABELS, runsOn))
    return humanizeToken(runsOn);
  return (
    translatedWord(`agentRunsOn.${runsOn}`, catalogLocaleOf(locale)) ??
    AGENT_RUNS_ON_LABELS[runsOn as keyof AgentRunsOnLabelRows]
  );
}

/**
 * The pod's own AI, as a person picks it from "who runs this" (a run choice of
 * `is-agent`, `@synap-core/types/agents` run-choice). ONE name everywhere a
 * surface offers it beside the person's agents.
 */
export const SYNAP_AI_LABEL = "Synap AI";

/**
 * How a run's runner was decided (`RunOn.via`): a mark beside who ran it.
 * `agents/run-choice.ts` holds the floor that a new via ships with its words.
 */
export const RUN_CHOICE_VIA_LABELS = {
  named: "Chosen for this run",
  authored: "Set by the process",
  stored: "Your choice",
  fallback: "Your agent couldn't take it",
  default: "The process's default",
} as const;

/** A run-choice via's words; an unknown one humanizes rather than leaks. */
export function resolveRunChoiceViaLabel(
  via: string | null | undefined
): string {
  if (!via) return "";
  return (
    (RUN_CHOICE_VIA_LABELS as Readonly<Record<string, string>>)[via] ??
    humanizeToken(via)
  );
}

/**
 * Whose key Synap AI runs on (`RunChoiceProvider.key`), in brackets after the
 * provider's name: "Synap AI · using Anthropic (your key)". A pod-wide key is
 * the person's own pod, so it reads as theirs too. `agents/run-choice.ts`
 * holds the floor that a new key ships with its words.
 */
export const RUN_CHOICE_PROVIDER_KEY_LABELS = {
  person: "your key",
  space: "this space's key",
  pod: "your key",
  synap: "",
} as const;

/** What Synap AI runs on when the pod has no AI provider of its own. */
export const SYNAP_CREDITS_LABEL = "Synap credits";

/**
 * The Synap AI option's label with the provider it uses now:
 * "Synap AI · using Anthropic (your key)", "Synap AI · using Synap credits".
 */
export function resolveSynapAiProviderLabel(provider: {
  name: string;
  key: string;
}): string {
  const whose =
    (RUN_CHOICE_PROVIDER_KEY_LABELS as Readonly<Record<string, string>>)[
      provider.key
    ] ?? humanizeToken(provider.key);
  return whose
    ? `${SYNAP_AI_LABEL} · using ${provider.name} (${whose})`
    : `${SYNAP_AI_LABEL} · using ${provider.name}`;
}

/** The line under the options when some agents cannot run it now. */
export function resolveRunChoiceHiddenLabel(count: number): string | null {
  if (count <= 0) return null;
  return `${count} more can't run now`;
}

/**
 * What a COORDINATION POST says — one agent's typed message to another
 * session (`sessionPost.intent`, `@synap-core/types/agents` session-post).
 * A MARK, never a sentence: the change feed, the packet inbox and the room
 * render it beside the sender session. `agents/index.ts` holds the
 * compile-time floor that a new intent cannot ship without its words.
 */
export const SESSION_POST_INTENT_LABELS = {
  blocked_on_you: "Blocked on you",
  handoff: "Handoff",
  done: "Done",
  fyi: "FYI",
  reply: "Reply",
} as const;

/** An intent's words; an unknown intent humanizes rather than leaks. */
export function resolveSessionPostIntentLabel(
  intent: string | null | undefined
): string {
  if (!intent) return "";
  return (
    (SESSION_POST_INTENT_LABELS as Readonly<Record<string, string>>)[intent] ??
    humanizeToken(intent)
  );
}

/**
 * WHO runs a playbook's work — its `executor` (`playbooks.executor`,
 * `playbook_runs.executor`: `is-agent` | `external-agent` | `hybrid`). The
 * Processes card, its service row and the playbook dashboard each kept a local
 * map, and two of them disagreed ("Agent" / "External" beside "Synap agent" /
 * "External agent"). The longer pair wins: "Agent" alone does not say whose.
 */
export const PLAYBOOK_EXECUTOR_LABELS = {
  "is-agent": "Synap agent",
  "external-agent": "External agent",
  hybrid: "Hybrid",
} as const;

/** An executor's words; an unknown executor humanizes rather than leaks. */
export function resolvePlaybookExecutorLabel(
  executor: string | null | undefined
): string {
  if (!executor) return "";
  return (
    (PLAYBOOK_EXECUTOR_LABELS as Readonly<Record<string, string>>)[executor] ??
    humanizeToken(executor)
  );
}

/**
 * Why an agent's binding cannot be used — the FAILED reach mark's words, keyed
 * by the pod's `AgentBindingErrorCode` (`services/agent-dispatch/agent-binding.ts`).
 * A mark, never the pod's diagnostic sentence (that rides in the detail fold).
 */
export const AGENT_BINDING_ERROR_LABELS = {
  ambiguous: "Several connectors",
  tool_missing: "Connector removed",
  tool_inactive: "Connector off",
  not_an_agent_tool: "Not an agent connector",
  malformed: "Connector misconfigured",
} as const;

/** A binding error's words; an unknown code reads as a broken connector, never leaks. */
export function resolveAgentBindingErrorLabel(
  code: string | null | undefined
): string {
  if (!code) return "Connector broken";
  return (
    (AGENT_BINDING_ERROR_LABELS as Readonly<Record<string, string>>)[code] ??
    "Connector broken"
  );
}

// ─── The catalogs (`@synap-core/types/i18n`) ─────────────────────────────────

/**
 * The vocabulary's English catalog, derived from the tables above (keys =
 * their tokens) plus the door's sentences. The source and the type of
 * {@link vocabularyCatalogs}' other locales.
 */
export const vocabularyEn = buildVocabularyEn({
  kinds: OBJECT_KINDS,
  nouns: OBJECT_NOUNS,
  nounPlurals: OBJECT_NOUN_PLURALS,
  verbs: ACTION_VERBS,
  statuses: STATUS_LABELS,
  needsYouNouns: NEEDS_YOU_ITEM_NOUNS,
  runnerStates: RUNNER_STATE_LABELS,
  waitKinds: WAIT_KIND_LABELS,
  stepRunners: STEP_RUNNER_KIND_LABELS,
  stepFields: STEP_FIELD_LABELS,
  deviceStatuses: DEVICE_STATUS_LABELS,
  calendarPeriods: CALENDAR_PERIOD_LABELS,
  needs: NEED_LABELS,
  intents: INTENT_LABELS,
  agentWakeStates: AGENT_WAKE_STATE_LABELS,
  agentWakeRefusals: AGENT_WAKE_REFUSAL_LABELS,
  agentWakeRefusalFixes: AGENT_WAKE_REFUSAL_FIXES,
  agentRunsOn: AGENT_RUNS_ON_LABELS,
  importStatuses: IMPORT_STATUS_ROWS,
  toolLabels: TOOL_LABEL_ROWS,
  toolVerbs: TOOL_VERB_ROWS,
});

/** Every locale's vocabulary catalog, for `createT` and the parity test. */
export const vocabularyCatalogs = {
  en: vocabularyEn,
  fr: vocabularyFr,
} as const;

export type { NounSlug, VocabularyEn } from "./catalog.en.js";
export type { Noun, NounGender, NounParams } from "../i18n/noun.js";

const vocabularyTranslators = new Map<Locale, TFunction<VocabularyEn>>();

/** The whole vocabulary catalog's translator for `locale` (memoised per locale). */
function vocabularyT(locale: Locale): TFunction<VocabularyEn> {
  let t = vocabularyTranslators.get(locale);
  if (!t) {
    t = createT(locale, vocabularyCatalogs);
    vocabularyTranslators.set(locale, t);
  }
  return t;
}

export {
  foundKindToken,
  foundObjectNoun,
  foundObjectProse,
  foundObjectSubtitle,
  type FoundObjectLike,
} from "./found-object.js";
