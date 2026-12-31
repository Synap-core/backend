/**
 * A sync kind run from its DECLARED mapping (`sync-mapping.ts`): the read is the
 * mapping's verb and params, the write is its shape's writer. The kind's code
 * keeps only what is not data — a dedup policy against records another source
 * made (`findExisting`), a refresh of volatile fields (`refreshExisting`).
 *
 * Each run resolves the mapping from the connection's tool row (`ctx.toolMetadata`)
 * through `readKindMapping`, so a row that declares one is read as declared
 * and a row that declares none runs the built-in mapping.
 */

import {
  emptySyncGraph,
  mergeSyncGraph,
  type SyncGraph,
} from "./sync-graph.js";
import {
  readCollection,
  registerSyncKind,
  readVerbPage,
  SyncReadError,
  type ResolvedKindSyncConfig,
  type SyncFetchPage,
  type SyncFetchRequest,
  type SyncKindContext,
  type SyncKindHandler,
} from "./sync-kind-registry.js";
import {
  conditionHolds,
  fillParams,
  readText,
  readUsesSources,
  readKindMapping,
  registerBuiltInMapping,
  skippingRule,
  type IntakeRule,
  type MappingVariables,
  type SyncKindMapping,
  type SyncKindMappingInput,
} from "./sync-mapping.js";
import {
  isShapeSkip,
  shapeProfiles,
  skipWhenReason,
  writeShape,
  writesChannelRecords,
  type DeclaredValueTypes,
} from "./shape-writers.js";
import type { FailureErrorClass } from "@synap-core/types/failures";
import {
  SKIP_REASONS,
  intakeRuleReason,
  tallySkip,
  type SyncSkipCounts,
} from "./sync-skips.js";
import { skippedItem, type SkippedItem } from "./skip-samples.js";
import {
  DETAIL_CONCURRENCY_MAX,
  halvedConcurrency,
  paceOf,
} from "./sync-pacing.js";

/**
 * What this context runs: the mapping declared on its row (else the built-in)
 * and its connection's intake rules. An invalid declaration or invalid stored
 * rules THROW a `validation` read failure, which the runner records on the kind
 * (phase `failed`) like any other read failure.
 */
export function kindReadFor(
  ctx: Pick<
    SyncKindContext,
    "provider" | "kind" | "toolMetadata" | "connectionSync"
  >,
  builtIn: SyncKindMapping
): { mapping: SyncKindMapping; exclude: IntakeRule[] } {
  const read = readKindMapping(
    ctx.provider,
    ctx.kind,
    ctx.toolMetadata,
    ctx.connectionSync?.intake
  );
  if (read.status === "invalid") {
    throw new SyncReadError(read.message, read.verb, {
      errorClass: "validation",
    });
  }
  return read.status === "none"
    ? { mapping: builtIn, exclude: [] }
    : { mapping: read.mapping, exclude: read.exclude };
}

/** The mapping this context runs (see `kindReadFor`). */
export function mappingFor(
  ctx: Pick<
    SyncKindContext,
    "provider" | "kind" | "toolMetadata" | "connectionSync"
  >,
  builtIn: SyncKindMapping
): SyncKindMapping {
  return kindReadFor(ctx, builtIn).mapping;
}

// ── Read ────────────────────────────────────────────────────────────────────────

/** Paging across configured sources: which source, and its provider page token. */
interface SourceCursor {
  calendar: number;
  token: string | null;
}

function decodeSourceCursor(raw: string | null): SourceCursor {
  if (!raw) return { calendar: 0, token: null };
  const parsed = JSON.parse(raw) as Partial<SourceCursor>;
  return {
    calendar: typeof parsed.calendar === "number" ? parsed.calendar : 0,
    token: typeof parsed.token === "string" ? parsed.token : null,
  };
}

/** The `{variables}` a read's params may name, for one page. */
export function mappingVariables(
  ctx: Pick<SyncKindContext, "kindConfig">,
  req: SyncFetchRequest,
  pageMax: number,
  extra: {
    pageToken: string | null;
    source: string | null;
    /** An offset-paged read: the number to send (0 on the first page). */
    offset?: number;
  }
): MappingVariables {
  const sinceMs = req.since ? Date.parse(req.since) : Number.NaN;
  return {
    windowStart: req.windowStart,
    windowEnd: req.windowEnd,
    windowDays: ctx.kindConfig.windowDays,
    since: req.since,
    sinceEpochSeconds: Number.isFinite(sinceMs)
      ? Math.floor(sinceMs / 1000)
      : null,
    pageSize: Math.max(1, Math.min(req.pageSize, pageMax)),
    pageToken: extra.pageToken,
    source: extra.source,
    ...(extra.offset !== undefined ? { offset: extra.offset } : {}),
  };
}

/**
 * The offset an offset-paged read stored as its page token: a whole number,
 * else the read FAILS (a token that is not one must never restart the list at
 * 0 and write the first pages again).
 */
function offsetOfToken(token: string | null, verb: string): number {
  if (token === null) return 0;
  const offset = /^(0|[1-9]\d{0,14})$/.test(token) ? Number(token) : NaN;
  if (!Number.isSafeInteger(offset)) {
    throw new SyncReadError(
      `${verb} pages by offset but its stored page token is not a whole number: nothing was read`,
      verb,
      { errorClass: "validation" }
    );
  }
  return offset;
}

/** The verb params of one page: `params`, then on a steady run `steadyParams` over them. */
export function mappingParams(
  mapping: SyncKindMapping,
  req: SyncFetchRequest,
  vars: MappingVariables
): Record<string, unknown> {
  const params = fillParams(mapping.read.params, vars);
  if (req.mode === "steady" && !req.reread) {
    Object.assign(params, fillParams(mapping.read.steadyParams, vars));
  }
  return params;
}

/**
 * A full-content read that failed for a reason no other record would escape
 * (the verb is not there or not allowed, the connection is gone, the provider
 * asks to wait): the kind fails where the person sees it, and the run's page
 * is read again next time. Any other failure is that one record's.
 */
const DETAIL_FAILS_THE_KIND = new Set<FailureErrorClass>([
  "auth",
  "no_connection",
  "not_connected",
  "permission",
  "target_missing",
  "kind_missing",
  "transient",
  "rate_limited",
  "provider_setup",
]);

/**
 * The most full-content reads run at once (`sync-pacing.ts`). A kind's run
 * reads with its stored pace (`KindSyncState.pace`): fewer after a run the
 * provider rate-limited, and fewer again within the run after a wave that met
 * a rate limit.
 */
export const DETAIL_CONCURRENCY = DETAIL_CONCURRENCY_MAX;

/** Waits made on a rate limit or a temporary failure inside one run, before the run stops. */
const DETAIL_RETRY_WAITS_MS = [2_000, 8_000] as const;
/** The longest a run waits for a provider's Retry-After; longer, it stops and the scheduler waits. */
const DETAIL_MAX_WAIT_MS = 20_000;

/** The clock a detail read waits on (a seam: tests replace it). */
export const detailReadClock = {
  wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

/**
 * ONE record's full-content read. A rate limit or a temporary failure is
 * waited out inside the run (the provider's Retry-After when it names one
 * and it is short, else a short backoff), at most twice; then it is thrown,
 * and the kind fails where the person sees it.
 */
async function readDetailWithRetry(
  ctx: SyncKindContext,
  verb: string,
  params: Record<string, unknown>,
  onRateLimit: () => void
): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await readVerbPage(ctx, verb, params);
    } catch (err) {
      if (
        err instanceof SyncReadError &&
        err.failure.errorClass === "rate_limited"
      ) {
        onRateLimit();
      }
      const waitable =
        err instanceof SyncReadError &&
        (err.failure.errorClass === "rate_limited" ||
          err.failure.errorClass === "transient");
      if (!waitable || attempt >= DETAIL_RETRY_WAITS_MS.length) throw err;
      const retryAt = err.failure.retryAt
        ? Date.parse(err.failure.retryAt) - detailReadClock.now()
        : Number.NaN;
      const wait = Number.isNaN(retryAt)
        ? DETAIL_RETRY_WAITS_MS[attempt]!
        : Math.max(0, retryAt);
      if (wait > DETAIL_MAX_WAIT_MS) throw err;
      await detailReadClock.wait(wait);
    }
  }
}

/**
 * Each record's full-content read (`read.detail`), for the records the
 * mapping's `skipWhen` and the person's intake rules let in: a skipped record
 * costs no read. Returns the page's records with the result set under
 * `detail.into` (`{ error }` for a record whose OWN read failed: gone,
 * invalid, refused for that record).
 *
 * The reads run in waves as wide as the kind's stored pace
 * (`paceOf(state).detailConcurrency`, at most {@link DETAIL_CONCURRENCY}): a
 * wave starts only once the one before it settled, and a wave that met a rate
 * limit (even one waited out) halves the waves after it, never below one
 * read. A failure no record would escape
 * (`DETAIL_FAILS_THE_KIND`: a rate limit, a temporary failure, a dead
 * connection…) is never one record's: once it is seen, no further wave
 * starts and the page fails as a whole. Nothing of it is skipped or sampled,
 * the run keeps its position (its last checkpoint is before this page) and
 * the next run reads the page again.
 */
export async function readRecordDetails(
  ctx: SyncKindContext,
  mapping: SyncKindMapping,
  items: unknown[],
  exclude: readonly IntakeRule[]
): Promise<unknown[]> {
  if (mapping.form !== "thread") return items;
  const detail = mapping.read.detail;
  const out = [...items];
  const todo: number[] = [];
  items.forEach((item, i) => {
    if (intakeSkip(mapping, item, exclude)) return;
    if (readText(item, mapping.record.id)) todo.push(i);
  });
  let width = paceOf(ctx.connectionSync?.state).detailConcurrency;
  for (let start = 0; start < todo.length;) {
    const wave = todo.slice(start, start + width);
    start += wave.length;
    // Set by a read of this wave that met a rate limit (an object: the
    // reads set it from their own callbacks).
    const met = { rateLimit: false };
    const settled = await Promise.allSettled(
      wave.map((i) =>
        readDetailWithRetry(
          ctx,
          detail.verb,
          fillParams(detail.params, {
            id: readText(items[i], mapping.record.id)!,
          }),
          () => {
            met.rateLimit = true;
          }
        )
      )
    );
    if (met.rateLimit) width = halvedConcurrency(width);
    let fatal: unknown = null;
    settled.forEach((outcome, j) => {
      const i = wave[j]!;
      const item = items[i] as Record<string, unknown>;
      if (outcome.status === "fulfilled") {
        out[i] = { ...item, [detail.into]: outcome.value };
        return;
      }
      const err: unknown = outcome.reason;
      if (
        !(err instanceof SyncReadError) ||
        DETAIL_FAILS_THE_KIND.has(err.failure.errorClass)
      ) {
        fatal ??= err;
        return;
      }
      out[i] = { ...item, [detail.into]: { error: err.message } };
    });
    if (fatal !== null) throw fatal;
  }
  return out;
}

export async function fetchDeclaredPage(
  ctx: SyncKindContext,
  req: SyncFetchRequest,
  mapping: SyncKindMapping,
  exclude: readonly IntakeRule[] = []
): Promise<SyncFetchPage> {
  const page = await fetchListPage(ctx, req, mapping);
  // The bodies are read only by a run that writes the records.
  if (!req.records || !writesChannelRecords(mapping)) return page;
  return {
    ...page,
    items: await readRecordDetails(ctx, mapping, page.items, exclude),
  };
}

/**
 * One page of a mapping's list. `parentId` (a live read of one record's
 * items): the mapping then carries the items' read, and `{id}` is the parent.
 * A live mapping's verbs run as the live read (`liveRead`), the only run they
 * allow (`live-verbs.ts`).
 */
export async function fetchListPage(
  ctx: SyncKindContext,
  req: SyncFetchRequest,
  mapping: SyncKindMapping,
  parentId?: string
): Promise<SyncFetchPage> {
  return (await fetchListPageWithResult(ctx, req, mapping, parentId)).page;
}

/**
 * `fetchListPage`, and the verb's whole answer beside it: a reader that needs
 * a field of the answer other than the collection (a list's announced total).
 */
export async function fetchListPageWithResult(
  ctx: SyncKindContext,
  req: SyncFetchRequest,
  mapping: SyncKindMapping,
  parentId?: string
): Promise<{ page: SyncFetchPage; result: Record<string, unknown> }> {
  const read = mapping.read;
  const bySource = readUsesSources(read);
  // Unconfigured sources = one pass with NO source param (the provider default).
  const sources: (string | null)[] =
    bySource && ctx.kindConfig.sources.length > 0
      ? ctx.kindConfig.sources
      : [null];
  const cursor = bySource
    ? decodeSourceCursor(req.pageToken)
    : { calendar: 0, token: req.pageToken };

  const offset =
    read.pageBy === "offset" ? offsetOfToken(cursor.token, read.verb) : null;
  const vars = mappingVariables(ctx, req, read.pageMax, {
    pageToken: cursor.token,
    source: sources[cursor.calendar] ?? null,
    ...(offset !== null ? { offset } : {}),
  });
  if (parentId !== undefined) vars.id = parentId;
  const params = mappingParams(mapping, req, vars);
  const result =
    mapping.form === "declared" && mapping.mode === "live"
      ? await readVerbPage(ctx, read.verb, params, { liveRead: true })
      : await readVerbPage(ctx, read.verb, params);
  const items = readCollection(result, read.collection, read.verb);
  const rawNext = result[read.nextPageToken];
  const more = typeof rawNext === "string" && rawNext.length > 0;
  // By offset the field only says whether more follows (a provider's `next` is
  // a whole URL): the token is the offset after this page. An empty page ends
  // the list, so a `next` that never empties cannot loop.
  const next =
    offset !== null
      ? more && items.length > 0
        ? String(offset + Number(vars.pageSize))
        : null
      : more
        ? rawNext
        : null;

  if (!bySource) return { page: { items, nextPageToken: next }, result };
  // The cursor names the source as well as its page, byte-compatible with the
  // tokens checkpointed before mappings were declared.
  let nextPageToken: string | null = null;
  if (next) {
    nextPageToken = JSON.stringify({ calendar: cursor.calendar, token: next });
  } else if (cursor.calendar + 1 < sources.length) {
    nextPageToken = JSON.stringify({
      calendar: cursor.calendar + 1,
      token: null,
    });
  }
  return { page: { items, nextPageToken }, result };
}

// ── Write ───────────────────────────────────────────────────────────────────────

/** What ONE record becomes under a mapping and a connection's intake rules. */
export type IntakeOutcome =
  /** The person's rule skipped it: nothing is written, nothing is emitted. */
  | { outcome: "rule"; rule: IntakeRule }
  /** The mapping skipped it (its `skipWhen`, or its writer found nothing to write). */
  | { outcome: "mapping"; skip: string }
  | { outcome: "in"; graph: SyncGraph };

/**
 * The ONE order every record goes through: the mapping's `skipWhen` (the
 * author's), then the person's intake rules, then the shape writer. Rules act
 * BEFORE the write; a reaction (an automation) acts after it.
 */
export function intakeOutcome(
  mapping: SyncKindMapping,
  item: unknown,
  provider: string,
  exclude: readonly IntakeRule[],
  valueTypes?: DeclaredValueTypes
): IntakeOutcome {
  const skipped = intakeSkip(mapping, item, exclude);
  if (skipped) return skipped;
  const written = writeShape(mapping, item, provider, valueTypes);
  if (isShapeSkip(written)) return { outcome: "mapping", skip: written.skip };
  if (
    written.graph.entities.length === 0 &&
    !(written.graph.records?.length ?? 0)
  ) {
    return { outcome: "mapping", skip: SKIP_REASONS.nothingToWrite };
  }
  return { outcome: "in", graph: written.graph };
}

/** The first two steps of `intakeOutcome`: the author's `skipWhen`, then the person's rules. */
function intakeSkip(
  mapping: SyncKindMapping,
  item: unknown,
  exclude: readonly IntakeRule[]
): Exclude<IntakeOutcome, { outcome: "in" }> | null {
  const authored = mapping.record.skipWhen.find((c) => conditionHolds(item, c));
  if (authored) return { outcome: "mapping", skip: skipWhenReason(authored) };
  const rule = skippingRule(exclude, item);
  if (rule) return { outcome: "rule", rule };
  return null;
}

export function mapDeclaredItems(
  mapping: SyncKindMapping,
  items: unknown[],
  provider: string,
  exclude: readonly IntakeRule[] = [],
  valueTypes?: DeclaredValueTypes
): ReturnType<SyncKindHandler["mapItems"]> {
  const graph = emptySyncGraph();
  const counts = { skipped: 0, skippedBy: {} as SyncSkipCounts };
  const skippedByRule: Record<string, number> = {};
  // Each whole item skipped, under the reason it is counted by: the run
  // keeps the newest of them per reason (`mergeSkipSamples`).
  const skippedItems: SkippedItem[] = [];
  for (const item of items) {
    const result = intakeOutcome(mapping, item, provider, exclude, valueTypes);
    if (result.outcome === "in") {
      mergeSyncGraph(graph, result.graph);
      continue;
    }
    const reason =
      result.outcome === "mapping"
        ? result.skip
        : intakeRuleReason(result.rule.key);
    tallySkip(counts, reason);
    const sample = skippedItem(mapping, item, reason);
    if (sample) skippedItems.push(sample);
    if (result.outcome === "rule") {
      skippedByRule[result.rule.key] =
        (skippedByRule[result.rule.key] ?? 0) + 1;
    }
  }
  return {
    graph,
    ...counts,
    ...(Object.keys(skippedByRule).length > 0 ? { skippedByRule } : {}),
    ...(skippedItems.length > 0 ? { skippedItems } : {}),
  };
}

/** One record of a dry run: its id in the provider and what it would become. */
export interface IntakeTrialItem {
  externalId: string | null;
  outcome: "in" | "mapping" | "rule";
  ruleKey?: string;
}

export interface IntakeTrial {
  /** Records read. */
  read: number;
  /** Records that would be written. */
  comeIn: number;
  /** Records the mapping itself skips (not the person's rules). */
  skippedByMapping: number;
  /** Per rule key: records that rule would skip (the first rule that holds). */
  skippedByRule: Record<string, number>;
  items: IntakeTrialItem[];
}

/**
 * The dry run of a connection's intake rules over records already read: what
 * would come in and what each rule would skip, through the SAME order the
 * runner applies (`intakeOutcome`). Pure: it writes nothing.
 */
export function trialIntake(
  mapping: SyncKindMapping,
  items: unknown[],
  provider: string,
  exclude: readonly IntakeRule[]
): IntakeTrial {
  const trial: IntakeTrial = {
    read: items.length,
    comeIn: 0,
    skippedByMapping: 0,
    skippedByRule: Object.fromEntries(exclude.map((r) => [r.key, 0])),
    items: [],
  };
  for (const item of items) {
    const result = intakeOutcome(mapping, item, provider, exclude);
    const externalId = readText(item, mapping.record.id) ?? null;
    if (result.outcome === "in") trial.comeIn += 1;
    else if (result.outcome === "mapping") trial.skippedByMapping += 1;
    else {
      const key = result.rule.key;
      trial.skippedByRule[key] = (trial.skippedByRule[key] ?? 0) + 1;
    }
    trial.items.push({
      externalId,
      outcome: result.outcome,
      ...(result.outcome === "rule" ? { ruleKey: result.rule.key } : {}),
    });
  }
  return trial;
}

// ── Registration ────────────────────────────────────────────────────────────────

export interface DeclaredSyncKind extends Pick<
  SyncKindHandler,
  "findExisting" | "refreshExisting" | "brokered" | "scheduled"
> {
  provider: string;
  kind: string;
  defaults: ResolvedKindSyncConfig;
  /** The mapping the kind runs when its tool row declares none. */
  builtIn: SyncKindMappingInput;
}

/** Register a kind whose read and write come from its declared mapping. */
export function registerDeclaredSyncKind(
  decl: DeclaredSyncKind
): SyncKindHandler {
  const builtIn = registerBuiltInMapping(
    decl.provider,
    decl.kind,
    decl.builtIn
  );
  const handler: SyncKindHandler = {
    provider: decl.provider,
    kind: decl.kind,
    defaults: decl.defaults,
    ...shapeProfiles(builtIn),
    // A declared mapping keeps the built-in's form, so this holds for the row.
    ...(writesChannelRecords(builtIn) ? { writesRecords: true } : {}),
    ...(decl.findExisting ? { findExisting: decl.findExisting } : {}),
    ...(decl.refreshExisting ? { refreshExisting: decl.refreshExisting } : {}),
    ...(decl.brokered !== undefined ? { brokered: decl.brokered } : {}),
    ...(decl.scheduled !== undefined ? { scheduled: decl.scheduled } : {}),
    // async: an invalid declaration rejects the page, as a failed read does.
    fetchPage: async (ctx, req) => {
      const { mapping, exclude } = kindReadFor(ctx, builtIn);
      return fetchDeclaredPage(ctx, req, mapping, exclude);
    },
    mapItems: (items, ctx) => {
      const { mapping, exclude } = ctx
        ? kindReadFor(ctx, builtIn)
        : { mapping: builtIn, exclude: [] };
      return mapDeclaredItems(
        mapping,
        items,
        ctx?.provider ?? decl.provider,
        exclude
      );
    },
  };
  registerSyncKind(handler);
  return handler;
}
