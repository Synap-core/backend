/**
 * PROPOSAL INTENT & IMPACT — one classifier, every review surface.
 *
 * A reviewer opening the queue asks three questions before reading a word:
 * *what does this DO*, *how much does it cost me if I'm wrong*, and *can I
 * decide it without opening it*. Relay, the browser governance feed and
 * synap-app each answered those locally, so the same proposal could read
 * "Writes / neutral" on one surface and be swipe-approvable on another.
 *
 * This module is PURE and dependency-free — no React, no object-registry, no
 * governance engine — so Relay (React Native / Hermes), Electron, Next.js, the
 * CLI and the pod all import the same answer. It is published as its own LEAF
 * subpath (`@synap-core/types/proposals/intent`) rather than through the
 * large `./proposals` barrel, because a VALUE import from a barrel is what
 * crashes Hermes.
 *
 * ── It derives from fields ALREADY ON THE WIRE ──────────────────────────────
 * `kind` (the frontend `ProposalKind` union), `class` (`proposalClassFields`,
 * stamped by every read door), `governanceReason` (the engine's reason CODE,
 * not its sentence) and `revertable` (the backend's own revert-planner answer).
 * No new field, therefore no api-types regen, therefore nothing to backfill.
 *
 * ── State is a MARK ────────────────────────────────────────────────────────
 * `tone` is a palette token NAME from `UnitTone` (`../units/state.js`) and
 * never a colour; `glyph` is a lucide icon NAME that exists in BOTH
 * `lucide-react` and `lucide-react-native`. Nothing here returns a sentence —
 * user-facing words come from `@synap-core/types/vocabulary`.
 *
 * ── SEVERITY and IMPACT answer DIFFERENT questions, and may disagree ───────
 * `resolveProposalSeverity` is BLAST RADIUS — what class of thing this touches
 * (ordinary / destructive / admin). `resolveProposalImpact` is COST OF BEING
 * WRONG — how much a mistaken approval costs (routine / notable / high).
 *
 * They are not two spellings of one scale, so a proposal can legitimately be
 * `severity: "ordinary"` and `impact: "high"` at once — a capability INSTALL is
 * exactly that: it removes nothing and changes nobody's rights (ordinary blast
 * radius), but it grafts structure and credentials onto the pod that are
 * tedious to unpick (high cost of being wrong). A reader who expects the two to
 * track each other will read the phone's emphasis and the workbench's calm grey
 * as a bug; they are the same row answering two questions. Pinned by the
 * disagreement fixtures in `intent.test.ts` so neither can drift into the other.
 *
 * ── Governance and access tones ────────────────────────────────────────────
 * `governance` and `access` are toned `error` — the strongest token — and the
 * admin-vs-removal distinction is carried by `glyph` (`shield` / `key` vs
 * `trash`) and by `resolveProposalSeverity`. `UnitTone` now carries `warning`
 * (the Connected "asking" ochre); moving these two onto it is a product call,
 * not made here.
 */

import {
  accessModel,
  describeAccess,
  documentScopes,
  grantsOfRequests,
  isReadPermission,
  NO_SPACE_PLACE,
  normalizeAppAccess,
  pairsOfAccess,
  parseAppAccess,
  pinnedReadsOf,
  parseRequestPlace,
  PlaceError,
  placeKey,
  podPlaceWritesOf,
  summarizeGrant,
  type AppAccess,
  type Place,
  type RequestScope,
} from "../grants/index.js";
import { nounInSentence, resolvePlaceLabel } from "../vocabulary/index.js";
import type { UnitTone } from "../units/state.js";
import { isNonWidenableGovernanceReason } from "./governance-grant-options.js";

/**
 * WHAT a proposal does, in the reviewer's terms. Deliberately SMALL: nine
 * answers over twenty-two kinds. A tenth member must name a genuinely
 * different question, not a second spelling of an existing one.
 */
export const PROPOSAL_INTENTS = [
  "create",
  "change",
  "remove",
  "install",
  "run",
  "session",
  "plan",
  "governance",
  "access",
] as const;
export type ProposalIntent = (typeof PROPOSAL_INTENTS)[number];

/**
 * How much it costs to be wrong. Three values, because a reviewer triages in
 * three speeds: wave it, read it, think about it.
 */
export type ProposalImpact = "routine" | "notable" | "high";

/**
 * How much room the row deserves. `compact` = a one-line row (a field edit);
 * `emphasis` = the row that must not be skimmed (a removal, an install, an
 * access change); `standard` = everything else.
 */
export type ProposalSilhouette = "standard" | "compact" | "emphasis";

/**
 * The governance floor's four-value severity vocabulary, mirrored here so a
 * pure leaf can classify a proposal by its OWN kind. This is NOT a second
 * verb list: the severity of an arbitrary event KEY is still the server
 * floor's answer (`useActionSeverity`). A proposal knows what it will do.
 */
export type ProposalSeverity = "destructive" | "admin" | "scope" | "ordinary";

/**
 * The MINIMAL structural shape — never the React `ProposalPresentation`. A
 * caller passes what it has; every field but `kind` is optional and every
 * absence fails toward "needs a human", never toward "safe".
 */
export interface ProposalIntentInput {
  /** The frontend `ProposalKind` discriminant, as a plain string. */
  kind: string;
  /** `proposalClassFields().class` — objectWork | curatorial | ephemeral | governance | access. */
  class?: string | null;
  /** The engine's reason CODE (e.g. "DESTRUCTIVE_HARD_FLOOR"), not its sentence. */
  governanceReason?: string | null;
  /** The backend revert planner's answer. `null`/absent is NOT `true`. */
  revertable?: boolean | null;
  /**
   * The proposal's change type (`create` / `update` / `delete` / …). Read for
   * `link`: a link proposal CREATES or REMOVES a relation, and its mark
   * must say which (`resolveLinkOperation`). Absent on a link is not "create"
   * for the swipe gate — it fails closed. Also read for `archive`, which
   * reads as `remove` on any kind (`REMOVING_CHANGE_TYPES`).
   */
  changeType?: string | null;
  /** kind === "facet": a detach removes a role, an attach does not. */
  facetAction?: "attach" | "update" | "detach" | null;
  /** kind === "create": a document body has to be READ, so it is not a glance. */
  hasDocument?: boolean | null;
  /** Multi-object graph — true for `composite`, and for anything carrying one. */
  isComposite?: boolean | null;
  /** A connection sync import: its consent is chosen on the review screen. */
  connectionSync?: boolean | null;
}

export interface ProposalIntentView {
  intent: ProposalIntent;
  /** A `UnitTone` token NAME. Never a colour. */
  tone: UnitTone;
  /** A lucide icon NAME, present in both lucide-react and lucide-react-native. */
  glyph: string;
  silhouette: ProposalSilhouette;
}

/**
 * THE kind → intent table. DATA, not a switch, so the coverage guard in
 * `@synap-core/proposal-types` can compare it against the `ProposalKind`
 * union member-for-member and fail the moment a kind is added upstream
 * without an answer here.
 *
 * `composite` is `create`: measured over 166 live composites, every modelled
 * op is a create (780 `create_entity`, 678 `create_relation`, zero
 * skill/automation/rule). Its SCALE, not its verb, is what the reviewer
 * weighs — that is `rollupComposite`'s job, not the intent's.
 *
 * `merge` is `remove`, not `change`: it soft-deletes the loser, and reading as
 * a tidy-up is exactly why it is the easiest destructive op to wave through.
 *
 * There is NO kind that maps to `access` — the union has none. An access
 * decision is recognised by its CLASS (`proposal-class.ts`'s `ACCESS_DOORS`),
 * which is why `class` is an input at all.
 */
export const KIND_INTENT: Readonly<Record<string, ProposalIntent>> = {
  create: "create",
  composite: "create",

  update: "change",
  // N entity updates in one governed proposal (entity/update_pack, 2026-10-13).
  update_pack: "change",
  document: "change",
  facet: "change",
  // A lifecycle move (`entity.transition`, wave 5): the object exists and
  // its status changes — never a create, which the frontend ladder's
  // `else create` fallback used to draw.
  transition: "change",
  // A verb-backed or external tool call with no better card (wave 5): it
  // changes something the reviewer must read; "change", not "run", because
  // `run` marks a playbook/automation run the reviewer already knows.
  action: "change",

  // The DEFAULT for a link — its change type refines it (`LINK_INTENT`): an
  // unlink is a `remove`, so the header mark agrees with the red ✕ the visual
  // draws. Kept in this table so the kind-coverage guard still sees `link`.
  link: "create",

  delete: "remove",
  // Many records removed in one governed proposal (entity/delete_pack).
  delete_pack: "remove",
  merge: "remove",
  cleanup_pack: "remove",

  install: "install",

  capability_run: "run",
  automation_run: "run",

  session: "session",

  dev_plan_approval: "plan",
  dev_deploy_approval: "plan",

  governance_widen: "governance",
  governance_tighten: "governance",
  governance_raise_ceiling: "governance",
  governance_raise_proposal_cap: "governance",
  governance_tighten_posture: "governance",
  governance_structure_guideline: "governance",
  governance_work_guideline: "governance",

  // An Application asking for reach (`app/connect`): approving it decides who
  // may act — never a create, whatever its payload looks like.
  app_connect: "access",
};

/**
 * Intent → mark. Tone is CONSEQUENCE, in four steps over the seven available
 * tokens: `success` adds something new, `info` modifies something that exists,
 * `primary` authorises an action the pod will take outward, `error` removes
 * something or moves the access boundary.
 */
const INTENT_MARK: Readonly<
  Record<ProposalIntent, { tone: UnitTone; glyph: string }>
> = {
  create: { tone: "success", glyph: "plus" },
  change: { tone: "info", glyph: "pencil" },
  remove: { tone: "error", glyph: "trash" },
  install: { tone: "info", glyph: "package" },
  run: { tone: "primary", glyph: "play" },
  session: { tone: "info", glyph: "target" },
  plan: { tone: "info", glyph: "list-checks" },
  governance: { tone: "error", glyph: "shield" },
  access: { tone: "error", glyph: "key" },
};

/** Intents whose row must never be skimmed, regardless of measured impact. */
const EMPHASIS_INTENTS: ReadonlySet<ProposalIntent> = new Set([
  "remove",
  "install",
  "governance",
  "access",
  "plan",
]);

/**
 * Kinds that carry a real side effect beyond the record they name — an
 * outbound call, a running unit of work, a body to read, a package of objects.
 * Not `high` (nothing is destroyed, nothing changes who may act) but never
 * `routine` either.
 */
const NOTABLE_KINDS: ReadonlySet<string> = new Set([
  "capability_run",
  "automation_run",
  "session",
  "document",
  "composite",
  "dev_plan_approval",
  "dev_deploy_approval",
]);

/** `class` values that are an access / policy decision whatever the kind says. */
const HIGH_CLASSES: ReadonlySet<string> = new Set(["governance", "access"]);

/**
 * THE document-edit proposal types: what the pod's document patch door
 * (`applyDocumentPatch`) files against an EXISTING document (`targetType:
 * "document"`) — a text/full edit, a section write, a session-narrative write,
 * a person's suggestion. The pod registers its approval executors from this
 * list, so a surface keyed on it cannot drift from what the pod mints.
 */
export const DOCUMENT_PATCH_PROPOSAL_TYPES = [
  "update",
  "section_update",
  "session_narrative_update",
  "refresher_section_update",
  "user_edit",
] as const;
export type DocumentPatchProposalType =
  (typeof DOCUMENT_PATCH_PROPOSAL_TYPES)[number];

/**
 * …plus `ai_edit`, the full-replace type filed before the patch door (still
 * pending on some pods). Exported as a list for the pod's SQL twin of the
 * session-bound-draft rule (api `proposal-fate.ts`), which cannot call a
 * predicate.
 */
export const DOCUMENT_EDIT_PROPOSAL_TYPES = [
  ...DOCUMENT_PATCH_PROPOSAL_TYPES,
  "ai_edit",
] as const;
const DOCUMENT_EDIT_PROPOSAL_TYPE_SET: ReadonlySet<string> = new Set(
  DOCUMENT_EDIT_PROPOSAL_TYPES
);

/**
 * Does this proposal edit an existing document's content? The pair matters:
 * `update` on an entity is a field write, not a document draft.
 */
export function isDocumentEditProposal(p: {
  targetType?: string | null;
  proposalType?: string | null;
}): boolean {
  return (
    p.targetType === "document" &&
    DOCUMENT_EDIT_PROPOSAL_TYPE_SET.has(p.proposalType ?? "")
  );
}

export type LinkOperation = "create" | "update" | "remove";

/**
 * THE change-type → link operation rule. One derivation read by the intent
 * mark (below), the link title (`formatLinkTitle`, proposal-types) and the
 * renderer's link visual, so a card can never title a link "Unlink" while its
 * header mark says "create". Absent / unknown reads as `create`: link
 * proposals are create-only unless the payload says otherwise.
 */
export function resolveLinkOperation(
  changeType: string | null | undefined
): LinkOperation {
  if (changeType === "delete" || changeType === "remove") return "remove";
  if (changeType === "update") return "update";
  return "create";
}

/**
 * True when a `focus_session` proposal's change type STARTS a session — a
 * create, or a legacy row with no change type. `grant_capability`,
 * `stage_gate` and every other focus-session change act on a session that
 * already exists. Read by the pod (only a start carries a track record) and
 * by every surface that titles or draws a session "Start …".
 */
export function isSessionStartChange(
  changeType: string | null | undefined
): boolean {
  return (
    changeType === undefined ||
    changeType === null ||
    changeType === "" ||
    changeType === "create"
  );
}

const LINK_INTENT: Readonly<Record<LinkOperation, ProposalIntent>> = {
  create: "create",
  update: "change",
  remove: "remove",
};

/**
 * Change types that TAKE SOMETHING AWAY whatever kind the presenter gave the
 * row. `archive` is not a `delete` kind — it is reversible (`restore`), and the
 * delete body says "Will remove" — but approving it pulls the object out of
 * every surface (an archived space also pauses its rules), and it sits on the
 * governance DESTRUCTIVE floor. Reading it as the `change` of its update-shaped
 * payload (or, before P1, the `create` fallback) painted it green.
 */
const REMOVING_CHANGE_TYPES: ReadonlySet<string> = new Set(["archive"]);

/** Unknown kinds fall to `change`: the honest "it edits something" answer, and
 *  the one that carries no swipe privilege (see `SWIPE_SAFE_KINDS`). */
export function resolveProposalIntentKind(
  input: ProposalIntentInput
): ProposalIntent {
  const cls = input.class ?? undefined;
  if (cls && HIGH_CLASSES.has(cls)) {
    return cls === "access" ? "access" : "governance";
  }
  if (input.kind === "link") {
    return LINK_INTENT[resolveLinkOperation(input.changeType)];
  }
  if (input.changeType && REMOVING_CHANGE_TYPES.has(input.changeType)) {
    return "remove";
  }
  return KIND_INTENT[input.kind] ?? "change";
}

export function resolveProposalIntent(
  input: ProposalIntentInput
): ProposalIntentView {
  const intent = resolveProposalIntentKind(input);
  const impact = resolveProposalImpact(input);
  const mark = INTENT_MARK[intent];

  let silhouette: ProposalSilhouette;
  if (impact === "high" || EMPHASIS_INTENTS.has(intent)) {
    silhouette = "emphasis";
  } else if (intent === "change" && impact === "routine") {
    silhouette = "compact";
  } else {
    silhouette = "standard";
  }

  return { intent, tone: mark.tone, glyph: mark.glyph, silhouette };
}

/**
 * How much it costs to be wrong.
 *
 * `high` is the union of four independent claims, each sufficient on its own:
 *   1. the intent removes something, changes who may act, or installs structure;
 *   2. the proposal's CLASS is governance or access;
 *   3. a facet DETACH (a `change`-intent kind that nonetheless removes a role);
 *   4. the engine routed it through a floor NO governance rule can widen
 *      (ADMIN / HUMAN_GATE / ARBITRARY_EXECUTION / AGENT_SCHEMA_DEFINITION /
 *      AGENT_STRUCTURE_WRITE / DESTRUCTIVE_HARD_FLOOR) — the set is owned by
 *      `governance-grant-options.ts` and tripwired against the engine, so this
 *      file never restates it.
 */
export function resolveProposalImpact(
  input: ProposalIntentInput
): ProposalImpact {
  const intent = resolveProposalIntentKind(input);
  if (
    intent === "remove" ||
    intent === "governance" ||
    intent === "access" ||
    intent === "install"
  ) {
    return "high";
  }
  if (input.class && HIGH_CLASSES.has(input.class)) return "high";
  if (input.facetAction === "detach") return "high";
  if (isNonWidenableGovernanceReason(input.governanceReason)) return "high";
  if (NOTABLE_KINDS.has(input.kind) || input.isComposite === true) {
    return "notable";
  }
  return "routine";
}

/**
 * Severity, in the blast-radius bucket vocabulary. The ONE kind → severity
 * derivation; `proposalBlastRadius.ts` consumed a private copy of this switch
 * until it moved here.
 */
export function resolveProposalSeverity(
  input: ProposalIntentInput
): ProposalSeverity {
  if (input.kind === "facet") {
    return input.facetAction === "detach" ? "destructive" : "ordinary";
  }
  const intent = resolveProposalIntentKind(input);
  if (intent === "remove") return "destructive";
  if (intent === "governance" || intent === "access") return "admin";
  return "ordinary";
}

/**
 * Kinds a reviewer may decide from the card alone — update, link, facet, simple
 * create. A link qualifies only with a KNOWN, non-removing change type (see
 * `isSwipeSafe`): an unlink is a removal, and a link whose change type was
 * never passed cannot be told apart from one.
 *
 * THIS LEAF IS THE AUTHORITY. Relay's `swipe-gate.ts` reads it; it does not
 * define a second list. (The comment here used to say it MIRRORED relay while
 * relay's said the leaf was authoritative — a circle in which neither side owned
 * the rule.) Widen it here, or nowhere.
 */
export const SWIPE_SAFE_KINDS: ReadonlySet<string> = new Set([
  "create",
  "update",
  "link",
  "facet",
]);

/**
 * The mark a surface shows when an approval cannot be undone.
 *
 * ONE string, because two surfaces hard-coded their own (relay's `card-marks.ts`
 * and the browser's `GovernanceHistory.tsx`) and a mark that says two different
 * things about the same row is not a mark. It is a MARK, not a sentence: short
 * enough to sit in a chip beside the glyph.
 */
export const IRREVERSIBLE_MARK_LABEL = "Can't be undone";

/**
 * Kinds that are NEVER swipe-safe, listed explicitly rather than left to the
 * allow-list's default. A run has a side effect outside the pod; widening
 * `SWIPE_SAFE_KINDS` one day must not silently make it swipeable. (Same
 * doctrine as relay's explicit `cleanup_pack` case.)
 */
export const NEVER_SWIPE_SAFE_KINDS: ReadonlySet<string> = new Set([
  "capability_run",
  "automation_run",
  "cleanup_pack",
  "composite",
]);

/**
 * Can this be decided with a swipe?
 *
 * FAILS CLOSED on every absence. In particular an ABSENT `governanceReason`
 * does NOT by itself read as safe: the gate additionally requires the kind
 * allow-list and `revertable === true`, so a row whose revertability was never
 * measured (`null`/`undefined`) is opened, not swiped.
 */
export function isSwipeSafe(input: ProposalIntentInput): boolean {
  if (NEVER_SWIPE_SAFE_KINDS.has(input.kind)) return false;
  if (!SWIPE_SAFE_KINDS.has(input.kind)) return false;
  if (input.isComposite === true) return false;
  if (input.connectionSync === true) return false;
  if (input.revertable !== true) return false;
  // An unlink is refused below by its `remove` intent (impact "high"). A link
  // whose change type was never passed cannot be told apart from one, so it
  // fails closed here rather than reading as the create it defaults to.
  if (input.kind === "link" && !input.changeType) return false;
  if (resolveProposalImpact(input) !== "routine") return false;
  // A create carrying a document body is a thing to READ, not to glance at.
  if (input.kind === "create" && input.hasDocument === true) return false;
  return true;
}

export interface CompositeRollup {
  total: number;
  byIntent: Record<ProposalIntent, number>;
  highestImpact: ProposalImpact;
  /** Index into the members array. `-1` for an empty composite. */
  highestImpactMemberIndex: number;
}

const IMPACT_RANK: Record<ProposalImpact, number> = {
  routine: 0,
  notable: 1,
  high: 2,
};

/**
 * Glance model for a plan / graph proposal: "9 items · 7 create · 2 change",
 * plus the worst thing in the package and where it sits — so a UI can float
 * the one member that matters without listing twenty-five rows.
 *
 * A composite is NEVER swipe-safe (`NEVER_SWIPE_SAFE_KINDS`), so no batch
 * affordance can be derived from this.
 */
export function rollupComposite(
  members: readonly ProposalIntentInput[]
): CompositeRollup {
  const byIntent = Object.fromEntries(
    PROPOSAL_INTENTS.map((i) => [i, 0])
  ) as Record<ProposalIntent, number>;

  let highestImpact: ProposalImpact = "routine";
  let highestImpactMemberIndex = members.length > 0 ? 0 : -1;

  members.forEach((m, i) => {
    byIntent[resolveProposalIntentKind(m)] += 1;
    const impact = resolveProposalImpact(m);
    if (IMPACT_RANK[impact] > IMPACT_RANK[highestImpact]) {
      highestImpact = impact;
      highestImpactMemberIndex = i;
    }
  });

  return {
    total: members.length,
    byIntent,
    highestImpact,
    highestImpactMemberIndex,
  };
}

// ---------------------------------------------------------------------------
// CONNECT — an app (`targetType "app"`, filed by Hub `POST /apps/:id/connect`)
// or an AI (`targetType "agent"`, filed when an agent key needs approval)
// asking for access, `proposalType "connect"`. One wording for every door the
// request shows at (phone, Connected app page, the CLI's review link):
// "synap.live asks for access: Create People · Sales, Read Notes · Finance".
// ---------------------------------------------------------------------------

/** One request as the proposal stores it (`data.requests[]`). */
export interface AppConnectRequestLike {
  permission: string;
  /**
   * The space it applies in; `null` = no space: an app's pod-wide read, an
   * AI's unbounded request. Read through `parseRequestPlace`, never by hand.
   */
  workspaceId: string | null;
  /** The space's name, when the filer stored it. Preferred over `workspaceNames`. */
  workspaceName?: string | null;
  /**
   * An app's explicit place beside `workspaceId` (access model B, additive):
   * "space", "pod", or "podPlace" (a write at the rows in no space, decision
   * 097415a5). Absent on older rows and on an AI's request.
   */
  scope?: RequestScope | null;
}

/** The proposal fields this reads — any proposal row satisfies it. */
export interface AppConnectProposalLike {
  targetType?: string | null;
  proposalType?: string | null;
  data?: unknown;
}

export interface AppConnectLine {
  /** `null` = no space (its `place` says which: the pod, or anywhere). */
  workspaceId: string | null;
  /** Where it applies, parsed once (`parseRequestPlace`). */
  place: Place;
  /** "Create People" — `summarizeGrant(...).what` for this place's permissions. */
  what: string;
  /** The place in words (`resolvePlaceLabel`): "Sales", "Everywhere in your pod". */
  where: string;
  /** "Create People · Sales". */
  text: string;
}

export interface AppConnectSummary {
  appName: string;
  /** "synap.live asks for access". */
  title: string;
  /** One line PER SPACE — never a cross product of permissions × spaces. */
  lines: AppConnectLine[];
  /**
   * What approving lets it do, in the ONE access sentence the holder's page
   * then shows (`describeAccess` over `grantsOfRequests`): "Reads notes in
   * Finance; changes people in Sales."
   */
  access: string;
  /** "synap.live asks for access. Reads notes in Finance; changes people in Sales." */
  sentence: string;
  /** The requests as read, for the holder reading (`grantsOfRequests`). */
  requests: AppConnectRequestLike[];
  /** Who asks: an app (`app/connect`) or an AI (`agent/connect`). */
  holderKind: "app" | "agent";
  /**
   * "add" when the app (or the AI's key) asks for one MORE thing (`data.mode`,
   * plan 647ebfd4 option C): approving adds these pairs to what it already holds. Absent
   * for a request whose approval replaces the whole set.
   */
  mode?: "add";
}

/**
 * The card's title for an app (or an AI) asking for one more thing, "Content
 * Studio asks to read notes in Content OS": each space's line in grant words
 * (`summarizeGrant`, the vocabulary door) said mid-sentence. null when a line
 * is not in one space (an ask is always per space; anything else keeps the
 * generic title).
 */
function addAskTitle(
  appName: string,
  lines: readonly AppConnectLine[]
): string | null {
  if (lines.length === 0 || lines.some((l) => l.place.kind !== "spaces"))
    return null;
  const parts = lines.map((l) => `${nounInSentence(l.what)} in ${l.where}`);
  const said =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `${appName} asks to ${said}`;
}

/** Is this an app's request for access? */
export function isAppConnectProposal(p: AppConnectProposalLike): boolean {
  return p.targetType === "app" && p.proposalType === "connect";
}

/** Is this a request for access — an app's (`app/connect`) or an AI's (`agent/connect`)? */
export function isConnectProposal(p: AppConnectProposalLike): boolean {
  return (
    p.proposalType === "connect" &&
    (p.targetType === "app" || p.targetType === "agent")
  );
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/**
 * The request in grant words, grouped BY PLACE (`parseRequestPlace`). Each
 * place's permissions are summarized on their own, because the approval
 * grants each place only what was asked in it — "Create People in Sales" +
 * "Read Notes in Finance" must never read (or become) "Create People, Read
 * Notes in Sales and Finance". `access` is the holder's sentence for what
 * approving attaches (`grantsOfRequests`), so the card and the app's page say
 * the same thing.
 *
 * `workspaceNames` (id → name) fills a name the stored request lacks; a space
 * with no known name reads as the noun ("Space") rather than a raw id.
 */
export function summarizeAppConnectRequest(input: {
  appName: string;
  requests: ReadonlyArray<AppConnectRequestLike>;
  workspaceNames?: Readonly<Record<string, string>>;
  holderKind?: "app" | "agent";
  /** "add": the app asks for one more thing (see `AppConnectSummary.mode`). */
  mode?: "add";
}): AppConnectSummary {
  const holderKind = input.holderKind ?? "app";
  const names: Record<string, string> = { ...input.workspaceNames };
  for (const r of input.requests)
    if (r.workspaceId !== null && r.workspaceName)
      names[r.workspaceId] = r.workspaceName;
  const byPlace = new Map<
    string,
    { place: Place; workspaceId: string | null; permissions: string[] }
  >();
  for (const r of input.requests) {
    const place = parseRequestPlace(r, holderKind);
    const k = placeKey(place);
    const entry = byPlace.get(k) ?? {
      place,
      workspaceId: r.workspaceId,
      permissions: [],
    };
    if (!entry.permissions.includes(r.permission))
      entry.permissions.push(r.permission);
    byPlace.set(k, entry);
  }
  const lines = [...byPlace.values()].map(
    ({ place, workspaceId, permissions }) => {
      const what = summarizeGrant({
        permissions,
        workspaceIds: workspaceId === null ? null : [workspaceId],
        projectIds: null,
        entityIds: null,
      }).what;
      const where = resolvePlaceLabel(place, names);
      return { workspaceId, place, what, where, text: `${what} · ${where}` };
    }
  );
  // An app's ask or an AI's (`agent/connect` of mode "add") reads the same:
  // "<holder> asks to <verb> in <space>".
  const title =
    (input.mode === "add" ? addAskTitle(input.appName, lines) : null) ??
    `${input.appName} asks for access`;
  const access = describeAccess(
    accessModel(grantsOfRequests(input.requests), holderKind),
    { names }
  ).sentence;
  return {
    appName: input.appName,
    title,
    lines,
    access,
    sentence: lines.length ? `${title}. ${access}` : title,
    requests: [...input.requests],
    holderKind,
    ...(input.mode === "add" ? { mode: "add" as const } : {}),
  };
}

/**
 * {@link summarizeAppConnectRequest} straight off a proposal row, or `null`
 * when the row is not a connect request (app or AI, `isConnectProposal`) or its
 * data is unreadable (a caller then falls back to its generic title — never a
 * half-read sentence).
 */
/**
 * The card of a v2 approval (app permissions W3d, review of #1197): what the
 * `app/connect` executor APPLIES is `data.access`, so the card reads it, not
 * the derived pairs (which leave out its projects). One line per tier and
 * place: each read place, each write place, every project ("All projects"
 * when it is the live pin). `names` carries the space and project names the
 * filing door wrote (`data.accessNames`).
 */
export function summarizeAppAccessProposal(input: {
  appName: string;
  access: AppAccess;
  names?: Readonly<Record<string, string>>;
  mode?: "add";
}): AppConnectSummary {
  const access = normalizeAppAccess(input.access);
  const names: Record<string, string> = { ...input.names };
  const lines: AppConnectLine[] = [];
  const line = (
    permissions: readonly string[],
    place: Place,
    workspaceId: string | null
  ) => {
    if (permissions.length === 0) return;
    const what = summarizeGrant({
      permissions,
      workspaceIds: place.kind === "spaces" ? [...place.ids] : null,
      projectIds: place.kind === "projects" ? [...place.ids] : null,
      entityIds: null,
    }).what;
    const where = resolvePlaceLabel(place, names);
    lines.push({ workspaceId, place, what, where, text: `${what} · ${where}` });
  };
  const reads = access.permissions.filter(isReadPermission);
  const writes = access.permissions.filter((x) => !isReadPermission(x));
  if (access.read.spaces === "all") {
    line(reads, { kind: "pod" }, null);
    // The reads that stay in their declared spaces: one line per space.
    const pinned = pinnedReadsOf(access);
    for (const id of pinned.spaces)
      line(pinned.permissions, { kind: "spaces", ids: [id] }, id);
  } else {
    for (const id of access.read.spaces)
      line(reads, { kind: "spaces", ids: [id] }, id);
    if (access.read.projects === "all") {
      if (reads.length > 0) {
        const what = summarizeGrant({
          permissions: reads,
          workspaceIds: null,
          projectIds: null,
          entityIds: null,
        }).what;
        lines.push({
          workspaceId: null,
          place: { kind: "pod" },
          what,
          where: "Every project, including ones made later",
          text: `${what} · Every project, including ones made later`,
        });
      }
    } else
      for (const id of access.read.projects)
        line(reads, { kind: "projects", ids: [id] }, null);
  }
  for (const id of access.write.spaces)
    line(writes, { kind: "spaces", ids: [id] }, id);
  for (const id of access.write.projects)
    line(writes, { kind: "projects", ids: [id] }, null);
  // The pod place (rows in no space, decision 097415a5): its own line.
  line(podPlaceWritesOf(access), NO_SPACE_PLACE, null);
  const title = `${input.appName} asks for access`;
  const sentence = describeAccess(accessModel(documentScopes(access), "app"), {
    names,
  }).sentence;
  return {
    appName: input.appName,
    title,
    lines,
    access: sentence,
    sentence: lines.length ? `${title}. ${sentence}` : title,
    requests: pairsOfAccess(access).pairs.map((r) => ({
      permission: r.permission,
      workspaceId: r.workspaceId,
      workspaceName: r.workspaceId ? (names[r.workspaceId] ?? null) : null,
      scope: (r.scope ?? (r.workspaceId ? "space" : "pod")) as RequestScope,
    })),
    holderKind: "app",
    ...(input.mode === "add" ? { mode: "add" as const } : {}),
  };
}

export function describeAppConnectProposal(
  p: AppConnectProposalLike,
  workspaceNames?: Readonly<Record<string, string>>
): AppConnectSummary | null {
  if (!isConnectProposal(p)) return null;
  const data = rec(p.data);
  const appName = typeof data?.name === "string" ? data.name : null;
  // A v2 approval: the card shows what is APPLIED (`data.access`).
  if (appName && p.targetType !== "agent" && data?.access !== undefined) {
    const access = parseAppAccess(data.access);
    if (!access) return null;
    const accessNames = rec(data.accessNames);
    const names: Record<string, string> = { ...workspaceNames };
    if (accessNames)
      for (const [k, v] of Object.entries(accessNames))
        if (typeof v === "string") names[k] = v;
    try {
      return summarizeAppAccessProposal({
        appName,
        access,
        names,
        ...(data.mode === "add" ? { mode: "add" as const } : {}),
      });
    } catch (err) {
      if (err instanceof PlaceError) return null;
      throw err;
    }
  }
  const raw = Array.isArray(data?.requests) ? data.requests : null;
  if (!appName || !raw) return null;
  const requests: AppConnectRequestLike[] = [];
  for (const item of raw) {
    const r = rec(item);
    if (
      !r ||
      typeof r.permission !== "string" ||
      (r.workspaceId != null && typeof r.workspaceId !== "string") ||
      (r.scope != null &&
        r.scope !== "space" &&
        r.scope !== "pod" &&
        r.scope !== "podPlace")
    )
      return null;
    requests.push({
      permission: r.permission,
      workspaceId: (r.workspaceId as string | null | undefined) ?? null,
      workspaceName:
        typeof r.workspaceName === "string" ? r.workspaceName : null,
      scope: (r.scope as RequestScope | null | undefined) ?? null,
    });
  }
  // A request whose place does not parse (a blank space id, a scope that
  // contradicts its space) is unreadable: the caller's generic title, never
  // a half-read sentence.
  try {
    return summarizeAppConnectRequest({
      appName,
      requests,
      workspaceNames,
      holderKind: p.targetType === "agent" ? "agent" : "app",
      ...(data?.mode === "add" ? { mode: "add" as const } : {}),
    });
  } catch (err) {
    if (err instanceof PlaceError) return null;
    throw err;
  }
}
