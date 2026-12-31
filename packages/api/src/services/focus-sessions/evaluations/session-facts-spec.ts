/**
 * `session.facts`: a criterion met by a FACT THE POD RECORDED about the
 * session, never by what an agent says. Declared as any capability check:
 *
 *   check: { kind: "capability", capability: "session.facts",
 *            params: { fact: "gate", job: "lane-x" } }
 *
 * It is not a verb of the capability registry: `evaluateSession` answers the
 * name itself (`session-facts.ts`), so no stored capability of that name can
 * stand in for it. This file is the PURE half (the arguments), so the criteria
 * write door refuses a misspelled fact without loading a reader.
 */

import { z } from "zod";

export const SESSION_FACTS_VERB = "session.facts";

/**
 * The facts:
 *   gate              a devbox job of the session ended green on the commit
 *                     (`job` names one), or the pull request's required checks
 *                     are green on its head;
 *   negative_control  a `<job>-neg` devbox job ended red, on another commit
 *                     than its green `<job>`;
 *   checks            the pull request's required checks are green on its head;
 *   merged            the pull request merged into the default branch;
 *   live              a deploy contains that merge;
 *   links             the session has child sessions (its lanes).
 */
export const SESSION_FACTS = [
  "gate",
  "negative_control",
  "checks",
  "merged",
  "live",
  "links",
] as const;
export type SessionFact = (typeof SESSION_FACTS)[number];

export const sessionFactSpecSchema = z
  .strictObject({
    fact: z.enum(SESSION_FACTS),
    /** The devbox job (without `-neg`), for `gate` and `negative_control`. */
    job: z.string().min(1).max(128).optional(),
  })
  .refine(
    (s) =>
      s.job === undefined || s.fact === "gate" || s.fact === "negative_control",
    { path: ["job"], message: "job goes with gate or negative_control only" }
  );
export type SessionFactSpec = z.infer<typeof sessionFactSpecSchema>;

/** Is this criterion's check answered by the pod's recorded facts? */
export function isSessionFactCheck(check: {
  kind?: string;
  capability?: string | null;
}): boolean {
  return check.kind === "capability" && check.capability === SESSION_FACTS_VERB;
}
