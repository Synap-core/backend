/**
 * The reads behind the start block and the generated always-on skill.
 *
 * `readSpaceContract` costs one `readFlowOf` per output kind, and an agent turn
 * asks for the start block (orient) AND the generated skill (the IS skill read)
 * on every turn of a space. So the contract is read ONCE per reader and space
 * and shared for a short while: the same call serves both, and a burst of turns
 * is one derivation. Only a SUCCESSFUL read is kept (a failure is never
 * replayed as a fact), concurrent callers share the read in flight, and the
 * cache is bounded. A full orient asks for a fresh read (`fresh`) and refreshes
 * what the cache holds.
 */
import { getRequestGrant } from "@synap/database";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import type { SpaceContract } from "./space-contract.js";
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

/** Long enough to dedupe the orient + skills pair of one turn; counts stay near-live. */
export const CONTRACT_TTL_MS = 5_000;
const CONTRACT_CACHE_MAX = 200;

interface Hit {
  startedAt: number;
  expiresAt: number;
  contract: SpaceContract;
}

const cache = new Map<string, Hit>();
const inflight = new Map<string, Promise<SpaceContract>>();

const keyOf = (reader: SpaceContractReader, workspaceId: string): string =>
  `${reader.userId}|${reader.agentUserId ?? ""}|${workspaceId}`;

/** Test seam: forget every kept contract. */
export function clearSpaceContractCache(): void {
  cache.clear();
  inflight.clear();
}

export async function readSpaceContractShared(
  reader: SpaceContractReader,
  workspaceId: string,
  opts: {
    fresh?: boolean;
    /** Answer "took too long" after this long; the read goes on and is kept. */
    timeoutMs?: number;
    now?: () => number;
    read?: typeof readSpaceContract;
  } = {}
): Promise<SpaceContract> {
  const now = opts.now ?? Date.now;
  const read = opts.read ?? readSpaceContract;
  const key = keyOf(reader, workspaceId);
  // A key's GRANT narrows every read of the contract (scopedDb) and is not part
  // of (user, agent, space): two keys of one user can hold different grants. A
  // FENCED grant's read is never served from, shared with or kept in the
  // cache. A full-access grant (`*`, the IS delegation's) narrows nothing, so
  // it reads as a person does and keeps the shared read.
  const granted = isFencedGrant(getRequestGrant());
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
  if (granted) return within(read(reader, workspaceId));
  if (!opts.fresh) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now()) return hit.contract;
    const pending = inflight.get(key);
    if (pending) return within(pending);
  }
  const startedAt = now();
  const run = read(reader, workspaceId).then((contract) => {
    if (cache.size >= CONTRACT_CACHE_MAX) {
      for (const [k, v] of cache) if (v.expiresAt <= now()) cache.delete(k);
      if (cache.size >= CONTRACT_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    }
    // An older read that finishes late never replaces a fresher one.
    const prev = cache.get(key);
    if (!prev || prev.startedAt <= startedAt)
      cache.set(key, {
        startedAt,
        expiresAt: now() + CONTRACT_TTL_MS,
        contract,
      });
    return contract;
  });
  inflight.set(key, run);
  // A failure leaves nothing behind: the next call reads again.
  const done = () => {
    if (inflight.get(key) === run) inflight.delete(key);
  };
  run.then(done, done);
  return within(run);
}

/** The start block of a space; rejects as the contract does (no such space). */
export async function readSpaceStart(
  reader: SpaceContractReader,
  workspaceId: string,
  opts: Parameters<typeof readSpaceContractShared>[2] = {}
): Promise<SpaceStart> {
  return buildSpaceStart(
    await readSpaceContractShared(reader, workspaceId, opts)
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
