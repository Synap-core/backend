/**
 * The reads behind the start block and the generated always-on skill.
 *
 * An agent turn asks for the start block (orient) AND the generated skill (the
 * IS skill read) on every turn of a space, and the contract costs reads per
 * output kind. So the result is kept STALE-WHILE-REVALIDATE: fresh for
 * `CONTRACT_FRESH_MS`; after that served at once, as it stands, for up to
 * `CONTRACT_STALE_MS` while ONE background refresh runs (single-flight). Only a
 * SUCCESSFUL read is kept, a failed refresh keeps the last good value (its
 * `derivedAt` says how old it is), and the first read of a cold key keeps the
 * bounded wait and says `unavailable` with the real reason when it is exceeded
 * (the read goes on and is kept, so the next call is warm).
 *
 * Who a result is served to: the key is reader + agent + space + scope + the
 * key's GRANT. An unfenced `*` grant (or none: a person) shares as one; a
 * fenced grant keys by its fingerprint (`grantFingerprint`), so a narrower key
 * never gets what a wider one read, and two keys with the same grant share.
 * A `start` scope result is never served to a `full` reader; a `full` result
 * serves a `start` reader (it holds everything the start block renders). A full
 * orient asks for a fresh read (`fresh`) and refreshes what the cache holds.
 */
import { getRequestGrant } from "@synap/database";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import { grantFingerprint } from "../../access/grant-fingerprint.js";
import { createLogger } from "@synap-core/core";
import { spacesWithinRequestGrant } from "../../utils/grant-spaces.js";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import {
  SpaceContractNotFound,
  type ContractScope,
  type SpaceContract,
} from "./space-contract.js";
import {
  readSpaceContract,
  type SpaceContractReader,
} from "./space-contract-sources.js";
import {
  HOW_WE_WORK_SLUG,
  buildSpaceStart,
  renderHowWeWorkHere,
  type SpaceStart,
} from "./space-start.js";

const logger = createLogger({ module: "space-start-read" });

/** A kept contract is served without a refresh for this long (counts stay near-live). */
export const CONTRACT_FRESH_MS = 45_000;
/** After that it is served as it stands, and refreshed behind, until this age. */
export const CONTRACT_STALE_MS = 300_000;
const CONTRACT_CACHE_MAX = 200;

interface Hit {
  startedAt: number;
  contract: SpaceContract;
  /** When the last background refresh of this entry failed (a backoff, not a fact). */
  failedAt?: number;
}

const cache = new Map<string, Hit>();
const inflight = new Map<string, Promise<SpaceContract>>();

const keyOf = (
  reader: SpaceContractReader,
  workspaceId: string,
  grant: string,
  scope: ContractScope
): string =>
  JSON.stringify([
    reader.userId,
    reader.agentUserId ?? "",
    workspaceId,
    grant,
    scope,
  ]);

/** Test seam: forget every kept contract. */
export function clearSpaceContractCache(): void {
  cache.clear();
  inflight.clear();
}

const isNotFound = (e: unknown): boolean =>
  e instanceof Error && e.name === "SpaceContractNotFound";

export async function readSpaceContractShared(
  reader: SpaceContractReader,
  workspaceId: string,
  opts: {
    fresh?: boolean;
    /** What to derive: the whole contract (default) or only the start block's part. */
    scope?: ContractScope;
    /** Answer "took too long" after this long; the read goes on and is kept. */
    timeoutMs?: number;
    /**
     * The caller already checked that the reader (person and key grant) may read
     * this space in this request (orient's pin check). Every other caller is
     * checked again on a kept hit: a hit skips the space read that checks it.
     */
    accessChecked?: boolean;
    now?: () => number;
    read?: typeof readSpaceContract;
    /** Test seam: the spaces the person may read. */
    visibleSpaces?: (userId: string) => Promise<string[]>;
  } = {}
): Promise<SpaceContract> {
  const now = opts.now ?? Date.now;
  const read = opts.read ?? readSpaceContract;
  const scope: ContractScope = opts.scope ?? "full";
  // A key's GRANT narrows every read of the contract (scopedDb) and is not part
  // of (user, agent, space): two keys of one user can hold different grants.
  // The grant is part of the key: `*` (full access, or no grant) shares as one;
  // a fenced grant is its own fingerprint.
  const grant = getRequestGrant();
  const grantKey =
    grant && isFencedGrant(grant) ? `g:${grantFingerprint(grant)}` : "*";
  const key = keyOf(reader, workspaceId, grantKey, scope);
  // A `full` contract holds everything a `start` reader renders.
  const fullKey =
    scope === "start" ? keyOf(reader, workspaceId, grantKey, "full") : null;
  const within = (p: Promise<SpaceContract>): Promise<SpaceContract> => {
    if (!opts.timeoutMs) return p;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `the space contract could not be read yet (it took longer than ${opts.timeoutMs} ms): retry`
              )
            ),
          opts.timeoutMs
        );
      }),
    ]).finally(() => clearTimeout(timer));
  };

  const evict = () => {
    cache.delete(key);
    if (fullKey) cache.delete(fullKey);
  };

  /** ONE read in flight per key; a success is kept, a failure leaves nothing. */
  const refresh = (): Promise<SpaceContract> => {
    // A `fresh` read never joins one already running (it asked for a new one).
    const pending = opts.fresh ? undefined : inflight.get(key);
    if (pending) return pending;
    const startedAt = now();
    const run = read(reader, workspaceId, { scope }).then(
      (contract) => {
        if (cache.size >= CONTRACT_CACHE_MAX) {
          for (const [k, v] of cache)
            if (now() - v.startedAt > CONTRACT_STALE_MS) cache.delete(k);
          if (cache.size >= CONTRACT_CACHE_MAX) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
        }
        // An older read that finishes late never replaces a fresher one.
        const prev = cache.get(key);
        if (!prev || prev.startedAt <= startedAt) {
          // Delete then set: a refreshed entry moves to the back of the order.
          cache.delete(key);
          cache.set(key, { startedAt, contract });
        }
        return contract;
      },
      (err: unknown) => {
        // A space the reader lost is never served again from what was kept.
        if (isNotFound(err)) evict();
        else {
          const kept = cache.get(key);
          if (kept) kept.failedAt = now();
        }
        throw err;
      }
    );
    inflight.set(key, run);
    const done = () => {
      if (inflight.get(key) === run) inflight.delete(key);
    };
    run.then(done, done);
    return run;
  };

  if (!opts.fresh) {
    const own = cache.get(key);
    const wider = fullKey ? cache.get(fullKey) : undefined;
    const hit =
      own && wider
        ? wider.startedAt > own.startedAt
          ? wider
          : own
        : (own ?? wider);
    if (hit && now() - hit.startedAt < CONTRACT_STALE_MS) {
      // A kept hit skips the space read that checks the person's floor and the
      // key's grant: check them here, so a person removed from the space (or a
      // key not naming it) is refused at once, never served what was kept.
      if (!opts.accessChecked) {
        const visible = spacesWithinRequestGrant(
          await (opts.visibleSpaces ?? getUserWorkspaceIds)(reader.userId)
        );
        if (!visible.includes(workspaceId)) {
          evict();
          throw new SpaceContractNotFound(workspaceId);
        }
      }
      const age = now() - hit.startedAt;
      if (age < CONTRACT_FRESH_MS) return hit.contract;
      // Stale: served as it stands (`derivedAt`/`ageSeconds` say how old); ONE
      // refresh runs behind, and not again within the fresh window of a failure.
      if (
        hit.failedAt === undefined ||
        now() - hit.failedAt >= CONTRACT_FRESH_MS
      )
        refresh().catch((err: unknown) =>
          logger.warn(
            { err, workspaceId },
            "space contract refresh failed: the last good read is kept"
          )
        );
      return hit.contract;
    }
  }
  return within(refresh());
}

/** The start block of a space; rejects as the contract does (no such space). */
export async function readSpaceStart(
  reader: SpaceContractReader,
  workspaceId: string,
  opts: Parameters<typeof readSpaceContractShared>[2] = {}
): Promise<SpaceStart> {
  // The start block renders only the start scope's part of the contract.
  return buildSpaceStart(
    await readSpaceContractShared(reader, workspaceId, {
      scope: "start",
      ...opts,
    })
  );
}

/**
 * What the skills door appends for an agent turn pinned on a space: the
 * generated skill's text, or a skill that SAYS the contract could not be read
 * (a failed derivation is never an absent skill, nor an empty one). `null` only
 * when the reader cannot see the space.
 */
export async function readHowWeWorkHere(
  reader: SpaceContractReader,
  workspaceId: string,
  opts: Parameters<typeof readSpaceContractShared>[2] = {}
): Promise<ReturnType<typeof renderHowWeWorkHere> | null> {
  try {
    return renderHowWeWorkHere(await readSpaceStart(reader, workspaceId, opts));
  } catch (e) {
    if (e instanceof Error && e.name === "SpaceContractNotFound") return null;
    return {
      slug: HOW_WE_WORK_SLUG,
      name: "How we work here",
      description: "This space's way of working could not be read this turn.",
      body:
        "## How we work here\nThis space's way of working (its path, rules and side spaces) could not be read this turn. " +
        "Do not assume it has none: say so, and read it again before you act.",
    };
  }
}
