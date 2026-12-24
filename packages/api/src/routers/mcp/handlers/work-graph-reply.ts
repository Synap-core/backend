/**
 * `synap_get_work_graph`'s reply, sized to the MCP reply budget by whole
 * NODES (finding 912b545f, 4 Dec 2026: the door enriched 553 nodes for 3.3 s,
 * then the reply cap cut its largest list and kept 1 node, and none of its
 * PRs).
 *
 * Two steps, both before anything is cut by the cap:
 *   1. the window is narrowed BEFORE the graph is built
 *      ({@link MCP_WORK_GRAPH_CEILING}, `buildWorkGraph`'s `ceiling`), so the
 *      door enriches the nodes it can send, not the window's hundreds;
 *   2. {@link fitWorkGraphReply} keeps the most nodes (read order: window
 *      first, open first) whose reply fits {@link FIT_BUDGET_CHARS}, each with
 *      its edges, PRs, holds, goals and things (`keepWorkGraphNodes`). The
 *      nodes it leaves out are counted in `window.omitted`.
 *
 * Kept apart from `session.ts` with type-only imports of the graph service:
 * the handler module loads the service on call, never at tool-listing time.
 */
import type { WorkGraph } from "../../../services/focus-sessions/work-graph.js";
import { FIT_BUDGET_CHARS } from "./fit-reply.js";
import { replyJson } from "./shared.js";

/**
 * At most this many window sessions are built for the MCP door. A lean node
 * with its PR and edges is ~0.6-1 KB of reply, so the budget holds a few
 * dozen; the rest of the window is counted, and a goal, wave, project or
 * playbook narrows it.
 */
export const MCP_WORK_GRAPH_CEILING = 40;

/**
 * The graph with the most leading nodes whose reply (`replyOf`) fits
 * `budget`: a binary search over the node count, each candidate cut by
 * `keep` (`keepWorkGraphNodes`). Returns the graph untouched when it fits.
 * At least one node is kept when there is one: the reply cap then fits what
 * a single node cannot.
 */
export function fitWorkGraphReply(
  graph: WorkGraph,
  replyOf: (g: WorkGraph) => unknown,
  keep: (g: WorkGraph, n: number) => WorkGraph,
  budget: number = FIT_BUDGET_CHARS
): WorkGraph {
  const fits = (g: WorkGraph) => replyJson(replyOf(g)).length <= budget;
  if (fits(graph)) return graph;
  let lo = graph.nodes.length > 0 ? 1 : 0;
  let hi = graph.nodes.length - 1;
  let best = keep(graph, lo);
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const cut = keep(graph, mid);
    if (fits(cut)) {
      best = cut;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}
