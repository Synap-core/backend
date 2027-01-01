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
 * per run, in turns ({@link PARENT_TURN_ITEM_LIMIT} per parent while others
 * wait; the never read first); a parent the person deleted in the pod is not
 * read; a member of the page that the rule does not let this connection
 * write stops the pass at that page (nothing is written past the gate, the
 * offset stays); a page of one parent that fails (its read or its write) never
 * stops the others, and that parent goes last next time; a rate limit or a
 * dead connection stops the pass and keeps the offset; the link
 * type must be declared where the links land, else the pass alone fails with
 * that reason and the parents keep syncing; positions count the items that
 * were skipped, so the order of the others stays true.
 */

import { keepConnectionRecordsPrivate } from "./private-landing.js";
import { and, entities, getDb, inArray, isNotNull } from "@synap/database";
import { createLogger } from "@synap-core/core";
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
import {
  countPlaces,
  markMembersGone,
  writeMemberPage,
} from "./member-edges.js";
import type {
  MemberPlan,
  MemberProgress,
  MemberState,
} from "./member-progress.js";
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
  readPath,
  readText,
  type DeclaredRecordMapping,
} from "./sync-mapping.js";
import { readConnectionSync } from "./sync-state-store.js";
import type { KindSyncState } from "./sync-state-store.js";
import type { SyncProfileCounts } from "./sync-kind-registry.js";
import type { SyncWriteGate } from "./connection-sync.js";

const logger = createLogger({ module: "member-sync" });

/** The most raw members one run reads, across all its parents (kind to the service's limits). */
export const MEMBER_RUN_ITEM_LIMIT = 1_000;
/** The most raw members one parent reads per turn while other parents wait. */
export const PARENT_TURN_ITEM_LIMIT = 250;
/** A complete read that never counts the announced total this many times in a row stops being repeated. */
const MISMATCHES_BEFORE_SETTLING = 3;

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

/** The provider ids of a page's raw items that did not land: a rule (the person's or the mapping's) left them out. */
export function skippedParents(
  plan: MemberPlan,
  rawItems: readonly unknown[],
  landed: readonly ListedParent[]
): string[] {
  const ids = new Set(landed.map((l) => l.id));
  return rawItems.flatMap((raw) => {
    const id = readText(raw, plan.mapping.record.id);
    return id && !ids.has(id) ? [id] : [];
  });
}

/** What a run's listing said of the parents. */
export interface ParentListing {
  parents: readonly ListedParent[];
  /** Listed by the service and left out by a rule: never read, never waited for. */
  skipped: readonly string[];
  /** The listing was the entire list: a parent absent from it left the service. */
  whole: boolean;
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
    leftOut: string[];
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
  // The members land by the same rule as every record of one person's
  // connection (`private-landing.ts`): privately on a first landing, and on
  // every run once they did, until the owner chooses a space.
  if (
    await keepConnectionRecordsPrivate(ctx, {
      firstLanding: !record?.state.cursor,
      landedPrivate: record?.state.landedPrivate === true,
    })
  ) {
    await env.patchKindState(ctx, {
      landedPrivate: true,
      landedIn: null,
    });
  }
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
  /** Members a person removed from the pod, each once whatever lists it. */
  leftOut: Set<string>;
}

/** A parent whose members are to be read in this run. */
interface DueParent {
  parent: ListedParent;
  p: MemberProgress;
}

/** What one turn of a parent leaves: nothing more to do now, more pages, or the whole pass over. */
type TurnEnd = "done" | "more" | "stop";

/**
 * Who reads first: the parents never read, then the one whose last turn is
 * oldest (in progress or to read again alike), and last a parent whose last
 * page failed.
 */
function turnRank(p: MemberProgress): [number, string] {
  if (p.failed) return [2, ""];
  if (p.gen === 0) return [0, ""];
  return [1, p.turnAt ?? p.finishedAt ?? ""];
}

/** The records of these the person deleted in the pod. */
async function deletedAmong(entityIds: string[]): Promise<Set<string>> {
  if (entityIds.length === 0) return new Set();
  const rows = await (
    await getDb()
  )
    .select({ id: entities.id })
    .from(entities)
    .where(and(inArray(entities.id, entityIds), isNotNull(entities.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

/**
 * Run the member pass for the parents this run listed and landed. Never
 * throws for what concerns the members alone (it records it in the state's
 * `members`); `stop` carries a failure the whole connection shares. A
 * connection removed or paused meanwhile throws (`run.renew`).
 */
export async function runMemberPass(
  run: MemberRun,
  plan: MemberPlan,
  listing: ParentListing,
  parentGate: SyncWriteGate,
  env: MemberEnv
): Promise<MemberPassResult> {
  const result: MemberPassResult = {
    stop: null,
    byProfile: {},
    leftOut: new Set(),
  };
  const linkSpace = linkSpaceOf(run);
  const linkCtx: SyncKindContext = { ...run.ctx, workspaceId: linkSpace };
  const state: MemberState = {
    ...(run.state.members?.linkSpace !== undefined
      ? { linkSpace: run.state.members.linkSpace }
      : {}),
    parents: { ...(run.state.members?.parents ?? {}) },
  };
  const save = () => env.patchKindState(run.ctx, { members: state });

  // Every parent listed is known from here on, read or not: what is still
  // missing is said even when this run reads none of it.
  const shown = new Map(listing.parents.map((l) => [l.id, l]));
  const deleted = await deletedAmong(
    [...shown.values()].map((l) => l.entityId)
  );
  const listed: DueParent[] = [];
  for (const parent of shown.values()) {
    const p: MemberProgress = { ...(state.parents[parent.id] ?? { gen: 0 }) };
    state.parents[parent.id] = p;
    if (deleted.has(parent.entityId)) {
      p.left = "deleted";
      continue;
    }
    delete p.left;
    listed.push({ parent, p });
  }
  for (const id of listing.skipped) {
    const p = state.parents[id];
    if (p && !shown.has(id)) state.parents[id] = { ...p, left: "skipped" };
  }
  if (listing.whole) {
    for (const [id, p] of Object.entries(state.parents)) {
      if (!shown.has(id) && !listing.skipped.includes(id)) {
        state.parents[id] = { ...p, left: "unlisted" };
      }
    }
  }
  state.error = null;
  state.failure = null;
  if (listed.length === 0) {
    state.lastRunAt = new Date().toISOString();
    await save();
    return result;
  }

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

  const { items } = plan;
  const type = items.linkType;
  let budget = MEMBER_RUN_ITEM_LIMIT;
  let held = null as string | null;
  const pageSize = items.read.pageMax;
  state.linkSpace = linkSpace;
  const edgeScope = {
    workspaceId: linkSpace,
    owner: run.ctx.owner,
    connectionId: run.ctx.connectionId,
  };

  /** One parent's page or proof failed on its own: said on it, tried last next time, the others go on. */
  const failParent = (due: DueParent, err: unknown) => {
    const { message } = env.classifyKindFailure(err);
    due.p.error = message;
    due.p.failed = true;
    logger.warn(
      {
        err,
        provider: run.ctx.provider,
        kind: run.ctx.kind,
        connectionId: run.ctx.connectionId,
        parent: due.parent.id,
      },
      "member pass: a parent failed; the others go on"
    );
  };

  /**
   * What a parent owes before any read: a finished read whose proof this
   * listing gives (or drops). True: its members are to be read.
   */
  const settle = async ({ parent, p }: DueParent): Promise<boolean> => {
    if (p.verify) {
      if (parent.token !== null && p.verify.token === parent.token) {
        if (!(await parentGate("relation", "update"))) {
          held = `The rule of this connection does not let it mark members as gone: ${plan.mapping.record.kind} members wait`;
          return false;
        }
        await markMembersGone({
          parentId: parent.entityId,
          type,
          ...edgeScope,
          gen: p.verify.gen,
        });
        p.done = parent.token;
        p.error = null;
        delete p.verify;
        delete p.failed;
        return false;
      }
      // The parent changed since the read: nothing is marked, it is read again.
      delete p.verify;
    }
    if (p.read) return true;
    // Unchanged since the last complete read: nothing to read.
    if (parent.token !== null && p.done === parent.token) {
      // Read before its places were counted here: counted once from its links.
      p.count ??= await countPlaces({
        parentId: parent.entityId,
        type,
        ...edgeScope,
      });
      return false;
    }
    // It changed: what the last complete read proved no longer holds, whether
    // or not this run reaches it.
    if (parent.token !== null) delete p.done;
    return true;
  };

  /** Read one parent, a page at a time, until its end, its cap or the budget. */
  const takeTurn = async (
    due: DueParent,
    othersWait: () => boolean
  ): Promise<TurnEnd> => {
    const { parent, p } = due;
    if (p.read) {
      // Finished from its offset, never abandoned; a moved token taints it.
      if (p.read.token !== parent.token) p.read.tainted = true;
    } else {
      delete p.done;
      p.read = { token: parent.token, gen: p.gen + 1, offset: 0, seen: 0 };
    }
    const read = p.read;
    p.gen = read.gen;
    p.turnAt = new Date().toISOString();
    // Saved before the first page: a run that dies after writing links of this
    // generation must never see the next one start under the same number.
    await save();

    let taken = 0;
    for (;;) {
      if (budget <= 0) return "more";
      if (taken >= PARENT_TURN_ITEM_LIMIT && othersWait()) return "more";
      // Outside every catch below: a connection removed or paused ends the run.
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
        if (STOPS_THE_PASS.has(failure.errorClass)) {
          p.error = message;
          result.stop = err;
          state.error = message;
          state.failure = failure;
          await save();
          return "stop";
        }
        failParent(due, err);
        await save();
        return "done";
      }
      const { page, result: answer } = fetched;
      const cost = Math.max(1, page.items.length);
      budget -= cost;
      taken += cost;
      const total = announcedTotal(answer, items.total);
      if (total !== null) p.announced = total;

      let pageHeld: number;
      try {
        pageHeld = await writePage(parent, read.gen, offset, page.items);
      } catch (err) {
        // The offset stays: the page is read again on its next turn.
        failParent(due, err);
        await save();
        return "done";
      }
      if (pageHeld > 0) {
        // Nothing past the gate: the offset stays, a later run reads this page again.
        held = `The rule of this connection does not let it write ${pageHeld} of the "${items.record.kind}" in ${plan.mapping.record.kind}: they wait for a rule that allows it`;
        return "stop";
      }

      // The page is landed: its offset is checkpointed.
      read.seen += page.items.length;
      p.error = null;
      delete p.failed;
      const next = page.nextPageToken;
      read.offset = next !== null ? Number(next) : offset + page.items.length;
      if (next !== null) {
        await save();
        continue;
      }

      // The last page.
      delete p.read;
      p.finishedAt = new Date().toISOString();
      p.count = read.seen;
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
      return "done";
    }
  };

  /** Land one page: its records, then their links with their places. Returns how many the rule held. */
  const writePage = async (
    parent: ListedParent,
    gen: number,
    offset: number,
    pageItems: readonly unknown[]
  ): Promise<number> => {
    const graph = emptySyncGraph();
    const positions = new Map<string, number[]>();
    pageItems.forEach((item, i) => {
      const written = writeDeclaredRecordShape(
        side.mapping,
        item,
        run.ctx.provider,
        side.ctx.landing?.valueTypes
      );
      if (isShapeSkip(written)) return;
      mergeSyncGraph(graph, written.graph);
      const ref = written.graph.entities[0]!.ref;
      positions.set(ref, [...(positions.get(ref) ?? []), offset + i]);
    });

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
      for (const key of landed.leftOut) result.leftOut.add(key);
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
        gen,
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
      pageHeld += wrote.held;
    }
    return pageHeld;
  };

  const queue: DueParent[] = [];
  for (const due of listed) {
    try {
      if (await settle(due)) queue.push(due);
    } catch (err) {
      failParent(due, err);
    }
  }
  await save();
  const rank = new Map(queue.map((due) => [due, turnRank(due.p)]));
  queue.sort((a, b) => {
    const [ra, ta] = rank.get(a)!;
    const [rb, tb] = rank.get(b)!;
    // A stable sort: two that tie keep the order they are listed in.
    return ra - rb || (ta < tb ? -1 : ta > tb ? 1 : 0);
  });

  // In turns: while others wait a parent reads PARENT_TURN_ITEM_LIMIT, then
  // goes to the back, so one very large parent never keeps the others out.
  const waiting = new Set(queue);
  while (queue.length > 0 && budget > 0) {
    const due = queue.shift()!;
    waiting.delete(due);
    const end = await takeTurn(due, () => queue.length > 0);
    if (end === "stop") break;
    if (end === "more") queue.push(due);
  }
  // Last once, not for ever: a failed parent this run never reached waits its
  // turn with the others on the next one.
  for (const { p } of waiting) delete p.failed;

  if (held !== null) {
    state.error = held;
    state.failure = { errorClass: "validation" };
  }
  state.lastRunAt = new Date().toISOString();
  await save();
  return result;
}
