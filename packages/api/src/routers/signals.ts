/**
 * Signals Router — ONE door for every attention lens.
 *
 * Mounted as `trpc.signals.*` (NOT to be confused with the pre-existing
 * `trpc.signal.*` router, which is the inbound bridge/webhook door — a
 * different object entirely).
 *
 * WHY THIS EXISTS. "What needs me?" used to be answered by independent reads
 * that counted different things: the decisions tray read pending proposals and
 * the bell read unread notifications, so approving one proposal produced a row
 * in BOTH and the two badges disagreed by construction. This router is the
 * single door every attention surface reads, so there is exactly ONE definition
 * of each attention class and exactly ONE number behind each badge.
 *
 * ── THE LENS PAGE (lens grammar, founder-approved 2026-10-04) ───────────────
 * A lens page is `lens(scope)`, scope ∈ pod | workspace | project | track |
 * session, and every row on it is one of five classes:
 *
 *   Blocking  (`needs-you`) — owed slots, pending decisions (a proposal an
 *             agent is paused on included), sessions awaiting your review,
 *             asking notifications.
 *   Proposed  (`proposed`)  — AI suggestions + agent drafts. Never needs-you.
 *   Happening (`happening`) — sessions an agent is working on right now, and
 *             rules running without a session (one row per rule).
 *   Produced  (`produced`)  — objects work produced (`outputs.landed`).
 *   Happened  (`history`)   — the `activity.list` ledger + data events.
 *
 * System health is none of them: it is ONE deduplicated status banner.
 * `list({ lens: "page" })` returns all five classes + the banner in ONE read;
 * each single lens returns one class through the SAME reader, so a section and
 * its own "Show all" page can never disagree.
 *
 * ── ONE DERIVATION AT EVERY SCOPE ───────────────────────────────────────────
 * Every half narrows by NESTED predicates — workspace, then project, then
 * track, then session — so pod ⊇ project ⊇ track ⊇ session holds by
 * construction (a session in a track carries the track's project). Proposals,
 * owed slots, review sessions, outputs and the ledger narrow in SQL; a
 * notification narrows through the container its subject resolves to
 * (`lens-containers.ts`) — derived, never a stored column — prefiltered in SQL
 * by the door (`notifCenter.list({ container })`) so a narrow scope's limit
 * is spent on its own rows.
 *
 * IT ADDS NO ACCESS LOGIC. It calls the existing doors (`proposals.groups`,
 * `notifCenter.list`, `events.read`) via `createCaller` — the established
 * in-process reuse pattern (`workspaces.ts`, `capture.ts`, `signal.ts`) — and
 * the existing services behind the other doors (`listOwedSlots`,
 * `listActivity`, `listLandedOutputs`, `loadSessionLiveness`), each with its
 * own floor (`userVisibleWhere` / `proposalUserFloor`, the owner floor, the
 * session read floor, `scopedDb`). A signal can never expose a row the caller
 * could not already read.
 *
 * ── FAILED IS NOT EMPTY ─────────────────────────────────────────────────────
 * A single lens THROWS when any half it reads fails (TanStack's `isError`). The
 * page names every failed half per class in `unreadable` and keeps the halves
 * that worked — a class with an unreadable half is a FLOOR, never "empty".
 *
 * The union/dedupe itself is pure and lives in
 * `../services/signals/needs-you-union.ts`, with its own unit tests.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure } from "../trpc.js";
import {
  db,
  and,
  desc,
  eq,
  inArray,
  or,
  focusSessions,
  getActingAgentUserId,
  getDelegatedTurnAgent,
  getRequestApiKeyId,
  getRequestGrant,
  getTurnCallerAgentUserId,
  getTurnChannelId,
  isProbeWriteContext,
  projects,
} from "@synap/database";
import {
  grantHoldsAction,
  lensPageReadableWhole,
  needsYouReadableWhole,
} from "../access/grant-door-fence.js";
import { readRuleRuns } from "../services/signals/read-rule-runs.js";
import { createLogger } from "@synap-core/core";
import {
  humanizeToken,
  normalizeObjectKind,
} from "@synap-core/types/vocabulary";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import type { ActivityRow } from "@synap-core/types/activity";
import type { LandedObjectRow } from "@synap-core/types/landed";
import {
  isSessionWorkingNow,
  SESSION_WORKING_WINDOW_MS,
} from "@synap-core/types/run-activity";
import {
  happenedItemOfEvent,
  LENS_CAPS,
  type LensPagePicks,
} from "@synap-core/types/lens";
import {
  NEEDS_YOU_INCLUDE,
  needsYouFoldOf,
  needsYouRows,
  REQUEST_CONTEXT_TIMELINE_MAX,
  type NeedsYouContextRead,
  type NeedsYouInclude,
} from "@synap-core/types/needs-you";
import {
  NEEDS_YOU_FOLDS,
  type NeedsYouFold,
  type NeedsYouFoldCounts,
} from "@synap-core/types/needs-you/rule";
import {
  leanSignal,
  NEEDS_YOU_DETAILS,
  NEEDS_YOU_FOLD_KEYS,
  OFFSET_NEEDS_FOLD,
  pageFold,
  type NeedsYouFoldKey,
  type NeedsYouPaging,
} from "../services/signals/needs-you-page.js";
import { requireUserId } from "../utils/user-scoped.js";
import { WHOLE_LIST_MAX } from "../utils/pages-by-id.js";
import { mapLimit } from "../utils/map-limit.js";
import { proposalsRouter, assertProposalWorkspaceRead } from "./proposals.js";
import { notifCenterRouter } from "./notif-center.js";
import { eventsRouter } from "./events.js";
import {
  unionNeedsYou,
  unionSuggestions,
  unionProposed,
  countNeedsYou,
  statusBanner,
  withProjectSource,
  sessionGroupKey,
  sessionSource,
  ageBucketOf,
  SIGNAL_KINDS,
  signalFromCluster,
  type NotificationContainer,
  type NotificationSignalInput,
  type OwedSlotSignalInput,
  type PermissionSessionSignalInput,
  type BrokenConnectionSignalInput,
  type GuidesOffSignalInput,
  type LandedNeedSignalInput,
  type PendingAppRequestSignalInput,
  type PendingKeyRequestSignalInput,
  type OpenAccessWidenSignalInput,
  type HeldAgentSignalInput,
  type PendingIssuerSignalInput,
  type Signal,
  type ConvertibleGoalsSignalInput,
  type SpaceInviteSignalInput,
  type StatusBanner,
} from "../services/signals/needs-you-union.js";
import {
  ACCESS_REQUEST_SCAN_LIMIT,
  listPendingAppRequests,
  listPendingKeyRequests,
  listPendingIssuers,
  listHeldAgents,
  podAdminCheck,
} from "../services/signals/access-requests.js";
import { listOpenAccessRequestRows } from "../services/access-requests/requests.js";
import { listGuidesOff } from "../services/capabilities/guides-left-off.js";
import { listBrokenConnections } from "../services/signals/broken-connections.js";
import { listLandedNeedsPerson } from "../services/signals/landed-needs.js";
import { listProposedDecisionsPerson } from "../services/signals/proposed-decisions.js";
import { listOpenSpaceInvites } from "../services/signals/space-invites.js";
import { listConvertibleGoals } from "../services/signals/convertible-goals.js";
import { listSessionsAwaitingReview } from "../services/projects/project-needs-you.js";
import { listSessionsWaitingOnYouToRun } from "../services/signals/permission-sessions.js";
import {
  openQuestionsOfSessions,
  type OpenSessionQuestion,
} from "../services/signals/open-question-sessions.js";
import {
  readSessionGoals,
  sessionIdOfSignal,
  stampGoals,
} from "../services/signals/signal-goals.js";
import {
  heroRefOf,
  readHeroMedia,
  stampHeroes,
} from "../services/signals/signal-heroes.js";
import {
  inContainerLens,
  resolveNotificationContainers,
  sessionsWithOwedSlot,
  type ContainerLens,
} from "../services/signals/lens-containers.js";
import { needsYouRole } from "../notifications/registry.js";
import { listDraftAskSlots } from "../services/focus-sessions/draft-asks.js";
import { readNeedsYouOwed } from "../services/signals/needs-you-owed.js";
import type { NeedsYouOwedCounts } from "../services/focus-sessions/owed-outputs.js";
import { resolveScope } from "../utils/scope-filter.js";
import { readClusterSessions } from "../services/signals/cluster-sessions.js";
import { rosterReadFor } from "../access/session-visibility.js";
import { AccessContext, scopedDb } from "../access/index.js";
import { listActivity } from "../services/activity/list-activity.js";
import {
  LANDED_OUTPUTS_MAX_LIMIT,
  listLandedOutputs,
} from "../services/outputs/landed-outputs.js";
import { deliverableCountsOf } from "../services/projects/project-path.js";
import { loadSessionLiveness } from "../services/runs/session-liveness.js";
import { sessionListConditions } from "../services/focus-sessions/session-list-conditions.js";
import {
  resolveThingsLens,
  type ThingsLens,
} from "../services/focus-sessions/session-subject.js";
import { sessionSubjectWhere } from "../services/focus-sessions/session-subject-where.js";
import type { ProposalCluster } from "../services/proposals/fingerprint.js";
import {
  listUnfinishedCaptures,
  type UnfinishedCapture,
} from "../services/intake/capture-room.js";
import { clusterFoldCounts } from "../services/proposals/proposal-needs-you.js";
import { sessionKindWhere } from "../services/focus-sessions/session-kind.js";
import { OPEN_SESSION_STATUSES } from "../services/focus-sessions/session-statuses.js";
import {
  readNextMovePicks,
  writeNextMoveSkip,
} from "../services/signals/next-moves.js";
import {
  attentionReadKey,
  attentionShare,
} from "../services/signals/attention-share.js";
import {
  sharedOpenPrRead,
  type OpenPrBlockingRead,
} from "../services/dev-loop/open-pr-blocking.js";

const logger = createLogger({ module: "signals" });

/** How many unread notifications are pulled before dedupe. A page, not a total —
 *  `truncated` reports when the cap was hit rather than hiding it. */
const NOTIFICATION_SCAN_LIMIT = 100;

/**
 * How many owed slots one read LISTS. A page, never the number: the owed
 * count is counted in SQL over every owed ask (`readNeedsYouOwed`, decision
 * a93a7086), and the page holds the headline's asks first.
 */
// A cap on the page, not the count: asks past it are still counted and are reported as `paging.unlisted` (counted minus listed, not reachable by `offset`), with `owedTruncated` set.
const OWED_SCAN_LIMIT = 500;

/** Most clusters any read pulls (the `proposals.groups` maximum). */
const CLUSTER_PAGE_LIMIT = 100;

/** Attention reads in flight at once in the per-scope fallback. */
const PER_SCOPE_CONCURRENCY = 4;

/** Open sessions the Happening read measures, most recently moved first. */
const HAPPENING_SCAN_LIMIT = 50;

/**
 * The workspace lens, translated for EVERY half of the union that resolves its
 * scope through `resolveScope` — today `notifCenter.list` and the owed reads.
 *
 * `proposals.groups` treats an ABSENT `workspaceId` as the full user floor,
 * while `resolveScope` falls back to the active-workspace HEADER when the field
 * is absent. Left alone, the halves of one union speak different lenses: one
 * narrows to whatever workspace the client last activated while the others stay
 * pod-wide, and the tray claims "nothing needs you" with work waiting one lens
 * over. An explicit empty array is `resolveScope`'s "widen to the floor" value
 * and suppresses the header default, so absent → `[]` makes every half agree.
 *
 * This has shipped broken twice. Any new half of this union whose door calls
 * `resolveScope` MUST come through here — it is not optional, and it is not
 * per-door.
 */
export function floorLens(
  workspaceId: string | null | undefined
): string | null | string[] {
  return workspaceId === undefined ? [] : workspaceId;
}

const SignalScope = {
  /** Same three-state as `proposals.groups`/`list`: string = that workspace,
   *  null = pod-wide only, undefined = the full user floor. */
  workspaceId: z.string().nullish(),
  /**
   * NARROWING lenses — "what needs me / what happened INSIDE this container".
   * They compose with `workspaceId` and with each other; each only ANDs.
   * `projectId` ⊇ `trackId` ⊇ `sessionId` (a track's sessions carry the
   * track's project).
   */
  sessionId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  trackId: z.string().uuid().optional(),
  /**
   * An automation's runs. Only the proposal half can follow it (through
   * `automation_step_runs`); every other half is suppressed under it rather
   * than returned unnarrowed.
   */
  automationId: z.string().uuid().optional(),
  /**
   * An INTENT lens: attention ON the things of this kind or role (an intent
   * surface's "Needs you" / "Working now", and its rail badge). It narrows
   * the halves that can follow a thing — decisions on one (or creating one,
   * or filed in a session on one: `proposalOnThingsWhere`), owed slots and
   * review of sessions on one, and those sessions working now
   * (`sessionSubjectWhere`). Notifications resolve to containers, never to
   * things, so their half is suppressed under it (never returned
   * unnarrowed); rule runs carry no thing, likewise. Read by `needs-you`,
   * `proposed`, `suggestions`, `happening` and `count`; the other lenses
   * refuse it (BAD_REQUEST) rather than answer unnarrowed. An unknown slug
   * is NOT_FOUND.
   */
  profileSlug: z.string().min(1).optional(),
};

type SignalScopeInput = z.infer<z.ZodObject<typeof SignalScope>>;

/** The object form of the caller context (never the lazy factory). */
export type SignalsCtx = Extract<
  Parameters<typeof proposalsRouter.createCaller>[0],
  { userId?: unknown }
>;

/** The container lens (session ⊂ track ⊂ project), or undefined at the floor. */
function containerLensOf(input: SignalScopeInput): ContainerLens | undefined {
  if (!input.sessionId && !input.trackId && !input.projectId) return undefined;
  return {
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.trackId ? { trackId: input.trackId } : {}),
    ...(input.projectId ? { projectId: input.projectId } : {}),
  };
}

/** A half that can only follow an automation through the proposal ledger. */
function followsScope(input: SignalScopeInput): boolean {
  return !input.automationId;
}

/** Notifications follow neither an automation nor a thing (they resolve to containers). */
function notificationsFollow(input: SignalScopeInput): boolean {
  return followsScope(input) && !input.profileSlug;
}

/** The intent lens resolved once per read, or undefined without one. */
async function thingsLensOf(
  input: SignalScopeInput
): Promise<ThingsLens | undefined> {
  return input.profileSlug
    ? await resolveThingsLens(input.profileSlug)
    : undefined;
}

/** Lenses that cannot follow a thing refuse the intent lens, never answer unnarrowed. */
function assertNoThingsLens(input: SignalScopeInput, lens: string): void {
  if (input.profileSlug) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `profileSlug narrows needs-you, proposed, suggestions, happening and count — not "${lens}".`,
    });
  }
}

// ── Settled sub-reads ───────────────────────────────────────────────────────

/** A sub-read's name — what `unreadable` reports. */
export type SignalSubRead =
  | "proposals"
  | "notifications"
  | "owed"
  | "drafts"
  | "review"
  | "permission"
  | "captures"
  | "issuers"
  | "app-requests"
  | "key-requests"
  | "broken-connections"
  | "landed-needs"
  | "invites"
  | "convertible-goals"
  | "liveness"
  | "outputs"
  | "activity"
  | "events";

/** The halves `readAttention` reads; the other sub-reads are the page's. */
export type AttentionHalf = Exclude<
  SignalSubRead,
  "liveness" | "outputs" | "activity" | "events"
>;

const NO_HALF_WITHHELD: ReadonlySet<AttentionHalf> = new Set();

interface Settled<T> {
  value: T;
  failed: { source: SignalSubRead; error: unknown } | null;
}

/** Run one sub-read; a throw becomes `failed` + the empty value, NAMED. */
async function settle<T>(
  source: SignalSubRead,
  empty: T,
  read: () => Promise<T>
): Promise<Settled<T>> {
  try {
    return { value: await read(), failed: null };
  } catch (error) {
    logger.warn({ err: error, source }, "signals sub-read failed");
    return { value: empty, failed: { source, error } };
  }
}

function failuresOf(
  ...settled: Array<Settled<unknown>>
): Array<{ source: SignalSubRead; error: unknown }> {
  return settled.flatMap((s) => (s.failed ? [s.failed] : []));
}

/** A single lens throws the first failure — a failed read is never empty. */
function throwIfFailed(
  failures: ReadonlyArray<{ source: SignalSubRead; error: unknown }>
): void {
  if (failures[0]) throw failures[0].error;
}

/**
 * The attention halves' rows as READ here: the union's DB-free inputs plus
 * the space each row lives in — the column `narrowAttention` filters by. A
 * projection that stopped carrying it fails the build, never narrows a scope
 * to 0 behind a cast.
 */
type AttentionNotification = NotificationSignalInput & {
  workspaceId: string | null;
};
type AttentionOwed = OwedSlotSignalInput & { workspaceId: string | null };

/** The owed half: its page, and its number counted in SQL. */
type OwedRead = {
  slots: AttentionOwed[];
  /** null = not read here (a lens it cannot follow), never "zero owed". */
  counts: NeedsYouOwedCounts | null;
};
const NO_OWED: OwedRead = { slots: [], counts: null };

/**
 * The pod's unread HEALTH rows — the status banner's own read. Every
 * status-role type is `system` (pinned in the tests), so the `system` category
 * at the floor lens is the whole banner population. Read by `readAttention`
 * whenever the banner cannot reuse the floor notification read, and by
 * `signals.status` (the banner-only read) — one read, never two copies.
 */
async function readHealthRows(
  ctx: SignalsCtx,
  input: SignalScopeInput
): Promise<AttentionNotification[]> {
  return (
    await notifCenterRouter.createCaller(ctx).list({
      workspaceId: floorLens(input.workspaceId),
      status: "unread",
      category: "system",
      limit: NOTIFICATION_SCAN_LIMIT,
    })
  ).notifications satisfies AttentionNotification[];
}

/**
 * The status banner ALONE (`signals.status`): the page's `status` /
 * `statusUnreadable` without the page's other halves. A failed read is
 * `statusUnreadable: true` with `status: null` — never a calm "no issue".
 */
async function readStatusBanner(ctx: SignalsCtx, input: SignalScopeInput) {
  try {
    return {
      status: statusBanner(await readHealthRows(ctx, input)),
      statusUnreadable: false,
    };
  } catch (err) {
    logger.warn({ err }, "status banner read failed — unreadable");
    return { status: null, statusUnreadable: true };
  }
}

// ── Blocking + Proposed + status: one read ──────────────────────────────────

/**
 * The request-store facts the read floors below read beside ctx: the key's
 * grant (every floor), the acting agent (the proposal and repository doors),
 * the calling key, probe (listings leave probe rows out) and the identity of
 * an IS turn (`grant-read` reads channels by its turn). Part of the
 * needs-you key (`attentionReadKey`). Every getter of the request store is
 * classified, here or as no read input, by the tripwire
 * `__tripwires__/needs-you-key-request-facts.test.ts`.
 */
function requestReadFacts(): Record<string, unknown> {
  return {
    grant: getRequestGrant(),
    actingAgentUserId: getActingAgentUserId(),
    apiKeyId: getRequestApiKeyId(),
    probe: isProbeWriteContext(),
    delegatedTurnAgent: getDelegatedTurnAgent(),
    turnCallerAgentUserId: getTurnCallerAgentUserId(),
    turnChannelId: getTurnChannelId(),
  };
}

/** The read's whole scope: every `SignalScope` field, derived from it. */
function scopeKeyOf(input: SignalScopeInput): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(SignalScope).map((k) => [k, input[k as keyof SignalScopeInput]])
  );
}

/**
 * Everything the needs-you union, the Proposed lane, the status banner and
 * `count` read — ONE function, so the list, the badge and the page answer over
 * the same population by construction. Shared between identical calls in
 * flight and kept 5 s when complete (`attention-share.ts`, measured 22 Dec
 * 2026: ~29% of the pod's DB time was this read recomputed from scratch); an
 * answer with any failed half is never kept.
 */
async function readAttention(
  ctx: SignalsCtx,
  input: SignalScopeInput,
  clusterLimit: number,
  withheld: ReadonlySet<AttentionHalf> = NO_HALF_WITHHELD
): Promise<Attention> {
  return attentionShare.read(
    // A read that must see its own run's writes is never shared.
    ctx.freshAttention
      ? null
      : attentionReadKey({
          ctx,
          request: requestReadFacts(),
          scope: scopeKeyOf(input),
          clusterLimit,
          withheld,
        }),
    () => computeAttention(ctx, input, clusterLimit, withheld),
    (a) =>
      a.failures.blocking.length === 0 &&
      a.failures.proposed.length === 0 &&
      a.failures.status.length === 0
  );
}

/** The needs-you read itself, unshared: `readAttention` is its one door. */
async function computeAttention(
  ctx: SignalsCtx,
  input: SignalScopeInput,
  clusterLimit: number,
  /**
   * Halves NOT read (a key the needs-you door narrows, `needsYouWithheld`):
   * each answers its empty value, never a failure, and the caller names it
   * `withheld`. Empty = every half, as before.
   */
  withheld: ReadonlySet<AttentionHalf> = NO_HALF_WITHHELD
) {
  /** `settle` for one half, which a withheld half never runs. */
  const half = <T>(name: AttentionHalf, empty: T, read: () => Promise<T>) =>
    settle(name, empty, withheld.has(name) ? async () => empty : read);
  const userId = requireUserId(ctx.userId);
  const reader = { userId, roster: rosterReadFor(ctx) };
  // ONE open-PR read for the whole needs-you read: the owed half and the
  // decisions half each register as a consumer when they start (a withheld
  // or unread half never does), and the read runs once both asked or ended,
  // over every session they asked; the clusters' order below reuses it.
  const openPr = sharedOpenPrRead(reader);
  const withOpenPr =
    <T>(run: (read: OpenPrBlockingRead) => Promise<T>) =>
    async (): Promise<T> => {
      const consumer = openPr.consumer();
      try {
        return await run(consumer.read);
      } finally {
        consumer.leave();
      }
    };
  // The stored list's read has no page: each list below in full.
  const whole = ctx.wholeList === true;
  const owedLimit = whole ? Number.MAX_SAFE_INTEGER : OWED_SCAN_LIMIT;
  const notificationLimit = whole ? WHOLE_LIST_MAX : NOTIFICATION_SCAN_LIMIT;
  const follows = followsScope(input);
  const notifsFollow = notificationsFollow(input);
  const container = containerLensOf(input);
  // Resolved BEFORE the settled halves: an unknown slug is a vocabulary
  // error for the whole read, never one quietly-empty half.
  const things = await thingsLensOf(input);
  const owedScope = {
    userId,
    scope: resolveScope(ctx, {
      workspaceId: floorLens(input.workspaceId),
      ...(input.projectId ? { projectId: input.projectId } : {}),
    }),
    limit: owedLimit,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.trackId ? { trackId: input.trackId } : {}),
    ...(things ? { subject: things.subject } : {}),
  };

  // Unfinished captures are the person's own and live in no space or project:
  // they are read on the full floor (Home) only, never under a lens.
  const readsCaptures =
    follows && !container && !things && input.workspaceId === undefined;
  // Access requests (a pending issuer, an app's origin; the person's own key
  // requests are read the same way, for them alone) are the POD's, decided
  // by a pod admin, and live in no space or project: the same floor-only rule
  // as captures (so off under every lens, the intent lens included). Not an
  // admin ⇒ empty (not theirs to see), never unreadable.
  const readsAccess = readsCaptures;
  // Open invites to other spaces are the person's own and live in no space
  // they are in yet: the same floor-only rule (Home, the whole Inbox).
  const readsInvites = readsCaptures;
  // The "Make them goals" card (D-3) is the pod's ONE card, never a space's
  // or a project's: the same floor-only rule.
  const readsConvertible = readsCaptures;
  const isAdmin = podAdminCheck(userId);
  const [
    groups,
    notifs,
    health,
    owed,
    drafts,
    review,
    permission,
    captures,
    issuers,
    appRequests,
    keyRequestRows,
    brokenConnections,
    landedNeeds,
    spaceInvites,
    convertibleGoals,
  ] = await Promise.all([
    half(
      "proposals",
      {
        groups: [],
        distinct: 0,
        reviewLater: 0,
        folds: { working: 0, reviewLater: 0, changesToReview: 0 },
        scanTruncated: false,
        scanned: 0,
      },
      withOpenPr((openPrRead) =>
        proposalsRouter.createCaller({ ...ctx, openPrRead }).groups({
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          projectId: input.projectId,
          trackId: input.trackId,
          automationId: input.automationId,
          profileSlug: input.profileSlug,
          status: "pending",
          limit: clusterLimit,
          excludeDraftSessions: true,
          splitBySession: true,
          // THE needs-you rule over proposals (decision E6).
          classifyNeedsYou: true,
        })
      )
    ),
    // Under a container lens the door narrows IN SQL, before its limit
    // (`container`); the resolved containers below stay the authority.
    notifsFollow
      ? half(
          "notifications",
          [] as AttentionNotification[],
          async () =>
            (
              await notifCenterRouter.createCaller(ctx).list({
                workspaceId: floorLens(input.workspaceId),
                status: "unread",
                unanswered: true,
                limit: NOTIFICATION_SCAN_LIMIT,
                ...(container ? { container } : {}),
              })
            ).notifications satisfies AttentionNotification[]
        )
      : half("notifications", [] as AttentionNotification[], async () => []),
    // System HEALTH is the pod's, never a container's: under a container lens
    // the banner reads its own rows (every status-role type is `system`,
    // pinned in the tests); at the floor it reads the floor read above.
    // Under the intent lens the notification half is suppressed, so the
    // banner reads its own rows too.
    container || (follows && !notifsFollow)
      ? half("notifications", [] as AttentionNotification[], () =>
          readHealthRows(ctx, input)
        )
      : null,
    // The owed read under the SAME lens and owner floor `focusSessions.owed`
    // applies (`listOwedSlots`), plus the session/track lenses that door does
    // not expose. On an undecided draft only its ASKS count (founder decision
    // 2026-10-22, `listNeedsYouOwed`); the draft itself is Proposed, below.
    // Its number is counted in SQL over every owed ask, its page holds the
    // headline first (`readNeedsYouOwed`, decision a93a7086).
    follows
      ? half(
          "owed",
          NO_OWED,
          withOpenPr(
            async (openPrRead): Promise<OwedRead> =>
              await readNeedsYouOwed({ ...owedScope, openPrRead })
          )
        )
      : half("owed", NO_OWED, async () => NO_OWED),
    // The DRAFT half — owed slots on undecided agent drafts, folded into one
    // `draft-asks` row per draft: the draft to accept or reject. PROPOSED,
    // never needs-you; its asks are counted once, in the owed half above.
    half(
      "drafts",
      {
        slots: [] as OwedSlotSignalInput[],
        starterNames: new Map<string, string>(),
      },
      async () =>
        follows
          ? await listDraftAskSlots(owedScope)
          : { slots: [], starterNames: new Map<string, string>() }
    ),
    // The REVIEW half — at every scope, the pod included.
    half("review", { sessions: [], truncated: false }, async () =>
      follows
        ? await listSessionsAwaitingReview({
            userId,
            workspaceId: input.workspaceId,
            projectId: input.projectId,
            trackId: input.trackId,
            sessionId: input.sessionId,
            ...(things ? { subject: things.subject } : {}),
            whole,
          })
        : { sessions: [], truncated: false }
    ),
    // The PERMISSION half (decision D-R1): a session whose live runner waits
    // on the person's permission dialog — one row per session, same lenses.
    // Beside it, a session handed to an agent NOBODY RUNS (0497): the person
    // starts it; and one whose dependency was dropped, its PR closed without
    // merging (c556973e): the person re-plans. One row per session: a
    // terminal wait outranks both.
    half(
      "permission",
      { sessions: [] as PermissionSessionSignalInput[], truncated: false },
      async () =>
        follows
          ? await listSessionsWaitingOnYouToRun({
              userId,
              workspaceId: input.workspaceId,
              projectId: input.projectId,
              trackId: input.trackId,
              sessionId: input.sessionId,
              ...(things ? { subject: things.subject } : {}),
            })
          : { sessions: [], truncated: false }
    ),
    half(
      "captures",
      { captures: [] as UnfinishedCapture[], truncated: false },
      async () =>
        readsCaptures
          ? await listUnfinishedCaptures({ userId })
          : { captures: [], truncated: false }
    ),
    half(
      "issuers",
      { rows: [] as PendingIssuerSignalInput[], truncated: false },
      async () =>
        readsAccess
          ? await listPendingIssuers({ isAdmin })
          : { rows: [], truncated: false }
    ),
    half(
      "app-requests",
      { rows: [] as PendingAppRequestSignalInput[], truncated: false },
      async () =>
        readsAccess
          ? await listPendingAppRequests({ isAdmin })
          : { rows: [], truncated: false }
    ),
    // The person's own key requests, (Access P3) the open requests to
    // widen an existing key they decide: their own keys, every key for a pod
    // admin, and (one limit per AI, founder decision 5) the AIs held on their
    // old limit, whose key grant a person must set. One half: all are asks
    // about a key.
    half(
      "key-requests",
      {
        rows: [] as PendingKeyRequestSignalInput[],
        widen: [] as OpenAccessWidenSignalInput[],
        held: [] as HeldAgentSignalInput[],
        truncated: false,
      },
      async () => {
        if (!readsAccess)
          return { rows: [], widen: [], held: [], truncated: false };
        const [keys, widen, held] = await Promise.all([
          listPendingKeyRequests({ personUserId: userId }),
          listOpenAccessRequestRows({
            viewerId: userId,
            isAdmin,
            limit: ACCESS_REQUEST_SCAN_LIMIT + 1,
          }),
          listHeldAgents({ viewerId: userId, isAdmin }),
        ]);
        return {
          rows: keys.rows,
          widen: widen.slice(0, ACCESS_REQUEST_SCAN_LIMIT),
          held: held.rows,
          truncated:
            keys.truncated ||
            held.truncated ||
            widen.length > ACCESS_REQUEST_SCAN_LIMIT,
        };
      }
    ),
    // The person's own tools that need a sign-in again: the pod's connection
    // health (`secrets.connection_state`), read for its owner on the same
    // floor-only rule as the other access asks.
    half(
      "broken-connections",
      { rows: [] as BrokenConnectionSignalInput[], truncated: false },
      async () =>
        readsAccess
          ? await listBrokenConnections({ userId })
          : { rows: [], truncated: false }
    ),
    // What the person's recent approvals landed that only they can take on
    // (turn it on, enable what it uses), and their agents' decisions still
    // proposed, which only they accept or reject (derived from its status,
    // no stored card: plan aad5dabc S5): the same floor-only rule.
    half(
      "landed-needs",
      {
        rows: [] as LandedNeedSignalInput[],
        guides: [] as GuidesOffSignalInput[],
        truncated: false,
      },
      async () => {
        if (!readsAccess) return { rows: [], guides: [], truncated: false };
        const [landed, decisions, guides] = await Promise.all([
          listLandedNeedsPerson(reader),
          listProposedDecisionsPerson({ userId }),
          // Guides an install left off, for whom their switch works.
          listGuidesOff({ userId }),
        ]);
        return {
          rows: [...landed.rows, ...decisions.rows],
          guides,
          truncated: landed.truncated || decisions.truncated,
        };
      }
    ),
    half(
      "invites",
      { rows: [] as SpaceInviteSignalInput[], truncated: false },
      async () =>
        readsInvites
          ? await listOpenSpaceInvites({ userId })
          : { rows: [], truncated: false }
    ),
    half(
      "convertible-goals",
      {
        rows: [],
        truncated: false,
        newestAt: null,
      } as ConvertibleGoalsSignalInput,
      async (): Promise<ConvertibleGoalsSignalInput> =>
        readsConvertible
          ? await listConvertibleGoals({ access: AccessContext.from(ctx) })
          : { rows: [], truncated: false, newestAt: null }
    ),
  ]);

  const allNotifications = notifs.value;
  // Containers, cluster session names — through the session READ floor —
  // and the clusters' open-PR fact: each needs only the halves above.
  // Sessions that hold an open PR: a cluster filed in one blocks it (owed
  // slots carry the fact from the same read). Answered by the one read above
  // (the clusters' sessions are the classified rows'). Unmeasured stays
  // `undefined`, and a failed read is a named failure, never "no open PR".
  const [containers, clusterSessions, openPrSessions] = await Promise.all([
    settle("notifications", new Map<string, NotificationContainer>(), () =>
      resolveNotificationContainers(allNotifications, reader)
    ),
    settle("proposals", new Map(), () =>
      readClusterSessions(groups.value.groups, reader)
    ),
    settle("proposals", new Set<string>(), () =>
      openPr.read(
        groups.value.groups.flatMap((g) => (g.sessionId ? [g.sessionId] : []))
      )
    ),
  ]);
  const notifications = allNotifications.filter((r) =>
    inContainerLens(containers.value.get(r.id), container ?? {})
  );

  // The live state of the session-pointer rows (registry `needsYou`).
  const pointerIds = notifications.flatMap((r) =>
    needsYouRole(r.type) === "session-pointer" && r.sourceId ? [r.sourceId] : []
  );
  const [openQuestions, owedPointers] = await Promise.all([
    settle("notifications", new Map<string, OpenSessionQuestion>(), () =>
      openQuestionsOfSessions(pointerIds)
    ),
    settle("notifications", new Set<string>(), () =>
      sessionsWithOwedSlot(userId, pointerIds)
    ),
  ]);

  const draftAsks = drafts.value as {
    slots: OwedSlotSignalInput[];
    starterNames: Map<string, string>;
  };
  return {
    groups: groups.value,
    clusterSessions: clusterSessions.value,
    allNotifications,
    statusNotifications: health ? health.value : allNotifications,
    notifications,
    containers: containers.value,
    notificationsTruncated: allNotifications.length >= notificationLimit,
    owed: owed.value.slots,
    owedTruncated: owed.value.slots.length >= owedLimit,
    // THE owed number, counted in SQL (null when the half was not read).
    owedCounts: owed.value.counts,
    draftAsks,
    draftAsksTruncated: draftAsks.slots.length >= owedLimit,
    review: review.value,
    permission: permission.value,
    captures: captures.value,
    accessRequests: {
      issuers: issuers.value.rows,
      applications: appRequests.value.rows,
      keys: keyRequestRows.value.rows,
      widen: keyRequestRows.value.widen,
      connections: brokenConnections.value.rows,
      landed: landedNeeds.value.rows,
      guides: landedNeeds.value.guides,
      held: keyRequestRows.value.held,
    },
    accessRequestsTruncated:
      issuers.value.truncated ||
      appRequests.value.truncated ||
      keyRequestRows.value.truncated ||
      brokenConnections.value.truncated ||
      landedNeeds.value.truncated,
    spaceInvites: spaceInvites.value.rows,
    spaceInvitesTruncated: spaceInvites.value.truncated,
    convertibleGoals: convertibleGoals.value,
    // An unmeasured open-question read stays `undefined` (= unmeasured).
    openQuestionSessionIds: openQuestions.failed
      ? undefined
      : new Set(openQuestions.value.keys()),
    // What each open question asks: a pointer row says it (plan 25a50ba4 L2).
    openQuestions: openQuestions.value,
    measuredOwedSessionIds: owedPointers.value,
    openPrSessionIds: openPrSessions.failed ? undefined : openPrSessions.value,
    failures: {
      // What each class read. Blocking: every half but drafts.
      blocking: failuresOf(
        groups,
        notifs,
        owed,
        review,
        permission,
        captures,
        issuers,
        appRequests,
        keyRequestRows,
        brokenConnections,
        landedNeeds,
        spaceInvites,
        convertibleGoals,
        containers,
        clusterSessions,
        openQuestions,
        owedPointers,
        openPrSessions
      ),
      proposed: failuresOf(drafts, notifs, containers),
      status: failuresOf(health ?? notifs),
    },
  };
}

type Attention = Awaited<ReturnType<typeof computeAttention>>;

function blockingSignals(a: Attention): Signal[] {
  return unionNeedsYou({
    clusters: a.groups.groups,
    clusterSessions: a.clusterSessions,
    notifications: a.notifications,
    notificationContainers: a.containers,
    owedSlots: a.owed,
    openQuestionSessionIds: a.openQuestionSessionIds,
    openQuestions: a.openQuestions,
    measuredOwedSessionIds: a.measuredOwedSessionIds,
    openPrSessionIds: a.openPrSessionIds,
    draftAsks: a.draftAsks,
    reviewSessions: a.review.sessions,
    permissionSessions: a.permission.sessions,
    unfinishedCaptures: a.captures.captures,
    accessRequests: a.accessRequests,
    spaceInvites: a.spaceInvites,
    convertibleGoals: a.convertibleGoals,
  });
}

/**
 * The rows with the goal each one's session serves and the picture each ask
 * shows (plan 25a50ba4 L2), read ONCE for the rows given (a page, never the
 * scan): bounded `IN (...)` reads, run together. A failed read throws like
 * any other half of the needs-you read.
 */
async function withGoals(signals: Signal[]): Promise<Signal[]> {
  const ids = signals.flatMap((s) => {
    const id = sessionIdOfSignal(s);
    return id ? [id] : [];
  });
  const heroes = signals.flatMap((s) => {
    const ref = heroRefOf(s);
    return ref ? [ref] : [];
  });
  if (ids.length === 0 && heroes.length === 0) return signals;
  // The goal and the picture: independent reads, together.
  const [goals, media] = await Promise.all([
    ids.length ? readSessionGoals(ids) : new Map(),
    heroes.length ? readHeroMedia(heroes) : new Map(),
  ]);
  return stampHeroes(stampGoals(signals, goals), media);
}

function proposedSignals(a: Attention): Signal[] {
  return unionProposed({
    draftAsks: a.draftAsks,
    notifications: a.notifications,
    notificationContainers: a.containers,
  });
}

function countOf(a: Attention) {
  return countNeedsYou({
    distinctClusters: a.groups.distinct,
    reviewLaterClusters: a.groups.reviewLater,
    clusterFolds: a.groups.folds,
    clustersTruncated: a.groups.scanTruncated,
    clusters: a.groups.groups,
    clusterSessions: a.clusterSessions,
    notifications: a.notifications,
    notificationContainers: a.containers,
    openQuestionSessionIds: a.openQuestionSessionIds,
    measuredOwedSessionIds: a.measuredOwedSessionIds,
    notificationsTruncated: a.notificationsTruncated,
    owedSlots: a.owed,
    owedTruncated: a.owedTruncated,
    owedCounts: a.owedCounts ?? undefined,
    // Counted as ROWS — the very rows `list` emits as `session-review`.
    reviewSessions: a.review.sessions.length,
    reviewTruncated: a.review.truncated,
    permissionSessions: a.permission.sessions,
    permissionTruncated: a.permission.truncated,
    draftAsks: a.draftAsks,
    draftAsksTruncated: a.draftAsksTruncated,
    unfinishedCaptures: a.captures.captures,
    reviewSessionIds: a.review.sessions.map((r) => r.id),
    capturesTruncated: a.captures.truncated,
    accessRequests: a.accessRequests,
    accessRequestsTruncated: a.accessRequestsTruncated,
    spaceInvites: a.spaceInvites,
    spaceInvitesTruncated: a.spaceInvitesTruncated,
    convertibleGoals: a.convertibleGoals,
  });
}

/**
 * Project names for the provenance door of rows whose OBJECT is a session —
 * through the project visibility predicate, so a project the viewer cannot
 * see is never named (its row simply carries no source).
 */
async function readProjectNames(
  ctx: SignalsCtx,
  ids: ReadonlyArray<string | null | undefined>
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(
      and(
        inArray(projects.id, unique),
        scopedDb(AccessContext.from(ctx)).predicate(projects)
      )
    );
  return new Map(rows.map((r) => [r.id, r.name]));
}

// ── Happening ───────────────────────────────────────────────────────────────

/**
 * Sessions an agent is working on RIGHT NOW — the one rule
 * (`isSessionWorkingNow`, founder decision D1: an IS turn in flight, or any
 * session activity in the last five minutes) over the one batched liveness
 * read (`loadSessionLiveness`, the same facts `focusSessions.list` rows and
 * the session page carry). Candidates are the scope's OPEN sessions an agent
 * can be AT: work AND every run (a playbook run an agent drives — the dev
 * session a coding agent writes into — is untracked `kind: 'run'`, and the
 * work + tracked-runs population hid exactly that live work, dogfood
 * 2026-10-05). Receipts stay out: an agent-write container is not a unit of
 * work, its writes land in Happened. Drafts excluded, session read floor,
 * most recently moved first, capped — past the cap the class is a floor
 * (`truncated`).
 *
 * SESSION-KIND-LENS-EXEMPT: returns `live-session` SIGNAL rows (id, title, goal, project + liveness), never a session row; the population is sessionListConditions (kind + triage lens applied in SQL).
 */
async function readHappening(ctx: SignalsCtx, input: SignalScopeInput) {
  if (!followsScope(input)) return { signals: [], truncated: false };
  const userId = requireUserId(ctx.userId);
  const reader = { userId, roster: rosterReadFor(ctx) };
  const things = await thingsLensOf(input);
  const conditions = sessionListConditions({
    userId,
    scope: { workspaceLens: input.workspaceId, projectLens: input.projectId },
    status: "all",
    lens: "default",
    kind: "all",
    roster: reader.roster,
    ...(input.trackId ? { trackId: input.trackId } : {}),
    ...(things ? { subject: things.subject } : {}),
  });
  conditions.push(or(sessionKindWhere("work"), sessionKindWhere("run"))!);
  if (input.sessionId) conditions.push(eq(focusSessions.id, input.sessionId));
  const rows = await db
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      channelId: focusSessions.channelId,
      expectedOutputs: focusSessions.expectedOutputs,
      startedAt: focusSessions.startedAt,
      updatedAt: focusSessions.updatedAt,
      projectId: focusSessions.projectId,
    })
    .from(focusSessions)
    .where(
      and(
        ...conditions,
        inArray(focusSessions.status, [...OPEN_SESSION_STATUSES])
      )
    )
    .orderBy(desc(focusSessions.updatedAt), desc(focusSessions.id))
    .limit(HAPPENING_SCAN_LIMIT + 1);
  const truncated = rows.length > HAPPENING_SCAN_LIMIT;
  const candidates = rows.slice(0, HAPPENING_SCAN_LIMIT);
  const now = new Date();
  // Happening only asks "working NOW": measure activity inside the window
  // (index-backed range scans), never each session's whole history.
  // The rules whose runs opened no session (the second Happening population)
  // depend on no session row: read beside the liveness.
  const [live, rules] = await Promise.all([
    loadSessionLiveness(reader, candidates, {
      since: new Date(now.getTime() - SESSION_WORKING_WINDOW_MS),
    }),
    readScopedRuleRuns(ctx, input, now),
  ]);
  if (candidates.some((c) => live.get(c.id) === null)) {
    // `null` = the liveness read FAILED — never a quiet session.
    throw new Error("session liveness read failed");
  }
  const working = candidates.filter((c) =>
    isSessionWorkingNow(live.get(c.id), now.getTime())
  );
  const names = await readProjectNames(
    ctx,
    working.map((c) => c.projectId)
  );
  const signals: Signal[] = working.map((c) => {
    const facts = live.get(c.id)!;
    const at = facts.lastAt ?? facts.since ?? c.updatedAt;
    const occurredAt = at instanceof Date ? at : new Date(at);
    const title = resolveSessionTitle(c);
    const deliverables = deliverableCountsOf(c.expectedOutputs, "owner");
    return withProjectSource(
      {
        id: `live:${c.id}`,
        kind: "live-session",
        title,
        count: 1,
        occurredAt,
        target: { kind: "session", id: c.id },
        category: "ai",
        ...(c.goal ? { sessionGoal: c.goal } : {}),
        ...(title ? { sessionTitle: title } : {}),
        ...(c.projectId ? { sessionProjectId: c.projectId } : {}),
        live: facts,
        ...(deliverables.status === "ok" && deliverables.total > 0
          ? {
              progress: {
                done: deliverables.done,
                total: deliverables.total,
              },
            }
          : {}),
        groupKey: sessionGroupKey(c.id),
        ageBucket: ageBucketOf(occurredAt, now),
        repeatCount: 1,
      },
      names
    );
  });
  signals.push(...rules.signals);
  signals.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  return { signals, truncated: truncated || rules.truncated };
}

/**
 * Rule runs (`readRuleRuns`) at pod/workspace scope only — a run carries no
 * project, track or session column, so under those it is not guessed into the
 * container (the same rule the Happened data events follow).
 */
function readScopedRuleRuns(
  ctx: SignalsCtx,
  input: SignalScopeInput,
  now: Date
): Promise<{ signals: Signal[]; truncated: boolean }> {
  if (
    input.projectId ||
    input.trackId ||
    input.sessionId ||
    input.profileSlug
  ) {
    return Promise.resolve({ signals: [], truncated: false });
  }
  return readRuleRuns(AccessContext.from(ctx), input.workspaceId, now);
}

// ── Produced ────────────────────────────────────────────────────────────────

function signalFromLanded(row: LandedObjectRow, now: Date): Signal {
  const occurredAt = new Date(row.createdAt);
  return {
    id: `output:${row.id}`,
    kind: "output",
    title: row.title,
    count: 1,
    occurredAt,
    target: { kind: row.ref.kind, id: row.ref.id },
    category: "data",
    sessionTitle: row.session.title,
    ...sessionSource(row.session.id, row.session.title),
    landed: row,
    groupKey: null,
    ageBucket: ageBucketOf(occurredAt, now),
    repeatCount: 1,
  };
}

/**
 * What the scope's work PRODUCED — `outputs.landed` (`listLandedOutputs`, the
 * same scan, provenance and floors as Data › Landed), narrowed by the lens.
 * Pending creations are not produced (they are Blocking decisions). One page
 * at the door's maximum: past it, or past the door's session scan, the class
 * is a floor.
 */
async function readProduced(ctx: SignalsCtx, input: SignalScopeInput) {
  if (!followsScope(input)) return { signals: [], truncated: false };
  const page = await listLandedOutputs({
    access: AccessContext.from(ctx),
    workspaceLens: input.workspaceId,
    projectId: input.projectId,
    trackId: input.trackId,
    sessionId: input.sessionId,
    limit: LANDED_OUTPUTS_MAX_LIMIT,
  });
  // `null` = the project is not visible to the caller: not an empty answer.
  if (!page) throw new Error("project not found");
  const now = new Date();
  return {
    signals: page.items.map((r) => signalFromLanded(r, now)),
    truncated: page.truncated || page.nextCursor !== null,
  };
}

// ── Happened ────────────────────────────────────────────────────────────────

function signalFromActivity(row: ActivityRow, now: Date): Signal {
  const occurredAt = new Date(row.occurredAt);
  const source = row.session
    ? sessionSource(row.session.id, row.session.title)
    : row.project?.name
      ? {
          source: {
            kind: "project" as const,
            id: row.project.id,
            label: row.project.name,
          },
        }
      : {};
  return {
    id: `activity:${row.id}`,
    kind: "activity",
    title: row.title,
    count: 1,
    occurredAt,
    target: { kind: row.object.kind, id: row.object.id },
    category:
      row.source === "proposal" || row.source === "decision"
        ? "governance"
        : "ai",
    ...source,
    activity: row,
    groupKey: null,
    ageBucket: ageBucketOf(occurredAt, now),
    repeatCount: 1,
  };
}

/**
 * The event as a DATA line (`Signal.event`), through THE door
 * `happenedItemOfEvent` (`@synap-core/types/lens`): a record change, or a
 * connection lifecycle event carrying its own `line` ("Revoked API key",
 * "Synced Gmail · 42 new"). Null for anything else (a governance phase, an
 * in-flight tick, an unknown family) — never drawn as a raw token.
 *
 * A lifecycle line's door is the door's own (an app opens by its public id,
 * a message by its channel); a record change keeps the event's subject.
 */
export function dataEventOf(e: {
  id: string;
  timestamp: Date | string;
  type: string;
  subjectType: string | null;
  subjectId: string | null;
  source?: string | null;
  data?: unknown;
}): {
  event: NonNullable<Signal["event"]>;
  title: string;
  target: Signal["target"];
} | null {
  const item = happenedItemOfEvent(e);
  if (!item || item.kind !== "data") return null;
  const { action, objectKind, origin, line, door } = item.event;
  return {
    event: { action, objectKind, origin, ...(line ? { line } : {}) },
    // `humanizeToken` is the vocabulary SSOT's fallback for a raw token — an
    // event type is in no label table and must never leak verbatim.
    title: line?.text ?? humanizeToken(e.type),
    target: line
      ? door && { kind: door.kind, id: door.id }
      : e.subjectType && e.subjectId
        ? { kind: e.subjectType, id: e.subjectId }
        : null,
  };
}

/**
 * What CHANGED — the `activity.list` ledger (governed acts, decisions, runs,
 * session lifecycles; `listActivity`, its own floors) merged with the data
 * `events` stream. Events carry a workspace and a session and nothing else,
 * so they join only where they narrow faithfully: pod, workspace, session,
 * and a project through what is filed in it (its records and its sessions,
 * `events.read({ projectId })`); under a track the ledger stands alone — a
 * shorter honest feed, never an unnarrowed one under a scoped heading. An event about an object a
 * ledger row on the page already names is the SAME change and is dropped
 * (one item = one row). Neither source can follow an automation.
 */
async function readHappened(
  ctx: SignalsCtx,
  input: SignalScopeInput,
  opts: {
    limit: number;
    until?: string;
    since?: string;
    /**
     * Leave the data-event half out: `events.read` is floored on the person
     * only (no grant clause), so a key bounded by a grant must not read it.
     */
    withholdEvents?: boolean;
  }
) {
  if (!followsScope(input)) {
    return { signals: [], hasMore: false, failures: [], halves: 0 };
  }
  // A project's events are its filed records' and its sessions'
  // (`events.read({ projectId })`); a track's are not read yet.
  const eventsNarrow = !input.trackId && !opts.withholdEvents;
  const [ledger, events] = await Promise.all([
    settle(
      "activity",
      { items: [] as ActivityRow[], nextCursor: null as string | null },
      () =>
        listActivity({
          access: AccessContext.from(ctx).withLens(input.workspaceId),
          workspaceLens: input.workspaceId,
          roster: rosterReadFor(ctx),
          actor: { kind: "all" },
          projectId: input.projectId,
          trackId: input.trackId,
          sessionId: input.sessionId,
          since: opts.since,
          until: opts.until,
          limit: opts.limit,
        })
    ),
    settle(
      "events",
      [] as Array<{
        id: string;
        timestamp: Date;
        type: string;
        subjectType: string | null;
        subjectId: string | null;
        source?: string | null;
        data?: unknown;
      }>,
      async () =>
        eventsNarrow
          ? await eventsRouter.createCaller(ctx).read({
              limit: opts.limit,
              // Only rows that become a data line (record changes + the
              // lifecycle families), in SQL before the limit: a governance
              // phase renders no line, so it must never use up the page.
              dataLines: true,
              // Full rows: a data line names the record's kind (`data.profileSlug`)
              // and its writer (`source`) — both absent from the lean shape.
              lean: false,
              // `read` takes a plain optional string: null and undefined both
              // mean "do not narrow" (events carry no pod-wide sibling).
              ...(typeof input.workspaceId === "string"
                ? { workspaceId: input.workspaceId }
                : {}),
              ...(input.sessionId ? { sessionId: input.sessionId } : {}),
              ...(input.projectId ? { projectId: input.projectId } : {}),
              ...(opts.since ? { since: new Date(opts.since) } : {}),
              ...(opts.until ? { until: new Date(opts.until) } : {}),
            })
          : []
    ),
  ]);
  const now = new Date();
  const named = new Set(
    ledger.value.items.map(
      (r) => `${normalizeObjectKind(r.object.kind)}:${r.object.id}`
    )
  );
  const eventSignals: Signal[] = events.value
    .filter(
      (e) =>
        !(
          e.subjectType &&
          e.subjectId &&
          named.has(`${normalizeObjectKind(e.subjectType)}:${e.subjectId}`)
        )
    )
    .flatMap((e) => {
      // `happenedItemOfEvent` stays the authority over the SQL prefilter.
      const line = dataEventOf(e);
      if (!line) return [];
      return [
        {
          id: `event:${e.id}`,
          kind: "event" as const,
          title: line.title,
          count: 1,
          occurredAt: e.timestamp,
          target: line.target,
          category: "data",
          event: line.event,
          groupKey: null,
          ageBucket: ageBucketOf(e.timestamp, now),
          repeatCount: 1,
        },
      ];
    });
  const merged = [
    ...ledger.value.items.map((r) => signalFromActivity(r, now)),
    ...eventSignals,
  ].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  return {
    signals: merged.slice(0, opts.limit),
    hasMore:
      merged.length > opts.limit ||
      ledger.value.nextCursor !== null ||
      events.value.length >= opts.limit,
    failures: failuresOf(ledger, events),
    /** How many halves were read: a failure of fewer is a partial answer. */
    halves: eventsNarrow ? 2 : 1,
  };
}

// ── The lens page ───────────────────────────────────────────────────────────

/** One class of the lens page. */
export interface LensClassWire {
  /** The first `cap` rows, in the class's own order. */
  rows: Signal[];
  /** Rows in the class at this scope — the header's count door. */
  total: number;
  /** `total` is a FLOOR: a scan cap was hit or a half is unreadable. */
  truncated: boolean;
  /** More exists than `rows` shows ("Show all"). */
  hasMore: boolean;
  /** Halves that FAILED. Non-empty ⇒ partial, never "empty". */
  unreadable: SignalSubRead[];
  /**
   * The caller left this class out (`classes`): it was NOT READ, so its
   * empty rows and 0 are not "nothing here". Absent on a class that was read.
   */
  notAsked?: true;
}

export interface LensPageWire {
  blocking: LensClassWire;
  proposed: LensClassWire;
  happening: LensClassWire;
  produced: LensClassWire;
  happened: LensClassWire;
  /** System health — ONE deduplicated banner, or null when nothing is wrong. */
  status: StatusBanner | null;
  /** The health read failed: `status: null` then means NOT MEASURED. */
  statusUnreadable: boolean;
  /**
   * Halves NOT read because the request's key is bounded by a grant (the
   * needs-you rule `needsYouWithheld`, plus Happened's data `events`). Absent
   * = the whole read (a person, a full-access key).
   */
  withheld?: SignalSubRead[];
  /**
   * The next-hour START tier (`readNextMovePicks`), ranked by THE ranking
   * (`rankNextMoves`) — only when asked (`picks: true`) at pod / workspace
   * scope. Absent = not asked.
   */
  picks?: LensPagePicks;
}

/**
 * The first `cap` ROWS of a Blocking / Proposed list, as signals — a row is
 * what the client draws (`needsYouRows`, the SAME grouping every surface
 * uses): a session owing several things is ONE card, so its items are never
 * split across the cap nor counted as several rows. A plain signal slice let
 * one session owing 3 things eat 3 of 5 slots, and could cut a card's items
 * ("owes 5" when it owes 8) for every client that sends no caps. Server order
 * is kept.
 */
export function capByRow(
  all: readonly Signal[],
  cap: number
): { rows: Signal[]; hiddenRows: number } {
  const grouped = needsYouRows(all);
  // The Review later fold rides LAST: its rows are on the page (a fold, never
  // a filter) while Blocking's `total` — the needs-you number — leaves them
  // out, so `rows` may exceed `total` by exactly that fold.
  const shaped = [...grouped.recent, ...grouped.older, ...grouped.reviewLater];
  const keep = new Set<string>();
  for (const r of shaped.slice(0, cap)) {
    for (const s of r.kind === "session" ? r.items : [r.signal]) keep.add(s.id);
  }
  return {
    rows: all.filter((s) => keep.has(s.id)),
    hiddenRows: Math.max(0, shaped.length - cap),
  };
}

function lensClass(
  all: Signal[],
  cap: number,
  opts: {
    total?: number;
    truncated: boolean;
    hasMore?: boolean;
    /** Cap by drawn ROW (`capByRow`) — Blocking and Proposed. */
    byRow?: boolean;
    failures: ReadonlyArray<{ source: SignalSubRead }>;
  }
): LensClassWire {
  const unreadable = [...new Set(opts.failures.map((f) => f.source))];
  const total = opts.total ?? all.length;
  const truncated = opts.truncated || unreadable.length > 0;
  const cut = opts.byRow
    ? capByRow(all, cap)
    : { rows: all.slice(0, cap), hiddenRows: Math.max(0, all.length - cap) };
  return {
    rows: cut.rows,
    total,
    truncated,
    hasMore:
      cut.hiddenRows > 0 ||
      total > all.length ||
      truncated ||
      (opts.hasMore ?? false),
    unreadable,
  };
}

/**
 * Sessions a page row already stands for — a Blocking row filed under a
 * session (its target or its session group) and a Happening session. A pick
 * never repeats them: a session owing you something is "only you can answer",
 * one an agent is in is watched, not started.
 */
function sessionIdsOnPage(signals: readonly Signal[]): Set<string> {
  const out = new Set<string>();
  for (const s of signals) {
    if (s.target?.kind === "session") out.add(s.target.id);
    const group = s.groupKey;
    if (group && group.startsWith("session:")) out.add(group.slice(8));
  }
  return out;
}

/** The next-hour picks exist where Home reads: pod / workspace scope only. */
function picksAllowed(input: SignalScopeInput): boolean {
  return (
    !input.projectId &&
    !input.trackId &&
    !input.sessionId &&
    !input.automationId
  );
}

/** A class the caller left out (`classes`): not read, said so. */
const NOT_ASKED: LensClassWire = {
  rows: [],
  total: 0,
  truncated: true,
  hasMore: false,
  unreadable: [],
  notAsked: true,
};

async function readLensPage(
  ctx: SignalsCtx,
  input: SignalScopeInput,
  caps: Record<keyof typeof LENS_CAPS, number>,
  since: string | undefined,
  opts: {
    picks?: boolean;
    /**
     * The classes to read; absent = all. Blocking and Proposed come from ONE
     * read (the attention union, which also holds the status banner): it runs
     * when either is asked (or `picks`, which leave out what it lists);
     * otherwise the banner is read alone. Happening, Produced and Happened
     * each run only when asked.
     */
    classes?: ReadonlySet<keyof typeof LENS_CAPS>;
  } = {}
): Promise<LensPageWire> {
  const asked = (c: keyof typeof LENS_CAPS) =>
    !opts.classes || opts.classes.has(c);
  // A key bounded by a grant reads the halves its grant bounds, the rest said
  // `withheld` (as `GET /needs-you`): never the person's whole page.
  const grant = getRequestGrant();
  const whole = lensPageReadableWhole(grant);
  const withheld = needsYouWithheld(grant);
  const wantsPicks = opts.picks === true && picksAllowed(input);
  const needsAttention = asked("blocking") || asked("proposed") || wantsPicks;
  const readAttentionPart = async () => {
    const attention = await readAttention(
      ctx,
      input,
      CLUSTER_PAGE_LIMIT,
      new Set(withheld)
    );
    const counts = countOf(attention);
    const blocking = blockingSignals(attention);
    const proposed = proposedSignals(attention);
    const statusFailed = attention.failures.status.length > 0;
    const blockingClass = lensClass(blocking, caps.blocking, {
      // THE needs-you number (`countNeedsYou`), the same the badge shows.
      total: counts.needsYou,
      truncated: counts.truncated,
      byRow: true,
      failures: attention.failures.blocking,
    });
    return {
      blockingSignals: blocking,
      // The goal and the picture, as the needs-you lens stamps them: read once
      // for the drawn page rows only (finding 589b8778).
      blocking: {
        ...blockingClass,
        rows: await withGoals(blockingClass.rows),
      },
      proposed: lensClass(proposed, caps.proposed, {
        truncated: counts.draftsTruncated || attention.notificationsTruncated,
        byRow: true,
        failures: attention.failures.proposed,
      }),
      status: statusFailed ? null : statusBanner(attention.statusNotifications),
      statusUnreadable: statusFailed,
    };
  };
  // The banner when the attention read is skipped. Health rows are
  // notifications, so a key they are withheld from reads none here either.
  const readBannerPart = () =>
    followsScope(input) && !withheld.includes("notifications")
      ? readStatusBanner(ctx, input)
      : Promise.resolve({ status: null, statusUnreadable: false });
  const [attention, banner, happening, produced, happened] = await Promise.all([
    needsAttention ? readAttentionPart() : null,
    needsAttention ? null : readBannerPart(),
    asked("happening")
      ? settle("liveness", { signals: [] as Signal[], truncated: false }, () =>
          readHappening(ctx, input)
        )
      : null,
    asked("produced")
      ? settle("outputs", { signals: [] as Signal[], truncated: false }, () =>
          readProduced(ctx, input)
        )
      : null,
    asked("happened")
      ? readHappened(ctx, input, {
          limit: 100,
          since,
          withholdEvents: !whole,
        })
      : null,
  ]);
  const picks = wantsPicks
    ? await readNextMovePicks(
        {
          userId: requireUserId(ctx.userId),
          roster: rosterReadFor(ctx),
          access: AccessContext.from(ctx),
        },
        { workspaceId: input.workspaceId },
        {
          excludeSessionIds: sessionIdsOnPage([
            ...(attention?.blockingSignals ?? []),
            ...(happening?.value.signals ?? []),
          ]),
          projectNames: (ids) => readProjectNames(ctx, ids),
        }
      )
    : undefined;
  return {
    ...(picks ? { picks } : {}),
    blocking: attention?.blocking ?? NOT_ASKED,
    proposed: attention?.proposed ?? NOT_ASKED,
    happening: happening
      ? lensClass(happening.value.signals, caps.happening, {
          truncated: happening.value.truncated,
          failures: failuresOf(happening),
        })
      : NOT_ASKED,
    produced: produced
      ? lensClass(produced.value.signals, caps.produced, {
          truncated: produced.value.truncated,
          failures: failuresOf(produced),
        })
      : NOT_ASKED,
    happened: happened
      ? lensClass(happened.signals, caps.happened, {
          truncated: happened.hasMore,
          hasMore: happened.hasMore,
          failures: happened.failures,
        })
      : NOT_ASKED,
    status: (attention ?? banner!).status,
    statusUnreadable: (attention ?? banner!).statusUnreadable,
    ...(whole
      ? {}
      : {
          // Happened's data events are read with no grant clause: withheld,
          // and the class says so rather than reading as a quiet space.
          withheld: [
            ...withheld,
            ...(asked("happened") ? (["events"] as SignalSubRead[]) : []),
          ],
        }),
  };
}

/**
 * The body of `signals.count` — one function so `count` and `countByProject`
 * answer over the SAME population by construction (a rail badge must equal the
 * number its project's own page shows), and the SAME reader `list` uses.
 *
 * THE needs-you rule (`@synap-core/types/units` `needs-you.ts`): owed slots +
 * pending decisions + sessions awaiting your review, summed by `needsYouTotal`
 * inside `countNeedsYou`, plus asking notifications. Items, not sessions.
 * Decisions are distinct (shape, session) clusters.
 *
 * DRAFTS NEVER COUNT (founder decision; since 2026-10-04 they are PROPOSED),
 * EXCEPT THEIR ASKS (founder decision 2026-10-22): the owed half counts a
 * draft's slots that carry an ask and no other (`listNeedsYouOwed`,
 * `needsYouLens`), the decisions half leaves out proposals under a draft
 * (`excludeDraftSessions`), the review half goes by `needsYouReason` — each in
 * SQL, so drafts cannot eat a scan cap. Drafts themselves are reported beside
 * the number (`drafts`), never inside it.
 */
async function countSignals(ctx: SignalsCtx, input: SignalScopeInput) {
  const attention = await readAttention(ctx, input, CLUSTER_PAGE_LIMIT);
  throwIfFailed([
    ...attention.failures.blocking,
    ...attention.failures.proposed,
  ]);
  return countOf(attention);
}

/** The needs-you rows by fold: the headline, then each fold of the rule. */
export type NeedsYouClassifiedRows = Record<
  "needs_you" | NeedsYouFold,
  Signal[]
>;

/**
 * How each attention half reaches a key the needs-you door NARROWS: one the
 * fence admitted on `session.read` (`NARROWED("session", NEEDS_YOU_SUBJECTS)`,
 * Hub `GET /needs-you`) that does not read every subject unbounded. Every
 * half is classified, and `satisfies` makes a half added to `SignalSubRead`
 * without a line here a BUILD error (default-closed, as `workReleaseReach`):
 *  - `grant`: read through the session floor, which ANDs the key's grant
 *    (`sessionReadableWhere`, `session` subject): only the sessions of the
 *    spaces, projects and objects it names (`listOwedSlots`,
 *    `sessionListConditions`).
 *  - `proposal`: read through the proposal floor with the key's grant
 *    (`proposalUserFloor`, `proposal` subject), and only when the key holds
 *    `proposal.read`; otherwise withheld, never an empty fold.
 *  - `withheld`: rows no grant clause bounds: notifications are floored on
 *    their owner only (`notifCenter.list`); captures, access requests
 *    (landed objects that need the person included), invites and the goals
 *    card are the person's or the pod's own and live in no space.
 */
const NARROWED_KEY_HALVES = {
  proposals: "proposal",
  owed: "grant",
  drafts: "grant",
  review: "grant",
  permission: "grant",
  notifications: "withheld",
  captures: "withheld",
  issuers: "withheld",
  "app-requests": "withheld",
  "key-requests": "withheld",
  "broken-connections": "withheld",
  // Its objects resolve under the person's floor, not the key's grant.
  "landed-needs": "withheld",
  invites: "withheld",
  "convertible-goals": "withheld",
} as const satisfies Record<AttentionHalf, "grant" | "proposal" | "withheld">;

/**
 * THE needs-you read's rule for a key: the halves it does NOT read. Empty for
 * a person, an unfenced key and a key reading every subject unbounded (the
 * whole read, unchanged); otherwise derived from `NARROWED_KEY_HALVES`, so a
 * half with no rule is never served.
 */
export function needsYouWithheld(
  // The request grant's own type: this file reads a grant, never its reach
  // (the one-parse tripwire scans files that NAME a grant type).
  grant: ReturnType<typeof getRequestGrant> | null
): AttentionHalf[] {
  if (needsYouReadableWhole(grant)) return [];
  const readsProposals = grantHoldsAction(grant!, "proposal", "read");
  return (Object.keys(NARROWED_KEY_HALVES) as AttentionHalf[]).filter(
    (name) => {
      const how: string = NARROWED_KEY_HALVES[name];
      return how !== "grant" && !(how === "proposal" && readsProposals);
    }
  );
}

/** The fold's number in `count.folds` (the headline is `needsYou`). */
function foldCounted(folds: NeedsYouFoldCounts, fold: NeedsYouFoldKey): number {
  switch (fold) {
    case "needs_you":
      return folds.needsYou;
    case "working":
      return folds.working;
    case "stopped":
      return folds.stopped;
    case "review_later":
      return folds.reviewLater;
    case "from_system":
      return folds.fromSystem;
    case "changes_to_review":
      return folds.changesToReview;
  }
}

/**
 * `signals.needsYou` — one attention read, counted (`countOf`) and listed
 * (`blockingSignals`), the rows split by THE fold rule. One number, one
 * source: the count and the rows cannot come from two reads. A key the
 * request's grant narrows reads only the halves its grant bounds
 * (`needsYouWithheld`); `withheld` names the others (absent = the whole read).
 */
async function readNeedsYouClassified(
  ctx: SignalsCtx,
  input: SignalScopeInput & {
    limit: number;
    include?: readonly NeedsYouInclude[];
    timelineItems?: number;
    /** Opt-in: read ONE fold, a page of it (`needs-you-page.ts`). */
    fold?: NeedsYouFoldKey;
    offset?: number;
    detail?: (typeof NEEDS_YOU_DETAILS)[number];
  }
): Promise<{
  lens: "needs-you";
  count: ReturnType<typeof countOf>;
  rows: NeedsYouClassifiedRows;
  truncated: boolean;
  /** Only on a `fold` read: which fold, how many it holds, where it goes on. */
  paging?: NeedsYouPaging;
  withheld?: SignalSubRead[];
  context?: NeedsYouContextRead;
}> {
  const withheld = needsYouWithheld(getRequestGrant());
  const attention = await readAttention(
    ctx,
    input,
    CLUSTER_PAGE_LIMIT,
    new Set(withheld)
  );
  throwIfFailed([
    ...attention.failures.blocking,
    ...attention.failures.proposed,
  ]);
  const count = countOf(attention);
  const all: NeedsYouClassifiedRows = {
    needs_you: [],
    ...(Object.fromEntries(
      NEEDS_YOU_FOLDS.map((f): [NeedsYouFold, Signal[]] => [f, []])
    ) as Record<NeedsYouFold, Signal[]>),
  };
  for (const s of blockingSignals(attention)) {
    all[needsYouFoldOf(s) ?? "needs_you"].push(s);
  }
  let cut = false;
  let paging: NeedsYouPaging | undefined;
  const lean = input.detail === "lean";
  const shape = (list: Signal[]) => (lean ? list.map(leanSignal) : list);
  let cutRows: Array<readonly [string, Signal[]]>;
  if (input.fold) {
    // ONE fold, a page of it; the other folds are [] here (`count.folds` has
    // their numbers, `paging.fold` names the one read).
    const { page, paging: p } = pageFold(
      input.fold,
      all[input.fold],
      input.offset ?? 0,
      input.limit,
      foldCounted(count.folds, input.fold)
    );
    paging = p;
    cut = p.nextOffset !== undefined;
    cutRows = Object.keys(all).map(
      (f) => [f, f === input.fold ? page : []] as const
    );
  } else {
    cutRows = Object.entries(all).map(([fold, list]) => {
      if (list.length > input.limit) cut = true;
      return [fold, list.slice(0, input.limit)] as const;
    });
  }
  // The goal each row serves, read once for every fold's page.
  const named = await withGoals(cutRows.flatMap(([, list]) => list));
  const byId = new Map(named.map((s) => [s.id, s]));
  const rows = Object.fromEntries(
    cutRows.map(([fold, list]) => [
      fold,
      shape(list.map((s) => byId.get(s.id) ?? s)),
    ])
  ) as NeedsYouClassifiedRows;
  // The page's request context (`include: ["context"]`), read ONCE for every
  // row of every fold (`readNeedsYouContext`). Absent unless asked: the
  // answer is byte-for-byte what it was for every caller that does not ask.
  // Loaded lazily: the context's readers (the timeline, the packet's rule)
  // stay out of this router's import graph for every read that does not ask.
  const context = input.include?.includes("context")
    ? await (
        await import("../services/signals/needs-you-context.js")
      ).readNeedsYouContext(Object.values(rows).flat(), {
        userId: requireUserId(ctx.userId),
        roster: rosterReadFor(ctx),
        ...(input.timelineItems ? { timelineItems: input.timelineItems } : {}),
      })
    : undefined;
  return {
    lens: "needs-you",
    count,
    rows,
    truncated: cut || count.truncated,
    ...(paging ? { paging } : {}),
    // Optional and omitted when empty: the answer a person or a full key
    // reads is byte-for-byte what it was before `withheld` existed, so a
    // dependent's `Handler<"signals.needsYou">` still compiles unchanged.
    ...(withheld.length > 0 ? { withheld } : {}),
    ...(context ? { context } : {}),
  };
}

/**
 * One person's needs-you read for the STORED list (`attention-projection`):
 * the same halves, union and count as `needsYou`, in one computation and with
 * no page (`ctx.wholeList`): request 101 is in it, as request 1 is. `only` = the halves to read (absent = every one). `capped` = the
 * kinds a scan ceiling cut short: a row missing from them may still wait. A
 * failed half THROWS: an empty one would settle what still waits.
 */
export async function readNeedsYouForStore(
  ctx: SignalsCtx,
  only?: readonly AttentionHalf[]
): Promise<{
  signals: Signal[];
  capped: Signal["kind"][];
  /** signal id → the one space it lives in (a session's row: its session's). */
  spaces: Map<string, string | null>;
  badge: number;
}> {
  const withheld = only
    ? (Object.keys(NARROWED_KEY_HALVES) as AttentionHalf[]).filter(
        (half) => !only.includes(half)
      )
    : [];
  const a = await computeAttention(
    { ...ctx, wholeList: true },
    {},
    CLUSTER_PAGE_LIMIT,
    new Set(withheld)
  );
  throwIfFailed([...a.failures.blocking, ...a.failures.proposed]);
  const cut: Array<[Signal["kind"], boolean]> = [
    [
      "proposal-cluster",
      a.groups.scanTruncated || a.groups.distinct > a.groups.groups.length,
    ],
    ["notification", a.notificationsTruncated],
    ["owed-slot", a.owedTruncated],
    ["session-review", a.review.truncated],
    ["session-permission", a.permission.truncated],
    ["capture", a.captures.truncated],
    ["access-request", a.accessRequestsTruncated],
    ["space-invite", a.spaceInvitesTruncated],
  ];
  return {
    signals: blockingSignals(a),
    capped: cut.flatMap(([kind, isCut]) => (isCut ? [kind] : [])),
    spaces: new Map<string, string | null>([
      ...a.groups.groups.map((g): [string, string | null] => [
        signalFromCluster(g).id,
        g.workspaceIds.length === 1 ? g.workspaceIds[0]! : null,
      ]),
      ...a.notifications.map((n): [string, string | null] => [
        `notification:${n.id}`,
        n.workspaceId,
      ]),
      ...a.spaceInvites.map((i): [string, string | null] => [
        `invite:${i.id}`,
        i.workspaceId,
      ]),
    ]),
    badge: countOf(a).needsYou,
  };
}

/** The scopes a grouped needs-you read answers: each space, and kinds in it. */
export interface NeedsYouScopes {
  projectId?: string;
  spaces: ReadonlyArray<{ workspaceId: string; profileSlugs: string[] }>;
}

/** Per-scope needs-you numbers; null = that scope's read failed (never 0). */
export interface NeedsYouByScope {
  total: number | null;
  /**
   * `total` is a FLOOR: a half of its read hit its scan cap — THE count's own
   * `truncated` (`countOf`), never a second rule. null when `total` is.
   */
  truncated: boolean | null;
  bySpace: Map<string, number | null>;
  /** Per space, the same floor flag as `truncated`; null when its count is. */
  bySpaceTruncated: Map<string, boolean | null>;
  /** workspaceId → profileSlug → count. */
  byKind: Map<string, Map<string, number | null>>;
  /** workspaceId → profileSlug → the same floor flag; null when the count is. */
  byKindTruncated: Map<string, Map<string, boolean | null>>;
  /**
   * Needs-you that lives in NO space (`narrowAttention` with
   * `workspaceId: null`): no-workspace rows, unfinished captures and pending
   * access requests. null =
   * not measured (the per-scope fallback) — never 0. `total` is NOT
   * Σ bySpace + podLevel: a cluster spanning two spaces counts in both, and
   * rows in spaces the caller did not ask about count in neither.
   */
  podLevel: number | null;
  /** `podLevel` is a floor; null when `podLevel` is (not measured). */
  podLevelTruncated: boolean | null;
  /** Attention reads made — 1 when grouped, more when it fell back. */
  attentionReads: number;
}

/**
 * The attention read narrowed to ONE scope, by filtering a WIDER read rather
 * than reading again: the rows each half's lensed read would have returned.
 * Every half's workspace lens is a row equality (`proposals.groups` →
 * `workspace_id = W`, a cluster has a member there; notifications, owed
 * slots and review sessions → their `workspaceId`), and a kind lens is a set
 * the caller resolved with the halves' own predicates. Captures live in no
 * space; notifications never follow a kind (`notificationsFollow`).
 */
function narrowAttention(
  a: Attention,
  scope: {
    /**
     * A space, or `null` = POD-LEVEL: the rows that live in NO space
     * (no-workspace notifications / owed slots / review sessions, clusters
     * spanning no workspace) plus unfinished captures, which never live in
     * one (homes X3). Not a kind lens.
     */
    workspaceId: string | null;
    /** A kind lens: its clusters (`proposals.groups({ profileSlug })`). */
    kindClusters?: ProposalCluster[];
    /** A kind lens: the sessions ON its things (`sessionSubjectWhere`). */
    kindSessionIds?: ReadonlySet<string>;
  }
): Attention {
  const inSpace = (ws: string | null | undefined) =>
    scope.workspaceId === null ? ws == null : ws === scope.workspaceId;
  const onKind = (sessionId: string) =>
    !scope.kindSessionIds || scope.kindSessionIds.has(sessionId);
  const clusters = (scope.kindClusters ?? a.groups.groups).filter((c) =>
    scope.workspaceId === null
      ? c.workspaceIds.length === 0
      : c.workspaceIds.includes(scope.workspaceId)
  );
  return {
    ...a,
    groups: {
      ...a.groups,
      groups: clusters,
      distinct: clusters.length,
      reviewLater: clusters.filter((c) => c.reviewLater).length,
      folds: clusterFoldCounts(clusters),
      scanTruncated: false,
    },
    notifications: scope.kindClusters
      ? []
      : a.notifications.filter((r) => inSpace(r.workspaceId)),
    notificationsTruncated: false,
    owed: a.owed.filter((o) => inSpace(o.workspaceId) && onKind(o.sessionId)),
    owedTruncated: false,
    // The SQL count is the wide read's: a narrowed scope counts its rows,
    // exact only while the wide page was not cut (`attentionCaps`).
    owedCounts: null,
    review: {
      sessions: a.review.sessions.filter(
        (r) => inSpace(r.workspaceId) && onKind(r.id)
      ),
      truncated: false,
    },
    permission: {
      sessions: a.permission.sessions.filter(
        (r) => inSpace(r.workspaceId) && onKind(r.id)
      ),
      truncated: false,
    },
    captures:
      scope.workspaceId === null && !scope.kindClusters
        ? a.captures
        : { captures: [], truncated: false },
    // Access requests live in no space either: pod-level only, like captures.
    // So do invites to other spaces (none the person is in yet), and the
    // "Make them goals" card (the pod's one card, D-3).
    ...(scope.workspaceId === null && !scope.kindClusters
      ? {}
      : {
          accessRequests: {
            issuers: [],
            applications: [],
            keys: [],
            widen: [],
            connections: [],
            landed: [],
            held: [],
            guides: [],
          },
          accessRequestsTruncated: false,
          spaceInvites: [],
          spaceInvitesTruncated: false,
          convertibleGoals: { rows: [], truncated: false, newestAt: null },
        }),
  };
}

/**
 * Which halves of the wide read were capped or failed (empty = exact). A
 * grouped read is exact only while none was; the names go in the log so the
 * next look tells which cap to raise.
 */
function attentionCaps(a: Attention): string[] {
  const caps: string[] = [];
  if (a.groups.scanTruncated) caps.push("groups.scanTruncated");
  if (a.groups.distinct !== a.groups.groups.length)
    caps.push(
      `groups.distinct(${a.groups.distinct})!=groups(${a.groups.groups.length})`
    );
  if (a.notificationsTruncated) caps.push("notificationsTruncated");
  if (a.owedTruncated) caps.push("owedTruncated");
  if (a.review.truncated) caps.push("review.truncated");
  if (a.permission.truncated) caps.push("permission.truncated");
  if (a.failures.blocking.length > 0) caps.push("failures.blocking");
  if (a.failures.proposed.length > 0) caps.push("failures.proposed");
  return caps;
}

/** One scope's count and its floor flag; null = that scope's read failed. */
type ScopeCount = { needsYou: number; truncated: boolean } | null;

/** The per-kind number and floor flag, split for the wire (null stays null). */
function kindMaps(
  spaces: ReadonlyArray<{
    workspaceId: string;
    kinds: ReadonlyArray<readonly [string, ScopeCount]>;
  }>
): Pick<NeedsYouByScope, "byKind" | "byKindTruncated"> {
  return {
    byKind: new Map(
      spaces.map((s) => [
        s.workspaceId,
        new Map(s.kinds.map(([slug, c]) => [slug, c?.needsYou ?? null])),
      ])
    ),
    byKindTruncated: new Map(
      spaces.map((s) => [
        s.workspaceId,
        new Map(s.kinds.map(([slug, c]) => [slug, c?.truncated ?? null])),
      ])
    ),
  };
}

/**
 * NEEDS-YOU FOR MANY SCOPES IN ONE ATTENTION READ (the homes): the floor
 * (narrowed to the project) read ONCE, then every space and (space, kind)
 * count is that read narrowed (`narrowAttention`) and counted by THE count
 * (`countOf`) — never a second rule. Per kind, one `proposals.groups` (the
 * kind lens is a proposal predicate a cluster cannot be filtered by) and one
 * session query (`sessionSubjectWhere`).
 *
 * The answer must equal `count` per scope. Where the narrowing cannot prove
 * that — a half of the wide read hit its cap, or failed — the scope is read
 * the old way (`countSignals` per scope), so a grouped number is never a
 * floor passed off as a total. A space the caller cannot read proposals in
 * fails as its own `count` would (`assertProposalWorkspaceRead`): null.
 */
export async function countNeedsYouByScope(
  ctx: SignalsCtx,
  input: NeedsYouScopes
): Promise<NeedsYouByScope> {
  const userId = requireUserId(ctx.userId);
  const lens = input.projectId ? { projectId: input.projectId } : {};
  let attentionReads = 0;
  /** THE count for one scope (needs-you + its floor flag); null = failed. */
  const countScope = async (scope: SignalScopeInput) => {
    attentionReads += 1;
    try {
      const c = await countSignals(ctx, { ...lens, ...scope });
      return { needsYou: c.needsYou, truncated: c.truncated };
    } catch (err) {
      logger.warn({ err, scope }, "needs-you scope read failed — null");
      return null;
    }
  };
  const perScope = async (): Promise<NeedsYouByScope> => {
    // The pod total and the spaces first, at most PER_SCOPE_CONCURRENCY at
    // once: every scope is a full attention read with its own cache key.
    const [total, ...spaceCounts] = await mapLimit(
      [
        {} as SignalScopeInput,
        ...input.spaces.map((s) => ({ workspaceId: s.workspaceId })),
      ],
      PER_SCOPE_CONCURRENCY,
      countScope
    );
    // A kind's count never exceeds its space's, so a space with an exact 0
    // (not truncated) has 0 for each kind without a read. A failed (null),
    // non-zero or truncated space reads its kinds.
    const zero = { needsYou: 0, truncated: false };
    const kindJobs = input.spaces.flatMap((s, i) => {
      const c = spaceCounts[i];
      return c && c.needsYou === 0 && !c.truncated
        ? []
        : s.profileSlugs.map((slug) => ({ i, slug }));
    });
    const kindRead = await mapLimit(kindJobs, PER_SCOPE_CONCURRENCY, (j) =>
      countScope({
        workspaceId: input.spaces[j.i]!.workspaceId,
        profileSlug: j.slug,
      })
    );
    const read = new Map(
      kindJobs.map((j, n) => [`${j.i}:${j.slug}`, kindRead[n]!] as const)
    );
    const spaces = input.spaces.map((s, i) => ({
      workspaceId: s.workspaceId,
      count: spaceCounts[i]!,
      kinds: s.profileSlugs.map(
        (slug) =>
          [
            slug,
            read.has(`${i}:${slug}`) ? read.get(`${i}:${slug}`)! : zero,
          ] as const
      ),
    }));
    return {
      total: total?.needsYou ?? null,
      truncated: total?.truncated ?? null,
      bySpace: new Map(
        spaces.map((s) => [s.workspaceId, s.count?.needsYou ?? null])
      ),
      bySpaceTruncated: new Map(
        spaces.map((s) => [s.workspaceId, s.count?.truncated ?? null])
      ),
      ...kindMaps(spaces),
      podLevel: null,
      podLevelTruncated: null,
      attentionReads,
    };
  };

  attentionReads += 1;
  let floor: Attention;
  try {
    floor = await readAttention(ctx, lens, CLUSTER_PAGE_LIMIT);
  } catch (err) {
    logger.warn({ err }, "grouped needs-you read failed — per scope");
    return perScope();
  }
  const caps = attentionCaps(floor);
  if (caps.length > 0) {
    logger.info({ caps }, "grouped needs-you read capped — reading per scope");
    return perScope();
  }

  // Per kind: its clusters + the sessions on its things, once for every space.
  const sessionIds = [
    ...new Set([
      ...floor.owed.map((o) => o.sessionId),
      ...floor.review.sessions.map((r) => r.id),
      ...floor.permission.sessions.map((r) => r.id),
    ]),
  ];
  const slugs = [...new Set(input.spaces.flatMap((s) => s.profileSlugs))];
  const kinds = new Map(
    await Promise.all(
      slugs.map(async (slug) => {
        try {
          const things = await resolveThingsLens(slug);
          const [groups, onThings] = await Promise.all([
            proposalsRouter.createCaller(ctx).groups({
              ...lens,
              profileSlug: slug,
              status: "pending",
              limit: CLUSTER_PAGE_LIMIT,
              excludeDraftSessions: true,
              splitBySession: true,
              classifyNeedsYou: true,
            }),
            sessionIds.length
              ? db
                  .select({ id: focusSessions.id })
                  .from(focusSessions)
                  .where(
                    and(
                      inArray(focusSessions.id, sessionIds),
                      sessionSubjectWhere(things.subject)
                    )
                  )
              : Promise.resolve([] as Array<{ id: string }>),
          ]);
          const complete =
            !groups.scanTruncated && groups.distinct === groups.groups.length;
          return [
            slug,
            complete
              ? {
                  clusters: groups.groups,
                  sessionIds: new Set(onThings.map((r) => r.id)),
                }
              : ("per-scope" as const),
          ] as const;
        } catch (err) {
          logger.warn({ err, slug }, "needs-you kind lens failed — null");
          return [slug, null] as const;
        }
      })
    )
  );

  const spaces = await Promise.all(
    input.spaces.map(async (s) => {
      try {
        await assertProposalWorkspaceRead(s.workspaceId, userId);
      } catch {
        // The space's own `count` throws here: null, never a number.
        return {
          workspaceId: s.workspaceId,
          count: null,
          kinds: s.profileSlugs.map((slug) => [slug, null] as const),
        };
      }
      const kindCounts = await Promise.all(
        s.profileSlugs.map(async (slug) => {
          const kind = kinds.get(slug);
          if (kind === null || kind === undefined) return [slug, null] as const;
          if (kind === "per-scope")
            return [
              slug,
              await countScope({
                workspaceId: s.workspaceId,
                profileSlug: slug,
              }),
            ] as const;
          const c = countOf(
            narrowAttention(floor, {
              workspaceId: s.workspaceId,
              kindClusters: kind.clusters,
              kindSessionIds: kind.sessionIds,
            })
          );
          return [
            slug,
            { needsYou: c.needsYou, truncated: c.truncated },
          ] as const;
        })
      );
      const own = countOf(
        narrowAttention(floor, { workspaceId: s.workspaceId })
      );
      return {
        workspaceId: s.workspaceId,
        count: { needsYou: own.needsYou, truncated: own.truncated },
        kinds: kindCounts,
      };
    })
  );
  const whole = countOf(floor);
  const podLevel = countOf(narrowAttention(floor, { workspaceId: null }));
  return {
    total: whole.needsYou,
    truncated: whole.truncated,
    bySpace: new Map(
      spaces.map((s) => [s.workspaceId, s.count?.needsYou ?? null])
    ),
    bySpaceTruncated: new Map(
      spaces.map((s) => [s.workspaceId, s.count?.truncated ?? null])
    ),
    ...kindMaps(spaces),
    podLevel: podLevel.needsYou,
    podLevelTruncated: podLevel.truncated,
    attentionReads,
  };
}

const LensCaps = z
  .object({
    blocking: z.number().int().min(1).max(100),
    proposed: z.number().int().min(1).max(100),
    happening: z.number().int().min(1).max(100),
    produced: z.number().int().min(1).max(100),
    happened: z.number().int().min(1).max(100),
  })
  .partial();

export const signalsRouter = router({
  /**
   * The one attention read. A single lens returns `{ signals }` for one class:
   *
   *   `needs-you`   — BLOCKING (the tray, "Needs you").
   *   `proposed`    — PROPOSED: agent drafts + AI suggestions.
   *   `suggestions` — AI suggestions alone (the capped "possibilities" lane).
   *   `happening`   — HAPPENING: sessions an agent is working on now.
   *   `produced`    — PRODUCED: what the scope's work made.
   *   `history`     — HAPPENED: the activity ledger + data events (`cursor`
   *                   pages older; `since` bounds it).
   *
   * `page` returns `{ signals: [], page }` — every class, capped (`caps`), with
   * its total, `hasMore`, truncation and failed halves, plus the status
   * banner. Every row of every class is the SAME `Signal` shape.
   */
  list: protectedProcedure
    .input(
      z.object({
        ...SignalScope,
        lens: z
          .enum([
            "needs-you",
            "proposed",
            "suggestions",
            "happening",
            "produced",
            "history",
            "page",
          ])
          .default("needs-you"),
        limit: z.number().min(1).max(100).default(50),
        /** History lens only: return signals strictly older than this instant. */
        cursor: z.string().datetime().optional(),
        /** History lens and the page's Happened: only at or after this instant. */
        since: z.string().datetime({ offset: true }).optional(),
        /** Page lens only: per-class caps (defaults: `LENS_CAPS`, `@synap-core/types/lens`). */
        caps: LensCaps.optional(),
        /**
         * Page lens only: the classes to read (default: all). A class left out
         * is not read and comes back `notAsked: true`. Blocking and Proposed
         * share one read, which runs when either is asked. Review asks
         * `["blocking"]`: what waits on the person, without the three other
         * reads on every poll.
         */
        classes: z
          .array(
            z.enum([
              "blocking",
              "proposed",
              "happening",
              "produced",
              "happened",
            ])
          )
          .min(1)
          .optional(),
        /**
         * Page lens only: also send the next-hour START tier (`page.picks`),
         * ranked by THE ranking. Pod / workspace scope only (Home).
         */
        picks: z.boolean().optional(),
        /**
         * Single lenses only: keep just these signal kinds — e.g. a tray of
         * `access-request` rows. Applied to the lens's ONE ordered population
         * before `limit`, so a filtered page is a cut of the same order, never
         * a second rule. (`history` reads `limit` rows first, so there the
         * filter narrows that page.) Ignored by `page`.
         */
        kinds: z.array(z.enum(SIGNAL_KINDS)).min(1).optional(),
        /**
         * History lens only: a half that FAILED (the ledger or the data
         * events) comes back named in `unreadable`, beside the rows of the
         * half that answered, instead of failing the read. Every half failed:
         * the read still throws. Off by default: a reader that does not show
         * `unreadable` must never take a partial page for the whole.
         */
        partial: z.boolean().optional(),
      })
    )
    .query(
      async ({
        ctx,
        input,
      }): Promise<{
        signals: Signal[];
        page?: LensPageWire;
        unreadable?: SignalSubRead[];
      }> => {
        const kinds = input.kinds ? new Set<string>(input.kinds) : null;
        const pick = (signals: Signal[]) =>
          (kinds ? signals.filter((s) => kinds.has(s.kind)) : signals).slice(
            0,
            input.limit
          );
        if (input.lens === "page") {
          assertNoThingsLens(input, input.lens);
          return {
            signals: [],
            page: await readLensPage(
              ctx,
              input,
              { ...LENS_CAPS, ...input.caps },
              input.since,
              {
                picks: input.picks === true,
                classes: input.classes ? new Set(input.classes) : undefined,
              }
            ),
          };
        }
        if (input.lens === "happening") {
          return { signals: pick((await readHappening(ctx, input)).signals) };
        }
        if (input.lens === "produced") {
          assertNoThingsLens(input, input.lens);
          return { signals: pick((await readProduced(ctx, input)).signals) };
        }
        if (input.lens === "history") {
          assertNoThingsLens(input, input.lens);
          const happened = await readHappened(ctx, input, {
            limit: input.limit,
            until: input.cursor,
            since: input.since,
          });
          if (
            input.partial &&
            happened.failures.length > 0 &&
            happened.failures.length < happened.halves
          ) {
            return {
              signals: pick(happened.signals),
              unreadable: happened.failures.map((f) => f.source),
            };
          }
          throwIfFailed(happened.failures);
          return { signals: pick(happened.signals) };
        }
        // needs-you · proposed · suggestions — one reader.
        const attention = await readAttention(
          ctx,
          input,
          // Always the full cluster page (a kinds filter may drop clusters,
          // so a cut must not run short of its rows), and cut by `pick`
          // after: the limit is part of the shared-read key
          // (`attention-share`), so one limit lets needs-you and the lens
          // page of the same person share one read.
          CLUSTER_PAGE_LIMIT
        );
        if (input.lens === "needs-you") {
          throwIfFailed(attention.failures.blocking);
          // A plain cut of the ONE order (`orderNeedsYou`).
          return {
            signals: await withGoals(pick(blockingSignals(attention))),
          };
        }
        throwIfFailed(attention.failures.proposed);
        return {
          signals: pick(
            input.lens === "proposed"
              ? proposedSignals(attention)
              : unionSuggestions(
                  attention.notifications,
                  new Date(),
                  attention.containers
                )
          ),
        };
      }
    ),

  /**
   * Skip a next-hour pick until `until` (the viewer's next local midnight) —
   * the picker's Skip. Stored in the caller's OWN preference row
   * (`user_preferences.ui_preferences.nextMoveSkips`, owner floor by key);
   * `until` is clamped to at most 36h ahead. The page read leaves a skipped
   * pick out until then.
   */
  skipNextMove: protectedProcedure
    .input(
      z.object({
        key: z
          .string()
          .regex(/^(entity|session):[0-9a-f-]{36}$/i, "Not a pick key"),
        until: z.string().datetime({ offset: true }),
      })
    )
    .mutation(({ ctx, input }) =>
      writeNextMoveSkip({
        userId: requireUserId(ctx.userId),
        key: input.key,
        until: new Date(input.until),
      })
    ),

  /**
   * ONE number for both badges: distinct pending clusters + unread asking
   * notifications + owed slots + sessions awaiting your review — plus
   * `blocked`, the owed subset. `truncated` is inherited from every capped
   * half; when true, the number is a FLOOR, and a caller must render it as
   * such (e.g. "99+") rather than as an exact total.
   *
   * Takes the SAME scope as `list` and reads through the SAME function, so the
   * badge always equals the Blocking rows under it at that scope.
   *
   * The number ships WITH its parts: `decisions`, `notifications`, `blocked`,
   * `review`, `captures`, `requests` (pending issuers + app connection
   * requests, pod admins at the floor only), `invites` (the viewer's open
   * invites to other spaces, at the floor only) and `convertible` (the ONE
   * "Make them goals" card, at the floor only), with `needsYou` their sum. A
   * client reads the part it needs; it never derives one by
   * subtracting the others. `suggestions` and `drafts` (PROPOSED) ship in the
   * same result and are NOT parts: they are never added into `needsYou`.
   */
  count: protectedProcedure
    .input(z.object(SignalScope).default({}))
    .query(({ ctx, input }) => countSignals(ctx, input)),

  /**
   * THE needs-you read for OUTSIDE readers (decision E, needs-truth §5): the
   * rows CLASSIFIED by the rule and the folds COUNTED, from ONE attention read
   * — so a reader outside the pod (the session map, a CLI, an agent) stops
   * re-deriving "needs you" from 59 session reads. Hub `GET /needs-you` and
   * MCP `synap_needs_you` are its doors.
   *
   * `count` is `signals.count` over the same read; `rows` are the needs-you
   * list's rows split by fold (`needsYouFoldOf`, the shared shaping rule),
   * each cut at `limit` in the ONE order. `truncated` says a fold or the
   * count is a floor.
   */
  needsYou: protectedProcedure
    .input(
      z
        .object({
          ...SignalScope,
          limit: z.number().int().min(1).max(200).default(100),
          /**
           * `["context"]` adds `context` (`NeedsYouContextRead`): per row and
           * per session, what a request's story needs (the session's newest
           * timeline items, what the agent does meanwhile, the sessions that
           * wait on it, whether an agent waits on a proposal, the object the
           * request is about), read once for the page. A part whose read
           * failed is `unreadable`. Omitted: the answer is unchanged.
           */
          include: z.array(z.enum(NEEDS_YOU_INCLUDE)).max(1).optional(),
          /** Timeline items per session in `context` (default 4). */
          timelineItems: z
            .number()
            .int()
            .min(1)
            .max(REQUEST_CONTEXT_TIMELINE_MAX)
            .optional(),
          /**
           * Opt-in paging: read ONE fold (`needs_you` is the headline) as a
           * page of `limit` rows from `offset`; `paging` says where it goes
           * on. Each page re-reads the attention, so the queue can move
           * between pages. Omitted: every fold, cut at `limit`, unchanged.
           */
          fold: z.enum(NEEDS_YOU_FOLD_KEYS).optional(),
          offset: z.number().int().min(0).optional(),
          /** `lean`: the fields a triager reads. Omitted = `full`, unchanged. */
          detail: z.enum(NEEDS_YOU_DETAILS).optional(),
        })
        .refine((i) => i.offset === undefined || i.fold !== undefined, {
          message: OFFSET_NEEDS_FOLD,
          path: ["offset"],
        })
        .default({ limit: 100 })
    )
    .query(({ ctx, input }) => readNeedsYouClassified(ctx, input)),

  /**
   * The STATUS BANNER only — what `list({lens: "page"})` returns as `status`
   * / `statusUnreadable`, for a surface that shows the banner and nothing else
   * of the page (Home's banner, homes S8). System health is the pod's: only
   * `workspaceId` narrows it (the floor lens); the other scope keys are
   * accepted so a caller can pass its scope as is.
   */
  status: protectedProcedure
    .input(z.object(SignalScope).default({}))
    .query(({ ctx, input }) => readStatusBanner(ctx, input)),

  /**
   * `count` for SEVERAL projects in one round-trip — the desktop project rail
   * badges every project it shows at once.
   *
   * Deliberately `count` itself, called once per project: the badge on a rail
   * plate must equal the needs-you number that project's own page shows, and a
   * second, grouped predicate would be a fork of the one this router exists to
   * hold. Projects are few (the rail caps them), so the fan-out is bounded.
   * A project whose count FAILS is reported as such, never as zero.
   */
  countByProject: protectedProcedure
    .input(
      z.object({
        projectIds: z.array(z.string().uuid()).max(50),
      })
    )
    .query(async ({ ctx, input }) => {
      const ids = [...new Set(input.projectIds)];
      const settled = await Promise.allSettled(
        ids.map((projectId) => countSignals(ctx, { projectId }))
      );
      return ids.map((projectId, i) => {
        const r = settled[i]!;
        return r.status === "fulfilled"
          ? { projectId, status: "ok" as const, count: r.value }
          : { projectId, status: "unavailable" as const };
      });
    }),

  /**
   * `count` for SEVERAL intents (kinds/roles) in one round-trip — the rail
   * badges every pinned surface it shows at once, under ONE shared lens
   * (workspace / project / track: the rail's).
   *
   * `countByProject`'s shape and reason: `count` itself, once per slug, so a
   * pinned surface's badge equals the needs-you number that surface shows. A
   * slug whose count FAILS (an unknown slug included) is reported as such,
   * never as zero.
   */
  countByProfile: protectedProcedure
    .input(
      z.object({
        profileSlugs: z.array(z.string().min(1)).max(50),
        workspaceId: SignalScope.workspaceId,
        projectId: SignalScope.projectId,
        trackId: SignalScope.trackId,
      })
    )
    .query(async ({ ctx, input }) => {
      const slugs = [...new Set(input.profileSlugs)];
      const lens = {
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        trackId: input.trackId,
      };
      const settled = await Promise.allSettled(
        slugs.map((profileSlug) => countSignals(ctx, { ...lens, profileSlug }))
      );
      return slugs.map((profileSlug, i) => {
        const r = settled[i]!;
        return r.status === "fulfilled"
          ? { profileSlug, status: "ok" as const, count: r.value }
          : { profileSlug, status: "unavailable" as const };
      });
    }),
});
