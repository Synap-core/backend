/**
 * The built-in rules of one area (`area: "things"`). Things: what a thing's
 * own move makes (a repeating item's next one), and when you last spoke to
 * someone.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
import { REPEAT_PROPERTY } from "@synap-core/types/repeat";
import {
  INTERACTION_RELATION_TYPES,
  OUTREACH_INTERACTION_MOVES,
  OUTREACH_TOUCH_KIND,
} from "@synap/database/interaction-kinds";
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";
import { HEARS_EVERY_FACT } from "./hears.js";

/** What the two "last spoke to" rules share: only their WHEN and id differ. */
const NOTES_INTERACTION = {
  via: { link: "subject" },
  do: { effect: "note_interaction" },
  // The date only moves forward and moves no status, so it cannot loop.
  ...HEARS_EVERY_FACT,
  alwaysOn: {
    why: "Without it \u201clast spoke to\u201d goes stale, and people you just talked to look neglected.",
  },
  source: "built_in",
  area: "things",
  enabled: true,
} as const;

export const THINGS_REACTIONS: readonly BuiltInReaction<"things">[] = [
  {
    // Recurring items, the close half: was the `repeat-next` reactor on the
    // status door's event. The effect reads the thing again (it must still
    // carry a `repeat` and stand closed) and the door makes at most one next
    // item, so a redelivered move answers `exists`. The past-due half stays
    // the hourly sweep (`workers/repeat-next.ts`).
    id: "builtin:closed-repeat-makes-next",
    title: "A repeating item that is closed makes its next one",
    when: {
      subjectType: "entity",
      category: ["done", "lost"],
      ownLifecycle: true,
      notFromCategory: ["done", "lost"],
      // The effect re-reads it (`create-next-occurrence-effect.ts`).
      carries: REPEAT_PROPERTY,
    },
    via: { link: "subject" },
    do: { effect: "create_next_occurrence" },
    order: 60,
    // The reactor it replaces heard every close, whoever made it: a stage's
    // approved work or a roll-up closing a repeating thing must still make
    // its next one. Safe: the effect is an act and moves no status.
    hearsUnchained: true,
    source: "built_in",
    area: "things",
    enabled: true,
  },
  {
    // Only the links an interaction is read from: any other link, by far the
    // most, queues nothing.
    id: "builtin:linked-meeting-notes-last-spoke",
    title:
      "A meeting or a talk you link updates when you last spoke to someone",
    when: {
      on: "fact",
      type: [OperationalEventTypes.RELATION_CREATED.type],
      where: { relationType: INTERACTION_RELATION_TYPES },
    },
    ...NOTES_INTERACTION,
    order: 61,
  },
  {
    id: "builtin:sent-outreach-notes-last-spoke",
    title:
      "An outreach sent or answered updates when you last spoke to someone",
    when: {
      subjectType: "entity",
      profileSlug: [OUTREACH_TOUCH_KIND],
      to: OUTREACH_INTERACTION_MOVES,
    },
    ...NOTES_INTERACTION,
    order: 62,
  },
];
