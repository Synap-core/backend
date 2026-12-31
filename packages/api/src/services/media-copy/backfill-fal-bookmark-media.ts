/**
 * fal bookmark BACKFILL: hold, as pod files, the images fal verbs left behind
 * as bookmarks of fal's CDN (design "one door for outside media", pod
 * document a16285af, phase 6).
 *
 * Before the one door, `fal_generate_image` and the Media Lab verbs proposed a
 * `bookmark` per image, holding the CDN URL (`properties.url` on
 * `v3b.fal.media/files/...`, `provider` or, in the oldest manifests, `source`
 * = "fal.ai"; the Media Lab's carry `mediaType: "image"`). A publishing verb
 * refuses a bookmark (`no_stored_bytes`), and fal's links do not live
 * forever. This pass hands each such URL to THE door (`holdExternalMedia`,
 * origin `backfill`), as the bookmark's owner, so it becomes a governed `file`.
 *
 * OPERATOR-TRIGGERED ONLY (founder, 9 Dec 2026: a data-affecting decision
 * holds its effect until it is answered): nothing runs it on boot. The
 * operator command is `src/scripts/backfill-fal-bookmarks-cli.ts` (a provision
 * entry: `./synap exec backend node dist/scripts/backfill-fal-bookmarks.js`).
 *
 *   - DRY RUN (default): changes nothing. Counts the space's fal image
 *     bookmarks by what earlier runs did, and PROBES each unprocessed one
 *     (one guarded GET whose body is never read): `live`, `expired` (403 /
 *     404 / 410), `unreachable` (any other failure, with its reason) or
 *     `blocked` (not https, or not a fal host: no request at all).
 *   - APPLY: each unprocessed bookmark goes through the door. Held or reused
 *     (the door's sha256 ledger: a second copy of the same bytes is never a
 *     second file), proposed (a stricter policy: the bytes are held, the file
 *     lands on approval), or failed with the door's reason. An expired URL is
 *     REPORTED (counted and sampled), never a silent skip, never a failed run.
 *
 * SCOPE: ONE space, always named by the caller (Content OS first; never every
 * space by default). A bookmark is in a space when `coalesce(workspace_id,
 * home_workspace_id)` names it (the ledger's own rule,
 * `intake/known-source-hashes.ts`). Images only: a Media Lab video or video
 * job (`mediaType` video / video-job) is out of scope.
 *
 * THE BOOKMARK IS KEPT (founder): never deleted, never archived, never
 * edited; the only write on it is the system mark below.
 *
 * LINKS: the file is linked (`media_for`, through the door's governed
 * relations) ONLY to the posts the bookmark already links to, in either
 * direction, by any relation. A bookmark with no post link gets the file and
 * no link: a link is never guessed.
 *
 * THE MARK, `systemData.falMediaBackfill` on the bookmark (system state, not a
 * property), is written for every outcome a
 * retry cannot change (held, reused, proposed, a permanent failure such as
 * `expired`), so a second run skips the bookmark without a request. A passing
 * failure (timeout, 5xx, the store down) is NOT marked: the next run retries
 * it. The mark never holds the URL (only ids, a state and a reason).
 *
 * BOUNDED: keyset pages of {@link FAL_BOOKMARK_BACKFILL_BATCH} by entity id,
 * at most `limit` (default {@link FAL_BOOKMARK_BACKFILL_RUN_MAX}) bookmarks a
 * run, one network request every {@link FAL_BOOKMARK_BACKFILL_SPACING_MS}.
 * RESUMABLE without a cursor: the next run starts from the bookmarks still
 * unmarked. A store that is not configured stops the run (`stopped`).
 *
 * GOVERNANCE: the actor is the bookmark's OWNER (a person, no agent). The
 * file is minted by `entities.create` through the door's governed create, the
 * links by `relations.create`, both judged as that person's own writes in the
 * space; a policy that asks a person for review turns the file into a
 * proposal, which the report names (`proposed`, with its proposal id).
 */

import {
  db,
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  or,
  drizzleSql,
  entities,
  relations,
  liveRelationWhere,
} from "@synap/database";
import {
  COPY_IMAGE_MAX_BYTES,
  MEDIA_FOR_RELATION,
  RETRIED_FETCH_FAILURES,
  mediaHostAllowed,
  type HeldMediaItem,
  type HeldMediaLink,
  type MediaIntakeFailure,
} from "@synap-core/types/capability-media";
import {
  holdExternalMedia,
  type HoldExternalMediaDeps,
} from "./hold-external-media.js";
import { openGuardedMedia } from "./remote-fetch.js";

/** `systemData` key of the mark this pass leaves on a bookmark. */
export const FAL_BOOKMARK_BACKFILL_MARK = "falMediaBackfill";
/** Bump when what a mark asserts changes. */
export const FAL_BOOKMARK_BACKFILL_VERSION = 1;
/** fal's CDN: the first URL and every redirect must stay on it. */
export const FAL_MEDIA_HOSTS = ["fal.media", "*.fal.media"] as const;
export const FAL_BOOKMARK_BACKFILL_BATCH = 50;
/** Bookmarks one run looks at, by default. */
export const FAL_BOOKMARK_BACKFILL_RUN_MAX = 200;
/** No run looks at more than this many bookmarks. */
export const FAL_BOOKMARK_BACKFILL_RUN_CEILING = 2000;
/** One network request every this-many milliseconds. */
export const FAL_BOOKMARK_BACKFILL_SPACING_MS = 1000;
/** Ids reported per outcome. */
export const FAL_BOOKMARK_BACKFILL_SAMPLE = 10;
const PROBE_TIMEOUT_MS = 20_000;
const PROVIDER = "fal.ai";

/** A failure a later run can change: never marked, retried next run. */
const PASSING_FAILURES: ReadonlySet<MediaIntakeFailure> =
  new Set<MediaIntakeFailure>([
    ...RETRIED_FETCH_FAILURES,
    "rate_limited",
    "store_failed",
    "store_unavailable",
    "no_workspace",
  ]);

/** `systemData.falMediaBackfill` as stored. Never a URL. */
export interface FalBookmarkMark {
  v: number;
  state: "held" | "reused" | "proposed" | "failed";
  at: string;
  fileEntityId?: string;
  proposalId?: string;
  reason?: MediaIntakeFailure;
  /** The posts the file was asked to be linked to. */
  posts?: string[];
}

export type FalBookmarkOutcome =
  // dry run
  | "live"
  | "unreachable"
  | "blocked"
  // apply
  | "held"
  | "reused"
  | "proposed"
  | "failed"
  | "retry"
  // both
  | "expired";

export interface FalBookmarkSample {
  bookmarkId: string;
  fileEntityId?: string;
  proposalId?: string;
  reason?: string;
  /** Each asked post link and how it stands. */
  links?: Array<Pick<HeldMediaLink, "target" | "state">>;
}

export interface FalBookmarkBackfillReport {
  mode: "dry-run" | "apply";
  workspaceId: string;
  /** Every fal image bookmark of the space, by what earlier runs did. */
  inSpace: { total: number; byState: Record<string, number> };
  /** fal image bookmarks of other spaces or of none: not this run's. */
  elsewhere: number;
  /** Unprocessed bookmarks this run looked at. */
  scanned: number;
  /** Unprocessed bookmarks of the space this run did not reach (its limit). */
  notReached: number;
  /** Of the scanned, those already linked to a post (the file is linked too). */
  withPost: number;
  outcomes: Partial<
    Record<FalBookmarkOutcome, { count: number; sample: FalBookmarkSample[] }>
  >;
  /** Why the run stopped before its limit, if it did. */
  stopped?: "store_unavailable";
}

export interface FalBookmarkBackfillInput {
  workspaceId: string;
  /** false (default): count and probe only, write nothing. */
  apply?: boolean;
  /** Bookmarks this run looks at (default {@link FAL_BOOKMARK_BACKFILL_RUN_MAX}). */
  limit?: number;
}

export interface FalBookmarkBackfillDeps {
  database?: typeof db;
  /** The door's seams (its socket also serves the dry run's probe). */
  door?: HoldExternalMediaDeps;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  batchSize?: number;
  spacingMs?: number;
}

const URL_PROP = drizzleSql<string>`(${entities.properties} ->> 'url')`;
const MADE_SPACE = drizzleSql`coalesce(${entities.workspaceId}, ${entities.homeWorkspaceId})`;
/**
 * The mark's key, inlined (a constant, never input): a bound parameter would
 * make the selected and the grouped expression two different texts to
 * Postgres ("must appear in the GROUP BY clause").
 */
const MARK_KEY = drizzleSql.raw(`'${FAL_BOOKMARK_BACKFILL_MARK}'`);
const MARK_STATE = drizzleSql<
  string | null
>`(${entities.systemData} -> ${MARK_KEY} ->> 'state')`;

/**
 * A live fal image bookmark with an http(s) URL, in any space. `type` is the
 * PRIMARY kind the fal verbs created: a frozen literal-kind read
 * (`__tripwires__/no-kind-blind-reads.test.ts`, which says why).
 */
const FAL_IMAGE_BOOKMARK = and(
  eq(entities.type, "bookmark"),
  isNull(entities.deletedAt),
  drizzleSql`(${entities.properties} ->> 'provider' = ${PROVIDER} OR ${entities.properties} ->> 'source' = ${PROVIDER})`,
  drizzleSql`coalesce(${entities.properties} ->> 'mediaType', 'image') = 'image'`,
  drizzleSql`${URL_PROP} ~* '^https?://'`
);

const UNMARKED = drizzleSql`(${entities.systemData} -> ${MARK_KEY}) IS NULL`;

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run one pass over a space. Dry run unless `apply`. Never throws for a
 * bookmark (each ends as an outcome); throws only when the pod's own reads
 * fail.
 */
export async function backfillFalBookmarkMedia(
  input: FalBookmarkBackfillInput,
  deps: FalBookmarkBackfillDeps = {}
): Promise<FalBookmarkBackfillReport> {
  const database = deps.database ?? db;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => new Date());
  const batchSize = deps.batchSize ?? FAL_BOOKMARK_BACKFILL_BATCH;
  const spacingMs = deps.spacingMs ?? FAL_BOOKMARK_BACKFILL_SPACING_MS;
  const limit = Math.max(
    0,
    Math.min(
      input.limit ?? FAL_BOOKMARK_BACKFILL_RUN_MAX,
      FAL_BOOKMARK_BACKFILL_RUN_CEILING
    )
  );
  const apply = input.apply === true;
  const ws = input.workspaceId;
  const inSpace = and(FAL_IMAGE_BOOKMARK, drizzleSql`${MADE_SPACE} = ${ws}`);

  const [states, [elsewhereRow]] = await Promise.all([
    database
      .select({
        state: MARK_STATE,
        n: drizzleSql<number>`count(*)::int`,
      })
      .from(entities)
      .where(inSpace)
      .groupBy(MARK_STATE),
    database
      .select({ n: drizzleSql<number>`count(*)::int` })
      .from(entities)
      .where(
        and(
          FAL_IMAGE_BOOKMARK,
          drizzleSql`${MADE_SPACE} IS DISTINCT FROM ${ws}`
        )
      ),
  ]);
  const byState: Record<string, number> = {};
  let total = 0;
  for (const s of states) {
    const n = Number(s.n);
    byState[s.state ?? "unprocessed"] = n;
    total += n;
  }
  const unprocessed = byState.unprocessed ?? 0;

  const report: FalBookmarkBackfillReport = {
    mode: apply ? "apply" : "dry-run",
    workspaceId: ws,
    inSpace: { total, byState },
    elsewhere: Number(elsewhereRow?.n ?? 0),
    scanned: 0,
    notReached: 0,
    withPost: 0,
    outcomes: {},
  };
  const tally = (o: FalBookmarkOutcome, sample: FalBookmarkSample) => {
    const slot = (report.outcomes[o] ??= { count: 0, sample: [] });
    slot.count++;
    if (slot.sample.length < FAL_BOOKMARK_BACKFILL_SAMPLE) {
      slot.sample.push(sample);
    }
  };

  let cursor: string | null = null;
  let first = true;
  while (report.scanned < limit && !report.stopped) {
    const want = Math.min(batchSize, limit - report.scanned);
    const page = await database
      .select({
        id: entities.id,
        userId: entities.userId,
        title: entities.title,
        url: URL_PROP,
        role: drizzleSql<
          string | null
        >`(${entities.properties} ->> 'mediaRole')`,
      })
      .from(entities)
      .where(
        and(inSpace, UNMARKED, ...(cursor ? [gt(entities.id, cursor)] : []))
      )
      .orderBy(asc(entities.id))
      .limit(want);
    if (page.length === 0) break;
    cursor = page[page.length - 1]!.id;
    const posts = await postsLinkedTo(
      database,
      page.map((r) => r.id)
    );

    for (const row of page) {
      report.scanned++;
      const linked = posts.get(row.id) ?? [];
      if (linked.length > 0) report.withPost++;
      const url = row.url.trim();
      if (!first) await sleep(spacingMs);
      first = false;

      if (!apply) {
        const probed = await probe(url, deps.door ?? {});
        tally(probed.outcome, {
          bookmarkId: row.id,
          ...(probed.reason ? { reason: probed.reason } : {}),
        });
        continue;
      }

      const held = await holdExternalMedia(
        {
          sources: [
            { url, kind: "image", ...(row.role ? { role: row.role } : {}) },
          ],
          actor: { userId: row.userId, workspaceId: ws },
          origin: { kind: "backfill", provider: PROVIDER },
          policy: {
            kinds: ["image"],
            hosts: FAL_MEDIA_HOSTS,
            role: "generated",
            keepSourceUrl: "origin",
          },
          as: { kind: "file", ...(row.title ? { title: row.title } : {}) },
          links: {
            entities: linked.map((entityId) => ({
              entityId,
              relation: MEDIA_FOR_RELATION,
            })),
          },
        },
        deps.door ?? {}
      );
      const item = held.items[0]!;
      const outcome = outcomeOf(item);
      tally(outcome, sampleOf(row.id, item));
      if (outcome !== "retry") {
        await markBookmark(database, row.id, {
          v: FAL_BOOKMARK_BACKFILL_VERSION,
          state: item.status,
          at: now().toISOString(),
          ...(item.fileEntityId ? { fileEntityId: item.fileEntityId } : {}),
          ...(item.proposalId ? { proposalId: item.proposalId } : {}),
          ...(item.reason ? { reason: item.reason } : {}),
          ...(linked.length > 0 ? { posts: linked } : {}),
        });
      }
      if (item.reason === "store_unavailable") {
        // No storage: nothing after this can be held either.
        report.stopped = "store_unavailable";
        break;
      }
    }
    if (page.length < want) break;
  }
  report.notReached = Math.max(0, unprocessed - report.scanned);
  return report;
}

/** The report's outcome of one door item. */
function outcomeOf(item: HeldMediaItem): FalBookmarkOutcome {
  if (item.status !== "failed") return item.status;
  if (item.reason === "expired") return "expired";
  if (item.reason && PASSING_FAILURES.has(item.reason)) return "retry";
  return "failed";
}

function sampleOf(bookmarkId: string, item: HeldMediaItem): FalBookmarkSample {
  return {
    bookmarkId,
    ...(item.fileEntityId ? { fileEntityId: item.fileEntityId } : {}),
    ...(item.proposalId ? { proposalId: item.proposalId } : {}),
    ...(item.reason ? { reason: item.reason } : {}),
    ...(item.links.length > 0
      ? { links: item.links.map((l) => ({ target: l.target, state: l.state })) }
      : {}),
  };
}

/**
 * The live posts each bookmark of a page is already linked to, by any
 * relation, in either direction: ONE read for the page.
 */
async function postsLinkedTo(
  database: typeof db,
  ids: string[]
): Promise<Map<string, string[]>> {
  const rows = await database
    .select({
      source: relations.sourceEntityId,
      target: relations.targetEntityId,
      post: entities.id,
    })
    .from(relations)
    .innerJoin(
      entities,
      or(
        and(
          eq(entities.id, relations.targetEntityId),
          inArray(relations.sourceEntityId, ids)
        ),
        and(
          eq(entities.id, relations.sourceEntityId),
          inArray(relations.targetEntityId, ids)
        )
      )
    )
    .where(
      and(
        eq(entities.type, "post"),
        isNull(entities.deletedAt),
        liveRelationWhere()
      )
    );
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const bookmark = r.post === r.source ? r.target : r.source;
    if (!bookmark) continue;
    const set = out.get(bookmark) ?? new Set<string>();
    set.add(r.post);
    out.set(bookmark, set);
  }
  return new Map([...out].map(([k, v]) => [k, [...v].sort()]));
}

/** One UPDATE of the bookmark's system mark; its properties stay as they are. */
async function markBookmark(
  database: typeof db,
  id: string,
  mark: FalBookmarkMark
): Promise<void> {
  await database
    .update(entities)
    .set({
      systemData: drizzleSql`coalesce(${entities.systemData}, '{}'::jsonb) || jsonb_build_object(${MARK_KEY}, ${JSON.stringify(mark)}::jsonb)`,
    })
    .where(eq(entities.id, id));
}

/**
 * The dry run's look at one URL: the door's scheme and host rule first (no
 * request when it fails), then ONE guarded GET whose body is never read.
 */
async function probe(
  url: string,
  door: HoldExternalMediaDeps
): Promise<{
  outcome: "live" | "expired" | "unreachable" | "blocked";
  reason?: MediaIntakeFailure;
}> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { outcome: "blocked", reason: "blocked" };
  }
  if (u.protocol !== "https:") return { outcome: "blocked", reason: "blocked" };
  if (!mediaHostAllowed(u.hostname, FAL_MEDIA_HOSTS)) {
    return { outcome: "blocked", reason: "blocked_host" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const opened = await openGuardedMedia(url, {
      signal: controller.signal,
      accept: "image/*",
      maxBytes: COPY_IMAGE_MAX_BYTES,
      ...(door.fetch ? { fetch: door.fetch } : {}),
      ...(door.validate ? { validate: door.validate } : {}),
    });
    if (opened.ok) {
      try {
        await opened.res.body?.cancel();
      } catch {
        // already closed
      }
      return { outcome: "live" };
    }
    if (opened.reason === "expired") {
      return { outcome: "expired", reason: "expired" };
    }
    if (opened.reason === "blocked") {
      return { outcome: "blocked", reason: "blocked" };
    }
    return { outcome: "unreachable", reason: opened.reason };
  } finally {
    clearTimeout(timer);
  }
}
