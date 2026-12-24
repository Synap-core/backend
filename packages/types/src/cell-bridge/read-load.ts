/**
 * A frame's reads, measured per LOAD (design document aa6166ee "A declared
 * read budget per page and cell", §2-§3; finding eec3b2d7). OBSERVE ONLY:
 * nothing here refuses a read.
 *
 * A LOAD is one run of a frame: the host mints its `loadId` when it makes
 * the frame's host (`createCellBridgeHost`, `createCellFrameHost`). Both
 * hosts are made once per frame load (a host that reloads its frame, or
 * re-inits it with new inputs, makes a new host: pod admin's page and module
 * frames key their host on the frame's inputs), so the id is minted at mount
 * and again at each re-init that makes a new host. Two boundaries of this
 * measure, both on purpose: a frame that keeps its host and reads again later
 * (a refresh button, a poll) stays in the same load, so those reads add to
 * its calls and, asked after earlier ones answered, to its depth; and a host
 * remade while the frame keeps running (pod admin's page host is remade when
 * the frame's context answers) starts a new load, so that run's numbers are
 * split in two, never merged.
 *
 * The DEPTH of a read is 1 + the deepest read of the same load that had
 * already ANSWERED (with data or an error) when this one was asked. Reads
 * asked together are depth 1; a read asked only once another answered (a
 * waterfall: list, then each item's detail) is depth 2; and so on. A load's
 * depth is the depth of its deepest read.
 *
 * The host sends `loadId` and `depth` with every read to the frame read door
 * (`readLoad` on the door input), which logs them (`frame_read_log.load_id`,
 * `depth`) and never uses them for access. The door keeps only what
 * {@link sanitizeFrameReadLoad} keeps: anything else is dropped, never an
 * error. When a load passes {@link CELL_BRIDGE_DEFAULT_READ_BUDGET} the host
 * prints ONE `console.warn` for that load, naming the surface.
 */

/**
 * The default read budget of one load: at most this many reads, at most this
 * deep. Observe mode: passing it prints one warning per load and is counted
 * by the surface inspect and the `surface-over-budget` space health check;
 * nothing is refused.
 */
export const CELL_BRIDGE_DEFAULT_READ_BUDGET: Readonly<{
  calls: number;
  depth: number;
}> = Object.freeze({ calls: 20, depth: 4 });

/** The longest load id the door keeps. */
export const FRAME_READ_LOAD_ID_MAX_CHARS = 64;
/** The deepest read the door keeps (a deeper one is dropped, not clamped). */
export const FRAME_READ_MAX_DEPTH = 1000;

const LOAD_ID = /^[A-Za-z0-9_-]+$/;

/** What a host sends the door with one read: which load, how deep. */
export interface CellBridgeReadLoad {
  loadId: string;
  depth: number;
}

/**
 * What the door keeps of a read's `loadId` and `depth`, each on its own: a
 * load id is a string of 1 to {@link FRAME_READ_LOAD_ID_MAX_CHARS}
 * characters of `[A-Za-z0-9_-]`; a depth an integer from 1 to
 * {@link FRAME_READ_MAX_DEPTH}. Anything else is dropped (null), never an
 * error: the measure never fails a read.
 */
export function sanitizeFrameReadLoad(
  loadId: unknown,
  depth: unknown
): { loadId: string | null; depth: number | null } {
  return {
    loadId:
      typeof loadId === "string" &&
      loadId.length <= FRAME_READ_LOAD_ID_MAX_CHARS &&
      LOAD_ID.test(loadId)
        ? loadId
        : null,
    depth:
      typeof depth === "number" &&
      Number.isInteger(depth) &&
      depth >= 1 &&
      depth <= FRAME_READ_MAX_DEPTH
        ? depth
        : null,
  };
}

/** A fresh load id: a random uuid where the host has Web Crypto, else random base 36. */
export function mintFrameLoadId(): string {
  const c = (
    globalThis as unknown as { crypto?: { randomUUID?: () => string } }
  ).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  let id = "";
  while (id.length < 24) id += Math.random().toString(36).slice(2);
  return id.slice(0, 24);
}

/** One read of a load, begun: its depth, and `end()` once it answered. */
export interface FrameLoadRead {
  depth: number;
  /** The read answered (data or error). Idempotent. */
  end(): void;
}

export interface FrameLoadTracker {
  loadId: string;
  /** A read is asked now. */
  begin(): FrameLoadRead;
  /** The reads asked so far, and the deepest of them. */
  stats(): { calls: number; depth: number };
}

/** The depth tracker of ONE load. Pure; `mintId` for tests. */
export function createLoadTracker(
  mintId: () => string = mintFrameLoadId
): FrameLoadTracker {
  const loadId = mintId();
  // The deepest read of this load that has answered.
  let answered = 0;
  let calls = 0;
  let deepest = 0;
  return {
    loadId,
    begin() {
      const depth = answered + 1;
      calls += 1;
      if (depth > deepest) deepest = depth;
      let ended = false;
      return {
        depth,
        end() {
          if (ended) return;
          ended = true;
          if (depth > answered) answered = depth;
        },
      };
    },
    stats: () => ({ calls, depth: deepest }),
  };
}

/** Whether a load's reads so far pass the budget (strictly more calls, or deeper). */
export function frameLoadOverBudget(
  stats: { calls: number; depth: number },
  budget: { calls: number; depth: number } = CELL_BRIDGE_DEFAULT_READ_BUDGET
): boolean {
  return stats.calls > budget.calls || stats.depth > budget.depth;
}

/**
 * The read side of a host's load: begin each read, and warn ONCE per load
 * when it passes the default budget (observe mode). Used by both hosts.
 */
export function createFrameLoadMeter(
  surfaceLabel: string | undefined,
  options: {
    mintId?: () => string;
    warn?: (message: string) => void;
  } = {}
) {
  const tracker = createLoadTracker(options.mintId);
  const warn = options.warn ?? ((message: string) => console.warn(message));
  let warned = false;
  return {
    loadId: tracker.loadId,
    /** A read is handed to the host's door now: its load, and `end()` when it answered. */
    begin(): { load: CellBridgeReadLoad; end: () => void } {
      const read = tracker.begin();
      const stats = tracker.stats();
      if (!warned && frameLoadOverBudget(stats)) {
        warned = true;
        const budget = CELL_BRIDGE_DEFAULT_READ_BUDGET;
        warn(
          `[synap frame] ${surfaceLabel ?? "a frame"} passed its read budget on this load (${tracker.loadId}): ${stats.calls} reads, depth ${stats.depth} (budget: ${budget.calls} reads, depth ${budget.depth}). Observe only: nothing was refused.`
        );
      }
      return {
        load: { loadId: tracker.loadId, depth: read.depth },
        end: read.end,
      };
    },
  };
}
