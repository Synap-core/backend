/**
 * Review's rows — the needs-you page (`signals.list({ lens: "needs-you" })`,
 * the SAME population and order the browser and relay trays read) shaped
 * into what the console draws: one row per decision, filed under
 * Access · Changes · Asks, with its one verb.
 *
 * PURE. The page only renders what this returns, so the filing, the verbs
 * and the batch rules are tested at the seam.
 *
 *   Access  — who may act: `access-request` rows (a pending issuer, an app's
 *             origin) and proposal clusters of class `access` (an agent or
 *             app connecting, a role, a key). Decided one at a time, in the
 *             drawer: never inline, never batched. One exception (Access P3):
 *             a request to widen an existing key opens its own page and may
 *             be allowed from the row (`inlineAllow`), still never batched.
 *   Changes — every other pending proposal cluster. A group's Approve all
 *             and a hand-picked batch take what THE sweep rule the session
 *             page reads takes (`sweepEligibility`: everything the viewer
 *             may decide but a request that needs their input, decision
 *             d3bf0b7b, or one its row cannot name, `requestReading`: never
 *             blind); a row it leaves out says why, a row it takes that
 *             cannot be undone or removes something says so (`mark`).
 *             Inline Approve only on a row the rule takes, whose own page
 *             need not decide it, that takes nothing away.
 *   Asks    — everything else a person owes (an answer, a review, a failed
 *             run to look at). An agent's question on a session slot is
 *             answered here (`ask-detail.ts`), one at a time, never batched;
 *             anything else opens where it lives.
 *
 * Review later: a durable proposal untouched for 7 days, or an ask nobody
 * answered for 7 days, is marked by the SHARED fold (`needsYouRows`), the one
 * the badge and the desktop and phone apps read. The console does not fold
 * it away (founder, 23 Nov 2026): it stays in the one list, counted and
 * selectable like any row, so a pile is approved in one batch.
 *
 * Words come from the vocabulary door; nothing here names a kind by hand.
 */

import type { InvitationAnswer } from "../../../_lib/receipt/decision-receipt";
import { proposalSubjectKind } from "@synap-core/types/proposals/readings";
import {
  lensRowOfNeedsYou,
  type LensDoor,
  type LensNeedsYouSignal,
  type LensRow,
} from "@synap-core/types/lens";
import { needsYouRows } from "@synap-core/types/needs-you";
import type { Locale } from "@synap-core/types/i18n";
import { nameWithKind } from "@synap-core/types/vocabulary";
import { askTextRestates, type Ask } from "@synap-core/types/ask";
import {
  REVIEW_PACKAGE_ORDER,
  isReviewPackage,
  reviewPackageOf,
  type ReviewPackage,
} from "@synap-core/types/proposals/review-package";
import { objectDoorExit, openIn, type Exit } from "../../../../lib/open-in";
import { navHref } from "../../../../lib/console-nav";
import {
  proposalExpiresAt,
  proposalLapsed,
} from "../../../_lib/proposal-expiry";
import { isUuid } from "../../../../lib/format";
import { askSlotOf, askView, type AskSlot } from "./ask-detail";
import { consolePath } from "@synap-core/types/console";
import {
  REVIEW_SET_MAX_IDS,
  proposalNeedsItsPage,
  proposalOpenPath,
  proposalRequester,
  type ProposalPrincipalView,
} from "@synap-core/types/proposals";
import {
  fateEndsAt,
  type ProposalFate,
} from "@synap-core/types/proposals/fate";
import {
  isRemoval,
  requestReading,
  sweepEligibility,
  sweepMarkOf,
  type SweepHold,
  type SweepMark,
  type SweepRow,
} from "../../../_lib/object/views/proposed-sweep";
import type { UndecidableRequest } from "../../../_lib/request/cannot-decide";
import { readableError } from "../../../../lib/format";
import { releaseFactsOf, type ReleaseFacts } from "./review-release";
import type { DoorContext } from "../../../_lib/needs-you/door-route";

export { isRemoval };

export type ReviewGroup = "access" | "changes" | "asks";

/** A Review view: one group, all of them, or decided proposals. */
export type ReviewFilter = "all" | ReviewGroup | "history";

export const REVIEW_FILTERS: readonly ReviewFilter[] = [
  "all",
  "access",
  "changes",
  "asks",
  "history",
];

/**
 * The most rows one needs-you read returns (`signals.list` caps `limit` at
 * 100). Review's page, the session strip's count and the next-proposal door
 * read the SAME page, so they share this one number.
 */
export const NEEDS_YOU_PAGE_LIMIT = 100;

/** `?type=` → the view; anything unknown is "all". */
export function reviewFilterOf(param: string | null | undefined): ReviewFilter {
  return REVIEW_FILTERS.find((f) => f === param) ?? "all";
}

/**
 * `?session=` → the one session Review narrows to (the pod's own session
 * lens on `signals.list`), or null. Anything but a uuid is no filter: the
 * read takes `.uuid()` and would only fail.
 */
export function reviewSessionOf(
  param: string | null | undefined
): string | null {
  return param && isUuid(param) ? param : null;
}

/**
 * `?ids=a,b,c` → the review set an agent handed over (`reviewSetUrl`, api):
 * its uuids, de-duplicated, at most `REVIEW_SET_MAX_IDS`, and how many parts
 * were left out (not a uuid, or past the bound), so a mangled link is said,
 * never read as "nothing waits". `null` when the address names no set.
 */
export function reviewSetOf(
  param: string | null | undefined
): { ids: string[]; ignored: number } | null {
  if (param === null || param === undefined) return null;
  const parts = param
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const ids = [...new Set(parts.filter((p) => isUuid(p)))].slice(
    0,
    REVIEW_SET_MAX_IDS
  );
  const unique = new Set(parts).size;
  return { ids, ignored: unique - ids.length };
}

/** The agent nobody runs on an `agent_not_running` row, and why its run cannot run (0557). */
export interface NotRunningAgent {
  agentUserId: string;
  name: string | null;
  cannotRun?: { code: string; door: string } | null;
}

/** The fields of a needs-you signal Review reads (structural). */
export interface ReviewSignal extends LensNeedsYouSignal {
  /** Decision class (`access` = who may act). Clusters and access requests. */
  class?: string | null;
  /** A cluster's sampled member proposal ids (≤ 20; `count` may exceed). */
  proposalIds?: string[] | null;
  /** The most specific readable container — a session or project, named. */
  source?: { kind: string; id: string; label: string } | null;
  /** `owed-slot`: HOW the person can answer (the slot's typed ask). */
  ask?: Ask | null;
  /** `owed-slot`: the agent's own (unverified) claim it produced this. */
  claimedDone?: boolean | null;
  /**
   * The review package the pod stamped — the decision the row asks
   * (`reviewPackageOf`). Absent on a pod older than the stamp: the row is
   * then classified here, through the same function.
   */
  package?: string | null;
  /**
   * `agent_not_running`: the agent the session was handed to that nobody
   * runs, and the held cannot-run code and door its run carries (0557).
   */
  notRunningAgent?: NotRunningAgent | null;
}

/**
 * What `proposals.list` says about one pending proposal — the reviewer's own
 * verdict and the names the pod resolved. Keyed by proposal id.
 */
export interface ProposalFacts {
  id: string;
  proposalType: string;
  targetType: string;
  /** The object it is about, when it names one. */
  targetId?: string | null;
  /** The changed entity's own kind, as the pod read it: never "Entity". */
  targetProfileSlug?: string | null;
  viewerCanReview: boolean;
  /** Why not, its space and its session: what the row's sentence reads. */
  viewerCanReviewReason?: string | null;
  workspaceId?: string | null;
  sessionId?: string | null;
  /** The project the request itself is filed in (`proposals.project_id`). */
  projectId?: string | null;
  appName?: string | null;
  agentName?: string | null;
  authorName?: string | null;
  /** The roles `proposalRequester` names — see `proposal-requester.ts`. */
  agentActorName?: string | null;
  principal?: ProposalPrincipalView | null;
  actorKind?: string | null;
  /** Read only to leave out "for <the reader>" (`proposalRequester`). */
  subjectUserId?: string | null;
  workspaceName?: string | null;
  data?: unknown;
  /** What it is the twin of, as the pod answers this reader. */
  placeDoubles?: readonly unknown[] | null;
  /** The request payload (`request.data`), where an entity proposal names its kind. */
  requestData?: unknown;
  /** Its fate on silence, as the pod stamps it: when it ends unanswered. */
  fate?: ProposalFate | null;
  /**
   * The revision the list read (`revisionHistory.length`): a batch approve
   * is bound to it, so an item that acts on its own passes the pod and one
   * changed since is refused (decision d3bf0b7b).
   */
  revision?: number;
  /** The object's name as the pod resolved it (the title reader's name). */
  targetName?: string | null;
  /** The pod's review (a tool run's call), read by the title reader. */
  review?: unknown;
  /** The agent's own summary of the request. */
  requestSummary?: string | null;
  /** What the sweep rule reads (`sweepEligibility`): the revision shown… */
  revisionHistory?: unknown;
  /** …the pod's decision class… */
  class?: string | null;
  /** …and whether approving it can be undone. */
  revertable?: boolean;
  createdAt?: Date | string | null;
}

/** What the row's one verb opens. */
export type ReviewDetail =
  | { kind: "proposal"; proposalId: string }
  | { kind: "issuer"; issuerId: string }
  | { kind: "app-request"; requestId: string }
  /**
   * A request to widen an EXISTING key (Access P3): decided on its own
   * Review page (`/access/requests/<id>`, `accessRequestPageOf`), never in
   * the drawer.
   */
  | { kind: "access-request"; requestId: string }
  /**
   * An agent's question on a session slot, answered in the detail. `slot` is
   * the question as it read when the row was built; the page hands the
   * detail the live one too, so it can tell the question changed.
   */
  | { kind: "ask"; sessionId: string; label: string; slot: AskSlot }
  /** Any other ask: decided where it lives, so the row opens it there. */
  | { kind: "open"; door: LensDoor };

/**
 * An ask's door, resolved through the one exit door: the object's page here.
 * A door's `view` (a capture's `room`) rides along (`objectDoorExit`): the
 * session page opens its room beside on arrival.
 */
export function exitOf(detail: Extract<ReviewDetail, { kind: "open" }>): Exit {
  return objectDoorExit(detail.door);
}

export interface ReviewRow {
  /** Stable key: the signal id. */
  key: string;
  /**
   * THE shared lens row of its signal (`lensRowOfNeedsYou`): what the row's
   * three lines (`requestRow`) and the request's story (`requestStory`) are
   * drawn from, the same derivation the desktop and phone apps draw.
   */
  lens: LensRow;
  group: ReviewGroup;
  /** The decision it asks — what Review groups by (founder B-1). */
  package: ReviewPackage;
  /** The session it belongs to, when the viewer may read it. */
  sessionId: string | null;
  /** That session's name. */
  sessionTitle: string | null;
  /**
   * The project the row's work belongs to: the session's project, a project
   * source the pod named, or the project the request itself is filed in.
   * Null when it has none (or the pod did not say): "No project".
   */
  projectId: string | null;
  /**
   * That project's name as the POD named it on the signal (a source it only
   * sets for a project the viewer can read), else null: the page names it
   * from the viewer's own projects read, or not at all.
   */
  projectName: string | null;
  /**
   * A Releases row's facts (`review-release.ts`): step, repo, branch or
   * target, commit and its link, the gate result. Absent on any other row.
   */
  release?: ReleaseFacts | null;
  /** The ONE agent that asked (the pod's `by`), when there is one. */
  agent: { id: string; label: string } | null;
  /** Object kind for the noun chip + icon (`agent`, `issuer`, `track`…). */
  nounKind: string;
  title: string;
  /** Who asked — an agent's or app's NAME, never an id. Null = unknown. */
  who: string | null;
  /** Where — a space, project or session name, or an access request's origin. */
  where: string | null;
  /** What `where` names, as a kind token (`workspace`, `project`, `track`…). */
  whereKind: string | null;
  /** A short state chip ("Needs your answer"), when the ask has one. */
  reason: string | null;
  /** How many identical things the row stands for (a cluster's N). */
  count: number;
  occurredAt: string | null;
  /**
   * When its lifetime ends (ISO, the class lifetime), or null when it has
   * none. Only this marks a row `expired`.
   */
  expiresAt: string | null;
  /**
   * When it ends if nobody decides (ISO, the pod's fate `endsAt`): told on
   * the row ("Ends 29 Dec if nobody decides"), never read as expired here.
   */
  endsAt: string | null;
  /**
   * Its moment passed (the pod's sweep has not marked it yet): history, so
   * nothing approves it from the row and no batch takes it.
   */
  expired: boolean;
  /** Null when the row has nothing to open. */
  detail: ReviewDetail | null;
  /**
   * The row's MAIN door when it stands for ONE request about one object: that
   * object's page, the change drawn there (`proposalOpenPath`, founder 7 Dec
   * 2026). The decision then stays a shortcut (`detail`, the dock), kept for
   * a quick look and beside the batch. Absent: the row opens its decision.
   */
  objectHref?: string | null;
  /**
   * May be approved from the row itself: the sweep rule takes every member,
   * the row names what it changes, its own page need not decide it and it
   * takes nothing away.
   */
  inlineApprove: boolean;
  /**
   * An "Approve all" over a group takes it: every member is swept by the
   * same rule the session page's Approve all reads (`sweepPlan`).
   */
  sweep: boolean;
  /**
   * Why the sweep rule leaves it out (its first member that it holds back),
   * said on the row as the session page says it; null when swept or not a
   * request.
   */
  hold: SweepHold | null;
  /**
   * The member the pod says this person may not decide (`hold`
   * "undecidable"): the row says why, in the one sentence every other place
   * says it (`cannot-decide.tsx`). Absent for any other hold.
   */
  undecidable?: UndecidableRequest | null;
  /**
   * Taken, but marked for the reader as the session page marks it
   * (`sweepMarkOf`: "Can't be undone", a removal or an access change); null
   * when nothing to say.
   */
  mark: SweepMark | null;
  /**
   * An access request (P3) that may be allowed from the row: the permissions
   * its title names, which its Allow sends. Null: no Allow on the row. A
   * computer's limit that must rise sends the person to its page.
   */
  inlineAllow: readonly string[] | null;
  /**
   * Every member proposal, when the row may join a batch (the sweep rule
   * takes every member); else null.
   */
  batchIds: string[] | null;
  /** Every id a `?focus=` may name this row by. */
  ids: string[];
  /** Waited past the Review later age (the shared fold's mark); still listed. */
  reviewLater: boolean;
  /**
   * A session handed to an agent nobody runs (`agent_not_running`): that
   * agent, so the row says why it can't start and offers its fix. Else null.
   */
  notRunningAgent: NotRunningAgent | null;
  /** What a door action's route may need (`needsYouDoorHref`). */
  doorContext: DoorContext;
}

/**
 * Where a row opens OUTSIDE Review (Home's Needs you): the object a request
 * is about, the change drawn there (`objectHref`, `proposalOpenPath`); else
 * one request's own page, which lands on its object when it has one; else
 * the row in Review. Never Review for a request that opens on its object
 * (review 0d30741a).
 */
export function rowOpenHref(
  row: Pick<ReviewRow, "objectHref" | "detail" | "key">
): string {
  if (row.objectHref) return row.objectHref;
  if (row.detail?.kind === "proposal") {
    return openIn({
      kind: "object",
      objectKind: "proposal",
      id: row.detail.proposalId,
    }).href;
  }
  return navHref("review", { focus: row.key });
}

/**
 * The ids a row stands for after its signal id: a proposal cluster's members
 * (or its sampled proposal); for any other row, its target's id. Read through
 * here, never by slicing `ids` at a call site.
 */
export function reviewRowMembers(row: Pick<ReviewRow, "ids">): string[] {
  return row.ids.slice(1);
}

/** Which group a needs-you signal files under. */
export function reviewGroupOf(
  s: Pick<ReviewSignal, "kind" | "class">
): ReviewGroup {
  if (s.kind === "access-request") return "access";
  if (s.kind === "proposal-cluster")
    return s.class === "access" ? "access" : "changes";
  return "asks";
}

/** The earliest of these end times (ISO), or null when none ends. */
function firstEnd(ends: readonly (string | null)[]): string | null {
  const known = ends.filter((e): e is string => !!e).sort();
  return known[0] ?? null;
}

function iso(at: string | Date | null | undefined): string | null {
  if (!at) return null;
  const d = at instanceof Date ? at : new Date(at);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/**
 * A proposal only its own page can decide, so no row approves it inline
 * (`proposalNeedsItsPage`, `@synap-core/types` page-only.ts). "Approve all"
 * still takes it (the sweep rule, decision d3bf0b7b).
 */
function needsItsPage(f: ProposalFacts | undefined): boolean {
  return f !== undefined && proposalNeedsItsPage(f);
}

/** The members a cluster row decides, when the sample IS the whole cluster. */
function wholeCluster(s: ReviewSignal): string[] | null {
  const ids = s.proposalIds?.length
    ? s.proposalIds
    : s.target?.kind === "proposal"
      ? [s.target.id]
      : [];
  return ids.length > 0 && ids.length === Math.max(1, s.count) ? ids : null;
}

/**
 * The project the requests of a row are filed in themselves, when their
 * session has none: every member must say the same one, else the row belongs
 * to no single project and stays under "No project".
 */
function ownProjectOf(
  s: ReviewSignal,
  facts: ReadonlyMap<string, ProposalFacts>
): string | null {
  const members = wholeCluster(s);
  if (!members) return null;
  const own = new Set(members.map((id) => facts.get(id)?.projectId ?? null));
  return own.size === 1 ? ([...own][0] ?? null) : null;
}

/**
 * The requests these signals show that the newest-first list read did not
 * carry (it stops at its page). Without their facts a row on screen has no
 * verdict, so "Approve all" would leave it out without a word: the page reads
 * them by id. Sorted, so the same set is the same read; at most `max`.
 */
export function unreadProposalIds(
  signals: readonly ReviewSignal[],
  read: ReadonlySet<string>,
  max: number
): string[] {
  const missing = new Set<string>();
  for (const s of signals)
    for (const id of wholeCluster(s) ?? []) if (!read.has(id)) missing.add(id);
  return [...missing].sort().slice(0, max);
}

/** A row's kind-specific half; `title` only when it is not the signal's. */
type RowShape = Omit<
  ReviewRow,
  | "key"
  | "lens"
  | "group"
  | "package"
  | "sessionId"
  | "sessionTitle"
  | "projectId"
  | "projectName"
  | "agent"
  | "title"
  | "occurredAt"
  | "count"
  | "reviewLater"
  | "expired"
  | "notRunningAgent"
  | "doorContext"
> & { title?: string };

/** A Review fact as the sweep rule and the title reader read a list row. */
function sweepRowOf(f: ProposalFacts): SweepRow {
  return {
    ...f,
    request: { data: f.requestData, summary: f.requestSummary ?? null },
  };
}

/** Hold reasons a row says (the session page's notes); the rest go unsaid. */
const SAID_HOLDS: ReadonlySet<SweepHold> = new Set([
  "undecidable",
  "needs_input",
  "unnamed",
]);

function proposalRow(
  s: ReviewSignal,
  group: ReviewGroup,
  facts: ReadonlyMap<string, ProposalFacts>,
  viewerUserId: string | null
): RowShape {
  const sampleId = s.target?.kind === "proposal" ? s.target.id : null;
  const sample = sampleId ? facts.get(sampleId) : undefined;
  const members = wholeCluster(s);
  const memberFacts = (members ?? []).map((id) => facts.get(id));
  const known = members !== null && memberFacts.every((f) => f !== undefined);
  // THE sweep rule, per member: the same `sweepEligibility` the session
  // page's Approve all reads (`sweepPlan`), so the two never disagree.
  const verdicts = known
    ? (memberFacts as ProposalFacts[]).map((f) =>
        sweepEligibility(sweepRowOf(f))
      )
    : [];
  const selectable = known && verdicts.every((v) => v.selectable);
  const heldAt = verdicts.findIndex((v) => !v.selectable);
  const heldBy = heldAt < 0 ? undefined : verdicts[heldAt];
  const hold =
    heldBy && "reason" in heldBy && SAID_HOLDS.has(heldBy.reason)
      ? heldBy.reason
      : null;
  // Taken, marked for the reader only, in the session page's words.
  const mark = known
    ? ((memberFacts as ProposalFacts[])
        .map((f) => sweepMarkOf(sweepRowOf(f)))
        .find((m) => m !== null) ?? null)
    : null;
  const changes = group === "changes";
  const ids = members ?? (sampleId ? [sampleId] : []);
  const onItsPage = ids.some((id) => needsItsPage(facts.get(id)));
  const pickable = changes && selectable;
  const reading = sample ? requestReading(sweepRowOf(sample)) : null;
  return {
    // The sample's title through the one title reader, when it names its
    // object ("Create Document "X"", as the session page says it); else the
    // pod's own title.
    ...(reading?.named ? { title: reading.heading } : {}),
    nounKind: sample
      ? proposalSubjectKind(sample, sample.requestData ?? sample.data) ||
        "proposal"
      : "proposal",
    who:
      (sample && proposalRequester(sample, { viewerUserId })) ||
      sample?.agentName ||
      null,
    where: sample?.workspaceName || s.source?.label || null,
    whereKind: sample?.workspaceName ? "workspace" : (s.source?.kind ?? null),
    reason: null,
    expiresAt: null,
    // The pod's ONE end time (the fate's `endsAt`): the first member to end.
    endsAt: firstEnd(
      (members ?? (sampleId ? [sampleId] : [])).map((id) =>
        fateEndsAt(facts.get(id)?.fate)
      )
    ),
    detail: sampleId ? { kind: "proposal", proposalId: sampleId } : null,
    release: sample ? releaseFactsOf(sample) : null,
    // One request (never a cluster: its members may be about other objects).
    objectHref:
      sample && members?.length === 1 && members[0] === sampleId
        ? proposalOpenPath({ ...sample, status: "pending" })
        : null,
    // From its own row: only what the sweep rule takes (named, never blind),
    // that its own page need not decide, that takes nothing away. "Approve
    // all" takes every member the sweep rule takes (decision d3bf0b7b).
    inlineApprove:
      pickable && !onItsPage && sample !== undefined && !isRemoval(sample),
    sweep: pickable,
    hold: changes ? hold : null,
    undecidable:
      changes && hold === "undecidable" ? (memberFacts[heldAt] ?? null) : null,
    mark: changes ? mark : null,
    batchIds: pickable ? members : null,
    inlineAllow: null,
    ids: [s.id, ...(s.proposalIds ?? (sampleId ? [sampleId] : []))],
  };
}

function accessRow(s: ReviewSignal): RowShape {
  const target = s.target;
  // A request to widen an existing key (P3): its own page decides it, and
  // the row may allow it when its title names all it asks (never batched).
  const widen = target?.kind === "access-request";
  return {
    nounKind: s.access?.subject ?? "application",
    // The asker is named in the title; the row says where it asks from.
    who: null,
    where: s.access?.from ?? null,
    whereKind: null,
    reason: null,
    expiresAt: null,
    endsAt: null,
    detail:
      target?.kind === "issuer"
        ? { kind: "issuer", issuerId: target.id }
        : target?.kind === "connection-request"
          ? { kind: "app-request", requestId: target.id }
          : target?.kind === "access-request"
            ? { kind: "access-request", requestId: target.id }
            : null,
    inlineApprove: false,
    sweep: false,
    hold: null,
    mark: null,
    inlineAllow: widen ? (s.access?.asks ?? null) : null,
    batchIds: null,
    ids: [s.id, ...(target ? [target.id] : [])],
  };
}

/** The page a row's access request is decided on, or null for any other row. */
export function accessRequestPageOf(
  detail: ReviewDetail | null
): string | null {
  return detail?.kind === "access-request"
    ? consolePath({ page: "accessRequest", id: detail.requestId })
    : null;
}

function askRow(s: ReviewSignal, lens: LensRow): RowShape {
  // The shared lens row decides an ask's noun, chip, door and title (the
  // card's question, `askCardView`) — the same words browser and relay draw.
  const slot = askSlotOf(s);
  // Who asked: the agent by name, else the cause — the card's own mark.
  const asker = slot ? askView(slot).asker : null;
  const where = s.source?.label || s.sessionTitle || null;
  return {
    title: lens.title,
    nounKind: lens.objectKind,
    who: asker ? (asker.kind === "agent" ? asker.name : asker.label) : null,
    // A session named after the question ("Decide: X") says it twice.
    where: where && !askTextRestates(where, lens.title) ? where : null,
    whereKind: s.source?.label ? s.source.kind : "session",
    reason: lens.reason,
    expiresAt: null,
    endsAt: null,
    detail: slot
      ? { kind: "ask", sessionId: slot.sessionId, label: slot.label, slot }
      : lens.door
        ? { kind: "open", door: lens.door }
        : null,
    inlineApprove: false,
    sweep: false,
    hold: null,
    mark: null,
    inlineAllow: null,
    batchIds: null,
    // About no object: the page of the pod it names (`Signal.link`).
    objectHref: s.link ?? null,
    ids: [s.id, ...(s.target ? [s.target.id] : [])],
  };
}

/**
 * The page's rows, in the SERVER's order (newest first across kinds), one per
 * signal — a session owing several things is several rows here: Review
 * decides each, it does not summarise.
 */
export function reviewRows(
  signals: readonly ReviewSignal[],
  facts: ReadonlyMap<string, ProposalFacts>,
  now: number = Date.now(),
  /** The reader's user id: an agent acting for them is named alone. */
  viewerUserId: string | null = null
): ReviewRow[] {
  const later = reviewLaterIds(signals);
  return signals.map((s) => {
    const group = reviewGroupOf(s);
    const sessionId = sessionOf(s);
    const sessionTitle = sessionId
      ? s.sessionTitle ||
        (s.source?.kind === "session" ? s.source.label : null) ||
        null
      : null;
    // The session is the row's provenance door (its "where"), and the ask's
    // asker opens it: the same session ref the browser and relay rows carry.
    const lens = lensRowOfNeedsYou(
      {
        kind: "item",
        key: s.id,
        signal: s,
        session: sessionId
          ? { id: sessionId, title: sessionTitle, projectId: null }
          : null,
      },
      "blocking"
    );
    const shape =
      s.kind === "access-request"
        ? accessRow(s)
        : s.kind === "proposal-cluster"
          ? proposalRow(s, group, facts, viewerUserId)
          : askRow(s, lens);
    const occurredAt = iso(s.occurredAt);
    const expiresAt =
      proposalExpiresAt(occurredAt, s.lifetimeHours) ?? shape.expiresAt;
    const expired = proposalLapsed(expiresAt, now);
    const projectSource = s.source?.kind === "project" ? s.source : null;
    const projectId =
      s.sessionProjectId || projectSource?.id || ownProjectOf(s, facts);
    return {
      ...shape,
      ...(expired
        ? {
            inlineApprove: false,
            inlineAllow: null,
            sweep: false,
            batchIds: null,
          }
        : {}),
      key: s.id,
      lens,
      group,
      package: packageOf(s, facts),
      sessionId,
      sessionTitle,
      projectId,
      projectName:
        projectId && projectSource?.id === projectId
          ? projectSource.label.trim() || null
          : null,
      agent: s.by?.id && s.by.label ? { id: s.by.id, label: s.by.label } : null,
      title: shape.title ?? s.title,
      occurredAt,
      expiresAt,
      expired,
      count: Math.max(1, s.count),
      reviewLater: later.has(s.id),
      notRunningAgent:
        s.kind === "session-permission" && s.waitKind === "agent_not_running"
          ? (s.notRunningAgent ?? null)
          : null,
      doorContext: {
        rowKey: s.id,
        target: s.target ?? null,
        link: s.link ?? null,
        sessionId,
        inviteToken: s.invite?.token ?? null,
        entityId: s.convertible?.entities[0]?.entityId ?? null,
      },
    };
  });
}

/** The places and goals a name alone does not tell apart. */
const NAMED_WITH_ITS_KIND: ReadonlySet<string> = new Set([
  "workspace",
  "project",
  "track",
]);

/**
 * A row's `where`, saying what the name is: "Space: Garden",
 * "Project: Gardening". A session or an app needs no word: its row says it.
 */
export function whereOf(
  row: Pick<ReviewRow, "where" | "whereKind">,
  locale?: Locale
): string | null {
  if (!row.where) return null;
  return row.whereKind && NAMED_WITH_ITS_KIND.has(row.whereKind)
    ? nameWithKind(row.whereKind, row.where, locale)
    : row.where;
}

/** The signals the shared needs-you fold puts in Review later. */
function reviewLaterIds(signals: readonly ReviewSignal[]): Set<string> {
  return new Set(
    needsYouRows(signals).reviewLater.flatMap((r) =>
      r.kind === "item" ? [r.signal.id] : r.items.map((s) => s.id)
    )
  );
}

const SESSION_KEY = "session:";

/** The session a row belongs to: its block key, else a session source. */
function sessionOf(s: ReviewSignal): string | null {
  if (s.groupKey?.startsWith(SESSION_KEY))
    return s.groupKey.slice(SESSION_KEY.length);
  return s.source?.kind === "session" ? s.source.id : null;
}

/**
 * The row's review package: the pod's stamp, else the same classifier over
 * what the page knows (a pod older than the stamp).
 */
function packageOf(
  s: ReviewSignal,
  facts: ReadonlyMap<string, ProposalFacts>
): ReviewPackage {
  if (isReviewPackage(s.package)) return s.package;
  const sample =
    s.target?.kind === "proposal" ? facts.get(s.target.id) : undefined;
  const request = sample?.requestData as { profileSlug?: unknown } | undefined;
  return reviewPackageOf({
    kind: s.kind,
    proposalType: sample?.proposalType,
    targetType: sample?.targetType,
    class: s.class,
    data: sample?.data,
    objectKind:
      typeof request?.profileSlug === "string" ? request.profileSlug : null,
  });
}

// ── Grouping (founder B-1 / B-4) ─────────────────────────────────────────────

/** How many things rows stand for — a cluster counts its members. */
export function itemCount(rows: readonly ReviewRow[]): number {
  return rows.reduce((n, r) => n + r.count, 0);
}

/** The oldest `occurredAt` of rows (ISO), or null when none is known. */
export function oldestAt(rows: readonly ReviewRow[]): string | null {
  let oldest: string | null = null;
  for (const r of rows)
    if (r.occurredAt && (oldest === null || r.occurredAt < oldest))
      oldest = r.occurredAt;
  return oldest;
}

/** One package's rows, in the page's order. */
export interface PackageGroup {
  package: ReviewPackage;
  rows: ReviewRow[];
}

/**
 * Rows by PACKAGE, in the fixed order (stakes first); a package with no row
 * is left out. Inside a package the server's order (newest first) holds.
 */
export function packageGroups(rows: readonly ReviewRow[]): PackageGroup[] {
  return REVIEW_PACKAGE_ORDER.map((pkg) => ({
    package: pkg,
    rows: rows.filter((r) => r.package === pkg),
  })).filter((g) => g.rows.length > 0);
}

/** A block of rows under one session or one agent. */
export interface RowGroup {
  /** The session or agent id; `null` for the rows that have none. */
  id: string | null;
  /** Its name; `null` for the rows that have none (the page words it). */
  title: string | null;
  rows: ReviewRow[];
}

function groupBy(
  rows: readonly ReviewRow[],
  keyOf: (r: ReviewRow) => { id: string; title: string | null } | null
): RowGroup[] {
  const groups = new Map<string, RowGroup>();
  const loose: ReviewRow[] = [];
  for (const r of rows) {
    const key = keyOf(r);
    if (!key) {
      loose.push(r);
      continue;
    }
    const g = groups.get(key.id);
    if (g) {
      g.rows.push(r);
      g.title ??= key.title;
    } else groups.set(key.id, { id: key.id, title: key.title, rows: [r] });
  }
  // First appearance = the server's newest-first order; the loose rows last.
  const out = [...groups.values()];
  if (loose.length > 0) out.push({ id: null, title: null, rows: loose });
  return out;
}

/** Rows by SESSION ("Group by Work", and Bookkeeping's fold). */
export function sessionGroups(rows: readonly ReviewRow[]): RowGroup[] {
  return groupBy(rows, (r) =>
    r.sessionId ? { id: r.sessionId, title: r.sessionTitle } : null
  );
}

/** Rows by the AGENT that asked ("Group by Agent", and Hand-offs' fold). */
export function agentGroups(rows: readonly ReviewRow[]): RowGroup[] {
  return groupBy(rows, (r) =>
    r.agent ? { id: r.agent.id, title: r.agent.label } : null
  );
}

/** A block of rows under one project (or none). */
export interface ProjectGroup extends RowGroup {
  /**
   * The name is one this viewer may read: a section with an id and no
   * readable name is drawn as "Another project", with no name and no door.
   */
  named: boolean;
}

/**
 * Rows by PROJECT ("Group by Project"): one block per project, in the
 * server's newest-first order, the rows with no project LAST. `names` is the
 * viewer's own projects read (`projects.list`, their visibility): a project
 * the viewer cannot read is never named here, whatever a row carries; a
 * name the pod itself put on the signal (a source it only sets for a project
 * the viewer can read) is used when the read lacks it. `null` = the read has
 * not answered (loading or failed): no project is named from it.
 */
export function projectGroups(
  rows: readonly ReviewRow[],
  names: ReadonlyMap<string, string> | null
): ProjectGroup[] {
  return groupBy(rows, (r) =>
    r.projectId
      ? {
          id: r.projectId,
          title: names?.get(r.projectId)?.trim() || r.projectName || null,
        }
      : null
  ).map((g) => ({ ...g, named: g.id === null || g.title !== null }));
}

/**
 * What a page-level or per-project "Approve all" takes: every row the sweep
 * rule takes (`sweep` + `batchIds`), with NO cap of its own: the sweep sends
 * them in calls of `PROPOSAL_BATCH_MAX` (`runSweep`), each id bound to its
 * revision. `left` is how many rows it does not take.
 */
export function sweepAllOf(rows: readonly ReviewRow[]): {
  rows: ReviewRow[];
  proposalIds: string[];
  left: number;
} {
  const picked = rows.filter((r) => r.sweep && r.batchIds);
  return {
    rows: picked,
    proposalIds: picked.flatMap((r) => r.batchIds ?? []),
    left: rows.length - picked.length,
  };
}

/** The rows "Approve all" takes first, each half in the server's order. */
export function approvableFirst(rows: readonly ReviewRow[]): ReviewRow[] {
  const takes = (r: ReviewRow) => r.sweep && r.batchIds !== null;
  return [...rows.filter(takes), ...rows.filter((r) => !takes(r))];
}

/**
 * What "Keep all" / "Allow all" over a set of rows approves: the rows the ONE
 * sweep rule takes (`sweep`, the session page's `sweepPlan` rule: everything
 * the viewer may decide, decision d3bf0b7b), in order, while their members
 * fit ONE batch (`BATCH_MAX`). A row that needs the person's input, one
 * whose change no row names, an access row or an expired one is never swept
 * in. `left` is how many rows the action does NOT take.
 */
export function keepAllOf(rows: readonly ReviewRow[]): {
  rows: ReviewRow[];
  proposalIds: string[];
  left: number;
} {
  const picked: ReviewRow[] = [];
  const proposalIds: string[] = [];
  for (const r of rows) {
    if (!r.sweep || !r.batchIds) continue;
    if (proposalIds.length + r.batchIds.length > BATCH_MAX) break;
    picked.push(r);
    proposalIds.push(...r.batchIds);
  }
  return { rows: picked, proposalIds, left: rows.length - picked.length };
}

/**
 * The ONE suggestion Review offers (optional, last in the brief): agents'
 * notes on their own sessions that can all be kept at once. Offered when
 * Bookkeeping holds at least two items and "Keep all" takes every row.
 */
export function bookkeepingSuggestion(
  rows: readonly ReviewRow[]
): { count: number; sessions: number; rows: ReviewRow[] } | null {
  const books = rows.filter((r) => r.package === "bookkeeping");
  const keep = keepAllOf(books);
  const count = itemCount(keep.rows);
  if (count < 2 || keep.left > 0) return null;
  return {
    count,
    sessions: sessionGroups(keep.rows).length,
    rows: keep.rows,
  };
}

/** The live question an open ask detail names, or null once it moved on. */
export function liveAskSlot(
  rows: readonly ReviewRow[],
  detail: { sessionId: string; label: string }
): AskSlot | null {
  for (const r of rows) {
    if (
      r.detail?.kind === "ask" &&
      r.detail.sessionId === detail.sessionId &&
      r.detail.label === detail.label
    )
      return r.detail.slot;
  }
  return null;
}

/** Rows per chip: All and each group — every listed row, Review later too. */
export function reviewCounts(
  rows: readonly ReviewRow[]
): Record<"all" | ReviewGroup, number> {
  const out = { all: 0, access: 0, changes: 0, asks: 0 };
  for (const r of rows) {
    out.all += 1;
    out[r.group] += 1;
  }
  return out;
}

/**
 * What each chip SAYS — one number, one source (ui-composition §11). All is
 * the pod's count (`signals.count`: the badge's `needsYou` plus its
 * `reviewLater`, since the list holds both) when Review is not narrowed; a group is counted from the page read, which stops at
 * `NEEDS_YOU_PAGE_LIMIT`: on a full page a group's count is a floor ("N+"),
 * and a group with none on it is unknown (no count), never "0".
 */
export function reviewChipCounts(
  rows: readonly ReviewRow[],
  total: { needsYou: number; reviewLater: number; truncated: boolean } | null
): Record<"all" | ReviewGroup, string | undefined> {
  const counts = reviewCounts(rows);
  const full = rows.length >= NEEDS_YOU_PAGE_LIMIT;
  const floor = (n: number): string | undefined =>
    !full ? String(n) : n > 0 ? `${n}+` : undefined;
  return {
    all: total
      ? total.truncated
        ? `${total.needsYou + total.reviewLater}+`
        : String(total.needsYou + total.reviewLater)
      : floor(counts.all),
    access: floor(counts.access),
    changes: floor(counts.changes),
    asks: floor(counts.asks),
  };
}

/**
 * What a needs-you view shows ("history" is not one): ONE list, Review later
 * rows in it, in the read's order.
 */
export function rowsInView(
  rows: readonly ReviewRow[],
  filter: Exclude<ReviewFilter, "history">
): ReviewRow[] {
  return filter === "all" ? [...rows] : rows.filter((r) => r.group === filter);
}

/** The row a `?focus=<id>` names — by signal, target or member proposal id. */
export function focusedRow(
  rows: readonly ReviewRow[],
  focusId: string | null
): ReviewRow | null {
  if (!focusId) return null;
  return rows.find((r) => r.ids.includes(focusId)) ?? null;
}

/** The most proposals one batch call takes (`proposals.batchApprove`). */
export const BATCH_MAX = 50;

/**
 * What a batch over the selected rows acts on: only batchable rows (never an
 * access row, never one the viewer may not approve whole), their member ids
 * flattened. `tooMany` past the batch door's limit.
 */
export function batchOf(
  rows: readonly ReviewRow[],
  selected: ReadonlySet<string>
): { rows: ReviewRow[]; proposalIds: string[]; tooMany: boolean } {
  const picked = rows.filter((r) => selected.has(r.key) && r.batchIds);
  const proposalIds = picked.flatMap((r) => r.batchIds ?? []);
  return {
    rows: picked,
    proposalIds,
    tooMany: proposalIds.length > BATCH_MAX,
  };
}

/** One per-proposal outcome of `proposals.batchApprove`. */
export interface BatchItemResult {
  proposalId: string;
  success: boolean;
  error?: string;
  /** Nothing was applied: the request was no longer needed. */
  effect?: { applied: string };
  /** A share's new invitation: did its email go (`unmailedIn`). */
  invitation?: InvitationAnswer;
}

/** The request ended with nothing applied: it was no longer needed. */
export const endedNotNeeded = (r: BatchItemResult): boolean =>
  r.success && r.effect?.applied === "none";

/**
 * A batch reject's count, per ROW like `summarizeBatch`: a row is rejected
 * when the pod's answer (`rejectedIds`) holds every member of it.
 */
export function rejectedRows(
  rows: readonly ReviewRow[],
  rejectedIds: readonly string[]
): number {
  const rejected = new Set(rejectedIds);
  return rows.filter((row) => {
    const ids = row.batchIds ?? [];
    return ids.length > 0 && ids.every((id) => rejected.has(id));
  }).length;
}

/**
 * A batch approve's outcome, per ROW: a row is approved when every member
 * landed; a failed member names its row's title and the pod's own reason. A
 * member the answer does not mention did not land: it is never counted as
 * approved. A row whose every member ended as no longer needed is counted
 * apart: nothing was approved and nothing failed.
 */
export function summarizeBatch(
  rows: ReadonlyArray<Pick<ReviewRow, "title" | "batchIds">>,
  results: readonly BatchItemResult[]
): {
  approved: number;
  notNeeded: number;
  failures: Array<{ title: string; error: string }>;
} {
  const byId = new Map(results.map((r) => [r.proposalId, r]));
  let approved = 0;
  let notNeeded = 0;
  const failures: Array<{ title: string; error: string }> = [];
  for (const row of rows) {
    const members: BatchItemResult[] = (row.batchIds ?? []).map(
      (id) => byId.get(id) ?? { proposalId: id, success: false }
    );
    const failed = members.find((r) => !r.success);
    if (failed) {
      failures.push({
        title: row.title,
        error: readableError(failed.error) ?? "It could not be approved.",
      });
    } else if (members.length > 0 && members.every(endedNotNeeded)) {
      notNeeded += 1;
    } else approved += 1;
  }
  return { approved, notNeeded, failures };
}

/**
 * Each id's revision as the list read it, for a batch approve
 * (`expectedRevisions`). An id whose revision was not read is left out, never
 * a made-up 0 (the pod then binds nothing for it).
 */
export function expectedRevisionsOf(
  proposalIds: readonly string[],
  facts: ReadonlyMap<string, Pick<ProposalFacts, "revision">>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of proposalIds) {
    const revision = facts.get(id)?.revision;
    if (revision !== undefined) out[id] = revision;
  }
  return out;
}
