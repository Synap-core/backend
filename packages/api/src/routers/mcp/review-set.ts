/**
 * ONE LINK FOR THE PENDING SET — the `reviewSetUrl` of an MCP write reply.
 *
 * A write that lands as a proposal answers with its own `reviewUrl`. An agent
 * that files ten proposals in one piece of work used to hand the person ten
 * links, one approval each. The founder's rule (bdecf868) is one link with
 * every id: pod admin's review page (`/review?ids=`) lists exactly that set
 * and approves what is safe to sweep in one press.
 *
 * So every MCP write whose call filed a pending proposal also answers with
 * `reviewSetUrl`: every proposal of THIS agent still pending in the same
 * session (the sessions this call's proposals and writes were filed under),
 * this call's own included. Built once, in the adapter, from what the insert
 * door recorded (`recordFiledProposal`) — never per handler.
 *
 *  - When every proposal in it changes ONE object whose page draws changes,
 *    the link is that page (`/open/<page>/<id>?change=<oldest>`), not the list.
 *  - Omitted when the set holds one proposal: its `reviewUrl` already is the
 *    one link.
 *  - At most {@link WRITE_REVIEW_SET_CAP} ids, this call's first, then the
 *    newest; `reviewSetPartial` says how many are pending in all when the
 *    link holds fewer.
 *  - Another agent's proposals are never in it (`agent_user_id` is this
 *    agent), nor a proposal of another session.
 *  - `reviewUrl` is untouched; the link only narrows a view, every proposal
 *    is still approved through the person's own floors.
 *
 * A failed read never fails the write: the reply goes out without the link.
 */
import type { FiledProposal, WriteSessionFiling } from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { proposalOpenPath } from "@synap-core/types/proposals";
import { podAdminUrl, reviewSetUrl } from "../../utils/pod-admin-origin.js";
import {
  pendingReviewSet,
  type PendingReviewSet,
} from "../../services/proposals/pending-review-set.js";
import { parseJsonObject } from "./ui-tools.js";

const logger = createLogger({ module: "mcp/review-set" });

/** The most ids a write reply's review link holds (pod admin takes 100). */
export const WRITE_REVIEW_SET_CAP = 50;

export interface WriteReviewSet {
  reviewSetUrl: string;
  /** Only when more are pending than the link holds. */
  reviewSetPartial?: { included: number; pending: number };
}

/**
 * When the WHOLE pending set (never a capped part of it) is changes to ONE
 * object that the open-target rule draws on its page, that page's address:
 * `/open/<page>/<id>?change=<oldest>`; the page pages through the object's
 * waiting changes oldest first. Otherwise null and the list link stands.
 * The rule is `proposalOpenPath`'s; nothing of it is re-implemented here.
 */
function objectReviewUrl(set: PendingReviewSet): string | null {
  if (set.pending > set.facts.length) return null;
  const oldest = [...set.facts].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)
  );
  const paths = oldest.map((f) => proposalOpenPath(f));
  const [first] = paths;
  if (!first) return null;
  const object = (p: string | null) => p?.split("?")[0] ?? null;
  if (!paths.every((p) => object(p) === object(first))) return null;
  return podAdminUrl(first);
}

/**
 * The review set of a write call, or null when it filed no pending proposal,
 * no agent is calling, or one proposal or none is pending in its sessions.
 */
export async function writeReviewSet(input: {
  agentUserId: string | undefined;
  /** The person the agent works for, who opens the set. */
  userId: string;
  /** The pending proposals this call filed (the request ledger). */
  filed: readonly FiledProposal[];
  /** The sessions this call's writes were filed under (the request ledger). */
  filings: readonly WriteSessionFiling[];
}): Promise<WriteReviewSet | null> {
  const { agentUserId, userId, filed, filings } = input;
  if (!agentUserId || filed.length === 0) return null;
  // The group: the sessions this call's proposals and writes were filed
  // under. No session, no group: the agent's other pending proposals may
  // belong to any other piece of work.
  const sessionIds = [
    ...filed.flatMap((p) => (p.sessionId ? [p.sessionId] : [])),
    ...filings.map((f) => f.sessionId),
  ];
  try {
    const set = await pendingReviewSet({
      agentUserId,
      userId,
      sessionIds,
      leadIds: filed.map((p) => p.id),
      limit: WRITE_REVIEW_SET_CAP,
    });
    if (set.ids.length < 2) return null;
    const url = objectReviewUrl(set) ?? reviewSetUrl(set.ids);
    if (!url) return null;
    return {
      reviewSetUrl: url,
      ...(set.pending > set.ids.length
        ? {
            reviewSetPartial: {
              included: set.ids.length,
              pending: set.pending,
            },
          }
        : {}),
    };
  } catch (err) {
    logger.warn(
      { err, agentUserId },
      "mcp: could not read the pending review set; the reply goes without it"
    );
    return null;
  }
}

/**
 * Adds the review set to the tool result's JSON payload (the first text block
 * that parses as a JSON object), or appends it as one JSON text block to a
 * plain-text result. No set ⇒ the result is returned unchanged.
 */
export function withReviewSet(
  result: CallToolResult,
  set: WriteReviewSet | null
): CallToolResult {
  if (!set) return result;
  const content = Array.isArray(result.content) ? [...result.content] : [];
  const index = content.findIndex(
    (block) => block.type === "text" && parseJsonObject(block.text) !== null
  );
  if (index === -1) {
    content.push({ type: "text" as const, text: JSON.stringify(set) });
    return { ...result, content };
  }
  const block = content[index] as { type: "text"; text: string };
  content[index] = {
    ...block,
    text: JSON.stringify({ ...parseJsonObject(block.text)!, ...set }),
  };
  return { ...result, content };
}
