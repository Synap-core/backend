/**
 * REVIEW MODE: how a host runs a cell that is not approved yet, so a person
 * sees what they would approve instead of reading its code (plan 98b7dd37
 * wave 1, security model 0d30aa11 §5). Pure, like the rest of this leaf.
 *
 * NO HOST USES IT YET (7 Dec 2026): nothing in backend (pod admin included),
 * synap-app, browser or relay passes `review`, `CELL_FRAME_REVIEW_SANDBOX` or
 * names a `{kind: "proposal"}` surface. Every guarantee below holds only once
 * a host turns it on, with BOTH the sandbox (`cellFrameSandbox`) and the host
 * option (`review`); until then it is a contract with no caller.
 *
 * A host turns it on for the frame of a candidate (a pending `cell/define`
 * proposal, read through the frame read door as `{kind: "proposal"}`), and the
 * leaf then holds, whatever the host's own code does:
 *
 *   writes   every `synap:mutate` is denied (`CELL_FRAME_REVIEW_WRITE_REFUSED`,
 *            `createCellFrameHost`); a page writes nothing anyway.
 *   network  no approved `externalHosts` reach the module frame's policy
 *            (`buildCellModuleFrameSrcdoc` with `review`): `connect-src blob:`
 *            and `img-src data: blob:` only, as for a cell that names none.
 *   links    the module host hands no navigate, open-panel or surface:open to
 *            the host's `on.*` (`createCellFrameHost`), and a page's clicked
 *            link resolves to `ignore` (`resolveFrameLink` with `review`).
 *   dialogs  the frame runs in `CELL_FRAME_REVIEW_SANDBOX` (`allow-scripts`,
 *            no `allow-modals`; `cellFrameSandbox` picks it): no `alert`,
 *            `confirm` or `prompt` drawn over the console by code nobody
 *            approved.
 *   reads    SAMPLE DATA BY DEFAULT (founder, 7 Dec 2026: until a proposal's
 *            reads are limited to what its PROPOSER could read, code nobody
 *            approved never reads the reviewer's own data on its own). Both
 *            sources read the host's `sample` and the host's read door is
 *            never called (`cellFrameReviewRead`), except a candidate written
 *            on this pod (`source: "pod"`) once the person chose "Run with my
 *            data", shown after the permissions card (`withMyData: true`):
 *            then it reads through the host's door, which names the proposal
 *            surface AND says the person opted in (`withMyData: true` on the
 *            frame read). The server answers only the reads the proposal
 *            declares, as the reviewer, and refuses every read of a proposal
 *            surface that does not carry the opt-in (403
 *            `FRAME_READ_REVIEW_SAMPLE_ONLY`), so a host that forgets the
 *            sample default still serves no real row. A pod older than the
 *            server check ignores the flag: there the host's default is the
 *            only guard. Code from outside the pod (`source: "outside"`, a
 *            marketplace preview) has no opt-in: sample data only.
 *
 * Not a frame contract change: the cell is told nothing new (its init and
 * messages are the same), the host only refuses more.
 *
 * What it cannot close (the leaf's known holes, `index.ts`): a script that
 * assigns `location` itself still leaves the frame with what it read; the
 * host sees the second load after the request left. In review the frame reads
 * sample data, or only the declared reads once the person opted in, which
 * bounds what could leave.
 */

import { CELL_FRAME_SANDBOX } from "./frame.js";
import { CELL_MODULE_FRAME_SANDBOX } from "./module-frame.js";
import type { CellBridgeParamValue, CellBridgeReadOp } from "./read-ops.js";

/** One read answered from the host's sample data (no pod read). */
export type CellFrameSampleRead = (
  op: CellBridgeReadOp,
  params: Record<string, CellBridgeParamValue>
) => Promise<unknown>;

/** Where the candidate comes from, and so what it may read. */
export type CellFrameReview =
  /**
   * Written on this pod (a pending proposal): sample data, until the person
   * chose "Run with my data" (`withMyData: true`); then the reviewer's own
   * data, declared reads only.
   */
  | { source: "pod"; sample: CellFrameSampleRead; withMyData?: boolean }
  /** From outside the pod (a marketplace preview): sample data only. */
  | { source: "outside"; sample: CellFrameSampleRead };

/**
 * The iframe `sandbox` of a frame in review, page or module: scripts only.
 * No `allow-modals` (a module frame's usual grant): code nobody approved
 * draws no browser dialog over the console.
 */
export const CELL_FRAME_REVIEW_SANDBOX = "allow-scripts";

/**
 * THE sandbox of a cell's frame: a page's (`CELL_FRAME_SANDBOX`), a module
 * frame's (`CELL_MODULE_FRAME_SANDBOX`, scripts and dialogs), or, in review,
 * `CELL_FRAME_REVIEW_SANDBOX` for both. A host in review sets this AND passes
 * `review` to its frame host: one decision, two attributes.
 */
export function cellFrameSandbox(
  frame: "page" | "module",
  review: CellFrameReview | undefined
): string {
  if (review) return CELL_FRAME_REVIEW_SANDBOX;
  return frame === "module" ? CELL_MODULE_FRAME_SANDBOX : CELL_FRAME_SANDBOX;
}

/** What a frame in review reads when it asks to write. */
export const CELL_FRAME_REVIEW_WRITE_REFUSED =
  "This view is being reviewed: it cannot make changes until it is approved.";

/**
 * The read door a frame in review uses: the host's sample data, unless the
 * candidate is this pod's and the person chose "Run with my data"
 * (`withMyData === true`, nothing else counts): then the host's own door,
 * which must forward `withMyData: true` to the frame read (the server
 * narrows it to the proposal's declared reads and refuses it without the
 * opt-in). Not in review: the host's door, unchanged.
 */
export function cellFrameReviewRead<R>(
  review: CellFrameReview | undefined,
  read: R
): R | CellFrameSampleRead {
  if (!review) return read;
  if (review.source === "pod" && review.withMyData === true) return read;
  return review.sample;
}
