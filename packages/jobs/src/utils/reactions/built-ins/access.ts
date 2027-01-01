/**
 * The built-in rules of one area (`area: "access"`). Joined into THE list by
 * `BUILT_IN_REACTIONS` (`../../reactions.ts`).
 */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";
import { HEARS_EVERY_FACT } from "./hears.js";

export const ACCESS_REACTIONS: readonly BuiltInReaction<"access">[] = [
  {
    // "Not now" lifts too: the door the card offered is gone.
    id: "builtin:decided-access-lifts-block",
    title: "Your decision on an access request unblocks the session",
    when: {
      on: "fact",
      type: [OperationalEventTypes.ACCESS_REQUEST_DECIDED.type],
    },
    via: { link: "subject" },
    do: { effect: "lift_access_block" },
    order: 43,
    // It lifts the open blocks once, through `session-blocks.ts`. Capped, a
    // decided request left its session blocked.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it a session stays blocked on a request you already decided.",
    },
    source: "built_in",
    area: "access",
    enabled: true,
  },
  {
    // The automation's person only: the fact is theirs, in no space. The words
    // are read again (api `notifications/left-out-conversation-notice.ts`).
    id: "builtin:left-out-conversation-told",
    title: "An automation that leaves out your conversation tells you",
    when: {
      on: "fact",
      type: [OperationalEventTypes.AUTOMATION_CONVERSATION_LEFT_OUT.type],
    },
    via: { link: "subject" },
    do: {
      effect: "notify",
      notification: "automation.conversation_left_out",
    },
    order: 57,
    // The run that left it out may itself follow a rule.
    ...HEARS_EVERY_FACT,
    // A pause holds for everybody on the pod. Each person mutes it for themselves.
    alwaysOn: {
      why: "Without it nobody learns that their own automation left a conversation out or did not start.",
    },
    source: "built_in",
    area: "access",
    enabled: true,
  },
  {
    // A key for the pod (`keyType: system`) made or replaced: the pod's owner
    // hears it, whoever made it. The facts carry no key and no type: the words
    // are read again from the key's row (api `notifications/pod-key-created-notice.ts`),
    // which says nothing for another kind of key.
    id: "builtin:pod-key-told",
    title: "A key for this pod, made or replaced, tells the owner",
    when: {
      on: "fact",
      type: [
        OperationalEventTypes.API_KEY_CREATED.type,
        OperationalEventTypes.API_KEY_ROTATED.type,
      ],
    },
    via: { link: "subject" },
    do: { effect: "notify", notification: "security.pod_key_created" },
    order: 59,
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it a key for this pod can be made, and keep working, without the owner ever hearing of it.",
    },
    source: "built_in",
    area: "access",
    enabled: true,
  },
];
