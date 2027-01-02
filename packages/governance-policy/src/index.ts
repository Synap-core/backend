/**
 * @synap/governance-policy
 *
 * SINGLE SOURCE OF TRUTH for AI governance POLICY — the pure, I/O-free decision
 * core shared by the two governance gates:
 *   - checkPermissionOrPropose()       (packages/api/src/utils/permission-check.ts)
 *   - checkAutomationWriteOrPropose()   (packages/jobs/src/utils/automation-governance.ts)
 *
 * Both previously hand-copied these constants and the agent-policy precedence
 * ladder. Because `@synap/api` depends on `@synap/jobs`, the jobs side could not
 * import the canonical gate without a cycle, so it kept a forked MIRROR with an
 * explicit "DRIFT RISK" TODO. This package is that lower home — it removes the
 * fork. Its one dependency is the pure, published `@synap-core/types` (the
 * grant grammar and the reason sentences are declared there).
 *
 * It contains NO database / event / proposal side effects — ONLY the decision.
 * Each caller still: runs RBAC, fetches the agent + workspace rows, then calls
 * `decideAgentPolicy()` and maps the verdict onto its own
 * execute / propose / deny side effects (createProposal, audit insert, etc.).
 *
 * Precedence ladder (applied only after RBAC passes and the actor is confirmed
 * to be an agent user):
 *   1. CBAC capability allowlist  → deny if the agent lacks the capability
 *   1.5 a person's "Never"         → deny (`DENIED_BY_RULE`): a `deny` rule
 *                                    resolved by the caller (0381). Above every
 *                                    floor: refusing never loosens one.
 *   2. ADMIN_ACTIONS              → always propose (even for owned workspace)
 *   2.05 HUMAN_GATE_EVENT_KEYS   → always propose; unwidenable by any rung below
 *   2.06 ARBITRARY_EXECUTION_EVENT_KEYS → always propose; a shell inside the API
 *                                    container (`command.execute`) is floored on
 *                                    the EVENT KEY, never on the bare verb —
 *                                    `automation.execute` must stay runnable.
 *   2.07 podAdminSchemaChange     → always propose; a required field / default
 *                                    onto a pod-admin-owned kind by a principal
 *                                    who is not a pod admin (resolved by the
 *                                    caller). Unwidenable by any rung below.
 *   2.08 AGENT_SCHEMA_DEFINITION_EVENT_KEYS → always propose; an agent defining
 *                                    a kind/role (`profile.create`, D6).
 *                                    Unwidenable by any rung below; only the
 *                                    pod's `@agent-defines-kinds` switch makes
 *                                    it yield to them (`floorsYield`).
 *   2.09 AGENT_STRUCTURE_WRITE_EVENT_KEYS → always propose; an agent creating
 *                                    a workspace, cell, playbook or automation,
 *                                    or activating one (D1/D2). Same guarantees
 *                                    as 2.08; the `@agent-builds-structure`
 *                                    switch yields its create / activate half.
 *   2.09 (page) agentHtmlPage     → always propose; an agent's executable HTML
 *                                    page through any door. Only the optimistic
 *                                    pod's `@internal` row yields it (as it
 *                                    yields the rest of 2.09).
 *   2.075 HUMAN-ONLY LIFECYCLE    → always propose; a move into a person-only
 *                                    status (a deal "won").
 *   2.076 SESSION BIRTH REOPENS   → always propose; a session started on a
 *                                    thing already done or lost.
 *   2.1 forcePropose              → always propose; a scope/identity-bearing
 *                                    write (and an own-organise claim the write
 *                                    cannot carry), plus 2.1 (criteria) an agent
 *                                    changing its own acceptance criteria and
 *                                    2.1 (duplicate) a possible twin.
 *   2.5 DESTRUCTIVE_ACTIONS hard floor → always propose (delete/archive/purge/
 *                                    merge), regardless of ANY override rung
 *                                    below (ownership, rules, DEFAULT_AUTO_APPROVE,
 *                                     capability governance). Its ONE yield:
 *                                     the optimistic pod (`@internal`,
 *                                     `floorsYield.internal`) for a soft
 *                                     delete / archive (`isSoftDestroyWrite`).
 *   2.55 UNTRUSTED ORIGIN         → propose (tighten-only): a write whose acting
 *                                    channel origin is not owner-trusted
 *                                    (EXTERNAL / bridge / `source`-produced) is
 *                                    downgraded execute→propose. Sits BELOW the
 *                                    three floors (2/2.1/2.5) and ABOVE every
 *                                    auto path (2.6/2.7/2.8/3/8). Never denies.
 *   2.56 DAILY WRITE CEILING      → propose (tighten-only): the acting agent has
 *                                    reached its resolved per-UTC-day
 *                                    auto-execute write limit (governance_ceilings
 *                                    axis daily_write_count), so a would-be-auto
 *                                    write is downgraded execute→propose. Same
 *                                    placement class as 2.55 — below the floors,
 *                                    above every auto path. Never denies. OFF by
 *                                    default: only a stored ceiling row sets a
 *                                    limit (DEFAULT_DAILY_WRITE_CEILING = null).
 *   2.6 user_observation by KIND  → INFERENCE propose / EXPLICIT execute
 *                                    (governs by the observation's nature, NOT
 *                                     the routing workspace — see below)
 *   2.7 per-capability governance → auto execute / propose / block deny
 *                                    (capability RUNS only; no-ops for data
 *                                     writes; a channel grant may still tighten
 *                                     an "auto" capability — see below)
 *   2.8 governance_rules store    → additive: auto execute / propose (fires
 *                                    ONLY when the caller resolved a matching
 *                                    rule; undefined = no-op, falls through
 *                                    byte-identical — see below). An `auto`
 *                                    rule on a move INTO done/lost applies
 *                                    only if it names the write; else 2.85
 *   2.85 lifecycle move into done/lost → propose (2.86 other moves → execute)
 *   2.87 ORGANISE DEFAULT          → propose (an own-organise write the class
 *                                    row did not widen, with its door's reason)
 *   2.88 NAMED_RULE_ONLY_EVENT_KEYS → propose (a capability run or a session's
 *                                    tool grant that no rule NAMING it widened
 *                                    at 2.8; ownership and the auto-approve
 *                                    list below never execute one)
 *   3. isAgentOwnedWorkspace      → execute (non-destructive) / propose (destructive)
 *   5. writesRequireProposal      → propose on non-pure-read writes; yields
 *                                    to rung 9's held draft when the door holds
 *                                    the whole write (`heldBeforeAnyEffect`)
 *   7. per-channel capability gate → block / propose / (act → fall through).
 *                                    No door passes `channelCapabilities` today
 *                                    (permission-check / capability-gate), so
 *                                    this rung and 2.7's channel tightening do
 *                                    not fire in production.
 *   8. DEFAULT_AUTO_APPROVE       → execute
 *   9. default                    → propose; a held draft (`heldAsDraft`) →
 *                                    execute into the hold (the person's accept
 *                                    starts it)
 *
 * The host pass (`hostPass`) runs the same ladder for the agent's computer and
 * renames an own-setting proposal `HOST_ASKS_FIRST`.
 */

// ---------------------------------------------------------------------------
// Constants — the policy values (formerly duplicated in both gates)
// ---------------------------------------------------------------------------

import { GOVERNANCE_POLICY_SENTENCES } from "@synap-core/types/proposals";
import {
  ACT_TYPE_BY_DOOR,
  isIrreversibleActType,
  isIrreversibleWrite,
  type ActType,
} from "@synap-core/types/act-types";
import {
  GRANT_ACTIONS,
  patternMatches,
  QUALIFIED_GRANT_SUBJECTS,
} from "./grants.js";

/**
 * Default whitelist: agent actions that bypass proposal review (rung 8).
 * A workspace or an agent widens or tightens it only through `governance_rules`
 * rows (rung 2.8); destructive actions always propose (rung 2.5).
 * Format: "<subjectType>.<action>" or "<subjectType>.*" glob.
 */
export const DEFAULT_AUTO_APPROVE: readonly string[] = [
  "search.*",
  "memory.recall",
  "entity.read",
  "bento.arrange",
  "document.read",
  "context.*",
  "filesystem.read",
  "filesystem.write_workspace",
  // `view.create` STAYS auto-approved. A view is a saved query + render config
  // over data that already exists — it mints no new identity, changes nothing
  // about what the pod IS, and is per-workspace. It is also the highest-volume
  // agent surface here (one dashboard build = many views), so gating it would
  // flood review for a purely presentational, reversible act. Contrast the
  // META-MODEL keys removed just below.
  "view.create",
  // NOTE — the META-MODEL keys `profile.create`, `profile.update`,
  // `property_def.create` and `property_def.update` were DELIBERATELY REMOVED
  // (containment-asymmetry pass). Kinds, roles and property defs define what the
  // pod IS: a profile row is pod-wide (`entityScope` defaults to 'pod', so its
  // entities surface in EVERY workspace) and a base property def (workspace_id
  // NULL) extends a shared kind for every workspace at once. Unlike
  // `automation.create` — which auto-approves BUT lands INERT (automations.ts
  // forces `status:'draft'` for agent callers, so a human must activate it) —
  // `profiles` / `property_defs` / `views` have NO inert state to land in
  // (`profiles.is_active` is the SOFT-DELETE tombstone that
  // `ProfileRepository.delete()` sets, not a draft flag), so "auto-approve +
  // contain" is not available without a schema change. That leaves rung 9
  // (propose) as the correct default for a structural, pod-wide write.
  //   • Volume is small by construction: `synap_define_kind` is slug-idempotent
  //     and documented as an L3 escalation ("only after list_profiles shows no
  //     fit"), and when the KIND proposes its FIELDS are deferred rather than
  //     filed (mcp/handlers/capability.ts:143 tells the agent to re-call the
  //     slug-idempotent tool after approval) — so a new kind costs ONE
  //     proposal, not 1+N. Field batches on an ALREADY-approved kind collapse
  //     to one click under `proposals.batchApprove`: both approve doors share
  //     `dispatchProposalApproval` (execution-registry.ts), so every registered
  //     executor — `property_def/create` included — batch-approves.
  //   • A package/template apply is gated ONCE, as a whole: it is filed as one
  //     workspace write (`proposeTemplateApply` → `checkPermissionOrPropose`,
  //     `workspace.create` / `workspace.update`, services/template-apply/
  //     propose.ts). Once that write is allowed or approved, the definition
  //     engine (routers/workspaces/definition-engine.ts) and the materializer
  //     (jobs/materializer.ts) call `ProfileRepository.create` directly, so an
  //     install that mints 20 profiles files ONE proposal, never one per
  //     profile.
  //   • Executors already exist for every removed create key —
  //     `profile/create`, `property_def/create` — so approval materializes
  //     through the same helper as the direct-apply branch.
  //   • Widening back is USER-EDITABLE without a code change for
  //     `property_def.create`: a `governance_rules` row at action granularity
  //     (rung 2.8) can say `auto` for a trusted agent. `profile.create` is
  //     floored at rung 2.08 (see AGENT_SCHEMA_DEFINITION_EVENT_KEYS).
  //   • `profile.update` / `property_def.update` were additionally DEAD keys:
  //     no call site passes those (subjectType, action) pairs to
  //     `checkPermissionOrPropose` today, so removing them changes no live
  //     behavior — it removes a latent default-allow that would silently apply
  //     the moment someone wires those gates.
  "entity.create",
  "entity.update",
  "document.create",
  "relation.create",
  "terminal.read_logs",
  // NOTE — `channel.create` and `playbook.create` are DELIBERATELY NOT here.
  // A channel and a playbook are SURFACES, not data: creating one changes what
  // exists in the operator's world (a new room, a new process) in a way they must
  // be able to SEE and ACCEPT — the proposal system is visibility + acceptance,
  // not only governance. So create-NEW of these should route to a proposal even in
  // the permissive tiers ("don't spin up a channel I don't know exists"). RESOLVE
  // of an EXISTING channel is a different action (channel.resolve/ensure/bind) and
  // must stay instant — agent reply / proactive flows that reuse a channel never
  // block.
  //   • playbook.create — ENFORCED: playbooks.ts calls checkPermissionOrPropose
  //     ({subjectType:"playbook", action:"create"}), which reads this list.
  //   • channel.create  — POLICY-ONLY for now: the agent channel-create door (Hub
  //     `resolveOrCreateChannel`) has no governance gate and the builtin verb is
  //     grant-gated (action="run"), so this key isn't consulted yet. Wiring the
  //     create-new→proposal gate on the Hub route (create-vs-resolve + a channel
  //     proposal executor) is a tracked follow-up — see policy.test.ts.
  // Link creates stay instant (they wire existing things, no new durable
  // surface). `automation.create` was removed (D2, 2026-09-14): an agent's
  // automation is a structure write, floored at rung 2.09 — an entry here would
  // be dead for agents and mislabel the platform-defaults list. `tool.create` /
  // `skill.create` were already excluded (they define new EGRESS abilities).
  "link.create",
  // Focus-session lifecycle = non-destructive work-orchestration (open a
  // session, advance its stage, update progress), less sensitive than the data
  // creates above. Auto-approving lets an agent open/advance an event-mode
  // session in the capture channel without a proposal ("capture channel = no
  // proposals"). `focus_session.grant_capability` is DELIBERATELY excluded — it
  // widens a session's egress abilities, so it still routes to a proposal.
  // `focus_session.assign_agent` is excluded for the same kind of reason: an
  // agent putting ANOTHER agent on a roster starts that agent's work, which
  // cannot be called back (see GATE_WRITE_DOORS).
  // delete/archive remain destructive → proposal.
  // ONE carve-out INSIDE `focus_session.update`: an AI update that CARRIES
  // `criteria` is floored to a proposal at rung 2.1 by
  // `isFocusSessionCriteriaUpdate` (api/src/utils/permission-check.ts). Criteria
  // are the session's acceptance CONTRACT, not its orchestration — the agent
  // proposes them, the person validates or rewrites them, and the
  // `focus_session/update` executor applies them on approval. Everything else
  // this key covers (progress, stage, outputs, title, goal) still auto-approves.
  "focus_session.create",
  "focus_session.update",
  "focus_session.stage_changed",
  "playbook.read",
  "tool.read",
  "link.read",
  "capability.read",
  // Kind + Facets (Wave 1B): attaching/updating a role-profile facet on an
  // entity is additive and non-destructive — same trust tier as
  // entity.create/update above. `facet.detach` is ALSO auto-approved here:
  // it is a soft-delete (FacetRepository.detach() never hard-deletes), so a
  // re-attach after an unwanted detach is a normal, idempotent-friendly
  // recovery — no different in reversibility from the entity edits already
  // whitelisted. (Contrast with entity/document DELETE, which stays
  // proposal-gated via DESTRUCTIVE_ACTIONS.)
  "facet.attach",
  "facet.update",
  "facet.detach",
];

/**
 * Actions that always require a proposal — hard floor in decideAgentPolicy
 * (rung 2.5), regardless of ownership / autoApproveFor / DEFAULT_AUTO_APPROVE.
 *
 * Includes `merge` so entity near-duplicate merges (pod hygiene) and channel
 * branch merges can never auto-execute. Format used by the floor is the bare
 * action verb; event keys are `${subjectType}.${action}` (e.g. `entity.merge`).
 */
// The verbs a stored `auto` rule never widens (a public post): defined beside
// the "always" menus' derivation in @synap-core/types, which cannot import
// this engine, so both read ONE list.
export {
  PROPOSE_ONLY_CAPABILITY_INTENTS,
  PROPOSE_ONLY_CAPABILITY_VERBS,
  capabilityVerbAllowsRuleWiden,
} from "@synap-core/types/proposals";

/**
 * THE OUTWARD FLOOR (finding c173cc51, founder 2026-10-30: an act that leaves
 * the company stays a person's yes). A capability run can send, publish or
 * spend outside the pod, and a session grant hands an agent the right to run
 * one (an `auto` exec-mode grant the gate then honours with no rule at all).
 * For these writes a broad `auto` rule (`*`, a glob, a class, or the generic
 * `capability.run` action) never widens: only a rule that NAMES the write
 * does — a capability-target row naming that capability for a run, the exact
 * action for a grant. Applied where every caller resolves a rule
 * (`resolveGovernanceRule`, @synap/database), and again in the engine: 2.8
 * skips a broad `auto` handed in for these keys, and 2.88 proposes them above
 * ownership (3) and the default auto-approve list (8). A `propose` rule still
 * tightens.
 */
export const NAMED_RULE_ONLY_EVENT_KEYS = [
  "capability.run",
  "focus_session.grant_capability",
  // An automation's outward steps, judged under the rules of the agent whose
  // automation it is (`guardAgentOutwardEffect`, @synap/jobs): a webhook or a
  // `fetch` POST, and a channel post into an EXTERNAL channel. Only these
  // guards resolve these keys; the confused-deputy guard on the same keys
  // force-proposes above this rung, so it is unchanged. Since act types they
  // are `send_outside`: rung 2.52 floors them before any rule, named or not.
  "webhook.send",
  "channel_message.send",
] as const;

export function isNamedRuleOnlyWrite(eventKey: string): boolean {
  return (NAMED_RULE_ONLY_EVENT_KEYS as readonly string[]).includes(eventKey);
}

export const DESTRUCTIVE_ACTIONS: readonly string[] = [
  "delete",
  "archive",
  "purge",
  "merge",
];

/**
 * Is `action` destructive (the rung-2.5 floor)? A door files either the bare
 * verb (`delete`) or a compound that names what it acts on (`merge_branch`,
 * renamed from `merge` so its executor key matched): the action is destructive
 * when ANY of its `_`/`.`-separated tokens is a {@link DESTRUCTIVE_ACTIONS}
 * verb. An exact `includes(action)` let `channel.merge_branch` out of every
 * destructive check (rungs 2.5, 3 and 6, `findUnsafeAutoApproveEntries`), so
 * a rule, an `autoApproveFor` glob or an agent-owned space executed it.
 * Every floor and validator reads THIS predicate, never the list directly;
 * `destructive-door-names.test.ts` runs it over every governed door.
 */
export function isDestructiveAction(action: string): boolean {
  return action
    .toLowerCase()
    .split(/[_.]/)
    .some((token) => DESTRUCTIVE_ACTIONS.includes(token));
}

/**
 * The ONE SOURCE of the default daily auto-execute write ceiling (rung 2.56 —
 * governance_ceilings axis `daily_write_count`): `null`, NO CEILING. Consulted
 * by the resolver (`resolveDailyWriteCeiling` in @synap/database) when NO
 * `governance_ceilings` row matches the acting (agent, scope) tuple, so by
 * default rung 2.56 never holds a write: an agent that is trusted to write
 * automatically is not stopped after N writes a day (founder, 2026-10-27 — on
 * that day one agent identity shared by ~20 sessions made 1,116 automatic
 * writes, and the old 500/day default held 83 of them for review). The
 * mechanism stays OPT-IN: a stored row (per agent, per space or pod-wide) sets
 * its own finite `limit_value` and rung 2.56 enforces it exactly as before.
 * The DB column deliberately carries NO default so this constant stays the
 * single source (see the 0236 migration + governance-ceilings.ts header).
 *
 * `null`, never `Infinity`: a limit is stored in an integer column and sent as
 * JSON, and neither holds an infinity.
 *
 * Not touched by this default: the floors (rungs 2, 2.1, 2.5, 2.6), the
 * pending-proposal cap (`pending_proposal_cap`) and the irreversible-send cap
 * (`worker_irreversible_sends_daily`, tighten-only).
 *
 * NOTE — distinct from the pod-hygiene near-dup scanner's
 * `MAX_PROPOSALS_PER_USER_PER_DAY` (packages/jobs): that caps how many MERGE
 * PROPOSALS one HUMAN user's nightly scan may FILE; this caps how many WRITES one
 * AGENT may AUTO-EXECUTE. Different population (proposals filed vs writes
 * executed), principal (user vs agent), and axis — NOT the same concept, so they
 * are deliberately NOT consolidated.
 */
export const DEFAULT_DAILY_WRITE_CEILING: number | null = null;

/**
 * The SYSTEM ceiling on irreversible sends (`messaging.external.send`,
 * `provider.action` — every key {@link isReversibleWrite} answers `false` for)
 * ONE stage worker enablement may make per UTC day (work model L4). Past it,
 * the worker starts no new run (`volume_ceiling`, `@synap-core/types/workers`)
 * — even when the sends would be approved or auto-executed.
 *
 * The DEFAULT of the `worker_irreversible_sends_daily` ceiling axis (0330),
 * which is TIGHTEN-ONLY ({@link TIGHTEN_ONLY_CEILING_AXES}): a person can lower
 * it for one worker, never widen it past this. Send-volume caps are a platform
 * limit (every sales tool ships one), and a runaway worker is exactly the case
 * where the person is not watching.
 */
export const WORKER_IRREVERSIBLE_DAILY_CEILING = 50;

/**
 * LinkedIn connection requests ONE connected LinkedIn account may send per UTC
 * day, through every door (the channel send door and a verb's provider call).
 * Past it, the send is HELD and goes the next day
 * (`services/channels/linkedin-account-limits.ts`). The default of the
 * `linkedin_invitations_daily` axis; a row whose subject is the account
 * (`messaging_account` + its row id) sets another value for that account.
 */
export const LINKEDIN_INVITATIONS_DAILY_LIMIT = 20;

/**
 * LinkedIn actions (messages and connection requests together) ONE connected
 * LinkedIn account may make per UTC day. The default of the
 * `linkedin_actions_daily` axis, per account like
 * {@link LINKEDIN_INVITATIONS_DAILY_LIMIT}.
 */
export const LINKEDIN_ACTIONS_DAILY_LIMIT = 50;

/**
 * The spend maximums (`maxSpendCents`) of the compute an agent may start in
 * one UTC day, summed, before a start that would run is proposed instead
 * (0430, `COMPUTE_SPEND_CEILING` in @synap/capability-gate). The default of
 * the `compute_spend_daily_cents` axis: `null`, NO limit (founder, 18 Nov
 * 2026: opt-in per pod, like the daily-write limit). Every start carries its
 * own required maximum whatever this says.
 */
export const DEFAULT_COMPUTE_SPEND_DAILY_CEILING_CENTS: number | null = null;

/**
 * How many of ONE agent's read-only recipe runs (`effect: "read"`, run
 * without the person's approval) may wait or run at once for one person
 * (0467). Past it, the agent's next run asks, as every run did before reads
 * ran freely: nothing else stops a looping agent from queueing hundreds of
 * runs on a computer. The default of the `read_recipe_open_runs` axis
 * (founder, 30 Nov 2026: "Make it a real setting"); a row sets another value
 * per agent, per space or pod-wide.
 */
export const READ_RECIPE_OPEN_RUNS_DEFAULT = 5;

/**
 * THE CAPS FOLD (agent routing W1c, 0330): the fallback value of every
 * `governance_ceilings` axis, in ONE table. A stored row overrides it for its
 * (subject, principal, scope); `resolveCeiling` (@synap/database) is the one
 * reader. `null` = no limit unless a row sets one (`daily_write_count`). `@synap/database` pins this table's key set to the axis enum at
 * compile time (a new axis with no default does not build), and an api
 * tripwire pins the published copies in `@synap-core/types`
 * (`AI_DISPATCH_GUARDRAILS`, `DEFAULT_WORKER_MAX_PENDING_APPROVALS`) equal.
 */
export const CEILING_DEFAULTS = {
  /** No ceiling by default: opt-in per agent / space / pod (a stored row). */
  daily_write_count: DEFAULT_DAILY_WRITE_CEILING,
  /** Base pending-proposal cap; the api multiplies it for a trusted agent. */
  pending_proposal_cap: 10,
  automation_ai_dispatch_per_run: 25,
  automation_ai_dispatch_daily: 50,
  worker_pending_approvals: 20,
  worker_irreversible_sends_daily: WORKER_IRREVERSIBLE_DAILY_CEILING,
  linkedin_invitations_daily: LINKEDIN_INVITATIONS_DAILY_LIMIT,
  linkedin_actions_daily: LINKEDIN_ACTIONS_DAILY_LIMIT,
  /** No ceiling by default: opt-in per pod (a stored row). */
  compute_spend_daily_cents: DEFAULT_COMPUTE_SPEND_DAILY_CEILING_CENTS,
  read_recipe_open_runs: READ_RECIPE_OPEN_RUNS_DEFAULT,
} as const;

/**
 * Axes a stored row may only LOWER, never raise past its default: the
 * irreversible-send cap stays a platform limit (see
 * {@link WORKER_IRREVERSIBLE_DAILY_CEILING}) — a person can tighten it for one
 * worker, never widen it.
 */
export const TIGHTEN_ONLY_CEILING_AXES = [
  "worker_irreversible_sends_daily",
] as const satisfies ReadonlyArray<keyof typeof CEILING_DEFAULTS>;

/**
 * The three gov-config stores the unified `settings.update` door can target.
 */
export type GovConfigStore =
  "governance_rules" | "governance_ceilings" | "config_settings";

/**
 * How consequential a `settings.update` is — the settings-door analogue of the
 * ACTION floors (DESTRUCTIVE_ACTIONS / ADMIN_ACTIONS). Unlike those, which key
 * on the bare action verb, a settings change's consequence lives in WHAT it
 * sets (a rule widening to `auto` loosens; tightening to `propose` does not),
 * so it is classified from the (store, op, spec) tuple.
 *
 *   loosening  — the agent becomes MORE autonomous (raise a ceiling, widen a
 *                rule to auto, guideline posture:auto, or remove any guard).
 *                Always a human decision → PROPOSE.
 *   tightening — the agent becomes LESS autonomous (rule → propose). Safe → AUTO.
 *   benign     — no autonomy change (guideline text). AUTO for a trusted agent,
 *                else propose (trust is resolved by the I/O caller, not here).
 *
 * Safe by default: anything the classifier cannot confidently call tightening
 * or benign is `loosening` (→ propose). Over-classifying as loosening only costs
 * a review; under-classifying (auto-applying a loosening) would be the bug.
 */
export type SettingSensitivity = "loosening" | "tightening" | "benign";

export function classifySettingSensitivity(input: {
  store: GovConfigStore;
  op: "set" | "revoke";
  spec?: { verdict?: string; posture?: string; podSetting?: unknown };
}): SettingSensitivity {
  const { store, op, spec } = input;
  // Removing a stored guard/rule/guideline changes what auto-applies — always a
  // human decision (a revoke can loosen OR tighten depending on the row, so the
  // safe answer is propose).
  if (op === "revoke") return "loosening";

  switch (store) {
    case "governance_ceilings":
      // A ceiling is a limit; setting/raising one loosens the agent's guard.
      return "loosening";
    case "governance_rules":
      // A rule set to `auto` widens auto-approve (loosens); `propose` tightens.
      return spec?.verdict === "auto" ? "loosening" : "tightening";
    case "config_settings":
      // A pod number the governance reads (a freshness window, an evidence
      // count) changes what applies without a person: always the person's.
      if (spec?.podSetting !== undefined) return "loosening";
      // A guideline with posture:auto would auto-apply (loosens); plain text is
      // benign guidance.
      return spec?.posture === "auto" ? "loosening" : "benign";
    default:
      // Unknown store at runtime — err toward the human (propose).
      return "loosening";
  }
}

/**
 * Administrative actions that ALWAYS require a proposal, regardless of
 * auto-approve overrides, the writesRequireProposal flag, or the whitelist.
 * Even a twin agent (writesRequireProposal=false) must propose these.
 */
/**
 * ⚠️ THE INVARIANT — READ BEFORE EDITING EITHER LIST BELOW.
 *
 * Every entry is an `${subjectType}.${action}` EVENT KEY, matched by EXACT
 * EQUALITY at rung 2 (`ADMIN_ACTIONS.includes(eventKey)`). The key is composed
 * from the RAW gate arguments — `permission-check.ts:1186` builds
 * `${subjectType}.${action}` BEFORE the trailing-`s` singularization at
 * `:1764`, so the raw spelling a call site passes is the spelling that must
 * appear here.
 *
 * `matchesActionPattern` / `findMatchingPattern` (the `subject.*` glob helpers)
 * are a DIFFERENT function and are NOT used at rung 2. There is no globbing and
 * no pluralization forgiveness here.
 *
 * ⇒ A wrong string is INVISIBLE. It does not error, does not warn, does not
 * log — it simply never fires, and the admin hard floor silently does not apply
 * to that write. That is exactly what happened: `member.updateRole`,
 * `member.remove`, `member.invite` and `apiKey.revoke` named doors that do not
 * exist (the real gates pass `workspaceMember` + `add`/`remove`/`updateRole`
 * and `apiKey` + `delete`), and `workspace.delete` missed because
 * `routers/workspaces.ts` passes the PLURAL `"workspaces"`. Four admin writes —
 * adding a member, removing one, changing a role, deleting an API key — were
 * not floored at all.
 *
 * The fix is structural, not just textual: {@link ADMIN_ACTIONS_LIVE} is typed
 * as {@link GateEventKey}, derived from `GATE_WRITE_DOORS`, so an entry naming
 * no real gate door is now a COMPILE ERROR. Anything that cannot be typed that
 * way goes in {@link ADMIN_ACTIONS_RESERVED} with a reason — never silently
 * into the live list.
 */

/**
 * Admin floors that correspond to a REAL gate door. Type-checked against
 * `GATE_WRITE_DOORS`: a typo, a renamed subject, or a singular/plural slip is a
 * compile error rather than a floor that quietly stops firing.
 *
 * BOTH SPELLINGS are listed wherever a subject could reasonably be passed
 * either way. Listing both is free and strictly tightening; listing one is how
 * `workspace.delete` came to miss a door that has existed all along.
 */
export const ADMIN_ACTIONS_LIVE: readonly GateEventKey[] = [
  // `routers/workspaces.ts` passes the PLURAL; the MCP + hub-protocol doors
  // pass the singular. Both reach rung 2 with their own raw spelling.
  // `workspaces` (plural) is the ONLY plural subjectType any gate actually
  // passes (`routers/workspaces.ts:75,467,776`) — verified by enumerating
  // every `subjectType: "<...>s"` in the routers. The eventKey is composed
  // from the RAW subjectType (`permission-check.ts:1156,1224`); the
  // singularization at `:1794` applies only to the proposal's `targetType`,
  // NOT to this match. So every other plural spelling would be a dead entry
  // naming a door that does not exist — which is the exact defect this list
  // was just corrected for. Add a spelling ONLY after grepping for its gate.
  "workspace.update",
  "workspaces.update",
  "workspace.delete",
  "workspaces.delete",
  // Membership. Real gates: `routers/workspaces/invites.ts` — `workspaceMember`
  // + add / remove / updateRole. (The old `member.*` spellings never matched;
  // they are retained in ADMIN_ACTIONS_RESERVED below.)
  "workspaceMember.add",
  "workspaceMember.remove",
  "workspaceMember.updateRole",
  // Project membership. Real gate: `routers/relations.ts` —
  // `grantAnchorMembership` passes `subjectType: "projectMember"` +
  // `action: "create"` (door `projectMember/create` in GATE_WRITE_DOORS).
  // Granting a person membership on a project is a SCOPE CHANGE: it widens
  // that user's read floor across every workspace the project exposes
  // (`exposureMemberWhere`). LATENT FLOOR GAP, not a live leak — the action
  // already defaults to `propose` at rung 9 today; the defect is that without
  // this floor a rung-2.8 governance rule or the rung-8 default list
  // could widen it to auto-execute, which this file's own invariant forbids
  // for a scope change. No `.remove` / `.updateRole` gate exists (the
  // repository methods have zero gate call sites) — those spellings are in
  // ADMIN_ACTIONS_RESERVED below.
  "projectMember.create",
  // Exposure edges. Real gate: `routers/relations.ts` — `exposeToAnchor`
  // passes `subjectType: "relation"` + `action: "expose"` (door
  // `relation/expose`). An exposure edge (`visible_to` / `belongs_to_project`)
  // widens who can read the exposed object — the same SCOPE CHANGE as
  // `projectMember.create`, so no rule or `autoApproveFor` entry (e.g.
  // `relation.*`) may lift it to auto-execute.
  "relation.expose",
  // Sharing (Sites W2). Real gate: `services/sharing/share-service.ts` —
  // `shareResource` passes `subjectType: "share"` + `action: "create"` (door
  // `share/create`) for every owner share door: tRPC `shares.share`, Hub REST
  // `POST /shares`, and the `relations.exposeToAnchor` alias. A share exposes a
  // record to a project's guests or mints a LINK that redeems into a guest
  // membership — the same SCOPE CHANGE as `projectMember.create`. Floored HERE
  // (rung 2, above rules 2.8 / DEFAULT_AUTO_APPROVE 8) so an
  // agent's share is ALWAYS a proposal: no `governance_rules` row (`*`,
  // `relation.*`, `entity.*`, `share.create` itself) can widen it. A human owner
  // never reaches this engine, so the owner share stays direct.
  "share.create",
  // Agent capability grants — `routers/agent-users.ts`.
  "agent.updateCapabilities",
  // API keys. `apiKey.create` was already correct; the DELETE door is spelled
  // `delete`, never `revoke` (`routers/api-keys.ts`).
  "apiKey.create",
  "apiKey.delete",
  // AI providers. Real gates: `hub-protocol/rest/ai-providers.ts` — subjectType
  // "aiProvider" + create / update / delete. An ai_providers row carries the
  // `baseUrl` every IS prompt is sent to, so changing one is a SCOPE CHANGE over
  // pod-wide data egress, not an ordinary content write: it can redirect every
  // future prompt (and whatever pod context the agents inject) to an arbitrary
  // host. Placing it here puts it BELOW the rung-2 ADMIN floor, so no rung-2.8
  // governance rule and no rung-8 default entry can widen it to
  // auto-execute for an agent — approval stays human, by construction.
  "aiProvider.create",
  "aiProvider.update",
  "aiProvider.delete",
  // Workspace RESTORE (R8a). Real gate: `routers/workspaces.ts` `archive`
  // with `restore: true` passes the PLURAL `workspaces` + `restore`. Un-hiding
  // a workspace is a lifecycle change in the same class as `workspace.update`
  // (above), so an agent always proposes. ARCHIVE needs no entry here — it is
  // the bare `archive` verb, already hard-floored at rung 2.5
  // (DESTRUCTIVE_ACTIONS).
  "workspace.restore",
  "workspaces.restore",
  // Shared-profile access grant (R8a). Real gate: `routers/profiles.ts`
  // `grantAccess` passes `profile` + `grant_access`. It widens which
  // workspaces may see and use a kind — a SCOPE CHANGE like `relation.expose`,
  // so no rule / autoApproveFor entry may lift it to auto-execute.
  "profile.grant_access",
  // A kind's scope change (D13). Real gate: `services/profiles/change-kind-scope.ts`
  // passes `profile` + `change_scope`. Sharing a kind with other spaces, or
  // making its records pod-wide, is the same SCOPE CHANGE as `grant_access`;
  // approval replays `profiles.update`, so the owner / pod-admin gate re-runs.
  "profile.change_scope",
  // Vault redeem grant. Real gate: `hub-protocol/rest/vault.ts`
  // POST /vault/secrets/:id/grant passes `vault` + `grant`. It hands a
  // principal the ability to read a secret's plaintext — a SCOPE CHANGE over a
  // credential, so no rule / autoApproveFor entry may lift it for an agent.
  "vault.grant",
  // RBAC roles. Real gate: `routers/roles.ts` passes `role` + create /
  // update. A role IS the permission table (which actions each member of a
  // space may take), so writing one is a SCOPE CHANGE over every member that
  // holds it: an admin act that asks in every pod mode (founder, 17 Dec 2026).
  // Before, its reach read `schema`, so the optimistic pod's `@internal` row
  // would have applied an agent's role write with no person asked.
  "role.create",
  "role.update",
];

/**
 * Admin floors for doors that DO NOT EXIST as gate call sites today.
 *
 * They are deliberately kept: removing a floor is the one direction this list
 * must never move, and if such a door ever ships it inherits the floor on day
 * one instead of arriving ungoverned. They are OUT of the typed list because
 * they cannot be typed — and being out of it is the honest signal that they
 * currently match nothing.
 *
 * Verified 2026-08-19 against every `checkPermissionOrPropose` call site: none
 * of these keys is produced by any live gate.
 */
export const ADMIN_ACTIONS_RESERVED: readonly string[] = [
  // Superseded spellings — the real doors are the `workspaceMember.*` entries
  // above. Kept only so a future `member`-subject door cannot slip through.
  "member.updateRole",
  "member.remove",
  "member.invite",
  // Project membership removal / role change. `ProjectMemberRepository` has
  // `.remove()` and `.update()`, but NO gate call site passes
  // `subjectType: "projectMember"` with either action today — so these cannot
  // be typed and are reserved, inheriting the floor the day such a door ships.
  "projectMember.remove",
  "projectMember.updateRole",
  // No agent lifecycle door goes through the gate today (only
  // `agent.updateCapabilities`, which IS live above).
  "agent.create",
  "agent.delete",
  "agent.updateRole",
  "agent.update",
  // The api-keys router exposes create / update / delete — never revoke or
  // rotate. NOTE: `apiKey.update` IS a real door and is NOT floored; whether it
  // should be is a policy decision, not a drift fix, so it is left alone here.
  "apiKey.revoke",
  "apiKey.rotate",
  // No gate door for any of these subjects exists yet.
  "intelligence.connect",
  "intelligence.disconnect",
  "trustedIssuer.create",
  "trustedIssuer.delete",
  "connector.connect",
  "connector.disconnect",
  // Marketplace publish. NO pod-side publish door exists: every live publisher
  // holds the USER'S OWN Control Plane credential and POSTs straight to the CP
  // — the browser via `cpFetch` (browser/…/PublishWizard.tsx), the CLI via its
  // `synap login` session token (synap-cli/src/lib/cp-packages.ts
  // `publishPackage`), the catalog via `synap catalog publish --official`
  // (synap-app/packages/workspace-templates/scripts/catalog-lib.mjs), and an
  // AGENT via the CP's own MCP tool `market_publish`
  // (synap-control-plane-api/src/routes/mcp.ts). None of them traverses pod
  // governance, and the pod holds no CP user credential to publish with (the
  // `TODO(identity-seam)` in services/capabilities/marketplace-install.ts).
  //
  // Reserved rather than live BECAUSE of that absence — it can name no pod
  // gate door, so it cannot be typed into ADMIN_ACTIONS_LIVE. It is reserved
  // rather than omitted because publishing is OUTWARD-FACING and effectively
  // irreversible: the catalog is public, the version is content-derived, and
  // the soft-delist (`PATCH /api/packages/:slug` → `isPublic:false`) does not
  // un-distribute what was already fetched. The agent-facing door that exists
  // (`market_publish`) is governed by the CP, not here: the CP is where an
  // official-vendor publish off the catalog door must be refused. This floor
  // becomes LOAD-BEARING the moment a POD-side publish door lands — without it
  // a rung-2.8 `governance_rules` row or a rung-8 default entry could
  // auto-execute a public, permanent write. That is the same LATENT FLOOR GAP
  // reasoning as `projectMember.create` above.
  //
  // BOTH SPELLINGS, per this file's own precedent: the composed event key takes
  // the RAW subjectType, and listing one spelling is how `workspace.delete`
  // came to miss a door that had existed all along.
  "package.publish",
  "packages.publish",
];

/**
 * Administrative actions that ALWAYS require a proposal, regardless of
 * auto-approve overrides, the writesRequireProposal flag, or the whitelist.
 * Even a twin agent (writesRequireProposal=false) must propose these.
 *
 * The concatenation of {@link ADMIN_ACTIONS_LIVE} and
 * {@link ADMIN_ACTIONS_RESERVED} — consumers are unchanged.
 */
export const ADMIN_ACTIONS: readonly string[] = [
  ...ADMIN_ACTIONS_LIVE,
  ...ADMIN_ACTIONS_RESERVED,
];

/**
 * HUMAN GATES — writes whose ENTIRE PURPOSE is that a person says yes.
 *
 * These are not "sensitive writes that should usually be reviewed". They are
 * writes that carry NO value at all unless a human made the call: the server-side
 * dev loop files `dev.plan_approval` before it writes code and
 * `dev.deploy_approval` before it ships, and an agent that could auto-approve
 * either one has simply deleted the gate while leaving the paperwork behind.
 *
 * WHY A SEPARATE LIST FROM {@link ADMIN_ACTIONS}. Both floor at "always propose",
 * but they answer different questions and must be readable apart: ADMIN names
 * writes that change WHO CAN DO WHAT (membership, keys, capabilities), and a
 * future policy could reasonably argue about one of its entries. A human gate is
 * definitionally unwidenable — the day one of these auto-approves, the feature it
 * belongs to is broken, not merely loosened. Merging the two lists would let a
 * later "relax an admin floor" edit silently take a dev gate with it.
 *
 * SAME MATCHING CONTRACT AS ADMIN_ACTIONS — exact equality on the
 * `${subjectType}.${action}` event key composed from the RAW gate arguments. No
 * globbing, no pluralization forgiveness. A wrong string here is INVISIBLE.
 *
 * HONEST LIMIT — these keys name NO gate call site today, the same status as
 * {@link ADMIN_ACTIONS_RESERVED}: the dev-approval doors file their proposal
 * DIRECTLY (`createDevApprovalProposal` → `createEventBackedProposal`), so they
 * never reach `decideAgentPolicy` and this floor is defence in depth, not the
 * live protection. It is here so that the day someone routes a dev approval
 * through the gate — or through `checkAutomationWriteOrPropose` — it arrives
 * floored on day one instead of inheriting rung 8's auto-execute. That is the
 * exact failure mode `workspace.delete` had for months.
 */
export const HUMAN_GATE_EVENT_KEYS: readonly string[] = [
  "dev.plan_approval",
  "dev.deploy_approval",
  "focus_session.plan_approval",
  "focus_session.deploy_approval",
  // The direct doors are `focus_session/dev.plan_approval` and
  // `focus_session/dev.deploy_approval`. A gate composes
  // `${subjectType}.${action}`, so the event key is
  // `focus_session.dev.deploy_approval`. That is the spelling a stored
  // autoApproveFor row uses. The shorter keys above stay: this list never
  // shrinks, and a call site that passes action `deploy_approval` still floors.
  "focus_session.dev.plan_approval" satisfies DirectProposalEventKey,
  "focus_session.dev.deploy_approval" satisfies DirectProposalEventKey,
  // A cleanup pack NEVER auto-applies (founder, 2026-09-14). Packs are filed
  // directly (`insertPendingProposal`, pod-hygiene cron) and never reach this
  // engine, so no rule matches one today; flooring the key is what makes
  // `nonWidenableFloorFor` refuse "Make a rule from this" in
  // `governanceRules.create`, and keeps a rule inert if a pack ever routes
  // through the gate. Typed against the direct-door vocabulary.
  "pod_hygiene.cleanup_pack" satisfies DirectProposalEventKey,
  // The update pack is the same shape (one review over N items) and is
  // `forcePropose`d at its one door; flooring it keeps a rule inert here too.
  "entity.update_pack" satisfies GateEventKey,
  // The same shape for removals: one review over up to 10,000 records.
  "entity.delete_pack" satisfies GateEventKey,
  // An agent's proposal to organise a person's Library (founder 2026-10-18:
  // an agent only PROPOSES Library organisation). Its door also passes
  // `forcePropose`; flooring the key here keeps any rule, whitelist or future
  // door that forgets the flag from executing it, and refuses "Make a rule
  // from this" for it.
  "library.organize" satisfies GateEventKey,
  // D7 — the pod owner's consent to a trusted issuer's (the Control Plane's)
  // request for scopes beyond its pinned grant. Its whole value is that a
  // person said yes: filed directly at boot (`syncTrustedIssuerScopeRequest`),
  // never through the gate, and floored so no rule or list can ever resolve it.
  // Both spellings: the direct-door key (typed — its proposalType is dotted,
  // so the composed key repeats the subject) and the subject + verb key a gate
  // or a "make a rule from this" would compose.
  "trusted_issuer.trusted_issuer.widen_scopes" satisfies DirectProposalEventKey,
  "trusted_issuer.widen_scopes",
  // CREDENTIAL WIDENINGS (ticket 370ee329). Each write below is approved by an
  // executor that declares `widensCredential`: approving it is a person's act
  // on the console, after a fresh sign-in (`assertFreshAuthentication`). A
  // rule that executed it would skip both, so no rule may (tripwire
  // `credential-writes-are-floored`, derived from the executors). An agent
  // never installs on a computer by itself (decision c78d8bcf): its install
  // ask reaches the gate, so this floor is live for it.
  "installation.request" satisfies GateEventKey,
  // An agent adding or changing a capability's credential always asks the
  // person (founder rule: an AI that connects something files a proposal).
  "capability.add_credential" satisfies GateEventKey,
  "capability.update_credential" satisfies GateEventKey,
  // Filed directly today (`createPendingProposal` / `insertPendingProposal`),
  // so these never reach the engine: the floor holds the day one does, and
  // refuses "Make a rule from this" for them.
  "app.connect" satisfies GateEventKey,
  "agent.connect" satisfies DirectProposalEventKey,
  "vault.vault.request" satisfies DirectProposalEventKey,
  "capability.capability.install" satisfies DirectProposalEventKey,
  "capability.capability.update" satisfies DirectProposalEventKey,
  "webhook.inbound_source.connect" satisfies DirectProposalEventKey,
  // Gate doors, live for an agent (founder, 21 Nov 2026, wave 9563b6f7): an
  // agent's tool can carry a credential (`credentialRef`), and adopting a
  // template into a space installs its capabilities. Each is a proposal
  // whatever rule or preset says, like an install since #1200 (findings
  // cdc41c35, 61ed6cb5).
  "tool.create" satisfies GateEventKey,
  "workspace.adopt" satisfies GateEventKey,
  // CONNECT ACTS (founder decision 2, permission wave 19 Dec 2026: connect,
  // share and member acts by an AI are always a proposal the person
  // approves, never a refusal). The AI preset now HOLDS them
  // (`AI_PRESET_ALWAYS_ASKS`, @synap-core/types/grants), so this floor is
  // what keeps them asking: wiring a room to an outside service, unwiring
  // it, opening an outside conversation. Sharing and membership are already
  // floored at rung 2 (ADMIN_ACTIONS_LIVE), connecting an app above.
  "channel.bind" satisfies GateEventKey,
  "channel.unbind" satisfies GateEventKey,
  "channel.create_external" satisfies GateEventKey,
  // PERSONALITIES (founder, 22 Dec 2026, decision 689e87e9, option A): a
  // personality's instructions are prompt text every agent that wears it
  // follows. An agent may only PROPOSE creating, editing or archiving one;
  // no grant, rule, posture or optimistic pod (`@internal`) applies it.
  "personality.create" satisfies GateEventKey,
  "personality.update" satisfies GateEventKey,
  "personality.archive" satisfies GateEventKey,
  // WEBSITES A CELL REACHES (founder, 30 and 31 Dec 2026, decision 5085b77b):
  // an agent says which it needs, a person allows them. A site allowed can
  // receive what the cell reads, so no grant, rule, posture or optimistic pod
  // answers for the person.
  "cell.allow_sites" satisfies GateEventKey,
];

/** `${targetType}.${proposalType}` for a direct proposal door. */
type DirectProposalEventKey = DirectProposalDoor extends infer K
  ? K extends `${infer S}/${infer A}`
    ? `${S}.${A}`
    : never
  : never;

/**
 * ARBITRARY CODE EXECUTION — doors that hand an agent a shell, not a record.
 *
 * `POST /api/hub/commands/execute` runs `execFileSync("/bin/sh", ["-c", cmd])`
 * INSIDE the API container, guarded only by a regex denylist. That is not a
 * write to a row: it is the SUPERSET of every other door in this file. Anything
 * that can run a shell there can read the database, mint an API key, edit
 * membership and rewrite the governance rules that were supposed to constrain
 * it — so no rung below may ever resolve it to "execute".
 *
 * WHY ITS OWN LIST, not `DESTRUCTIVE_ACTIONS`. That floor (rung 2.5) matches the
 * ACTION VERB (`isDestructiveAction(action)`). Adding `"execute"`
 * there would also floor `automation.execute` and `capability.execute` — two
 * real, high-traffic gate doors (`GATE_WRITE_DOORS["automation/execute"]`;
 * `guardProducerEffect` in packages/jobs) — forcing every automation run to a
 * human proposal. The dangerous thing here is the SUBJECT (a shell), not the
 * verb, so the floor must be keyed on the EVENT KEY.
 *
 * WHY ITS OWN LIST, not {@link ADMIN_ACTIONS_LIVE} or {@link HUMAN_GATE_EVENT_KEYS}.
 * Same reasoning that already split those two apart: ADMIN names writes that
 * change WHO CAN DO WHAT, and its own docblock concedes "a future policy could
 * reasonably argue about one of its entries" — this is not an entry anyone may
 * argue about. A human gate is paperwork whose value IS the yes; a shell is a
 * capability escape. Keeping them separate means a later "relax an admin floor"
 * edit cannot take arbitrary code execution with it, and the review UI gets a
 * distinct `reasonCode` to render.
 *
 * SAME MATCHING CONTRACT as the two lists above — exact equality on the
 * `${subjectType}.${action}` event key composed from the RAW gate arguments. No
 * globbing, no pluralization forgiveness. Typed as {@link GateEventKey} so a
 * string naming no real door is a COMPILE ERROR rather than a floor that
 * silently never fires.
 */
export const ARBITRARY_EXECUTION_EVENT_KEYS: readonly GateEventKey[] = [
  "command.execute",
];

/**
 * AGENT-DEFINED SCHEMA — an agent minting a new KIND or ROLE always proposes (D6).
 * A profile row defines what the pod IS: a kind is pod-wide by default, so one
 * agent's `synap_define_kind` changes the vocabulary every workspace chooses from.
 *
 * WHY ITS OWN LIST, not ADMIN_ACTIONS: admin names writes that change WHO CAN
 * DO WHAT. A kind changes WHAT EXISTS — a different question, and a distinct
 * `reasonCode` lets the review UI say so. HUMANS NEVER REACH THIS: the engine
 * runs only for an agent principal (and the anonymous AI-source path), so a
 * human define stays exactly as it was.
 *
 * Both roles and kinds land on the one `profile.create` door
 * (`synap_define_kind` / `synap_define_role` alias it). SAME MATCHING CONTRACT
 * as the lists above — exact equality on the RAW event key, typed as
 * {@link GateEventKey} so a string naming no real door is a compile error.
 */
export const AGENT_SCHEMA_DEFINITION_EVENT_KEYS: readonly GateEventKey[] = [
  "profile.create",
  "profiles.create",
];

/** Gate doors on the subjects that carry the pod's STRUCTURE. */
type StructureDoor = Extract<
  GateWriteDoor,
  `${"automation" | "cell" | "playbook" | "profile" | "widget" | "workspace"}/${string}`
>;

/**
 * AGENT STRUCTURE WRITES — an agent adding to what the pod DOES or how it is
 * ORGANISED proposes (D1/D2): a workspace, a cell definition or placement, a
 * renderer promotion, a playbook, an automation or its activation. The pod's
 * own switches yield the floor (`floorsYield`: an optimistic pod); no rule does.
 * The narrow doors (Raycast, claude.ai) expose these, so the pod decides
 * before any door does.
 *
 * Sibling of rung 2.08 with the same guarantees (above rules 2.8, ownership 3,
 * DEFAULT_AUTO_APPROVE 8; humans never reach the engine). Its
 * own `reasonCode` because the review copy differs from "a kind or role".
 *
 * CLASSIFIED, not listed: every gate door on a structure subject must appear
 * here, so a new `cell/…` or `automation/…` door nobody classified does not
 * compile. The floored event keys below are DERIVED from this map.
 */
export const AGENT_STRUCTURE_DOOR_CLASS = {
  "automation/activate": "floored",
  "automation/create": "floored",
  // Editing (or pausing) an automation changes what runs later with the
  // person's authority.
  "automation/update": "floored",
  "cell/create": "floored",
  "cell/define": "floored",
  // Installing a marketplace cell type, or retiring one (soft-delete of the
  // `widget_definitions` row): what the pod can draw, for every view that uses it.
  "cell/install": "floored",
  "cell/retire": "floored",
  "cell/allow_sites": "other-floor", // 2.05 human gate (what a frame reaches)
  "playbook/create": "floored",
  "playbook/promote": "floored",
  // Editing a playbook can switch on its schedule activator, which compiles an
  // ACTIVE cron rule.
  "playbook/update": "floored",
  // Choosing who runs a playbook for the person from now on (run choice v3,
  // decision D7): an agent or a third-party app may ASK, the person approves it
  // once; a person's own choice never reaches the engine.
  "playbook/set_run_choice": "floored",
  // Promoting a cell to a kind's renderer changes how every entity of it renders.
  "profile/renderer.set": "floored",
  // The second writer of `widget_definitions` — a cell definition by another name.
  "widget/register": "floored",
  "workspace/create": "floored",
  // Already behind another non-widenable floor.
  "automation/archive": "other-floor", // 2.5 destructive
  "automation/delete": "other-floor", // 2.5 destructive
  "playbook/archive": "other-floor", // 2.5 destructive
  "profile/create": "other-floor", // 2.08
  "workspace/delete": "other-floor", // 2 admin
  "workspace/update": "other-floor", // 2 admin (also package apply onto a workspace)
  "workspace/archive": "other-floor", // 2.5 destructive
  "workspace/restore": "other-floor", // 2 admin
  "profile/grant_access": "other-floor", // 2 admin (scope change)
  "profile/change_scope": "other-floor", // 2 admin (scope change)
  "workspace/adopt": "other-floor", // 2.05 human gate (credential write, finding 61ed6cb5)
  // Widenable on purpose.
  "automation/execute": "widenable", // runs an automation a person activated
  "cell/update": "widenable", // config patch of an existing placement
  "playbook/run": "widenable", // runs an existing playbook
  // Outside D1/D2 — open questions in plans/reports/door-g.md.
  "workspace/configure_public_projection": "other-floor", // 2.52 irreversible (publish)
  "workspace/declare_source": "widenable",
  // Filling a space's need (0426): which provider every run of the space uses.
  "workspace/bind_need": "widenable",
} as const satisfies Record<
  StructureDoor,
  "floored" | "other-floor" | "widenable"
>;

/** A structure door's event keys, both spellings (as ADMIN_ACTIONS_LIVE). */
function structureDoorEventKeys(door: StructureDoor): GateEventKey[] {
  const slash = door.indexOf("/");
  const subject = door.slice(0, slash);
  const action = door.slice(slash + 1);
  return [`${subject}.${action}`, `${subject}s.${action}`] as GateEventKey[];
}

export const AGENT_STRUCTURE_WRITE_EVENT_KEYS: readonly GateEventKey[] = (
  Object.keys(AGENT_STRUCTURE_DOOR_CLASS) as StructureDoor[]
)
  .filter((door) => AGENT_STRUCTURE_DOOR_CLASS[door] === "floored")
  .flatMap(structureDoorEventKeys);

// ═══════════════════════════════════════════════════════════════════════════
// FLOORS A POD MAY SWITCH
// ═══════════════════════════════════════════════════════════════════════════
/**
 * Two floor families a pod admin may switch from Settings › Approvals, each
 * ONE `governance_rules` class row (principal any, scope pod, action), seeded
 * `propose` (migration 0451), switched like `@reversible`:
 *
 *   `@agent-defines-kinds`    rung 2.08 (an agent defining a kind or role);
 *   `@agent-builds-structure` the create / activate half of rung 2.09 (an
 *                             agent creating a playbook, an automation or a
 *                             workspace, or activating an automation).
 *
 * Switched on (an active `auto` row), the floor YIELDS: the write is decided
 * by the rungs below it, so it may still propose. The row itself never makes
 * a write `auto`: its pattern matches no write at rung 2.8. A revoked,
 * missing or `propose` row keeps the floor. Resolved by the caller
 * (`floorsYield`); this engine stays pure.
 */
export const AGENT_DEFINES_KINDS_CLASS_PATTERN = "@agent-defines-kinds";
export const AGENT_BUILDS_STRUCTURE_CLASS_PATTERN = "@agent-builds-structure";
export const FLOOR_CLASS_PATTERNS = [
  AGENT_DEFINES_KINDS_CLASS_PATTERN,
  AGENT_BUILDS_STRUCTURE_CLASS_PATTERN,
] as const;
export type FloorClassPattern = (typeof FLOOR_CLASS_PATTERNS)[number];

/** The rung 2.09 doors `@agent-builds-structure` yields; every other one stays floored. */
const BUILDS_STRUCTURE_DOORS = [
  "automation/activate",
  "automation/create",
  "playbook/create",
  "workspace/create",
] as const satisfies readonly StructureDoor[];

export const AGENT_BUILDS_STRUCTURE_EVENT_KEYS: readonly GateEventKey[] =
  BUILDS_STRUCTURE_DOORS.flatMap(structureDoorEventKeys);

/**
 * Does this write make an executable HTML page? Read from the write's own
 * data (pure, no I/O), the ONE classification every gate uses for
 * {@link AgentPolicyInput.agentHtmlPage}:
 *   - `document/create` with `type: "html"` (every html document door, the
 *     html-embed cell doors included: they write the page through it);
 *   - `surface/create` with `body: "html"`;
 *   - `whiteboard/place` whose `resources` hold an `html` resource or an
 *     `artboard-deck` (one page per slide).
 */
export function writesHtmlPage(
  subjectType: string,
  action: string,
  data: Record<string, unknown> | null | undefined
): boolean {
  if (!data) return false;
  if (subjectType === "document" && action === "create") {
    return data.type === "html";
  }
  if (subjectType === "surface" && action === "create") {
    return data.body === "html";
  }
  if (subjectType === "whiteboard" && action === "place") {
    return (
      Array.isArray(data.resources) &&
      data.resources.some((r) => {
        const kind = (r as { kind?: unknown } | null)?.kind;
        return kind === "html" || kind === "artboard-deck";
      })
    );
  }
  return false;
}

/** Which floor family covers this event key, or null. */
export function floorClassOf(eventKey: string): FloorClassPattern | null {
  if (
    (AGENT_SCHEMA_DEFINITION_EVENT_KEYS as readonly string[]).includes(eventKey)
  ) {
    return AGENT_DEFINES_KINDS_CLASS_PATTERN;
  }
  if (
    (AGENT_BUILDS_STRUCTURE_EVENT_KEYS as readonly string[]).includes(eventKey)
  ) {
    return AGENT_BUILDS_STRUCTURE_CLASS_PATTERN;
  }
  return null;
}

/**
 * Filesystem paths ALWAYS blocked for external agent writes, regardless of user
 * approval or workspace settings. Backend enforcement layer (the synap-os skill
 * also enforces these on the agent side as the first line of defence).
 */
export const BLOCKED_FILESYSTEM_PATHS: readonly RegExp[] = [
  /synap[-_]backend/i,
  /synap[-_]intelligence/i,
  /synap[-_]realtime/i,
  /docker-compose/i,
  /\.env(?:\.|$)/,
  /\.env\.local/,
  /\.env\.production/,
  /^\/etc\//,
  /^\/usr\//,
  /^\/bin\//,
  /^\/sbin\//,
  /^\/root\//,
  /^\/sys\//,
  /^\/proc\//,
  /^\/dev\//,
  /private\.key/i,
  /\.pem$/i,
  /id_rsa/i,
  /authorized_keys/i,
];

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export type RequiredPermission = "read" | "write" | "delete" | "manage";

/**
 * Read-only action verbs actually passed into `requiredPermissionFor` across
 * the codebase (search.entities, memory.recall, entity.read, and the explicit
 * "read" verb used by filesystem.read-style checks). Kept as an exported list
 * so the read set and the fail-closed fallback below are provably exhaustive
 * against the same inventory the tests assert on.
 */
const READ_ACTIONS: readonly string[] = ["read", "recall", "entities"];

/**
 * The complete inventoried action-verb vocabulary (see policy.test.ts's
 * INVENTORIED_VERBS for the regenerate recipe). The soft-union parameter type
 * on requiredPermissionFor gives call sites autocomplete + typo detection
 * without breaking dynamic (string-typed) callers — a new verb still compiles,
 * still fail-closes to "write", and should then be added here + to the
 * explicit mapping + the test fixture.
 */
export type KnownGovernanceAction =
  | "read"
  | "recall"
  | "entities"
  | "delete"
  | "delete_pack"
  | "purge"
  | "create"
  | "update"
  | "archive"
  | "restore"
  | "add"
  | "place"
  | "remove"
  | "updateRole"
  | "renderer.set"
  | "attach"
  | "detach"
  | "updateCapabilities"
  | "merge"
  | "create_branch"
  | "create_external"
  | "join"
  | "link"
  | "setState"
  | "execute"
  | "run"
  | "set_run_choice"
  | "grant_capability"
  // An agent handing a session to ANOTHER agent (roster add ≠ itself).
  | "assign_agent"
  // An agent taking ANOTHER agent off a session (roster removal ≠ itself).
  | "remove_agent"
  // One orchestrator started over several running sessions (D5, plan
  // b38bc224): creates it, links and holds each picked session.
  | "orchestrate"
  | "register"
  | "arrange"
  | "invite"
  | "recap"
  | "activate"
  | "declare_source"
  | "configure_public_projection"
  // A space's need filled by a provider (0426, `services/needs`).
  | "bind_need"
  // Work model L2: the `moveStatus` door's lifecycle move (entity.transition).
  | "transition"
  | "write";

/**
 * Map an action verb → the RBAC permission it requires.
 *
 * NOTE: this is the CANONICAL gate's mapping (it includes "place"). The old
 * jobs fork omitted "place" — a silent divergence this consolidation removes by
 * adopting the canonical superset. Automations only emit create/update, so the
 * fork's effective behavior is unchanged.
 *
 * Wave 2F hardening: this used to fall through unmatched verbs to "read" —
 * under-gating any write verb nobody had thought to enumerate yet (RBAC would
 * only require read permission for it). The fallback below now returns
 * "write" instead: a full inventory of every `action` string passed to
 * checkPermissionOrPropose / checkAutomationWriteOrPropose across
 * packages/api and packages/jobs was taken (see policy.test.ts's
 * `INVENTORIED_VERBS` fixture for the regenerate recipe) and every verb found
 * is now listed explicitly below, so the fallback should be unreachable for
 * known call sites — it exists purely as a fail-closed floor for a future verb
 * nobody has enumerated yet. Conservative-by-design: an unrecognized verb now
 * demands "write" (propose/deny for under-privileged agents) rather than
 * silently passing as a read.
 */
export function requiredPermissionFor(
  action: KnownGovernanceAction | (string & {})
): RequiredPermission {
  if (action === "delete" || action === "delete_pack" || action === "purge")
    return "delete";
  if (READ_ACTIONS.includes(action)) return "read";
  if (
    action === "create" ||
    action === "update" ||
    action === "archive" ||
    action === "restore" ||
    action === "add" ||
    action === "place" ||
    action === "remove" ||
    action === "updateRole" ||
    action === "renderer.set" ||
    // Kind + Facets (Wave 1B): facet.attach / facet.update / facet.detach.
    // "detach" is a soft-delete (reversible), so it maps to "write" here, not
    // "delete" — the DESTRUCTIVE_ACTIONS floor in decideAgentPolicy only
    // checks for the literal verbs "delete"/"archive"/"purge", so detach is
    // correctly NOT hard-floored to always-propose.
    action === "attach" ||
    action === "detach" ||
    // Wave 2F additions — every other mutating verb found in the inventory.
    action === "updateCapabilities" ||
    action === "merge" ||
    action === "create_branch" ||
    action === "create_external" ||
    action === "join" ||
    action === "link" ||
    action === "setState" ||
    action === "execute" ||
    action === "run" ||
    action === "set_run_choice" ||
    action === "grant_capability" ||
    action === "assign_agent" ||
    action === "remove_agent" ||
    action === "orchestrate" ||
    action === "register" ||
    action === "arrange" ||
    action === "invite" ||
    // run-session-recap.ts gates the recap write under this verb.
    action === "recap" ||
    // automations.ts: an agent switching an automation on (rung 2.09).
    action === "activate" ||
    // Enterprise-OS Wave 0: declaring a workspace data edge
    // (synap_declare_workspace_source / Hub source-edges) is a governed write.
    action === "declare_source" ||
    // Filling a space's need (0426): the same editor+ floor.
    action === "bind_need" ||
    // Setting a workspace's public-projection config (Hub
    // public-projection door) is a governed write — same editor+ floor.
    action === "configure_public_projection" ||
    // Work model L2: a lifecycle move through the `moveStatus` door.
    action === "transition" ||
    action === "write"
  ) {
    return "write";
  }
  // Fail-closed floor: an unrecognized verb demands "write" rather than
  // silently under-gating as "read". See the doc comment above.
  return "write";
}

/** True if the path matches any always-blocked filesystem pattern. */
export function isBlockedFilesystemPath(path: string): boolean {
  return BLOCKED_FILESYSTEM_PATHS.some((re) => re.test(path));
}

/**
 * Glob match for action patterns: exact, "<subject>.*" prefix, the
 * {@link REVERSIBLE_CLASS_PATTERN} class (every easily-reversible write), or
 * the {@link INTERNAL_CLASS_PATTERN} class (every write that stays inside the
 * pod: the optimistic pod).
 */
export function matchesActionPattern(
  eventKey: string,
  patterns: readonly string[]
): boolean {
  return findMatchingPattern(eventKey, patterns) !== undefined;
}

/**
 * Which whitelist pattern matched this event key (for audit attribution), or
 * undefined if none. Same glob rule as {@link matchesActionPattern} — this is
 * the "which one" companion to that function's "any". Use it instead of
 * re-deriving the glob inline so the matcher lives in exactly one place.
 */
export function findMatchingPattern(
  eventKey: string,
  patterns: readonly string[]
): string | undefined {
  return patterns.find((pattern) =>
    pattern === REVERSIBLE_CLASS_PATTERN
      ? isReversibleWrite(eventKey)
      : pattern === INTERNAL_CLASS_PATTERN
        ? isInternalClassWrite(eventKey)
        : // The own-organise class covers a write only when its DOOR proved the
          // subjects are the agent's own fresh work (`ownWorkOrganise`) — a fact
          // no list can see. `resolveGovernanceRule` matches it with that fact;
          // a whitelist or glob naming it matches nothing.
          pattern === OWN_ORGANISE_CLASS_PATTERN ||
            // A floor switch only lets a floor yield; it never matches a write.
            (FLOOR_CLASS_PATTERNS as readonly string[]).includes(pattern)
          ? false
          : pattern.endsWith(".*")
            ? eventKey.startsWith(pattern.slice(0, -1))
            : eventKey === pattern
  );
}

/**
 * Validate a caller-supplied `autoApproveFor` list for entries that EXPLICITLY
 * name a DESTRUCTIVE action (delete/archive/purge/merge). Used by the write-side
 * gates (agent-users governance PATCH, workspace settings writer) to reject a
 * grant BEFORE it is persisted.
 *
 * Only explicit destructive verbs are rejected — e.g. "delete", "purge",
 * "entity.delete", "document.archive", "entity.merge". Wildcards ("*", "*.*",
 * "entity.*") are ALLOWED: the `decideAgentPolicy` DESTRUCTIVE_ACTIONS hard
 * floor (rung 2.5) is the real backstop — it blocks destructive auto-approval
 * regardless of the whitelist, so no wildcard can ever auto-approve a
 * delete/merge. Rejecting wildcards here (an earlier iteration did) would break
 * the built-in "Crazy" governance preset, whose value is literally `["*"]`. This
 * validator therefore only stops an operator from EXPLICITLY listing a
 * destructive verb — a setting the floor would silently override anyway, so
 * blocking it keeps the config honest.
 *
 * Entries are trimmed + lower-cased before matching. Returns the (original)
 * entries that failed validation (empty = all OK).
 */
export function findUnsafeAutoApproveEntries(
  entries: readonly string[]
): string[] {
  return entries.filter((raw) => {
    const entry = raw.trim().toLowerCase();
    const action = entry.includes(".")
      ? entry.slice(entry.lastIndexOf(".") + 1)
      : entry;
    return isDestructiveAction(action);
  });
}

/** True if the event key is auto-approved by the (possibly overridden) whitelist. */
export function isAutoApproved(
  eventKey: string,
  autoApproveFor: readonly string[] = DEFAULT_AUTO_APPROVE
): boolean {
  return matchesActionPattern(eventKey, autoApproveFor);
}

/**
 * Gate subjectTypes whose GRANT subject is a different word (not just a
 * different spelling): the write door says `focus_session`, the grant catalog
 * and the read hook say `session`.
 */
const GRANT_SUBJECT_FOLDS: Readonly<Record<string, string>> = {
  workspaces: "workspace",
  focus_session: "session",
  // A `knowledge_keys` runbook is a pod-wide DOCUMENT of how-to text
  // (`POST /knowledge`, S6 2026-10-20). Its door exists to be GOVERNED, not
  // granted differently: a key that may create documents may ASK to write one,
  // so keys minted with the AI preset before the door existed keep working
  // (`synap capture --global`).
  knowledgeKey: "document",
  // An attached surface (Surfaces P3) is a View, Document or Cell put on an
  // object: a key that may create or edit views may ASK to make or attach one
  // (the AI preset's `view.create` / `view.update`). The door governs it.
  surface: "view",
};

/**
 * Gate doors whose GRANT is an existing action of their subject — a door that
 * exists to be GOVERNED differently, not to be granted differently.
 *
 * `focus_session/assign_agent` (an agent handing a session to another agent)
 * is a roster UPDATE of the session: any key that may update a session may
 * ASK to hand it on, exactly as it could before the door existed. What the
 * door changes is the governance verdict (propose unless a rule says auto),
 * not who may ask — so a key or agent minted with the AI preset before the
 * door existed is not suddenly refused.
 */
const GRANT_ACTION_FOLDS: Readonly<Record<string, string>> = {
  "focus_session/assign_agent": "update",
  // The other half of the roster: a key that may update a session may ASK to
  // take another agent off it. Its own door, so a rule that lets an agent
  // hand work on never also lets it take work away.
  "focus_session/remove_agent": "update",
  // Starting an orchestrator creates a session and pauses the picked ones: a
  // key that may update sessions may ASK for it; the door proposes.
  "focus_session/orchestrate": "update",
  // The same hand-off, of a GOAL (W3): a key that may update a track may ask
  // to hand it to another agent as a delegate.
  "track/assign_agent": "update",
  // An update pack is N entity updates filed as one review: a key that may
  // update entities may ask for it.
  "entity/update_pack": "update",
  // Its twin for removals: a key that may delete entities may ask for it.
  "entity/delete_pack": "delete",
  // A status move is an ordinary update (founder decision 1, 2026-10-26, pod
  // decision 452726d6): a key or agent that may update a record may ASK to
  // move its status. The status door still governs each move — expectedStatus,
  // humanOnly options, the ladder (`services/lifecycle/move-status.ts`).
  "entity/transition": "update",
  // Putting a role on a record CREATES its facet row; taking it off DELETES it
  // (D1, #134; founder decision 812ee060, 2026-10-28). An app is granted
  // `facet.create` / `facet.delete`; a grant naming the door (`facet.attach`)
  // keeps permitting it (`grantRequestKeys`).
  "facet/attach": "create",
  "facet/detach": "delete",
  // Choosing who runs a playbook is part of running it (run choice v3): the
  // grant that may run it may ask to remember who does.
  "playbook/set_run_choice": "run",
  // Installing a marketplace cell type or retiring one writes the same
  // `widget_definitions` row a define writes: a key that may define a cell may
  // ASK to install or retire one. The doors govern it (both floored, 2.09).
  "cell/install": "define",
  "cell/retire": "define",
  // A key that may define a cell may ASK for the websites it needs.
  "cell/allow_sites": "define",
  // Putting a surface on an object, or taking it off, edits what that object
  // shows (`surface` folds onto `view`, above).
  "surface/attach": "update",
  "surface/detach": "update",
};

/** `relationDef` → `relation_def`, `renderer.set` → `renderer_set`. */
const toGrammarToken = (token: string): string =>
  token
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/\./g, "_")
    .toLowerCase();

/**
 * The grant request key for a gate door or a read-hook subject, in the grant
 * grammar's spelling (lowercase, `_`-joined). ONE fold for every refusing
 * layer — the key grant (api `utils/grant-write-check.ts`), the read hook (api
 * `access/grant-read.ts`) and the agent capability rung (`agentHasCapability`)
 * — so a door the grammar cannot spell (`relationDef`, `apiKey`,
 * `view/updateContent`) is grantable, and the three never disagree.
 */
export function grantRequestKey(
  subjectType: string,
  action: string
): { subject: string; action: string } {
  return {
    subject: GRANT_SUBJECT_FOLDS[subjectType] ?? toGrammarToken(subjectType),
    action: toGrammarToken(
      GRANT_ACTION_FOLDS[`${subjectType}/${action}`] ?? action
    ),
  };
}

/**
 * Every grant request key that permits a gate door: {@link grantRequestKey},
 * then — for a door that folds onto another action — the door's own spelling,
 * so a grant minted naming the door before its fold (`entity.task.transition`,
 * the AI preset's `entity.*.transition`) keeps permitting it. ANY one key
 * suffices. Used by the same refusing layers as `grantRequestKey`.
 */
export function grantRequestKeys(
  subjectType: string,
  action: string
): { subject: string; action: string }[] {
  const folded = grantRequestKey(subjectType, action);
  const named = toGrammarToken(action);
  return named === folded.action
    ? [folded]
    : [folded, { subject: folded.subject, action: named }];
}

/**
 * CBAC: does the agent's capability allowlist permit this event key?
 *
 * An allowlist entry is either a legacy key — exact ("entity.create"),
 * subject wildcard ("entity.*"), "*.*" — or a pattern in the GRANT grammar
 * (`./grants.ts`): `entity.knowledge.create`, `entity.knowledge`, `entity`,
 * `*`. One grammar for keys and agents, so the one grant editor can limit an
 * agent to a kind. `*.*` = `*` (every verb). `subject.*` follows the grant
 * rule (founder decision 2026-10-11): read/create/update/delete only — a gate
 * verb (approve, merge, archive, run, …) must be named (`proposal.approve`).
 * `kind` is the subject's profile slug when the write targets an entity;
 * unknown → only kind-agnostic patterns match.
 */
export function agentHasCapability(
  eventKey: string,
  subjectType: string,
  capabilities: readonly string[],
  kind?: string | null
): boolean {
  if (capabilities.includes(eventKey) || capabilities.includes("*.*"))
    return true;
  if (
    capabilities.includes(`${subjectType}.*`) &&
    (GRANT_ACTIONS as readonly string[]).includes(
      eventKey.slice(subjectType.length + 1)
    )
  )
    return true;
  if (!eventKey.startsWith(`${subjectType}.`)) return false;
  return grantRequestKeys(
    subjectType,
    eventKey.slice(subjectType.length + 1)
  ).some((key) => {
    const req = { ...key, qualifier: kind ?? null };
    return capabilities.some((pattern) => {
      try {
        return patternMatches(pattern, req);
      } catch {
        return false; // not a grant pattern — the legacy check above had its say
      }
    });
  });
}

/** Pure-read actions are exempt from write-governance (capabilities/proposal). */
export function isPureReadAction(
  subjectType: string,
  action: string,
  eventKey: string = `${subjectType}.${action}`
): boolean {
  return (
    action.endsWith(".read") ||
    subjectType === "search" ||
    subjectType === "context" ||
    subjectType === "memory" ||
    eventKey.endsWith(".read") ||
    eventKey === "memory.recall" ||
    /^search\./.test(eventKey) ||
    /^context\./.test(eventKey) ||
    /^memory\./.test(eventKey)
  );
}

// ---------------------------------------------------------------------------
// Per-channel capability grant (multiplayer rooms)
// ---------------------------------------------------------------------------

/**
 * Per-channel capability grant for an AI teammate writing in a multiplayer room.
 * These can only TIGHTEN a teammate's effective grant for this channel, never
 * widen its workspace RBAC.
 */
export interface ChannelCapabilityGrant {
  canDraft: boolean;
  canPropose: boolean;
  canAct: boolean;
}

/** The three outcomes a channel capability grant can force for a write. */
export type ChannelCapabilityDecision = "act" | "propose" | "block";

/**
 * Collapse a per-channel capability grant into a single governance decision.
 * CONSERVATIVE BY DESIGN: absent or all-false grant → "propose", never "act".
 * `canAct` is the only path to "act"; draft-only (no propose, no act) → "block".
 */
export function resolveChannelCapabilityDecision(
  grant: Partial<ChannelCapabilityGrant> | null | undefined
): ChannelCapabilityDecision {
  if (!grant) return "propose";
  if (grant.canAct === true) return "act";
  if (grant.canPropose === true) return "propose";
  return "block";
}

// ---------------------------------------------------------------------------
// The decision ladder
// ---------------------------------------------------------------------------

export interface AgentPolicyInput {
  subjectType: string;
  /** The write action verb (create / update / delete / …). */
  action: string;
  /** The agent's explicit capability allowlist. Empty/absent → unrestricted. */
  agentCapabilities?: readonly string[] | null;
  /** From the agent's metadata — assistant-template agents propose on writes. */
  writesRequireProposal?: boolean;
  /**
   * True when the acting agent is the owner of the target workspace
   * (workspace.linkedAgentId === agentUserId && workspaceType === "agent").
   * Ownership bypasses writesRequireProposal for non-destructive writes.
   * Destructive actions (delete/archive/purge/merge) still propose even for the owner.
   * ADMIN_ACTIONS always propose regardless of ownership.
   */
  isAgentOwnedWorkspace?: boolean;
  /**
   * Effective per-channel capability grant when the write is evaluated inside a
   * multiplayer channel. Absent/undefined → no per-channel tightening.
   */
  channelCapabilities?: Partial<ChannelCapabilityGrant> | null;
  /**
   * The entity profile slug of the write SUBJECT (e.g. "user_observation"),
   * when the write targets an entity. Used by the governance-by-KIND rule:
   * a `user_observation` is governed by the nature of the observation, not by
   * the routing workspace. Absent/undefined → rule does not fire.
   */
  subjectProfileSlug?: string | null;
  /**
   * The write subject's KIND for the capability check (rung 1) when the gate
   * payload carried no `subjectProfileSlug` (an update/delete by id): the
   * resolver reads the stored kind. Never consulted by the by-kind rule, which
   * keeps reading `subjectProfileSlug` alone.
   */
  subjectKind?: string | null;
  /**
   * The kinds of a write over MANY records (an item pack): rung 1 asks for each
   * and refuses when one is outside. Takes the place of the single kind.
   */
  subjectKinds?: readonly (string | null)[] | null;
  /**
   * The `uo_validated` property of a `user_observation` subject. Distinguishes
   * an EXPLICIT observation (user-stated, validated === true → auto-approve)
   * from an INFERENCE (AI-inferred, anything else → propose). Only consulted
   * when `subjectProfileSlug === "user_observation"`.
   */
  subjectUoValidated?: boolean | null;
  /**
   * The capability's resolved approval-state, when this gate call governs a
   * CAPABILITY EXECUTION (tool/skill/command run) rather than a data write.
   * Sourced from the capability read-model's `governance` field (today derived
   * from the tool/skill `approved` column) once it is backed by persisted state.
   * Absent → not a capability run → rung 2.7 no-ops (data-write paths unchanged).
   */
  capabilityGovernance?: "auto" | "propose" | "block" | null;
  /**
   * The run's exec mode from its APPROVAL ROW (decision D2, document b387ca45:
   * a `governance_rules` capability row is the ONLY answer to "may this run
   * without asking?"; a grant means only "may use", and the grant's
   * `exec_mode` column is no longer read since migration 0435). `gateCapabilityExecution`
   * passes `auto` when the best-ranked row for this agent says auto; an "ask
   * first" row or no row never reaches the policy (the gate proposes first).
   * When present it takes precedence over capabilityGovernance in rung 2.7, so
   * an "auto" row still meets rung 7's channel tightening.
   */
  capabilityExecMode?: "auto" | "propose" | null;
  /**
   * Force a PROPOSAL even when the action would otherwise auto-approve. Set by a
   * caller for a scope/identity-bearing write that must always be reviewed
   * (e.g. promoting an entity workspace→pod-wide, or changing its profile TYPE).
   * Honored AFTER the CBAC deny (rung 1) and ADMIN (rung 2) rungs, so a
   * capability-denied or admin action is unaffected, but BEFORE every execute
   * path below. Absent/false → no effect (all existing verdicts unchanged).
   */
  forcePropose?: boolean;
  /**
   * WHY the caller forced it, when the force stands for a MEMBER of a batch:
   * the reason code this same engine gave that member at its own door
   * (`captureGraphMemberVerdict`, the text capture door `capture.execute`).
   * Rung 2.1 then names that reason instead of the generic scope/identity
   * one, which is not true of a batch (a decision captured as accepted read
   * "Changes its kind", finding 6dada149). Words only: read with
   * `forcePropose` alone, it never forces or widens anything. A code that is
   * not a reason is ignored. A single door that forces for a reason of its
   * own passes it here too: the session door's `WITHDRAWS_PERSONS_ASK` (an
   * agent withdrawing a step that waits on the person).
   */
  forcedForMemberReason?: string;
  /**
   * The force is the CONFUSED-DEPUTY GUARD's (`checkAutomationWriteOrPropose`,
   * `@synap/jobs`): a person's automation is about to write because an AI's
   * change fired its trigger, and the write is judged against that AI with
   * `forcePropose`. Rung 2.1 then names `AGENT_SET_OFF_AUTOMATION` instead of
   * the generic scope/identity reason, which is not true of a plain field
   * patch (the "Changes its kind" mislabel, finding 1ea9774b). Words only:
   * read with `forcePropose` alone, it never forces or widens anything.
   */
  setOffAutomation?: boolean;
  /**
   * An agent is CHANGING a focus session's acceptance criteria — the standard
   * its own work is graded against. Same floor as `forcePropose` (rung 2.1:
   * after CBAC and ADMIN, before every execute path), but its OWN reason,
   * `CRITERIA_CHANGE`, so "the agent rewrote its contract" is never filed
   * under scope/identity. The caller sets it only when the criteria actually
   * DIFFER from the stored ones. Absent/false → no effect.
   */
  criteriaChange?: boolean;
  /**
   * The write CREATES something the one duplicate door
   * (`findDuplicateCandidates`) found a possible twin of: a same-kind record
   * or pending proposal with the same name or the same strong identity it
   * could not merge onto. Same floor as `forcePropose` (rung 2.1), its OWN
   * reason, `POSSIBLE_DUPLICATE`: the write is filed anyway and the reviewer
   * decides (keep both, use the existing one, fill its empty fields). Set only
   * by the door's callers, and only for an agent's write (a person's own
   * create is warned, never forced). Absent/false → no effect.
   */
  possibleDuplicate?: boolean;
  /**
   * The write MOVES a thing's lifecycle status (work model L2, W14) — set ONLY
   * by the `moveStatus` door (and the create/attach doors for an initial
   * status, `from` null), classified from the declared option it moves INTO:
   *  - `humanOnly`    → always propose, ABOVE the rules store (rung 2.075):
   *                     no rule can widen a person-only option.
   *  - `intoTerminal` → propose BY DEFAULT (rung 2.85, BELOW the rules store).
   *                     ONLY an `auto` rule that NAMES this write
   *                     (`governanceRuleNamesWrite`, e.g. an exact
   *                     `entity.transition` rule) may widen it — a class
   *                     pattern (`@reversible`), a glob (`entity.*`), `*` or
   *                     a profile-wide rule never does: "nothing publishes
   *                     itself" (W14; proposal 66f24f68 was the hole).
   *  - `outOfTerminal` → the same as `intoTerminal`, in its own words
   *                     (`REOPENS_FINISHED`): taking a finished thing back is
   *                     as much a decision as finishing it.
   *  - otherwise      → execute (rung 2.86): a move between open/active/paused
   *                     options is routine once the agent is attributed — the
   *                     origin/ceiling floors (2.55/2.56) still apply above.
   * Absent → no effect (every existing verdict unchanged).
   */
  lifecycleMove?: {
    intoTerminal: boolean;
    humanOnly: boolean;
    /**
     * The row is BORN in this status (the create/attach doors' floor,
     * `initialStatusFloor`), not moved into it: there is no status before.
     * Changes only the WORDS of a terminal one: `BORN_FINAL` ("Starts as
     * final") instead of `LIFECYCLE_TERMINAL` ("Closes it"), since a decision
     * captured as accepted closes nothing (finding 6dada149). The verdict is
     * the same.
     */
    born?: boolean;
    /**
     * The thing is CURRENTLY in a done or lost option and the move takes it
     * to an open/active/paused one (a reopen), read by the doors from the
     * lifecycle's own option categories (`reopensFinished`, @synap/database).
     * Proposes by default (2.85), like a move INTO done/lost. The doors leave
     * it out for an agent undoing its own close (`reopensOwnClose`).
     */
    outOfTerminal?: boolean;
    /**
     * The move is a session BIRTH move: a session started into a playbook's
     * first stage writes that stage's status onto its subject. With
     * `outOfTerminal` it is a reopen nobody asked for — starting work on a
     * finished thing may mean it regressed — so it ALWAYS proposes (rung
     * 2.076, `LIFECYCLE_REOPEN`, above the rules store): the person confirms
     * the reopen (finding 2d84febb). Set ONLY by the birth writer
     * (`moveStatus.atSessionBirth`).
     */
    atSessionBirth?: boolean;
  };
  /**
   * The write adds a REQUIRED field or a DEFAULT to a kind the pod administrator
   * owns (a system kind, or a shared kind with no home workspace), and the
   * principal behind it is NOT a pod admin — rung 2.07. Such a link applies to
   * every workspace at once and its apply door (`assertProfileSchemaWrite`)
   * accepts only a pod admin, so it can only ever land as a proposal a pod admin
   * approves. Resolved by the caller (it needs the profile row and a membership
   * read; this engine stays pure). Absent/false → no effect.
   */
  podAdminSchemaChange?: boolean;
  /**
   * The write makes an executable HTML PAGE (decision D1 default, surfaces
   * review 27 Nov 2026): a `document/create` of `type: "html"`, a
   * `surface/create` with an html body, a `whiteboard/place` with html or
   * deck resources ({@link writesHtmlPage}, resolved by the caller from the
   * write's data). An agent's page runs code in the person's view, as a
   * cell does, so it is floored at rung 2.09 like `cell/create`, whatever
   * door it comes through, and no rule or switch widens it. A person's own
   * write never reaches this ladder. Absent/false → no effect.
   */
  agentHtmlPage?: boolean;
  /**
   * The floor families the pod switched on (their class rows, resolved by the
   * caller: {@link FLOOR_CLASS_PATTERNS}). On, rung 2.08 / the create and
   * activate half of 2.09 yield to the rungs below. Absent/false → the floor.
   */
  floorsYield?: {
    agentDefinesKinds?: boolean;
    agentBuildsStructure?: boolean;
    /**
     * The pod's `@internal` row is on (the optimistic pod,
     * {@link INTERNAL_CLASS_PATTERN}). It yields the floors no other switch
     * yields, for the writes the class opens: the rest of rung 2.09
     * ({@link INTERNAL_YIELDS_STRUCTURE_EVENT_KEYS}), 2.09 (page), and 2.5 for
     * a soft delete or archive ({@link isSoftDestroyWrite}). Never a purge,
     * a merge or a hard delete.
     */
    internal?: boolean;
  };
  /**
   * The resolved `governance_rules` store verdict for this
   * (principal, scope, target) tuple — rung 2.8. Resolved by the caller
   * (`resolveGovernanceRule` in @synap/database, which has `db`; this engine
   * stays pure). `"auto"` executes, `"propose"` proposes; absent/undefined
   * means no rule matched and the rung no-ops, falling through
   * byte-identical to every rung below. `"deny"` (0381, founder decision G3)
   * is a person's stored "Never": it refuses at rung 1.5, ABOVE every floor,
   * with {@link DENIED_BY_RULE} — refusing can only be stricter than a floor
   * that proposes, so no floor is ever loosened by it.
   */
  governanceRuleVerdict?: "auto" | "propose" | "deny";
  /**
   * The id of the `governance_rules` row behind `governanceRuleVerdict`. Pure
   * attribution: never read to decide, only echoed on the `execute` verdict
   * when rung 2.8 is the rung that decided, so a receipt can name the rule
   * that auto-approved it.
   */
  governanceRuleId?: string;
  /**
   * Whether the rule behind `governanceRuleVerdict` NAMES this exact write —
   * an exact action pattern (`entity.transition`, optionally narrowed to a
   * profile) or an exact capability — rather than covering it through a class
   * pattern (`@reversible`), a glob, `*` or a profile-wide target. Resolved by
   * the caller (`resolveGovernanceRule`'s `namesWrite`). Read ONLY to let an
   * `auto` rule widen a move into a terminal lifecycle option (2.85): absent/
   * false → such a move proposes whatever broader rule matched (fail-closed).
   */
  governanceRuleNamesWrite?: boolean;
  /**
   * FB1020 B3 — the write's door PROVED it organises the acting agent's own
   * fresh work (same key, last 24 h, untouched by a person, a project the
   * person named — `own-organise.ts` in @synap/database). Honoured only for
   * {@link OWN_ORGANISE_EVENT_KEYS}; on any other key it fails closed
   * (propose). The door passes `forcePropose: !ownWorkOrganise`, so the write
   * reaches the rule store, where ONLY the {@link OWN_ORGANISE_CLASS_PATTERN}
   * row may widen it (2.8); with no such row it proposes for the same reason
   * it always did (2.87). Every floor above 2.8 still returns first.
   */
  ownWorkOrganise?: boolean;
  /**
   * The rule behind `governanceRuleVerdict` is the own-organise class row
   * (resolved by `resolveGovernanceRule`). Read ONLY with `ownWorkOrganise`:
   * an `auto` from any other row never widens an organise write.
   */
  governanceRuleIsOwnOrganise?: boolean;
  /**
   * FB1020 B6 — the write lands as the PERSON's DRAFT and does nothing until
   * they accept it: an agent's direct playbook run is held on a draft session
   * (`runPlaybook`, `metadata.heldRun`) and only the person's accept starts it.
   * That accept IS the ask, so the plain default (rung 9) yields to it instead
   * of filing a second one; every floor and rule above still decides first.
   * An agent's SAFE run carries it too (the run door's `safeRun`): the default
   * yields, and the run starts at once instead of waiting (founder decision
   * 6207d8da, 22 Dec 2026).
   * Honoured only for {@link HELD_DRAFT_EVENT_KEYS}; set server-side by the
   * door that holds the draft, never from a request.
   */
  heldAsDraft?: boolean;
  /**
   * With `heldAsDraft`: the door holds the WHOLE write — nothing happens (no
   * run row, no model call) before the person accepts. Only then does the
   * agent's "writes need approval" switch (rung 5) yield to the held draft
   * too: the accept is the ask it wants. A one-shot run (`executor:
   * "generate"`) is NOT held — `runPlaybook` makes its model call at once —
   * so the door leaves this unset and rung 5 still proposes it. Nor is a SAFE
   * run (founder decision 6207d8da, 22 Dec 2026: the pod's own data and AI,
   * no outside tool, hand-off or nested playbook), which starts at once:
   * under the plain default it executes, and rung 5 still proposes it. Every floor
   * and rule above 5 still decides first, and the channel (7) still tightens.
   * Server-set by the door, never from a request; absent = not held whole.
   */
  heldBeforeAnyEffect?: boolean;
  /**
   * Server-resolved TRUST of the acting channel's ORIGIN — the #4
   * instruction-provenance signal, consumed at rung 2.55. `"untrusted"` for an
   * EXTERNAL / bridge / `source`-produced channel (a message authored outside
   * the pod owner's direct control); `"trusted"` for a PERSONAL/THREAD
   * owner-authored channel, or when an operator's `config_settings` posture
   * explicitly restores auto for a specific bridge/channel. Resolved by the
   * I/O half (`resolveOriginTrust` in @synap/database — this engine stays pure)
   * from the acting channelId, NEVER from the request body (like `IssuerTrust`).
   * Absent/undefined (the common case — no channel context) → rung 2.55 no-ops,
   * falling through byte-identical to every rung below. TIGHTEN-ONLY: it can
   * only ever downgrade a would-be-auto write to `propose`, never widen, never
   * deny — so it cannot weaken a floor (all three floors return above it) and
   * cannot open a door a floor already closed.
   */
  originTrust?: "trusted" | "untrusted";
  /**
   * The resolved DAILY-WRITE-CEILING verdict for the acting agent — rung 2.56
   * (governance_ceilings axis `daily_write_count`). `"propose"` when the agent
   * has already reached its resolved per-UTC-day auto-execute write limit; the
   * next would-be-auto write is then downgraded to a reviewable proposal.
   * Resolved LAZILY by the I/O half (`resolveAgentGovernanceDecision` in
   * @synap/database — this engine stays pure): it counts the agent's writes for
   * the day ONLY when the base verdict would otherwise be `execute`, so absent/
   * undefined (the common case) → rung 2.56 no-ops, falling through
   * byte-identical to every rung below. TIGHTEN-ONLY, exactly like `originTrust`:
   * the ONLY value the engine ever receives is `"propose"` — it can never widen,
   * never deny, and (sitting below all three floors) can never weaken a floor.
   */
  ceilingVerdict?: "propose";
  /**
   * CLASSIFICATION INPUT: the write subject is a document that is the BODY
   * (`entities.document_id`) of a live entity owned by a human. Resolved by the
   * I/O half (`isHumanOwnedEntityBody` in @synap/database — this engine stays
   * pure). Founder decision (text tiers b, 2026-09-27): prose that moved from a
   * property into its entity's body must not change governance lane, so a
   * `document.update` on such a body is decided on the lane an `entity.update`
   * of that entity takes — see {@link governanceLaneFor}. It re-keys ONLY the
   * lane rungs (2.8 governance_rules, 8 DEFAULT_AUTO_APPROVE); every floor
   * and CBAC keep the real event key, so it can never widen past a floor.
   * Absent/false → no effect.
   */
  bodyOfHumanOwnedEntity?: boolean;
  /**
   * The HOST STEP's second pass: this input judges the COMPUTER an agent runs
   * on, for that agent's write (`resolveAgentGovernanceDecision`). Only the
   * words change: a propose that comes from the computer's own setting (a
   * `propose` rule at 2.8, its rung-5 switch, or the plain default) is said
   * as {@link PROPOSE_REASON}`.HOST_ASKS_FIRST`, since the person set the
   * agent one way and its computer another. Every floor keeps its own code
   * (both passes run the floors, so a floor never wins on the host side
   * alone). Never read to decide.
   */
  hostPass?: boolean;
}

/**
 * The event keys that follow another key's LANE when the subject is a human-
 * owned entity's body. One row today: the full / text document patch
 * (`applyDocumentPatch` → `document.update`). Section writes, creates and every
 * destructive verb are deliberately absent — they keep their own lane.
 */
export const ENTITY_BODY_LANES: Readonly<
  Record<string, { subjectType: string; action: string }>
> = {
  "document.update": { subjectType: "entity", action: "update" },
};

/**
 * The (subjectType, action) whose LANE decides this write — the key the
 * governance_rules store (rung 2.8) and the default auto-approve list (rung 8) are
 * consulted under. Identity unless {@link AgentPolicyInput.bodyOfHumanOwnedEntity}
 * applies. Exported so the I/O half resolves rules on the SAME key the engine
 * uses for its lists — one mapping, never a mirror.
 */
export function governanceLaneFor(
  subjectType: string,
  action: string,
  bodyOfHumanOwnedEntity: boolean | undefined
): { subjectType: string; action: string } {
  if (bodyOfHumanOwnedEntity === true) {
    const lane = ENTITY_BODY_LANES[`${subjectType}.${action}`];
    if (lane) return lane;
  }
  return { subjectType, action };
}

/**
 * The verdict. For `propose`, `reason` is the DEFAULT reasoning to use when the
 * caller has no explicit reasoning (caller pattern: `opts.reasoning ?? reason`).
 * `reason` is absent for the plain default-propose case, matching the gates'
 * prior behavior of passing through the caller's reasoning unchanged.
 *
 * `reasonCode` is the STRUCTURED companion to `reason`: the `PROPOSE_REASON` KEY
 * (e.g. `"UNTRUSTED_ORIGIN"`, `"DAILY_WRITE_CEILING"`) the human sentence came
 * from. Additive/optional — a machine-readable discriminator the review UI can
 * branch on (e.g. render a distinct "why this needs you" treatment for a
 * force-propose rung) without string-matching the prose. Absent for the plain
 * default-propose case, exactly like `reason`. Distinct from the proposal
 * `reason_code` column, which carries REJECTION semantics.
 */
export type AgentPolicyVerdict =
  /**
   * `governanceRuleId` is present only when rung 2.8 decided and the caller
   * passed the rule's id — the attribution a receipt stamps.
   */
  | { verdict: "execute"; governanceRuleId?: string }
  /**
   * `governanceRuleId` is present only when a `propose` rule at rung 2.8
   * decided and the caller passed its id — so the card can name the rule
   * that made it ask, as a receipt names the rule that let it act.
   */
  | {
      verdict: "propose";
      reason?: string;
      reasonCode?: string;
      governanceRuleId?: string;
    }
  /**
   * `reasonCode` is set when the refusal is a TYPED one an agent can branch
   * on — {@link DENIED_BY_RULE}, or {@link AGENT_CAPABILITY_DENIED} for the
   * CBAC block. The channel/capability blocks carry only their sentence.
   */
  | {
      verdict: "deny";
      reason: string;
      reasonCode?: string;
      /**
       * {@link AGENT_CAPABILITY_DENIED} only: the permission the agent's limit
       * lacks, in the grant grammar, so the door can file the request that
       * widens it (`noteAccessRefusal`).
       */
      missingPermission?: string;
    };

/**
 * The reason code of a write refused by a person's stored "Never" (a
 * `governance_rules` row with `verdict: "deny"`, founder decision G3). Typed
 * so an agent reads it instead of parsing a sentence: do not retry, and do not
 * route around it.
 */
export const DENIED_BY_RULE = "DENIED_BY_RULE";

/**
 * The reason code of a write refused by the agent's own limit (rung 1, its
 * capability allowlist). The verdict carries `missingPermission`, so the door
 * files the access request whose Allow widens that limit (ticket 3b7d2b,
 * founder 7 Dec 2026: a refusal never leaves its owner without a way out).
 */
export const AGENT_CAPABILITY_DENIED = "AGENT_CAPABILITY_DENIED";

/**
 * The grant-grammar permission rung 1 checks for this write: the door's
 * request key ({@link grantRequestKey}), qualified by the kind when the
 * subject takes one (`entity.task.create`), else bare (`agent.update`).
 */
export function agentCapabilityPermission(
  subjectType: string,
  action: string,
  kind?: string | null
): string {
  const key = grantRequestKey(subjectType, action);
  const qualified =
    kind &&
    (QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(key.subject);
  return [key.subject, qualified ? kind : null, key.action]
    .filter(Boolean)
    .join(".");
}

/**
 * The sentence an agent reads with {@link DENIED_BY_RULE}. It OPENS with the
 * code, so every door that forwards only the reason text (a tRPC FORBIDDEN, a
 * 403 `error`) still hands the agent the typed reason.
 */
export const DENIED_BY_RULE_REASON = `${DENIED_BY_RULE}: the person said never for this agent and this kind of act. It was not done. Do not retry it or do it another way; ask the person if it is needed.`;

/**
 * The sentence a person reads for each reason code, written for them: what
 * will happen and why, in one sentence. Declared ONCE, as
 * `GOVERNANCE_POLICY_SENTENCES` in `@synap-core/types/proposals` (where the
 * review surfaces read it and its short labels), under the engine's name here.
 */
export const PROPOSE_REASON = GOVERNANCE_POLICY_SENTENCES;

/**
 * Rung 2.1's reason for a FORCED write whose door forces it for a reason other
 * than scope or identity. Keyed by the write's event key; the force itself
 * still comes from the door, so this only changes the words, never the verdict.
 *   - `project.file_entities` — filing exposes the records to the project's
 *     members (an access decision), it does not change what they are.
 */
const FORCED_WRITE_REASON: Readonly<
  Record<string, keyof typeof PROPOSE_REASON>
> = {
  "project.file_entities": "PROJECT_FILING",
};

const CHANNEL_BLOCK_REASON =
  "Teammate is draft-only in this channel and may not commit writes (can_act and can_propose are both off).";

const CAPABILITY_BLOCKED_REASON =
  "Capability is present but disabled (governance/exec-mode resolved to block).";

/**
 * Decide the agent governance verdict. PURE — no I/O. Apply ONLY after RBAC has
 * passed and the actor is confirmed to be an agent user.
 */
export function decideAgentPolicy(input: AgentPolicyInput): AgentPolicyVerdict {
  const decided = decideForPrincipal(input);
  return input.hostPass === true ? asHostVerdict(decided) : decided;
}

/** The forced batch's member reason, when it is one of the engine's codes. */
function memberReasonOf(
  input: AgentPolicyInput
): keyof typeof PROPOSE_REASON | undefined {
  const code = input.forcedForMemberReason;
  return input.forcePropose === true &&
    typeof code === "string" &&
    Object.hasOwn(PROPOSE_REASON, code)
    ? (code as keyof typeof PROPOSE_REASON)
    : undefined;
}

/** The confused-deputy guard's force: a person's automation an AI set off. */
function setOffAutomationReason(
  input: AgentPolicyInput
): "AGENT_SET_OFF_AUTOMATION" | undefined {
  return input.forcePropose === true && input.setOffAutomation === true
    ? "AGENT_SET_OFF_AUTOMATION"
    : undefined;
}

/** The write creates or attaches a row born in a done/lost status. */
function bornFinal(input: AgentPolicyInput): boolean {
  return (
    input.lifecycleMove?.born === true &&
    input.lifecycleMove.intoTerminal === true
  );
}

/** The propose codes that come from the judged principal's OWN setting. */
const OWN_SETTING_PROPOSE_CODES: ReadonlySet<string | undefined> = new Set([
  "GOVERNANCE_RULE",
  "WRITES_REQUIRE_PROPOSAL",
  undefined,
]);

/** The host pass's words: see {@link AgentPolicyInput.hostPass}. */
function asHostVerdict(decided: AgentPolicyVerdict): AgentPolicyVerdict {
  if (
    decided.verdict !== "propose" ||
    !OWN_SETTING_PROPOSE_CODES.has(decided.reasonCode)
  ) {
    return decided;
  }
  return {
    ...decided,
    reason: PROPOSE_REASON.HOST_ASKS_FIRST,
    reasonCode: "HOST_ASKS_FIRST",
  };
}

function decideForPrincipal(input: AgentPolicyInput): AgentPolicyVerdict {
  const { subjectType, action } = input;
  const eventKey = `${subjectType}.${action}`;
  // The LANE key (rung 8 only). Equal to `eventKey` unless the subject
  // is a human-owned entity's body; floors and CBAC always read `eventKey`.
  const lane = governanceLaneFor(
    subjectType,
    action,
    input.bodyOfHumanOwnedEntity
  );
  const laneKey = `${lane.subjectType}.${lane.action}`;
  // FB1020 B3: a door's proof that this write organises the agent's own fresh
  // work. Only a write of the closed list can carry it; on any other key the
  // claim fails closed at 2.1 (a door that set it there is a bug, not a lane).
  const organiseClaim = input.ownWorkOrganise === true;
  const organise = organiseClaim && isOwnOrganiseWrite(eventKey);

  // 1. CBAC capability allowlist (empty/absent = unrestricted).
  const caps = input.agentCapabilities;
  const kinds = input.subjectKinds?.length
    ? input.subjectKinds
    : [input.subjectKind ?? input.subjectProfileSlug];
  const outside =
    caps && caps.length > 0
      ? kinds.findIndex(
          (kind) => !agentHasCapability(eventKey, subjectType, caps, kind)
        )
      : -1;
  if (caps && outside >= 0) {
    return {
      verdict: "deny",
      reason: `Agent capability check failed for "${eventKey}". Allowed: ${caps.join(", ")}.`,
      reasonCode: AGENT_CAPABILITY_DENIED,
      missingPermission: agentCapabilityPermission(
        subjectType,
        action,
        kinds[outside]
      ),
    };
  }

  // 1.5 A PERSON'S "NEVER" (founder decision G3, 0381). A matching
  // `governance_rules` row with `verdict: "deny"` refuses the write. It sits
  // ABOVE the floors on purpose: a floor proposes (asks the person), "Never"
  // is the person's answer given in advance, and refusing is stricter than
  // proposing — so no floor is loosened. Which rule matched (and whether a
  // more specific `auto` outranks a broad deny) is decided by
  // `resolveGovernanceRule`'s specificity score, deny winning ties.
  if (input.governanceRuleVerdict === "deny") {
    return {
      verdict: "deny",
      reason: DENIED_BY_RULE_REASON,
      reasonCode: DENIED_BY_RULE,
    };
  }

  // 2. ADMIN_ACTIONS → always propose (even for owned workspace).
  if (ADMIN_ACTIONS.includes(eventKey)) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.ADMIN,
      reasonCode: "ADMIN",
    };
  }

  // 2.05 HUMAN GATES → always propose, and no rung below can ever widen them.
  // Placed immediately under ADMIN (rung 2) and ABOVE the governance_rules store
  // (rung 2.8), ownership (3) and DEFAULT_AUTO_APPROVE
  // (8) — which is the whole point: a `dev.plan_approval` that a trusted-lane rule
  // could flip to "auto" is a plan gate that approves its own plan.
  if (HUMAN_GATE_EVENT_KEYS.includes(eventKey)) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.HUMAN_GATE,
      reasonCode: "HUMAN_GATE",
    };
  }

  // 2.06 ARBITRARY CODE EXECUTION → always propose. A shell inside the API
  // container is the superset of every other door here, so it is floored ABOVE
  // the governance_rules store (rung 2.8, wildcards included), ownership (3)
  // and DEFAULT_AUTO_APPROVE (8). Keyed on the EVENT KEY, not the
  // bare verb: flooring `"execute"` at rung 2.5 would also catch
  // `automation.execute` / `capability.execute`, which are ordinary runs.
  if (
    (ARBITRARY_EXECUTION_EVENT_KEYS as readonly string[]).includes(eventKey)
  ) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.ARBITRARY_EXECUTION,
      reasonCode: "ARBITRARY_EXECUTION",
    };
  }

  // 2.07 POD-ADMIN SCHEMA CHANGE → always propose. A required field or a default
  // linked onto a pod-admin-owned kind is refused at apply to anyone but a pod
  // admin, so "execute" here would only move the refusal from the gate to the
  // apply door (or to an APPROVAL_FAILED). Above the governance_rules store
  // (2.8), ownership (3) and DEFAULT_AUTO_APPROVE (8), so no
  // rule can widen it; above 2.1 so the proposal carries THIS reason rather
  // than the generic scope/identity one.
  if (input.podAdminSchemaChange === true) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.POD_ADMIN_SCHEMA_CHANGE,
      reasonCode: "POD_ADMIN_SCHEMA_CHANGE",
    };
  }

  // 2.08 AGENT-DEFINED SCHEMA → always propose; above rules (2.8), ownership (3),
  // and DEFAULT_AUTO_APPROVE (8). The pod's switch yields it.
  if (
    (AGENT_SCHEMA_DEFINITION_EVENT_KEYS as readonly string[]).includes(
      eventKey
    ) &&
    input.floorsYield?.agentDefinesKinds !== true
  ) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.AGENT_SCHEMA_DEFINITION,
      reasonCode: "AGENT_SCHEMA_DEFINITION",
    };
  }

  // 2.09 AGENT STRUCTURE WRITE → always propose; same placement and guarantees
  // as 2.08 (see AGENT_STRUCTURE_DOOR_CLASS). The pod's switch yields its
  // create / activate half.
  if (
    (AGENT_STRUCTURE_WRITE_EVENT_KEYS as readonly string[]).includes(
      eventKey
    ) &&
    !(
      input.floorsYield?.agentBuildsStructure === true &&
      (AGENT_BUILDS_STRUCTURE_EVENT_KEYS as readonly string[]).includes(
        eventKey
      )
    ) &&
    !(
      input.floorsYield?.internal === true &&
      (INTERNAL_YIELDS_STRUCTURE_EVENT_KEYS as readonly string[]).includes(
        eventKey
      )
    )
  ) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.AGENT_STRUCTURE_WRITE,
      reasonCode: "AGENT_STRUCTURE_WRITE",
    };
  }
  // 2.09 (page) — an agent's executable HTML page, through any door: the
  // floor `cell/create` gives an agent's cell (decision D1 default). Only the
  // optimistic pod's `@internal` row yields it, as it yields `cell/create`.
  if (input.agentHtmlPage === true && input.floorsYield?.internal !== true) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.AGENT_STRUCTURE_WRITE,
      reasonCode: "AGENT_STRUCTURE_WRITE",
    };
  }

  // 2.075 HUMAN-ONLY LIFECYCLE OPTION → always propose; above the rules store
  // (2.8), ownership (3) and DEFAULT_AUTO_APPROVE (8), so a
  // person-only status (a deal "won") is never entered by an agent unreviewed.
  if (input.lifecycleMove?.humanOnly === true) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.HUMAN_ONLY_STATUS,
      reasonCode: "HUMAN_ONLY_STATUS",
    };
  }

  // 2.076 A SESSION BIRTH THAT REOPENS → always propose; same placement and
  // guarantees as 2.075. A session started into a playbook's first stage on a
  // thing already done or lost would take it back to that stage's status:
  // the person confirms the reopen, no rule widens it (finding 2d84febb).
  // Stage advances never set `atSessionBirth`.
  if (
    input.lifecycleMove?.atSessionBirth === true &&
    input.lifecycleMove.outOfTerminal === true
  ) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.LIFECYCLE_REOPEN,
      reasonCode: "LIFECYCLE_REOPEN",
    };
  }

  // 2.1 CALLER-FORCED PROPOSAL — a scope/identity-bearing write.
  // The caller signalled that this edit changes the record's SCOPE or IDENTITY
  // (not a field patch), e.g. promoting a workspace entity to pod-wide, or
  // changing its profile TYPE. Such a change must always be reviewed even when
  // the action would otherwise auto-approve. Sits after CBAC (rung 1) and ADMIN
  // (rung 2) so a capability-denied action still denies and admin actions are
  // unaffected, but BEFORE every execute path below.
  if (input.forcePropose === true || (organiseClaim && !organise)) {
    // A door forced for a reason of its own names it here, read from the
    // write itself (never from the caller), so the review says the real why.
    const ownReason =
      FORCED_WRITE_REASON[`${input.subjectType}.${input.action}`] ??
      setOffAutomationReason(input) ??
      memberReasonOf(input);
    if (ownReason) {
      return {
        verdict: "propose",
        reason: PROPOSE_REASON[ownReason],
        reasonCode: ownReason,
      };
    }
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.SCOPE_IDENTITY_CHANGE,
      reasonCode: "SCOPE_IDENTITY_CHANGE",
    };
  }
  // 2.1 (criteria) — an agent changing its own acceptance criteria. Same floor,
  // own reason: the agent writing the standard it is graded against.
  if (input.criteriaChange === true) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.CRITERIA_CHANGE,
      reasonCode: "CRITERIA_CHANGE",
    };
  }
  // 2.1 (duplicate) — an agent creating a possible twin of a record or a
  // pending proposal. Same floor, own reason: the reviewer decides.
  if (input.possibleDuplicate === true) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.POSSIBLE_DUPLICATE,
      reasonCode: "POSSIBLE_DUPLICATE",
    };
  }

  // 2.5 DESTRUCTIVE_ACTIONS hard floor — mirrors ADMIN_ACTIONS: a destructive
  // action (delete/archive/purge/merge) can NEVER be resolved to "execute" by
  // ANY override rung below — a governance rule (rung 2.8), ownership (rung 3),
  // capability governance (rung 2.7), or DEFAULT_AUTO_APPROVE (rung 8).
  // Without this floor, an operator rule on a broad pattern like "entity.*"
  // or "*" would silently auto-approve deletes/merges.
  // ITS ONE YIELD (the archive split, founder 17 Dec 2026): the optimistic
  // pod (`floorsYield.internal`) yields it for a soft delete or an archive
  // ONLY (typed reach `destroy-soft`: the row stays and is restored). A purge,
  // a merge and a hard delete keep it in every mode. It replaced the raw
  // "Crazy mode" opt-in no caller ever set.
  if (
    isDestructiveAction(action) &&
    !(input.floorsYield?.internal === true && isSoftDestroyWrite(eventKey))
  ) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.DESTRUCTIVE_HARD_FLOOR,
      reasonCode: "DESTRUCTIVE_HARD_FLOOR",
    };
  }

  // 2.52 IRREVERSIBLE ACT FLOOR (act types, founder plan f051d7d0, 17 Dec
  // 2026). A write whose act type the pod cannot take back (send outside, pay,
  // publish, delete for good: `@synap-core/types/act-types`) always proposes.
  // Keyed on the event key alone, so it is a non-widenable floor
  // (`nonWidenableFloorFor` derives it), and ABOVE every path that can
  // execute: by-kind (2.6), the rules store (2.8: a named rule, a class row, a
  // posture), the lifecycle default (2.85), ownership (3), the default
  // auto-approve list (8) and the held draft (9). No pod switch
  // (`floorsYield`) yields it: "never silent". An unclassified key (a read, a
  // legacy alias) has no act type and passes; every governed door is
  // classified (`act-types.tripwire.test.ts`).
  // THE ONE PATH IT DOES NOT JUDGE YET: a `capability.run` that carries its
  // capability's own governance (the capability gate, rung 2.7). Every
  // outside message (`gateMessagingSend`) and connected-service verb goes
  // there, and a person's "auto" approval row naming the verb still runs it.
  // Its act type is its VERB's (a Gmail send, a compute spend), which only the
  // gate can read; classifying verbs there is the next lane (it stops live
  // approval rows, so it waits on the founder's answer).
  if (
    isIrreversibleWrite(eventKey) &&
    !(eventKey === "capability.run" && input.capabilityGovernance != null)
  ) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.IRREVERSIBLE_ACT,
      reasonCode: "IRREVERSIBLE_ACT",
    };
  }

  // 2.55 UNTRUSTED ORIGIN → propose (TIGHTEN-ONLY; #4 instruction-provenance).
  // When the acting channel's origin is not owner-trusted — an EXTERNAL /
  // bridge / `source`-produced channel, i.e. a message authored by a third
  // party outside the pod owner's direct control — a write that WOULD otherwise
  // auto-execute is downgraded to a reviewable proposal. Untrusted-origin
  // content must be REVIEWED before it mutates the pod, never silently applied.
  //
  // PLACEMENT (proof it never weakens a floor and only downgrades auto→propose):
  //   • BELOW the three floors — 2 ADMIN, 2.1 forcePropose, 2.5 DESTRUCTIVE —
  //     which have already returned above, so this rung can NEVER open a door a
  //     floor closed (a floor's proposal/deny stands).
  //   • ABOVE every auto path below — 2.6 by-kind (its EXPLICIT-observation
  //     execute), 2.7 per-capability governance, 2.8 governance_rules, 3
  //     ownership, 8 DEFAULT_AUTO_APPROVE — so an
  //     untrusted origin's would-be-auto write resolves to `propose` HERE before
  //     any of those can execute it (an untrusted origin therefore beats even a
  //     stored `verdict:"auto"` rule or an "auto" capability grant).
  // It NEVER denies (untrusted ≠ blocked — the write is reviewed, no data loss)
  // and NEVER executes. `originTrust` is resolved server-side from the acting
  // channel (never the request body); absent/undefined → this rung no-ops.
  if (input.originTrust === "untrusted") {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.UNTRUSTED_ORIGIN,
      reasonCode: "UNTRUSTED_ORIGIN",
    };
  }

  // 2.56 DAILY WRITE CEILING → propose (TIGHTEN-ONLY; governance_ceilings axis
  // daily_write_count). When the acting agent has already reached its resolved
  // per-UTC-day auto-execute write limit, the next would-be-auto write is
  // downgraded to a reviewable proposal — daily backpressure against a runaway
  // agent (a stuck loop, a fan-out cron) silently auto-writing all day. OPT-IN:
  // with no `governance_ceilings` row there is no limit and this never fires
  // (`DEFAULT_DAILY_WRITE_CEILING` is null).
  //
  // PLACEMENT (same class as 2.55 — proof it never weakens a floor):
  //   • BELOW the three floors (2 ADMIN, 2.1 forcePropose, 2.5 DESTRUCTIVE),
  //     which have already returned above → can NEVER open a door a floor closed.
  //   • ABOVE every auto path (2.6/2.7/2.8/3/8) → a would-be-auto write
  //     resolves to `propose` HERE before any of them can execute it.
  // NEVER denies (over-ceiling ≠ blocked — the write is reviewed, no data loss)
  // and NEVER executes. `ceilingVerdict` is resolved LAZILY server-side — only
  // counted when the base verdict would be `execute` (so the field is `"propose"`
  // ONLY in the over-limit case); absent/undefined → this rung no-ops.
  if (input.ceilingVerdict === "propose") {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.DAILY_WRITE_CEILING,
      reasonCode: "DAILY_WRITE_CEILING",
    };
  }

  // 2.6 GOVERNANCE BY KIND — user_observation.
  // A `user_observation` entity is governed by the NATURE of the observation,
  // not by the routing workspace: an INFERENCE (AI-inferred about the user) is
  // always proposed for human validation; an EXPLICIT observation (user-stated,
  // uo_validated === true) auto-approves. This precedes ownership / autoApprove /
  // writesRequireProposal precisely BECAUSE the routing workspace must not change
  // the verdict — an inference must never silently land just because it routed
  // through an agent-owned workspace, and an explicit one must not be forced into
  // a proposal there either. Pure-read actions on the profile are exempt (a
  // `user_observation.read` is just a read). Only fires for write actions.
  if (
    input.subjectProfileSlug === "user_observation" &&
    !isPureReadAction(subjectType, action, eventKey)
  ) {
    return input.subjectUoValidated === true
      ? { verdict: "execute" }
      : {
          verdict: "propose",
          reason: PROPOSE_REASON.USER_OBSERVATION_INFERENCE,
          reasonCode: "USER_OBSERVATION_INFERENCE",
        };
  }

  // 2.7 PER-CAPABILITY GOVERNANCE (capability runs only).
  // Fires ONLY when `capabilityGovernance` is present — i.e. the gate resolved a
  // tool/skill/command RUN. Orthogonal to DATA writes: a plain entity.create
  // carries no `capabilityGovernance`, so this rung no-ops for every data write
  // (the two new fields absent → byte-identical to the prior verdict). Sits after
  // CBAC (rung 1) and ADMIN_ACTIONS (rung 2) — a capability the agent isn't
  // allowed must still deny first, and admin actions are non-negotiable — but
  // BEFORE ownership/autoApprove/writesRequireProposal, because the run's
  // approval row (its exec mode, D2) is the most specific, person-authored
  // signal about THIS run and must not be silently overridden by the routing
  // workspace.
  if (input.capabilityGovernance) {
    const mode = input.capabilityExecMode ?? input.capabilityGovernance;
    //   "auto"    → execute (operator pre-approved this capability)
    //   "propose" → propose  (reviewable capability.run proposal)
    //   "block"   → deny     (capability present but disabled — reachable only via
    //                         capabilityGovernance; the approval row's exec mode
    //                         is just auto|propose)
    if (mode === "block") {
      return { verdict: "deny", reason: CAPABILITY_BLOCKED_REASON };
    }
    if (mode !== "auto") {
      return {
        verdict: "propose",
        reason: PROPOSE_REASON.CAPABILITY_PROPOSE,
        reasonCode: "CAPABILITY_PROPOSE",
      };
    }
    // mode === "auto": a per-channel grant (rung 7) can only TIGHTEN, never
    // widen. If this run is inside a channel and the channel resolves stricter
    // (propose/block), the stricter wins — so we do NOT short-circuit to execute
    // here; we fall through to let the channel layer (rung 7) tighten. Only when
    // there is no channel context does an "auto" capability execute outright.
    if (
      input.channelCapabilities === undefined ||
      input.channelCapabilities === null
    ) {
      return { verdict: "execute" };
    }
    const channelDecision = resolveChannelCapabilityDecision(
      input.channelCapabilities
    );
    if (channelDecision === "act") {
      // Channel also permits acting → the capability's "auto" stands.
      return { verdict: "execute" };
    }
    if (channelDecision === "block") {
      return { verdict: "deny", reason: CHANNEL_BLOCK_REASON };
    }
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.CHANNEL_PROPOSE,
      reasonCode: "CHANNEL_PROPOSE",
    };
  }

  // 2.8 GOVERNANCE_RULES store — additive; fires ONLY when the caller resolved
  // a matching rule (`resolveGovernanceRule`, @synap/database — has `db`; this
  // engine stays pure). Sits after every floor (2 ADMIN, 2.1 forcePropose, 2.5
  // DESTRUCTIVE, 2.6 by-kind) and after 2.7 (capability governance), but BEFORE
  // ownership (rung 3) and DEFAULT_AUTO_APPROVE (rung 8): a stored rule is a more
  // specific, operator-authored signal than the routing workspace's ownership
  // or blanket whitelist, so it should win over them — but it can never
  // override a floor (all four floors already returned above). A `deny` rule
  // never reaches here: it refused at rung 1.5. When no
  // rule matched, `governanceRuleVerdict` is undefined and this rung no-ops,
  // falling through byte-identical to every rung below.
  //
  // A move INTO a terminal lifecycle option (done/lost) is the one write a
  // broad `auto` rule may NOT widen: only a rule that names the write itself
  // (`governanceRuleNamesWrite`) does. Otherwise the rule is skipped and 2.85
  // proposes — the pod's `@reversible` default classes `entity.transition` as
  // reversible, and a class row must not publish a post on its own.
  //
  // An ORGANISE write (FB1020 B3) is widened by ONE row only: the
  // own-organise class. Any other `auto` (`@reversible`, a glob, `*`) is
  // skipped here — the write then proposes at 2.85/2.87 exactly as it did
  // before the class existed. That class row may close the agent's own task
  // (a terminal move): its door proved the task is the agent's fresh work.
  const autoFromOtherRowOnOrganise =
    organise &&
    input.governanceRuleVerdict === "auto" &&
    input.governanceRuleIsOwnOrganise !== true;
  // The outward floor (NAMED_RULE_ONLY_EVENT_KEYS): a broad `auto` handed in
  // for a capability run or a tool grant is skipped like one on a terminal
  // move; 2.88 then proposes. The resolver already skips it; this holds even
  // for a caller that resolved the rule some other way.
  const broadAutoOnNamedRuleOnly =
    input.governanceRuleVerdict === "auto" &&
    isNamedRuleOnlyWrite(eventKey) &&
    input.governanceRuleNamesWrite !== true;
  // The done/lost floor: every terminal move (a session's end moves nothing,
  // so none is exempt; decision 5e377b06), and every move back OUT of one.
  // Dropping `|| reopens` turns the second half off.
  const reopens = input.lifecycleMove?.outOfTerminal === true;
  const terminalFloor = input.lifecycleMove?.intoTerminal === true || reopens;
  const broadAutoOnTerminalMove =
    input.governanceRuleVerdict === "auto" &&
    terminalFloor &&
    input.governanceRuleNamesWrite !== true &&
    !(organise && input.governanceRuleIsOwnOrganise === true);
  if (
    input.governanceRuleVerdict &&
    !broadAutoOnTerminalMove &&
    !broadAutoOnNamedRuleOnly &&
    !autoFromOtherRowOnOrganise
  ) {
    return input.governanceRuleVerdict === "auto"
      ? input.governanceRuleId
        ? { verdict: "execute", governanceRuleId: input.governanceRuleId }
        : { verdict: "execute" }
      : {
          verdict: "propose",
          reason: PROPOSE_REASON.GOVERNANCE_RULE,
          reasonCode: "GOVERNANCE_RULE",
          ...(input.governanceRuleId
            ? { governanceRuleId: input.governanceRuleId }
            : {}),
        };
  }

  // 2.85 / 2.86 LIFECYCLE MOVE DEFAULT (W14). Below the rules store so an
  // operator rule can tighten it, and widen a terminal move only when the rule
  // names the write (see 2.8 above); above ownership and the
  // auto-approve lists so neither silently decides a status move.
  // A row BORN final (no status before) is not closed by anyone: same verdict,
  // its own words (`BORN_FINAL`).
  if (input.lifecycleMove) {
    if (terminalFloor) {
      return bornFinal(input)
        ? {
            verdict: "propose",
            reason: PROPOSE_REASON.BORN_FINAL,
            reasonCode: "BORN_FINAL",
          }
        : reopens
          ? {
              verdict: "propose",
              reason: PROPOSE_REASON.REOPENS_FINISHED,
              reasonCode: "REOPENS_FINISHED",
            }
          : {
              verdict: "propose",
              reason: PROPOSE_REASON.LIFECYCLE_TERMINAL,
              reasonCode: "LIFECYCLE_TERMINAL",
            };
    }
    return { verdict: "execute" };
  }

  // 2.87 ORGANISE DEFAULT (FB1020 B3). An organise write the class row did not
  // widen (switched off, or a person's `propose` rule outranked it — that one
  // returned at 2.8) proposes for the SAME reason its door's floor gave it
  // before the class existed: the door's own forced reason, else scope /
  // identity. Above ownership (3) and the default auto-approve list (8), so
  // `focus_session.update`'s default allowance never files a session.
  if (organise) {
    const ownReason = FORCED_WRITE_REASON[eventKey];
    return ownReason
      ? {
          verdict: "propose",
          reason: PROPOSE_REASON[ownReason],
          reasonCode: ownReason,
        }
      : {
          verdict: "propose",
          reason: PROPOSE_REASON.SCOPE_IDENTITY_CHANGE,
          reasonCode: "SCOPE_IDENTITY_CHANGE",
        };
  }

  // 2.88 THE OUTWARD FLOOR (NAMED_RULE_ONLY_EVENT_KEYS). A capability run or a
  // session's tool grant that no rule naming it widened at 2.8 proposes here,
  // above ownership (3) and the default auto-approve list (8): an agent granting
  // itself a tool in its own space would write an `auto` grant the capability
  // gate then honours for every send. No reason code, as at rung 9: the same
  // proposal the write gets in any space the agent does not own, so the next
  // rung (an exact-action rule) is still offered on it.
  if (isNamedRuleOnlyWrite(eventKey)) {
    return { verdict: "propose" };
  }

  // 3. Agent owns this workspace (linkedAgentId === agentUserId, workspaceType="agent").
  // Ownership is the cleanest trust signal: the agent's memory workspace is its domain.
  // Non-destructive writes execute directly; destructive still propose.
  if (input.isAgentOwnedWorkspace === true) {
    if (isDestructiveAction(action)) {
      return {
        verdict: "propose",
        reason: PROPOSE_REASON.AGENT_OWNED_DESTRUCTIVE,
        reasonCode: "AGENT_OWNED_DESTRUCTIVE",
      };
    }
    return { verdict: "execute" };
  }

  // 5. writesRequireProposal → propose on non-pure-read writes.
  if (
    input.writesRequireProposal === true &&
    !isPureReadAction(subjectType, action, eventKey) &&
    !(
      input.heldAsDraft === true &&
      input.heldBeforeAnyEffect === true &&
      isHeldDraftWrite(eventKey)
    )
  ) {
    return {
      verdict: "propose",
      reason: PROPOSE_REASON.WRITES_REQUIRE_PROPOSAL,
      reasonCode: "WRITES_REQUIRE_PROPOSAL",
    };
  }

  // 7. Per-channel capability gate (writes only; reads exempt).
  if (
    input.channelCapabilities !== undefined &&
    input.channelCapabilities !== null &&
    !isPureReadAction(subjectType, action, eventKey)
  ) {
    const decision = resolveChannelCapabilityDecision(
      input.channelCapabilities
    );
    if (decision === "block") {
      return { verdict: "deny", reason: CHANNEL_BLOCK_REASON };
    }
    if (decision === "propose") {
      return {
        verdict: "propose",
        reason: PROPOSE_REASON.CHANNEL_PROPOSE,
        reasonCode: "CHANNEL_PROPOSE",
      };
    }
    // decision === "act" → fall through to DEFAULT_AUTO_APPROVE.
  }

  // 8. DEFAULT_AUTO_APPROVE whitelist → execute.
  if (isAutoApproved(laneKey)) {
    return { verdict: "execute" };
  }

  // 9. Default → propose (caller supplies its own reasoning) — unless the
  // write lands as the person's held draft (B6): their accept is the ask.
  if (input.heldAsDraft === true && isHeldDraftWrite(eventKey)) {
    return { verdict: "execute" };
  }
  return { verdict: "propose" };
}

/**
 * NON-WIDENABLE FLOOR — the reason code of the floor that makes `eventKey`
 * propose whatever a governance rule says, or `null` when a rule could resolve
 * it. A stored `auto` rule on such a key can never fire.
 *
 * DERIVED, never a list: it asks {@link decideAgentPolicy} itself with a
 * rung-2.8 `auto` verdict and no other context. The only rungs that can still
 * answer "propose" are the ones keyed on the event key alone — today ADMIN,
 * HUMAN_GATE, ARBITRARY_EXECUTION, AGENT_SCHEMA_DEFINITION,
 * AGENT_STRUCTURE_WRITE and DESTRUCTIVE_HARD_FLOOR — so a new floor of that
 * shape joins by existing.
 *
 * NOT covered, on purpose: context-dependent rungs (2.07 pod-admin schema,
 * 2.1 forcePropose, 2.55 untrusted origin, 2.56 ceiling). A rule on those keys
 * still fires whenever the context is absent. Globs (`*`, `entity.*`) also
 * cover widenable keys, so they are never non-widenable here.
 *
 * `floorsYield`: the pod's floor switches (`readPodFloorsYield`). A family
 * switched on is not a floor here either, so a person may write the rule it
 * yields to through the rule doors.
 */
export function nonWidenableFloorFor(
  eventKey: string,
  floorsYield?: AgentPolicyInput["floorsYield"]
): string | null {
  if (eventKey.includes("*")) return null;
  const dot = eventKey.lastIndexOf(".");
  if (dot <= 0 || dot === eventKey.length - 1) return null;
  const decided = decideAgentPolicy({
    subjectType: eventKey.slice(0, dot),
    action: eventKey.slice(dot + 1),
    governanceRuleVerdict: "auto",
    // A rule on this exact key names the write (2.8, the outward floor).
    governanceRuleNamesWrite: true,
    floorsYield,
  });
  return decided.verdict === "propose" ? (decided.reasonCode ?? null) : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// REVERSIBILITY — "easily reversible = direct; disruptive = proposal"
// ═══════════════════════════════════════════════════════════════════════════
/**
 * Founder decision (2026-09-28): by default an agent with access to a
 * workspace/project ACTS DIRECTLY on anything easily reversible (create,
 * update, link, attach, capture…) — each lands as an `auto_approved` receipt
 * the person can undo — and only DISRUPTIVE writes become proposals.
 *
 * CLASSIFIED, not listed: every gate door is named here, so a new door nobody
 * classified does not compile (the coverage-floor idiom). Fail-closed:
 * `isReversibleWrite` answers `false` for any key that is not a door here.
 *
 * DERIVED CONSTRAINTS (policy.test.ts / reversible-default.test.ts): a door
 * that any non-widenable floor catches is `disruptive` (the floors win anyway —
 * the class must not claim what it cannot deliver), and no reversible door
 * carries a DESTRUCTIVE verb.
 *
 * `disruptive` groups, for the reader:
 *   scope   — widens who can see/act (members, shares, exposure, filing, keys)
 *   egress  — a new ability to act outside the pod (tools, skills, capabilities)
 *   gov     — changes how agents are governed or instructed (rules)
 *   schema  — changes what the pod can hold (kinds, roles, fields, relation types)
 *   struct  — changes what the pod does / how it is organised (explicit choice)
 *   effect  — a side effect a person experiences (a message, a run, a shell)
 *   destroy — delete / archive / merge (DESTRUCTIVE floor)
 */
export const REVERSIBILITY_DOOR_CLASS = {
  "a2ai/join": "disruptive", // scope: an agent joins a room
  "agent/updateCapabilities": "disruptive", // scope (ADMIN)
  "agentTemplate/update": "disruptive", // effect: what a computer runs, which skills agents get
  "aiProvider/create": "disruptive", // scope (ADMIN)
  "aiProvider/delete": "disruptive", // destroy / ADMIN
  "aiProvider/update": "disruptive", // scope (ADMIN)
  "apiKey/create": "disruptive", // scope (ADMIN)
  "apiKey/delete": "disruptive", // destroy / ADMIN
  "apiKey/update": "disruptive", // scope: a credential
  "app/connect": "disruptive", // scope: grants an app reach into the pod
  "artifact/create": "reversible",
  "artifact/setState": "reversible",
  "automation/activate": "disruptive", // struct (2.09)
  "automation/archive": "disruptive", // destroy (soft: the row stays)
  "automation/create": "disruptive", // struct (2.09)
  "automation/delete": "disruptive", // destroy
  "automation/execute": "disruptive", // effect: runs steps now
  "automation/update": "disruptive", // struct (2.09)
  "bento/arrange": "reversible",
  "capability/add_credential": "disruptive", // scope: a key a capability can act with
  "capability/attach": "disruptive", // egress
  "capability/create": "disruptive", // egress
  "capability/delete": "disruptive", // destroy: uninstalls it with its own tools and skills
  "capability/delete_credential": "disruptive", // destroy: a credential stops working
  "capability/renderer.set": "disruptive", // struct: how a capability renders everywhere
  "capability/update_credential": "disruptive", // scope: which key a capability acts with
  "cell/allow_sites": "disruptive", // egress: a frame reaches a website
  "cell/create": "disruptive", // struct (2.09)
  "cell/define": "disruptive", // struct (2.09)
  "cell/install": "disruptive", // struct (2.09)
  "cell/retire": "disruptive", // struct (2.09): every view drawing it loses its renderer
  "cell/update": "reversible", // config patch of an existing placement
  "channel/bind": "disruptive", // scope: wires a room to a bridge
  "channel/create_branch": "disruptive", // struct: a new room the person must see
  "channel/create_external": "disruptive", // effect: an outside channel
  "channel/delete_external": "disruptive", // destroy: the mirrored conversation and its messages
  "channel/merge_branch": "disruptive", // destroy (merge)
  "channel/unbind": "disruptive", // scope
  "command/execute": "disruptive", // effect: a shell (2.06)
  "installation/request": "disruptive", // effect: install steps run on a person's computer
  "context/link": "reversible",
  "document/create": "reversible",
  // A document's delete (soft: `deleted_at`, recoverable for 30 days): an
  // agent only ever PROPOSES it, as it does `entity/delete`.
  "document/delete": "disruptive", // destroy
  "document/section_update": "reversible", // version history restores it
  "document/session_narrative_update": "reversible",
  "document/refresher_section_update": "reversible", // version history restores it
  "document/update": "reversible", // version history restores it
  "entity/create": "reversible",
  "entity/delete": "disruptive", // destroy
  // Delete for good (founder decision 3, 19 Dec 2026): no row is left to undo.
  "entity/delete_pack": "disruptive", // destroy, many records in one review
  "entity/purge": "disruptive", // destroy, permanent
  "entity/renderer.set": "reversible", // one record's view
  // Undoing a restore is a delete, which an agent can only propose: not
  // cheaply reversible by the actor, so an agent's restore proposes, as its
  // delete does (UI practices plan 0655ce1e, N3).
  "entity/restore": "disruptive",
  "entity/update": "reversible", // kind/scope change is forcePropose'd (2.1)
  "entity/update_pack": "disruptive", // many records in one review; no pack undo
  "entity/transition": "reversible", // a status move is moved back; done/lost floored (2.85)
  "facet/attach": "reversible",
  "facet/detach": "reversible", // soft-delete; re-attach recovers it
  "facet/update": "reversible",
  "focus_session/assign_agent": "disruptive", // effect: another agent starts work
  "focus_session/remove_agent": "disruptive", // effect: another agent's work stops
  "focus_session/orchestrate": "disruptive", // effect: pauses other running work, wakes its agents
  "focus_session/create": "reversible",
  "focus_session/grant_capability": "disruptive", // egress
  "focus_session/update": "reversible", // a criteria change is floored (2.1)
  // Archiving or rewriting a runbook by name (`DELETE` / `PUT
  // /knowledge/{key}`, the MCP global capture): the value it replaces is not
  // kept, so no undo.
  "knowledgeKey/archive": "disruptive", // destroy (soft: the row stays)
  // A pod-wide runbook (`POST /knowledge`): a create, archivable — the same
  // class as the document it folds to on the grant (S6).
  "knowledgeKey/create": "reversible",
  "knowledgeKey/update": "disruptive", // struct (overwrites a runbook)
  "link/create": "reversible",
  "link/delete": "disruptive", // destroy (and un-filing)
  // An agent's proposal to ORGANISE the person's Library (groups, membership,
  // notes, target space, a build request). Always `forcePropose`d by its door
  // (founder 2026-10-18: an agent only PROPOSES Library organisation); classed
  // disruptive so no `@reversible` class rule can widen it either.
  "library/organize": "disruptive",
  "connection/delete_account": "disruptive", // destroy: revokes the account at the provider
  "messaging/delete_account": "disruptive", // destroy: removes the account at the provider
  "messaging/import_history": "disruptive", // effect: reads every chat of an account into people's channels
  // A personality's instructions are prompt text agents wear (gov). Archiving
  // one keeps the row (destroy-soft). All three always ask (2.05).
  "personality/archive": "disruptive", // destroy (soft)
  "personality/create": "disruptive", // gov
  "personality/update": "disruptive", // gov
  "playbook/archive": "disruptive", // destroy
  "playbook/create": "disruptive", // struct (2.09)
  "playbook/promote": "disruptive", // struct (2.09)
  "playbook/run": "disruptive", // effect: starts a process that fans out
  "playbook/set_run_choice": "disruptive", // floored (D7): who runs the person's work is theirs to approve
  "playbook/update": "disruptive", // struct (2.09)
  "playbook_run/update": "reversible", // run orchestration
  "proactive/recap": "disruptive", // effect: a message is read, not undone
  "profile/create": "disruptive", // schema (2.08)
  "profile/grant_access": "disruptive", // scope (ADMIN)
  "profile/change_scope": "disruptive", // scope (ADMIN)
  "profile/renderer.set": "disruptive", // struct (2.09)
  "project/create": "disruptive", // struct: a new commitment (explicit choice)
  "project/delete": "disruptive", // destroy
  "project/file_entities": "disruptive", // scope: exposes records to members
  "project/instantiate_from_playbook": "disruptive", // struct
  "project/spawn_from_session": "disruptive", // struct
  "project/update": "disruptive", // one patch can archive it or move its home
  "projectMember/create": "disruptive", // scope (ADMIN)
  "property_def/create": "disruptive", // schema
  "property_def/update": "disruptive", // schema
  "relation/create": "reversible", // exposure edges ride relation/expose (ADMIN)
  "relation/delete": "disruptive", // destroy
  "relation/expose": "disruptive", // scope (ADMIN)
  "relation/update": "reversible",
  "relation_def/create": "disruptive", // schema
  "role/create": "disruptive", // scope (ADMIN): the RBAC permission table
  "role/delete": "disruptive", // destroy
  "role/update": "disruptive", // scope (ADMIN)
  "rule/create": "disruptive", // gov: a standing instruction to agents
  "rule/update": "disruptive", // gov
  "secret/delete": "disruptive", // destroy: a stored secret stops working
  "share/create": "disruptive", // scope (ADMIN)
  "skill/create": "disruptive", // egress
  "skill/delete": "disruptive", // destroy
  "skill/update": "disruptive", // egress
  // An attached surface (Surfaces P3): UI everyone who opens the object sees.
  "surface/attach": "disruptive", // struct: a screen added to an object's page
  "surface/create": "disruptive", // struct: a new body, attached to an object
  "surface/detach": "disruptive", // struct: a screen taken off an object's page
  "tool/create": "disruptive", // egress
  "tool/delete": "disruptive", // destroy
  "tool/provisionWebhook": "disruptive", // scope: mints or rotates the secret inbound URL
  "tool/setAuthBinding": "disruptive", // egress: whose credential the tool runs with
  "tool/update": "disruptive", // egress
  "track/assign_agent": "disruptive", // effect: another agent starts work on the goal
  "track/create": "disruptive", // struct: a new ongoing method on a project
  "track/update": "reversible", // advance / params / status — orchestration
  "vault/grant": "disruptive", // scope: a principal may now redeem a secret
  "view/create": "reversible",
  "view/update": "reversible",
  // Replaces a whole board, the pieces a person kept included, and records
  // nothing to restore the previous content: a proposal by default, like
  // changing or removing shapes below (founder, 2026-11-13). An agent adds
  // to a board through `whiteboard/place`; a person is never gated.
  "view/updateContent": "disruptive",
  // An agent's NEW shapes on a whiteboard (services/whiteboards/
  // place-on-board.ts): applied at once, marked pending for the person to keep
  // or reject on the board (founder, 2026-11-13).
  "whiteboard/place": "reversible",
  // CHANGING or REMOVING shapes already on a board (a person's work): a
  // proposal by default (founder, 2026-11-13). Removal is destroy.
  "whiteboard/update_shapes": "disruptive",
  "whiteboard/delete_shapes": "disruptive",
  "widget/register": "disruptive", // struct (2.09)
  "workspace/adopt": "disruptive", // scope
  "workspace/archive": "disruptive", // destroy
  "workspace/configure_public_projection": "disruptive", // scope: public
  "workspace/create": "disruptive", // struct (2.09)
  "workspace/declare_source": "disruptive", // scope: a data edge
  "workspace/bind_need": "disruptive", // scope: the provider every run uses
  "workspace/delete": "disruptive", // destroy / ADMIN
  "workspace/restore": "disruptive", // ADMIN
  "workspace/update": "disruptive", // ADMIN
  "workspaceMember/add": "disruptive", // scope (ADMIN)
  "workspaceMember/remove": "disruptive", // scope (ADMIN)
  "workspaceMember/updateRole": "disruptive", // scope (ADMIN)
} as const satisfies Record<GateWriteDoor, "reversible" | "disruptive">;

/** The `${subject}.${action}` event keys an agent may perform directly by default. */
export const REVERSIBLE_EVENT_KEYS: readonly string[] = (
  Object.keys(REVERSIBILITY_DOOR_CLASS) as GateWriteDoor[]
)
  .filter((door) => REVERSIBILITY_DOOR_CLASS[door] === "reversible")
  .map((door) => door.replace("/", "."));

/**
 * The CLASS pattern a `governance_rules.target_pattern` may carry: it matches
 * exactly the {@link REVERSIBLE_EVENT_KEYS}. The pod default is ONE row with
 * this pattern (principal any, scope pod, verdict auto) — migration 0282,
 * toggled from Settings. Ranked like a glob (specificity 1), so any more
 * specific rule still wins, and every floor returns before rung 2.8.
 */
export const REVERSIBLE_CLASS_PATTERN = "@reversible";

/** Is this event key an easily-reversible write? Fail-closed for unknown keys. */
export function isReversibleWrite(eventKey: string): boolean {
  return REVERSIBLE_EVENT_KEYS.includes(eventKey);
}

// ═══════════════════════════════════════════════════════════════════════════
// REACH — WHERE a gate door's write lands (typed, one per door)
// ═══════════════════════════════════════════════════════════════════════════
/**
 * WHERE a write reaches, the second axis beside reversibility. The class
 * above says whether a write is cheap to undo; the reach says what it touches.
 * They are independent: `entity/restore` stays inside the pod yet is
 * disruptive, `facet/detach` is reversible and internal.
 *
 *   internal     — the pod's own records (create, edit, link, arrange)
 *   struct       — what the pod DOES or how it is organised (automations,
 *                  playbooks, cells, spaces, projects, surfaces)
 *   schema       — what the pod can HOLD (kinds, roles, fields, relation types)
 *   effect       — a run or side effect inside the pod a person experiences
 *                  (a run starts, another agent starts or stops, a shell)
 *   outward      — leaves the pod: an outside channel, a bridge, a provider
 *                  import, a computer install, a message read outside
 *   egress       — a new ABILITY to act outside (tools, skills, capabilities)
 *   scope        — widens who can see or act (members, shares, keys, filing)
 *   gov          — how agents are governed or instructed (rules)
 *   destroy-soft — delete / archive that keeps the row (restorable)
 *   destroy-hard — delete / merge with no recoverable row, or not verified
 *                  to keep one (fail closed)
 *
 * TYPED, NOT A COMMENT. These were comment groups on
 * {@link REVERSIBILITY_DOOR_CLASS}; a class row that opens "everything
 * internal" must never pick up an outward or scope door by accident (H3 of the
 * Simple/Careful research). `satisfies Record<GateWriteDoor, DoorReach>`
 * makes a new door nobody gave a reach fail to compile; the tripwire in
 * `door-reach.test.ts` pins the derived constraints (a destructive action is
 * a destroy reach, a reversible door is internal, a floored structure door is
 * struct, the schema floor is schema).
 *
 * Read by two decisions: the agent postures (`postures.ts`), which derive
 * their coverage from {@link POD_CLASS_REACHABLE_EVENT_KEYS}, and the
 * optimistic pod's `@internal` row ({@link INTERNAL_CLASS_EVENT_KEYS},
 * {@link isSoftDestroyWrite}).
 */
export const DOOR_REACHES = [
  "internal",
  "struct",
  "schema",
  "effect",
  "outward",
  "egress",
  "scope",
  "gov",
  "destroy-soft",
  "destroy-hard",
] as const;
export type DoorReach = (typeof DOOR_REACHES)[number];

export const GATE_DOOR_REACH = {
  "a2ai/join": "scope", // an agent joins a room
  "agent/updateCapabilities": "scope",
  "agentTemplate/update": "effect", // what a computer runs, which skills agents get
  "aiProvider/create": "scope",
  "aiProvider/delete": "destroy-hard",
  "aiProvider/update": "scope",
  "apiKey/create": "scope",
  "apiKey/delete": "destroy-hard",
  "apiKey/update": "scope",
  "app/connect": "scope",
  "artifact/create": "internal",
  "artifact/setState": "internal",
  "automation/activate": "struct",
  "automation/archive": "destroy-soft", // the row stays
  "automation/create": "struct",
  "automation/delete": "destroy-hard",
  "automation/execute": "effect", // runs steps now
  "automation/update": "struct",
  "bento/arrange": "internal",
  "capability/add_credential": "scope",
  "capability/attach": "egress",
  "capability/create": "egress",
  "capability/delete": "destroy-hard",
  "capability/delete_credential": "destroy-hard",
  "capability/renderer.set": "struct",
  "capability/update_credential": "scope",
  "cell/allow_sites": "egress",
  "cell/create": "struct",
  "cell/define": "struct",
  "cell/install": "struct",
  "cell/retire": "struct",
  "cell/update": "internal",
  "channel/bind": "outward", // wires a room to an outside bridge
  "channel/create_branch": "struct",
  "channel/create_external": "outward",
  "channel/delete_external": "destroy-hard", // removed at the provider
  "channel/merge_branch": "destroy-hard",
  "channel/unbind": "scope",
  "command/execute": "effect", // a shell
  "installation/request": "outward", // install steps run on a person's computer
  "context/link": "internal",
  "document/create": "internal",
  "document/delete": "destroy-soft", // soft delete (`deleted_at`), restorable for 30 days
  "document/section_update": "internal",
  "document/session_narrative_update": "internal",
  "document/refresher_section_update": "internal",
  "document/update": "internal",
  "entity/create": "internal",
  "entity/delete": "destroy-soft", // soft delete, restorable until purge
  "entity/delete_pack": "destroy-soft", // N soft deletes, undone as one
  // The purge itself: the row and its documents are gone. Never yields to the
  // optimistic pod's `@internal` row (`isSoftDestroyWrite` reads soft only).
  "entity/purge": "destroy-hard",
  "entity/renderer.set": "internal",
  "entity/restore": "internal",
  "entity/update": "internal",
  "entity/update_pack": "internal",
  "entity/transition": "internal",
  "facet/attach": "internal",
  "facet/detach": "internal",
  "facet/update": "internal",
  "focus_session/assign_agent": "effect",
  "focus_session/remove_agent": "effect",
  "focus_session/orchestrate": "effect",
  "focus_session/create": "internal",
  "focus_session/grant_capability": "egress",
  "focus_session/update": "internal",
  "knowledgeKey/archive": "destroy-soft", // the row stays, status archived
  "knowledgeKey/create": "internal",
  "knowledgeKey/update": "internal",
  "link/create": "internal",
  "link/delete": "destroy-hard",
  "library/organize": "struct",
  "connection/delete_account": "destroy-hard",
  "messaging/delete_account": "destroy-hard",
  "messaging/import_history": "outward", // reads an outside account's chats in
  // A personality is a standing instruction agents wear (as a rule is).
  "personality/archive": "destroy-soft", // the row stays
  "personality/create": "gov",
  "personality/update": "gov",
  "playbook/archive": "destroy-soft",
  "playbook/create": "struct",
  "playbook/promote": "struct",
  "playbook/run": "effect",
  "playbook/set_run_choice": "struct",
  "playbook/update": "struct",
  "playbook_run/update": "internal",
  "proactive/recap": "outward", // a message is read, not undone
  "profile/create": "schema",
  "profile/grant_access": "scope",
  "profile/change_scope": "scope",
  "profile/renderer.set": "struct",
  "project/create": "struct",
  "project/delete": "destroy-hard",
  "project/file_entities": "scope", // exposes records to members
  "project/instantiate_from_playbook": "struct",
  "project/spawn_from_session": "struct",
  "project/update": "scope", // one patch can move its home
  "projectMember/create": "scope",
  "property_def/create": "schema",
  "property_def/update": "schema",
  "relation/create": "internal",
  "relation/delete": "destroy-hard", // a hard delete today
  "relation/expose": "scope",
  "relation/update": "internal",
  "relation_def/create": "schema",
  // `routers/roles.ts`: the RBAC roles, who may do what. An admin act
  // (founder, 17 Dec 2026: admin asks in every mode), never the schema reach
  // `@internal` opens; floored at rung 2 (ADMIN_ACTIONS_LIVE).
  "role/create": "scope",
  "role/delete": "destroy-hard",
  "role/update": "scope",
  "rule/create": "gov",
  "rule/update": "gov",
  "secret/delete": "destroy-hard", // no door puts a deleted secret back yet
  "share/create": "scope",
  "skill/create": "egress",
  "skill/delete": "destroy-hard",
  "skill/update": "egress",
  "surface/attach": "struct",
  "surface/create": "struct",
  "surface/detach": "struct",
  "tool/create": "egress",
  "tool/delete": "destroy-hard",
  "tool/provisionWebhook": "scope", // mints the secret inbound URL
  "tool/setAuthBinding": "egress",
  "tool/update": "egress",
  "track/assign_agent": "effect",
  "track/create": "struct",
  "track/update": "internal",
  "vault/grant": "scope",
  "view/create": "internal",
  "view/update": "internal",
  "view/updateContent": "internal",
  "whiteboard/place": "internal",
  "whiteboard/update_shapes": "internal",
  "whiteboard/delete_shapes": "destroy-hard",
  "widget/register": "struct",
  "workspace/adopt": "scope",
  "workspace/archive": "destroy-soft",
  "workspace/configure_public_projection": "scope", // public
  "workspace/create": "struct",
  "workspace/declare_source": "scope",
  "workspace/bind_need": "scope",
  "workspace/delete": "destroy-hard",
  "workspace/restore": "scope",
  "workspace/update": "scope",
  "workspaceMember/add": "scope",
  "workspaceMember/remove": "scope",
  "workspaceMember/updateRole": "scope",
} as const satisfies Record<GateWriteDoor, DoorReach>;

/** The reach of a gate door. */
export function doorReach(door: GateWriteDoor): DoorReach {
  return GATE_DOOR_REACH[door];
}

/**
 * The reaches a POD-WIDE CLASS ROW opens: `@reversible` (internal),
 * `@own-organise` (its own closed list, below), the two floor families
 * (struct, schema), and the optimistic pod's `@internal` (internal, struct,
 * schema, and soft deletes with Undo: plan bae93631 §3, founder 15 Dec 2026;
 * plus rules and skills by name, {@link INTERNAL_CLASS_PATTERN}). Every other
 * reach stays behind a floor or a rule that names the write. Read by the
 * agent postures: a stricter agent must take back every write one of these
 * rows could open for it.
 */
export const POD_CLASS_REACHES = [
  "internal",
  "struct",
  "schema",
  "destroy-soft",
] as const satisfies readonly DoorReach[];

// ═══════════════════════════════════════════════════════════════════════════
// THE OPTIMISTIC POD — `@internal` (founder, 17 Dec 2026)
// ═══════════════════════════════════════════════════════════════════════════
/**
 * "By default no friction for a person creating and using the pod: we take as
 * a principle that the AI will do the right things, and we only gate what has
 * real impact: sending data to a tool, or a write whose reactions reach
 * outside." Built on the accepted Simple/Careful design: ONE `governance_rules`
 * class row (principal any, scope pod, action, this pattern), the mode derived
 * from the rows, never a `*` rule.
 *
 * On (an active `auto` row), the row does two things, both for the writes it
 * opens and only for an attributed agent:
 *   - at rung 2.8 it matches them like `@reversible` (ranked like a glob, so a
 *     person's more specific rule, an agent's posture and a person's Never all
 *     outrank it; `resolveGovernanceRule`);
 *   - it yields the floors NO other switch yields
 *     (`AgentPolicyInput.floorsYield.internal`): the rest of 2.09 (automation
 *     and playbook edits, cells, renderer promotion), 2.09 (page), and 2.5 for
 *     a soft delete or an archive. The two floor families keep their own
 *     switches (`@agent-defines-kinds`, `@agent-builds-structure`), which the
 *     optimistic preset turns on beside it, so each switch under "Advanced"
 *     still says what it does.
 *
 * Every floor that stays a person's in every mode still returns first: admin
 * (members, roles, keys, AI providers), human gates (connecting apps and
 * agents, installs, tools), the shell, the done/lost and person-only status
 * floors, forced proposals (scope or kind change, criteria, a possible twin),
 * the outward floor (capability runs, sends) and a person's Never.
 */
export const INTERNAL_CLASS_PATTERN = "@internal";

/** The typed reaches `@internal` opens: what stays inside the pod. */
export const INTERNAL_CLASS_REACHES = POD_CLASS_REACHES;

/**
 * Doors OUTSIDE those reaches the class opens by name (founder brief, 17 Dec
 * 2026: "kinds, fields, rules, skills"): a standing instruction to agents
 * (`gov`) and a skill (`egress`, which the born-on rule still judges: only
 * prose and code that reaches nothing outside turn on without a person).
 * Tools, capabilities and grants stay out.
 */
const INTERNAL_CLASS_NAMED_DOORS = [
  "rule/create",
  "rule/update",
  "skill/create",
  "skill/update",
] as const satisfies readonly GateWriteDoor[];

/**
 * Doors INSIDE those reaches the class never opens:
 *   - who runs the person's work from now on (run choice v3, decision D7) is
 *     theirs to approve;
 *   - archiving a personality (what agents wear is a person's to change,
 *     decision 689e87e9);
 *   - installing a marketplace cell type: an install, which asks in every
 *     mode (founder brief, 17 Dec 2026: "installs" are an always-ask floor);
 *   - archiving a knowledge key (a runbook every agent recalls).
 */
const INTERNAL_CLASS_WITHHELD_DOORS = [
  "playbook/set_run_choice",
  "cell/install",
  // Archiving a personality takes away what agents wear: a person's act in
  // every mode (floored at 2.05, HUMAN_GATE_EVENT_KEYS).
  "personality/archive",
  // One review over up to 10,000 records: a person's yes in every mode, though
  // each is a soft delete (floored at 2.05, HUMAN_GATE_EVENT_KEYS).
  "entity/delete_pack",
  // Archiving a runbook kept by name takes it out of every agent's recall: a
  // person's yes in every mode, though the row stays (rung 2.5 holds:
  // destructive verb, not opened by the class).
  "knowledgeKey/archive",
] as const satisfies readonly GateWriteDoor[];

/** The event keys the `@internal` class row opens. DERIVED from the reach. */
export const INTERNAL_CLASS_EVENT_KEYS: readonly string[] = (
  Object.keys(GATE_DOOR_REACH) as GateWriteDoor[]
)
  .filter(
    (door) =>
      ((INTERNAL_CLASS_REACHES as readonly DoorReach[]).includes(
        GATE_DOOR_REACH[door]
      ) ||
        (INTERNAL_CLASS_NAMED_DOORS as readonly GateWriteDoor[]).includes(
          door
        )) &&
      !(INTERNAL_CLASS_WITHHELD_DOORS as readonly GateWriteDoor[]).includes(
        door
      )
  )
  .map((door) => door.replace("/", "."));

/** Is this event key one the `@internal` class row opens? Fail-closed. */
export function isInternalClassWrite(eventKey: string): boolean {
  return INTERNAL_CLASS_EVENT_KEYS.includes(eventKey);
}

/**
 * A soft delete or an archive: a gate door whose typed reach is
 * `destroy-soft` (the row stays, restorable). The only destructive writes the
 * optimistic pod yields rung 2.5 for; a purge, a merge and every
 * `destroy-hard` door keep the floor. Fail-closed for any other key.
 */
export function isSoftDestroyWrite(eventKey: string): boolean {
  const door = eventKey.replace(".", "/");
  return (
    Object.hasOwn(GATE_DOOR_REACH, door) &&
    GATE_DOOR_REACH[door as GateWriteDoor] === "destroy-soft" &&
    isInternalClassWrite(eventKey)
  );
}

/**
 * The rung-2.09 keys `@internal` yields: the floored structure doors the class
 * opens that the `@agent-builds-structure` switch does not already yield
 * (automation and playbook edits, playbook promotion, cells, renderer
 * promotion, `widget/register`). DERIVED, both spellings.
 */
export const INTERNAL_YIELDS_STRUCTURE_EVENT_KEYS: readonly GateEventKey[] = (
  Object.keys(AGENT_STRUCTURE_DOOR_CLASS) as StructureDoor[]
)
  .filter(
    (door) =>
      AGENT_STRUCTURE_DOOR_CLASS[door] === "floored" &&
      !(BUILDS_STRUCTURE_DOORS as readonly string[]).includes(door) &&
      isInternalClassWrite(door.replace("/", "."))
  )
  .flatMap(structureDoorEventKeys);

/** The doors an executable HTML page can come through (`writesHtmlPage`). */
const HTML_PAGE_EVENT_KEYS = [
  "document.create",
  "surface.create",
  "whiteboard.place",
] as const;

/**
 * Does the `@internal` row decide a floor of this write (so its state must be
 * read for `floorsYield.internal`)? Read by the resolver only for these keys.
 */
export function internalYieldsFloorOf(eventKey: string): boolean {
  return (
    (INTERNAL_YIELDS_STRUCTURE_EVENT_KEYS as readonly string[]).includes(
      eventKey
    ) ||
    isSoftDestroyWrite(eventKey) ||
    (HTML_PAGE_EVENT_KEYS as readonly string[]).includes(eventKey)
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// ORGANISING ITS OWN FRESH WORK (FB1020 B3, founder 2026-10-21)
// ═══════════════════════════════════════════════════════════════════════════
/**
 * The organisational moves an agent may make on its OWN FRESH records without
 * a person approving each one — filing them into a project the person named,
 * filing its own session there, closing its own task. Applied directly with
 * a receipt and Undo, when the pod's ONE class row says so.
 *
 * NOT a floor and NOT a second store: ONE `governance_rules` row (principal
 * any, scope pod, action, pattern {@link OWN_ORGANISE_CLASS_PATTERN}, verdict
 * auto), resolved at rung 2.8 like `@reversible` — below every floor.
 *
 * The class covers a write ONLY when its door says so (`ownWorkOrganise`),
 * after the server proved, from the pod's own records and never from the
 * caller's input, that every subject is the SAME KEY's (B7) work, made in the
 * last 24 hours, untouched by a person since, and that the project is one the
 * person named (`own-organise.ts`, @synap/database). Each door passes
 * `forcePropose: !ownWorkOrganise`, so outside the class nothing changes.
 *
 * Closed list. Recording a decision the person made in chat, starting a
 * track, unfiling and a space move are NOT here. Filing its own session into
 * a GOAL (track) of a project the person named is (founder D1, 2026-10-29),
 * through the same `focus_session.update` key and the same proof, but only
 * when the filing writes no `project --uses--> space` stamp, the one part an
 * Undo cannot take back; such a filing stays a proposal.
 */
export const OWN_ORGANISE_CLASS_PATTERN = "@own-organise";

/**
 * Every pod-wide CLASS pattern: each one row a Settings switch owns, never a
 * rule a list mirror, a backfill or a person's rule editor writes or revokes.
 */
export const POD_CLASS_PATTERNS = [
  REVERSIBLE_CLASS_PATTERN,
  OWN_ORGANISE_CLASS_PATTERN,
  INTERNAL_CLASS_PATTERN,
  ...FLOOR_CLASS_PATTERNS,
] as const;

/** The writes the class may cover — each door proves its own subjects. */
export const OWN_ORGANISE_EVENT_KEYS = [
  /** File records into a project (`file-entities.ts`). */
  "project.file_entities",
  /** File its own session into a project or a goal of it (`session-filing-gate.ts`). */
  "focus_session.update",
  /** Close its own task (`move-status.ts`, into a `done` option). */
  "entity.transition",
] as const satisfies readonly GateEventKey[];

/** Is this event key one the own-organise class may cover? */
export function isOwnOrganiseWrite(eventKey: string): boolean {
  return (OWN_ORGANISE_EVENT_KEYS as readonly string[]).includes(eventKey);
}

/**
 * The event keys a pod-wide class row can open: every gate door of a
 * {@link POD_CLASS_REACHES} reach, every key `@internal` opens (which adds
 * rules and skills by name), plus the `@own-organise` list (whose
 * `project.file_entities` is a scope door the class opens only for the agent's
 * own fresh work). DERIVED: a door joins by its reach.
 */
export const POD_CLASS_REACHABLE_EVENT_KEYS: readonly string[] = Array.from(
  new Set([
    ...(Object.keys(GATE_DOOR_REACH) as GateWriteDoor[])
      .filter((door) =>
        (POD_CLASS_REACHES as readonly DoorReach[]).includes(
          GATE_DOOR_REACH[door]
        )
      )
      .map((door) => door.replace("/", ".")),
    ...INTERNAL_CLASS_EVENT_KEYS,
    ...OWN_ORGANISE_EVENT_KEYS,
  ])
);

/**
 * The writes that may land as the person's held DRAFT instead of a proposal
 * (FB1020 B6, founder: an agent-started run "waits as a draft for you to
 * accept"). Closed list: each door holds its own draft.
 */
export const HELD_DRAFT_EVENT_KEYS = [
  /** An agent's direct run (`playbooks.run` → `runPlaybook` holds it). */
  "playbook.run",
] as const satisfies readonly GateEventKey[];

/** Is this event key one that may land as a held draft? */
export function isHeldDraftWrite(eventKey: string): boolean {
  return (HELD_DRAFT_EVENT_KEYS as readonly string[]).includes(eventKey);
}

// ═══════════════════════════════════════════════════════════════════════════
// GOVERNED-WRITE DOOR VOCABULARY
// ═══════════════════════════════════════════════════════════════════════════
/**
 * The `${targetType}/${proposalType}` keys a governed write can file a proposal
 * under. This is the TYPE-LEVEL half of the "every governed write door has an
 * approval half" contract:
 *
 *   • LEFT  (this file)  — the set of keys a proposal can be CREATED under.
 *   • RIGHT (runtime)    — `proposalExecRegistry` + the materializer's action
 *                          guards + the inline `apply-approval.ts` branches.
 *
 * The tripwire `packages/api/src/__tripwires__/governed-writes-have-approval-half.test.ts`
 * asserts LEFT ⊆ RIGHT ∪ ACKNOWLEDGED_GAPS. It reads the RIGHT side LIVE; the
 * LEFT side is these two maps. That is the whole point of putting the
 * vocabulary in the type system: a hand-typed list in the test could only ever
 * find what someone remembered to add.
 *
 * WHY A PAIR-KEYED MAP, and not two unions (`SubjectType` × `Action`):
 * two independent unions accept their full CARTESIAN PRODUCT — with ~45
 * subjects and ~30 actions that is ~1350 accepted combinations for ~90 real
 * doors. `channel/merge` would typecheck perfectly even though the only real
 * door is `channel/merge_branch`, which is exactly the silent miss this
 * contract exists to catch. Only a map keyed on the PAIR pins the pairs that
 * actually exist. The `subjectType`/`action` unions below are DERIVED from the
 * pairs (see {@link GovernedWritePair}) so there is one source, not three.
 *
 * This package is the right home: it has zero Synap dependencies, is already a
 * dependency of `@synap/api`, `@synap/jobs` and `@synap/database` (no new edge,
 * no cycle), and already owns `DEFAULT_AUTO_APPROVE` / `DESTRUCTIVE_ACTIONS`.
 */

/** Which creation door files a proposal under this key. */
export type GovernedWriteCreator =
  /** `checkPermissionOrPropose` (packages/api/src/utils/permission-check.ts). */
  | "gate"
  /** ...and also `checkAutomationWriteOrPropose` (packages/jobs). */
  | "gate+automation"
  /** Filed directly via `insertPendingProposal` / a bespoke proposal insert. */
  | "direct";

/**
 * Doors reachable through the `checkPermissionOrPropose` GATE.
 *
 * `PermissionCheckOpts` is typed as an intersection with the pair union derived
 * from these keys, so a call site CANNOT introduce a new `(subjectType, action)`
 * pair without adding it here — which is what keeps the LEFT side complete
 * without a regex that rots.
 */
export const GATE_WRITE_DOORS = {
  "a2ai/join": "gate",
  "agent/updateCapabilities": "gate",
  // An installed agent template's fields (`agent_templates`), written by a
  // package update (`services/agent-templates/update.ts`). Its `wake` and
  // `harness` are a person's: an agent's change of either always proposes.
  // Approved by `routers/proposals/executors/package-update.ts`.
  "agentTemplate/update": "gate",
  // AI provider config. Writing one sets the baseUrl the IS sends every prompt
  // to, so these are credential-shaped writes in the same class as apiKey/*.
  "aiProvider/create": "gate",
  "aiProvider/delete": "gate",
  "aiProvider/update": "gate",
  "apiKey/create": "gate",
  "apiKey/delete": "gate",
  "apiKey/update": "gate",
  // App Connect (2026-10-06): an app ASKS for the reach it needs and a human
  // approves it. The approval executor writes `apps.approved_requests`; the
  // bearer key is minted on demand by POST /apps/:id/key, so this door always
  // proposes (filed via `createPendingProposal` — the gate ladder can grant an
  // agent, and a granted connect would auto-authorize reach with no review).
  "app/connect": "gate",
  "artifact/create": "gate",
  "artifact/setState": "gate",
  // An agent switching an automation on (`activate`, or `update` to active).
  "automation/activate": "gate",
  // An agent archiving an automation that is not its own never-run work
  // (`automations.archive`; its own never-run one applies at the door).
  "automation/archive": "gate",
  "automation/create": "gate",
  "automation/delete": "gate",
  "automation/execute": "gate",
  "automation/update": "gate",
  "bento/arrange": "gate",
  // `POST /capabilities/:id/credentials`: an agent ASKS to add one, on the same
  // terms as `update_credential` below.
  "capability/add_credential": "gate",
  "capability/attach": "gate",
  "capability/create": "gate",
  // `DELETE /capabilities/containers/:id` and `capabilities.uninstall`: an agent
  // ASKS to uninstall; `delete` is a DESTRUCTIVE_ACTIONS token, so it always
  // proposes. Approving replays it as the approver, whose owner / pod-admin
  // floor runs again (`routers/proposals/executors/capability.ts`).
  "capability/delete": "gate",
  // `DELETE /capabilities/:id/credentials/:credentialId`: an agent ASKS to
  // remove a credential; `delete` is a DESTRUCTIVE_ACTIONS token, so it always
  // proposes. Approving removes it as the approver, who must own it
  // (`routers/proposals/executors/capability-credential.ts`).
  "capability/delete_credential": "gate",
  "capability/renderer.set": "gate",
  // `PATCH /capabilities/:id/credentials/:credentialId`: an agent ASKS to
  // change a credential; a HUMAN_GATE_EVENT_KEYS floor keeps it asking. The
  // request never holds a key: a person adds the new one on it, and approving
  // applies it as them
  // (`routers/proposals/executors/capability-credential.ts`).
  "capability/update_credential": "gate",
  // An agent's ask that a person let a cell reach the websites it declared
  // (`services/cells/cell-sites-request.ts`); always asks (rung 2.05).
  // Approved by `routers/proposals/executors/cell.ts`.
  "cell/allow_sites": "gate",
  "cell/create": "gate",
  "cell/define": "gate",
  // `POST /cells/install` and `DELETE /cells/:typeKey` (Hub REST). Approved by
  // `routers/proposals/executors/cell.ts`.
  "cell/install": "gate",
  "cell/retire": "gate",
  "cell/update": "gate",
  "channel/bind": "gate",
  "channel/create_branch": "gate",
  "channel/create_external": "gate",
  // `DELETE /messaging/channels/:id` (2026-11-04, finding 6a6bcb5f): unlinking
  // an external conversation deletes its channel and every mirrored message.
  // `delete` is a DESTRUCTIVE_ACTIONS token, so an agent's ask always proposes;
  // approving deletes it as the approver (`routers/proposals/executors/messaging.ts`).
  "channel/delete_external": "gate",
  "channel/merge_branch": "gate",
  "channel/unbind": "gate",
  "command/execute": "gate",
  // Ask for a capability on one of the person's computers: install, update
  // or remove (reconciliation f75fbb48 §3.4). A person's ask applies; an
  // agent's is a proposal the person approves, with a fresh sign-in
  // (`routers/proposals/executors/installations.ts`). A verify or a repair at
  // the approved version never reaches the gate.
  "installation/request": "gate",
  "context/link": "gate",
  "document/create": "gate",
  // A document's delete: soft (`documents.deleted_at`, recoverable for 30
  // days). An agent's is always a proposal (`requestDocumentDelete`, MCP
  // `synap_delete_document`); approving it runs the same soft delete as the
  // approver (an owner or space admin). Refused up front for another
  // object's body and for a document with a live publication. Executor:
  // `document/delete`.
  "document/delete": "gate",
  // The session-document section write door (services/session-document). Two
  // keys for one door, chosen server-side: `session_narrative_update` is an
  // agent writing its OWN session's document (the D10 auto rule names it);
  // `section_update` is every other section write (no rule → proposal).
  "document/section_update": "gate",
  "document/session_narrative_update": "gate",
  // D4: a living document's BOUND refresher rewriting its own existing AI
  // sections (the patch door picks it from server facts; a stored auto rule
  // names it, like D10). Every other section write stays `section_update`.
  "document/refresher_section_update": "gate",
  // The document patch door (`applyDocumentPatch`) for anything that is not a
  // section-only patch: `replace_text` / `append` / `replace_all` / `set_title`, and the
  // full-replace aliases (REST PATCH, MCP update_entity.content, IS
  // update_document). Deliberately NOT in DEFAULT_AUTO_APPROVE: an agent's edit
  // is a proposal unless a `governance_rules` row says otherwise (D-gov), and an
  // agent `replace_all` is forced to a proposal by the door.
  "document/update": "gate",
  "entity/create": "gate+automation",
  "entity/delete": "gate",
  // Many records removed with ONE approval (`services/entities/delete-pack.ts`).
  // Always `forcePropose`d. Executor: `entity/delete_pack`.
  "entity/delete_pack": "gate",
  // Delete for good, by approval only (founder decision 3, 19 Dec 2026): an
  // AI asks (`requestEntityPurge`, reached through the delete door with
  // `permanent`); the door files a pending proposal whoever calls it, and
  // approving it runs the pod admin's permanent delete (`purgeEntityForGood`)
  // as the approver. Executor: `entity/purge`.
  "entity/purge": "gate",
  "entity/renderer.set": "gate",
  // `entities.restore`, the undo of `entity/delete`. Executor: `entity/restore`.
  "entity/restore": "gate",
  "entity/update": "gate+automation",
  // R1 batch writes: the items of one `updateEntities` call that need review,
  // filed as ONE pack (`services/entities/update-entities.ts`). Always
  // `forcePropose`d. Executor: `entity/update_pack`.
  "entity/update_pack": "gate",
  // Work model L2: a lifecycle status move — the `moveStatus` door (api) and
  // the automation output path (jobs). Executor: `entity/transition`.
  "entity/transition": "gate+automation",
  "facet/attach": "gate",
  "facet/detach": "gate",
  "facet/update": "gate",
  // An AGENT handing a session to ANOTHER agent (founder, 2026-10-12: "if not
  // overridden, ask for approval for non-cancelable actions"). Putting a second
  // agent on the roster starts that agent's work — a worker picks it up, an
  // external one spends a provider run — and that cannot be called back. So it
  // is its own door, deliberately NOT in DEFAULT_AUTO_APPROVE: it proposes by
  // default (rung 9) and a `governance_rules` row naming it (rung 2.8) is the
  // override. Classed `disruptive`, so the `@reversible` class row never widens
  // it. A person staffing their own session, and an agent adding ITSELF, never
  // reach this door (`services/focus-sessions/agent-hand-off.ts`).
  "focus_session/assign_agent": "gate",
  // An AGENT taking ANOTHER agent off a session (`removeAgentId`,
  // `gateAgentRemoval`): the work of the agent taken off stops. Its own door,
  // NOT `assign_agent`: an `auto` rule a person granted for hand-offs must
  // never also let that agent remove any other agent from any of their
  // sessions. Not in DEFAULT_AUTO_APPROVE, classed `disruptive`: it proposes
  // unless a rule naming THIS door says auto. An agent removing ITSELF and a
  // person never reach it.
  "focus_session/remove_agent": "gate",
  // Starting an orchestrator over N running sessions (D5): it pauses each one
  // on the person's yes and posts into their rooms, waking their agents —
  // work other agents were doing stops, which approving cannot undo. Its own
  // door, NOT in DEFAULT_AUTO_APPROVE: an agent (the Operations view, a
  // pod-app) proposes; a person in a signed-in client applies it at once.
  "focus_session/orchestrate": "gate",
  "focus_session/create": "gate",
  "focus_session/grant_capability": "gate",
  "focus_session/update": "gate+automation",
  // `POST /knowledge` (S6, 2026-10-20): a pod-wide runbook create, replayed on
  // approval by `routers/proposals/executors/knowledge-key.ts`.
  // Archiving or rewriting an existing key by name (the one write of a key,
  // `services/knowledge/write-knowledge-key.ts`), replayed on approval by the
  // same executors file.
  "knowledgeKey/archive": "gate",
  "knowledgeKey/create": "gate",
  "knowledgeKey/update": "gate",
  "library/organize": "gate",
  "link/create": "gate",
  // Removing an edge — today only `project --uses--> workspace` (MCP
  // `synap_project_use_workspace {remove:true}`), replayed on approval by
  // `routers/proposals/executors/link.ts`. `delete` is a DESTRUCTIVE_ACTIONS
  // verb, so an agent's removal always proposes.
  "link/delete": "gate",
  // `POST /messaging/accounts/:id/import-history` (founder, 2026-11-03): an
  // agent ASKS for an account's history import; the person's approval queues
  // it (`routers/proposals/executors/messaging.ts`).
  // `DELETE /messaging/accounts/:id` (2026-11-04, finding 6a6bcb5f): an
  // agent ASKS to disconnect the person's account at the provider (reconnecting
  // needs the person's own login); approving disconnects it as the approver,
  // who must own it (`routers/proposals/executors/messaging.ts`).
  // `DELETE /connectors/connections/:id` and `POST /connectors/disconnect`: an
  // agent ASKS to disconnect one of its person's accounts (`delete` always
  // proposes); approving disconnects it as the approver, who must own it
  // (`routers/proposals/executors/connection.ts`).
  "connection/delete_account": "gate",
  "messaging/delete_account": "gate",
  "messaging/import_history": "gate",
  // A PERSONALITY (prompt text an agent wears on a turn). A person's own
  // write is direct on the signed-in tRPC door (`personalities.upsert` /
  // `archive`); an agent's is filed here by
  // `services/personalities/propose-personality.ts` (MCP and Hub) and always
  // waits for a person (HUMAN_GATE_EVENT_KEYS). Approved by
  // `routers/proposals/executors/personality.ts`.
  "personality/archive": "gate",
  "personality/create": "gate",
  "personality/update": "gate",
  "playbook/archive": "gate",
  "playbook/create": "gate",
  "playbook/promote": "gate",
  "playbook/run": "gate",
  "playbook/set_run_choice": "gate",
  "playbook/update": "gate",
  "playbook_run/update": "gate",
  "proactive/recap": "gate",
  "profile/create": "gate",
  // Grant a workspace access to a SHARED profile (`profiles.grantAccess`).
  // ADMIN-floored (`profile.grant_access`): it widens visibility. Replayed on
  // approval by `routers/proposals/executors/profile.ts`.
  "profile/grant_access": "gate",
  // Change a kind's `scope` / grants / `entityScope` (D13,
  // `services/profiles/change-kind-scope.ts`). ADMIN-floored and
  // `forcePropose`d for agents. Replayed on approval through `profiles.update`
  // by `routers/proposals/executors/profile.ts`.
  "profile/change_scope": "gate",
  "profile/renderer.set": "gate",
  "project/create": "gate",
  "project/delete": "gate",
  // File EXISTING entities into a project (`projects.fileEntities`, MCP
  // `synap_file_into_project`). Minting `belongs_to_project` exposes each
  // record to every project member, so it is an ACCESS decision
  // (`proposal-class.ts` ACCESS_DOORS) and the door passes `forcePropose` — an
  // agent always proposes. Un-filing is `link/delete` (DESTRUCTIVE floor).
  // Replayed on approval by `routers/proposals/executors/project-filing.ts`
  // through the same `linkEntityToProject`, re-floored on the owner.
  "project/file_entities": "gate",
  "project/instantiate_from_playbook": "gate",
  // Session → project. Its OWN door, not `project/create`: the two are
  // materialized by different executors (create takes a name; this takes a
  // sessionId and carries the field mapping, the source rename and the
  // `session --promoted_to--> project` lineage edge), and one proposalType
  // cannot materialize both. Same split `playbook/promote` made off
  // `playbook/create`. RBAC is identical — `requiredPermissionFor` fail-closes
  // an unrecognized verb to "write".
  "project/spawn_from_session": "gate",
  "project/update": "gate",
  "projectMember/create": "gate",
  "property_def/create": "gate",
  // The EDIT door for an existing def (hub `profiles.updatePropertyDef` /
  // `PATCH /api/hub/property-defs/:id`). Added because the CREATE door is
  // slug-idempotent and never converges: a declaration that differs from the
  // stored def is reported `unchanged` and pointed here, rather than silently
  // applied. Gated, and deliberately NOT in DEFAULT_AUTO_APPROVE — narrowing a
  // def's constraints or changing its valueType re-interprets every existing
  // row of every profile that links it. (`property_def.update` was a DEAD key
  // until this door existed; this is its first call site.)
  "property_def/update": "gate",
  "relation/create": "gate",
  // An EXPOSURE edge (`visible_to`, via `relations.exposeToAnchor`). Its own
  // verb, not `relation/create`, because it widens WHO MAY SEE the entity:
  // it lands in the access lane (`ACCESS_DOORS`, proposal-class.ts) and is
  // deliberately absent from DEFAULT_AUTO_APPROVE, where `relation.create`
  // sits. Approval writes the same edge (catch-all alias → materializer create).
  "relation/expose": "gate",
  "relation/delete": "gate",
  "relation/update": "gate",
  "relation_def/create": "gate",
  // The RULE object (NS1 Rule Loop). A rule is persisted as a `skills` row
  // (see packages/api/src/services/rules), but it is its OWN governed door:
  // approving one materializes the rule row AND its lineage edges to the
  // fact/behaviour halves, which `skill/create` knows nothing about.
  "rule/create": "gate",
  // Editing a rule is its OWN door, not `skill/update`: approving one
  // RECOMPILES the sentence, rewrites the automation the rule produced and
  // re-earns the divergence snapshot — work no skill door knows about. It is
  // also the door that ACTIVATES a draft, which is a recompile-and-refuse, not
  // a status flip.
  "rule/update": "gate",
  // `DELETE /vault/secrets/:id`: an agent ASKS to delete one of its person's
  // secrets (`delete` always proposes); approving deletes it as the approver,
  // who must be able to write it (`routers/proposals/executors/vault.ts`).
  "secret/delete": "gate",
  // SHARING (Sites W2) — expose a record to a project's guests, or mint a
  // link row. ADMIN-floored (`share.create` in ADMIN_ACTIONS_LIVE): an agent
  // always proposes. Approval is `services/sharing/share-executors.ts`, which
  // replays the SAME core (`applyShare`) re-floored on the proposal's subject
  // and creates a link row WITHOUT a token (the human mints it). Revoke /
  // unshare is direct for everyone and never reaches the gate.
  "share/create": "gate",
  "role/create": "gate",
  "role/delete": "gate",
  "role/update": "gate",
  "skill/create": "gate",
  "skill/delete": "gate",
  "skill/update": "gate",
  // `surfaces.create | attach | detach` (tRPC), `synap_create_surface`,
  // `synap_attach_surface`, Hub `POST /surfaces`, `POST|DELETE
  // /surfaces/attach` — one service, `services/surfaces/attach.ts`. Approved
  // by `routers/proposals/executors/surface.ts`.
  "surface/attach": "gate",
  "surface/create": "gate",
  "surface/detach": "gate",
  "tool/create": "gate",
  "tool/delete": "gate",
  "tool/provisionWebhook": "gate",
  "tool/setAuthBinding": "gate",
  "tool/update": "gate",
  // TRACKS (0272) — a method running inside a project. `create` starts one
  // (the legacy `project/instantiate_from_playbook` executor replays through it); `update` is the
  // status (pause/resume/complete/archive) and stage-advance door. Both are
  // replayed by `routers/proposals/executors/track.ts` through the SAME
  // service (`services/tracks`).
  "track/create": "gate",
  "track/update": "gate",
  // The same hand-off, of a GOAL (work model W3, 2026-10-23): an agent naming
  // ANOTHER agent as a goal's delegate (`services/tracks/track-participants.ts`
  // → `gateAgentHandOff` with a track). Not in DEFAULT_AUTO_APPROVE, classed
  // `disruptive`: it proposes unless a rule naming it says auto.
  "track/assign_agent": "gate",
  // Direct vault grant (`hub-protocol/rest/vault.ts` POST /vault/secrets/:id/grant).
  // An agent caller passes the owner check as its linked human, so the door
  // gates: the human owner grants directly, an agent proposes.
  "vault/grant": "gate",
  "view/create": "gate",
  "view/update": "gate",
  "view/updateContent": "gate",
  // The whiteboard place door (`placeOnBoard`): create, change, remove.
  // Approved by `routers/proposals/executors/whiteboard.ts`.
  "whiteboard/place": "gate",
  "whiteboard/update_shapes": "gate",
  "whiteboard/delete_shapes": "gate",
  "widget/register": "gate",
  "workspace/adopt": "gate",
  // Soft-archive (R8a, `workspaces.archive`). `archive` is a DESTRUCTIVE_ACTIONS
  // verb, so an agent ALWAYS proposes; the direct path also pauses the
  // workspace's scoped automations. Restore is its own verb (ADMIN-floored).
  // Both replayed by `routers/proposals/executors/workspace.ts`.
  "workspace/archive": "gate",
  "workspace/restore": "gate",
  "workspace/configure_public_projection": "gate",
  "workspace/create": "gate",
  "workspace/declare_source": "gate",
  // A space's need filled by a provider (0426): Hub `PUT /needs/:need/binding`
  // and tRPC `needs.bind`; replayed by `routers/proposals/executors/workspace.ts`.
  "workspace/bind_need": "gate",
  "workspace/delete": "gate",
  "workspace/update": "gate",
  "workspaceMember/add": "gate",
  "workspaceMember/remove": "gate",
  "workspaceMember/updateRole": "gate",
} as const satisfies Record<string, GovernedWriteCreator>;

/**
 * Doors whose proposals are filed WITHOUT the gate — `insertPendingProposal`
 * directly, or a bespoke insert that stamps `targetType`/`proposalType`.
 *
 * These cannot be type-enforced from the creation side (the inserts live in
 * `@synap/database`, below this package's consumers), so the tripwire's source
 * scan cross-checks them instead: every literal `targetType`/`proposalType`
 * pair it finds must appear in one of these two maps.
 */
export const DIRECT_PROPOSAL_DOORS = {
  // An AI's PENDING key asking to connect (`POST /setup/agent` with
  // requireApproval, `services/agent-connect.ts`). Filed directly — the gate
  // could answer `granted` and activate a key with no review. Approved by
  // `routers/proposals/executors/agent.ts` (activates that key with the
  // approved, never wider, reach).
  "agent/connect": "direct",
  // An AGENT's "Add a duty" (`services/agent-duties.ts`, `addAgentDuty`):
  // a pod-local duty is a person's to add (founder, 30 Nov 2026), so an
  // agent's ask is always filed, never gated. A person or a pod admin adds
  // one directly. Approved by `routers/proposals/executors/agent-duty.ts`.
  "agentDuty/create": "direct",
  // W-B1: the writes an agent made past its daily write ceiling (rung 2.56)
  // on one UTC day, kept on ONE pack by the gate (`fileHeldWrites`,
  // packages/api/src/utils/permission-check.ts) instead of one proposal each.
  // Approved by `routers/proposals/executors/agent.ts`, which replays each
  // kept write through its own door as the agent.
  "agent/held_writes": "direct",
  // 0530 (one agent per program per computer): a computer asked for an agent
  // already working on it to wear a role too (`/setup/agent`, its live key on
  // that instance; `services/agent-role-request.ts`). A key never wears a
  // role by itself, so it is always filed, never gated. Approved by
  // `routers/proposals/executors/agent.ts` (`wearDecidedRole`).
  "agent/wear_role": "direct",
  "capability/capability.install": "direct",
  // An agent key's capability UPDATE through `POST /package-updates/{slug}/apply`
  // (`services/package-updates/apply-whole.ts`): a reconcile is a person's act,
  // so it is filed, never gated. Approved by
  // `routers/proposals/executors/package-update.ts`, which runs the person's apply
  // as the approver.
  "capability/capability.update": "direct",
  // Lane E: an agent hitting an installed-but-not-enabled pack files ONE
  // enable request (never auto-enables); executor already registered.
  "capability/capability.enable": "direct",
  "capability/capability.run": "direct",
  "capability/run": "direct",
  "document/user_edit": "direct",
  // An agent's ask that a version become the document's next release
  // (versions plan b24e4f1a: an agent PROPOSES a release, only a person
  // promotes). Filed by `services/document-versions/propose-release.ts`
  // (MCP `synap_propose_release`), never gated: an agent's release is always
  // a proposal. Approved by `routers/proposals/executors/document.ts`, which
  // runs the person's promote core as the approving person.
  "document/release": "direct",
  // Server-side dev loop human gates. Filed directly by
  // `createDevApprovalProposal` (packages/api/src/services/proposals/dev-approval.ts);
  // approved by the executors in `routers/proposals/executors/dev-approval.ts`,
  // which ONLY stamp the session — the agent polling the pod is what acts.
  "focus_session/dev.deploy_approval": "direct",
  // Playbook STAGE gate. Filed by `openStageGate`
  // (packages/api/src/services/playbooks/stage-gate.ts) when a run advances into
  // a stage whose definition carries `gate: { kind: "human" }`; approved by
  // `routers/proposals/executors/playbook-stage-gate.ts`, which only flips the
  // paused session back to active. The SUBJECT is the session — same reasoning
  // as the two dev gates above.
  "focus_session/playbook.stage_gate": "direct",
  // The same stage gate, on a TRACK (0272). Filed by the subject-agnostic gate
  // core (`services/playbooks/stage-gate.ts`, track adapter) when a track
  // advances into a human-gated stage; approved by
  // `routers/proposals/executors/track.ts`, which only flips the paused track
  // back to active — APPROVAL RESUMES, IT NEVER RUNS.
  "track/playbook.stage_gate": "direct",
  "focus_session/dev.plan_approval": "direct",
  // "An unverified source says X: accept it?" (connected sources, wave 1
  // slice 2; decision bc17d17f). Filed by the pod itself when a fact from a
  // source with only a shared secret is one a reaction would have acted on
  // (`services/observations/accept-unverified-fact.ts`); approved by
  // `routers/proposals/executors/observation-accept.ts`, which records the
  // same fact again as a verified one for the person and acts on nothing else.
  "observation/observation.accept": "direct",
  // The automation-health WARDEN's finding (`services/proposals/automation-health.ts`).
  // Filed under `governance` — same targetType as its three recommender siblings,
  // with the OWNING HUMAN as targetId, because it is a calibration finding about
  // a person's automations rather than a change to any one automation row.
  // Approval is acknowledgement-only (the no-op branch in apply-approval.ts): it
  // writes NO automation row, so it can never pause or archive anything.
  "governance/automation.health_advisory": "direct",
  "entity/capture.graph": "direct",
  "entity/import.graph": "direct",
  "entity/merge": "direct",
  "governance/governance.advisory": "direct",
  // The two guideline asks, filed through a constant rather than a literal
  // pair (the approval-half tripwire's source scan cannot see them) and
  // approved inline in `apply-approval.ts`: an agent's correction made a rule
  // (`STRUCTURE_GUIDELINE_PROPOSAL_TYPE`, `services/guidelines/
  // guideline-versions.ts`), and the blocked-slot recurrence scanner's work
  // guideline (`packages/jobs/src/workers/blocked-slot-recurrence-scanner.ts`).
  // Undeclared, every coverage test derived from this map was blind to them
  // (proposal readings plan, 29 Nov 2026).
  "governance/governance.structure_guideline": "direct",
  "governance/governance.work_guideline": "direct",
  // The UNIFIED gov-config settings door (B5). Every gov-config recommender —
  // raise-ceiling, raise-proposal-cap, tighten — now files `settings.update`
  // through `insertPendingProposal` rather than the deprecated B4a–B4g types,
  // and `apply-approval.ts:1780` is its approval half. Undeclared, the
  // approval-half tripwire could not check that half existed at all.
  "settings/settings.update": "direct",
  "governance/governance.raise_ceiling": "direct",
  "governance/governance.tighten_lane": "direct",
  "governance/governance.tighten_posture": "direct",
  "governance/governance.widen_lane": "direct",
  "messaging/messaging.external.send": "direct",
  "project/archive": "direct",
  // Pod hygiene (D5/D7/D9): filed directly, never through the gate; approval is
  // always a human step.
  "profile/retire": "direct",
  // A FIELD's retirement (`services/pod-hygiene/retire-property-def.ts`): same
  // policy as `profile/retire` — always a pending proposal, for anyone; the
  // approval half re-runs the preflight and deletes the def.
  "property_def/retire": "direct",
  // Declaring a LIFECYCLE on an existing kind
  // (`services/lifecycle/declare-kind-lifecycle.ts`): a schema change on a
  // kind every space may read — always a pending proposal, for anyone; the
  // approval half re-runs the preflight and calls `declareLifecycle`.
  "profile/declare_lifecycle": "direct",
  // Relabelling, reordering or retiring a declared lifecycle's options
  // (`services/lifecycle/change-lifecycle-options.ts`, ticket fd146324): the
  // same policy — always a pending proposal; the approval half runs the
  // lifecycle door (`changeLifecycleOptions`), which re-decides.
  "property_def/change_lifecycle_options": "direct",
  "profile/merge": "direct",
  "pod_hygiene/cleanup_pack": "direct",
  "vault/vault.request": "direct",
  // Wiring a space's inbound webhook source into a host (decision abaaa696):
  // the Synap Core verb `inbound_source.connect` ALWAYS files this, for anyone
  // (`services/webhooks/connect-inbound-source.ts`). Approved by
  // `routers/proposals/executors/webhook.ts` (pod admin, console only): it
  // mints the source and hands its secret to the host, never to a person.
  "webhook/inbound_source.connect": "direct",
  // D7 — owner consent to a trusted issuer's wider scopes. Filed at boot by
  // `services/trusted-issuers/scope-request-proposal.ts`; approved by
  // `routers/proposals/executors/trusted-issuer.ts` (pod admin, a person —
  // `trusted_issuer.widen_scopes` is a HUMAN GATE event key).
  "trusted_issuer/trusted_issuer.widen_scopes": "direct",
} as const satisfies Record<string, GovernedWriteCreator>;

/** Every governed-write door — the tripwire's LEFT side. */
export const GOVERNED_WRITE_DOORS = {
  ...GATE_WRITE_DOORS,
  ...DIRECT_PROPOSAL_DOORS,
} as const;

/** A door reachable through `checkPermissionOrPropose`. */
export type GateWriteDoor = keyof typeof GATE_WRITE_DOORS;
/** A door whose proposal is filed without the gate. */
export type DirectProposalDoor = keyof typeof DIRECT_PROPOSAL_DOORS;
/** Any `${targetType}/${proposalType}` key a proposal can be filed under. */
export type GovernedWriteDoor = GateWriteDoor | DirectProposalDoor;

/**
 * The gate's `(subjectType, action)` pair, DERIVED from {@link GATE_WRITE_DOORS}
 * so the two can never disagree.
 *
 * `subjectType` also accepts the naive PLURAL (`workspaces` alongside
 * `workspace`): the gate singularizes a trailing `s` before building the
 * proposal key (`permission-check.ts` `singularType`), and several live call
 * sites pass the plural (`routers/workspaces.ts` uses `"workspaces"` while
 * `routers/mcp/handlers/workspace.ts` uses `"workspace"` — both land on
 * `workspace/...`). Accepting both keeps this a zero-edit narrowing instead of
 * a rename wave.
 */
export type GovernedWritePair<K extends GateWriteDoor = GateWriteDoor> =
  K extends `${infer S}/${infer A}`
    ? { subjectType: S | `${S}s`; action: A }
    : never;

/**
 * ── DERIVE THE GATE PAIR FROM THE OPERATIONS ────────────────────────────────
 *
 * MEASURED DEFECT: `routers/capture.ts` called `checkPermissionOrPropose` with
 * HARDCODED `subjectType: "entity", action: "create"` while passing the real
 * work as an opaque `data.operations` composite batch. Every governance floor
 * is a pure function of exactly those two literals — rung 2
 * (`ADMIN_ACTIONS.includes(eventKey)`, strict equality, no globbing), rung 2.5
 * (`isDestructiveAction(action)`), rung 2.6 (by-kind) — so the floors
 * were evaluating a DECLARATION, not the write. It was safe only by
 * coincidence: capture can emit `create_entity` / `create_relation` and nothing
 * else, so `entity`/`create` happened to be true. The instant a producer emits
 * another arm, the gate would still say `entity`/`create` and a floor could
 * never fire on the arm that needed it. A DESTRUCTIVE floor cannot fire on a
 * door that says "create".
 *
 * THE RULE: the gate's `(subjectType, action)` pair is DERIVED from the
 * operations, never declared alongside them. A batch gates at its STRICTEST
 * member. Over-gating is safe; under-gating is the bug — so this never returns
 * a pair less strict than any member of the batch.
 *
 * HONEST LIMIT: one pair cannot fully represent a heterogeneous batch. The
 * per-op evaluation (`captureGraphEventKeys` → `resolveAgentGovernanceDecision`
 * in `@synap/api`) is the finer instrument and stays the all-or-nothing
 * decision for capture graphs. This function exists so the ONE pair the gate
 * does carry is the strictest true one instead of a constant.
 */

/**
 * Composite-op arm → the governed write door that arm actually performs.
 *
 * `satisfies Record<..., GovernedWritePair>` is the enforcement: a pair that is
 * not declared in {@link GATE_WRITE_DOORS} does not compile here, so a new op
 * arm cannot be mapped to a door that governance has never heard of.
 */
export const COMPOSITE_OP_GATE_PAIRS = {
  create_entity: { subjectType: "entity", action: "create" },
  create_relation: { subjectType: "relation", action: "create" },
  create_skill: { subjectType: "skill", action: "create" },
  create_automation: { subjectType: "automation", action: "create" },
  create_rule: { subjectType: "rule", action: "create" },
  // A process — the `playbooks.create` door.
  create_playbook: { subjectType: "playbook", action: "create" },
  // A List over the bundle's things — the `views.create` door.
  create_view: { subjectType: "view", action: "create" },
  // A playbook's UI: a generated cell — the `cell/define` door…
  create_cell: { subjectType: "cell", action: "define" },
  // …and the page it shows on — the `profile/renderer.set` door, which binds
  // a playbook's or a view's own page too (per-object binding).
  bind_renderer: { subjectType: "profile", action: "renderer.set" },
  // A plan's domain: its space and its kinds — the doors
  // `synap_create_workspace` and `synap_define_kind` file through. The
  // lifecycle door is direct (always pending, no gate pair): it gates on the
  // kind's own schema door.
  create_workspace: { subjectType: "workspace", action: "create" },
  define_kind: { subjectType: "profile", action: "create" },
  declare_lifecycle: { subjectType: "profile", action: "create" },
  // A Library rebuild's CHANGES to what it made before — each the update door
  // of the object it rewrites (never a create: no twin is minted).
  update_skill: { subjectType: "skill", action: "update" },
  update_automation: { subjectType: "automation", action: "update" },
  update_rule: { subjectType: "rule", action: "update" },
  update_playbook: { subjectType: "playbook", action: "update" },
  update_view: { subjectType: "view", action: "update" },
  update_entity: { subjectType: "entity", action: "update" },
} as const satisfies Record<string, GovernedWritePair>;

/** The composite operation arms this module knows how to gate. */
export type CompositeOpName = keyof typeof COMPOSITE_OP_GATE_PAIRS;

/**
 * SECONDARY strictness ordering — BLAST RADIUS of the object the arm creates.
 * Explicit and hand-ordered ON PURPOSE (the deliverable forbids an implicit or
 * array-order ordering), and consulted only to break a tie in the PRIMARY,
 * floor-derived rank below.
 *
 * The ordering is config-over-data: a rule, a skill and an automation are
 * CONFIGURATION that changes what agents do in the future (durable, and it
 * compounds — a bad skill mis-steers every later turn), while an entity and a
 * relation are DATA (inspectable, revertible, inert). A rule outranks its own
 * halves because it BINDS them: approving the rule is what makes the fact and
 * the behaviour act together.
 */
const COMPOSITE_OP_BLAST_RADIUS: Record<CompositeOpName, number> = {
  create_rule: 4,
  create_skill: 3,
  // A process is configuration like an automation, born by the same rule
  // (`statusAtCreate`); it outranks the automation because a process
  // ORCHESTRATES runs, sessions and their outputs.
  create_playbook: 2.5,
  create_automation: 2,
  create_entity: 1,
  // A saved query over data that already exists: presentational, reversible,
  // mints no identity — below an entity, above a bare edge.
  create_view: 0.5,
  // Generated CODE that runs in the frame and writes through the bridge
  // (governed): configuration that acts, like an automation, ranked just
  // above it; it never runs unattended.
  create_cell: 2.2,
  // Changes how one object's page renders: presentational and revocable,
  // above a view (it replaces a page a person reads), below a record.
  bind_renderer: 0.8,
  // A domain's structure, read by every space and every later write: a space
  // and a kind outrank a rule's halves; a lifecycle changes how every thing
  // of a kind moves.
  create_workspace: 3.7,
  define_kind: 3.6,
  declare_lifecycle: 3.5,
  create_relation: 0,
  // An update rewrites a row a person already approved once: ranked with the
  // create of the same object, a hair below it (it mints no identity).
  update_rule: 3.9,
  update_skill: 2.9,
  update_playbook: 2.4,
  update_automation: 1.9,
  update_entity: 0.9,
  update_view: 0.4,
};

/**
 * PRIMARY strictness rank — derived from the STRUCTURAL floors (admin,
 * destructive), which are absolute and caller-independent.
 *
 * ⚠️ HONEST BOUND, do not overstate it. The third tier reads an auto-approve
 * list, and the caller's EFFECTIVE list may differ from the shipped default.
 * Every composite pair is absent from the shipped default, so they tie there
 * and the winner falls to `COMPOSITE_OP_BLAST_RADIUS` — which is an ordering of
 * consequence, NOT of policy. A caller that legitimately holds the effective
 * list may pass it; a caller that would have to READ it to do so must not
 * (`autoapprovefor-decision-ssot` forbids a second policy reader, and it is
 * right to). For those callers the correct instrument is per-member evaluation
 * through the resolver, not a smarter single pair. Mirrors the rung order
 * in {@link decideAgentPolicy}: admin (rung 2) is stricter than destructive
 * (2.5), which is stricter than "not on the default auto-approve whitelist"
 * (rung 8), which is stricter than a whitelisted write.
 */
function gatePairFloorRank(
  pair: {
    subjectType: string;
    action: string;
  },
  /**
   * The auto-approve list ACTUALLY IN FORCE for this write — the workspace's
   * effective `autoApproveFor`, not the shipped default.
   *
   * WHY THIS IS A PARAMETER. Ranking against the shipped `DEFAULT_AUTO_APPROVE`
   * silently UNDER-GATES, and it is reachable in ordinary configuration. None of
   * the five composite pairs is in the shipped default, so every one collapsed
   * into tier 1 and the winner fell through to `COMPOSITE_OP_BLAST_RADIUS` — an
   * ordering with no relationship to the policy in force. Measured:
   *
   *   ops [create_entity, create_relation], workspace autoApproveFor
   *   widened to ["entity.create"] (the ordinary CRM/capture setup):
   *     derived pair  entity/create   -> execute
   *     member        relation/create -> propose   <-- written ungoverned
   *
   * Rung 2.8 makes it likelier, not rarer: the widen-lane scanner mints
   * PER-ACTION rules, and `entity.create` is exactly the one it mints. Rung 2.8
   * (the rules a workspace's list is mirrored into) feeds the real decision, so a rank that
   * reads only the constant is ranking against a policy nobody is running.
   *
   * Omit it and you get the shipped-default behaviour — correct only when the
   * workspace has not widened anything.
   */
  autoApproveFor: readonly string[] = DEFAULT_AUTO_APPROVE
): number {
  const eventKey = `${pair.subjectType}.${pair.action}`;
  if (ADMIN_ACTIONS.includes(eventKey)) return 3;
  if (isDestructiveAction(pair.action)) return 2;
  // `isAutoApproved` is the SAME predicate rung 8 runs (it wraps
  // `matchesActionPattern`, so `entity.*` and `*.*` behave identically here and
  // there). Re-implementing the glob would be a second matcher that can drift
  // from the rung it exists to mirror.
  if (!isAutoApproved(eventKey, autoApproveFor)) return 1;
  return 0;
}

/**
 * The strictest `(subjectType, action)` pair among a composite batch's ops.
 *
 * FAILS CLOSED, never silently: an empty batch or an unrecognized op arm
 * THROWS. Defaulting to `entity`/`create` here would re-create the exact defect
 * this function exists to remove — a gate declaring a write nobody verified.
 */
export function deriveGatePairFromOperations(
  operations: ReadonlyArray<{ op?: unknown }>,
  /**
   * The workspace's EFFECTIVE auto-approve list. Pass it wherever it is known —
   * without it the rank is computed against the shipped defaults and a widened
   * workspace can under-gate (see `gatePairFloorRank`).
   */
  autoApproveFor: readonly string[] = DEFAULT_AUTO_APPROVE
): GovernedWritePair {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error(
      "deriveGatePairFromOperations: refusing to gate an empty operation batch — " +
        "there is no write to derive a (subjectType, action) pair from."
    );
  }
  let strictest: CompositeOpName | null = null;
  for (const operation of operations) {
    const arm = typeof operation?.op === "string" ? operation.op : undefined;
    if (!arm || !(arm in COMPOSITE_OP_GATE_PAIRS)) {
      throw new Error(
        `deriveGatePairFromOperations: unrecognized composite operation "${String(
          arm
        )}". Map it to a door in COMPOSITE_OP_GATE_PAIRS before it can be gated — ` +
          "gating it as something else would evaluate the floors against a write that never happens."
      );
    }
    const name = arm as CompositeOpName;
    if (strictest === null) {
      strictest = name;
      continue;
    }
    const candidate = gatePairFloorRank(
      COMPOSITE_OP_GATE_PAIRS[name],
      autoApproveFor
    );
    const incumbent = gatePairFloorRank(
      COMPOSITE_OP_GATE_PAIRS[strictest],
      autoApproveFor
    );
    if (
      candidate > incumbent ||
      (candidate === incumbent &&
        COMPOSITE_OP_BLAST_RADIUS[name] > COMPOSITE_OP_BLAST_RADIUS[strictest])
    ) {
      strictest = name;
    }
  }
  // `strictest` is non-null: the empty-batch guard above already returned.
  return COMPOSITE_OP_GATE_PAIRS[strictest as CompositeOpName];
}

/**
 * Executor keys that match on `proposalType` ALONE (no `targetType` segment) —
 * `proposalExecRegistry.resolve()` tries these AFTER the exact composite key and
 * BEFORE the wildcard. They are a real, deliberate second key space, so
 * `ProposalExecutor.key` must accept them alongside the composite doors.
 */
export const PROPOSAL_TYPE_ONLY_EXECUTOR_KEYS = [
  // A send an automation that asks first planned (`webhook`, a writing
  // `fetch`, `channel_message`), filed by @synap/jobs `proposeAsksFirstSend`
  // under the target type of the step it came from.
  "automation.send",
  "capability.enable",
  "capability.install",
  "capability.run",
  "messaging.external.send",
  "provider.action",
] as const;

export type ProposalTypeOnlyExecutorKey =
  (typeof PROPOSAL_TYPE_ONLY_EXECUTOR_KEYS)[number];

/**
 * Every key `proposalExecRegistry.register()` accepts: a composite door, a
 * proposalType-only key, or the star-slash-star catch-all. Typing BOTH ends of the
 * contract with the same vocabulary is what turns a typo like `channel/merge`
 * (the real door is `channel/merge_branch`) from a silent runtime miss into a
 * compile error.
 */
export type ProposalExecutorKey =
  GovernedWriteDoor | ProposalTypeOnlyExecutorKey | "*/*";

/**
 * The `${subjectType}.${action}` EVENT KEY a gate call site produces — derived
 * from {@link GATE_WRITE_DOORS}, the same source as {@link GovernedWritePair}.
 *
 * Both the singular and the naive plural spelling are admitted, because both
 * genuinely reach rung 2: `permission-check.ts` composes the event key from the
 * RAW `subjectType` and only singularizes later, when it builds the proposal
 * row. `routers/workspaces.ts` passes `"workspaces"` while
 * `routers/mcp/handlers/workspace.ts` passes `"workspace"` — same door, two
 * event keys, and a floor must name the one the caller actually emits.
 *
 * This is what makes {@link ADMIN_ACTIONS_LIVE} checkable: an entry that names
 * no real door no longer compiles.
 */
export type GateEventKey<K extends GateWriteDoor = GateWriteDoor> =
  K extends `${infer S}/${infer A}` ? `${S}.${A}` | `${S}s.${A}` : never;

// The one content check + switch for a shell command the pod runs (audit F8).
// ═══════════════════════════════════════════════════════════════════════════
// ACT TYPES — every governed door has ONE of six (`@synap-core/types/act-types`)
// ═══════════════════════════════════════════════════════════════════════════
/**
 * The automation outward keys of {@link NAMED_RULE_ONLY_EVENT_KEYS} as doors
 * (`webhook/send`, `channel_message/send`; the other two are governed doors
 * already). Judged by `guardAgentOutwardEffect` (@synap/jobs), never filed.
 */
type NamedRuleOnlyDoor =
  (typeof NAMED_RULE_ONLY_EVENT_KEYS)[number] extends infer K
    ? K extends `${infer S}.${infer A}`
      ? `${S}/${A}`
      : never
    : never;

/** Every door an act type classifies: governed doors and outward keys. */
export type ActTypedDoor = GovernedWriteDoor | NamedRuleOnlyDoor;

/**
 * Each governed door's act type. The table's ONE home is
 * `@synap-core/types/act-types` (pod admin and apps read it without the
 * engine); this `satisfies` pins it to the engine's door set, so a door
 * nobody classified does not compile. A STALE row there (a door that no longer
 * exists) is the tripwire's to catch (`act-types.tripwire.test.ts`).
 */
export const GOVERNED_DOOR_ACT_TYPE = ACT_TYPE_BY_DOOR satisfies Record<
  ActTypedDoor,
  ActType
>;

/** The event keys of every governed door, DERIVED: the tripwire's set. */
export const ACT_TYPED_EVENT_KEYS: readonly string[] = [
  ...Object.keys(GOVERNED_WRITE_DOORS).map((door) => door.replace("/", ".")),
  ...NAMED_RULE_ONLY_EVENT_KEYS,
].filter((key, i, all) => all.indexOf(key) === i);

/** The governed event keys whose act type the pod cannot take back (rung 2.52). */
export const IRREVERSIBLE_ACT_EVENT_KEYS: readonly string[] = (
  Object.keys(GOVERNED_DOOR_ACT_TYPE) as ActTypedDoor[]
)
  .filter((door) => isIrreversibleActType(GOVERNED_DOOR_ACT_TYPE[door]))
  .map((door) => door.replace("/", "."));

export * from "./command-policy.js";

// THE ranking of approval rows for a tool run (finding ac28928c): one spelling
// for the resolver, the action-mode read and pod admin's tool page.
export * from "./rule-ranking.js";
