/**
 * The MEMBER pass of a kept record kind: after a run lists the parents (a
 * playlist), it reads the records each lists inside it (its songs), lands them
 * as records of their own kind, and links each to its parent in order
 * (`member-edges.ts`).
 *
 * Declared, not coded: `read.items` of the parent's mapping (`keptItems`,
 * `sync-mapping.ts`) says which verb lists the members, which kind and fields
 * each member is, and the link type. Nothing here knows what they are.
 *
 * What a run does, in this order, per parent listed in this run:
 *   1. a finished read waiting for its proof (`verify`): when the parent still
 *      shows the same change token as the read, the members that read did not
 *      see are marked gone (`markMembersGone`); a changed token drops the
 *      proof, nothing is marked, and the parent is read again;
 *   2. an unchanged parent (same change token as the last one fully read)
 *      costs NOTHING: no member is read;
 *   3. else the members are read, a page at a time, from the offset the last
 *      stopped read reached (a read started under another token restarts at 0
 *      in a new generation): each page lands its members as the member kind's
 *      records (by link, then by universal code, else created; one already
 *      known is linked, never refreshed), links them with their positions, and
 *      only then checkpoints its offset. A page read twice changes nothing.
 *
 * Gone-marking needs three proofs: the read reached the last page, the raw
 * items it counted equal the total the service announced (`items.total`), and
 * the NEXT listing still shows the same change token. A failed read, a
 * partial one, an empty answer with a total above zero, a token that moved
 * never mark anything. Without a declared total or token nothing is ever
 * marked.
 *
 * Rules kept here: at most {@link MEMBER_RUN_ITEM_LIMIT} raw items are read
 * per run; a member of the page that the rule does not let this connection
 * write stops the pass at that page (nothing is written past the gate, the
 * offset stays); a read failure of one parent never stops the others, a rate
 * limit or a dead connection stops the pass and keeps the offset; the link
 * type must be declared where the links land, else the pass alone fails with
 * that reason and the parents keep syncing; positions count the items that
 * were skipped, so the order of the others stays true.
 */

import { getDb } from "@synap/database";
import { EXPOSURE_RELATION_TYPES } from "../../utils/project-scope.js";
import {
  isBuiltinRelationType,
  listEffectiveRelationTypes,
} from "../../utils/relation-types.js";
import { fetchListPageWithResult } from "./declared-sync-kind.js";
import {
  recordKindLookup,
  resolveLanding,
  syncKindsFor,
} from "./declared-record-kinds.js";
import {
  declaredRecordRef,
  isShapeSkip,
  writeDeclaredRecordShape,
} from "./shape-writers.js";
import { markMembersGone, writeMemberPage } from "./member-edges.js";
import { emptySyncGraph, mergeSyncGraph } from "./sync-graph.js";
import { SyncReadError } from "./sync-kind-registry.js";
import type {
  ResolvedKindSyncConfig,
  SyncCounts,
  SyncFailure,
  SyncKindContext,
  SyncKindHandler,
} from "./sync-kind-registry.js";
import {
  readKindMapping,
  readPath,
  readText,
  type DeclaredRecordMapping,
  type KeptItems,
} from "./sync-mapping.js";
import { readConnectionSync } from "./sync-state-store.js";
import type { KindSyncState } from "./sync-state-store.js";
import type { SyncProfileCounts } from "./sync-kind-registry.js";
import type { SyncWriteGate } from "./connection-sync.js";

/** The most raw members one run reads, across all its parents (kind to the service's limits). */
export const MEMBER_RUN_ITEM_LIMIT = 1_000;
/** A complete read that never counts the announced total this many times in a row stops being repeated. */
const MISMATCHES_BEFORE_SETTLING = 3;

/** One parent's progress, kept in the sync state of the parent's kind. */
export interface MemberProgress {
  /** The last generation a read of this parent used. */
  gen: number;
  /** The change token of the last read that was complete (and, if provable, proven). */
  done?: string | null;
  /**
   * A read in progress or stopped: where it resumes. A read is never
   * abandoned when the parent's token moves under it (a long parent that
   * changes would restart for ever and eat the whole budget): it is marked
   * `tainted` and finished from its offset. A tainted read proves nothing:
   * it leaves no `verify` and no `done`, so the parent is read again later,
   * and it stays tainted even if the token returns to its first value.
   */
  read?: {
    token: string | null;
    gen: number;
    offset: number;
    seen: number;
    tainted?: true;
  };
  /** When the last read of this parent ended (ISO): the least recently finished goes first. */
  finishedAt?: string;
  /** A complete, counted read waiting for the next listing to show the same token. */
  verify?: { token: string; gen: number };
  /** Complete reads in a row whose count was not the announced total. */
  mismatches?: number;
  error?: string | null;
}

export interface MemberState {
  /**
   * The space the member links live in (`linkSpaceOf`), chosen by the first
   * pass and kept: links are unique per space, so another space on a later run
   * would write every link a second time beside the old one.
   */
  linkSpace?: string | null;
  parents: Record<string, MemberProgress>;
  /** The pass could not run (or was stopped): its named reason. Parents are unaffected. */
  error?: string | null;
  failure?: SyncFailure | null;
  lastRunAt?: string;
  lastRun?: {
    parents: number;
    read: number;
    created: number;
    linked: number;
    gone: number;
    held: number;
    skipped: number;
  };
}

/** What a kept kind's mapping says about its members, or null when it declares none. */
export interface MemberPlan {
  mapping: DeclaredRecordMapping;
  items: KeptItems;
}

export function memberPlanOf(
  ctx: Pick<
    SyncKindContext,
    "provider" | "kind" | "toolMetadata" | "connectionSync"
  >
): MemberPlan | null {
  const read = readKindMapping(
    ctx.provider,
    ctx.kind,
    ctx.toolMetadata,
    ctx.connectionSync?.intake
  );
  if (read.status !== "declared") return null;
  const { mapping } = read;
  if (mapping.form !== "declared" || mapping.mode !== "keep") return null;
  const items = mapping.read.items;
  if (!items || !("linkType" in items)) return null;
  return { mapping, items };
}

/** A parent a run listed and landed: what the pass needs to read its members. */
export interface ListedParent {
  /** The provider's id of the parent (`{id}` of the members' read). */
  id: string;
  entityId: string;
  /** The parent's change token as listed; null = none declared or none present. */
  token: string | null;
}

/** The parents of a page of raw items that landed (a skipped or held one is absent). */
export function listedParents(
  plan: MemberPlan,
  rawItems: readonly unknown[],
  entityIds: ReadonlyMap<string, string>
): ListedParent[] {
  const out: ListedParent[] = [];
  for (const raw of rawItems) {
    const id = readText(raw, plan.mapping.record.id);
    if (!id) continue;
    const entityId = entityIds.get(
      declaredRecordRef(plan.mapping.record.kind, id)
    );
    if (!entityId) continue;
    const token = plan.items.changeToken
      ? (scalarText(readPath(raw, plan.items.changeToken)) ?? null)
      : null;
    out.push({ id, entityId, token });
  }
  return out;
}

function scalarText(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/** The announced total of the members' answer: a whole number, else none (never guessed). */
function announcedTotal(
  result: Record<string, unknown>,
  path: string | undefined
): number | null {
  if (!path) return null;
  const v = readPath(result, path);
  const n =
    typeof v === "number" ? v : typeof v === "string" ? Number(v.trim()) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** What the pass borrows from the runner (injected: the runner imports this file). */
export interface MemberEnv {
  upsertSyncGraph: (
    graph: ReturnType<typeof emptySyncGraph>,
    handlers: SyncKindHandler[],
    ctx: SyncKindContext,
    gate: SyncWriteGate
  ) => Promise<{
    created: number;
    merged: number;
    byProfile: SyncProfileCounts;
    deferred: ReturnType<typeof emptySyncGraph>;
    entityIds: ReadonlyMap<string, string>;
  }>;
  makeWriteGate: (ctx: SyncKindContext) => SyncWriteGate;
  createEdge: (
    ctx: SyncKindContext,
    edge: {
      sourceId: string;
      targetId: string;
      type: string;
      metadata?: Record<string, unknown>;
    }
  ) => Promise<string>;
  classifyKindFailure: (err: unknown) => {
    message: string;
    failure: SyncFailure;
  };
  resolveKindConfig: (handler: SyncKindHandler) => ResolvedKindSyncConfig;
  patchKindState: (
    ctx: SyncKindContext,
    patch: KindSyncState
  ) => Promise<boolean>;
}

/** The run the pass belongs to. */
export interface MemberRun {
  ctx: SyncKindContext;
  state: KindSyncState;
  counts: SyncCounts;
  renew(): Promise<void>;
}

/** Failures every parent would meet: the pass stops, the offset stays. */
const STOPS_THE_PASS = new Set([
  "rate_limited",
  "auth",
  "no_connection",
  "not_connected",
  "permission",
  "provider_setup",
]);

/** Link types a member pass never writes: they grant access or are the dependency edge. */
const REFUSED_LINK_TYPES: readonly string[] = [
  ...EXPOSURE_RELATION_TYPES,
  "blocks",
  "depends_on",
];

/**
 * Where the member links live: the space the parents land in; for a POD-WIDE
 * parent kind (it lands in no space), the space its records are filed for,
 * which is the one that declares the link type and whose members read the
 * parents. Null: the kind has no single home, and only a pod-wide link type
 * can join its members.
 */
function linkSpaceOf(run: MemberRun): string | null {
  const kept = run.state.members?.linkSpace;
  if (kept !== undefined) return kept;
  return run.ctx.workspaceId ?? run.ctx.landing?.homeWorkspaceId ?? null;
}

interface MemberSide {
  handler: SyncKindHandler;
  ctx: SyncKindContext;
  gate: SyncWriteGate;
  mapping: DeclaredRecordMapping;
}

/**
 * The member kind's side, resolved once per run: its handler (the row must
 * declare it), its landing space, that it is switched on, and the link type.
 * Throws a `SyncReadError` that names what is wrong; the pass records it.
 */
async function resolveSide(
  run: MemberRun,
  plan: MemberPlan,
  env: MemberEnv,
  linkSpace: string | null
): Promise<MemberSide> {
  const { items } = plan;
  const verb = items.read.verb;
  const fail = (message: string) =>
    new SyncReadError(message, verb, { errorClass: "validation" });
  const kind = items.record.kind;
  const memberKey = `record.${kind}`;
  if (REFUSED_LINK_TYPES.includes(items.linkType)) {
    throw fail(
      `The link type "${items.linkType}" cannot join members: no member was read`
    );
  }
  const handler = syncKindsFor(run.ctx.provider, run.ctx.toolMetadata).find(
    (h) => h.kind === memberKey
  );
  if (!handler) {
    throw fail(
      `${run.ctx.provider} lists "${kind}" inside ${plan.mapping.record.kind}, but declares no ${memberKey} to land them: no member was read`
    );
  }
  const record = (
    await readConnectionSync(run.ctx.toolId, run.ctx.connectionId)
  ).get(memberKey);
  if (
    !env.resolveKindConfig(handler).enabled ||
    record?.state.paused === true
  ) {
    throw fail(
      `The "${kind}" records of ${run.ctx.provider} are paused or switched off, so the "${kind}" inside ${plan.mapping.record.kind} were not read`
    );
  }
  // The mapping the member kind lands by: its own record, read by the members' verb.
  const mapping = {
    ...plan.mapping,
    read: items.read,
    record: items.record,
  } as unknown as DeclaredRecordMapping;
  const ctx: SyncKindContext = {
    ...run.ctx,
    kind: memberKey,
    workspaceId: run.ctx.toolWorkspaceId ?? null,
    connectionSync: record,
    landing: undefined,
  };
  const landing = await resolveLanding(ctx, mapping);
  ctx.workspaceId = landing.workspaceId;
  ctx.landing = landing;
  if (
    linkSpace !== null &&
    !(await recordKindLookup.canWrite(run.ctx.owner, linkSpace))
  ) {
    throw new SyncReadError(
      `The owner of this ${run.ctx.provider} connection cannot write in the space that holds the ${plan.mapping.record.kind} links: no member was read`,
      verb,
      { errorClass: "permission" }
    );
  }
  // The link type must be declared where the links land.
  const types = await listEffectiveRelationTypes(await getDb(), linkSpace);
  if (
    !isBuiltinRelationType(items.linkType) &&
    !types.some((t) => t.slug === items.linkType)
  ) {
    throw fail(
      `The link type "${items.linkType}" is not declared where the ${plan.mapping.record.kind} links land: no member was read`
    );
  }
  return {
    // A song already known is linked, never refreshed.
    handler: { ...handler, refreshExisting: undefined },
    ctx,
    gate: env.makeWriteGate(ctx),
    mapping,
  };
}

export interface MemberPassResult {
  /** A failure that stops the kind too (a rate limit): rethrown by the runner after the parents are saved. */
  stop: unknown;
  /** Member records created or matched by this pass, per kind. */
  byProfile: SyncProfileCounts;
}

/**
 * Run the member pass for the parents this run listed and landed. Never
 * throws for what concerns the members alone (it records it in the state's
 * `members`); `stop` carries a failure the whole connection shares.
 */
export async function runMemberPass(
  run: MemberRun,
  plan: MemberPlan,
  listed: readonly ListedParent[],
  parentGate: SyncWriteGate,
  env: MemberEnv
): Promise<MemberPassResult> {
  const result: MemberPassResult = { stop: null, byProfile: {} };
  const linkSpace = linkSpaceOf(run);
  const linkCtx: SyncKindContext = { ...run.ctx, workspaceId: linkSpace };
  const state: MemberState = {
    ...(run.state.members?.linkSpace !== undefined
      ? { linkSpace: run.state.members.linkSpace }
      : {}),
    parents: { ...(run.state.members?.parents ?? {}) },
  };
  const stats = {
    parents: 0,
    read: 0,
    created: 0,
    linked: 0,
    gone: 0,
    held: 0,
    skipped: 0,
  };
  const save = () => env.patchKindState(run.ctx, { members: state });

  let side: MemberSide;
  try {
    side = await resolveSide(run, plan, env, linkSpace);
  } catch (err) {
    const { message, failure } = env.classifyKindFailure(err);
    state.error = message;
    state.failure = failure;
    await save();
    return result;
  }
  state.error = null;
  state.failure = null;

  const { items } = plan;
  const type = items.linkType;
  let budget = MEMBER_RUN_ITEM_LIMIT;
  let held: string | null = null;
  const pageSize = items.read.pageMax;
  state.linkSpace = linkSpace;
  const edgeScope = {
    workspaceId: linkSpace,
    owner: run.ctx.owner,
    connectionId: run.ctx.connectionId,
  };

  // Due parents in turn: a read in progress first, then the never read, then
  // the least recently finished (one that just ended, tainted or not, goes to
  // the back), so a parent that never ends cannot starve the others.
  const rank = (parent: ListedParent): [number, string] => {
    const known = state.parents[parent.id];
    if (known?.read) return [0, ""];
    if (!known || (known.gen === 0 && !known.finishedAt)) return [1, ""];
    return [2, known.finishedAt ?? ""];
  };
  const turn = listed
    .map((parent, i) => ({ parent, i, r: rank(parent) }))
    .sort(
      (a, b) =>
        a.r[0] - b.r[0] ||
        (a.r[1] < b.r[1] ? -1 : a.r[1] > b.r[1] ? 1 : 0) ||
        a.i - b.i
    )
    .map((x) => x.parent);

  parents: for (const parent of turn) {
    if (result.stop !== null || held !== null) break;
    const p: MemberProgress = { ...(state.parents[parent.id] ?? { gen: 0 }) };
    state.parents[parent.id] = p;
    stats.parents += 1;

    // 1. A finished read waiting for the listing that proves it.
    if (p.verify) {
      const proven = parent.token !== null && p.verify.token === parent.token;
      if (proven) {
        if (!(await parentGate("relation", "update"))) {
          held = `The rule of this connection does not let it mark members as gone: ${plan.mapping.record.kind} members wait`;
          break;
        }
        stats.gone += await markMembersGone({
          parentId: parent.entityId,
          type,
          ...edgeScope,
          gen: p.verify.gen,
        });
        p.done = parent.token;
        delete p.verify;
        await save();
        continue;
      }
      // The parent changed since the read: nothing is marked, it is read again.
      delete p.verify;
    }

    // 2. Unchanged since the last complete read: nothing to read.
    let read = p.read;
    if (read) {
      // Finished from its offset, never abandoned; a moved token taints it.
      if (read.token !== parent.token) read.tainted = true;
    } else {
      if (parent.token !== null && p.done === parent.token) continue;
      if (budget <= 0) continue;
      // A new read: what the last complete one proved no longer holds.
      delete p.done;
      read = { token: parent.token, gen: p.gen + 1, offset: 0, seen: 0 };
    }
    p.gen = read.gen;
    p.read = read;

    // 3. Read its members, a page at a time.
    for (;;) {
      if (budget <= 0) {
        await save();
        continue parents;
      }
      await run.renew();
      const offset = read.offset;
      let fetched: Awaited<ReturnType<typeof fetchListPageWithResult>>;
      try {
        fetched = await fetchListPageWithResult(
          run.ctx,
          {
            mode: "initial",
            since: null,
            windowStart: new Date().toISOString(),
            windowEnd: new Date().toISOString(),
            pageToken: offset === 0 ? null : String(offset),
            pageSize,
          },
          { ...plan.mapping, read: items.read } as DeclaredRecordMapping,
          parent.id
        );
      } catch (err) {
        const { message, failure } = env.classifyKindFailure(err);
        p.error = message;
        await save();
        if (STOPS_THE_PASS.has(failure.errorClass)) {
          result.stop = err;
          state.error = message;
          state.failure = failure;
          break parents;
        }
        continue parents;
      }
      const { page, result: answer } = fetched;
      budget -= Math.max(1, page.items.length);

      // The page's members: their records, and each one's positions.
      const graph = emptySyncGraph();
      const positions = new Map<string, number[]>();
      page.items.forEach((item, i) => {
        const written = writeDeclaredRecordShape(
          side.mapping,
          item,
          run.ctx.provider,
          side.ctx.landing?.valueTypes
        );
        if (isShapeSkip(written)) {
          stats.skipped += 1;
          return;
        }
        mergeSyncGraph(graph, written.graph);
        const ref = written.graph.entities[0]!.ref;
        positions.set(ref, [...(positions.get(ref) ?? []), offset + i]);
      });
      stats.read += page.items.length;

      let entityIds: ReadonlyMap<string, string> = new Map();
      let pageHeld = 0;
      if (graph.entities.length > 0) {
        const landed = await env.upsertSyncGraph(
          graph,
          [side.handler],
          side.ctx,
          side.gate
        );
        entityIds = landed.entityIds;
        pageHeld += landed.deferred.entities.length;
        for (const [slug, t] of Object.entries(landed.byProfile)) {
          const into = (result.byProfile[slug] ??= { created: 0, merged: 0 });
          into.created += t.created;
          into.merged += t.merged;
        }
      }
      const members = [...positions].flatMap(([ref, at]) => {
        const entityId = entityIds.get(ref);
        return entityId ? [{ entityId, positions: at }] : [];
      });
      if (members.length > 0) {
        const wrote = await writeMemberPage({
          parentId: parent.entityId,
          type,
          ...edgeScope,
          gen: read.gen,
          members,
          may: {
            create: () => parentGate("relation", "create"),
            stamp: () => parentGate("relation", "update"),
          },
          createEdge: (targetId, metadata) =>
            env.createEdge(linkCtx, {
              sourceId: parent.entityId,
              targetId,
              type,
              metadata,
            }),
        });
        stats.created += wrote.created;
        stats.linked += wrote.created + wrote.stamped + wrote.unchanged;
        pageHeld += wrote.held;
      }
      if (pageHeld > 0) {
        // Nothing past the gate: the offset stays, a later run reads this page again.
        stats.held += pageHeld;
        held = `The rule of this connection does not let it write ${pageHeld} of the "${items.record.kind}" in ${plan.mapping.record.kind}: they wait for a rule that allows it`;
        p.read = read;
        break parents;
      }

      // The page is landed: its offset is checkpointed.
      read.seen += page.items.length;
      const next = page.nextPageToken;
      read.offset = next !== null ? Number(next) : offset + page.items.length;
      if (next !== null) {
        p.error = null;
        await save();
        continue;
      }

      // The last page.
      const total = announcedTotal(answer, items.total);
      delete p.read;
      p.error = null;
      p.finishedAt = new Date().toISOString();
      if (read.tainted) {
        // The parent moved while this was read: its order may mix two states.
        // It proves nothing and is read again.
      } else if (read.token !== null && total !== null) {
        if (read.seen === total) {
          p.mismatches = 0;
          p.verify = { token: read.token, gen: read.gen };
        } else {
          // Counted another number than announced: nothing is marked. Read it
          // again next run, unless it keeps happening (then it is left until it changes).
          p.mismatches = (p.mismatches ?? 0) + 1;
          p.error = `Counted ${read.seen} members, ${total} announced`;
          if (p.mismatches >= MISMATCHES_BEFORE_SETTLING) {
            p.done = read.token;
          }
        }
      } else {
        p.done = read.token;
      }
      await save();
      break;
    }
  }

  if (held !== null) {
    state.error = held;
    state.failure = { errorClass: "validation" };
  }
  state.lastRunAt = new Date().toISOString();
  state.lastRun = stats;
  await save();
  return result;
}
