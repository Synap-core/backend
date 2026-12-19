/**
 * `chat:message:changed`: a message of a channel was edited, deleted, reacted
 * to or (un)pinned. Content-free on purpose (the channel, the message, what
 * changed): a reader that hears it reads the message again through its own
 * door, on its own floor. Pod admin relays it into the room cell's frame as a
 * `message-changed` room event (frame contract 46, `@synap-core/types`
 * `cell-bridge/room-events.ts`; room wave lane R2, plan 6491f645).
 *
 * The channel rides the PAYLOAD, never the explicit `channelId` of
 * `emitChatEvent`: the broadcast door then fans it out to the channel's
 * readers only when the actor is one of them (a door that let a non-reader
 * react, `toggleReaction`, does not let them speak into the room).
 */
import type { FrameRoomMessageChange } from "@synap-core/types/cell-bridge";
import { SERVER_CONVERSATION_EVENTS } from "../realtime/socket-events.js";
import {
  emitChatEvent,
  type ChatBroadcastOptions,
} from "./chat-realtime-broadcast.js";

/** The broadcast of one message change (pure: what `emitChatMessageChanged` sends). */
export function chatMessageChangedBroadcast(input: {
  channelId: string;
  messageId: string;
  change: FrameRoomMessageChange;
  userId: string;
}): ChatBroadcastOptions {
  return {
    event: SERVER_CONVERSATION_EVENTS.CHAT_MESSAGE_CHANGED,
    data: {
      channelId: input.channelId,
      messageId: input.messageId,
      change: input.change,
    },
    userId: input.userId,
  };
}

/** Tell the channel's readers a message changed (fire and forget). */
export function emitChatMessageChanged(input: {
  channelId: string;
  messageId: string;
  change: FrameRoomMessageChange;
  userId: string;
}): void {
  emitChatEvent(chatMessageChangedBroadcast(input));
}

/**
 * The broadcast of a change the POD wrote on a message (a question's answer
 * stamp, a route choice settled, a relay dropped): no person acted on the
 * channel, so the channel is named EXPLICITLY (the server wrote the row it
 * names, nothing caller-shaped reaches it) and the broadcast door fans it out
 * to the channel's readers. Content-free, like every message change.
 */
export function podMessageChangedBroadcast(input: {
  channelId: string;
  messageId: string;
  change: FrameRoomMessageChange;
}): ChatBroadcastOptions {
  return {
    event: SERVER_CONVERSATION_EVENTS.CHAT_MESSAGE_CHANGED,
    data: {
      channelId: input.channelId,
      messageId: input.messageId,
      change: input.change,
    },
    channelId: input.channelId,
  };
}

/** Tell the channel's readers the pod changed one of its messages (fire and forget). */
export function emitPodMessageChanged(input: {
  channelId: string;
  messageId: string;
  change: FrameRoomMessageChange;
}): void {
  emitChatEvent(podMessageChangedBroadcast(input));
}
