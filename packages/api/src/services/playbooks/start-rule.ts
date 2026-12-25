/**
 * WHEN an agent starts what fits, and when it only names it. The one wording:
 * every reply and tool text that lists something to start uses it.
 */
export const START_RULE =
  "They clearly asked for that work: start it now. They asked a question or only mentioned something: name what fits and wait. A goal, or work that runs by itself: after their yes.";

/** What to do when nothing listed fits: a goal is still a goal. */
export const NONE_FITS =
  "None fits: say so. Something to reach, or to keep true from now on ('make sure…', 'each time…'), is still a goal, before you look for tools or an automation: write it by hand and start it after their yes, synap_start_track with projectId (or newProject), name, endState and 2 to 5 criteria. An automation then serves that goal; it never stands in for it.";

/** A list that could not be read: never the same as "none fits". */
export const STARTABLES_UNREAD = {
  status: "unavailable",
  note: "The goal templates and playbooks could not be read, so whether one fits is unknown: do not say that none does.",
} as const;
