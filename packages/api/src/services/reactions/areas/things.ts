/**
 * The things area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop).
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { createNextOccurrenceReactionEffect } from "../create-next-occurrence-effect.js";
import { noteInteractionReactionEffect } from "../note-interaction-effect.js";
import { retirePlaybookStartsReactionEffect } from "../retire-playbook-starts-effect.js";
import { tellOtherRoomsReactionEffect } from "../tell-other-rooms-effect.js";

export const THINGS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // Recurring items, the close half: a repeating thing closed gets its ONE
  // next item (`builtin:closed-repeat-makes-next`, time plan slice 11),
  // through the next-item door.
  createNextOccurrenceReactionEffect,
  // A meeting linked or an outreach sent: when you last spoke to them.
  noteInteractionReactionEffect,
  // An edited thing or document: a line in the other rooms that name it.
  tellOtherRoomsReactionEffect,
  // A playbook that leaves `active`: what started it is switched off.
  retirePlaybookStartsReactionEffect,
];
