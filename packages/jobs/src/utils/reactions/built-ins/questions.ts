/**
 * The built-in rules of one area (`area: "questions"`). Questions: asked, answered, and the asks several sessions share.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";

const SETTLE_MERGED_ALWAYS_ON =
  "Sessions that ask for the same thing share one card: paused, the others would wait on an answer that never reaches them.";

export const QUESTIONS_REACTIONS: readonly BuiltInReaction<"questions">[] = [
  {
    // R5c: was the `run-blocked-ask` reactor on the run's move. The run
    // reaper moves a run nobody claimed to `blocked`; the question kind
    // re-reads the run (still blocked, no card of its automation open) and
    // asks through the one run ask door, keyed so a redelivery asks once.
    id: "builtin:blocked-run-asks-you",
    title: "A run nobody started asks you who should run it",
    when: { subjectType: "playbook_run", to: ["blocked"] },
    via: { link: "subject" },
    do: { effect: "ask", question: "run_blocked" },
    order: 25,
    // The reactor it replaces heard every move to blocked: an act, it
    // moves no status.
    hearsUnchained: true,
    source: "built_in",
    area: "questions",
    enabled: true,
    alwaysOn: {
      why: "It is how a run nobody started reaches you: paused, such a run would sit blocked with no one asked about it.",
    },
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
];
