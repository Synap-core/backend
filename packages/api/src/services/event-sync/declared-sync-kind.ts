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

import { emptySyncGraph, mergeSyncGraph } from "./sync-graph.js";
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
  fillParams,
  readUsesSources,
  readKindMapping,
  registerBuiltInMapping,
  type MappingVariables,
  type SyncKindMapping,
  type SyncKindMappingInput,
} from "./sync-mapping.js";
import { isShapeSkip, shapeProfiles, writeShape } from "./shape-writers.js";
import { SKIP_REASONS, tallySkip, type SyncSkipCounts } from "./sync-skips.js";

/**
 * The mapping this context runs: declared on its row, else the built-in. An
 * invalid declaration THROWS a `validation` read failure, which the runner
 * records on the kind (phase `failed`) like any other read failure.
 */
export function mappingFor(
  ctx: Pick<SyncKindContext, "provider" | "kind" | "toolMetadata">,
  builtIn: SyncKindMapping
): SyncKindMapping {
  const read = readKindMapping(ctx.provider, ctx.kind, ctx.toolMetadata);
  if (read.status === "invalid") {
    throw new SyncReadError(read.message, read.verb, {
      errorClass: "validation",
    });
  }
  return read.status === "none" ? builtIn : read.mapping;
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
  extra: { pageToken: string | null; source: string | null }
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
  };
}

/** The verb params of one page: `params`, then on a steady run `steadyParams` over them. */
export function mappingParams(
  mapping: SyncKindMapping,
  req: SyncFetchRequest,
  vars: MappingVariables
): Record<string, unknown> {
  const params = fillParams(mapping.read.params, vars);
  if (req.mode === "steady") {
    Object.assign(params, fillParams(mapping.read.steadyParams, vars));
  }
  return params;
}

export async function fetchDeclaredPage(
  ctx: SyncKindContext,
  req: SyncFetchRequest,
  mapping: SyncKindMapping
): Promise<SyncFetchPage> {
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

  const vars = mappingVariables(ctx, req, read.pageMax, {
    pageToken: cursor.token,
    source: sources[cursor.calendar] ?? null,
  });
  const result = await readVerbPage(
    ctx,
    read.verb,
    mappingParams(mapping, req, vars)
  );
  const items = readCollection(result, read.collection, read.verb);
  const rawNext = result[read.nextPageToken];
  const next =
    typeof rawNext === "string" && rawNext.length > 0 ? rawNext : null;

  if (!bySource) return { items, nextPageToken: next };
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
  return { items, nextPageToken };
}

// ── Write ───────────────────────────────────────────────────────────────────────

export function mapDeclaredItems(
  mapping: SyncKindMapping,
  items: unknown[],
  provider: string
): ReturnType<SyncKindHandler["mapItems"]> {
  const graph = emptySyncGraph();
  const counts = { skipped: 0, skippedBy: {} as SyncSkipCounts };
  for (const item of items) {
    const written = writeShape(mapping, item, provider);
    if (isShapeSkip(written)) tallySkip(counts, written.skip);
    else if (written.graph.entities.length === 0) {
      tallySkip(counts, SKIP_REASONS.nothingToWrite);
    } else mergeSyncGraph(graph, written.graph);
  }
  return { graph, ...counts };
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
    ...(decl.findExisting ? { findExisting: decl.findExisting } : {}),
    ...(decl.refreshExisting ? { refreshExisting: decl.refreshExisting } : {}),
    ...(decl.brokered !== undefined ? { brokered: decl.brokered } : {}),
    ...(decl.scheduled !== undefined ? { scheduled: decl.scheduled } : {}),
    // async: an invalid declaration rejects the page, as a failed read does.
    fetchPage: async (ctx, req) =>
      fetchDeclaredPage(ctx, req, mappingFor(ctx, builtIn)),
    mapItems: (items, ctx) =>
      mapDeclaredItems(
        ctx ? mappingFor(ctx, builtIn) : builtIn,
        items,
        ctx?.provider ?? decl.provider
      ),
  };
  registerSyncKind(handler);
  return handler;
}
