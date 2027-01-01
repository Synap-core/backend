/**
 * The access area's reaction effects and notices: registered at boot by
 * apps/api (`REACTION_AREA_EFFECTS`, `REACTION_AREA_NOTICES`, one loop).
 */
import {
  LEFT_OUT_NOTIFICATION_TYPE,
  leftOutConversationNotice,
} from "../../../notifications/left-out-conversation-notice.js";
import {
  POD_KEY_NOTIFICATION_TYPE,
  podKeyNotice,
} from "../../../notifications/pod-key-created-notice.js";
import type { ReactionNoticeDeclaration } from "../notify-effect.js";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { liftAccessBlockReactionEffect } from "../lift-access-block-effect.js";

export const ACCESS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // A decided request lifts the sessions it blocked.
  liftAccessBlockReactionEffect,
];

/** The words of the notices this area's rules send (`notify`). */
export const ACCESS_REACTION_NOTICES: readonly ReactionNoticeDeclaration[] = [
  // An automation left its person's conversation out.
  { type: LEFT_OUT_NOTIFICATION_TYPE, build: leftOutConversationNotice },
  // A key for the pod was made or replaced.
  { type: POD_KEY_NOTIFICATION_TYPE, build: podKeyNotice },
];
