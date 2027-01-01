/**
 * @synap/playbooks — Playbooks & Capability Substrate contracts
 *
 * The pure, I/O-free DOMAIN contracts for the autonomous-capability spine:
 * Tool · Skill(ref) · Playbook · Link · Executor · PlaybookRun.
 *
 * Contains NO database / event / proposal side effects — ONLY types + the
 * Executor interface. Persistence ROW types live in @synap/database/schema
 * (tools / playbooks / links); the interfaces here describe the behavioral
 * shapes the loosely-typed JSONB columns conform to, applied at the domain/API
 * boundary. Small string-unions are intentionally re-declared here (rather than
 * imported from @synap/database) so this package stays free of the database —
 * they must stay in lock-step with the `.$type<>()` unions in the schema files.
 *
 * ONE dependency, TYPES only here: the ask a slot carries is the zod-inferred
 * `Ask` of `@synap-core/types/ask`, the pure leaf every surface reads, and a
 * start's `record` is the shared filter clause.
 *
 * Design doc: team/platform/playbooks-capability-substrate.mdx
 */
import type { RecordClause } from "@synap-core/types/automations";
import type {
  Ask,
  AskMergedInto,
  AskOnLapse,
  AskResolvedBy,
  AskResolvesWhen,
  SlotAnchor,
} from "@synap-core/types/ask";

// ── Executor — the agnostic "hands" ──────────────────────────────────────────
/** IS persona-agent · BYOA external agent (Claude Code, CLI) · hybrid. */
export type ExecutorRef = "is-agent" | "external-agent" | "hybrid" | "generate";

// ── Tool — a registered integration the AI can use ───────────────────────────
export type ToolKind =
  "builtin" | "api" | "mcp" | "provider" | "external" | "script";

/**
 * The verb axis of a Tool — the structured, enumerable capability matrix. A
 * Tool (an integration like Gmail or LinkedIn) exposes a SET of named verbs; each
 * verb is one concrete operation the AI can invoke. This is the catalog the
 * connector-capability-matrix is built over: one row per (connection × verb).
 *
 * Verbs are DERIVED, not hand-authored: each verb mirrors a skill that
 * `requires` the tool inside a `CapabilityDefinition` (the source of truth) — so
 * the catalog can never drift from the skills actually created. Persisted as the
 * `tools.capabilities` jsonb column (kept in lock-step with the `.$type<>()` on
 * the schema's `capabilities` column).
 */
export type ToolVerbKind = "read" | "write" | "action";

// ⚠️ `AbstractVerb` USED TO BE RE-DECLARED HERE and was DELETED (2026-10-01).
// It was a TYPE-only copy of the intent vocabulary, and it had gone
// STALE: 13 slugs, missing `publish_post` (migration 0284). Worse, it was
// DEAD — a whole-repo scan (every repo, `src/`, `dist/`, and generated `.d.ts`)
// found ZERO importers of `AbstractVerb` from this package, so nothing could
// have noticed the staleness. A mirror nothing imports and nothing checks is
// strictly worse than no mirror: it reads like a contract.
//
// It is deliberately NOT re-added. The routing axis needs no union in this
// package: `ToolVerb.intent` below is `string`, because the SSOT is the pod's
// `capability_intents` TABLE and the vocabulary is OPEN (a slug is a row). A
// closed union here would re-introduce exactly the rot that made this type
// stale, and it would be stale in the one direction that is invisible — nothing
// here consumes it, so no typecheck fails when a row is added.
//
// THE VOCABULARY'S TWO REMAINING MIRRORS, and why each must stay:
//   - `ABSTRACT_INTENTS` + `REGISTERED_EXTRAS` + `CAPABILITY_INTENTS` —
//     @synap-core/types `src/capability-intents/`, a LEAF subpath (pure, no
//     generated dep) because a VALUE import from a barrel crashes Hermes.
//     Linked by synap-app + @synap/api, and read by the pod: @synap/database
//     `schema/tools.ts` re-exports `ABSTRACT_INTENTS` as `ABSTRACT_VERBS` (a
//     copy until 2026-10-26). Guarded by its own `parity.test.ts` (migration SQL).
//   - `ABSTRACT_VERBS` + `REGISTERED_EXTRAS` + `CAPABILITY_INTENTS` —
//     synap-control-plane-api `src/seeds/capability-intent-vocabulary.ts`. A
//     SEPARATE DEPLOY TARGET with its OWN lockfile; it resolves neither
//     `@synap-core/types` nor the pod's packages (verified: `require.resolve`
//     → MODULE_NOT_FOUND). Guarded inside `capability-provides.test.ts`.
// A copy with no importers was not a mirror — it was a comment that looked
// like a contract.
//
// To add a slug: write the migration, then both mirrors. Every guard
// re-derives from the migration SQL, so a missed mirror is a RED BUILD, never a
// silent divergence. See `skills/intent-vocabulary-ssot` for the full procedure.

export interface ToolVerb {
  /** Stable identifier — the requiring skill's name (callable via callProvider/dispatcher). */
  id: string;
  /** Human-facing label. */
  label: string;
  /**
   * Verb axis: `read` = pull (no external mutation); `write`/`action` = push (a
   * mutation/send). Maps the verb onto the read/push capability matrix axis.
   */
  kind: ToolVerbKind;
  /** JSON-schema-ish arg shape for the verb (the requiring skill's parameters). */
  argsSchema?: Record<string, unknown>;
  /**
   * The governance default for this verb — aligns to the exec-mode the seeded
   * `vault_grants` row carries (so a verb never bypasses the approved+grant
   * model). `auto` runs directly, `propose` routes through review, `dry-run`
   * previews. The per-grant exec-mode at the gate still narrows this at run time.
   */
  govDefault: ExecMode;
  /**
   * ROUTING axis: what this verb MEANS, independent of its vendor — so an agent
   * can ask for "send a message" without knowing whether the pod has Gmail or
   * Unipile. OPTIONAL and purely additive: `id` is untouched (it is persisted in
   * `capability_run_receipts.verb_id` and inside stored automation flows), and a
   * legacy catalog entry with no `intent` reads exactly as before. The value is
   * a registry slug from the OPEN `capability_intents` table (the 13-slug
   * `ABSTRACT_VERBS` seed is only what migration 0283 inserted; `publish_post`
   * is a later row). It is `string`, never a closed union, for that reason.
   */
  intent?: string;
  /**
   * The ways to connect of this tool that may serve this verb, by key
   * (design 26e884d9: a tool with `methods[]`). Absent: every way. Read by
   * the dispatcher's pick; the verb's governance does not change with it.
   */
  methods?: string[];
}

/** A credential a Tool/Skill needs at run time — mirrors the vault taxonomy. */
export interface CredentialRequirement {
  /** Logical name the tool/skill references (e.g. "apiKey"). */
  name: string;
  secretType:
    | "api-key"
    | "credential"
    | "ssh-key"
    | "oauth-token"
    | "env-variable"
    | "connection-string";
  /** Human-facing reason, surfaced in the vault approval proposal. */
  purpose?: string;
}

// ── Capability reference — a granted thing inside a Playbook ──────────────────
/** What a Playbook can GRANT / a run uses. (Tools and Skills are linked, not merged.) */
export type GrantableKind = "tool" | "skill" | "command";
export interface CapabilityRef {
  kind: GrantableKind;
  id: string;
}

/**
 * The full subject kind set an enforcement-bearing capability grant
 * (`vault_grants` row) can authorize: the grantables PLUS `secret` (a vault
 * secret is just one grantable kind). Kept in lock-step with the
 * `grantable_type` pg enum in @synap/database/schema/secrets-vault.
 */
export type GrantSubjectKind = GrantableKind | "secret";

/**
 * How a capability runs for an agent — the governance / execMode axis. The
 * same axis as `Capability.governance`. Since decision D2 (migration 0435) a
 * grant carries none: an approval row (`governance_rules`) is the only
 * "runs without asking", and a verb's effective mode is read from it.
 *   - `auto`    — run the capability directly.
 *   - `propose` — route the exercise through a reviewable proposal.
 *   - `dry-run` — preview only (stub external writes/sends, keep reads + checks).
 */
export type ExecMode = "auto" | "propose" | "dry-run";

// ── Playbook — a session template (configuration) ────────────────────────────
export type PlaybookParamType =
  "text" | "number" | "entity" | "choice" | "boolean";
export interface PlaybookParam {
  name: string;
  label?: string;
  type: PlaybookParamType;
  options?: string[];
  default?: unknown;
  required?: boolean;
  /**
   * Where the value comes from when the caller gives none, as a reference:
   * `subject.<field>` (the subject entity's `title`, `preview` or a property)
   * or, on an entity param, `subject` (the subject itself). Read by the doors
   * that know a subject: `snippet.render`, and every playbook run (the run
   * funnel fills it through `fillParamsFromSubject` before validating, so a
   * run an activator starts on a post answers `platform` from the post's
   * `post-platform`). A field with no usable value fills nothing: a required
   * param then stays missing and the run is refused, naming it. Absent on
   * every param that does not declare one.
   */
  from?: string;
}

// Reading a stored `params` bag, and validating the answers against it. In its
// own file because the run funnel is its only caller and the rules are long;
// re-exported here so `@synap/playbooks` stays the one import.
export * from "./params.js";

// The ONE `tools` field of a playbook and its stages, the floor of each run
// class, and the vocabulary of run tools (plan 08e4fba7, decisions 3 and 4).
// Its own file: the pod, the catalog mirror and the IS tripwire read it.
export * from "./run-tools.js";

// `export *` does not bring a name into LOCAL scope: the composition merge
// below unions `tools` with this reader.
import { readToolsList } from "./run-tools.js";
import {
  isTerminalLifecycleCategory,
  type LifecycleCategory,
} from "@synap-core/types/lifecycle";

/**
 * Fallback used only when a pinned list has nobody eligible. The filter and
 * order are the find step's older words (`stored-filter-words.ts`). Live ids never live
 * here — reconcile owns this object and would wipe them.
 */
export type PinnedFallback = {
  /** As stored. The query DSL parser reads it, or refuses it: never dropped. */
  filter?: unknown;
  orderBy?: string;
  orderDir?: "asc" | "desc";
};

/** "What to check" — the dynamic input set a scheduled run draws from. */
export type InputStrategy =
  | { kind: "none" }
  | { kind: "static"; items: unknown[] }
  | { kind: "rotating"; items: unknown[]; cursor: number }
  | { kind: "query"; sourceSubscriptionId: string }
  | { kind: "pinned"; fallback?: PinnedFallback };

export type ChannelSpecType = "GROUP" | "AGENT_COLLAB" | "THREAD";
export interface ChannelMemberSpec {
  /** A user id OR an agent-user id (both live in the users table). */
  memberId: string;
  memberKind: "human" | "ai_agent";
  /** Per-teammate caps in the session room (can only restrict, never widen). */
  canDraft?: boolean;
  canPropose?: boolean;
  canAct?: boolean;
}
export interface ChannelSpec {
  type: ChannelSpecType;
  members?: ChannelMemberSpec[];
  aiReactionMode?: "only_mentioned" | "when_confident" | "off";
}

/**
 * Why an agent could NOT take a slot — the CLOSED set of blockers.
 *
 * Closed on purpose, and for the same reason `ProposalClass` is closed
 * (`api services/proposals/proposal-class.ts`): an agent free to nominate its
 * own class nominates the quiet one. A blocker the agent invents is a blocker
 * no surface can group, count or route.
 *
 * THE RULE THAT PRODUCED THIS SET — apply it before adding a seventh value:
 * a value earns its place only if it changes what you would BUILD to remove it.
 *   - `credential` → mint or store a secret.
 *   - `permission` → write a governance rule.
 *   - `capability` → the tool does not exist; build or install it.
 *   - `policy`     → change the rule, or accept it.
 *   - `decision`   → nothing to build. Honestly terminal: a human has to choose.
 *   - `physical`   → nothing to build. Honestly terminal: a human has to act
 *                    in the world.
 * Two values that lead to the same build are one value; a value that leads to
 * no build AND is not honestly terminal is a `why` string, not a member here.
 */
export const BLOCKED_REASONS = [
  "credential",
  "permission",
  "capability",
  "policy",
  "decision",
  "physical",
] as const;

export type BlockedReason = (typeof BLOCKED_REASONS)[number];

/**
 * The blockers a standing GUIDELINE can meaningfully remedy — the subset of
 * {@link BLOCKED_REASONS} the blocked-slot recurrence scanner (@synap/jobs)
 * proposes a `governance.work_guideline` for. Lives beside the closed set so a
 * surface that presents those proposals reads the same answer the scanner does.
 *
 * Each exclusion is a decision, not an oversight:
 *   - `permission` — a recurrence proposal for it is the agent arguing for its
 *     own power; one over-broad approval propagates silently. Its remedy
 *     already has a door (the trust ladder's next-rung grant, on the card).
 *   - `policy`     — the remedy is editing a rule a human already wrote.
 *   - `decision` / `physical` — honestly terminal: a human has to choose, or
 *     act in the world. Proposing a remedy would manufacture busywork.
 */
export const REMEDIABLE_BLOCKED_REASONS = [
  "capability",
  "credential",
] as const satisfies ReadonlyArray<BlockedReason>;

export type RemediableBlockedReason =
  (typeof REMEDIABLE_BLOCKED_REASONS)[number];

/**
 * WHY an expected output stopped being owed without being delivered. Closed, so
 * a new retirement path is a visible edit here rather than a free-text string
 * every reader has to guess at — the same shape as {@link BLOCKED_REASONS}.
 */
export const OUTPUT_RETIRED_REASONS = [
  "session_cancelled",
  // The `decision` entity this slot asked about was resolved by another route
  // (accepted / rejected / superseded on the entity itself) — the question is
  // moot (api `services/decisions/decision-ask-reactor.ts`).
  "decision_resolved",
  // The agent WITHDREW a slot it declared (`retireOutput` on
  // `synap_update_session`) — the one removal verb, since an agent's
  // `expectedOutputs` list only adds and updates (api `update-session.ts`).
  "withdrawn",
  // The session ENDED with an agent-need ask (`confirm` / `choose`) still
  // owed: the agent's question is moot once its session is gone. A person's
  // deliverable (`act` / `provide` / `form`) stays owed instead — founder
  // default, 2026-10-26, stamped by the close door (`completeFocusSession`).
  "session_ended",
  // Nobody asked: a `proposed` decision a PERSON wrote raised an ask with no
  // agent behind it (founder, 2026-10-26). Only an agent-authored
  // proposed decision asks; the asks raised before that rule retire here
  // (api `services/decisions/retire-unasked-decision-asks.ts`).
  "not_asked",
  // A playbook param slot whose value ARRIVED by another door (a re-follow's
  // params, the goal's params, an answer to a sibling slot): the question is
  // moot (decision a93a7086 Q4, api `focus-sessions/param-slots.ts`).
  "param_supplied",
  // The question LAPSED: nobody answered it by its `lapsesAt` (14 days by
  // default), so it went back to the agent with its stated default
  // (`onLapse`, P12). Plan b4e8769a §11.4, the expiry sweep (A6).
  "lapsed",
  // Its `resolvesWhen` event happened: the question closed by itself, no
  // answer written (`resolvedBy` is the receipt). §11.4 A7.
  "resolved",
  // Folded into an open question on the same subject (`mergedInto` is the
  // receipt). §11.4 checks before filing.
  "merged",
  // The person's answer reached it from elsewhere: the same subject's answer
  // in another session, a decided decision. §11.4 checks before filing.
  "answered_elsewhere",
  // Dropped on purpose: a lapsed question whose default is `drop`, or a
  // commitment the person dropped from "Waiting long". §11.4 expiry.
  "dropped",
  // Replaced by a newer question on the same matter.
  "superseded",
] as const;

export type OutputRetiredReason = (typeof OUTPUT_RETIRED_REASONS)[number];

/**
 * WHICH THING a slot holds up, and the status it holds it out of (plan
 * e7f753db §9, "blockers, not steps"). Both halves are optional and default
 * when read (`deriveThingBlocker`, `@synap-core/types/units`): `entityId` to
 * the declaring session's subject, `to` to the thing's next main-path status.
 * A slot blocks a thing; it never moves it — the thing stays in its column,
 * marked blocked, and moves only through the governed status door.
 */
export interface SlotBlocks {
  /** The thing held up. Absent ⇒ the session's subject. Floored at write. */
  entityId?: string;
  /** The status it cannot reach yet (a declared option key). Absent ⇒ next. */
  to?: string;
}

/**
 * WHAT MOVES when the person answers, as data (work-model W5): ONE thing of
 * the same session, named by its key — an output or a criterion. The prose
 * line (`ExpectedOutput.unblocks`) stays what the person reads. The agent
 * declares it, so the pod only RE-CHECKS what it names, through the existing
 * doors (`notifications/session-unblock-reactor.ts`, api): the output's claim
 * is read against its evidence again, the criterion's own check runs again (a
 * criterion the person grades gets its grade card). It never writes the
 * person's attestation or verdict. A stage moves on by itself (W6).
 */
export type SlotUnblocksTarget = { output: string } | { criterion: string };

/**
 * WHAT CLEARS a blocker — exactly one door (plan §9): the person's answer, an
 * intent (`request_connection`), a playbook the pod runs, or a capability.
 * The closed `blockedReason` list stays "what to build"; this says what to RUN.
 */
export type SlotClearedBy =
  | { answer: true }
  | { intent: string }
  | { playbookId: string }
  | { capability: string };

/**
 * A blocker cleared by AGENT work (an intent, a playbook, a capability) still
 * holds the thing after the person answers: the answer hands the slot back to
 * the agent, which now owes the run. Only a blocker the answer itself clears
 * (`{answer: true}`, or none declared) ends with the hand-back
 * (`stampUnblocked`, api `block-output.ts`). Pure.
 */
export function blockerOutlivesHandBack(
  clearedBy: SlotClearedBy | null | undefined
): boolean {
  return !!clearedBy && !("answer" in clearedBy);
}

/**
 * The object kinds a declared output may POINT AT.
 *
 * MIRRORS `SESSION_ARTIFACT_KINDS` (api `services/focus-sessions/record-session-artifact.ts`,
 * itself derived from the `artifacts.kind` column enum) MINUS `url`, which is
 * the OTHER arm of {@link OutputRef} rather than a kind. Duplicated rather than
 * imported because this package is dependency-free by design — and the
 * duplication is not left to trust: `api/src/__tripwires__/output-ref-kinds-parity.test.ts`
 * derives the column's own list and compares it against this constant, against
 * the hub-rest-client's second copy of the union, and against every `ref` enum
 * (and prose kind list) the MCP tools emit and the committed manifest ships.
 * The MCP tool schemas no longer hold a copy at all — they spread THIS constant.
 *
 * The set is exactly what the visibility floor `isOutputRefVisible`
 * (api `services/focus-sessions/assert-output-ref-visible.ts`) can actually
 * ADJUDICATE. It is deliberately NOT the 37-kind `OBJECT_KINDS` vocabulary: a
 * schema that accepts a kind whose ref the floor can only ever refuse is a
 * contract nobody can satisfy — the "declared on the wire, populated by nobody"
 * defect. Widening this list means teaching the floor that kind first.
 */
export const OUTPUT_REF_KINDS = [
  "view",
  "cell",
  "document",
  "entity",
  "automation",
  "playbook",
] as const;

export type OutputRefKind = (typeof OUTPUT_REF_KINDS)[number];

/**
 * WHERE the person should go for this deliverable — ONE union, two arms.
 *
 * An in-pod object (`{kind, id}`) or an external link (`{url}`). Nothing else:
 * free text already has a home in `why`, and a third arm would be a second
 * answer to "what does this card open".
 *
 * AUTHORED by the agent or the human, never stamped by the server — it is a
 * pointer the declarer supplies, not a receipt of anything that happened. It
 * therefore lives in `CLIENT_DECLARABLE_OUTPUT_FIELDS` (api `update-session.ts`)
 * and survives a wholesale patch that is silent about it.
 *
 * `{kind, id}` is floored: the door refuses a ref the caller cannot already see,
 * through the SAME `isOutputRefVisible` a produced artifact goes through. `{url}`
 * is scheme-gated by `isHttpUrl` (http/https) — display-only, so loopback is
 * legitimate; the pod never fetches it.
 */
export type OutputRef = { kind: OutputRefKind; id: string } | { url: string };

export interface ExpectedOutput {
  kind: string;
  label: string;
  icon?: string;
  /**
   * OPTIONAL: produce it when it applies, never owe it — e.g. a milestone
   * invoice on an engagement billed at close. Absent ⇒ `false` (required).
   * An optional slot is owed by NOBODY (`isDeliverableOutstanding`,
   * `@synap-core/types/units`): no needs-you row, no reaper hold, never an
   * unmet required outcome at a stage gate, never a `complete_session` warning.
   * Filled, it is `done` and counts as produced like any other slot.
   *
   * CLIENT-DECLARABLE, like `owner`: set where the slot is declared
   * (playbook, stage, the session's own declaration), and kept by a patch that
   * is silent about it. It closes nothing — a filled optional slot is `done`
   * only through the usual doors.
   */
  optional?: boolean;
  /**
   * The slot's STABLE identity — what every slot door joins on first (the
   * label stays the alias). SERVER-STAMPED: derived by the ONE function
   * `deriveSlotKeys` (`@synap-core/types/units`, a slug of the label, `-2`/`-3`
   * on collision) and carried across every rewrite of the array (api
   * `services/focus-sessions/slot-keys.ts`). A declarer may PROPOSE one at the
   * slot's birth (the `outcomes[].key` alias); once stored it never changes —
   * a patch carrying a different key is refused like any other receipt.
   * ABSENT on a slot stored before keys existed: readers derive it with the
   * same function, so the key read today is the key the next write stamps.
   */
  key?: string;
  /**
   * WHO owns this slot. ABSENT MEANS `agent` — every slot stored before this
   * field existed is semantically unchanged, so there is no backfill and no DB
   * default. Do not add one: a stored `agent` and an absent value must stay
   * indistinguishable, or "the agent never said" becomes unreadable.
   *
   * `human` is the agent DECLARING a slot it cannot take — not a delegation
   * (`delegatedTo` is agent→agent) and not a claim of delivery. The slot stays
   * `pending` either way; ownership says who the board is waiting on, and
   * `status: 'done'` is still stamped by the one door on approval.
   */
  owner?: "human" | "agent";
  /**
   * WHY the agent could not take it — one of {@link BLOCKED_REASONS}. Only
   * meaningful alongside `owner: 'human'`; CONVENTIONAL, not enforced at the
   * parse (see `expectedOutputWireSchema`'s note — a cross-field refinement
   * would reject the partial patches `mergeExpectedOutputs` exists to tolerate).
   */
  blockedReason?: BlockedReason;
  /**
   * One line of prose: the resumption cue a human reads to know what to do.
   * The taxonomy above says what class of thing is missing; this says WHICH —
   * "the Stripe restricted key for the live account", not "a credential".
   * Only meaningful alongside `owner: 'human'`.
   */
  why?: string;
  /**
   * WHAT MOVES when the person answers — one line naming the next step, the
   * session or the PR that waits on the answer ("the EU launch deploy",
   * "session 'Pricing page' starts"). Decision E (needs-truth §5): a needs-you
   * row says what to do, WHAT IT UNBLOCKS, who asked and since when.
   *
   * DECLARED by the agent with the hand-over, like `why`, and expected when
   * an agent hands a slot to the person: a hand-over without it is stamped
   * `ASK_UNBLOCKS_DEFAULT` and the agent is warned (`slotsMissingUnblocks`,
   * api `slot-asked-event.ts`); a system producer's slot reads it from its cause
   * (`effectiveSlotUnblocks`, `@synap-core/types/ask`). Cleared with the other
   * ownership fields when the slot goes back to the agent.
   */
  unblocks?: string;
  /**
   * WHAT MOVES, as data: the output or criterion of this session the answer
   * re-checks ({@link SlotUnblocksTarget}). DECLARED by the agent beside
   * `unblocks`, optional, and cleared with it when the slot goes back to the
   * agent.
   */
  unblocksTarget?: SlotUnblocksTarget;
  /**
   * WHEN the slot became the human's — stamped the moment `owner` becomes
   * `human`, and cleared with it. Mirrors `delegatedAt` accompanying
   * `delegatedTo` and `returnedAt` accompanying `returnedReason`: the server
   * writes the timestamp, never the declaring agent.
   *
   * It exists because a "needs you" feed has to order and age its rows, and
   * `focus_sessions.updatedAt` cannot serve: any unrelated write to the session
   * — a progress bump, a sibling slot's rename — would resurface an owed slot
   * to the top of the list forever. The invariant is exact: `owedSince` is
   * present IFF `owner === 'human'`.
   */
  owedSince?: string;
  /**
   * Whether the deliverable actually landed. `done` is stamped by ONE door —
   * `satisfyExpectedOutputs` (api `services/focus-sessions/satisfy-expected-output.ts`),
   * called after a session-scoped proposal is APPROVED. Nothing else may write it:
   * the agent grading its own homework is exactly the failure this field exists
   * to stop. Absent ⇒ treat as `pending`.
   */
  status?: "pending" | "done";
  /**
   * The AGENT's claim that it produced this output. Free for the agent to set
   * (via `focusSessions.update`'s `completeOutput`), and deliberately NOT the
   * same field as `status` — a claim is evidence to show the human, never proof.
   */
  claimedDone?: boolean;
  /** Lineage: the approved proposal whose apply satisfied this output. */
  satisfiedByProposalId?: string;
  /**
   * Lineage of an EVIDENCE verdict — the third way `done` is earned, beside an
   * approval (`satisfiedByProposalId`) and an attestation (`attestedBy`).
   *
   * The agent CLAIMS a deliverable (`completeOutput` → `claimedDone`); the
   * claim alone is never a verdict. When the slot also has EVIDENCE — a
   * produced object the session's output join attributes to it (an artifact
   * claiming its key/label, an approved proposal's target, a produced edge) or
   * a declared `ref` the declarer could see — the pod stamps `done` with this
   * receipt naming that evidence. Deterministic, no human needed, and only for
   * an outcome checked by evidence: an agent-owned slot no criterion shares a
   * key with. Written ONLY by `satisfyClaimsByEvidence` (api
   * `services/focus-sessions/satisfy-expected-output.ts`).
   */
  satisfiedByEvidence?: {
    /** `output` = a joined produced object; `ref` = the slot's own pointer. */
    kind: "output" | "ref";
    /** The produced object's join coordinate (`<kind>:<refId>`) or the ref's id/url. */
    id: string;
    /** ISO timestamp of the verdict. */
    at: string;
  };
  /**
   * The agent TYPE this slot was handed to (`focusSessions.delegateOutput` /
   * `POST /focus-sessions/:id/outputs/delegate`). A DELEGATION, never a claim of
   * delivery: it says who was asked, and the slot stays `pending` until an
   * approval stamps it through `satisfyExpectedOutputs`.
   *
   * It is also the SLOT CLAIM key for the delegate's own writes: governance
   * (`resolveSessionSlotClaim`) matches a session write by an agent of this type
   * to this slot even when the change's name does not match the label — the
   * delegation IS the naming, made ahead of time by a human.
   */
  delegatedTo?: string;
  /** ISO timestamp of the delegation above. */
  delegatedAt?: string;
  /**
   * Set when a proposal CLAIMING this slot was REJECTED: the slot comes back to
   * the board with the reviewer's reason, and `delegatedTo`/`delegatedAt` are
   * cleared (the ask is over — a returned slot is un-delegated, and re-asking is
   * an explicit new delegation). No new status value: the slot was, and remains,
   * `pending`.
   */
  returnedReason?: string;
  /** ISO timestamp of the return above. */
  returnedAt?: string;
  /**
   * ATTESTATION receipt — the human who owned this slot saying "I did this".
   *
   * The other half of `satisfiedByProposalId`, and deliberately a SEPARATE
   * field rather than a fake proposal id: the two stamps are different KINDS of
   * evidence and a reader must be able to tell them apart. An approval is a
   * human accepting an artefact an agent produced; an attestation is a human
   * reporting work only they could do (minting the key, signing the contract),
   * for which no artefact and no proposal exists.
   *
   * Written ONLY by `attestExpectedOutput` (the one `done` door,
   * api `services/focus-sessions/satisfy-expected-output.ts`), and only on a
   * slot whose `owner` is `human`, by that owner. `owner`/`owedSince` are
   * deliberately KEPT alongside it: the record of who owed the slot and since
   * when is the receipt's point, and the owed read drops the slot on `status`.
   */
  attestedBy?: string;
  /** ISO timestamp of the attestation above. */
  attestedAt?: string;
  /**
   * RETIREMENT receipt — this slot stopped being owed because the session that
   * declared it was CANCELLED. NEVER a deletion: the slot, its blocker, its
   * `why` and its `owedSince` all stay readable, exactly like `delegatedAt` and
   * `returnedAt`. Clearing these two fields puts the slot back on the board, so
   * the stamp is reversible in the way a delete never is.
   *
   * Only `cancelled` retires slots. A session that is `closed`, `failed` or
   * `stale` leaves them owed — the work was declared, the session ended, and
   * somebody still has to do it.
   */
  retiredAt?: string;
  /** WHY it was retired — one of {@link OUTPUT_RETIRED_REASONS}. */
  retiredReason?: OutputRetiredReason;
  /**
   * KEPT-OWED receipt — the closing agent left this ask owed past the end of
   * its session (`questionDispositions` `keep_as_owed`), so it no longer ends
   * with the session: stamped by the close door only.
   */
  keptOwedAt?: string;
  /**
   * WHERE to go for this deliverable — see {@link OutputRef}.
   *
   * The reason it exists: an agent that declares an owed slot, or blocks one on
   * the person, could previously only hand over PROSE. "The Stripe restricted
   * key for the live account" tells you what is missing and leaves you to find
   * the page yourself. A `ref` makes the card's title a DOOR.
   *
   * `null` IS A WIRE VALUE ONLY, and it means CLEAR. Silence on a wholesale
   * patch means KEEP (the field is server-owned for erasure purposes), so
   * "remove this pointer" needs a way to say itself — that is the explicit
   * `null`. `mergeExpectedOutputs` deletes the key rather than storing the null,
   * so a STORED slot never carries `ref: null` and every reader may test it for
   * truthiness alone.
   */
  ref?: OutputRef | null;
  /**
   * WHERE on an object the question was asked: a comment's passage or an ask
   * block's heading. SERVER-STAMPED (`services/focus-sessions/slot-anchor.ts`),
   * never authored; the card links back to it (`askCardView().about`).
   */
  anchor?: SlotAnchor;
  /**
   * When the person handed it back ("Not mine", the unblock door). SERVER-
   * STAMPED receipt: the room projector stamps the cards posted before it.
   */
  handedBackAt?: string;
  /**
   * The `SessionCriterion.key` this slot STANDS FOR. Set only on a slot whose
   * `kind` is the criterion-slot kind (`CRITERION_SLOT_KIND`, `@synap-core/types`),
   * written once by the door that files the slot
   * (api `services/focus-sessions/evaluations/record.ts`) and never by a client.
   *
   * It exists because the slot's own `label` is PROSE (`Check: <statement>`,
   * clipped at 120 chars) and a surface asked to open the scorecard on the right
   * criterion could otherwise only match that string back — which forks the
   * backend's label format into every UI and breaks the moment a statement is
   * reworded or the clip lands differently. The key is the machine identity the
   * evaluation rows are already keyed by, so the pointer is exact.
   *
   * ABSENT on every slot filed before this field existed, and on every
   * non-criterion slot. A reader MUST treat absence as "no criterion to
   * highlight" — never as an error, and never as a reason to fall back to
   * matching the label.
   */
  criterionKey?: string;
  /**
   * On a criterion slot: the key of the session output its criterion checks
   * (the criterion's own `outputKey`), written by the door that files the
   * slot (api `services/focus-sessions/evaluations/record.ts`) and never by a
   * client — the `criterionKey` precedent. While that output is not
   * delivered, the grade is not owed (`isGradeAwaitingOutput`,
   * `@synap-core/types/units`): the person grades work that exists.
   *
   * ABSENT on every slot filed before this field existed and on a slot whose
   * criterion names no output: such a grade is owed as soon as it is filed.
   */
  outputKey?: string;
  /**
   * The `PlaybookParam.name` this slot STANDS FOR. Set only on a slot whose
   * `kind` is the param-slot kind (`PARAM_SLOT_KIND`, `@synap-core/types`),
   * written once by the door that files the slot (api
   * `services/focus-sessions/param-slots.ts`) and never by a client — the
   * `criterionKey` precedent, for the same reason: the label is PROSE
   * (`Answer: <label>`), and answering the slot has to write the value under
   * the param's machine name (`metadata.params[paramName]`).
   *
   * ABSENT on every param slot filed before this field existed; such a slot is
   * answered as words and writes no param.
   */
  paramName?: string;
  /**
   * The PERSON'S ANSWER to what the agent asked about this slot — written ONLY
   * by `answerExpectedOutput` (api `services/focus-sessions/answer-slot.ts`),
   * from the needs-you tray or from the session owner's reply to an agent's
   * `kind: 'question'` room post. See {@link SlotAnswer}.
   *
   * AN ANSWER IS NOT A DELIVERY. It never touches `status`, and it closes
   * nothing: the answer is INPUT the agent needed, and the agent still owes the
   * deliverable. On a human-owned slot the answer hands the slot BACK to the
   * agent through the same clearing `unblockExpectedOutput` does (`owner`,
   * `blockedReason`, `why`, `owedSince` removed together) — so the owed read
   * drops it and the agent's open-slot read (`isOpenAgentSlot`) picks it up
   * with the answer attached. The question it answered survives on
   * `answer.question`.
   */
  answer?: SlotAnswer;
  /**
   * PRIOR answers to this slot, oldest first, at most
   * {@link SLOT_ANSWER_HISTORY_MAX}. A re-ask (`stampBlocked`, or a wholesale
   * patch handing the slot back to the person) and a second answer used to
   * DROP the previous answer — and with it what the person decided before.
   * Archived here instead, by the same doors that clear `answer`.
   * SERVER-STAMPED: never authored by a client.
   */
  answerHistory?: SlotAnswer[];
  /**
   * The `decision` ENTITY this slot's answer files into (api
   * `services/decisions/`). SERVER-STAMPED — by the answer door once it filed
   * the decision for an answered confirm/choose, or by the decision-ask reactor
   * when a `proposed` decision opened this slot. Present ⇒ answering UPDATES
   * that decision instead of filing a new one. Survives the hand-back
   * (`stampUnblocked` clears only the ownership quintet).
   */
  decisionId?: string;
  /**
   * When the AGENT first read {@link answer} — the "Picked up" receipt (V1 gap
   * G5). SERVER-STAMPED by the agent answer reads (api `wait_for_answer`, the
   * Hub `GET /focus-sessions/:id/answers` poll) and never by a client: a
   * person's own read never stamps it. ISO timestamp, server clock.
   *
   * `answer` present and this ABSENT = "Answered · waiting for the agent". A new
   * answer clears it (the new answer has not been read yet), and so does the
   * slot being handed back to the person, which also drops the answer.
   * Top-level rather than inside `answer` so a client that round-trips a slot
   * it read BEFORE the pick-up is silent about it (KEEP), instead of carrying a
   * stale `answer` that no longer deep-equals the stored one.
   */
  answerPickedUpAt?: string;
  /**
   * The person set this owed ask aside until then ("Later", founder decision
   * 9bc9f75c): Review later for them until that instant, back on its own
   * after it (`isSetAside`, `@synap-core/types/needs-you`). SERVER-STAMPED by
   * the Later door only (api `ask-later.ts`), never by a client or an agent.
   * ISO timestamp. Cleared by the door's Undo; an answer or a hand-back makes
   * the slot no longer owed, so a stale one is read by nobody.
   */
  laterUntil?: string;
  /**
   * A relayed answer to a `commitment` ask, waiting for the person's tap — see
   * {@link SlotPendingRelay}. SERVER-STAMPED by the relay door only; the
   * slot stays owed (`owner: 'human'`) while it is here, and the person's
   * Confirm / "Not what I said" clears it.
   */
  pendingRelay?: SlotPendingRelay;
  /**
   * HOW the person can answer this slot — see {@link SlotAsk}. DECLARED by the
   * agent (with `owner: 'human'` + `blockedReason` + `why`), never stamped:
   * `blockedReason` says WHY it is blocked, `why`/`ref` WHAT and WHERE, and
   * `ask` HOW to resolve it (confirm / choose / form / act / provide).
   *
   * ABSENT MEANS TODAY'S BEHAVIOUR — free-text answer, "I did this", "Not
   * mine" — so every slot stored before this field is unchanged.
   *
   * `null` IS A WIRE VALUE ONLY and means CLEAR, exactly like `ref`: silence on
   * a wholesale patch keeps it, and `mergeExpectedOutputs` deletes the key
   * rather than storing the null. Cleared with the other ownership fields when
   * the slot is handed back (`stampUnblocked`) — the ask was the person's to
   * answer; the answer's `question` keeps what was asked.
   */
  ask?: SlotAskRead | null;
  /**
   * WHO asked — the agent user that handed this slot to the person (or posed
   * its current ask). SERVER-STAMPED from the acting door's verified auth
   * context, the same agent the `slot_asked` event records; never authored by
   * a client. Present only while the slot is owed (cleared with `owedSince`),
   * and ABSENT when the person handed it to themselves or no agent can be
   * named — a card then names the {@link askCause}, or nobody.
   */
  askedBy?: string;
  /**
   * WHAT raised the ask when no agent did — see {@link SlotAskCause}.
   * SERVER-STAMPED by the system producer that wrote the owed slot (the
   * decision-ask reactor, a run's turn end, an external agent's approval),
   * cleared with `owedSince`. A card names it as a door ("From your decision
   * note · 29 Sep") instead of inventing an agent.
   */
  askCause?: SlotAskCause;
  /**
   * How many times this owed ask was revised, plus one (decision 36d5d901,
   * D6). Absent = 1. SERVER-STAMPED (`stampAskProvenance`) when a still-owed
   * slot's ask changes; the room projector edits the card that is behind.
   */
  askVersion?: number;
  /**
   * The relation type written OUTPUT → SUBJECT when this slot is satisfied
   * (e.g. `made_for`, `derived_from`). DECLARED by the playbook author (or the
   * declaring agent) — saying how a deliverable relates to the run's subject
   * closes nothing, so it is client-declarable like `why`. Read ONLY by the
   * satisfy door (api `services/focus-sessions/satisfy-expected-output.ts`),
   * which writes the edge through the relation door once `done` is stamped.
   */
  relationToSubject?: string;
  /**
   * WHERE a one-shot playbook's result is written (`executor: "generate"`,
   * plan 08e4fba7 slice 1). DECLARED by the playbook author on the ONE output
   * a generate playbook produces; read only by the generate run
   * (api `services/playbooks/generate-run.ts`), which files the result there
   * as a PROPOSAL on the subject, approvable inline. Ignored by every other
   * executor. Today one target: a section of the subject's own document
   * (`section` is its title; its id is the title's slug), replaced in place
   * when it is there, else added at the end, and owned by the AI.
   */
  lands?: OutputLanding;
  /**
   * RECEIPT of the output → subject edge {@link relationToSubject} asked for —
   * SERVER-STAMPED by the satisfy door, never authored. `linked` names the
   * relation row; `skipped` says why no edge was written (no subject, no
   * produced entity to link, or the relation type is not defined in the
   * subject's workspace). Recorded on the slot rather than failing the satisfy:
   * a missing relation type must never un-deliver a deliverable.
   */
  subjectEdge?: SlotSubjectEdge;
  /**
   * The THING this slot holds up and the status it holds it out of — see
   * {@link SlotBlocks}. DECLARED by the agent, like `unblocks` (whose prose
   * it makes exact), never stamped. A person-owned slot with it is a
   * need-you card naming the thing; an agent-owned slot with it is a
   * runnable blocker — and an agent-owned slot holds a thing up ONLY when it
   * declares this (api `listBlockingSlots`).
   *
   * Cleared with the ownership fields on the hand-back unless an agent's run
   * still clears it ({@link blockerOutlivesHandBack}).
   */
  blocks?: SlotBlocks;
  /**
   * The blocker's short DOMAIN name (`not_connected`), lowercase snake. The
   * closed `blockedReason` stays "what to build"; this is what the recurrence
   * scanner groups repeats by. DECLARED, like `blocks`.
   */
  blockerKey?: string;
  /** What clears it — see {@link SlotClearedBy}. DECLARED, like `blocks`. */
  clearedBy?: SlotClearedBy;
  /*
   * THE QUESTION'S OWN LIFE (plan b4e8769a §11.4, the envelope; shapes and
   * grammar: `@synap-core/types/ask` `./slot-fields.ts`). All six are
   * SERVER-STAMPED for now: the question door (`fileAsk`, A3) writes the first
   * four from a checked envelope, and the lapse / resolve / merge doors write
   * the two receipts. Nothing reads them yet.
   */
  /**
   * WHAT the question is about, as `<namespace>:<what>` (≤200 chars): how
   * the same question in another session is found. The asker's word
   * (declarable, A4); none is derived when missing (a key from the `ref`
   * would give two questions about one object the same subject).
   */
  subjectKey?: string;
  /**
   * The event that answers the question without the person: the hold
   * `until` grammar (`{moves, to?}`) plus `date:<ISO>`.
   */
  resolvesWhen?: AskResolvesWhen;
  /** ISO — when the question stops being owed (14 days after filing by default). */
  lapsesAt?: string;
  /** What happens when it lapses: take the recommended answer, or drop it (P12). */
  onLapse?: AskOnLapse;
  /** RECEIPT of the event that closed it (`retiredReason: 'resolved'`). */
  resolvedBy?: AskResolvedBy;
  /** RECEIPT of the open question it was folded into (`retiredReason: 'merged'`). */
  mergedInto?: AskMergedInto;
  /**
   * PARKED (A4 check 3, lead decision 14 Dec): ISO — when a ROUTINE question
   * waiting on a machine fact (`resolvesWhen` on a PR, a thing, a proposal)
   * was filed with no card and no push. Still owed: its Wait closes it when
   * the fact arrives, or it lapses back to the asker. Counted ("N parked"),
   * never invisible. SERVER-STAMPED by the question door.
   */
  parkedAt?: string;
  /**
   * FOLDED (A5 friction, lead decision 14 Dec): the asker passed a soft cap
   * (3 open per session, 8 a day), so this ROUTINE question was filed under
   * the asker's oldest open question of the same session (`key`): owed, its
   * own lapse and Wait, but no card while that head is open. When the head
   * closes, the earliest folded one becomes the head and gets its card
   * (`isFoldedHidden`, `@synap-core/types/needs-you`). SERVER-STAMPED.
   */
  foldedInto?: { key: string; at: string };
}

/** See {@link ExpectedOutput.lands}. */
export interface OutputLanding {
  target: "subject_document_section";
  /** The section's title, e.g. "Caption draft". */
  section: string;
  /**
   * WHOSE section it is (decision "An approved one-shot draft lands in the
   * person's own target", founder 10 Nov 2026). `ai` (the default): an
   * AI-owned `synap-section` the app offers as a draft. `person`: the
   * document's own plain `## <section>` block, the person's words as an app
   * writes them (e.g. Content Studio's `## Caption`): the proposal replaces
   * its body on approval (appends it when absent), so approving IS the one
   * write and no app copies a draft over.
   */
  owner?: "ai" | "person";
  /**
   * PAST OUTCOMES as context (plan 08e4fba7 §3.6), off when absent: the run
   * reads the person's last decided drafts of THIS playbook in THIS space, the
   * approved ones as they were applied (after the person's revisions), the
   * rejected ones with the reason when one was given, and shows them to the
   * model as examples. Each count is at most
   * {@link OUTPUT_LANDING_EXAMPLES_MAX}; 0 or absent reads none of that kind.
   */
  examples?: OutputLandingExamples;
}

/** See {@link OutputLanding.examples}. */
export interface OutputLandingExamples {
  approved?: number;
  rejected?: number;
}

/** The most past outcomes of one kind a one-shot run reads as examples. */
export const OUTPUT_LANDING_EXAMPLES_MAX = 5;

/** See {@link ExpectedOutput.subjectEdge}. */
export interface SlotSubjectEdge {
  /**
   * `linked` — the edge exists; `proposed` — the relation door filed it for
   * review (`proposalId`); `skipped` — no edge, `reason` says why.
   */
  status: "linked" | "proposed" | "skipped";
  relationType: string;
  /** The entity that served the slot (the edge's source). */
  outputEntityId?: string;
  /** The relation row (present when `linked`). */
  relationId?: string;
  /** The relation proposal (present when `proposed`). */
  proposalId?: string;
  /** Why no edge (present when `skipped`). */
  reason?: string;
  /** ISO timestamp of the attempt. */
  at: string;
}

/**
 * A playbook ACTIVATOR — a DECLARATION that the process starts (or is
 * proposed) when a subject of `subjectProfile.profileSlug` is created or
 * ENTERS a status. Never runtime engine code: the pod compiles each into a
 * governed rule (api `services/playbooks/playbook-activators.ts`) linked in
 * `playbook_automations` with role `"activator"`.
 */
export interface PlaybookActivator {
  /**
   * `created` / `enters_status` — the thing is created / enters `status`.
   * `count` — at least `min` things sit in `status` (always per_moment).
   * `schedule` — on `cron` in `timezone`, over the things in `status`: one
   *   run for the set (per_moment, default) or one per thing (per_thing); a
   *   playbook with no subject runs once per tick.
   * `manual` — a button, never by itself: compiles no rule.
   * `run_ended` — a LINK: a run of the playbook named in `playbook` ended;
   *   the new run works on the same subject.
   * Mirror of `WorkerActivator` (`@synap-core/types/workers`); this package
   * is dependency-free, the pod's zod schema (`playbook-process.ts`) is
   * `satisfies` both.
   */
  on:
    "created" | "enters_status" | "count" | "schedule" | "manual" | "run_ended";
  /**
   * Required for `run_ended`, and only it: the playbook whose run ending
   * starts this one, by name (the catalog's spelling) or id, in the same
   * space or pod-wide.
   */
  playbook?: string;
  /** `run_ended` only: `done` or `not_done` (`WORKER_RUN_OUTCOMES`); absent = any end. */
  outcome?: "done" | "not_done";
  /** Required for `enters_status` / `count`; optional for `schedule` (a list there). */
  status?: string | string[];
  /** Required for `schedule`. */
  cron?: string;
  /** `schedule` only: the IANA zone of `cron`; absent = the owner's zone. */
  timezone?: string;
  /** `schedule` only: installed paused, the person turns it on. */
  startsPaused?: true;
  /** `schedule` in `run` mode only: the agent user id each run is handed to. */
  handToAgentId?: string;
  /** Required for `count` (≥ 2). */
  min?: number;
  /** `per_thing` (default) or `per_moment`; count is per_moment, schedule defaults to it. */
  size?: "per_thing" | "per_moment";
  /**
   * `run` starts the run; `propose` files a proposal (the public default);
   * `appointment` (schedule only) opens a session that waits for the person.
   */
  mode: "run" | "propose" | "appointment";
  /** Pending approvals before the worker stops starting runs (default 20). */
  maxPendingApprovals?: number;
  /**
   * per_thing `created` / `enters_status` / `schedule`: leave out a thing that carries this
   * property (a non-empty value), e.g. `{ property: "post-copy-of", present:
   * true }`. Mirror of `WorkerUnless` (`@synap-core/types/workers`).
   */
  unless?: { property: string; present: true };
  /**
   * per_thing `created` / `enters_status` / `schedule`: keep only a thing whose property holds
   * one of these values (trimmed, any case), e.g. `{ property: "post-format",
   * in: ["Short Video", "Long Video"] }`. Mirror of `WorkerOnly`
   * (`@synap-core/types/workers`).
   */
  only?: { property: string; in: string[] };
  /**
   * per_thing `created` / `enters_status` / `schedule`: keep only a thing that
   * matches these shared filters (lists, views, goal checks and automation
   * triggers read the same). Replaces `unless` / `only` for new starts.
   */
  record?: RecordClause;
  /**
   * Answers to the playbook's declared params that this start fixes (and
   * `subjectId`: one fixed thing to work on). Passed to every run it starts.
   * Mirror of `WorkerActivator.params` (`@synap-core/types/workers`).
   */
  params?: Record<string, string>;
}

/** Where a failed stage gate sends the run — see {@link PlaybookStage.onFail}. */
export interface PlaybookStageOnFail {
  /** Stage key (or name) the run returns to. */
  toStage: string;
}

/**
 * The ASK on a human-owned slot — HOW to answer it: the zod-inferred `Ask` of
 * `@synap-core/types/ask`, where the schema, its limits and its rules live.
 */
export type SlotAsk = Ask;

/**
 * The ask as a READER sees it: the owed read stamps a server-resolved `title`
 * on each `lookedAt` and hand-back `show` ref ({@link SlotAskLookedAt}), which `Ask` (the write
 * shape: `{kind, id}` only) does not carry. Distributive over the modes, so
 * the union stays a union. The write path keeps {@link SlotAsk}.
 */
export type SlotAskRead = Ask extends infer A
  ? A extends unknown
    ? Omit<A, "lookedAt" | "show"> & {
        lookedAt?: SlotAskLookedAt[];
        show?: SlotAskLookedAt[];
      }
    : never
  : never;

/** Derived from `ASK_URGENCIES` (@synap-core/types/ask). */
export type SlotAskUrgency = NonNullable<Ask["urgency"]>;

/** Derived from `ASK_STAKES` (@synap-core/types/ask). */
export type SlotAskStakes = NonNullable<Ask["stakes"]>;

/** One object an ask cites as read. Mirrors `AskLookedAtRef` (@synap-core/types/ask). */
export interface SlotAskLookedAt {
  kind: SlotAskLookedAtKind;
  id: string;
  /** Server-resolved on the owed read; never stored, never trusted. */
  title?: string;
}

/** Mirrors `ASK_LOOKED_AT_KINDS` — a subset of {@link OUTPUT_REF_KINDS}. */
export type SlotAskLookedAtKind = Extract<
  OutputRefKind,
  "entity" | "document" | "view" | "automation" | "playbook"
>;

/** One offered answer (capture's chip minus its apply fields). */
/**
 * What raised a system ask (no agent asked). STRUCTURAL MIRROR of `AskCause`
 * (`@synap-core/types/ask`), pinned mutual by `update-session.ts`.
 */
export interface SlotAskCause {
  kind: SlotAskCauseKind;
  /** The object the cause is (the decision, the run, the session). */
  ref?: { kind: string; id: string };
  /** ISO — when the cause happened (the decision note's date). */
  at?: string;
}
export type SlotAskCauseKind =
  | "decision"
  | "gate"
  | "run"
  | "external_approval"
  | "param"
  | "criterion"
  | "playbook";

export interface SlotAskOption {
  label: string;
  /** Absent ⇒ the label IS the value. */
  value?: string;
  icon?: string;
  /** At most ONE option per ask. */
  recommended?: boolean;
  /** One-line imperative consequence of choosing it. */
  description?: string;
  /** One short fact to weigh before picking it ("Skips 1,284 tests"). */
  caution?: string;
  /** What the person looks at before picking it. Mirrors `AskOptionMedia`. */
  media?: {
    kind: "image" | "video" | "audio";
    ref: { url: string } | { assetId: string } | { entityId: string };
    alt?: string;
  };
}

/** A choose ask's option: may open ONE follow-up. Derived from {@link SlotAsk}. */
export type SlotAskChooseOption = Extract<
  SlotAsk,
  { mode: "choose" }
>["options"][number];

/** A `provide` answer stores a REFERENCE, never the value. */
export type SlotProvideRef =
  | { kind: "secret"; vaultRef: string }
  | { kind: "connection"; connectionId: string }
  | { kind: "file"; fileId: string };

/**
 * The TYPED half of an answer. The human-readable line stays on
 * `SlotAnswer.text`; a `text` answer's words live there.
 */
export type SlotAnswerValue =
  | { type: "text" }
  | { type: "confirm"; confirmed: boolean }
  | {
      type: "chip";
      chip: SlotAskOption;
      /** The picked follow-up option, when the picked option opens one. */
      then?: SlotAskOption;
    }
  | { type: "form"; values: Record<string, unknown> }
  | { type: "provide"; ref: SlotProvideRef }
  /**
   * The person REFUSED the ask (`@synap-core/types/ask` `./declined.ts`):
   * taken on every mode, grants nothing, keeps the slot's blocker.
   */
  | { type: "declined"; reason?: string };

/**
 * WHERE an answer came from — STRUCTURAL MIRROR of `AnswerProvenance`
 * (`@synap-core/types/ask`), pinned mutually assignable in api
 * `update-session.ts`. All absent = a tap recorded before relays existed;
 * `answerVia` there reads it.
 */
export interface SlotAnswerProvenance {
  /** `tap` = the person answered in the pod; `relayed` = an agent carried their chat words. */
  via?: "tap" | "relayed";
  /** The relaying agent's user id. */
  relayedBy?: string;
  /** Where the words were said (`claude-code`). */
  relaySurface?: string;
  /** The person's own words, verbatim. */
  quote?: string;
  /** The document holding `quote` whole when it was too long: `quote` is its start. */
  quoteDocumentId?: string;
  /** The person confirmed a relayed answer (set with `via: 'tap'` only). */
  confirmedAt?: string;
}

/**
 * A relayed answer to a `commitment` ask, held until the person taps — mirror
 * of `PendingRelayedAnswer` (`@synap-core/types/ask`), which says why it sits
 * beside `answer` rather than on it.
 */
export interface SlotPendingRelay {
  text: string;
  value?: SlotAnswerValue;
  relayedBy: string;
  relaySurface?: string;
  quote?: string;
  quoteDocumentId?: string;
  relayedAt: string;
}

/**
 * A person's answer to an agent's question about one slot. Server-stamped as a
 * unit; never authored by a client (it sits in `SERVER_STAMPED_OUTPUT_FIELDS`)
 * — its provenance fields included.
 */
export interface SlotAnswer extends SlotAnswerProvenance {
  /** What the person said. */
  text: string;
  /**
   * The room message that carries it — the owner's reply, or the message the
   * direct answer door posted into the room. `null` when the session has no
   * room, so there was nowhere to post it.
   */
  messageId: string | null;
  /** The session owner who answered. */
  answeredBy: string;
  /** ISO timestamp, server clock. */
  answeredAt: string;
  /**
   * What was asked: the slot's `why` at the moment of answering (it is cleared
   * with the hand-back), else the agent's question post. Absent when neither
   * existed.
   */
  question?: string;
  /**
   * The TYPED answer, when the slot carried an `ask` — see
   * {@link SlotAnswerValue}. Stamped with the rest of the answer by the one
   * answer door, validated against the slot's ask. ABSENT on every answer given
   * before typed asks existed and on a plain free-text answer to a slot with no
   * ask; `text` is ALWAYS present either way, so a reader that only knows text
   * keeps working.
   */
  value?: SlotAnswerValue;
  /**
   * The ask AS POSED, frozen at answer time — options, the recommendation,
   * the pick, whether the pick followed the recommendation, and what the agent
   * looked at. See {@link SlotAskSnapshot}. Absent on an answer to a slot that
   * carried no ask, and on every answer recorded before snapshots existed.
   */
  askSnapshot?: SlotAskSnapshot;
  /**
   * A REFUSAL only (`value.type === "declined"`): `askFingerprint` of the ask
   * the person refused (the slot's effective ask, as shown). The block doors
   * refuse an identical re-ask while this answer stands (api
   * `declined-reask.ts`); the hand-back clears the ask itself, so this is the
   * only record of WHICH ask was refused. Server-stamped with the answer.
   */
  askFingerprint?: string;
}

/** How many prior answers a slot keeps on `answerHistory`. */
export const SLOT_ANSWER_HISTORY_MAX = 10;

/**
 * STRUCTURAL MIRROR of `AskSnapshot` (`@synap-core/types/ask`) — same reason
 * and same compile-time parity check as {@link SlotAsk}.
 */
export interface SlotAskSnapshot {
  mode: SlotAsk["mode"];
  prompt?: string;
  why?: string;
  options?: SlotAskChooseOption[];
  /** `askOptionKey` of the pick; `"yes"`/`"no"` for a confirm; else null. */
  chosenKey: string | null;
  /** `askOptionKey` of the picked follow-up option, when the pick opened one. */
  thenKey?: string;
  recommendedKey: string | null;
  /** null when there was no recommendation (or the pick is unknown). */
  followedRecommendation: boolean | null;
  lookedAt?: Array<{ kind: SlotAskLookedAtKind; id: string }>;
}

/**
 * The CLOSED rollup category a stage declares membership in. Copied verbatim
 * from Linear's `ProjectStatusType` — the convergent answer across eight
 * independent implementations (Jira, Linear, Digital.ai, Accelo, Kantata,
 * Productive.io, Odoo, ERPNext).
 *
 * A cross-playbook board groups on THIS, never on `key`: two playbooks' key
 * sets are disjoint by construction, and no product has ever shipped a
 * vocabulary-reconciliation UI. Accelo — whose architecture is per-type stage
 * vocabularies exactly like ours — makes the category a MANDATORY field.
 */
export type PlaybookStageCategory =
  "backlog" | "planned" | "started" | "paused" | "completed" | "canceled";

/**
 * How much model a stage's work needs. `deep` = architecture or judgment-heavy
 * work, `standard` = ordinary work, `quick` = a mechanical step a smaller model
 * can do. A session run's turn in the stage sends it to the IS, which picks
 * that model tier unless a person or the space chose a model
 * (`run-stage-tier.ts`); absent means "no preference" (the IS's own choice).
 */
export const PLAYBOOK_STAGE_TIERS = ["deep", "standard", "quick"] as const;
export type PlaybookStageTier = (typeof PLAYBOOK_STAGE_TIERS)[number];

/**
 * Pod-wide hard ceiling on the items one `forEach` stage may fan out to. The
 * run handler that consumes `forEach` must never exceed it, whatever `max` says.
 */
export const PLAYBOOK_FOR_EACH_MAX_ITEMS = 200;

/** Items one child run of a `forEach` stage may take at most (`batch`). */
export const PLAYBOOK_FOR_EACH_MAX_BATCH = 50;

/** Child runs of one `forEach` stage running at once; the rest wait their turn. */
export const PLAYBOOK_FOR_EACH_PARALLEL = 3;

/**
 * A stage that runs once per item of a collection (a UNIT), e.g. one run per
 * shot of a film, or per 30 findings. EXECUTED by the pod
 * (`services/playbooks/stage-for-each.ts` in @synap/api): entering the stage
 * cuts the collection into batches of `batch` items and starts ONE CHILD RUN
 * per batch, at most {@link PLAYBOOK_FOR_EACH_PARALLEL} at once. A child runs
 * the step's `uses` playbook when it names one, else this playbook at the
 * parent's version reduced to this one stage; it gets its items as the param
 * `as` and in its goal, under the parent's approval (no new proposal). The
 * parent waits; when every child has ended it goes on, and names any child
 * that failed (a failed child does not fail the parent).
 */
export interface PlaybookStageForEach {
  /**
   * The collection to iterate: a run param name (`shots`) or a dotted path into
   * a run param or the subject (`subject.shots`). A reference, never data. Its
   * value is a list, or a text holding a JSON list.
   */
  over: string;
  /** Name the current item goes by inside the stage (default: `item`). */
  as?: string;
  /** Items at most (1 to {@link PLAYBOOK_FOR_EACH_MAX_ITEMS}). */
  max?: number;
  /**
   * Items per child run (1 to {@link PLAYBOOK_FOR_EACH_MAX_BATCH}; default 1).
   * With more than one, the child's `as` param is the list of its items.
   */
  batch?: number;
}

/**
 * A condition under which a stage runs. DECLARED, ADVISORY UNTIL THE EXECUTOR
 * LANDS: it names the test, it does not evaluate it. Give `equals` or
 * `exists` (or both). This is the one statement of that for `when`; the
 * schema, the MCP stage schema and the tool text point here.
 */
export interface PlaybookStageWhen {
  /** A run param or earlier output to test: a name or dotted path. A reference, never data. */
  param: string;
  /** The stage runs when the value at `param` equals this. */
  equals?: string | number | boolean | null;
  /** The stage runs when the value at `param` is present (true) or absent (false). */
  exists?: boolean;
}

/** At most this many choices in one ordered `runner` list (the rest are fallbacks). */
export const PLAYBOOK_RUNNER_MAX_CHOICES = 4;

/** At most this many capability keys in one `requires` set. */
export const PLAYBOOK_REQUIRES_MAX = 16;

/**
 * How deep a chain of steps that are playbooks may go: a playbook whose step
 * `uses` a playbook whose step `uses` another … counts each `uses` hop. The
 * write door refuses a chain deeper than this, and any cycle.
 */
export const PLAYBOOK_USES_MAX_DEPTH = 3;

/**
 * WHO does a playbook or a step (founder decision, proposal 72fdca0b; spec
 * document 7111934d §2.1). One choice:
 *   - `"self"`      a STEP only: the run's own agent does it (the default);
 *   - `"synap_ai"`  the pod's own AI; `{ synapAi: { persona } }` names its
 *                   persona (an `agents.slug`, today's run param `agentType`);
 *   - `{ agentId }` one agent (`users.id`): pod-specific, so never in a
 *                   catalog package; `preset` names one of its presets;
 *   - `{ role }`    any of the person's agents whose `agent_role`, or one of
 *                   whose presets, is this slug; portable;
 *   - `{ engine }`  any of the person's agents of this engine
 *                   (`users.agent_type`, e.g. "claude-code"); portable.
 * `computer` narrows a role or engine to the agents on that computer (by id or
 * name). DECLARED: the write door validates it; resolving it to an agent is the
 * runner resolution's job (`agent-dispatch/route.ts` stays the only router).
 */
export type PlaybookRunnerRef =
  | "self"
  | "synap_ai"
  | { synapAi: { persona?: string } }
  | { agentId: string; preset?: string }
  | { role: string; computer?: string }
  | { engine: string; computer?: string };

/** One choice, or an ordered list where each later choice is a fallback. */
export type PlaybookRunner = PlaybookRunnerRef | PlaybookRunnerRef[];

/** The choices of a `runner`, in order (a single choice is a list of one). */
export function runnerChoices(
  runner: PlaybookRunner | null | undefined
): PlaybookRunnerRef[] {
  if (runner === null || runner === undefined) return [];
  return Array.isArray(runner) ? runner : [runner];
}

/**
 * Does every choice of this runner land on the pod's own AI? No runner,
 * `"self"` (a step done by the run's own runner), `"synap_ai"` and
 * `{ synapAi }` do; an agent, a role or an engine does not. Read on a run of
 * the pod's AI (a run handed to an agent is checked before). PURE and
 * tolerant: a loose stage value is read as a runner.
 */
export function runsOnPodAi(runner: unknown): boolean {
  return runnerChoices(runner as PlaybookRunner | null | undefined).every(
    (c) =>
      c === "self" ||
      c === "synap_ai" ||
      (typeof c === "object" && c !== null && "synapAi" in c)
  );
}

/**
 * A step that IS another playbook, pinned at a version (founder decision,
 * proposal 72fdca0b). The run starts a child session following that playbook
 * at that version; the parent waits for it and takes back its outputs.
 */
export interface PlaybookStageUses {
  /** The playbook this step runs (a playbook on this pod). */
  playbookId: string;
  /**
   * The version it runs at. The write door fills in the playbook's current
   * version when absent, so a STORED step always carries it; optional here
   * because a definition on its way in may still omit it. A version the pod
   * no longer keeps is refused.
   */
  version?: number;
  /** Child param ← a parent param or subject path (identifier path). */
  with?: Record<string, string>;
  /** Parent step slot label ← child output label (default: the same label). */
  outputs?: Record<string, string>;
}

/**
 * A first-class stage of a Playbook — an ordered phase the run advances through.
 * Stages are ADDITIVE: a playbook with no stages behaves exactly as before
 * (progress-only). The active stage's `key` is stored on
 * `focus_sessions.currentStage`; it NEVER becomes required.
 *
 * `key`/`name` are this playbook's own vocabulary; `category` is the shared
 * axis every playbook's stages roll up onto, so a cross-playbook board can group
 * them without reconciling names. Read a stored stage's category ONLY through
 * `resolveStageCategory` (below) — never by reading the field directly. The zod
 * WRITE-boundary schema lives at the door (`@synap/api` src/schemas/playbook-stage),
 * keeping this package dependency-free.
 */
export interface PlaybookStage {
  /** Stable id; value stored in focus_sessions.currentStage. */
  key: string;
  name: string;
  /**
   * Closed rollup category. OPTIONAL in TypeScript because stages stored before
   * this field existed carry none — but REQUIRED at every write boundary
   * (the door's `playbookStageSchema`), so nothing new lands without one. Read it
   * via `resolveStageCategory`, which owns the legacy default.
   */
  category?: PlaybookStageCategory;
  description?: string;
  /** Stage-scoped goal when this stage is active. */
  goal?: string;
  /**
   * The tools of this stage, a SUBSET of its playbook's `tools`: while the
   * stage is active the run gets its class floor plus these, and nothing else
   * the playbook lists (`activeToolsList`). Absent ⇒ the playbook's list. The
   * write door refuses an entry the playbook does not list
   * (`stageToolsOutsidePlaybook`). Replaces the advisory `grants` (folded in by
   * migration 0419; a definition still sending `grants` has them folded here).
   */
  tools?: string[];
  /**
   * @deprecated INPUT only: a definition written before 0419 may still send
   * it; the write door folds it into `tools` and never stores it.
   */
  grants?: CapabilityRef[];
  /** Deliverables expected from this stage. */
  expectedOutputs?: ExpectedOutput[];
  suggestedTasks?: string[];
  /**
   * Order of this stage WITHIN its category group — not a global order. This is
   * why ordering never needs cross-playbook reconciliation (Linear's `position`
   * is documented the same way).
   */
  position?: number;
  /**
   * May a subject sit in this stage forever? `false`/absent means a long dwell
   * is worth surfacing — the cheap input to stall detection (the detector itself
   * is not built).
   */
  indefinite?: boolean;
  /**
   * HUMAN GATE on ENTRY. Absent (the default) ⇒ the stage advances freely, and
   * every stage stored before this field existed keeps behaving exactly as it
   * did. Present ⇒ advancing INTO this stage pauses the session and files a
   * proposal; the stage still stands (the run IS in the stage), it is merely
   * not running until a person answers.
   *
   * The gate is a PAUSE, never a veto of the advance itself: rejecting the
   * proposal leaves the session paused rather than rewinding the stage, because
   * a rewind would silently discard whatever the advance already recorded.
   */
  gate?: PlaybookStageGate;
  /**
   * Binary acceptance criteria that belong to THIS stage. Copied onto the
   * session at instantiate with `stageKey` stamped (`collectPlaybookCriteria`);
   * a `check` gate on the NEXT stage evaluates them before letting the run in.
   */
  criteria?: SessionCriterion[];
  /**
   * What earlier runs of this stage taught — at most `MAX_STAGE_LESSONS` short
   * lines, each ≤ `STAGE_LESSON_MAX_CHARS`. Shown to the agent beside the
   * stage goal. REVISED as a whole (the lessons scanner files a
   * `playbook/update` proposal carrying the full reconciled list), never
   * appended to. Read via `readStageLessons`.
   */
  lessons?: string[];
  /**
   * The DOMAIN this stage is worked in — a workspace TEMPLATE slug
   * (`workspaces.package_slug`, e.g. "crm"), never a workspace id, so a method
   * stays portable across pods. A TRACK's stage session starts in a live
   * workspace installed from that template (tracks-service `startStageSession`);
   * absent ⇒ the project's home workspace.
   */
  domain?: string;
  /**
   * The value of the playbook's `subjectProfile.statusProperty` the subject
   * holds WHILE this stage is worked (an in-progress status: In Draft,
   * Review, in_progress). Entering the stage writes it to the run's subject
   * (governed; a gated stage at its gate's pass); the subject ENTERING the
   * value advances an open run on it to this stage. Absent ⇒ entering the
   * stage moves nothing.
   */
  subjectStatus?: string;
  /**
   * The value the subject REACHES when this stage's work is APPROVED (a
   * result status: Scripted, Published, sent, won). Decision D2, 17 Nov 2026.
   * The approval, in order:
   *  1. the stage's declared `expectedOutputs` are all delivered (approved,
   *     attested, answered);
   *  2. else the NEXT stage's gate passes (the gate approves the work left).
   * A stage with neither is never written by the engine: the person or the
   * worker who finishes it moves the subject. Never written on a session's
   * end (decision 5e377b06). The subject ENTERING the value means the run
   * stands at the NEXT stage (the last stage: on itself) —
   * {@link stageForSubjectStatus}. Absent ⇒ approving the stage moves nothing.
   */
  onApproved?: string;
  /**
   * Where the run returns when this stage's gate FAILS — a rejected human gate
   * or a check gate that holds. Absent ⇒ today's behaviour (the run pauses).
   */
  onFail?: PlaybookStageOnFail;
  /**
   * Model tier for this stage's work (`deep` | `standard` | `quick`): a
   * session run's turn in this stage runs on that tier unless a person or the
   * space chose a model. Absent ⇒ no preference.
   */
  tier?: PlaybookStageTier;
  /**
   * Run this stage once per item of a collection, as child runs — see
   * {@link PlaybookStageForEach}. Absent ⇒ the stage runs once, as before.
   */
  forEach?: PlaybookStageForEach;
  /**
   * Run this stage only when the condition holds — see
   * {@link PlaybookStageWhen}. Absent ⇒ the stage always runs, as before.
   * Advisory: nothing consumes it yet.
   */
  when?: PlaybookStageWhen;
  /**
   * WHO does this step — see {@link PlaybookRunner}. Absent ⇒ `"self"`, the
   * run's own agent, as before.
   */
  runner?: PlaybookRunner;
  /**
   * The step IS another playbook — see {@link PlaybookStageUses}. Absent ⇒
   * the step is worked in the run's own session, as before.
   */
  uses?: PlaybookStageUses;
  /**
   * The tools this step needs, by capability key (`media-ffmpeg`), checked
   * against the runner's computer before it is handed the step. Added to the
   * playbook's own `requires`. Absent ⇒ nothing is checked, as before.
   */
  requires?: string[];
  /**
   * The question the POD asks the person when a run's turn ends this stage —
   * see {@link PlaybookStageEndAsk}. Absent ⇒ the stage asks nothing, as
   * before.
   */
  endAsk?: PlaybookStageEndAsk;
}

/**
 * A stage-end ask (plan 08e4fba7 decision 5, founder 9 Nov 2026): a run never
 * asks the person — it has no ask tool — so a playbook that needs a person's
 * structured answer mid-run DECLARES it on the stage the answer ends. When a
 * run's turn completes with this stage (or an earlier one) current, the pod
 * raises it as ONE owed slot, the run waits (`waiting_on_you`), and the
 * person's answer wakes a run turn told which stage comes next.
 */
export interface PlaybookStageEndAsk {
  /** The slot's label: what the answer is ("Next week's priorities"). */
  label: string;
  /** One line of facts: why the person is asked now. */
  why?: string;
  /** What moves once they answer ("The run creates a task for each one"). */
  unblocks?: string;
  /** How they answer — the one ask shape. */
  ask: SlotAsk;
  /** A `choose` ask's options read from the pod at raise time. */
  optionsFrom?: PlaybookStageEndAskOptionsFrom;
  /**
   * The "go" answer: a `choose` option's value (its label when it has none), or
   * `"yes"` for a `confirm`. Answering with it moves the run to the next stage;
   * any other answer leaves the stage as it is. Absent: no answer moves it.
   */
  advanceOn?: string;
}

/**
 * Where a stage-end `choose` reads its options: the entities linked TO the
 * run's subject by `relation` (a variant `derived_from` its asset), newest
 * first, each an option whose value is the entity id. They come before the
 * declared options, eight in all. None found ⇒ the ask is not raised: there is
 * nothing to choose among.
 */
export interface PlaybookStageEndAskOptionsFrom {
  relation: string;
}

/**
 * A stage's entry gate. `kind` is a union so the shape can grow without a
 * migration, where a bare boolean could not.
 *
 *   "human" — advancing in pauses the session and files a proposal.
 *   "check" — advancing in evaluates the criteria of the stage being LEFT; all
 *             required passing ⇒ the run continues, otherwise it pauses with the
 *             failing criteria visible, and re-running the evaluation resumes it.
 */
export type PlaybookStageGate =
  PlaybookStageFilingGate | PlaybookStageAwaitedGate;

/**
 * A stage that WAITS FOR A NAMED PROPOSAL another actor files (the dev loop's
 * `dev.plan_approval` / `dev.deploy_approval`). Entering it neither pauses the
 * run nor files a `playbook.stage_gate`: the agent files the named proposal,
 * and approving it advances the session to the stage AFTER this one
 * (`stageAfterDevGate`, the dev-approval executor). Rejecting it does what a
 * rejection does for that type. Stored as `{ proposalType: <awaited type> }`
 * (`kind` optional); `resolveStageGate` normalizes it to `kind: "awaits"`.
 */
export interface PlaybookStageAwaitedGate {
  kind?: "awaits";
  proposalType: AwaitedGateProposalType;
}

/** A gate that pauses the run itself (`human` files, `check` evaluates). */
export interface PlaybookStageFilingGate {
  kind: "human" | "check";
  /**
   * Proposal type filed when the gate opens. Defaults to
   * `DEFAULT_STAGE_GATE_PROPOSAL_TYPE`.
   *
   * DELIBERATELY A CLOSED SET, not a free string. A proposal type is only half a
   * contract: the other half is an approve executor registered under
   * `focus_session/<type>`. A playbook author who typed an unregistered type
   * would file a proposal that renders, notifies, and on approval falls to the
   * `*\/*` catch-all — flipping the row to approved while NEVER resuming the
   * paused session. The run would sit paused forever with an approved gate
   * above it. Widening this set means adding a door entry and an executor in the
   * same change; the type makes that unavoidable.
   */
  proposalType?: StageGateProposalType;
}

/**
 * Every proposal type a stage gate may file — each one has a registered
 * executor and a `DIRECT_PROPOSAL_DOORS` entry. Add to all three or to none.
 */
export const STAGE_GATE_PROPOSAL_TYPES = ["playbook.stage_gate"] as const;
export type StageGateProposalType = (typeof STAGE_GATE_PROPOSAL_TYPES)[number];

/**
 * Proposal types a stage may WAIT FOR (`PlaybookStageAwaitedGate`) — each has
 * an approve executor that advances the session to the stage after the one
 * naming it (`focus_session/dev.*`, `stageAfterDevGate`). Mirrors
 * `DEV_PLAN_APPROVAL_TYPE` / `DEV_DEPLOY_APPROVAL_TYPE` in @synap/api (this
 * package cannot import it); `awaited-gate-types.parity.test.ts` there pins it.
 */
export const AWAITED_GATE_PROPOSAL_TYPES = [
  "dev.plan_approval",
  "dev.deploy_approval",
] as const;
export type AwaitedGateProposalType =
  (typeof AWAITED_GATE_PROPOSAL_TYPES)[number];

/** The proposal type a gated stage files when no `gate.proposalType` is set. */
export const DEFAULT_STAGE_GATE_PROPOSAL_TYPE: StageGateProposalType =
  "playbook.stage_gate";

/**
 * The subject-LIFECYCLE half of a stored `subjectProfile` — tolerant (stored
 * jsonb is data). `statusProperty` names the subject kind's property holding
 * its lifecycle; `humanOnlyStatuses` are values no stage covers on purpose.
 * The api's `readPlaybookProcess` adds the zod-parsed `activators` on top.
 */
export function readSubjectLifecycle(subjectProfile: unknown): {
  profileSlug: string | null;
  statusProperty: string | null;
  humanOnlyStatuses: string[];
} {
  const sp =
    subjectProfile && typeof subjectProfile === "object"
      ? (subjectProfile as Record<string, unknown>)
      : {};
  const str = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : null;
  return {
    profileSlug: str(sp.profileSlug),
    statusProperty: str(sp.statusProperty),
    humanOnlyStatuses: Array.isArray(sp.humanOnlyStatuses)
      ? sp.humanOnlyStatuses.flatMap((v) => (str(v) ? [str(v)!] : []))
      : [],
  };
}

/**
 * A stage REFERENCE (`onFail.toStage`) → the stage key it names: an exact key
 * first, then a case-insensitive name. `null` when nothing matches — a dangling
 * reference never guesses a stage.
 */
export function resolveStageRef(
  stages: readonly unknown[],
  ref: string | null | undefined
): string | null {
  const want = typeof ref === "string" ? ref.trim() : "";
  if (!want) return null;
  const list = stages.filter(
    (s): s is { key: string; name?: unknown } =>
      !!s &&
      typeof s === "object" &&
      typeof (s as { key?: unknown }).key === "string"
  );
  const byKey = list.find((s) => s.key === want);
  if (byKey) return byKey.key;
  const lower = want.toLowerCase();
  const byName = list.find(
    (s) => typeof s.name === "string" && s.name.trim().toLowerCase() === lower
  );
  return byName ? byName.key : null;
}

/** A stage's declared status value for `field`, trimmed; null when absent. */
function stageStatusValue(
  stage: unknown,
  field: "subjectStatus" | "onApproved"
): string | null {
  if (!stage || typeof stage !== "object") return null;
  const v = (stage as Record<string, unknown>)[field];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** A stage's `onApproved` value (trimmed), or null. PURE. */
export function stageOnApproved(stage: unknown): string | null {
  return stageStatusValue(stage, "onApproved");
}

/**
 * Who OWNS a subject status value in a stage list, and where a run stands
 * when its subject holds it (decision D2):
 *  - `via: "enter"` — a stage's `subjectStatus`: the run stands AT that stage;
 *  - `via: "reach"` — a stage's `onApproved`: that stage's work is approved,
 *    so the run stands at the NEXT stage (the last stage: on itself).
 * First in stage order wins, reading each stage's `subjectStatus` before its
 * `onApproved` (a stage is entered before it is approved). `null` when no
 * stage covers the value (e.g. a `humanOnlyStatuses` value like "idea").
 */
export interface SubjectStatusOwner {
  /** The stage that DECLARES the value. */
  ownerKey: string;
  via: "enter" | "reach";
  /** The stage a run on a subject holding the value stands at. */
  standsAt: string;
}

export function subjectStatusOwner(
  stages: readonly unknown[],
  value: unknown
): SubjectStatusOwner | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const v = value.trim();
  const keyed = stages.filter(
    (s): s is { key: string } =>
      !!s &&
      typeof s === "object" &&
      typeof (s as { key?: unknown }).key === "string"
  );
  for (let i = 0; i < keyed.length; i++) {
    const st = keyed[i]!;
    if (stageStatusValue(st, "subjectStatus") === v) {
      return { ownerKey: st.key, via: "enter", standsAt: st.key };
    }
    if (stageStatusValue(st, "onApproved") === v) {
      const next = keyed[i + 1];
      return {
        ownerKey: st.key,
        via: "reach",
        standsAt: next ? next.key : st.key,
      };
    }
  }
  return null;
}

/**
 * The stage a run stands at when its subject holds `value` — THE follow's
 * mapping ({@link subjectStatusOwner}`.standsAt`): the stage whose
 * `subjectStatus` it is, or the stage AFTER the one whose `onApproved` it is.
 * `null` when no stage covers the value.
 */
export function stageForSubjectStatus(
  stages: readonly unknown[],
  value: unknown
): string | null {
  return subjectStatusOwner(stages, value)?.standsAt ?? null;
}

/** Does any stage tie the run to its subject's lifecycle (either field)? PURE. */
export function stagesMapSubjectStatus(stages: readonly unknown[]): boolean {
  return stages.some(
    (s) =>
      stageStatusValue(s, "subjectStatus") !== null ||
      stageStatusValue(s, "onApproved") !== null
  );
}

/** Where a record stands on its kind's declared path: its status key and the kind's statuses. */
export interface SubjectPath {
  current: string | null;
  options: ReadonlyArray<{ key: string; category?: string | null }>;
}

/**
 * Is there work left for this playbook on a record where it stands? A paid
 * invoice was bound to "Bill a client" because one of its stages is "paid".
 *  - a playbook that names the status as one of its starts (an activator) fits;
 *  - a finished record fits no other;
 *  - an open one past every status the stages carry is past the playbook.
 * No path, or no status, is not judged here (true). PURE: the caller loads the
 * path (the kind's statuses) and the playbook's `subjectProfile` and `stages`.
 */
export function workLeft(
  p: { subjectProfile: unknown; stages: unknown },
  path: SubjectPath | null | undefined
): boolean {
  if (!path || path.current === null) return true;
  const { current, options } = path;
  const raw = (p.subjectProfile as { activators?: unknown } | null)?.activators;
  const startsAt = (Array.isArray(raw) ? raw : []).some((a) => {
    const status = (a as { status?: unknown } | null)?.status;
    return Array.isArray(status)
      ? status.includes(current)
      : status === current;
  });
  if (startsAt) return true;
  const at = options.findIndex((o) => o.key === current);
  if (
    isTerminalLifecycleCategory(
      options[at]?.category as LifecycleCategory | null | undefined
    )
  )
    return false;
  // A status its path does not know: nothing says what it means, so no.
  if (options.length > 0 && at < 0) return false;
  const stages = Array.isArray(p.stages) ? (p.stages as unknown[]) : [];
  if (!stagesMapSubjectStatus(stages)) return true;
  if (stageForSubjectStatus(stages, current) !== null) return true;
  const last = Math.max(
    -1,
    ...options.map((o, i) =>
      stageForSubjectStatus(stages, o.key) !== null ? i : -1
    )
  );
  return at < last;
}

/**
 * Read a stage's gate. Takes `unknown` for the same reason
 * `resolveStageCategory` does — callers read a jsonb bag, and a stage stored
 * before gates existed must resolve to "no gate", never throw.
 *
 * THE ONE READER. Never test `stage.gate` directly: a gate whose `kind` is
 * unrecognised (written by a newer pod, or by hand) must NOT be treated as
 * "human" — an unknown gate kind that fell through to the human path would let
 * a stage the author meant to gate differently pass under the wrong ceremony.
 */
export function resolveStageGate(
  stage: unknown
): PlaybookStageGate | undefined {
  const raw = (stage as { gate?: unknown } | null | undefined)?.gate;
  if (!raw || typeof raw !== "object") return undefined;
  const gate = raw as {
    kind?: unknown;
    proposalType?: unknown;
    capability?: unknown;
  };
  // A check gate files no proposal, so it carries no proposalType.
  if (gate.kind === "check") return { kind: "check" };
  // A gate that NAMES an awaited proposal type (as `proposalType`, or as the
  // legacy authoring spelling `capability`) waits for that proposal — with or
  // without `kind: "human"`. It must never ALSO pause and file a
  // `playbook.stage_gate`: that was two approvals for one decision.
  const named =
    typeof gate.proposalType === "string"
      ? gate.proposalType
      : typeof gate.capability === "string"
        ? gate.capability
        : undefined;
  if (
    named &&
    (gate.kind === undefined ||
      gate.kind === "human" ||
      gate.kind === "awaits") &&
    (AWAITED_GATE_PROPOSAL_TYPES as readonly string[]).includes(named)
  ) {
    return { kind: "awaits", proposalType: named as AwaitedGateProposalType };
  }
  if (gate.kind !== "human") return undefined;
  const known =
    typeof gate.proposalType === "string" &&
    (STAGE_GATE_PROPOSAL_TYPES as readonly string[]).includes(
      gate.proposalType
    );
  return {
    kind: "human",
    // An unregistered stored type is DROPPED, not carried: the default has an
    // executor, so the run resumes. Honouring it would file an unapplyable gate.
    ...(known
      ? { proposalType: gate.proposalType as StageGateProposalType }
      : {}),
  };
}

/** The proposal type a given stage's gate files or waits for (default applied). */
export function stageGateProposalType(gate: PlaybookStageGate): string {
  return gate.proposalType ?? DEFAULT_STAGE_GATE_PROPOSAL_TYPE;
}

// ─── Session criteria — the contract a session is graded against ────────────

/**
 * How a criterion is checked, in the order of trust: deterministic evidence
 * first, a capability run second, an AI judge third (never the agent that did
 * the work), a human last — and a human verdict overrides every other.
 */
export const CRITERION_CHECK_KINDS = [
  "evidence",
  "capability",
  "judge",
  "human",
] as const;
export type CriterionCheckKind = (typeof CRITERION_CHECK_KINDS)[number];

/**
 * ONE declared criteria list carries at most this many: a playbook's own, a
 * stage's, or the list a caller declares for a session. The doors refuse more.
 */
export const MAX_SESSION_CRITERIA = 12;

/**
 * A SESSION's stored list carries at most this many: its playbook's criteria
 * plus its own, so a playbook's built-in criteria never use up the room a
 * session has for its own (findings ff3e5706, 466ea662: "Ship a change" brings
 * 12, which left a lane none). The doors refuse a list past it, in words, and
 * a merge past it is refused rather than cut (`criteriaOverflow`).
 */
export const MAX_STORED_SESSION_CRITERIA = 2 * MAX_SESSION_CRITERIA;

/**
 * Why a session's merged criteria list cannot be stored, or null when it
 * fits {@link MAX_STORED_SESSION_CRITERIA}. The merges (`mergeCriteria` at a
 * start, a follow, an approved start) check it and refuse in these words: a
 * list cut by a reader would drop the playbook's LAST criteria (its merge,
 * deploy and dogfood checks) without anyone seeing it.
 */
export function criteriaOverflow(
  own: readonly SessionCriterion[],
  fromPlaybook: readonly SessionCriterion[]
): string | null {
  const total = mergeCriteria(own, fromPlaybook).length;
  if (total <= MAX_STORED_SESSION_CRITERIA) return null;
  return `A session carries at most ${MAX_STORED_SESSION_CRITERIA} criteria: its playbook brings ${fromPlaybook.length} and it declares ${own.length} of its own, ${total} in all once shared keys count once. Drop ${total - MAX_STORED_SESSION_CRITERIA}; nothing was changed.`;
}

/**
 * WHAT KIND of check a criterion is, in people's words (work model R5) — a
 * MEANING layer over {@link CRITERION_CHECK_KINDS}, never a second evaluator:
 * a `measured` criterion is still checked by evidence or a capability, a
 * `certified` one is still a person's grade with the certificate attached.
 * Optional: absent, a reader derives the meaning from `check.kind`.
 *
 * The words and the mapping to the stored evaluator kinds are defined ONCE in
 * `@synap-core/types/units` (`CRITERION_CHECK_MEANINGS`,
 * `CHECK_MEANING_EVALUATORS`). This package is dependency-free, so it mirrors
 * the keys; `api/src/__tripwires__/criterion-meaning-parity.test.ts` pins the
 * two lists equal.
 */
export const CRITERION_CHECK_MEANINGS = [
  "measured",
  "judged",
  "handed_over",
  "learning",
  "decided_outside",
  "certified",
] as const;
export type CriterionCheckMeaning = (typeof CRITERION_CHECK_MEANINGS)[number];

/**
 * What a criterion is ABOUT (work model R7): the RESULT (the default) or the
 * METHOD — an investigation's criteria are about how it was done ("three
 * sources compared"), never the hoped-for answer. Mirrored from
 * `@synap-core/types/units` (`CRITERION_ABOUT`), pinned by the same tripwire.
 */
export const CRITERION_ABOUT = ["result", "method"] as const;
export type CriterionAbout = (typeof CRITERION_ABOUT)[number];

/**
 * One BINARY, observable acceptance criterion ("Typecheck passes with 0
 * errors"). Stored on `playbooks.criteria`, `PlaybookStage.criteria` and
 * `focus_sessions.criteria`; graded by rows in `session_evaluations`.
 */
export interface SessionCriterion {
  /** Stable slug, unique within the session. */
  key: string;
  statement: string;
  /** Absent = true. */
  required?: boolean;
  check: {
    kind: CriterionCheckKind;
    /** kind=capability: the capability verb run via executeCapability. */
    capability?: string;
    /** kind=evidence: the key the agent posts evidence under (e.g. "typecheck"). */
    evidenceKey?: string;
    /** kind=judge: what the judge should look at. */
    hint?: string;
    /**
     * kind=capability: the arguments the verb runs with, beside the ones the
     * evaluator always passes (`sessionId`, `criterionKey`, `outcome`). A
     * measure is `{ op, params, threshold, comparator }` for `measure.check`.
     */
    params?: Record<string, unknown>;
  };
  /** Set when copied from a stage. */
  stageKey?: string;
  /**
   * R5 — what kind of check this is, in people's words. Absent ⇒ derived
   * from `check.kind` (`criterionMeaning`, `@synap-core/types/units`).
   */
  checkKind?: CriterionCheckMeaning;
  /** R7 — about the result (absent = result) or the method. */
  about?: CriterionAbout;
  /** The key of the session output this criterion checks (absent = none named). */
  outputKey?: string;
  /**
   * Copied from this GOAL (its id; the start named the key). It counts for
   * that goal only: a session moved to another one still carries it, and the
   * other goal does not read it. Not the playbook's: its scorecard leaves it
   * out, and a playbook criterion under the same key wins (`mergeCriteria`).
   */
  fromGoal?: string;
}

function optionalString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

/**
 * Read a criteria list out of an untyped jsonb bag. TOLERANT, like
 * `resolveStageGate`: a malformed entry (no key, no statement, an unknown check
 * kind, a duplicate key) is DROPPED, never thrown on — a stored bag written by
 * a newer pod or by hand must not break every reader. Capped at
 * `MAX_STORED_SESSION_CRITERIA`, the largest list a door stores (the doors
 * refuse more; the reader truncates).
 */
export function readCriteria(raw: unknown): SessionCriterion[] {
  return readCriteriaUpTo(raw, MAX_STORED_SESSION_CRITERIA);
}

function readCriteriaUpTo(raw: unknown, cap: number): SessionCriterion[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionCriterion[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= cap) break;
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const key = optionalString(e.key);
    const statement = optionalString(e.statement);
    const check = e.check as Record<string, unknown> | null | undefined;
    const kind = check && typeof check === "object" ? check.kind : undefined;
    if (!key || !statement || seen.has(key)) continue;
    if (!(CRITERION_CHECK_KINDS as readonly unknown[]).includes(kind)) continue;
    const capability = optionalString(check!.capability);
    const evidenceKey = optionalString(check!.evidenceKey);
    const hint = optionalString(check!.hint);
    // A plain object only (a measure's arguments); anything else is dropped,
    // the criterion is kept.
    const params =
      check!.params &&
      typeof check!.params === "object" &&
      !Array.isArray(check!.params)
        ? (check!.params as Record<string, unknown>)
        : undefined;
    const stageKey = optionalString(e.stageKey);
    const outputKey = optionalString(e.outputKey);
    // Closed sets: an unknown meaning or `about` is dropped (the criterion is
    // kept) — the reader stays tolerant, the write doors are strict.
    const checkKind = (CRITERION_CHECK_MEANINGS as readonly unknown[]).includes(
      e.checkKind
    )
      ? (e.checkKind as CriterionCheckMeaning)
      : undefined;
    const about = (CRITERION_ABOUT as readonly unknown[]).includes(e.about)
      ? (e.about as CriterionAbout)
      : undefined;
    seen.add(key);
    out.push({
      key,
      statement,
      ...(typeof e.required === "boolean" ? { required: e.required } : {}),
      check: {
        kind: kind as CriterionCheckKind,
        ...(capability ? { capability } : {}),
        ...(evidenceKey ? { evidenceKey } : {}),
        ...(hint ? { hint } : {}),
        ...(params ? { params } : {}),
      },
      ...(stageKey ? { stageKey } : {}),
      ...(checkKind ? { checkKind } : {}),
      ...(about ? { about } : {}),
      ...(outputKey ? { outputKey } : {}),
      ...(typeof e.fromGoal === "string" && e.fromGoal
        ? { fromGoal: e.fromGoal }
        : {}),
    });
  }
  return out;
}

/**
 * The criteria a session instantiated from `playbook` starts with: the
 * playbook-level list, then every stage's with `stageKey` stamped. A key that
 * repeats is kept once (first wins) — keys are unique within a session.
 * Never cut: a playbook whose stages carry more than a session can store is
 * refused by the merge that would store it (`criteriaOverflow`), not trimmed.
 */
export function collectPlaybookCriteria(playbook: {
  criteria?: unknown;
  stages?: unknown;
}): SessionCriterion[] {
  const stamped: unknown[] = [
    ...(Array.isArray(playbook.criteria) ? playbook.criteria : []),
  ];
  if (Array.isArray(playbook.stages)) {
    for (const stage of playbook.stages) {
      const stageKey = optionalString((stage as { key?: unknown } | null)?.key);
      const list = (stage as { criteria?: unknown } | null)?.criteria;
      if (!stageKey || !Array.isArray(list)) continue;
      for (const c of list) {
        if (c && typeof c === "object") stamped.push({ ...c, stageKey });
      }
    }
  }
  // A playbook's criterion is its own, never a goal's copy.
  return readCriteriaUpTo(stamped, Number.POSITIVE_INFINITY).map(
    ({ fromGoal: _goal, ...c }) => c
  );
}

/** A stage carries at most this many lessons; the reader truncates. */
export const MAX_STAGE_LESSONS = 5;
/** Longest single lesson, in characters. */
export const STAGE_LESSON_MAX_CHARS = 200;

/**
 * Read a stage's lessons out of an untyped jsonb bag. TOLERANT, like
 * `readCriteria`: a non-string, a blank line or a duplicate (case-insensitive)
 * is dropped; an over-long line is cut at `STAGE_LESSON_MAX_CHARS`; the list is
 * capped at `MAX_STAGE_LESSONS`. Takes the stage (or anything shaped like one)
 * so a legacy stage with no `lessons` reads as `[]`.
 */
export function readStageLessons(stage: unknown): string[] {
  return readLessonLines(
    (stage as { lessons?: unknown } | null | undefined)?.lessons
  );
}

/**
 * The PLAYBOOK-level lessons (`playbooks.metadata.lessons`):
 * what earlier runs taught when no stage can hold it (a playbook with no
 * stages, or a criterion of the whole playbook). Same bound and the same
 * whole-list revision as a stage's.
 */
export function readPlaybookLessons(metadata: unknown): string[] {
  return readLessonLines(
    (metadata as { lessons?: unknown } | null | undefined)?.lessons
  );
}

/** One tool or skill the successful runs of a playbook used. */
export interface WhatWorkedPart {
  kind: "tool" | "skill";
  name: string;
  /** How many of the successful runs used it. */
  runs: number;
}

/**
 * What the successful runs of a playbook used (`playbooks.metadata.whatWorked`,
 * distilled by the lessons scanner from the runs' recorded
 * `session --used--> tool|skill` edges and approved by a person.
 */
export interface WhatWorked {
  /** The successful runs it was read from. */
  runs: number;
  parts: WhatWorkedPart[];
}

/** At most this many parts are kept. */
export const MAX_WHAT_WORKED_PARTS = 8;

/** Tolerant read of `metadata.whatWorked`; `null` when absent or empty. */
export function readWhatWorked(metadata: unknown): WhatWorked | null {
  const raw = (metadata as { whatWorked?: unknown } | null | undefined)
    ?.whatWorked as { runs?: unknown; parts?: unknown } | undefined;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.parts)) return null;
  const runs = typeof raw.runs === "number" && raw.runs > 0 ? raw.runs : 0;
  const parts: WhatWorkedPart[] = [];
  for (const p of raw.parts) {
    if (parts.length >= MAX_WHAT_WORKED_PARTS) break;
    const part = p as Partial<WhatWorkedPart> | null;
    if (
      (part?.kind === "tool" || part?.kind === "skill") &&
      typeof part.name === "string" &&
      part.name.trim() &&
      typeof part.runs === "number" &&
      part.runs > 0
    ) {
      parts.push({
        kind: part.kind,
        name: part.name.trim().slice(0, STAGE_LESSON_MAX_CHARS),
        runs: part.runs,
      });
    }
  }
  return runs > 0 && parts.length > 0 ? { runs, parts } : null;
}

function readLessonLines(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= MAX_STAGE_LESSONS) break;
    if (typeof entry !== "string") continue;
    const line = entry
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, STAGE_LESSON_MAX_CHARS)
      .trim();
    const key = line.toLowerCase();
    if (!line || seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out;
}

/**
 * A session's criteria when a template joins the caller's own: the caller's
 * first, then the template's under keys not already taken (keys are unique
 * within a session; the caller's wording wins). The ONE merge rule — the direct
 * create and the approved-proposal create both use it. One exception: a copy
 * of the GOAL's criterion (`fromGoal`) yields to the template's own, so naming
 * a goal key never loosens the playbook's check. A pass then counts for the
 * goal by itself only when the two checks are the same.
 */
export function mergeCriteria(
  own: readonly SessionCriterion[],
  fromTemplate: readonly SessionCriterion[]
): SessionCriterion[] {
  const templateKeys = new Set(fromTemplate.map((c) => c.key));
  const kept = own.filter((c) => !(c.fromGoal && templateKeys.has(c.key)));
  const keys = new Set(kept.map((c) => c.key));
  return [...kept, ...fromTemplate.filter((c) => !keys.has(c.key))];
}

/** A criterion's `required` flag with its default applied. */
export function isCriterionRequired(
  c: Pick<SessionCriterion, "required">
): boolean {
  return c.required !== false;
}

/**
 * The closed rollup category set as a VALUE — the door's zod enum and the
 * resolver below both read it, so the six live in exactly one place.
 */
export const PLAYBOOK_STAGE_CATEGORIES: readonly PlaybookStageCategory[] = [
  "backlog",
  "planned",
  "started",
  "paused",
  "completed",
  "canceled",
];

/**
 * The category for a stage that declares none — i.e. every stage stored before
 * the category existed. `"started"` is the honest reading: the stage exists and
 * a subject sitting in it is under way; it is neither a backlog bucket nor a
 * terminal state, and guessing either would be a claim the data does not
 * support. Exported only so a caller can NAME the default; never re-implement
 * the fallback — call `resolveStageCategory`.
 */
export const DEFAULT_PLAYBOOK_STAGE_CATEGORY: PlaybookStageCategory = "started";

/**
 * Resolve a possibly-legacy stage's rollup category. THE SINGLE SOURCE OF TRUTH
 * — this must remain the ONLY place a category is defaulted.
 *
 * Why that matters: Jira derives its status categories in more than one place
 * (its Scrum boards and its Plans product), and the two now report the same
 * status inconsistently. A second defaulting site is how a rollup silently
 * starts disagreeing with itself, with no way to notice from either side.
 *
 * Takes `unknown` on purpose: callers read a jsonb bag, and a stage stored
 * before the category existed must RESOLVE, not throw. Pure — no zod, so this
 * stays in the dependency-free contract package next to the type it reads.
 */
export function resolveStageCategory(stage: unknown): PlaybookStageCategory {
  const raw = (stage as { category?: unknown } | null | undefined)?.category;
  return typeof raw === "string" &&
    (PLAYBOOK_STAGE_CATEGORIES as readonly string[]).includes(raw)
    ? (raw as PlaybookStageCategory)
    : DEFAULT_PLAYBOOK_STAGE_CATEGORY;
}

/**
 * RETIRED: a schedule is a `schedule` activator ({@link PlaybookActivator}).
 * Still accepted as input; the write door folds it into one and never stores it.
 */
export interface PlaybookSchedule {
  /** 5-field cron expression (e.g. "0 9 * * MON"). */
  cron: string;
  enabled: boolean;
  /** Absent ⇒ `"run"`; folded into the activator's `mode`. */
  mode?: PlaybookScheduleMode;
  /** Folded into the activator's `handToAgentId` (run mode only). */
  handToAgentId?: string;
}

/** @see PlaybookSchedule.mode */
export type PlaybookScheduleMode = "run" | "appointment";

/**
 * The closed mode set as a VALUE — the write door's zod enum
 * (`packages/api/src/schemas/playbook-schedule.ts`) is derived from this, so the
 * door can never accept a mode the type does not declare.
 */
export const PLAYBOOK_SCHEDULE_MODES = [
  "run",
  "appointment",
] as const satisfies readonly PlaybookScheduleMode[];

// Coverage floor: a mode added to the union but not to the list above makes
// this `never`, and the BUILD stops. (`satisfies` alone only catches the
// reverse — a list entry the union does not declare.)
const _scheduleModesExhaustive: Exclude<
  PlaybookScheduleMode,
  (typeof PLAYBOOK_SCHEDULE_MODES)[number]
> extends never
  ? true
  : never = true;
void _scheduleModesExhaustive;

/**
 * The stored `schedule.mode` → the `playbook_run` flow-node's `mode` field, which
 * is what the automation executor actually branches on. ONE place reads the
 * unknown-valued JSONB and decides, so the flow builder and any future reader
 * cannot disagree about what an absent / misspelled mode means (it means "run").
 */
export function normalizePlaybookScheduleMode(
  value: unknown
): PlaybookScheduleMode {
  return value === "appointment" ? "appointment" : "run";
}

// ── Links — the config/runtime graph (mirrors the schema unions) ─────────────
export type LinkEndpointType =
  | "playbook"
  | "tool"
  | "skill"
  | "command"
  | "session"
  | "source"
  | "entity"
  | "channel"
  | "participant"
  | "automation"
  // A project entity (profileSlug='project'). Sessions may target a project
  // (project-centric-scope Phase 4): `session --targets--> project`.
  | "project"
  // A vault secret — TARGET of a `provides_credential` edge (dynamic tool auth).
  | "secret"
  // A capability CONTAINER (`capabilities` table). Parts attach as members:
  // `tool|skill|command --member_of--> capability`.
  | "capability"
  // An AI agent (the `agents` REGISTRY row). A graph citizen so "what is this
  // agent using / assigned to" resolves: capability grants (vault_grants), the
  // channels it is assigned to / a member of, and the automations it created.
  | "agent"
  // A workspace (lens). `workspace --feeds--> workspace` = provider→consumer
  // lens propagation; `workspace --requires--> workspace` = install dependency.
  | "workspace"
  // A `documents` row — the raw capture. `document --produced--> entity`,
  // system-written by `stampMaterialized` only.
  | "document"
  // A `project_tracks` row — a method running inside a project.
  | "track"
  // A `profiles` row (a kind or role) — target of `assigned_to`.
  | "profile"
  // A `views` row and a `cell_instances` row: the surface end of `attaches`.
  | "view"
  | "cell_instance";

// `governance_rule` was removed here in lock-step with the @synap/database
// union — it had no producer and no reader. See the note in
// `@synap/database/schema/links.ts` before re-adding; it must land WITH its
// producer, and `links-endpoint-type-ssot.test.ts` discovers this mirror by
// scanning source, so the two cannot drift apart.

export type LinkType =
  | "grants"
  | "requires"
  | "instantiated_from"
  | "used"
  | "targets"
  | "produced"
  | "member_of"
  | "feeds"
  | "promoted_to"
  | "provided_by"
  // knowledge↔config bridge edges (entity DATA pointing at config objects)
  | "about"
  | "documents"
  | "concerns"
  // automation → playbook (the activator relationship; mirrors links.ts schema)
  | "activates"
  // principal|entity --provides_credential--> secret (dynamic tool auth).
  // Present in the links.ts schema union since it shipped; this copy had
  // silently drifted without it — see the coherence tripwire below.
  | "provides_credential"
  // session --spawned_from--> session. Work lineage: forked from, never
  // "branched from", and with no "merged_into" twin — nothing merges work.
  | "spawned_from"
  // X --blocked_by--> Y. THE dependency edge between units of work, across
  // kinds (session · entity · track): X cannot proceed until Y DELIVERS (a Y
  // that ended without delivering stays a blocker, marked dropped).
  // Blocked-ness is DERIVED from the edges whose target has not delivered — there
  // is no stored `blocked` status, deliberately (`@synap-core/types/connections`
  // `deriveOpenBlockers`; producer `services/links/dependency-links.ts`).
  | "blocked_by"
  // A --replaces--> B. "This step replaces that one": B failed or was dropped
  // and A is the attempt instead. A dependent of B now waits on A.
  | "replaces"
  // project --uses--> workspace. INDEX of which domains an engagement runs
  // through. NOT an ACL — project members do not gain workspace membership
  // from this edge. Distinct from live `used` (session --used--> tool).
  | "uses"
  // participant(agentUserId) --dispatched_via--> tool. The external agent's
  // BINDING (tools.config.agentBinding). Human-written only (agentUsers.setBinding).
  | "dispatched_via"
  // participant(agent) --assigned_to--> playbook|profile|project|workspace.
  | "assigned_to"
  // session|track --serves--> track: the work is done FOR that goal (a
  // sub-goal serves its parent). NOT a dependency; goal rollups follow it.
  | "serves"
  // track --advances--> workspace: the goal moves that space of its project
  // forward (a "pillar"; `metadata.primary` on at most one per goal).
  | "advances"
  // session --orchestrated_by--> session: coordinated by that orchestrator
  // (not lineage, not a dependency; the wait is the child's hold).
  | "orchestrated_by"
  // capability(add-on) --extends--> capability(base): written by the
  // capability applier only (founder decision D6).
  | "extends"
  // <anchor> --attaches--> view|document|cell_instance: an ATTACHED surface.
  // Written by the surfaces door only.
  | "attaches";

/** A request to create a link edge (id/createdAt assigned by the store). */
export interface LinkInput {
  workspaceId: string | null;
  fromType: LinkEndpointType;
  fromId: string;
  toType: LinkEndpointType;
  toId: string;
  linkType: LinkType;
  metadata?: Record<string, unknown>;
}

// ── Run — one execution of a Playbook ────────────────────────────────────────
export interface RunContext {
  workspaceId: string;
  userId: string;
  /**
   * The playbook this run executes. Optional — set by `runPlaybook`'s single
   * constructor; lets an executor load the playbook's Layer-2 "context skill"
   * (the AI-generated HOW-to-run-this-playbook instruction) and inject it.
   */
  playbookId?: string;
  /** The instantiated session this run drives. */
  sessionId: string;
  /** The channel room for the run. */
  channelId?: string | null;
  /** Resolved goal (goalTemplate + params). */
  goal: string;
  /** The current input item when driven by an InputStrategy. */
  input?: unknown;
  /** Granted capabilities for this run. */
  capabilities: CapabilityRef[];
  /** The bound subject entity id — any entity profile; propagates so every step auto-scopes to it. */
  subjectId?: string;
  /** Resolved subject display name (so the executor can tell the agent WHAT it works on). */
  subjectName?: string;
  /** Resolved subject profile slug (entity type), e.g. "person", "deal". */
  subjectProfile?: string;
  /** The playbook's declared stages (empty/absent ⇒ progress-only run). */
  stages?: PlaybookStage[];
  /** The active stage key (mirrors focus_sessions.currentStage); null when stageless. */
  currentStage?: string | null;
  /**
   * AGENT SELECTOR — which agent should answer this run's kickoff, as the
   * `agents.slug` (the same string the IS calls `agentType`; see chat-stream.ts,
   * which resolves a channel's assigned agent to its slug for exactly this).
   *
   * OPTIONAL and purely additive: absent ⇒ the dispatcher's own default
   * (`triggerAutoRespond` → "meta", the orchestrator), i.e. the pre-existing
   * behaviour of every playbook that names no agent. Set ⇒ the executor MUST
   * resolve it against the `agents` catalog and FAIL the run when it is unknown;
   * a silent fall back to "meta" would tell the user a specialist ran when the
   * orchestrator did.
   */
  agentType?: string | null;
}

export interface RunResult {
  /**
   * Terminal: completed | failed | proposed. Non-terminal, the work finishes
   * ASYNCHRONOUSLY and the run is closed via capture-back:
   *   `queued`  — handed over, its holder has not taken it yet (the is-agent
   *               posted the kickoff and enqueued the IS turn; a pull
   *               hand-off waits for the agent). The holder's claim makes it
   *               `running`;
   *   `running` — the executor SAW the holder take it (the external agent's
   *               provider started a task): this is the claim.
   */
  status: "queued" | "running" | "completed" | "failed" | "proposed";
  summary?: string;
  /** Ids of artifacts/entities produced (used to write `produced` links). */
  producedIds?: string[];
  error?: string;
  /**
   * The EXTERNAL agent reference when the external-agent executor handed the
   * run to an agent binding — persisted by the runner on
   * `playbook_runs.external_agent` (structural mirror of the database's
   * `PlaybookRunExternalAgent`; this package stays dependency-free).
   */
  externalAgent?: RunExternalAgentRef;
}

/** See `RunResult.externalAgent`. */
export interface RunExternalAgentRef {
  agentUserId: string;
  toolId: string;
  provider: string;
  externalId: string | null;
  url: string | null;
  status:
    | "running"
    | "needs_input"
    | "done"
    | "failed"
    | "cancelled"
    | "pending_start";
  /** `pending_start` only: the proposal the start waits on. */
  proposalId?: string;
  startedAt: string;
}

/**
 * The agnostic hands. A Playbook names an `ExecutorRef`; the runner resolves it
 * to an Executor and dispatches. Implementations: IS-native, external-agent
 * (BYOA), hybrid. (Implemented in Phase 3.)
 */
export interface Executor {
  ref: ExecutorRef;
  run(ctx: RunContext): Promise<RunResult>;
}

// ── Capability — the unified read-model over the 4 source systems ────────────
/**
 * The normalized shape the Phase-1 adapters produce from builtin IS tools,
 * code/instruction skills, intelligence_commands, and source providers — so a
 * Playbook can grant capabilities uniformly and the AI can discover them.
 */
/** The full read-model kind set: grantables + the discoverable source systems. */
export type CapabilityKind =
  | GrantableKind
  | "source-provider"
  | "builtin-tool"
  /** A `skills` row with `kind='instruction'` — teaching prose, not an executable
   *  capability. Kept OUT of the "skill" (runnable) bucket so flat-list consumers
   *  don't have to special-case it to avoid offering it as an action. */
  | "teaching-doc";

export interface Capability {
  kind: CapabilityKind;
  id: string;
  name: string;
  description?: string | null;
  inputSchema: Record<string, unknown>;
  credentials?: CredentialRequirement[];
  executor: ExecutorRef;
  /** Whether AI use is auto-approved or routed through a proposal. "none" = not
   *  executable (e.g. a `teaching-doc` — governance doesn't apply to reading prose). */
  governance: "auto" | "propose" | "none";
  /**
   * The connection's structured verb catalog WITH each verb's resolved
   * grant-state — the capability-matrix axis. Present for tools that carry a
   * `tools.capabilities` catalog; the grant-state is joined from the active
   * `vault_grants` row for the tool (one connection × verb × grant row each).
   * Empty/undefined for capabilities with no verb catalog (skills, commands,
   * verb-less provider tools).
   */
  verbs?: CapabilityVerbState[];
  /**
   * True for a capability that is discoverable but NOT invokable through the
   * capability-execution door (e.g. an IS-native tool with no run_capability
   * bridge yet). Consumers building a "runnable" projection must exclude these.
   */
  catalogOnly?: boolean;
  /**
   * For a provider-backed capability (a Nango `source-provider` tool): whether an
   * external connection is required and whether one is currently known for the
   * caller. This exists so an AGENT can tell "connected" from "needs connection"
   * — a distinction the read-model previously omitted, leaving agents to infer it
   * from `governance`, which is an approval fact, not a connection fact.
   *
   * `connected` for a brokered provider is the broker's LIVE list for the
   * person (the same read as the connectors door and dispatch); for a
   * vault-backed one, whether its stored secret exists. `unverified` is set
   * when the broker could not be read: `connected: false` then means "not
   * seen", never "not connected". Absent for capabilities that need no external
   * connection (builtins, skills, commands, verb-less non-provider tools).
   */
  connection?: {
    required: boolean;
    connected: boolean;
    provider: string;
    unverified?: { reason: string; message: string };
  };
}

/**
 * One row of the connection × verb × grant matrix: a Tool's verb annotated with
 * the live grant-state derived from `vault_grants`. The read-model joins each
 * `ToolVerb` (from `tools.capabilities`) with the tool's active grant so a UI /
 * the AI can see, per verb, whether it is granted and at what exec-mode.
 */
export interface CapabilityVerbState extends ToolVerb {
  /** True when an active (non-revoked, non-expired) grant exists for the tool: "may use". */
  granted: boolean;
  /**
   * The effective exec-mode for this verb: `auto` when the approval row for
   * everyone on this verb (or its tool) says auto, else `propose` (decision
   * D2: the row is the only "runs without asking"). What the gate applies to
   * an agent with no row of its own.
   */
  effectiveExecMode: ExecMode;
  /**
   * Honest, derivable parameter requirements for this verb — builtin verbs from
   * their Zod validator (`BUILTIN_VERB_PARAM_SCHEMAS`), provider verbs from the
   * declarative skill's `providerSpec` template params. Undefined when nothing
   * is derivable (e.g. a verb-less/legacy tool). Distinct from `argsSchema`
   * (a hand-authored JSON-schema-ish doc): this is read off the real contract.
   */
  paramsSchema?: Record<string, { required: boolean; description?: string }>;
}

// ── CapabilityDefinition — a config descriptor that INSTANTIATES a set of ─────
// {vault secrets · tools · skills}, the capability-layer counterpart to a
// workspace PackageDefinition (which instantiates {profiles · views}).
//
// The applier (`createCapabilityFromDefinition`) interpolates `{{paramName}}`
// placeholders in every string field, then creates the vault secrets, tools,
// and skills THROUGH the existing governed router callers — never raw inserts.
// A tool's `credentialRef` may point at a template-LOCAL vault `ref`; the
// applier remaps it to the real `vault://<id>` returned when the secret is
// created. These contracts are pure shapes — NO I/O, NO zod — mirroring the
// rest of this package; the Hub-REST door + service own validation.

/**
 * How a PERSON gets a param's value (a key, a token): the numbered steps and
 * the page they start on. Read by the install proposal's setup row (finding
 * 91a3bfd3), never by the applier. Same bounds as an `act` ask (at most 7
 * steps of at most 200 characters; an https `url`), validated by the Hub
 * door's `ParamObtainSchema` (`services/capabilities/param-obtain.ts`).
 */
export interface CapabilityParamObtain {
  /** Where the steps start, e.g. the provider's API keys page. https only. */
  url?: string;
  /** What to do there, in order. 1 to 7 steps. */
  steps: string[];
}

/** A declared parameter the applier fills from the `params` map. */
export interface CapabilityParamSpec {
  name: string;
  label?: string;
  type?: PlaybookParamType;
  required?: boolean;
  default?: unknown;
  description?: string;
  /** How the person gets this value. See {@link CapabilityParamObtain}. */
  obtain?: CapabilityParamObtain;
}

/**
 * A vault secret the definition creates. `value` is the (templated) plaintext —
 * typically `"{{apiKey}}"` so the real secret comes from a param, never the JSON.
 * `ref` is a template-LOCAL handle a ToolDef.credentialRef can reference; the
 * applier substitutes it with the real `vault://<id>` after creation.
 */
export interface CapabilityVaultDef {
  /** Template-local handle (e.g. "apiKeySecret"); referenced by tool credentialRef. */
  ref: string;
  /** Display name of the stored secret. */
  name: string;
  /** Secret value — usually a `{{param}}` placeholder. */
  value: string;
  /**
   * A SHARED pod key rather than one user's secret — honoured only on a
   * pod-wide install (sets `secrets.is_pod_wide`). Mirrors `VaultDefSchema.podWide`.
   */
  podWide?: boolean;
  /**
   * Vault secret type — mirrors the `secret_type` pg enum (underscore form, kept
   * in lock-step with @synap/database). Defaults to "api_key" in the applier.
   */
  type?:
    | "password"
    | "api_key"
    | "credential"
    | "note"
    | "card"
    | "identity"
    | "ssh_key"
    | "certificate"
    | "env_variable"
    | "database"
    | "oauth";
  /** Provider/service id for grouping (e.g. "stripe"). */
  service?: string;
  description?: string;
}

/** A tool the definition creates — mirrors the tools.create body (string fields templated). */
export interface CapabilityToolDef {
  name: string;
  kind: ToolKind;
  description?: string;
  inputSchema?: Record<string, unknown>;
  /**
   * Opaque credential ref. May be a real `vault://`/`nango://` ref OR a
   * template-local vault `ref` (resolved to the created `vault://<id>`).
   */
  credentialRef?: string;
  /**
   * Whose credential the tool runs with; omitted = "static". Mirrors
   * `TOOL_AUTH_BINDINGS` (@synap-core/types/capability-manifest), which this
   * package does not depend on: the applier hands it to `tools.create`, whose
   * input is that enum, so a value missing there does not compile.
   */
  authBinding?: "static" | "fixed" | "per_user" | "per_agent" | "per_entity";
  /** What the login will be allowed to do (display only). */
  scopes?: string[];
  /**
   * Several ways to connect this tool (design 26e884d9): each carries its own
   * credential instead of the tool-level `credentialRef` / `authBinding` /
   * `scopes`. The rule is `capabilityAuthProblems` and the normalised read is
   * `toolAuthMethods` (@synap-core/types/capability-manifest); the installer
   * writes one tool row per method, tied to the tool's own (anchor) row.
   */
  methods?: CapabilityToolMethodDef[];
  /** Method keys, most preferred first (absent: declaration order). */
  preference?: string[];
  /** A tool is never a one-shot playbook: `generate` is a playbook executor only. */
  executor?: Exclude<ExecutorRef, "generate">;
  config?: Record<string, unknown>;
  /** Descriptive behavioral config stored in tool.metadata (does NOT reset approval). */
  metadata?: Record<string, unknown>;
}

/**
 * One way to connect a tool (`CapabilityToolDef.methods[]`). Mirrors
 * `ToolAuthMethodSource` (@synap-core/types/capability-manifest), which this
 * package does not depend on; the installer reads it through `toolAuthMethods`.
 */
export interface CapabilityToolMethodDef {
  /** What a verb's `methods` and the tool's `preference` name it by. */
  key: string;
  /** What the connect screen calls it ("Synap's GitHub App"). */
  label: string;
  /** A `<scheme>://` ref or a template-local `vault[].ref`, like a tool's. */
  credentialRef: string;
  authBinding?: "static" | "fixed" | "per_user" | "per_agent" | "per_entity";
  scopes?: string[];
  /** Who its calls act as. */
  acts: "bot" | "person";
  /** What it adds beyond the verbs (e.g. `["events"]`). */
  gives?: string[];
  /** Only a pod admin connects it. */
  podWide?: boolean;
  /** Laid over the tool's `config` on the method's row. */
  config?: Record<string, unknown>;
}

/**
 * Declarative spec for a `kind:'declarative'` capability verb — a deterministic
 * provider HTTP call the POD executes IN-PROCESS via `triggerProviderAction`
 * (Tier-1: no Intelligence Service, no sandbox isolate). The canonical copy of
 * this contract; `@synap/database`'s `ProviderVerbSpec` mirrors it (re-declared
 * there to keep the schema package dependency-free).
 *
 * `{{param}}` tokens in `pathTemplate`/`query`/`body` are filled from the
 * (param-mapped) call parameters. `default:"@now"` ⇒ current ISO timestamp.
 * Dot-paths in `responseShape` index into the response body.
 */
export interface ProviderVerbSpec {
  /** Tool NAME — passed verbatim to `triggerProviderAction.provider`. */
  tool: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path with `{{param}}` interpolation. */
  pathTemplate: string;
  /** Query params; values may be `{{param}}`; arrays → repeated query keys. */
  query?: Record<string, string | string[]>;
  body?: Record<string, unknown>;
  baseUrlOverride?: string;
  /** Static custom request headers (e.g. Cal.com's `cal-api-version`). Auth wins. */
  headers?: Record<string, string>;
  /**
   * The name of ONE call parameter whose object value is passed through whole:
   * merged over `body` for a POST/PUT/PATCH, and form-encoded into the query
   * string (bracket nesting) for a GET/HEAD/DELETE. For a generic verb whose
   * fields are the provider's own (e.g. Stripe's `stripe_api_write`), where
   * `body`'s fixed keys cannot name them. A JSON-object string is accepted; any
   * other value is refused before the call.
   */
  bodyFrom?: string;
  /**
   * Transport for the provider call. Absent ⇒ `"rest"` (byte-identical to the
   * prior behavior). `"graphql"` POSTs a `{ query, variables }` body to
   * `pathTemplate` (usually `""` or `"/graphql"`) — see `graphql`.
   */
  transport?: "rest" | "graphql";
  /**
   * GraphQL request — only when `transport:"graphql"`. `query` takes `{{param}}`
   * interpolation (like `pathTemplate`); `variables` is deep-interpolated (like
   * `body`). `operation` classifies the call for GOVERNANCE — `"query"`=READ,
   * `"mutation"`=WRITE (default `"mutation"`, fail-closed). `dataPath` is the
   * dot-path unwrapped from the response body before `responseShape` runs
   * (default `"data"`); a non-empty `errors[]` on a 200 body is surfaced as an
   * error, NEVER swallowed as success.
   */
  graphql?: {
    /**
     * The GraphQL document. Keep it STATIC — put every runtime/user/agent-supplied
     * value in `variables` (bound as GraphQL variables), NEVER interpolate a param
     * into this query text: `{{param}}` substitution here is GraphQL-injection surface.
     */
    query: string;
    variables?: Record<string, unknown>;
    operation?: "query" | "mutation";
    dataPath?: string;
  };
  paramMapping?: Record<
    string,
    {
      required?: boolean;
      default?: unknown;
      clampMin?: number;
      clampMax?: number;
      /**
       * How the value enters `pathTemplate`. `"uri"`: one segment, fully
       * percent-encoded (an id). `"path"`: a relative path of several
       * segments, each encoded, an empty / "." / ".." segment refused (a
       * generic verb's resource path stays under the template's prefix).
       */
      encode?: "uri" | "path";
    }
  >;
  responseShape?: {
    /** Dot-path to the collection array in the response body. */
    collectionPath?: string;
    /** Output key for the mapped collection (default "results"). */
    collectionAs?: string;
    /** outField → dot-path within each collection element. */
    item?: Record<string, string>;
    /** outField → dot-path on the root body (value may be `{{param}}` or `@count`). */
    scalar?: Record<string, string>;
    /** outField → header-name (case-insensitive) — extracts `payload.headers:[{name,value}]`. */
    headers?: Record<string, string>;
  };
  expand?: {
    /** Dot-path (in the shaped list result) to the array of items to expand. */
    forEachIdFrom: string;
    /** Per-id detail call (its own responseShape merged into each list item). */
    detail: Omit<ProviderVerbSpec, "tool" | "expand">;
    /** Bounded parallelism for the detail fan-out (default 5). */
    concurrency?: number;
    merge: "detail-into-list-item";
  };
}

/** A skill the definition creates — mirrors the skills.create body. */
export interface CapabilitySkillDef {
  name: string;
  /**
   * instruction — prompt text · code — JS run in the IS isolate (Tier-2) ·
   * declarative — provider-verb spec run in-process on the pod (Tier-1) ·
   * builtin — first-party op run in-process via a governed handler (Tier-0).
   */
  kind?: "instruction" | "code" | "declarative" | "builtin";
  scope?: "pod" | "user" | "workspace";
  agentTypes?: string[];
  description?: string;
  /**
   * Executable source (kind="code") or instruction text (kind="instruction").
   * Optional — a `kind:'declarative'` skill carries `providerSpec` instead, and
   * a `kind:'builtin'` skill carries neither (its name resolves to a handler).
   */
  code?: string;
  /** Declarative provider-verb spec (kind="declarative"). */
  providerSpec?: ProviderVerbSpec;
  parameters?: Record<string, unknown>;
  /** Functional tag (e.g. "enrichment") — persisted to `skills.category` by the
   *  applier and surfaced on the catalog verb, so a surface can find verbs by
   *  CONFIGURATION instead of hardcoding verb ids. */
  category?: string;
  /**
   * Definition metadata. MOSTLY read-only — `metadata.verbType` is the catalog's
   * type override (so an available template's verb renders the same `type`
   * before and after install) and is NOT persisted.
   *
   * ONE key is persisted onto the `skills` row, because it is the one the
   * runtime enforces:
   *
   *   `allowedHosts: string[]` — the sandbox egress allowlist. `host.fetch`
   *   inside a skill is DEFAULT-DENY: `run-skill-in-sandbox.ts` reads
   *   `skill.metadata?.allowedHosts ?? []` and refuses any hostname not on it
   *   (`domain_not_approved`), after an SSRF check, with redirects rejected. So
   *   a package that omits it publishes a skill that cannot reach ANY host —
   *   including its own vendor's API. Declare the hostnames the skill calls.
   *
   * The list is disclosed to the approver before install (it is rendered on the
   * install/proposal card), and CHANGING it on an already-approved skill demotes
   * that skill back to unapproved on BOTH write doors (`allowedHostsChanged`) —
   * an approved skill's egress can never be widened without re-earning approval.
   * Omitting the key on a re-apply leaves an existing list untouched; it does not
   * revoke one.
   *
   * A second key is persisted for a box skill: `box`, its declaration
   * (`{ language, entrypoint?, packages, hosts, limits }`), stored normalised.
   * Changing it on an approved skill demotes it, like `allowedHosts`.
   */
  metadata?: Record<string, unknown>;
  /**
   * `box` = a script run on the person's computer in a box. It needs
   * `kind: "code"` and `metadata.box` (language, exact package pins, hosts,
   * limits), which the applier parses with the same rule as the skill doors.
   */
  executionMode?: "sync" | "async" | "box";
  timeoutSeconds?: number;
  /**
   * Names of `tools[]` in THIS definition the skill requires. The applier maps
   * each name to the created tool's id and writes `skill → requires → tool` links.
   */
  requires?: string[];
  /**
   * The method keys of its tool that can serve this verb (absent: every
   * method). Read by the dispatcher's method pick; checked by
   * `capabilityAuthProblems`.
   */
  methods?: string[];
  /**
   * The abstract INTENT this verb serves — the routing axis carried onto the
   * derived `ToolVerbCatalogEntry.intent`. Optional; a teaching (`instruction`)
   * skill is not a callable verb and never carries one. A slug that is not in
   * the seed and not in `capability_intents` is REJECTED by the applier.
   *
   * ABSENT and `null` differ: absent leaves an installed skill's stored intent
   * alone (another definition may own it); `null` DECLARES none, so the applier
   * clears a stored one. That is how a verb drops a wrong intent on every pod.
   */
  intent?: string | null;
  /**
   * The URLs a READER verb reads (`intent: "read_webpage"`), in the
   * `@synap-core/types/url-read` pattern grammar (`"instagram.com/p/*"`,
   * `"*.example.com"`, `"*"`). Projected onto `skills.url_patterns` (invalid
   * patterns dropped); routing reads it to pick the reader for a URL. Changing
   * it on an approved skill demotes the skill (a RE_APPROVAL field).
   */
  urls?: string[];
  /**
   * How this verb's parameters are read from its intent's ONE input
   * (`capability_intents.input_schema`; intent actions, decision 5B,
   * 2026-10-28): `{ "params": { "content": "$.text", "type": { "const":
   * "schedule" } } }` — path copy and constants, no expressions. Lets a pod
   * app ask the person's tools for the intent without knowing this verb.
   * Projected onto `skills.input_map` only from an official template, and
   * validated on install; a RE_APPROVAL field. Absent = not offered to apps.
   */
  inputMap?: Record<string, unknown>;
  /**
   * What this verb offers for something a person typed: `{ "text": "Find this
   * domain", "input": "name", "accepts": "hostname" }` (at most 40 characters,
   * a text parameter of this verb, `hostname` or `email`; see
   * `@synap-core/types/verb-offer`). Projected onto `skills.offer`; one that
   * cannot work is dropped, never a refused install. Changing it needs no new
   * approval: its words are never shown where the person says yes. A link
   * declares `urls`, not this. Absent = offered for nothing.
   */
  offer?: unknown;
}

/**
 * The full capability template. `key` identifies it; `params` declare the
 * substitution variables; `vault`/`tools`/`skills` are created in that order.
 */
export interface CapabilityDefinition {
  key: string;
  name: string;
  description?: string;
  params?: CapabilityParamSpec[];
  vault?: CapabilityVaultDef[];
  tools: CapabilityToolDef[];
  skills: CapabilitySkillDef[];
  /**
   * ADD-ON: the `key` of the base capability this one extends (founder
   * decision D6, document b387ca45 §6), e.g. `"apify"`. An add-on is its own
   * container, package and listing; it declares no tool or credential of its
   * own: its skills `require` the base's tools by name, so its actions run
   * through the base's tool rows and stop when the base's access is off. The
   * applier refuses it until the base is installed in a scope that covers it,
   * and records `capability --extends--> capability` (`services/capabilities/
   * addon.ts`). The catalog authors it once, here; the manifest's
   * `{kind: capability, relation: require}` dependency on the base is derived
   * from it and checked by `catalog validate`.
   */
  extends?: string;
  /**
   * Content-addressed hash of this template's canonical definition, injected by
   * the Control Plane into the served definition (flows through
   * `capability_template_cache.definition` jsonb). CONSUMED, never recomputed,
   * by the pod: a fast equality check against an installed capability's
   * `metadata.contentHash` short-circuits the reconcile drift diff. Absent on
   * older cache rows — treat as "unknown" and fall back to a structural diff.
   */
  contentHash?: string;
  /**
   * How the boot-time/on-demand capability reconcile should converge a drifted
   * install: `"auto"` (default) re-applies through the governed
   * `createCapabilityFromDefinition` door; `"notify"` reports the drift as an
   * `updatesAvailable` entry without applying, deferring to a human/UI decision.
   */
  updatePolicy?: "auto" | "notify";
  /**
   * Declared container-level config, merged read-modify-write into the
   * installed capability's `metadata` jsonb (never clobbers other keys) by
   * both the applier (`createCapabilityFromDefinition`) and the reconcile's
   * `stampContainerMetadata` — so a template-declared key (e.g. `mode:
   * "standing"|"callable"`, read by `resolveCapabilityMode`, declared-wins
   * over any derived signal) reaches an already-installed capability on its
   * next reconcile, not just a fresh install.
   */
  metadata?: Record<string, unknown>;
  /**
   * Event patterns this capability can EMIT (e.g. a messaging bridge declares
   * `["external_message.received.completed", "channel_message.created.completed"]`).
   * Persisted verbatim to the installed capability's `metadata.emits` jsonb by the
   * applier (`createCapabilityFromDefinition`), each pattern validated via
   * `validateEventPattern` (invalid ones silently dropped — never a phantom). This
   * is the DECLARED source of the rules-ecosystem "WHEN" menu
   * (`automations.availableTriggerEvents`): a capability's trigger menu is honest
   * about what it produces even before any observation. Doubles as the
   * list-by-producer index ("which capabilities emit event X").
   */
  emits?: string[];
  /**
   * The NEEDS this capability fills (0426, founder decision D2): slugs of the
   * need vocabulary (`@synap-core/types/needs`), e.g. a GitHub pack fills
   * `["code-host", "gate"]`. Declared by the author and validated by the
   * catalog and the control plane (each slug a need, and the pack provides at
   * least one intent the need groups). The pod reads it to find which
   * installed capability can fill a space's empty need, and which catalog
   * pack to propose when none can; the applier stamps it on the installed
   * capability as `metadata.fills`.
   */
  fills?: string[];
  /**
   * The cheap read that proves a saved key (decision 746c54ba): the name of
   * ONE of this capability's own declarative read skills, run with no
   * parameters. The applier stamps it on the installed capability as
   * `metadata.keyCheck`; `capabilities.credentials.check` runs it with the
   * key just saved. Absent: a saved key is only saved, nothing is proven.
   */
  keyCheck?: { skill: string };
  /**
   * Where the capability runs and how a computer installs, checks and removes
   * it (installer reconciliation f75fbb48 §3.5): `placement`, `install`,
   * `verify`, `uninstall`, `permissions`, `licence`, `services`, `recipes`,
   * `loginItem`, `postInstall`, `settings`.
   * Pure shapes here; the ONE rule is `CapabilityComputerSpecSchema`
   * (@synap-core/types/capability-manifest). The applier stores the declared
   * blocks on the installed capability as `metadata.computer`, verbatim.
   */
  placement?: Record<string, unknown>;
  install?: Record<string, unknown>;
  verify?: Record<string, unknown>;
  uninstall?: Record<string, unknown>;
  permissions?: Record<string, unknown>;
  licence?: string;
  services?: Array<Record<string, unknown>>;
  recipes?: Array<Record<string, unknown>>;
  loginItem?: Record<string, unknown>;
  postInstall?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

// ── LoopDefinition — a config descriptor that INSTANTIATES an autonomy loop ────
// The proactive/autonomous counterpart to a `CapabilityDefinition`. Where a
// CapabilityDefinition instantiates {vault · tools · skills}, a LoopDefinition
// instantiates {playbooks · triggers}: a proactive loop becomes a GOVERNED set
// of session-template playbooks plus the automation triggers that fire them.
//
// The applier (`createLoopFromDefinition`) interpolates `{{paramName}}`
// placeholders in every string field (the SAME `{{var}}` scheme + shared
// `interpolateDeep` the capability applier uses), then creates each playbook
// THROUGH the governed `playbooksRouter.create` caller (its declared
// activators compile there: a playbook is scheduled ONE way, its `schedule`
// activator, and a `cron` trigger is folded into one) and each `event` /
// `manual` trigger THROUGH the governed `automationsRouter.create` caller (a
// trigger → single `playbook_run` flow node). These contracts are pure shapes
// — NO I/O, NO zod — mirroring the rest of this package; the Hub-REST door +
// service own validation.

/** A declared parameter the loop applier fills from the `params` map. */
export interface LoopParamSpec {
  name: string;
  label?: string;
  type?: PlaybookParamType;
  required?: boolean;
  default?: unknown;
  description?: string;
}

/**
 * A playbook (session template) the loop definition creates. `ref` is a
 * template-LOCAL handle a LoopTriggerDef.playbookRef references; the applier
 * maps it to the created playbook's real id. Mirrors the `playbooks.create`
 * body (string fields templated). Its schedule is a `schedule` activator in
 * `subjectProfile.activators`.
 */
export interface LoopPlaybookDef {
  /** Template-local handle (e.g. "briefing"); referenced by trigger playbookRef. */
  ref: string;
  name: string;
  goalTemplate: string;
  description?: string;
  /** Declared run-params. Conforms to PlaybookParam; stored loosely (validated at the boundary). */
  params?: Record<string, unknown>[];
  executor?: ExecutorRef;
  /** "What to check" — conforms to InputStrategy; stored loosely (validated at the boundary). */
  inputStrategy?: Record<string, unknown>;
  /** Session-room spec — conforms to ChannelSpec; stored loosely (validated at the boundary). */
  channelSpec?: Record<string, unknown>;
  /** Conforms to ExpectedOutput[]; stored loosely (validated at the boundary). */
  expectedOutputs?: Record<string, unknown>[];
  /**
   * The ONE list of what a run of this playbook may use, beyond its class
   * floor: run tools, intent slugs, capabilities — see `run-tools.ts`. "Only
   * these" (plan 08e4fba7 decision 3). Composition UNIONs it.
   */
  tools?: string[];
  /** Capabilities granted to the playbook (resolved local refs → `grants` links). */
  grants?: CapabilityRef[];
  /** RETIRED inline schedule — the write door folds it into a `schedule` activator. */
  schedule?: PlaybookSchedule;
  /** Conforms to PlaybookStage[]; stored loosely (validated at the boundary). The
   * authored-loop path (create-from-definition) MUST thread these — playbooks.create
   * already persists them; without this they were silently dropped. */
  stages?: Record<string, unknown>[];
  /** Subject-profile config (jsonb); stored loosely. Threaded alongside `stages`. */
  subjectProfile?: Record<string, unknown>;
  /**
   * Kind + Facets: subject-FACET config — which role (role-profile) this
   * playbook operates over, the facet twin of `subjectProfile`. Shape:
   * `{ facetSlug: string; filter?: Record<string, unknown> }`. Type-level /
   * forward-compat only for now: validated at the definition boundary, not yet
   * persisted (no dedicated column — a kind playbook targets `subjectProfile`).
   */
  subjectFacet?: Record<string, unknown>;
  /**
   * Composition (base + overlay) — the `ref` of a base playbook declared in the
   * enclosing `LoopDefinition.basePlaybooks`. When set, this playbook is an
   * OVERLAY: `resolveComposedPlaybooks` flattens `composePlaybookDef(base, this)`
   * at author/seed time, so multiple per-source overlays (cold-outreach,
   * inbound-nurture, referral) share ONE base conversion journey instead of
   * duplicating its full definition. The flattened result is a normal
   * `LoopPlaybookDef` the applier materializes unchanged — composition is an
   * authoring-time concern; the runtime never sees `extends`.
   *
   * Mirrors the workspace-template `compose`-relation dependency: an overlay
   * layers ADDITIVELY onto a base (stages merge by key, grants/params/outputs
   * union, overlay scalars win). See `composePlaybookDef`.
   */
  extends?: string;
}

/**
 * A trigger that fires one of the loop's playbooks. An `event` / `manual`
 * trigger maps to a single `automations` row (trigger → `playbook_run` node);
 * a `cron` trigger is folded into its playbook's `schedule` activator (no
 * automation of its own). `playbookRef` resolves against a LoopPlaybookDef.ref
 * created in the same apply.
 */
export interface LoopTriggerDef {
  name: string;
  description?: string;
  trigger: {
    type: "cron" | "event" | "manual";
    /** 5-field cron expression when type="cron". */
    cron?: string;
    /** Event pattern when type="event". */
    eventType?: string;
  };
  /** Template-local ref of the playbook this trigger runs. */
  playbookRef: string;
  /** Static params mapped onto the run. */
  params?: Record<string, unknown>;
}

/**
 * The full loop template. `key` identifies it; `params` declare the
 * substitution variables; `playbooks` then `triggers` are created in order.
 */
export interface LoopDefinition {
  key: string;
  name: string;
  description?: string;
  params?: LoopParamSpec[];
  playbooks: LoopPlaybookDef[];
  triggers?: LoopTriggerDef[];
  /**
   * Composition (base + overlay) — ABSTRACT base playbook definitions, each
   * addressable by its `ref`. A base is the shared skeleton (e.g. a conversion
   * journey with common stages/grants) that per-source overlays in `playbooks`
   * layer onto via `LoopPlaybookDef.extends`. Bases are NEVER materialized on
   * their own — they exist only to be composed into a concrete playbook by
   * `resolveComposedPlaybooks`. This mirrors a workspace template's SSOT base
   * that `compose`-relation overlays layer additively onto.
   */
  basePlaybooks?: LoopPlaybookDef[];
}

// ── Playbook composition (base + overlay) ─────────────────────────────────────
// Author/seed-time flattening: an overlay `LoopPlaybookDef` (`extends: baseRef`)
// merges ADDITIVELY onto a base declared in `LoopDefinition.basePlaybooks`,
// producing ONE flat `LoopPlaybookDef` the applier materializes unchanged. This
// mirrors the workspace-template `compose` relation (overlay onto base), but the
// FIELD merge here is net-new: `layerTemplateGraph` computes composition
// TOPOLOGY (ordering + fan-in) only — the additive body merge for workspace
// templates lives in the profile/property reconcile appliers, which are
// entity-specific and don't generalize to a playbook definition. A playbook
// overlay is a single-level base+overlay (not an arbitrary DAG), so a small pure
// merge is the right tool, not the topological engine.
//
// Merge semantics:
//   - scalars (name, goalTemplate, description, executor, inputStrategy,
//     channelSpec, schedule, subjectProfile, subjectFacet): OVERLAY WINS when
//     defined, else the base value.
//   - stages: additive by `key` — base stages keep their order; an overlay stage
//     whose `key` matches a base stage merges onto it (overlay stage fields win,
//     stage `tools` and deprecated `grants` union); overlay stages with new
//     keys append after.
//   - grants / params / expectedOutputs / tools: UNION (grants dedup by
//     kind+id, params by name, expectedOutputs by kind, tools by entry) — base
//     first, overlay appended.
//   - `ref` is the overlay's (the concrete playbook); `extends` is dropped.

/** Dedup a CapabilityRef list by (kind,id), keeping first occurrence. */
function unionCapabilityRefs(
  base: CapabilityRef[] | undefined,
  overlay: CapabilityRef[] | undefined
): CapabilityRef[] | undefined {
  if (!base && !overlay) return undefined;
  const seen = new Set<string>();
  const out: CapabilityRef[] = [];
  for (const ref of [...(base ?? []), ...(overlay ?? [])]) {
    const key = `${ref.kind}:${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

/** Union two arrays of loose objects, deduping by a string field, overlay-wins on collision. */
function unionByField(
  base: Record<string, unknown>[] | undefined,
  overlay: Record<string, unknown>[] | undefined,
  field: string
): Record<string, unknown>[] | undefined {
  if (!base && !overlay) return undefined;
  const byKey = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  const push = (item: Record<string, unknown>) => {
    const key = String(item[field]);
    if (!byKey.has(key)) order.push(key);
    byKey.set(key, item);
  };
  for (const item of base ?? []) push(item);
  for (const item of overlay ?? []) push(item);
  return order.map((k) => byKey.get(k)!);
}

/** Union two `tools` lists (each entry once, base first), or undefined. */
function unionTools(base: unknown, overlay: unknown): string[] | undefined {
  if (!Array.isArray(base) && !Array.isArray(overlay)) return undefined;
  return readToolsList([
    ...(Array.isArray(base) ? base : []),
    ...(Array.isArray(overlay) ? overlay : []),
  ]);
}

/** Additive stage merge: base order preserved; overlay merges by `key`, new keys append. */
function mergeStages(
  base: Record<string, unknown>[] | undefined,
  overlay: Record<string, unknown>[] | undefined
): Record<string, unknown>[] | undefined {
  if (!base && !overlay) return undefined;
  const byKey = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  for (const stage of base ?? []) {
    const key = String(stage.key);
    byKey.set(key, { ...stage });
    order.push(key);
  }
  for (const stage of overlay ?? []) {
    const key = String(stage.key);
    const existing = byKey.get(key);
    if (existing) {
      const tools = unionTools(existing.tools, stage.tools);
      // The deprecated stage `grants` still union (the write door folds them
      // into `tools`), so a composed definition loses none of the base's.
      const grants = unionCapabilityRefs(
        Array.isArray(existing.grants)
          ? (existing.grants as CapabilityRef[])
          : undefined,
        Array.isArray(stage.grants)
          ? (stage.grants as CapabilityRef[])
          : undefined
      );
      const merged: Record<string, unknown> = { ...existing, ...stage };
      if (tools) merged.tools = tools;
      if (grants) merged.grants = grants;
      byKey.set(key, merged);
    } else {
      byKey.set(key, { ...stage });
      order.push(key);
    }
  }
  return order.map((k) => byKey.get(k)!);
}

/** Pick the overlay value when defined, else the base value. */
function overlayWins<T>(
  base: T | undefined,
  overlay: T | undefined
): T | undefined {
  return overlay !== undefined ? overlay : base;
}

/**
 * Flatten a base + overlay pair into ONE concrete `LoopPlaybookDef`. Pure. The
 * result carries no `extends` and is materialized by the applier unchanged.
 */
export function composePlaybookDef(
  base: LoopPlaybookDef,
  overlay: LoopPlaybookDef
): LoopPlaybookDef {
  const merged: LoopPlaybookDef = {
    // ref/name/goalTemplate are required — overlay wins, falling back to base.
    ref: overlay.ref,
    name: overlay.name ?? base.name,
    goalTemplate: overlay.goalTemplate ?? base.goalTemplate,
    // scalars — overlay wins when defined, else base.
    description: overlayWins(base.description, overlay.description),
    executor: overlayWins(base.executor, overlay.executor),
    inputStrategy: overlayWins(base.inputStrategy, overlay.inputStrategy),
    channelSpec: overlayWins(base.channelSpec, overlay.channelSpec),
    schedule: overlayWins(base.schedule, overlay.schedule),
    subjectProfile: overlayWins(base.subjectProfile, overlay.subjectProfile),
    subjectFacet: overlayWins(base.subjectFacet, overlay.subjectFacet),
    // additive collections.
    stages: mergeStages(base.stages, overlay.stages),
    grants: unionCapabilityRefs(base.grants, overlay.grants),
    params: unionByField(base.params, overlay.params, "name"),
    expectedOutputs: unionByField(
      base.expectedOutputs,
      overlay.expectedOutputs,
      "kind"
    ),
    // Declarations UNION — an overlay cannot narrow what a base journey needs.
    // Same additive rule as grants: what a process may use is a SET, and
    // dropping the base's would let an overlay silently strip a real tool off
    // a shared method.
    tools: unionTools(base.tools, overlay.tools),
  };
  // Strip keys left undefined so the flattened def matches a hand-authored one.
  for (const key of Object.keys(merged) as (keyof LoopPlaybookDef)[]) {
    if (merged[key] === undefined) delete merged[key];
  }
  return merged;
}

/**
 * Resolve every playbook in a `LoopDefinition` to its concrete, flattened form:
 * a playbook with `extends` is composed onto its base (from `basePlaybooks`);
 * a plain playbook passes through unchanged. Bases themselves are NOT returned —
 * they are abstract and never materialized. Throws when an `extends` ref names no
 * base, so a broken composition fails loudly at author/seed time.
 */
export function resolveComposedPlaybooks(
  def: LoopDefinition
): LoopPlaybookDef[] {
  const baseByRef = new Map<string, LoopPlaybookDef>(
    (def.basePlaybooks ?? []).map((b) => [b.ref, b])
  );
  return def.playbooks.map((pb) => {
    if (!pb.extends) return pb;
    const base = baseByRef.get(pb.extends);
    if (!base) {
      throw new Error(
        `Playbook "${pb.ref}" extends unknown base "${pb.extends}" — declare it in LoopDefinition.basePlaybooks`
      );
    }
    return composePlaybookDef(base, pb);
  });
}
