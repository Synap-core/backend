/**
 * WHO SPOKE — which actor wrote a chat message. ONE rule for every surface:
 * the desk (`resolveMessageAuthor`, the room adapter, the Pins list) and the
 * phone (`assistantSpeakerName`). The surfaces own their directory (who is in
 * the room, with which colour and avatar); they never re-derive which id names
 * the speaker.
 *
 * What the pod records on a message row (`messages`, `@synap/database`):
 *
 *   userId            — the OWNER the row belongs to. On an agent's message it
 *                       is the person the agent acts for (`persistAssistantReply`,
 *                       `postChannelMessage`), or "system" for a bot notice —
 *                       never the agent. Read for an agent's message, it put
 *                       the owner's name (and a human avatar) on the agent's words.
 *   routedTeammateId  — the agent USER that wrote it: an agent's own post
 *                       (`postChannelMessage`, hub thread writes: `direct`), a
 *                       reply the orchestrator routed or a mention summoned.
 *   metadata.agentId  — the agent DEFINITION (`agents` row) an interactive
 *                       reply ran as (`channels.sendMessage`, Discord turns).
 *   metadata.sender   — on a message someone OUTSIDE the pod wrote
 *                       (`authorType` "external": an imported mail, a
 *                       contact's chat message), who wrote it as the provider
 *                       names them (`name`, `externalId` = their address or
 *                       provider id) and, when that sender is linked to a pod
 *                       user, `synapUserId`. Its `userId` is the OWNER the row
 *                       belongs to, never its writer: read for an imported
 *                       mail, it put "You" on every mail the owner received
 *                       (finding ecfa9a1e).
 *   direction         — on a message that went through a person's own account
 *                       (LinkedIn, mail): `outbound` = sent, `inbound` =
 *                       received. A person's sent one is stored as `role`
 *                       "assistant" + `authorType` "human" + "outbound", and
 *                       its `userId` wrote it. The direction decides:
 *                       `authorType` defaults to "human", so an old AI reply
 *                       and a notice of the pod carry the same pair without it.
 *
 * Pure and dependency-free.
 */

/** The fields of a message row the rule reads (the pod wire's own names). */
export interface SpokenMessage {
  role?: string | null;
  authorType?: string | null;
  userId?: string | null;
  routedTeammateId?: string | null;
  /** Pass it wherever the row has it: without it a sent message reads as an AI's. */
  direction?: string | null;
  metadata?: unknown;
}

/**
 * True when a PERSON sent the message through an account of their own, from
 * the pod or from the tool itself. One an AI drafted and a person approved is
 * the person's; `metadata.draftedBy` says who wrote it.
 */
export function isPersonSentMessage(message: SpokenMessage): boolean {
  return message.authorType === "human" && message.direction === "outbound";
}

/** True when an agent or a bot wrote the message, not a person. */
export function isAgentSpokenMessage(message: SpokenMessage): boolean {
  if (isPersonSentMessage(message)) return false;
  return (
    message.authorType === "ai_agent" ||
    message.authorType === "bot" ||
    message.role === "assistant"
  );
}

/**
 * True when someone outside the pod wrote the message (an imported mail, a
 * contact's chat message): no pod user is its writer unless the provider's
 * sender is linked to one (`metadata.sender.synapUserId`).
 */
export function isExternalSpokenMessage(message: SpokenMessage): boolean {
  return message.authorType === "external";
}

/** `metadata.sender` when the row carries one, else null. */
function senderOf(
  message: SpokenMessage
): { name?: unknown; externalId?: unknown; synapUserId?: unknown } | null {
  const sender = (message.metadata as { sender?: unknown } | null | undefined)
    ?.sender;
  return sender && typeof sender === "object"
    ? (sender as {
        name?: unknown;
        externalId?: unknown;
        synapUserId?: unknown;
      })
    : null;
}

const filled = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/**
 * The ids that may name the speaker, most specific first. An agent's message
 * yields the agent user (`routedTeammateId`), then the agent definition
 * (`metadata.agentId`) — never `userId`, which is its owner. A message from
 * outside the pod yields only the pod user its sender is linked to
 * (`metadata.sender.synapUserId`), never `userId` (the owner it belongs to).
 * A person's message, typed here or sent through their account, yields its
 * `userId`.
 */
export function messageSpeakerIds(message: SpokenMessage): string[] {
  if (isExternalSpokenMessage(message)) {
    const linked = filled(senderOf(message)?.synapUserId);
    return linked ? [linked] : [];
  }
  if (!isAgentSpokenMessage(message)) {
    return message.userId ? [message.userId] : [];
  }
  const agentId = (message.metadata as { agentId?: unknown } | null | undefined)
    ?.agentId;
  const ids: string[] = [];
  if (message.routedTeammateId) ids.push(message.routedTeammateId);
  if (typeof agentId === "string" && agentId && !ids.includes(agentId)) {
    ids.push(agentId);
  }
  return ids;
}

/**
 * The ONE word for an agent no directory can name (an unknown agent, a reply
 * that recorded no speaker, an agent row with no name). Every surface — desk
 * and phone — reads this, so an unknown agent is "AI" everywhere, never
 * "Agent" on one surface, "Synap" or "AI teammate" on another. The AI MARK
 * beside it carries the provenance; this is only the name.
 */
export const UNNAMED_AGENT_NAME = "AI";

/**
 * The speaker as the caller's directory knows it: the first id of
 * `messageSpeakerIds` that `lookup` resolves. `undefined` when none does — the
 * caller then shows its unnamed mark (an agent's message stays an agent's,
 * named `UNNAMED_AGENT_NAME`: never a guess, never the owner).
 */
export function resolveMessageSpeaker<P>(
  message: SpokenMessage,
  lookup: (id: string) => P | null | undefined
): P | undefined {
  for (const id of messageSpeakerIds(message)) {
    const found = lookup(id);
    if (found != null) return found;
  }
  return undefined;
}

/**
 * Who wrote a message from outside the pod, as the provider named them: the
 * sender's name, else their address or provider id (`metadata.sender`). Null
 * for a message written in the pod, or one that recorded no sender: the
 * caller then shows its word for an outside writer, never the owner ("You").
 */
export function externalSpeakerName(message: SpokenMessage): string | null {
  if (!isExternalSpokenMessage(message)) return null;
  const sender = senderOf(message);
  return filled(sender?.name) ?? filled(sender?.externalId);
}
