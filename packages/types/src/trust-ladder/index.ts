/**
 * THE TRUST LADDER — how much an agent needs the person for one kind of work,
 * and what the next step up would be (V1 F5, W7: "agents need you less every
 * week").
 *
 * Four rungs, lowest trust first (founder's proactive model, 2026-09-28):
 *
 *   ask      — "Ask me": a prepared question — a slot handed to the person
 *              (`ExpectedOutput.owner === 'human'`, the typed `ask`, carrying
 *              what the agent looked at).
 *   propose  — "Propose": the change is ready, one tap approves it — a
 *              proposal (pending, or one a person already settled).
 *   do_tell  — "Do + tell": the agent acted, the person sees it in Activity
 *              with Undo — an `auto_approved` receipt NO standing rule of the
 *              person's decided (the pod default "reversible writes act", or a
 *              default whitelist).
 *   quiet    — "Just do it": a RULE visible in Settings — an `auto_approved`
 *              receipt a specific `governance_rules` row decided (never the
 *              pod default's `@reversible` class row).
 *
 * The ladder INVENTS NO STATE. Every rung is read off fields already stored
 * (a slot's `owner`; a proposal's `status` / `proposalType` / `targetType`,
 * through the ONE attention rule `resolveProposalAttention`; a receipt's
 * `_autoApprove.governanceRuleId`, resolved by the server into
 * {@link TrustLadderItem} `grantedByRule`). A session-bookkeeping receipt (the
 * agent keeping its own session record, attention `history`) sits on NO rung:
 * it is not work done for the person.
 *
 * ## The next rung is a grant — only propose → do_tell in V1
 *
 * {@link NEXT_RUNG_VIA} says which config expresses each step. propose →
 * do_tell is the narrowest agent-scoped `auto` row in `governance_rules`
 * ({@link nextRungRuleDraft}), resolved at rung 2.8 of the ONE engine
 * (`decideAgentPolicy`): the next write of that kind acts, with Undo in
 * Activity. That is the ceiling of an OFFER in V1 (team-lead decision
 * 2026-09-28): do_tell → quiet is DEFERRED (it is the next ladder step to put
 * to the founder), and ask → propose has NO stored config ("stop asking me
 * this" — a param slot could pin its param on a playbook/track; not built).
 * {@link nextRung} offers nothing there rather than a button that does
 * nothing. The `quiet` RUNG is still READ (a receipt under the person's own
 * rule sits on it); only the offer to climb to it is withheld.
 *
 * ## Why the floors are an INPUT here, not a list
 *
 * A rule resolves BELOW every floor, so a grant offered on an item a floor
 * routed to review could never fire. Two facts decide that, and this package
 * copies neither:
 *   - REVERSIBILITY of the write (`@synap/governance-policy`
 *     `isReversibleWrite` — the engine's door class: destructive, scope,
 *     schema, structure, egress, effect and governance doors are all
 *     `disruptive`). The server computes it and passes {@link NextRungInput.reversible};
 *     absent means unknown, and unknown offers nothing.
 *   - WHICH RUNG routed the proposal (`proposals.governance_reason`, the
 *     engine's reason code). {@link GOVERNANCE_REASON_RULE_REACH} classifies
 *     every code the engine can emit; it is MIRRORED under a tripwire
 *     (`governance-policy/src/trust-ladder-reach.test.ts`) that asks the engine
 *     itself, so a new reason code fails the build of the test until someone
 *     classifies it — and the non-widenable floor set
 *     (`NON_WIDENABLE_GOVERNANCE_REASONS`) is asserted to sit inside `floor`.
 *
 * PURE and dependency-free at runtime.
 */

import {
  resolveProposalAttention,
  type ProposalAttentionInput,
} from "../proposals/attention.js";
import type { UnitGlyph, UnitTone } from "../units/state.js";
import { resolveNextRungOutcomeLabel } from "../vocabulary/index.js";
import {
  isNonWidenableGovernanceReason,
  type GovernanceRuleDraft,
} from "../proposals/governance-grant-options.js";
import {
  isHumanRevision,
  isPartiallyApprovedData,
} from "../proposals/index.js";

// ─── Rungs ──────────────────────────────────────────────────────────────────

/** Lowest trust first. The ORDER is the ladder. */
export const TRUST_RUNGS = ["ask", "propose", "do_tell", "quiet"] as const;
export type TrustRung = (typeof TRUST_RUNGS)[number];

export function isTrustRung(value: unknown): value is TrustRung {
  return (
    typeof value === "string" &&
    (TRUST_RUNGS as readonly string[]).includes(value)
  );
}

/** The rung one step above, or `null` for the top rung. */
export function rungAbove(rung: TrustRung): TrustRung | null {
  return TRUST_RUNGS[TRUST_RUNGS.indexOf(rung) + 1] ?? null;
}

// ─── Items ──────────────────────────────────────────────────────────────────

/**
 * One card, reduced to the fields that place it on the ladder.
 *
 * - `slot`: a session slot (`ExpectedOutput`). Only a HUMAN-owned slot is an
 *   ask; an agent-owned one asks nobody anything.
 * - `proposal`: a proposal row, pending or a receipt — the stored columns.
 */
export type TrustLadderItem =
  | { kind: "slot"; owner?: string | null }
  | ({
      kind: "proposal";
      /**
       * SERVER-RESOLVED, receipts only: a specific `governance_rules` row
       * (not the pod default's `@reversible` class row) executed this write —
       * `_autoApprove.governanceRuleId` looked up. Absent ⇒ not a rule grant.
       */
      grantedByRule?: boolean | null;
    } & ProposalAttentionInput);

/** Statuses that are the propose rung whatever a person later said. */
const PROPOSE_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "approval_failed",
  "approved",
  "rejected",
  "withdrawn",
  "expired",
]);

/**
 * The rung an item sits on, or `null` when it sits on none.
 *
 * `null` for: an agent-owned slot; a status this build does not know (a newer
 * server than client — never guessed); `reverted`, which the status alone
 * cannot place (an Undo applies to a receipt AND to an approved proposal); and
 * a session-bookkeeping receipt (not work done for the person).
 */
export function resolveTrustRung(item: TrustLadderItem): TrustRung | null {
  if (item.kind === "slot") return item.owner === "human" ? "ask" : null;
  const status = item.status ?? "";
  if (PROPOSE_STATUSES.has(status)) return "propose";
  if (status !== "auto_approved") return null;
  // The ONE attention rule says whether this is work for the person at all —
  // bookkeeping is demoted to `history` there, never re-derived here.
  if (resolveProposalAttention(item) !== "notice") return null;
  return item.grantedByRule === true ? "quiet" : "do_tell";
}

// ─── What each step is granted through ──────────────────────────────────────

/** The config a next-rung grant writes. */
export type NextRungVia = "governance_rule";

/**
 * The config each step UP FROM a rung is granted through, or `null` when no
 * stored config expresses that step yet (see the file header). Keyed by the
 * rung the item is ON. `satisfies Record<TrustRung, …>`: a new rung that is
 * not classified here stops the build.
 */
export const NEXT_RUNG_VIA = {
  ask: null,
  propose: "governance_rule",
  // DEFERRED for V1 (team-lead, 2026-09-28): the offer ceiling is do_tell.
  do_tell: null,
  quiet: null,
} as const satisfies Record<TrustRung, NextRungVia | null>;

// ─── Governance reason codes → can a rule reach this item? ─────────────────

/**
 * How far an `auto` governance rule (rung 2.8) reaches for a proposal the
 * engine routed with this reason code:
 *
 *   - `floor`   — decided ABOVE rung 2.8 (admin, human gate, shell, schema,
 *                 structure, scope/identity, criteria, destructive, untrusted origin,
 *                 daily ceiling, observation-by-kind, per-capability and
 *                 per-channel governance). No rule can change it.
 *   - `rule`    — decided BY rung 2.8 (a `propose` rule). A more specific
 *                 `auto` rule outranks it.
 *   - `below`   — decided below rung 2.8 (the writes-require-proposal
 *                 switch). Any matching rule decides first.
 *   - `ambiguous` — the code alone cannot say whether the offered rule would
 *                 reach it (emitted both above and below 2.8, or decided on
 *                 the agent's computer). Treated as `floor` (fail closed).
 *
 * Keys are EXACTLY `PROPOSE_REASON`'s keys (`@synap/governance-policy`) —
 * asserted by the reach tripwire, which also proves each `rule`/`below` code
 * flips to execute under an `auto` rule and each `floor` code does not.
 */
export const GOVERNANCE_REASON_RULE_REACH = {
  ADMIN: "floor",
  HUMAN_GATE: "floor",
  ARBITRARY_EXECUTION: "floor",
  POD_ADMIN_SCHEMA_CHANGE: "floor",
  AGENT_SCHEMA_DEFINITION: "floor",
  AGENT_STRUCTURE_WRITE: "floor",
  SCOPE_IDENTITY_CHANGE: "floor",
  HOME_SPACE_CHANGE: "floor",
  PROJECT_FILING: "floor",
  CRITERIA_CHANGE: "floor",
  POSSIBLE_DUPLICATE: "floor",
  DESTRUCTIVE_HARD_FLOOR: "floor",
  // Rung 2.52: an act type the pod cannot take back (send outside, pay,
  // publish, delete for good); no rule reaches it.
  IRREVERSIBLE_ACT: "floor",
  UNTRUSTED_ORIGIN: "floor",
  DAILY_WRITE_CEILING: "floor",
  USER_OBSERVATION_INFERENCE: "floor",
  CAPABILITY_PROPOSE: "floor",
  GOVERNANCE_RULE: "rule",
  AGENT_OWNED_DESTRUCTIVE: "floor",
  WRITES_REQUIRE_PROPOSAL: "below",
  // Work model W14: a person-only lifecycle option is decided ABOVE 2.8; an
  // agent closing a thing (done/lost) proposes BELOW it, so a rule decides first
  // — but only a rule that NAMES the write (an exact action rule, which is what
  // the ladder offers); a class/glob/profile-wide `auto` rule does not reach it.
  HUMAN_ONLY_STATUS: "floor",
  LIFECYCLE_TERMINAL: "below",
  // The same rung (2.85) for a row BORN done/lost: a rule naming the create
  // (or attach) reaches it exactly as it reaches a move.
  BORN_FINAL: "below",
  // A session birth that would reopen a done/lost thing: decided ABOVE 2.8,
  // the person confirms every one (finding 2d84febb).
  LIFECYCLE_REOPEN: "floor",
  // An agent moving a finished thing back to an open status outside a birth:
  // the same rung as closing it (2.85), so a rule naming the write reaches it.
  REOPENS_FINISHED: "below",
  CHANNEL_PROPOSE: "ambiguous",
  // The host step: the agent's COMPUTER asked (its own pass would have acted).
  // The rule the ladder offers is the AGENT's, which the computer's pass only
  // sees when the computer belongs to that agent (host seed, `host-seed.ts`);
  // on a person's computer it changes nothing. The code alone cannot tell
  // which, so it is never offered (fail closed).
  HOST_ASKS_FIRST: "ambiguous",
  // Rung 2.1 (the confused-deputy guard): a person's automation set off by an
  // AI's change always asks, above the rules (finding 1ea9774b).
  AGENT_SET_OFF_AUTOMATION: "floor",
  // Rung 2.1: an agent withdrawing a step that waits on the person always
  // asks, above the rules.
  WITHDRAWS_PERSONS_ASK: "floor",
  // Rung 2.1: a write in a session that asks first (`forceProposeWrites`)
  // always asks, above the rules.
  SESSION_ASKS_FIRST: "floor",
  // Rung 2.1: an agent releasing a blocker that is not its own (a person's,
  // a PR-armed one, or on a session it is not on) always asks, above the rules.
  RELEASES_BLOCKER_NOT_ITS_OWN: "floor",
  // Rung 2.1: an agent rewriting a document's whole body always asks, above
  // the rules.
  WHOLE_REWRITE: "floor",
  // Rung 2.1: an agent changing the scripts or event handlers of an HTML page
  // always asks, above the rules.
  PAGE_CODE_CHANGE: "floor",
  // Rung 2.1: an agent changing what an approved skill or rule says, runs or
  // reaches always asks, above the rules.
  APPROVED_SKILL_EDIT: "floor",
} as const satisfies Record<string, "floor" | "rule" | "below" | "ambiguous">;

export type GovernanceReasonRuleReach =
  (typeof GOVERNANCE_REASON_RULE_REACH)[keyof typeof GOVERNANCE_REASON_RULE_REACH];

/**
 * Could an `auto` rule reach a proposal routed with this reason code?
 * `null`/absent = the engine's default fall-through (rung 9, no code), which
 * every rule outranks. An UNKNOWN code is `false`: never widen what the ladder
 * has not classified.
 */
export function ruleCanReachReason(code: string | null | undefined): boolean {
  if (code === null || code === undefined || code === "") return true;
  // The mirrored non-widenable set is checked first so the two mirrors can
  // never disagree in the widening direction.
  if (isNonWidenableGovernanceReason(code)) return false;
  if (!Object.prototype.hasOwnProperty.call(GOVERNANCE_REASON_RULE_REACH, code))
    return false;
  const reach =
    GOVERNANCE_REASON_RULE_REACH[
      code as keyof typeof GOVERNANCE_REASON_RULE_REACH
    ];
  return reach === "rule" || reach === "below";
}

// ─── The next rung ──────────────────────────────────────────────────────────

export interface NextRungInput {
  item: TrustLadderItem;
  /** `proposals.agent_user_id`. No agent ⇒ nobody to trust more ⇒ no offer. */
  agentUserId?: string | null;
  /** `proposals.governance_reason` — the engine's reason code, if any. */
  governanceReason?: string | null;
  /**
   * SERVER-DERIVED: `isReversibleWrite(eventKey)` from
   * `@synap/governance-policy`. The do+tell rung promises Undo, and a
   * disruptive write (destroy / scope / schema / structure / egress / effect /
   * governance) has none. Absent ⇒ unknown ⇒ no offer.
   */
  reversible?: boolean;
  /**
   * The kind the grant would name — the profile the GATE matches the next
   * write's rule against (for an entity UPDATE that is the entity's own type,
   * which the server resolves; see {@link PROFILED_SUBJECTS}).
   */
  profileSlug?: string | null;
  /**
   * The space the grant would be scoped to (the server narrows to the
   * record's home space when it has one). `null`/absent ⇒ a pod-wide grant:
   * the offer says so through {@link NextRungOffer.reach}.
   */
  workspaceId?: string | null;
}

/**
 * Where a grant applies: `space` = one space, `pod` = EVERY space. A pod-wide
 * grant is legitimate (a personal record has no space) but never silent — a
 * surface says "in every space" when `reach` is `pod`.
 */
export type NextRungReach = "space" | "pod";

/**
 * A card an ACTIVE rule already covers: the offer is withdrawn and this names
 * the rule, so a surface shows "Already a rule" as a DOOR to it.
 * `governanceRules.nextRungs` rows carry `covered: NextRungCovered | null`.
 */
export interface NextRungCovered {
  ruleId: string;
}

/** One step up, and the config that grants it. */
export interface NextRungOffer {
  from: TrustRung;
  to: TrustRung;
  via: NextRungVia;
  reach: NextRungReach;
}

/**
 * Subjects whose writes span MANY kinds, so a grant that names no kind would
 * cover every kind ("let it edit notes" silently becoming "let it edit
 * anything"). An offer on these subjects REQUIRES a known profile; without one
 * it is refused, never widened.
 */
export const PROFILED_SUBJECTS: readonly string[] = ["entity"];

/**
 * What accepting an offer did (`governanceRules.proposeNextRung`):
 *   created          — the caller may grant, so the rule was written now;
 *   already_covered  — an identical active rule already stands;
 *   proposed         — filed for the agent's owner to approve;
 *   needs_admin      — the caller IS the agent's owner but the grant needs a
 *                      pod admin (a pod-wide rule): filed for a pod admin,
 *                      never "sent to the owner" — they are the owner.
 * Words: `NEXT_RUNG_OUTCOME_LABELS` in the vocabulary; marks:
 * {@link resolveNextRungOutcomeView}.
 */
export const NEXT_RUNG_OUTCOMES = [
  "created",
  "already_covered",
  "proposed",
  "needs_admin",
] as const;
export type NextRungOutcome = (typeof NEXT_RUNG_OUTCOMES)[number];

/**
 * The next-rung offer for an item, or `null`.
 *
 * `null` when: the item sits on no rung; the rung is the top one; no config
 * expresses the step yet ({@link NEXT_RUNG_VIA}); or the grant could never
 * fire / must never be offered:
 *   - a proposal the person REJECTED, withdrawn, expired or failed — a "no"
 *     is not a reason to trust more (offered from `pending` and `approved`
 *     only);
 *   - no acting agent;
 *   - the write is not reversible (or reversibility is unknown);
 *   - a floor routed it ({@link ruleCanReachReason}).
 */
export function nextRung(input: NextRungInput): NextRungOffer | null {
  const from = resolveTrustRung(input.item);
  if (!from) return null;
  const to = rungAbove(from);
  const via = NEXT_RUNG_VIA[from];
  if (!to || !via) return null;
  // `via === "governance_rule"` ⇒ the item is a proposal (only `propose` has it).
  if (input.item.kind !== "proposal") return null;
  const status = input.item.status ?? "";
  if (status !== "pending" && status !== "approved") return null;
  if (!input.agentUserId) return null;
  if (input.reversible !== true) return null;
  if (!ruleCanReachReason(input.governanceReason)) return null;
  if (
    PROFILED_SUBJECTS.includes(input.item.targetType ?? "") &&
    !input.profileSlug
  )
    return null;
  return { from, to, via, reach: input.workspaceId ? "space" : "pod" };
}

// ─── Outcomes of accepting an offer ─────────────────────────────────────────

/**
 * Each outcome as a MARK — tone + glyph (`@synap-core/types/units` tokens).
 * The words are NOT here: they are the vocabulary's one table
 * (`NEXT_RUNG_OUTCOME_LABELS`), read through `resolveNextRungOutcomeLabel` by
 * {@link resolveNextRungOutcomeView}. `failed` is the client's own state (the
 * call threw for a reason other than {@link isNoNextRungError}); a mark too,
 * never a sentence. Keyed by `NextRungOutcome | "failed"`: a new outcome stops
 * the build here until it has a mark.
 */
const NEXT_RUNG_OUTCOME_MARKS = {
  created: { tone: "success", glyph: "check" },
  already_covered: { tone: "textSecondary", glyph: "check" },
  proposed: { tone: "info", glyph: "person" },
  needs_admin: { tone: "info", glyph: "person" },
  failed: { tone: "error", glyph: "alert" },
} as const satisfies Record<
  NextRungOutcome | "failed",
  { tone: UnitTone; glyph: UnitGlyph }
>;

export interface NextRungOutcomeView {
  label: string;
  tone: UnitTone;
  glyph: UnitGlyph;
}

/**
 * What accepting an offer did, as a view both apps render: the vocabulary's
 * label + the mark. An outcome this build does not know humanizes its label
 * and wears the neutral "question" mark — never a guessed success.
 */
export function resolveNextRungOutcomeView(
  outcome: NextRungOutcome | "failed" | (string & {})
): NextRungOutcomeView {
  const mark = (
    NEXT_RUNG_OUTCOME_MARKS as Readonly<
      Record<string, { tone: UnitTone; glyph: UnitGlyph }>
    >
  )[outcome] ?? { tone: "textSecondary", glyph: "question" };
  return { label: resolveNextRungOutcomeLabel(outcome), ...mark };
}

// ─── The typed refusal ──────────────────────────────────────────────────────

/**
 * The machine code `proposeNextRung` refuses with when a card has no next rung.
 * Carried as tRPC `error.data.reasonCode` (and, for older pods, as the prefix
 * of the message) — read it with {@link isNoNextRungError}, never a regex.
 */
export const NO_NEXT_RUNG_CODE = "NO_NEXT_RUNG";

/** Did this tRPC error mean "this card has no next rung"? */
export function isNoNextRungError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    data?: { reasonCode?: unknown } | null;
    shape?: { data?: { reasonCode?: unknown } | null } | null;
    message?: unknown;
  };
  const code = e.data?.reasonCode ?? e.shape?.data?.reasonCode;
  if (code === NO_NEXT_RUNG_CODE) return true;
  return (
    typeof e.message === "string" &&
    e.message.startsWith(`${NO_NEXT_RUNG_CODE}:`)
  );
}

// ─── The grant ──────────────────────────────────────────────────────────────

/**
 * The event key a proposal row was governed under.
 *
 * Receipts store a DOTTED `proposal_type` (`entity.create`); pending rows the
 * BARE verb (`create`) beside `target_type`. Prefixing the dotted form is how
 * `entity.entity.create` rules that no write matches were once minted.
 */
export function proposalEventKey(row: {
  targetType: string;
  proposalType: string;
}): string {
  return row.proposalType.startsWith(`${row.targetType}.`)
    ? row.proposalType
    : `${row.targetType}.${row.proposalType}`;
}

export interface NextRungRuleInput {
  /** The item the grant is made FROM — stored as the rule's lineage. */
  proposalId: string;
  agentUserId: string;
  /** The proposal's workspace; `null` ⇒ a pod-scope rule. */
  workspaceId?: string | null;
  /** `proposalEventKey(row)`. */
  eventKey: string;
  /**
   * The profile slug the GATE saw for this write (`data.profileSlug` on a
   * receipt, `data.data.profileSlug` on a pending row) — never a slug looked
   * up afterwards, or the rule narrows to a key the write never carries and
   * never fires.
   */
  profileSlug?: string | null;
}

/**
 * The NARROWEST rule that moves this item's kind of work up one rung: this
 * agent × this workspace (when there is one) × this exact action × this
 * profile (when the gate saw one), verdict `auto`.
 *
 * Narrowest is also STRONGEST at rung 2.8: specificity is additive (agent 2 +
 * workspace 2 + exact action on a profile 4), so this rule outranks any
 * broader `propose` row — including a posture — and, being newest, wins a tie.
 */
export function nextRungRuleDraft(
  input: NextRungRuleInput
): GovernanceRuleDraft {
  const workspaceId = input.workspaceId ?? undefined;
  return {
    principalKind: "agent",
    agentUserId: input.agentUserId,
    scopeKind: workspaceId ? "workspace" : "pod",
    ...(workspaceId ? { workspaceId } : {}),
    targetKind: "action",
    targetPattern: input.eventKey,
    ...(input.profileSlug ? { targetProfile: input.profileSlug } : {}),
    verdict: "auto",
    sourceProposalId: input.proposalId,
  };
}

// ─── The earned streak (structural plan S3, founder decision Q3) ────────────

/**
 * A verdict faster than this is a rubber stamp, not a decision: bulk "approve
 * all" and reflex clicks. Measured as `reviewedAt − createdAt` (no "shown at"
 * is stored). THE one constant: the approval-pattern scan reads it too.
 */
export const MIN_DELIBERATION_MS = 3_000;

/** Approvals in a row that earn the offer. */
export const STREAK_NEEDED = 10;

/** …spread over at least this many distinct (UTC) days, so a burst is not trust. */
export const STREAK_MIN_DAYS = 2;

/**
 * `governance_rules.revoked_reason` when a grant PAUSED itself: two receipts it
 * decided were undone within 30 days. The next card of that kind asks again
 * and names the paused rule ({@link NextRungPaused}).
 */
export const RULE_PAUSED_AFTER_REVERTS = "paused_after_reverts";

/** One past decision on a grant's key — the stored proposal columns. */
export interface StreakDecision {
  status: string;
  data: unknown;
  /** `proposals.revision_history`. */
  revisionHistory?: unknown;
  createdAt: Date | string;
  reviewedAt: Date | string | null;
  reviewedBy: string | null;
}

/**
 * How far an agent has earned one kind of work: `count` human approvals in a
 * row (newest backwards), `met` once {@link STREAK_NEEDED} of them span
 * {@link STREAK_MIN_DAYS} days. `since` is the oldest counted decision.
 */
export interface EarnedStreak {
  met: boolean;
  count: number;
  needed: number;
  since: string | null;
}

/**
 * A grant on this card's kind that paused itself after undos
 * ({@link RULE_PAUSED_AFTER_REVERTS}): the card offers "Ask me again" and the
 * rule is a door. `governanceRules.nextRungs` rows carry `paused`.
 */
export interface NextRungPaused {
  ruleId: string;
  revokedAt: string;
}

const instant = (v: Date | string | null): number | null => {
  if (v === null) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** How one decision weighs on the run. */
function streakWeight(
  d: StreakDecision,
  agentUserId?: string
): "counts" | "breaks" | "skip" {
  // An undo happened, whatever the row's status says now (a reverted row can
  // be re-proposed and approved again; `revertedAt` stays in its data).
  const reverted =
    d.status === "reverted" ||
    (!!d.data &&
      typeof d.data === "object" &&
      typeof (d.data as { revertedAt?: unknown }).revertedAt === "string");
  if (reverted || d.status === "rejected") return "breaks";
  // Receipts (the pod's own decision), withdrawn, expired, pending, failed:
  // never evidence, and no person said no.
  if (d.status !== "approved") return "skip";
  const decided = instant(d.reviewedAt);
  const filed = instant(d.createdAt);
  const deliberate =
    !!d.reviewedBy &&
    decided !== null &&
    filed !== null &&
    decided - filed >= MIN_DELIBERATION_MS;
  const edited =
    Array.isArray(d.revisionHistory) &&
    d.revisionHistory.some((rev) => isHumanRevision(rev, agentUserId));
  return deliberate && !edited && !isPartiallyApprovedData(d.data)
    ? "counts"
    : "breaks";
}

/**
 * THE streak rule: one definition for every reader (the card's offer, the
 * Calibration "Always approved" kind). The caller passes the decisions on ONE
 * grant key — agent × space × exact action × kind, exactly what
 * {@link nextRungRuleDraft} would grant — in any order; they are walked from
 * the newest DECIDED instant backwards.
 *
 *   counts — a person's full approval (not partial), unedited by a person,
 *            decided at least {@link MIN_DELIBERATION_MS} after it was filed;
 *   breaks — a rejection, an undo, a partial approval, an approval a person
 *            edited, an approval faster than that (a rubber stamp is no
 *            evidence, and the run is "in a row");
 *   skip   — receipts, withdrawn, expired, pending: never evidence.
 *
 * Pure. The streak only adds weight to an offer {@link nextRung} already
 * makes; it never creates one. An unreadable history is the caller's to map
 * to NO streak (decision e8939070), never to an empty one that could be met.
 */
export function earnedStreak(
  decisions: readonly StreakDecision[],
  agentUserId?: string
): EarnedStreak {
  const ordered = [...decisions].sort(
    (a, b) =>
      (instant(b.reviewedAt) ?? instant(b.createdAt) ?? 0) -
      (instant(a.reviewedAt) ?? instant(a.createdAt) ?? 0)
  );
  const counted: number[] = [];
  for (const d of ordered) {
    const weight = streakWeight(d, agentUserId);
    if (weight === "breaks") break;
    if (weight === "counts") counted.push(instant(d.reviewedAt)!);
  }
  const days = new Set(
    counted.map((t) => new Date(t).toISOString().slice(0, 10))
  );
  const oldest = counted.length > 0 ? Math.min(...counted) : null;
  return {
    met: counted.length >= STREAK_NEEDED && days.size >= STREAK_MIN_DAYS,
    count: counted.length,
    needed: STREAK_NEEDED,
    since: oldest === null ? null : new Date(oldest).toISOString(),
  };
}

// ─── Always (pod admin's sheet; the desktop app and Relay next) ────────────
export * from "./always-rules.js";
