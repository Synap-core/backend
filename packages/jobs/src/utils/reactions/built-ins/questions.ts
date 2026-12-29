/**
 * The built-in rules of one area (`area: "questions"`). Questions: asked, answered, and the asks several sessions share.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";
import { HEARS_EVERY_FACT } from "./hears.js";

const ROOM_ASKS_ALWAYS_ON =
  "It is how a question reaches its session's room and closes there: paused, the room would show no question, or one already answered.";

/**
 * The room projector's three triggers. It only reconciles the room's cards, so
 * it hears every move (a rule's own too) and no chain depth stops it.
 */
const ROOM_ASKS = {
  via: { link: "subject" },
  do: { effect: "converge_asks" },
  ...HEARS_EVERY_FACT,
  source: "built_in",
  area: "questions",
  enabled: true,
  alwaysOn: { why: ROOM_ASKS_ALWAYS_ON },
} as const;

const SETTLE_MERGED_ALWAYS_ON =
  "Sessions that ask for the same thing share one card: paused, the others would wait on an answer that never reaches them.";

/** What the two rules about a decision's question share: only WHEN and id differ. */
const DECISION_ASK = {
  via: { link: "subject" },
  do: { effect: "ask_decision" },
  // One question per decision, and asking it changes no decision: no loop.
  ...HEARS_EVERY_FACT,
  source: "built_in",
  area: "questions",
  enabled: true,
  alwaysOn: {
    why: "Without it a decision an agent proposes waits with nobody asked, and one you took goes on asking.",
  },
} as const;

export const QUESTIONS_REACTIONS: readonly BuiltInReaction<"questions">[] = [
  {
    // The run reaper moves a run nobody claimed to `blocked`; the question kind
    // re-reads the run (still blocked, no card of its automation open) and
    // asks through the one run ask door, keyed so a redelivery asks once.
    id: "builtin:blocked-run-asks-you",
    title: "A run nobody started asks you who should run it",
    when: { subjectType: "playbook_run", to: ["blocked"] },
    via: { link: "subject" },
    do: { effect: "ask", question: "run_blocked" },
    order: 25,
    // It hears every move to blocked, whoever made it: an act, it moves no
    // status.
    hearsUnchained: true,
    source: "built_in",
    area: "questions",
    enabled: true,
    alwaysOn: {
      why: "It is how a run nobody started reaches you: paused, such a run would sit blocked with no one asked about it.",
    },
  },
  {
    // Only decisions: any other thing's write, by far the most, queues nothing.
    // So every door that owes one of these facts must say the thing's kind.
    id: "builtin:proposed-decision-asks-you",
    title: "A decision an agent proposes asks you",
    when: {
      on: "fact",
      type: [
        OperationalEventTypes.ENTITY_CREATED.type,
        OperationalEventTypes.ENTITY_UPDATED.type,
      ],
      where: { profileSlug: ["decision"] },
    },
    ...DECISION_ASK,
    order: 26,
  },
  {
    id: "builtin:moved-decision-asks-or-closes",
    title: "A decision proposed again asks you; one that is decided stops",
    when: { subjectType: "entity", profileSlug: ["decision"] },
    ...DECISION_ASK,
    order: 27,
  },
  {
    // R5c: was four reactors on the answer's event, each matching a slot
    // kind or a label (`run-blocked-answer`, `agent-choice-redispatch`,
    // `agent-template-answer`, `pod-care-answer`). One router: the answered
    // slot's question KIND picks the code that asked it.
    id: "builtin:answer-reaches-its-question",
    title: "Your answer reaches what asked the question",
    when: {
      on: "fact",
      type: [OperationalEventTypes.FOCUS_SESSION_SLOT_ANSWERED.type],
    },
    via: { link: "subject" },
    do: { effect: "route_answer" },
    order: 80,
    // The reactors it replaces heard every answer, whoever relayed it: an
    // act, it moves no status itself.
    hearsUnchained: true,
    source: "built_in",
    area: "questions",
    enabled: true,
    alwaysOn: {
      why: "It is how your answers reach what asked them: paused, every answer would be recorded and nothing would act on it.",
    },
  },
  {
    // S4: several sessions asked for one thing and share its card. Every way
    // an ask stops being the person's: answered, done, retired, handed back.
    id: "builtin:ended-ask-settles-merged",
    title: "Doing something once settles it for every session that asked",
    when: {
      subjectType: "slot",
      to: ["answered", "done", "retired", "pending"],
    },
    via: { link: "subject" },
    do: { effect: "settle_merged_asks" },
    order: 90,
    hearsUnchained: true,
    source: "built_in",
    area: "questions",
    enabled: true,
    alwaysOn: { why: SETTLE_MERGED_ALWAYS_ON },
  },
  {
    // …and the session holding the card ended with the ask still owed.
    id: "builtin:ended-session-frees-merged",
    title: "A session that ends hands its shared card to the next that asked",
    when: { subjectType: "focus_session", category: ["done", "lost"] },
    via: { link: "subject" },
    do: { effect: "settle_merged_asks" },
    order: 91,
    hearsUnchained: true,
    source: "built_in",
    area: "questions",
    enabled: true,
    alwaysOn: { why: SETTLE_MERGED_ALWAYS_ON },
  },
  {
    // Decision 36d5d901: every ask lands in its session's room. The facts
    // after which an ask may have changed: posed, answered, done, withdrawn,
    // handed back, a relay corrected, and a hand-off with no typed `ask`
    // (which owes no `slot_asked`).
    ...ROOM_ASKS,
    id: "builtin:asks-land-in-room",
    title: "A question to you shows in its session's room",
    when: {
      on: "fact",
      type: [
        OperationalEventTypes.FOCUS_SESSION_SLOT_ASKED.type,
        OperationalEventTypes.FOCUS_SESSION_SLOT_ANSWERED.type,
        OperationalEventTypes.FOCUS_SESSION_SLOT_ATTESTED.type,
        OperationalEventTypes.FOCUS_SESSION_QUESTION_WITHDRAWN.type,
        OperationalEventTypes.FOCUS_SESSION_SLOT_HANDED_BACK.type,
        OperationalEventTypes.FOCUS_SESSION_RELAY_CORRECTED.type,
        OperationalEventTypes.FOCUS_SESSION_NEEDS_YOU_RAISED.type,
      ],
    },
    order: 95,
  },
  {
    // A planned session that starts, or one that ends.
    ...ROOM_ASKS,
    id: "builtin:room-follows-session",
    title: "A session that moves keeps its room's questions current",
    when: { subjectType: "focus_session" },
    order: 96,
  },
  {
    ...ROOM_ASKS,
    id: "builtin:room-follows-outcome",
    title: "An outcome that moves keeps its room's questions current",
    when: { subjectType: "slot" },
    order: 97,
  },
];
