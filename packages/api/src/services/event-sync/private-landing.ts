/**
 * What one person's connection brings in is theirs until they share it
 * (founder, 31 Dec 2026, extending decision eff3f76e "only what is shared"
 * from mail to every source).
 *
 * A sync picks where its records land without asking whose account it is: the
 * space the tool row is used in, the one space that homes the kind, the space
 * of whoever started the run. This is the one rule applied after that pick,
 * on every run, for every kind:
 *  - the owner CHOSE a space for this connection's kind (`intake.space`): the
 *    records land there, as chosen;
 *  - else a kind that has never landed anything (its first import, no cursor
 *    yet) lands in no space and filed for no space, whoever reads the space
 *    today: a space read by its owner alone may be opened tomorrow, and what
 *    it holds would go with it. Only their owner reads them
 *    (`ownerPrivateVisibleWhere`); their saved views and calendar still show
 *    them (founder, 31 Dec 2026: "keep today's");
 *  - a kind that once landed privately keeps doing so (`landedPrivate`), until
 *    its owner chooses a space;
 *  - else (a connection that landed records before this rule) the same, when
 *    anybody but the owner reads the space picked (another member, another
 *    person who owns it, or the space is open to the pod);
 *  - else (a space only the owner reads, or no space at all) nothing changes.
 *
 * Computed each run, never stored: opening the space or adding a member
 * later makes the next run land privately. Records already imported stay
 * where they are, and a record the run matches keeps its own space.
 */
import {
  and,
  db,
  drizzleSql,
  entities,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  notAnAppAgent,
  or,
  personOfOwner,
  podVisibleSettingWhere,
  users,
  writerMatchGuard,
} from "@synap/database";
import {
  connectionSyncState,
  entityExternalLinks,
  secrets,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { chosenSpaceOf } from "./declared-record-kinds.js";
import { publiclyProjectedAmong } from "../public-projection-reach.js";
import { patchKindState, type KindSyncState } from "./sync-state-store.js";
import type { SyncKindContext } from "./sync-kind-registry.js";

/**
 * Does anybody but `owner` (or an agent `owner` created, an app's agent
 * excepted) read the space? A failed read throws: a sync never lands
 * somewhere on a guess.
 */
export async function othersReadSpace(
  spaceId: string,
  owner: string
): Promise<boolean> {
  // The owner's own agents act for them; an app's agent does not count as
  // the owner (an app can show what it reads to its own users), so its seat
  // makes the space read by somebody else.
  const ownAgents = db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.createdByUserId, owner),
        eq(users.userType, "agent"),
        notAnAppAgent(users.id)
      )
    );
  const [row] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, spaceId),
        or(
          podVisibleSettingWhere(),
          and(
            drizzleSql`${workspaces.ownerId} IS NOT NULL`,
            ne(workspaces.ownerId, owner)
          ),
          exists(
            db
              .select({ one: drizzleSql`1` })
              .from(workspaceMembers)
              .where(
                and(
                  eq(workspaceMembers.workspaceId, spaceId),
                  ne(workspaceMembers.userId, owner),
                  drizzleSql`${workspaceMembers.userId} NOT IN (${ownAgents})`
                )
              )
          )
        )
      )
    )
    .limit(1);
  return !!row;
}

/**
 * Apply the rule to a kind's run context, in place, after its space was
 * picked. Returns true when the records land privately on this run (the
 * caller records it as `landedPrivate`, so later runs keep it). A failed read
 * throws: the run fails and lands nowhere.
 */
export async function keepConnectionRecordsPrivate(
  ctx: Pick<
    SyncKindContext,
    "owner" | "workspaceId" | "landing" | "connectionSync"
  >,
  run: {
    /** The kind has never landed anything for this connection (no cursor). */
    firstLanding: boolean;
    /** An earlier run landed them privately (`landedPrivate`): it stays so. */
    landedPrivate: boolean;
  }
): Promise<boolean> {
  if (chosenSpaceOf(ctx.connectionSync?.intake) !== null) return false;
  const picked = ctx.workspaceId ?? ctx.landing?.homeWorkspaceId ?? null;
  const keep =
    run.firstLanding ||
    run.landedPrivate ||
    (picked !== null && (await othersReadSpace(picked, ctx.owner)));
  if (!keep) return false;
  ctx.workspaceId = null;
  if (ctx.landing) {
    ctx.landing = { ...ctx.landing, workspaceId: null, homeWorkspaceId: null };
  }
  return true;
}

// ── Matching ─────────────────────────────────────────────────────────────────

/**
 * What a personal connection may match, and write on (founder, 31 Dec 2026).
 *
 * A PERSONAL connection (its registry row is not pod-wide) whose owner chose no
 * space for the kind writes only on records its owner alone reads. ONE
 * question, `classifyRecords`, asked of a matched record at filing, at
 * approval and at landing (inside the write's transaction):
 *  - `none`: not a match (a record the owner may not read): the item is a new
 *    record;
 *  - `own`: only the owner reads it: matched and written as before;
 *  - `held`: anybody else reads it (a space, a facet or filing that widens it,
 *    a live public page), or the owner can no longer read it but it carries
 *    this connection's own link (a second record would collide with the
 *    link): nothing is written on it. The association (this connection's
 *    item <-> that record) is kept in the connection's own run state
 *    (`privateMatches`), so the next run knows the item and writes nothing
 *    again, never a duplicate.
 * A connection with a chosen space, or a pod-wide one, is unchanged.
 */
export type MatchVerdict = "own" | "held" | "none";

/** Whose floor a connection reads with, and which connection it is. */
export interface MatchWho {
  /** The person behind the connection's owner (`readerOfOwner`). */
  reader: string;
  /** The connection's owner row (a person, or an agent). */
  owner: string;
  connectionId: string;
}

type Reader = Pick<typeof db, "select">;

/** Everybody who reads as somebody else than the connection's person. */
async function otherReaders(executor: Reader, who: MatchWho) {
  const rows = await executor
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        ne(users.id, who.reader),
        ne(users.id, who.owner),
        // The person's own agents, apps' agents included, read a record only
        // through the person's floor: they add no reader. (A seat an app's
        // agent holds in a SPACE is a grant of its own: `othersReadSpace`
        // counts it.)
        drizzleSql`NOT (COALESCE(${users.userType}, '') = 'agent' AND ${users.createdByUserId} IS NOT DISTINCT FROM ${who.reader})`
      )
    );
  return rows.map((r) => r.id);
}

/**
 * The verdict for each of `ids`, in four reads however many there are: who the
 * owner's floor admits, who else's floor admits, the live public pages, and
 * this connection's own links. A failed read throws.
 */
export async function classifyRecords(
  executor: Reader,
  who: MatchWho,
  ids: readonly string[],
  readers?: readonly string[]
): Promise<Map<string, MatchVerdict>> {
  const out = new Map<string, MatchVerdict>();
  const asked = [...new Set(ids)];
  if (asked.length === 0) return out;
  const readable = new Set(
    (
      await executor
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(inArray(entities.id, asked), entityReadVisibleWhere(who.reader))
        )
    ).map((r) => r.id)
  );
  const unreadable = asked.filter((id) => !readable.has(id));
  const linked = new Set(
    unreadable.length === 0
      ? []
      : (
          await executor
            .select({ id: entityExternalLinks.entityId })
            .from(entityExternalLinks)
            .where(
              and(
                inArray(entityExternalLinks.entityId, unreadable),
                eq(entityExternalLinks.nangoConnectionId, who.connectionId)
              )
            )
        ).map((r) => r.id)
  );
  for (const id of unreadable) out.set(id, linked.has(id) ? "held" : "none");
  const open = [...readable];
  if (open.length === 0) return out;
  const others = readers ?? (await otherReaders(executor, who));
  const shared = new Set(
    others.length === 0
      ? []
      : (
          await executor
            .select({ id: entities.id })
            .from(entities)
            .where(
              and(
                inArray(entities.id, open),
                or(...others.map((u) => entityReadVisibleWhere(u)))
              )
            )
        ).map((r) => r.id)
  );
  const published = await publiclyProjectedAmong(executor, open);
  for (const id of open)
    out.set(id, shared.has(id) || published.has(id) ? "held" : "own");
  return out;
}

/**
 * What a connection that is NOT personal for a kind may match (its owner chose
 * a space, or a pod admin made it pod-wide):
 *  - a record in no space: only the connection person's own;
 *  - a record in a space: any, for a pod-wide connection; one in the chosen
 *    space; elsewhere one the person may write (`writerMatchGuard`).
 * Any other is `none`, or `held` when it carries this connection's own link (a
 * second record would collide with the link).
 */
export async function sharedVerdicts(
  executor: Reader,
  who: { owner: string; connectionId: string },
  chosen: readonly string[],
  ids: readonly string[]
): Promise<Map<string, MatchVerdict>> {
  const out = new Map<string, MatchVerdict>();
  const asked = [...new Set(ids)];
  if (asked.length === 0) return out;
  const [conn] = isUuid(who.connectionId)
    ? await executor
        .select({ podWide: secrets.isPodWide })
        .from(secrets)
        .where(eq(secrets.id, who.connectionId))
        .limit(1)
    : [];
  const person =
    (await personOfOwner(executor as never, who.owner)) ?? who.owner;
  const mayWrite = writerMatchGuard(executor, person);
  const rows = await executor
    .select({
      id: entities.id,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
    })
    .from(entities)
    .where(inArray(entities.id, asked));
  for (const row of rows) {
    const own = row.workspaceId
      ? conn?.podWide === true ||
        chosen.includes(row.workspaceId) ||
        (await mayWrite(row.id)) === "own"
      : row.userId === person ||
        (await personOfOwner(executor as never, row.userId)) === person;
    if (own) out.set(row.id, "own");
  }
  const others = asked.filter((id) => !out.has(id));
  if (others.length === 0) return out;
  const linked = new Set(
    (
      await executor
        .select({ id: entityExternalLinks.entityId })
        .from(entityExternalLinks)
        .where(
          and(
            inArray(entityExternalLinks.entityId, others),
            eq(entityExternalLinks.nangoConnectionId, who.connectionId)
          )
        )
    ).map((r) => r.id)
  );
  for (const id of others) out.set(id, linked.has(id) ? "held" : "none");
  return out;
}

/** {@link sharedVerdicts} as the guard a run asks of one matched record. */
export function sharedGuardFor(
  ctx: Pick<SyncKindContext, "owner" | "connectionId" | "connectionSync">,
  executor: Reader
): (entityId: string) => Promise<MatchVerdict> {
  const chosen = chosenSpaceOf(ctx.connectionSync?.intake);
  return async (entityId) =>
    (
      await sharedVerdicts(executor, ctx, chosen ? [chosen] : [], [entityId])
    ).get(entityId) ?? "none";
}

/** Which of `ids` are live records (not removed). */
async function liveAmong(executor: Reader, ids: readonly string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = await executor
    .select({ id: entities.id })
    .from(entities)
    .where(and(inArray(entities.id, [...ids]), isNull(entities.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

/**
 * Is this connection personal for a kind: its registry row is not pod-wide
 * and its owner chose no space for the kind. A connection with no registry
 * row (nor an id that could name one) shares nothing: it is personal. A failed
 * read throws.
 */
async function isPersonal(connectionId: string, intake: unknown) {
  if (chosenSpaceOf(intake) !== null) return false;
  const [row] = isUuid(connectionId)
    ? await db
        .select({ podWide: secrets.isPodWide })
        .from(secrets)
        .where(eq(secrets.id, connectionId))
        .limit(1)
    : [];
  return row?.podWide !== true;
}

const readerByCtx = new WeakMap<object, Promise<string>>();

/**
 * Whose read floor a connection's reads use: the person behind its owner (an
 * agent-owned connection reads as the person who made the agent), else the
 * owner itself. A failed read throws.
 */
export function readerOfOwner(ctx: Pick<SyncKindContext, "owner">) {
  let held = readerByCtx.get(ctx);
  if (!held) {
    held = personOfOwner(db, ctx.owner).then((p) => p ?? ctx.owner);
    readerByCtx.set(ctx, held);
  }
  return held;
}

/**
 * The rule of a connection as the approval reads it: from the proposal's
 * `connectionSync` stamp (stamped by the sync door only; a client-supplied one
 * is stripped). A kind the connection is not personal for is judged by
 * `sharedVerdicts`. Null with no stamp.
 */
export interface ConnectionMatchRule {
  /** The verdict of a record the op would match, asked right at the write. */
  classify(
    executor: Reader,
    entityId: string,
    kindOfRef: string | undefined
  ): Promise<MatchVerdict>;
  /** The verdicts of many records in one batch (an edge's two ends). */
  classifyMany(
    executor: Reader,
    records: readonly { id: string; kind: string | undefined }[]
  ): Promise<Map<string, MatchVerdict>>;
  /** Remember that this item is that record, for the owner alone. */
  remember(
    kind: string | undefined,
    source: string,
    externalId: string,
    entityId: string
  ): Promise<void>;
}

export async function connectionMatchRule(
  stamp:
    | { connectionId: string; toolId?: string; kinds?: string[] }
    | null
    | undefined,
  /** The person the proposal was filed for: the owner when the registry has no row. */
  proposalPerson: string
): Promise<ConnectionMatchRule | null> {
  if (!stamp?.connectionId) return null;
  const [conn] = isUuid(stamp.connectionId)
    ? await db
        .select({ userId: secrets.userId })
        .from(secrets)
        .where(eq(secrets.id, stamp.connectionId))
        .limit(1)
    : [];
  const rows = conn
    ? await db
        .select({
          toolId: connectionSyncState.toolId,
          kind: connectionSyncState.kind,
          intake: connectionSyncState.intake,
          state: connectionSyncState.state,
        })
        .from(connectionSyncState)
        .where(eq(connectionSyncState.connectionId, stamp.connectionId))
    : [];
  // Each kind the proposal names (and each kind with a record of its own):
  // personal unless its owner chose a space for it. With no registry row the
  // connection shares nothing, so every kind is personal and the proposal's
  // own person is the owner.
  const personalKinds = new Map<
    string,
    { toolId: string | null; state: KindSyncState }
  >();
  for (const kind of new Set([
    ...(stamp.kinds ?? []),
    ...rows.map((r) => r.kind),
  ])) {
    const row = rows.find((r) => r.kind === kind);
    if (!conn || (await isPersonal(stamp.connectionId, row?.intake))) {
      personalKinds.set(kind, {
        toolId: row?.toolId ?? stamp.toolId ?? null,
        state: (row?.state ?? {}) as KindSyncState,
      });
    }
  }
  const owner = conn?.userId ?? proposalPerson;
  const reader = (await personOfOwner(db, owner)) ?? owner;
  const who: MatchWho = {
    reader,
    owner,
    connectionId: stamp.connectionId,
  };
  // An op whose kind is not named follows the rule as soon as ONE kind of the
  // connection is personal (and always with no registry row).
  const applies = (kind: string | undefined) =>
    !conn ||
    (kind === undefined ? personalKinds.size > 0 : personalKinds.has(kind));
  /** The spaces chosen for a kind, or for any kind when none is named. */
  const chosenFor = (kind: string | undefined) =>
    rows
      .filter((r) => kind === undefined || r.kind === kind)
      .flatMap((r) => chosenSpaceOf(r.intake) ?? []);
  const verdictsOf = async (
    executor: Reader,
    records: readonly { id: string; kind: string | undefined }[]
  ) => {
    const out = await classifyRecords(
      executor,
      who,
      records.filter((r) => applies(r.kind)).map((r) => r.id)
    );
    const shared = records.filter((r) => !applies(r.kind));
    for (const kind of new Set(shared.map((r) => r.kind))) {
      const answered = await sharedVerdicts(
        executor,
        who,
        chosenFor(kind),
        shared.filter((r) => r.kind === kind).map((r) => r.id)
      );
      for (const [id, v] of answered) out.set(id, v);
    }
    return out;
  };
  return {
    async classify(executor, entityId, kind) {
      const out = await verdictsOf(executor, [{ id: entityId, kind }]);
      return out.get(entityId) ?? "none";
    },
    classifyMany: verdictsOf,
    async remember(kind, source, externalId, entityId) {
      const held = kind ? personalKinds.get(kind) : undefined;
      if (!kind || !held || !held.toolId || !conn) return;
      const next = withMatches(held.state.privateMatches, {
        [matchKey(source, externalId)]: {
          entityId,
          at: new Date().toISOString(),
        },
      });
      held.state = { ...held.state, privateMatches: next };
      await patchKindState(
        { toolId: held.toolId, kind, connectionId: stamp.connectionId },
        { privateMatches: next }
      );
    },
  };
}

/** The ref fields of an op that name another op's record (an edge, a document, a link). */
const REF_FIELDS = [
  "sourceRef",
  "targetRef",
  "entityRef",
  "fromRef",
  "toRef",
  "toEntityRef",
] as const;

/**
 * The existing record an op would change or attach to, when it names one by id.
 * `create_link` is not judged: it joins steps of a plan, and an import never files one.
 */
function existingRecordOf(op: CompositeProposalOperation): string | null {
  const id =
    op.op === "create_entity"
      ? op.existingEntityId
      : op.op === "update_entity"
        ? op.entityId
        : op.op === "create_document"
          ? op.entityId
          : undefined;
  return id && isUuid(id) ? id : null;
}

/**
 * An import's operations, filed for a personal connection (`connectionSync`
 * stamp). Every op that would change or attach to an existing record
 * (`create_entity` pinned to one, `update_entity`, `create_document` on one) is
 * judged: a record others read leaves the op out, with every op that names its
 * ref (an edge, a document on it); a pinned record its owner may not read is no
 * match, so the pin goes and the item is a new record (an update or a document
 * on such a record is left out). A record the rule gave no answer for is not
 * the owner's own: it is treated as no match. The approval asks again.
 */
export async function holdPersonalMatches(
  stamp: { connectionId: string; toolId?: string; kinds?: string[] },
  proposalPerson: string,
  operations: CompositeProposalOperation[]
): Promise<{ operations: CompositeProposalOperation[]; held: number }> {
  const rule = await connectionMatchRule(stamp, proposalPerson);
  if (!rule) return { operations, held: 0 };
  const asked = [
    ...new Set(operations.flatMap((op) => existingRecordOf(op) ?? [])),
  ];
  if (asked.length === 0) return { operations, held: 0 };
  const verdicts = await rule.classifyMany(
    db,
    asked.map((id) => ({ id, kind: undefined }))
  );
  return applyFilingVerdicts(operations, verdicts);
}

/**
 * What the filing does with each verdict (pure): `own` keeps the op; `held`
 * leaves it out with everything that names its ref; `none`, and a record the
 * rule gave no answer for, is no match: a pin goes off (a new record), an
 * update or a document on it is left out.
 */
export function applyFilingVerdicts(
  operations: CompositeProposalOperation[],
  verdicts: ReadonlyMap<string, MatchVerdict>
): { operations: CompositeProposalOperation[]; held: number } {
  const heldRefs = new Set<string>();
  /** Items left alone: one per item, so a change on the record of an item already left out adds none. */
  let held = 0;
  /** Records whose item is counted or, its pin gone, created as a new one. */
  const answeredByItem = new Set<string>();
  const next: CompositeProposalOperation[] = [];
  for (const op of operations) {
    const id = existingRecordOf(op);
    if (id) {
      const verdict = verdicts.get(id) ?? "none";
      if (verdict !== "own") {
        if (op.op === "create_entity" && verdict === "none") {
          answeredByItem.add(id);
          next.push({ ...op, existingEntityId: undefined });
          continue;
        }
        if (op.op === "create_entity") {
          held += 1;
          answeredByItem.add(id);
        }
        if ("ref" in op && op.ref) heldRefs.add(op.ref);
        continue;
      }
    }
    next.push(op);
  }
  // A change or a document on a record no left-out item names is an item of its own.
  const lone = new Set<string>();
  for (const op of operations) {
    const id = existingRecordOf(op);
    if (
      id &&
      op.op !== "create_entity" &&
      (verdicts.get(id) ?? "none") !== "own" &&
      !answeredByItem.has(id)
    )
      lone.add(id);
  }
  held += lone.size;
  return {
    operations: next.filter(
      (op) =>
        !REF_FIELDS.some((f) => {
          const ref = (op as unknown as Record<string, unknown>)[f];
          return typeof ref === "string" && heldRefs.has(ref);
        })
    ),
    held,
  };
}

/**
 * Associations kept per connection and kind: the oldest go out past this cap
 * (a jsonb object does not keep key order, so each carries the time it was
 * made). An item whose association went out is matched again on its next
 * read, and writes nothing again.
 */
export const PRIVATE_MATCHES_CAP = 5000;

export type PrivateMatchesState = Record<
  string,
  { entityId: string; at: string }
>;

function withMatches(
  stored: PrivateMatchesState | undefined,
  added: PrivateMatchesState
): PrivateMatchesState {
  const next = { ...(stored ?? {}), ...added };
  const keys = Object.keys(next);
  if (keys.length > PRIVATE_MATCHES_CAP) {
    keys
      .sort((a, b) => next[a]!.at.localeCompare(next[b]!.at))
      .slice(0, keys.length - PRIVATE_MATCHES_CAP)
      .forEach((k) => delete next[k]);
  }
  return next;
}

const matchKey = (source: string, externalId: string) =>
  `${source}:${externalId}`;

/** A run's view of its connection's rule (one per ctx, personal connections only). */
export interface PrivateMatching {
  /** The verdict of a matched record (a primed one is answered from the batch). */
  classify(entityId: string | null): Promise<MatchVerdict>;
  /** Ask for many records at once, so `classify` answers each without a read. */
  prime(ids: readonly (string | null)[]): Promise<void>;
  /**
   * The guard an upsert asks inside its own transaction, for ONE item: the
   * verdict is read there through `executor`, and a `held` one is remembered.
   */
  guardFor(
    item: { source: string; externalId: string },
    executor: Reader
  ): (entityId: string) => Promise<MatchVerdict>;
  /**
   * The record this connection's item was matched to, asked again now:
   * `held` while others read it, `own` once only the owner does (the item is
   * that record, as before). An association whose record is removed, or no
   * longer readable by the owner, is dropped (the item is matched anew).
   */
  heldRecord(
    source: string,
    externalId: string
  ): Promise<{ entityId: string; verdict: "held" | "own" } | null>;
  /**
   * Of these records, the ones a write must leave alone NOW (read by others,
   * or no longer the owner's to read): one fresh batched read, never the run's
   * kept verdicts.
   */
  notOwn(ids: readonly string[]): Promise<Set<string>>;
  /** Keep the association (held until `flush`). */
  remember(source: string, externalId: string, entityId: string): void;
  /** Write the associations kept (and dropped) since the last flush into the run state. */
  flush(): Promise<void>;
}

const matchingByCtx = new WeakMap<object, Promise<PrivateMatching | null>>();

type MatchCtx = Pick<
  SyncKindContext,
  "owner" | "connectionId" | "connectionSync" | "toolId" | "kind"
>;

/** Null when the connection is not personal or its owner chose a space. */
export function privateMatchingFor(
  ctx: MatchCtx
): Promise<PrivateMatching | null> {
  let held = matchingByCtx.get(ctx);
  if (!held) {
    held = buildPrivateMatching(ctx);
    matchingByCtx.set(ctx, held);
  }
  return held;
}

async function buildPrivateMatching(
  ctx: MatchCtx
): Promise<PrivateMatching | null> {
  if (!(await isPersonal(ctx.connectionId, ctx.connectionSync?.intake)))
    return null;
  const who: MatchWho = {
    reader: await readerOfOwner(ctx),
    owner: ctx.owner,
    connectionId: ctx.connectionId,
  };
  const stored = (): PrivateMatchesState =>
    (ctx.connectionSync?.state.privateMatches as
      PrivateMatchesState | undefined) ?? {};
  const pending: PrivateMatchesState = {};
  const dropped = new Set<string>();
  const verdicts = new Map<string, MatchVerdict>();
  // Read once, outside any write's transaction (a transaction may hold the
  // only connection).
  const readers = await otherReaders(db, who);
  const prime = async (ids: readonly (string | null)[]) => {
    const wanted = [
      ...new Set(ids.filter((id): id is string => !!id && !verdicts.has(id))),
    ];
    if (wanted.length === 0) return;
    const answered = await classifyRecords(db, who, wanted, readers);
    for (const [id, v] of answered) verdicts.set(id, v);
  };
  const remember = (source: string, externalId: string, entityId: string) => {
    const key = matchKey(source, externalId);
    dropped.delete(key);
    pending[key] = { entityId, at: new Date().toISOString() };
  };
  return {
    prime,
    async classify(entityId) {
      if (!entityId) return "none";
      if (!verdicts.has(entityId)) await prime([entityId]);
      return verdicts.get(entityId) ?? "none";
    },
    guardFor(item, executor) {
      return async (entityId) => {
        // Read inside the write's own transaction, never from the batch.
        const verdict = (
          await classifyRecords(executor, who, [entityId], readers)
        ).get(entityId)!;
        if (verdict === "held")
          remember(item.source, item.externalId, entityId);
        return verdict;
      };
    },
    async heldRecord(source, externalId) {
      const key = matchKey(source, externalId);
      const entityId = pending[key]?.entityId ?? stored()[key]?.entityId;
      if (!entityId || dropped.has(key)) return null;
      const live = await liveAmong(db, [entityId]);
      const verdict = live.has(entityId)
        ? (await classifyRecords(db, who, [entityId], readers)).get(entityId)
        : "none";
      if (verdict === "held" || verdict === "own") {
        if (verdict === "own") {
          dropped.add(key);
          delete pending[key];
        }
        return { entityId, verdict };
      }
      dropped.add(key);
      delete pending[key];
      return null;
    },
    async notOwn(ids) {
      const asked = [...new Set(ids)];
      const answered = await classifyRecords(db, who, asked, readers);
      return new Set(
        asked.filter((id) => (answered.get(id) ?? "none") !== "own")
      );
    },
    remember,
    async flush() {
      const fresh = Object.keys(pending);
      if (fresh.length === 0 && dropped.size === 0) return;
      const base = { ...stored() };
      for (const k of dropped) delete base[k];
      const next = withMatches(base, pending);
      await patchKindState(ctx, { privateMatches: next });
      if (ctx.connectionSync) ctx.connectionSync.state.privateMatches = next;
      for (const k of fresh) delete pending[k];
      dropped.clear();
    },
  };
}
