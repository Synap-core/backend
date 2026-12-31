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
  ne,
  notAnAppAgent,
  or,
  personOfOwner,
  podVisibleSettingWhere,
  users,
} from "@synap/database";
import {
  entityExternalLinks,
  secrets,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { chosenSpaceOf } from "./declared-record-kinds.js";
import { patchKindState } from "./sync-state-store.js";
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
 * space for the kind writes only on records its owner alone reads:
 *  - a record the owner may not read is not a match: the item is a new record
 *    (it lands privately, above);
 *  - a matched record anybody but the owner reads takes NOTHING from the sync
 *    (no property, no date, no link, no activity line). The association (this
 *    connection's item <-> that record) is kept in the connection's own run
 *    state (`privateMatches`), so the next run knows the item and writes
 *    nothing again, never a duplicate;
 *  - a matched record only the owner reads is written as before.
 * A connection with a chosen space, or a pod-wide one, is unchanged.
 */
export interface PrivateMatching {
  /**
   * What a matched record is for this connection's item:
   *  - `none`: not a match (nothing, or a record the owner may not read);
   *  - `own`: a record only the owner reads, matched and written as before;
   *  - `held`: a record others read, or one the owner can no longer read that
   *    carries this connection's own link for the item: nothing is written on
   *    it, and no second record is made (its link would collide).
   */
  classify(
    entityId: string | null,
    item: { source: string; externalId: string }
  ): Promise<"none" | "own" | "held">;
  /** The record this connection's item was matched to before, if any. */
  known(source: string, externalId: string): string | null;
  /** Keep the association (held until `flush`). */
  remember(source: string, externalId: string, entityId: string): void;
  /** Write the associations kept since the last flush into the run state. */
  flush(): Promise<void>;
  /**
   * The upsert's `canMatch`: only a record the owner may read. Asked inside a
   * write's transaction, it reads through that transaction (`executor`).
   */
  canMatch(
    entityId: string,
    executor?: Pick<typeof db, "select">
  ): Promise<boolean>;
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const matchKey = (source: string, externalId: string) =>
  `${source}:${externalId}`;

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

const matchingByCtx = new WeakMap<object, Promise<PrivateMatching | null>>();

/** Null when the connection is not personal or its owner chose a space. */
export function privateMatchingFor(
  ctx: Pick<
    SyncKindContext,
    "owner" | "connectionId" | "connectionSync" | "toolId" | "kind"
  >
): Promise<PrivateMatching | null> {
  let held = matchingByCtx.get(ctx);
  if (!held) {
    held = buildPrivateMatching(ctx);
    matchingByCtx.set(ctx, held);
  }
  return held;
}

async function buildPrivateMatching(
  ctx: Pick<
    SyncKindContext,
    "owner" | "connectionId" | "connectionSync" | "toolId" | "kind"
  >
): Promise<PrivateMatching | null> {
  if (chosenSpaceOf(ctx.connectionSync?.intake) !== null) return null;
  // A connection with no registry row (nor an id that could name one) shares
  // nothing: it is personal. A failed read throws.
  const [row] = UUID.test(ctx.connectionId)
    ? await db
        .select({ podWide: secrets.isPodWide })
        .from(secrets)
        .where(eq(secrets.id, ctx.connectionId))
        .limit(1)
    : [];
  if (row?.podWide === true) return null;
  const owner = await readerOfOwner(ctx);
  const stored = (): PrivateMatchesState =>
    (ctx.connectionSync?.state.privateMatches as
      PrivateMatchesState | undefined) ?? {};
  const pending: PrivateMatchesState = {};
  let others: Promise<string[]> | null = null;
  const othersOf = () =>
    (others ??= db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          ne(users.id, owner),
          ne(users.id, ctx.owner),
          // The owner's own agents, apps' agents included, read a record only
          // through the owner's floor: they add no reader. (A seat an app's
          // agent holds in a SPACE is a grant of its own: `othersReadSpace`
          // counts it.)
          drizzleSql`NOT (COALESCE(${users.userType}, '') = 'agent' AND ${users.createdByUserId} IS NOT DISTINCT FROM ${owner})`
        )
      )
      .then((rows) => rows.map((r) => r.id)));
  return {
    async classify(entityId, item) {
      if (!entityId) return "none";
      if (!(await this.canMatch(entityId))) {
        const [own] = await db
          .select({ id: entityExternalLinks.id })
          .from(entityExternalLinks)
          .where(
            and(
              eq(entityExternalLinks.entityId, entityId),
              eq(entityExternalLinks.provider, item.source),
              eq(entityExternalLinks.externalId, item.externalId),
              eq(entityExternalLinks.nangoConnectionId, ctx.connectionId)
            )
          )
          .limit(1);
        return own ? "held" : "none";
      }
      const readers = await othersOf();
      if (readers.length === 0) return "own";
      // The entity read floor of every other person: the one question "who
      // reads it", asked of the one rule that answers it.
      const [seen] = await db
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.id, entityId),
            or(...readers.map((u) => entityReadVisibleWhere(u)))
          )
        )
        .limit(1);
      return seen ? "held" : "own";
    },
    known(source, externalId) {
      const key = matchKey(source, externalId);
      return pending[key]?.entityId ?? stored()[key]?.entityId ?? null;
    },
    remember(source, externalId, entityId) {
      pending[matchKey(source, externalId)] = {
        entityId,
        at: new Date().toISOString(),
      };
    },
    async flush() {
      const fresh = Object.keys(pending);
      if (fresh.length === 0) return;
      const next: PrivateMatchesState = { ...stored(), ...pending };
      const keys = Object.keys(next);
      if (keys.length > PRIVATE_MATCHES_CAP) {
        keys
          .sort((a, b) => next[a]!.at.localeCompare(next[b]!.at))
          .slice(0, keys.length - PRIVATE_MATCHES_CAP)
          .forEach((k) => delete next[k]);
      }
      await patchKindState(ctx, { privateMatches: next });
      if (ctx.connectionSync) ctx.connectionSync.state.privateMatches = next;
      for (const k of fresh) delete pending[k];
    },
    async canMatch(entityId, executor = db) {
      const rows = await executor
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, entityId), entityReadVisibleWhere(owner)))
        .limit(1);
      return rows.length > 0;
    },
  };
}
