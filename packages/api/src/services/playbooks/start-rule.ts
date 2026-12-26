/**
 * WHEN an agent starts what fits, and when it only names it. The one wording:
 * every reply and tool text that lists something to start uses it.
 */
export const START_RULE =
  "They clearly asked for that work: start it now. They asked a question or only mentioned something: name what fits and wait. A goal, or work that runs by itself: after their yes.";

/** A list that could not be read: never the same as "none fits". */
export const STARTABLES_UNREAD = {
  status: "unavailable",
  note: "The goal templates and playbooks could not be read, so whether one fits is unknown: do not say that none does.",
} as const;
