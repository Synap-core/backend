/**
 * THE WORK LOOP, taught where it is used: in `synap_start_session`'s reply
 * (R5 P3, founder 17 Dec 2026: "build P1-P8 in order").
 *
 * It used to be reflex 4 of the always-on MCP `instructions` (founder
 * decision 2026-09-25, session 7c97c528: an agent worked two days with no
 * stage, no graded criteria and no post in the room, because the loop lived
 * only in a skill). It was 43 % of the instructions' bytes, paid on every
 * turn by every AI, including the one-shot ones that never open a session,
 * and some clients never show `instructions` to their model at all. A tool
 * RESULT reaches every client. So the instructions now say only "multi-step
 * work: `start_session`; its reply teaches the rest", and this is the rest,
 * read at the moment the agent starts or resumes a session.
 *
 * R5 P1 folds these steps into the one `next` field every reply will carry;
 * until then they ride as `workLoop`. Pinned by
 * `instructions-work-loop.test.ts` (each step, the order that matters) and
 * `session.work-loop-reply.test.ts` (the start reply carries it).
 */
export const SESSION_WORK_LOOP: readonly string[] = [
  "Steps: a session about a subject moves the subject's status (its update with `expectedStatus`); otherwise advance `currentStage` with `update_session`.",
  "Talk in the room: post progress, questions and results with `post_message` to `session.channelId`; your own chat may repeat them, a question as `Q-<id8>`.",
  "Only the person can do it: add an outcome with `owner:'human'`, a `blockedReason` and an `ask` (confirm, choose with one `recommended`, form, act or provide), then `wait_for_answer`.",
  "The person answered in your own chat: `relay_answer` with their words verbatim.",
  "Work that lives elsewhere is an outcome with its `ref.url`; key a code change `pr-<repo>-<n>`.",
  "To finish: `capture` what you learned (a wrong or missing step: propose it on the playbook), post evidence with `evaluate_session` (`tools:sessions`), leave what data cannot show to a separate checker or the person, close open asks, then `complete_session`.",
];
