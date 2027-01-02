/**
 * A RUN THAT IS A CRITERION'S CHECK (`evaluateSession`). It runs ONE verb, which
 * reads and answers `passed`. What the run may do is a property of the run, so
 * it holds for everything called inside it, whoever calls:
 *
 *   - a verb started inside it is refused (`executeCapability`);
 *   - a write or a request is refused at the gate (`checkPermissionOrPropose`,
 *     `createPendingProposal`);
 *   - a provider is only read: each call as it is sent, one per item included
 *     (`execute-provider-verb.ts`);
 *   - a code verb reads only through its bridges (`run-skill-in-sandbox.ts`);
 *   - nothing is kept of its answer: no media, no write-back;
 *   - no job is handed to a computer (`enqueueBoxRun`, `queueRecipeRun`).
 *
 * Which verbs may be one: `check-verbs.ts`. The run's own record, meter and
 * audit event are written as for any run. A criterion whose check is refused is
 * unmeasured, and a person can judge it (`focusSessions.grade`).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { TRPCError } from "@trpc/server";

const scope = new AsyncLocalStorage<{ started: boolean }>();

/** Run `fn` as a criterion's check. */
export function runAsCheck<T>(fn: () => T): T {
  return scope.run({ started: false }, fn);
}

export function isCheckRun(): boolean {
  return scope.getStore() !== undefined;
}

/** The verb starting now: a check's own, one inside it, or neither. */
export function verbInCheck(): "own" | "inside" | null {
  const run = scope.getStore();
  if (!run) return null;
  if (run.started) return "inside";
  run.started = true;
  return "own";
}

/** How a criterion whose check is refused can still be settled. */
export const PERSON_CAN_JUDGE = "A person can judge it instead.";

/** What a check asked for and only a run that may act does. */
export class CheckOnlyReadsError extends TRPCError {
  constructor(asked: string) {
    super({
      code: "FORBIDDEN",
      message: `A criterion's check only reads: ${asked} was refused. ${PERSON_CAN_JUDGE}`,
    });
  }
}

/** Refuse `asked` inside a check; nothing anywhere else. */
export function refuseInCheck(asked: string): void {
  if (isCheckRun()) throw new CheckOnlyReadsError(asked);
}

/**
 * A GraphQL document that changes something, whatever its verb calls it: one of
 * its operations (a word outside every brace) is a mutation or a subscription.
 * Texts and comments are left out first.
 */
export function documentMutates(document: unknown): boolean {
  const text = String(document ?? "").replace(
    /"""(?:\\"""|[\s\S])*?"""|"(?:\\.|[^"\\\n])*"|#[^\n\r]*/g,
    " "
  );
  let depth = 0;
  for (const [token] of text.matchAll(/[{}()]|[A-Za-z_]\w*/g)) {
    if (token === "{" || token === "(") depth++;
    else if (token === "}" || token === ")") depth--;
    else if (depth <= 0 && (token === "mutation" || token === "subscription"))
      return true;
  }
  // Not read to its end: taken for one that changes something.
  return depth !== 0;
}
