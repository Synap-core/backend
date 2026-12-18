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
} from "./shape-writers.js";
import {
  SKIP_REASONS,
  intakeRuleReason,
  tallySkip,
  type SyncSkipCounts,
} from "./sync-skips.js";

/**
 * What this context runs: the mapping declared on its row (else the built-in)
 * and its connection's intake rules. An invalid declaration or invalid stored
 * rules THROW a `validation` read failure, which the runner records on the kind
 * (phase `failed`) like any other read failure.
 */
export function kindReadFor(
  ctx: Pick<
    SyncKindContext,
    "provider" | "kind" | "toolMetadata" | "connectionId"
  >,
  builtIn: SyncKindMapping
): { mapping: SyncKindMapping; exclude: IntakeRule[] } {
  const read = readKindMapping(
    ctx.provider,
    ctx.kind,
    ctx.toolMetadata,
    ctx.connectionId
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
    "provider" | "kind" | "toolMetadata" | "connectionId"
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
  exclude: readonly IntakeRule[]
): IntakeOutcome {
  const authored = mapping.record.skipWhen.find((c) => conditionHolds(item, c));
  if (authored) return { outcome: "mapping", skip: skipWhenReason(authored) };
  const rule = skippingRule(exclude, item);
  if (rule) return { outcome: "rule", rule };
  const written = writeShape(mapping, item, provider);
  if (isShapeSkip(written)) return { outcome: "mapping", skip: written.skip };
  if (written.graph.entities.length === 0) {
    return { outcome: "mapping", skip: SKIP_REASONS.nothingToWrite };
  }
  return { outcome: "in", graph: written.graph };
}

export function mapDeclaredItems(
  mapping: SyncKindMapping,
  items: unknown[],
  provider: string,
  exclude: readonly IntakeRule[] = []
): ReturnType<SyncKindHandler["mapItems"]> {
  const graph = emptySyncGraph();
  const counts = { skipped: 0, skippedBy: {} as SyncSkipCounts };
  const skippedByRule: Record<string, number> = {};
  for (const item of items) {
    const result = intakeOutcome(mapping, item, provider, exclude);
    if (result.outcome === "in") {
      mergeSyncGraph(graph, result.graph);
    } else if (result.outcome === "mapping") {
      tallySkip(counts, result.skip);
    } else {
      tallySkip(counts, intakeRuleReason(result.rule.key));
      skippedByRule[result.rule.key] =
        (skippedByRule[result.rule.key] ?? 0) + 1;
    }
  }
  return Object.keys(skippedByRule).length > 0
    ? { graph, ...counts, skippedByRule }
    : { graph, ...counts };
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
    ...(decl.findExisting ? { findExisting: decl.findExisting } : {}),
    ...(decl.refreshExisting ? { refreshExisting: decl.refreshExisting } : {}),
    ...(decl.brokered !== undefined ? { brokered: decl.brokered } : {}),
    ...(decl.scheduled !== undefined ? { scheduled: decl.scheduled } : {}),
    // async: an invalid declaration rejects the page, as a failed read does.
    fetchPage: async (ctx, req) =>
      fetchDeclaredPage(ctx, req, mappingFor(ctx, builtIn)),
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
