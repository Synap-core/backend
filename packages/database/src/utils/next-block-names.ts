/**
 * The names of a new text, from the names and the text before it: the matcher's
 * links (`match-block-names.ts`) turned into names kept, created and retired.
 * No database, so a check over real histories runs the very code a save runs.
 */
import { randomBytes } from "node:crypto";
import type { StoredBlockName } from "../schema/document-block-names.js";
import {
  matchBlocks,
  splitNamedBlocks,
  type NamedBlock,
  type OldBlock,
} from "./match-block-names.js";

/** Removed names kept, newest last. */
export const RETIRED_NAMES_MAX = 500;

export interface BlockNames {
  blocks: StoredBlockName[];
  retired: StoredBlockName[];
}

export interface BlockNameCounts {
  kept: number;
  created: number;
  lost: number;
}

function newName(taken: ReadonlySet<string>): string {
  for (;;) {
    const name = randomBytes(8).toString("base64url");
    if (!taken.has(name)) return name;
  }
}

/** One step: the names of `after`, given the names of the blocks before it. */
function carry(
  names: BlockNames,
  before: readonly OldBlock[],
  after: readonly NamedBlock[]
): BlockNames & BlockNameCounts {
  const { from, back } = matchBlocks(
    before,
    after,
    names.retired.map((r) => r.h)
  );
  const taken = new Set([...names.blocks, ...names.retired].map((b) => b.n));
  const keptOld = new Set<number>();
  const returned = new Set<number>();
  let created = 0;
  const blocks = after.map(({ hash }, j) => {
    const link = from[j];
    if (link) {
      keptOld.add(link.old);
      return { n: names.blocks[link.old]!.n, h: hash };
    }
    const at = back[j];
    if (at !== null && at !== undefined) {
      returned.add(at);
      return { n: names.retired[at]!.n, h: hash };
    }
    created++;
    const n = newName(taken);
    taken.add(n);
    return { n, h: hash };
  });
  const gone = names.blocks.filter((_, i) => !keptOld.has(i));
  return {
    blocks,
    retired: [
      ...names.retired.filter((_, at) => !returned.has(at)),
      ...gone,
    ].slice(-RETIRED_NAMES_MAX),
    kept: blocks.length - created,
    created,
    lost: gone.length,
  };
}

/**
 * The names of `after`.
 *
 * `stored` is what the row says, `before` the text being replaced (undefined
 * when the save could not say for sure what it was). Stored names are matched
 * with the full rule only when they describe `before` block for block. Behind
 * it, or with no `before`, a name passes on identical text alone.
 */
export function nextBlockNames(
  stored: BlockNames | null,
  before: string | undefined,
  after: string
): BlockNames & BlockNameCounts & { behind: boolean } {
  const next = splitNamedBlocks(after);
  let names: BlockNames = stored ?? { blocks: [], retired: [] };
  const hashesOnly = names.blocks.map(({ h }) => ({ hash: h }));
  if (before === undefined)
    return { ...carry(names, hashesOnly, next), behind: stored !== null };
  const old = splitNamedBlocks(before);
  const describes =
    names.blocks.length === old.length &&
    old.every((b, i) => b.hash === names.blocks[i]!.h);
  let missed = 0;
  if (!describes) {
    const caughtUp = carry(names, hashesOnly, old);
    missed = caughtUp.lost;
    names = caughtUp;
  }
  const carried = carry(
    names,
    old.map((block) => ({ hash: block.hash, block })),
    next
  );
  return {
    ...carried,
    lost: carried.lost + missed,
    behind: stored !== null && !describes,
  };
}
