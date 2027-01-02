/**
 * Intake rules of ONE of the person's connections — the doors behind
 * `connectors.intakeRules`, `connectors.setIntakeRules` and
 * `connectors.intakeDryRun` (Sources design be766def §2, slice S3; founder
 * decision "Where intake rules live": on the source, per kind, per connection)
 * — and its feed of what came in, `connectors.sourceFeed` and
 * `connectors.sourceFeedTrail` (§3, slice S4: `event-sync/source-feed.ts`).
 *
 * A rule says which records of a kind this connection does NOT take. It is data
 * on the connection's private record (`connection_sync_state.intake`, never the
 * provider tool row, which every member reads: finding b2c546a4), written in
 * the condition grammar of the mapping's `skipWhen`, and applied by
 * the ONE mapping reader before anything is written (`readKindMapping`,
 * `intakeOutcome`): a skipped record creates nothing and emits nothing; the run
 * counts it under the rule's key. The tool's author may suggest rules in its
 * manifest (`metadata.sync.kinds.<kind>.suggestedRules`); they apply until the
 * person saves rules of their own for the kind, which then replace them.
 *
 * "Land or ask me first" is NOT here: it stays the connection's governance rule
 * (`setConnectionKeepSyncing`). Rules act before the write; automations react
 * after it.
 *
 * OWNERSHIP: only the connection's owner reads or changes its rules, checked in
 * code. Another user's row, a deleted row, a non-registry row or a connection
 * with no sync tool is `not_found` — the same answer either way, so a caller
 * cannot probe another user's ids.
 */

import {
  db,
  secrets,
  eq,
  events,
  proposals,
  entities,
  channels,
  and,
  listableEntityWhere,
} from "@synap/database";
import { scopedDb, type AccessContext } from "../../access/index.js";
import {
  enqueueConnectionSync,
  resolveKindConfig,
  type ProviderSyncConfig,
} from "../event-sync/connection-sync.js";
import {
  declaredRecordKeys,
  readLanding,
  recordKindLookup,
  syncKindsFor,
  type LandingView,
} from "../event-sync/declared-record-kinds.js";
import { recordKindOfIntakeKey } from "@synap-core/types/capability-intents";
import {
  trialIntake,
  type IntakeTrial,
} from "../event-sync/declared-sync-kind.js";
import {
  intakeRulesSchema,
  readKindMapping,
  readSuggestedRules,
  type IntakeRule,
} from "../event-sync/sync-mapping.js";
import {
  patchKindState,
  proposalStatus,
  readConnectionSync,
  rereadKindFrom,
  setKindIntake,
  setKindLandingSpace,
} from "../event-sync/sync-state-store.js";
import { ProposalStatus } from "@synap/database/schema";
import type { SyncKindContext } from "../event-sync/sync-kind-registry.js";
import { resolveRowSyncProvider } from "./capability-nango-sync.js";
import { DAY_MS } from "@synap-core/types/time";
import {
  readSourceFeed,
  readSourceFeedTrail,
  type FeedConnection,
  type FeedVisibility,
  type SourceFeedOutcome,
  type SourceFeedOutcomeResult,
  type SourceFeedTrailResult,
} from "../event-sync/source-feed.js";

/** The most records a dry run reads (one provider page). */
export const INTAKE_DRY_RUN_MAX = 50;

export const NOT_FOUND = {
  ok: false as const,
  reason: "not_found" as const,
  error: "Connection not found",
};

function invalidRules(
  issue: { path: PropertyKey[]; message: string } | undefined
): { ok: false; reason: "invalid"; error: string } {
  return {
    ok: false,
    reason: "invalid",
    error:
      "These intake rules are not valid" +
      (issue
        ? ` (${issue.path.map(String).join(".") || "rules"}: ${issue.message})`
        : ""),
  };
}

type Owned = NonNullable<Awaited<ReturnType<typeof ownedSyncConnection>>>;

/**
 * The caller's live registry row and the provider tool its sync runs on
 * (`provider`: that provider's, when the capability has several).
 */
export async function ownedSyncConnection(
  userId: string,
  connectionId: string,
  provider?: string
) {
  const [row] = await db
    .select({
      id: secrets.id,
      userId: secrets.userId,
      capabilityId: secrets.capabilityId,
      deletedAt: secrets.deletedAt,
    })
    .from(secrets)
    .where(eq(secrets.id, connectionId))
    .limit(1);
  if (!row || row.userId !== userId || !row.capabilityId || row.deletedAt) {
    return null;
  }
  const synced = await resolveRowSyncProvider(
    row.capabilityId,
    row.id,
    provider
  );
  if (!synced) return null;
  return {
    connectionId: row.id,
    provider: synced.provider,
    tool: synced.tool,
    /** The tool row's metadata: the kinds' config, shared by every member. */
    metadata: (synced.tool.metadata ?? {}) as Record<string, unknown>,
    /** This connection's private record per kind: run state and rules. */
    records: await readConnectionSync(synced.tool.id, row.id),
  };
}

/** The registered kinds of the provider that run through a mapping (the only ones rules apply to). */
function mappedKinds(owned: Owned): string[] {
  return syncKindsFor(owned.provider, owned.metadata)
    .map((h) => h.kind)
    .filter(
      (kind) =>
        readKindMapping(owned.provider, kind, owned.metadata).status !== "none"
    );
}

export interface KindIntake {
  kind: string;
  /** The rules that apply to this connection, in order: the person's, else the suggested ones. */
  exclude: IntakeRule[];
  /** The rules the tool's author suggests: they apply until the person saves their own. */
  suggested: IntakeRule[];
  /**
   * A DECLARED record kind only: where its records land and what the person
   * may choose (`readLanding`). Absent for a kind registered in code.
   */
  landing?: LandingView;
  /** Why the kind's mapping or stored rules cannot be read (the kind's sync fails on it). */
  error?: string;
  /** Why the author's suggestions cannot be read (only the offer fails). */
  suggestedError?: string;
}

export type ReadIntakeOutcome =
  | { ok: true; connectionId: string; provider: string; kinds: KindIntake[] }
  | typeof NOT_FOUND;

/** Every mapped kind of the caller's connection: its rules and the author's suggestions. */
export async function readConnectionIntake(input: {
  userId: string;
  connectionId: string;
}): Promise<ReadIntakeOutcome> {
  const owned = await ownedSyncConnection(input.userId, input.connectionId);
  if (!owned) return NOT_FOUND;
  const kinds: KindIntake[] = [];
  for (const kind of mappedKinds(owned)) {
    const read = readKindMapping(
      owned.provider,
      kind,
      owned.metadata,
      owned.records.get(kind)?.intake
    );
    const suggested = readSuggestedRules(owned.metadata, kind);
    const slug = recordKindOfIntakeKey(kind);
    kinds.push({
      kind,
      exclude:
        read.status === "invalid" || read.status === "none" ? [] : read.exclude,
      suggested: suggested.status === "ok" ? suggested.rules : [],
      ...(read.status === "invalid" ? { error: read.message } : {}),
      ...(suggested.status === "invalid"
        ? { suggestedError: suggested.message }
        : {}),
      // A failed lookup throws here: the answer fails, it never says "none".
      ...(slug !== undefined
        ? {
            landing: await readLanding({
              kind: slug,
              owner: input.userId,
              intake: owned.records.get(kind)?.intake,
              toolSpace: owned.tool.workspaceId ?? null,
            }),
          }
        : {}),
    });
  }
  return {
    ok: true,
    connectionId: owned.connectionId,
    provider: owned.provider,
    kinds,
  };
}

export type SetIntakeOutcome =
  | { ok: true; kind: string; exclude: IntakeRule[] }
  | typeof NOT_FOUND
  | { ok: false; reason: "unknown_kind" | "invalid"; error: string };

/**
 * Replace the caller's rules for one kind of one connection. The next run
 * applies them; nothing already in the pod changes.
 */
export async function setConnectionIntakeRules(input: {
  userId: string;
  connectionId: string;
  kind: string;
  exclude: unknown;
}): Promise<SetIntakeOutcome> {
  const owned = await ownedSyncConnection(input.userId, input.connectionId);
  if (!owned) return NOT_FOUND;
  if (!mappedKinds(owned).includes(input.kind)) {
    return {
      ok: false,
      reason: "unknown_kind",
      error: `This connection brings no ${input.kind} that rules can filter`,
    };
  }
  const parsed = intakeRulesSchema.safeParse({ exclude: input.exclude });
  if (!parsed.success) return invalidRules(parsed.error.issues[0]);
  const written = await setKindIntake(
    {
      toolId: owned.tool.id,
      kind: input.kind,
      connectionId: owned.connectionId,
    },
    parsed.data
  );
  if (!written) return NOT_FOUND;
  return { ok: true, kind: input.kind, exclude: parsed.data.exclude };
}

export type SetLandingOutcome =
  | { ok: true; kind: string; spaceId: string | null }
  | typeof NOT_FOUND
  | {
      ok: false;
      reason: "unknown_kind" | "space_not_writable" | "kind_not_in_space";
      error: string;
    };

/**
 * Choose the space ONE declared record kind of the caller's connection lands in
 * (`null` clears the choice: the runner finds the space again). `kind` is the
 * full key (`record.<kind>`) and must be one the tool row declares. The space
 * must be one the owner can write in and must have the kind. The stored
 * `exclude` rules stay (`setKindLandingSpace`, one atomic write); the runner
 * checks the space again on every run.
 */
export async function setConnectionLandingSpace(input: {
  userId: string;
  connectionId: string;
  kind: string;
  spaceId: string | null;
}): Promise<SetLandingOutcome> {
  const owned = await ownedSyncConnection(input.userId, input.connectionId);
  if (!owned) return NOT_FOUND;
  const slug = recordKindOfIntakeKey(input.kind);
  if (
    slug === undefined ||
    !declaredRecordKeys(owned.metadata).includes(input.kind)
  ) {
    return {
      ok: false,
      reason: "unknown_kind",
      error: `This connection does not declare ${input.kind}`,
    };
  }
  if (input.spaceId !== null) {
    if (!(await recordKindLookup.canWrite(input.userId, input.spaceId))) {
      return {
        ok: false,
        reason: "space_not_writable",
        error: "You cannot write in that space",
      };
    }
    if (
      (await recordKindLookup.properties(slug, input.spaceId, input.userId)) ===
      null
    ) {
      return {
        ok: false,
        reason: "kind_not_in_space",
        error: `That space has no kind "${slug}"`,
      };
    }
  }
  const written = await setKindLandingSpace(
    {
      toolId: owned.tool.id,
      kind: input.kind,
      connectionId: owned.connectionId,
    },
    input.spaceId
  );
  if (!written) return NOT_FOUND;
  return { ok: true, kind: input.kind, spaceId: input.spaceId };
}

/**
 * Pause or resume the caller's connection: every kind it brings. Only the
 * run state's `paused` flag moves: the cursor, the page token, the intake
 * rules and the "lands without asking" rule stay as they are, so a resume
 * continues where the run stopped. Another user's or a deleted row is
 * `not_found`.
 */
export async function setConnectionPaused(input: {
  userId: string;
  connectionId: string;
  paused: boolean;
}): Promise<{ ok: true; paused: boolean } | typeof NOT_FOUND> {
  const owned = await ownedSyncConnection(input.userId, input.connectionId);
  if (!owned) return NOT_FOUND;
  // The kinds the package declares now, and any kind with a stored state (one
  // a package update removed must not keep a stale pause): resume clears all.
  const kinds = new Set([
    ...syncKindsFor(owned.provider, owned.metadata).map((h) => h.kind),
    ...owned.records.keys(),
  ]);
  for (const kind of kinds) {
    await patchKindState(
      { toolId: owned.tool.id, kind, connectionId: owned.connectionId },
      { paused: input.paused }
    );
  }
  return { ok: true, paused: input.paused };
}

export type DryRunOutcome =
  | ({ ok: true; kind: string } & IntakeTrial)
  | typeof NOT_FOUND
  | {
      ok: false;
      reason: "unknown_kind" | "invalid";
      error: string;
    };

/**
 * "Try before saving": read up to `limit` records the way the first import
 * reads them (one page of the kind's window) and say what would come in and
 * what each rule would skip — the stored rules, or `exclude` when given (the
 * rules being edited). Writes nothing: no record, no event, no state. A failed
 * provider read throws (it is a failure to show, never an empty result).
 */
export async function dryRunConnectionIntake(input: {
  userId: string;
  connectionId: string;
  kind: string;
  exclude?: unknown;
  limit?: number;
}): Promise<DryRunOutcome> {
  const owned = await ownedSyncConnection(input.userId, input.connectionId);
  if (!owned) return NOT_FOUND;
  const handler = syncKindsFor(owned.provider, owned.metadata).find(
    (h) => h.kind === input.kind
  );
  // The kind's mapping alone (no stored rules given: none is read).
  const kindMapping = handler
    ? readKindMapping(owned.provider, input.kind, owned.metadata)
    : ({ status: "none" } as const);
  if (!handler || kindMapping.status === "none") {
    return {
      ok: false,
      reason: "unknown_kind",
      error: `This connection brings no ${input.kind} that rules can filter`,
    };
  }
  if (kindMapping.status === "invalid") {
    return { ok: false, reason: "invalid", error: kindMapping.message };
  }
  // A live kind is read only through `liveRecords`, never by a trial that
  // hands its records to whoever called.
  if (handler.live) {
    return {
      ok: false,
      reason: "invalid",
      error: `${input.kind} is read live and has no intake to try`,
    };
  }
  // The rules under test: the ones given, else the ones stored.
  let exclude: IntakeRule[];
  if (input.exclude !== undefined) {
    const parsed = intakeRulesSchema.safeParse({ exclude: input.exclude });
    if (!parsed.success) return invalidRules(parsed.error.issues[0]);
    exclude = parsed.data.exclude;
  } else {
    const stored = readKindMapping(
      owned.provider,
      input.kind,
      owned.metadata,
      owned.records.get(input.kind)?.intake
    );
    if (stored.status === "invalid") {
      return { ok: false, reason: "invalid", error: stored.message };
    }
    exclude = stored.status === "none" ? [] : stored.exclude;
  }

  const limit = Math.max(
    1,
    Math.min(Math.floor(input.limit ?? INTAKE_DRY_RUN_MAX), INTAKE_DRY_RUN_MAX)
  );
  const sync = owned.metadata.sync as ProviderSyncConfig | undefined;
  const kindConfig = resolveKindConfig(handler, sync);
  const ctx: SyncKindContext = {
    provider: owned.provider,
    kind: input.kind,
    owner: input.userId,
    workspaceId: owned.tool.workspaceId ?? null,
    connectionId: owned.connectionId,
    kindConfig,
    toolId: owned.tool.id,
    toolMetadata: owned.metadata,
    connectionSync: owned.records.get(input.kind),
  };
  const now = Date.now();
  const span = kindConfig.windowDays * DAY_MS;
  const page = await handler.fetchPage(ctx, {
    mode: "initial",
    since: null,
    windowStart: new Date(now - span).toISOString(),
    windowEnd: new Date(now + span).toISOString(),
    pageToken: null,
    pageSize: limit,
  });
  const items = page.items.slice(0, limit);
  return {
    ok: true,
    kind: input.kind,
    ...trialIntake(kindMapping.mapping, items, owned.provider, exclude),
  };
}

export type RereadOutcome =
  | {
      ok: true;
      kind: string;
      /** Where the next run reads from (ISO). */
      since: string;
      /** A sync was queued now (false: one was already on its way, and reads from `since` too). */
      queued: boolean;
    }
  | typeof NOT_FOUND
  | {
      ok: false;
      reason:
        | "unknown_kind"
        | "turned_off"
        | "invalid_since"
        | "never_ran"
        | "awaiting_review"
        | "busy";
      error: string;
    };

/**
 * "Bring in again from a date" for ONE kind of the caller's connection
 * (`connectors.rereadKind`, Sources wave 9783abbc S-B): the kind's run position
 * moves back to `since` through the store's one door (`rereadKindFrom`: rules
 * untouched), then a sync is queued. Safe to repeat: a sync write matches by
 * its external link (no duplicate) and a write that changes nothing owes no
 * fact. `since` is bounded by the kind's own window (`windowDays`) and is
 * never in the future. The caller is the connection's owner (else
 * `not_found`); the door refuses an agent before it gets here.
 */
export async function rereadConnectionKind(input: {
  userId: string;
  connectionId: string;
  kind: string;
  since: Date;
  now?: number;
}): Promise<RereadOutcome> {
  const owned = await ownedSyncConnection(input.userId, input.connectionId);
  if (!owned) return NOT_FOUND;
  const handler = syncKindsFor(owned.provider, owned.metadata).find(
    (h) => h.kind === input.kind
  );
  if (!handler) {
    return {
      ok: false,
      reason: "unknown_kind",
      error: `This connection brings no ${input.kind}`,
    };
  }
  if (handler.live) {
    return {
      ok: false,
      reason: "unknown_kind",
      error: `${input.kind} is read live: nothing is kept to bring in again`,
    };
  }
  const sync = owned.metadata.sync as ProviderSyncConfig | undefined;
  const config = resolveKindConfig(handler, sync);
  if (sync?.enabled !== true || !config.enabled) {
    return {
      ok: false,
      reason: "turned_off",
      error: `This connection does not bring ${input.kind} in while it is turned off`,
    };
  }
  const now = input.now ?? Date.now();
  const since = input.since.getTime();
  // A day of grace: a date picked at midnight in the person's time zone.
  const earliest = now - config.windowDays * DAY_MS - DAY_MS;
  if (Number.isNaN(since) || since > now || since < earliest) {
    return {
      ok: false,
      reason: "invalid_since",
      error: `It can bring in again from a day within the last ${config.windowDays} days, not later than today`,
    };
  }
  const state = owned.records.get(input.kind)?.state as
    { phase?: string | null; proposalId?: string | null } | undefined;
  if (
    state?.phase === "review_ready" &&
    state.proposalId &&
    (await proposalStatus(state.proposalId)) === ProposalStatus.PENDING
  ) {
    return {
      ok: false,
      reason: "awaiting_review",
      error: "What it found waits for your review: review it first",
    };
  }
  const sinceIso = new Date(since).toISOString();
  const moved = await rereadKindFrom(
    {
      toolId: owned.tool.id,
      kind: input.kind,
      connectionId: owned.connectionId,
    },
    sinceIso
  );
  if (!moved.ok) {
    return moved.reason === "never_ran"
      ? {
          ok: false,
          reason: "never_ran",
          error: "Its first import has not run yet: it brings this in first",
        }
      : {
          ok: false,
          reason: "busy",
          error: "A sync of this kind is running: try again once it ends",
        };
  }
  const enqueued = await enqueueConnectionSync({
    provider: owned.provider,
    connectionId: owned.connectionId,
    workspaceId: null,
    reason: "manual",
  });
  return {
    ok: true,
    kind: input.kind,
    since: sinceIso,
    queued: enqueued.queued,
  };
}

/**
 * The caller's visibility over the tables the feed reads (the access layer's
 * predicates), ANDed onto each of its reads. The feed LISTS the records a sync
 * landed, so its page reads them under the listing rule too
 * (`listedEntities`: no probe-key or sample row, FB1020); one row's trail
 * opens that item, a by-id read, under the access floor alone (`entities`).
 */
export function feedVisibility(access: AccessContext): FeedVisibility {
  const scoped = scopedDb(access);
  const entityFloor = scoped.predicate(entities);
  return {
    events: scoped.predicate(events),
    proposals: scoped.predicate(proposals),
    entities: entityFloor,
    listedEntities: and(entityFloor, listableEntityWhere()),
    channels: scoped.predicate(channels),
  };
}

/** The caller's connection as the feed reads it; null = not theirs (`not_found`). */
async function feedConnection(
  userId: string,
  connectionId: string
): Promise<FeedConnection | null> {
  const owned = await ownedSyncConnection(userId, connectionId);
  if (!owned) return null;
  const handlers = syncKindsFor(owned.provider, owned.metadata);
  return {
    connectionId: owned.connectionId,
    userId,
    provider: owned.provider,
    states: new Map(
      [...owned.records].map(([kind, record]) => [kind, record.state] as const)
    ),
    kinds: handlers.map((h) => h.kind),
    kindOfProfile: kindOfProfile(handlers),
  };
}

/**
 * Each profile slug ONE kind writes → that kind (a slug two kinds write names
 * none): how a feed names the kind of an item an older import did not record.
 */
export function kindOfProfile(
  handlers: ReadonlyArray<{ kind: string; profileSlugs: string[] }>
): Record<string, string> {
  const writers = new Map<string, Set<string>>();
  for (const h of handlers) {
    for (const slug of h.profileSlugs) {
      const kinds = writers.get(slug) ?? new Set<string>();
      kinds.add(h.kind);
      writers.set(slug, kinds);
    }
  }
  const out: Record<string, string> = {};
  for (const [slug, kinds] of writers) {
    if (kinds.size === 1) out[slug] = [...kinds][0]!;
  }
  return out;
}

/**
 * The feed of one of the caller's connections: one row per incoming item and
 * what it became (`readSourceFeed`). Another user's or a deleted row is
 * `not_found`, the same answer as for an id that does not exist.
 */
export async function readConnectionFeed(input: {
  userId: string;
  connectionId: string;
  kind?: string;
  outcome?: SourceFeedOutcome;
  since?: Date;
  cursor?: string;
  limit?: number;
  visible: FeedVisibility;
}): Promise<SourceFeedOutcomeResult | typeof NOT_FOUND> {
  const conn = await feedConnection(input.userId, input.connectionId);
  if (!conn) return NOT_FOUND;
  return readSourceFeed({
    conn,
    visible: input.visible,
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
    ...(input.since !== undefined ? { since: input.since } : {}),
    ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  });
}

/** The trail of one feed row of the caller's connection (`readSourceFeedTrail`). */
export async function readConnectionFeedTrail(input: {
  userId: string;
  connectionId: string;
  eventId: string;
  at: Date;
  visible: FeedVisibility;
}): Promise<SourceFeedTrailResult | typeof NOT_FOUND> {
  const conn = await feedConnection(input.userId, input.connectionId);
  if (!conn) return NOT_FOUND;
  return readSourceFeedTrail({
    conn,
    eventId: input.eventId,
    at: input.at,
    visible: input.visible,
  });
}
