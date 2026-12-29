/**
 * Sync-kind registry — how a provider declares WHICH Synap kinds its connection
 * mirrors, and the one read helper every kind uses.
 *
 * A kind handler owns exactly three things: its provider READ (one page through a
 * capability verb — the one execution door + gate), its PURE mapper (page →
 * sync graph), and optionally its kind-specific dedup policy. Everything else —
 * leases, cursors, bounds, first-run vs steady, proposal vs upsert, progress —
 * belongs to the runner (`connection-sync.ts`), so a new kind is a handler +
 * mapper and never a second runner.
 *
 * Kept separate from the runner so handler modules can register at load time
 * without an import cycle through the runner.
 */

import {
  executeCapability,
  type ExecuteCapabilityResult,
} from "../capabilities/execute-capability.js";
import type { CapabilityNextAction } from "../capabilities/capability-enable-link.js";
import {
  capErrorMessage,
  isConnectionAuthError,
} from "../connection-health/notify-connector-unhealthy.js";
import {
  isFailureErrorClass,
  remedyOf,
  type FailureErrorClass,
  type SourceRemedy,
} from "@synap-core/types/failures";
import {
  classifyFailureText,
  dispatchFailureDetail,
} from "../../connectors/dispatch-failure-detail.js";
import type { SyncGraph, SyncGraphEntity } from "./sync-graph.js";
import type { db } from "@synap/database";
import type { SyncSkipCounts } from "./sync-skips.js";
import type { DeclaredValueType } from "./sync-mapping.js";
import type { SkippedItem } from "./skip-samples.js";
import type { ConnectionSyncRecord } from "./sync-state-store.js";

/**
 * The transaction ONE sync write runs in (an upserted record, its refresh, or
 * an edge): the runner owes the write's fact in it (`oweEvent`), so the write
 * and its event commit together or not at all.
 */
export type SyncWriteTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type SyncPhase =
  | "fetching"
  | "mapping"
  | "review_ready"
  | "synced"
  | "failed"
  /** Sync is on but no live connection backs it — a state to connect, not a failure. */
  | "not_connected";

/** Entities per profile slug — what a run FOUND, not what it read. */
export type SyncProfileCounts = Record<
  string,
  { created: number; merged: number }
>;

export type SyncCounts = {
  fetched: number;
  created: number;
  merged: number;
  skipped: number;
  /**
   * Records a steady run read again that changed nothing (no fact owed):
   * checked, not merged. Absent when none (and on state written before it).
   */
  unchanged?: number;
  /**
   * `skipped` per reason: the mapping's rule or the cause (`SKIP_REASONS`, or
   * `skip_when:<condition>` for an author's rule). Absent on state written
   * before it existed.
   */
  skippedBy?: SyncSkipCounts;
  /** Absent on state written before it existed. */
  byProfile?: SyncProfileCounts;
  /**
   * Records whose universal code another record the owner can see already
   * holds (`same-as.ts`): neither was changed and they were not merged. Absent
   * when none.
   */
  sameAsHeld?: number;
  /**
   * Of `skipped`, the records each intake rule skipped, by rule key (the
   * person's rules, applied before anything is written). Absent when no rule
   * skipped anything.
   */
  skippedByRule?: Record<string, number>;
  /**
   * The items' own channel records this run wrote (`writesRecords` kinds):
   * the channels touched and the messages newly stored. Absent when none.
   */
  records?: { channels: number; messages: number };
};

/** Template default ⊕ stored override for one kind. */
export interface ResolvedKindSyncConfig {
  enabled: boolean;
  /** First-run lookback (and steady look-ahead for dated kinds). */
  windowDays: number;
  /** Max records read per run. */
  itemLimit: number;
  /** Sub-sources (calendar ids for `event`); empty = the provider default. */
  sources: string[];
}

export interface SyncKindContext {
  provider: string;
  kind: string;
  /** The connection's owner — the human the sync reads and writes as. */
  owner: string;
  /** Effective workspace lens of the connection's tool row (null = pod-wide). */
  workspaceId: string | null;
  /**
   * The space the tool row itself is used in (null = pod-wide), kept when a
   * kind's own landing replaces `workspaceId`: another kind landed by the same
   * run (a parent's members) starts its own search from it.
   */
  toolWorkspaceId?: string | null;
  /** The `secrets` connection row id. */
  connectionId: string;
  /**
   * The run this connection × kind belongs to: minted when a read starts,
   * kept while a read the item limit stopped resumes (as its counts are).
   * Every fact a sync write owes carries it.
   */
  runId?: string;
  kindConfig: ResolvedKindSyncConfig;
  toolId: string;
  /** The tool row's metadata: the kind's CONFIG, shared by every member. */
  toolMetadata: Record<string, unknown>;
  /**
   * This connection's private record for the kind (`connection_sync_state`,
   * never the tool row): its run state when the run took its lease, and the
   * person's stored intake rules. Absent = none (a dry run).
   */
  connectionSync?: ConnectionSyncRecord;
  /**
   * Where this run's records land and the declared type of each property it
   * fills, resolved ONCE for the run by a kind that has a `landing`
   * (`declared-record-kinds.ts`) and carried here, never in a module-level
   * store. Absent for a kind registered in code.
   */
  landing?: KindLanding;
}

export interface KindLanding {
  /** The space the records land in (null: a pod-level kind). */
  workspaceId: string | null;
  /**
   * The space a record of a POD-LEVEL kind is filed for (`home_workspace_id`):
   * the one space the owner can write in that homes the kind. Only for filing:
   * `workspaceId` stays null, it scopes the connection's rule, the proposal and
   * the dedup. Null/absent = the kind has no single home space.
   */
  homeWorkspaceId?: string | null;
  /** The declared type of each property the mapping fills, by slug. */
  valueTypes: ReadonlyMap<string, DeclaredValueType>;
}

export interface SyncFetchRequest {
  /** `initial` = bounded first run; `steady` = changes since `since`. */
  mode: "initial" | "steady";
  /** ISO watermark of the last completed run (steady only). */
  since: string | null;
  /** now − windowDays / now + windowDays, ISO. */
  windowStart: string;
  windowEnd: string;
  /** Opaque handler token from the previous page; null = first page. */
  pageToken: string | null;
  /** Records still allowed this run (the handler clamps to its verb's max). */
  pageSize: number;
  /**
   * This run WRITES the items' own channel records (a steady run under the
   * `auto` rule): a kind that `writesRecords` reads their full content then,
   * and only then.
   */
  records?: boolean;
  /**
   * A re-read from a chosen date: list every item of the window, so a mapping's
   * steady-only params (`steadyParams`, a "changed since" filter) are not added.
   */
  reread?: boolean;
}

export interface SyncFetchPage {
  items: unknown[];
  nextPageToken: string | null;
}

export interface SyncKindHandler {
  /** External provider, e.g. `"google"`. */
  provider: string;
  /** Sync kind key (the `metadata.sync.kinds.<kind>` key), e.g. `"event"`. */
  kind: string;
  /** Template-default params; the stored override merges over them per field. */
  defaults: ResolvedKindSyncConfig;
  /** Every profile slug this kind's mapper writes. */
  profileSlugs: string[];
  /**
   * The subset whose entities carry a source-app url on their external link
   * (what "open where it lives" can actually open). Never guessed.
   */
  openableProfileSlugs: string[];
  /**
   * Where this connection's records of the kind land, resolved per connection
   * and kind BEFORE the run reads (a kind declared as data is not homed on
   * the tool row: its space is the person's choice, or the one space they can
   * write to that has the kind), with the declared type of each property the
   * mapping fills. The runner sets `ctx.workspaceId` and `ctx.landing` from it,
   * so the proposal, the upsert, the dedup, the typed values and every fact
   * use it; a throw fails the kind where the person sees it, and nothing is
   * read. Absent = the tool row's space (every kind registered in code).
   */
  landing?(ctx: SyncKindContext): Promise<KindLanding>;
  fetchPage(
    ctx: SyncKindContext,
    req: SyncFetchRequest
  ): Promise<SyncFetchPage>;
  /**
   * Pure: page items → graph. `skipped` = items that mapped to nothing or that
   * an intake rule skipped; `skippedBy` says why, per reason (a skip it does
   * not name is counted as `nothing_to_write`); `skippedByRule` = the intake
   * rules' skips, by rule key. `ctx` is the run's context (a declared mapping
   * and the connection's intake rules are
   * read from its tool row). `skippedItems` = each whole item skipped, with
   * the reason it is counted under (a mapping reader names them; the run
   * keeps the newest per reason as the feed's samples, `skip-samples.ts`).
   */
  mapItems(
    items: unknown[],
    ctx?: SyncKindContext
  ): {
    graph: SyncGraph;
    skipped: number;
    skippedBy?: SyncSkipCounts;
    skippedByRule?: Record<string, number>;
    skippedItems?: SkippedItem[];
  };
  /**
   * Kind-specific cross-source dedup, consulted when no external link exists
   * yet. Return an existing entity id, or null when this entity is not the
   * handler's kind or nothing matches.
   */
  findExisting?(
    entity: SyncGraphEntity,
    ctx: SyncKindContext
  ): Promise<string | null>;
  /**
   * Refresh volatile properties on an already-existing entity (an event's
   * times). Return true when something was written. Write the entity through
   * `tx`: the runner owes the refresh's fact in that transaction. A write
   * through another door (a status move, which owes its own fact) runs on
   * its own connection BEFORE anything is written through `tx`, or it would
   * wait on the row `tx` holds.
   */
  refreshExisting?(
    entityId: string,
    entity: SyncGraphEntity,
    ctx: SyncKindContext,
    tx: SyncWriteTx
  ): Promise<boolean>;
  /**
   * What the source wrote into a record it is about to create, as the text a
   * link's `sync_hash` keeps (`declared-record-kinds.ts`): carried on the first
   * import's operations, so the approval stamps it when it creates the link.
   * `fillOnly`: the link is a SECOND link of a record another source already
   * holds (matched by a universal code, `same-as.ts`): it writes nothing now
   * and later fills only what is empty, so its digests claim no value.
   */
  linkSyncHash?(
    entity: SyncGraphEntity,
    opts?: { fillOnly?: boolean }
  ): string | undefined;
  /**
   * Register the universal codes a record carries (`same-as.ts`) on the entity
   * it landed on, in the landing's transaction: a record just created, or an
   * existing one matched by its link. `registered` = codes newly written;
   * `held` = codes another record the owner can see already holds (nothing is
   * changed on either, and the two are never merged: that needs a person).
   */
  registerCodes?(
    entityId: string,
    entity: SyncGraphEntity,
    ctx: SyncKindContext,
    tx: SyncWriteTx
  ): Promise<{ registered: number; held: number }>;
  /**
   * A record this run just CREATED (a steady write), in the same transaction:
   * the kind records what the source wrote, so a later refresh can tell the
   * source's values from a person's edit (`declared-record-kinds.ts`).
   */
  afterCreate?(
    entityId: string,
    entity: SyncGraphEntity,
    ctx: SyncKindContext,
    tx: SyncWriteTx
  ): Promise<void>;
  /**
   * Its items land as their own CHANNEL records (`SyncGraph.records`, a mail
   * thread with its messages) before what is extracted from them. Written
   * only by a steady run under the `auto` rule; until one runs, the kind
   * keeps `recordsSince` (the earliest time whose records are not stored).
   */
  writesRecords?: boolean;
  /**
   * The kind is read live: the person sees its list read on demand
   * (`connectors.liveRecords`) and the engine never copies it (no lease, no
   * read, no queue, no re-read). Declared by the mapping's `mode: "live"`.
   */
  live?: boolean;
  /**
   * The kind reads a list by offset: a first import that stopped at its item
   * limit is not final, every later run reads on from where it stopped. The
   * Source page then says the rest arrives in the next runs, not that it was
   * left out.
   */
  continuesAfterFirstImport?: boolean;
  /**
   * Whether the provider's connections live with the connection broker (Nango):
   * a failed run is then reported to the broker's operator as well as recorded
   * on the pod. Default true. False for a source no broker holds (a Storybook):
   * its failures stay on the pod's sync status, never sent to Nango.
   */
  brokered?: boolean;
  /**
   * Whether the scheduled tick runs this kind. Default true. False for a kind
   * whose source is handed over per run (the storybook sync runs when
   * `storybook.sync` is called, after a push), so a tick never re-reads it.
   */
  scheduled?: boolean;
}

const REGISTRY: SyncKindHandler[] = [];

/**
 * Register a provider's sync kind. Idempotent per (provider, kind) so a
 * re-import (dev HMR / repeated boot) replaces rather than duplicates.
 */
export function registerSyncKind(handler: SyncKindHandler): void {
  const idx = REGISTRY.findIndex(
    (h) => h.provider === handler.provider && h.kind === handler.kind
  );
  if (idx >= 0) REGISTRY[idx] = handler;
  else REGISTRY.push(handler);
}

export function getSyncKinds(provider: string): SyncKindHandler[] {
  return REGISTRY.filter((h) => h.provider === provider);
}

export function getSyncProviders(): string[] {
  return [...new Set(REGISTRY.map((h) => h.provider))];
}

/**
 * WHY a sync kind failed, in the pod's ONE failure vocabulary
 * (`@synap-core/types/failures`) — plus, when the capability layer knew it, the
 * place the fix is performed. This is what lets a client say "Turn on Google"
 * instead of "Try again" for a failure no retry can clear: the executor already
 * returns both, and the sync used to flatten them into a bare string.
 */
export interface SyncFailure {
  errorClass: FailureErrorClass;
  next?: CapabilityNextAction;
  /**
   * The pack-enable request filed on the owner's behalf for a `permission`
   * failure — what the owner approves to fix it (one open per pack). Absent
   * when none could be filed; the `next` link still says where to enable.
   */
  enableProposalId?: string;
  /**
   * What the person does about it: ONE remedy from the closed set
   * (`SOURCE_REMEDIES`, Sources wave 9783abbc defect 5), never the raw error.
   * Stored by the run that failed (`syncFailureRemedy`); derived the same way
   * for state written before it existed.
   */
  remedy?: SourceRemedy;
  /** `rate_limited`: when the provider said to try again (ISO). The scheduler waits until then. */
  retryAt?: string;
  /** `provider_setup`: the provider's own link to turn the missing thing on. */
  setupUrl?: string;
}

/**
 * The ONE remedy of a sync failure: its class, and whether it carries a fix
 * the person can perform (an enable link or an open enable request). A
 * refusal with no door is ours, never "ask for a permission" with nothing to
 * ask (a code skill the gate refuses).
 */
export function syncFailureRemedy(
  failure: Pick<SyncFailure, "errorClass" | "next" | "enableProposalId">
): SourceRemedy {
  return remedyOf(failure.errorClass, {
    hasDoor: !!failure.next || !!failure.enableProposalId,
  });
}

/** A provider read that did not produce data — carries the verb for the report. */
export class SyncReadError extends Error {
  constructor(
    message: string,
    readonly verbId: string,
    readonly failure: SyncFailure = { errorClass: "unknown" }
  ) {
    super(message);
    this.name = "SyncReadError";
  }
}

/**
 * Classify a capability outcome that did not produce data. Structure first —
 * the executor's own `errorClass` and next-action — and the message regex only
 * where the executor had nothing to say.
 *
 *   deny      → `permission`: the gate refused the verb (today: its pack is
 *               installed but not approved). Carries the `enable` link; a
 *               deny with neither a link nor an open request carries no door,
 *               so its remedy is ours (`syncFailureRemedy`).
 *   not_found → `target_missing`: no such verb on THIS connection's tool.
 *   error     → the executor's `errorClass`, with its `connect` block, a rate
 *               limit's `retryAt` and a provider setup's own link (read from
 *               the message here when the executor did not carry it: a code
 *               skill's failure keeps only its class and message).
 *   run with a failed envelope → the envelope's class, else `provider`.
 * `provider` = the provider the read targeted (the setup link must be on its
 * domain).
 */
export function classifySyncRead(
  cap: ExecuteCapabilityResult,
  provider?: string
): SyncFailure {
  if (cap.kind === "deny") {
    const offer = cap.enableProposal;
    return {
      errorClass: "permission",
      ...(cap.enable ? { next: cap.enable } : {}),
      ...(offer?.status === "proposed"
        ? { enableProposalId: offer.proposalId }
        : {}),
    };
  }
  if (cap.kind === "not_found") return { errorClass: "target_missing" };
  if (cap.kind === "error") {
    // A failure that arrived without its class (a code skill's in-skill
    // provider call) is classified from its text before it is called
    // unknown: a rate limit must never read as one item's own failure.
    const errorClass =
      cap.errorClass ??
      classifyFailureText(cap.message) ??
      (isConnectionAuthError(cap.message) ? "auth" : "unknown");
    const detail = dispatchFailureDetail({
      errorClass,
      message: cap.message,
      provider: cap.providerRef ?? provider,
    });
    const retryAt = cap.retryAt ?? detail.retryAt;
    const setupUrl = cap.setupUrl ?? detail.setupUrl;
    return {
      errorClass,
      ...(cap.enable ? { next: cap.enable } : {}),
      ...(retryAt ? { retryAt } : {}),
      ...(setupUrl ? { setupUrl } : {}),
    };
  }
  const env = (cap.kind === "run" ? cap.result : undefined) as
    { errorClass?: unknown; error?: unknown } | undefined;
  if (env && isFailureErrorClass(env.errorClass)) {
    return { errorClass: env.errorClass };
  }
  const message = typeof env?.error === "string" ? env.error : undefined;
  return {
    errorClass:
      classifyFailureText(message) ??
      (isConnectionAuthError(message) ? "auth" : "provider"),
  };
}

/**
 * Run ONE read verb as the connection owner, pinned to the connection, and hand
 * back its shaped result. Anything that is not a successful run THROWS — an
 * unapproved verb, a dead connection and a provider error must never read as
 * "this page was empty".
 */
export async function readVerbPage(
  ctx: Pick<
    SyncKindContext,
    "provider" | "owner" | "workspaceId" | "connectionId" | "toolId"
  >,
  verbId: string,
  parameters: Record<string, unknown>,
  /** The live read of a source: the one caller of a live source's verbs. */
  opts: { liveRead?: boolean } = {}
): Promise<Record<string, unknown>> {
  const cap = await executeCapability({
    verbId,
    parameters,
    ...(opts.liveRead ? { liveRead: true } : {}),
    // A source is only ever read: a mapping is data, so the verb it names is
    // refused at the run door unless that verb changes nothing.
    requireReadOnly: true,
    userId: ctx.owner,
    workspaceId: ctx.workspaceId,
    connectionSelector: { connectionId: ctx.connectionId },
    // Resolve the verb through THIS connection's tool, never by bare name: a
    // stale same-named skill tied to an older tool (a pre-consolidation code
    // skill) would otherwise win the name lookup and refuse the selector above.
    toolId: ctx.toolId,
    // A mirror has no one to ask, so a not-enabled pack files ONE enable
    // request for the owner to approve (deduped per pack) instead of failing
    // every tick with nothing in the review queue.
    requestEnableForOwner: true,
    // A scheduled mirror has no review surface: an unapproved verb must come
    // back as a refusal, never as a new proposal row per tick.
    suppressProposal: true,
    // One call per page per tick: keep the run event, never deposit the page
    // into recall as a fact.
    observability: "mirror",
  });
  const err = capErrorMessage(cap);
  if (err) {
    throw new SyncReadError(err, verbId, classifySyncRead(cap, ctx.provider));
  }
  if (cap.kind !== "run") {
    // `dry-run` / `proposed`: suppressProposal should make these impossible;
    // if one arrives the verb is governed in a way a mirror cannot satisfy.
    throw new SyncReadError(`${verbId} did not run (${cap.kind})`, verbId, {
      errorClass: "permission",
    });
  }
  const result = cap.result;
  if (!result || typeof result !== "object") {
    throw new SyncReadError(`${verbId} returned no result`, verbId, {
      errorClass: "provider",
    });
  }
  return result as Record<string, unknown>;
}

/** The collection a verb's responseShape declares; absent = a shape mismatch, thrown. */
export function readCollection(
  result: Record<string, unknown>,
  field: string,
  verbId: string
): unknown[] {
  const items = result[field];
  if (!Array.isArray(items)) {
    throw new SyncReadError(
      `${verbId} returned no "${field}" collection`,
      verbId
    );
  }
  return items;
}

export function readNextPageToken(
  result: Record<string, unknown>
): string | null {
  const t = result.nextPageToken;
  return typeof t === "string" && t.length > 0 ? t : null;
}
