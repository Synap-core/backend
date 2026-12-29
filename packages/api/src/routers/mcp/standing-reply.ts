/**
 * The `standing` block on a tool REPLY (K2 W1): `synap_orient` and
 * `synap_start_session` (created or deduped) hand an agent that connects the
 * pod's standing rules, in a tool result, which every client shows its model
 * (Hermes drops the MCP `instructions`; design k2 §0.5). The block itself is
 * `standingBlockFor`'s (`services/knowhow/standing-delivery.ts`).
 *
 * Added AFTER the reply cap ran, as `yourTools` is: the rules are never cut by
 * the cap. When the block does not fit beside the reply, it is the block that
 * gives way first, never the reply's own content: first the personality's
 * words (`withoutPersonalityWords`, the rules still sent), then the whole
 * block, which shrinks to
 * `{status: 'deferred'}`, pointing at `synap_standing`, and no stamp is
 * written (nothing was sent). It carries no version: an agent that passed it
 * back as `standingVersion` would be told `unchanged` and never get the words.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AgentStandingChannel } from "@synap/database/schema";
import {
  stampStandingServed,
  standingBlockFor,
  withoutPersonalityWords,
  type StandingSpace,
} from "../../services/knowhow/standing-delivery.js";
import { REPLY_CAP_CHARS } from "./reply-cap-budget.js";

const DEFERRED_MESSAGE =
  "The pod's standing rules did not fit in this reply: read them with `standing` before you go on.";

/**
 * `result` with the calling agent's `standing` block last. An error, a reply
 * that is not one JSON object, a reply the cap cut to a head, and a caller
 * with nothing to be told (no agent, or an agent the pod runs) pass through
 * untouched.
 */
export async function withStanding(
  result: CallToolResult,
  input: {
    channel: AgentStandingChannel;
    agentUserId: string | undefined;
    personUserId: string;
    workspaceId: StandingSpace;
    knownVersion: string | undefined;
    /** The session the reply is about, when it names one. */
    sessionId?: string | undefined;
  }
): Promise<CallToolResult> {
  const first = result.content?.[0];
  if (result.isError || result.content?.length !== 1 || first?.type !== "text")
    return result;
  let parsed: unknown;
  try {
    parsed = JSON.parse(first.text);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return result;
  if ("truncated" in parsed && "head" in parsed) return result;
  const body = parsed as Record<string, unknown>;

  const block = await standingBlockFor(input);
  if (!block) return result;
  const reply = (standing: unknown): CallToolResult => ({
    ...result,
    content: [{ type: "text", text: JSON.stringify({ ...body, standing }) }],
  });
  const fits = (r: CallToolResult) =>
    (r.content[0] as { text: string }).text.length <= REPLY_CAP_CHARS;

  if (block.status === "served") {
    const fitting = [block, withoutPersonalityWords(block)].find(
      (b) => b && fits(reply(b))
    );
    if (fitting) {
      await stampStandingServed({
        agentUserId: input.agentUserId!,
        channel: input.channel,
        version: block.version!,
        personUserId: input.personUserId,
        rules: block.rules,
        sessionId: input.sessionId,
      });
      return reply(fitting);
    }
    const deferred = reply({ status: "deferred", message: DEFERRED_MESSAGE });
    return fits(deferred) ? deferred : result;
  }
  const small = reply(block);
  return fits(small) ? small : result;
}
