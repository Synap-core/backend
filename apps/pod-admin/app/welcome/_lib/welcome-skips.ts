/**
 * The member's "Skip for now", kept in this browser only. It is a dismissal,
 * never progress: the pod's own answer still decides what is done
 * (`welcome-model.ts`). Pure read/parse here; the hook owns the storage.
 */
import { WELCOME_STEP_IDS, type WelcomeStepId } from "./welcome-model";

export const WELCOME_SKIPS_KEY = "synap.welcome.skipped.v1";

/** Anything unreadable is "nothing skipped", never an error. */
export function parseSkips(raw: string | null): Set<WelcomeStepId> {
  if (!raw) return new Set();
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return new Set();
    return new Set(
      list.filter((id): id is WelcomeStepId =>
        (WELCOME_STEP_IDS as readonly unknown[]).includes(id)
      )
    );
  } catch {
    return new Set();
  }
}

export function serializeSkips(skips: ReadonlySet<WelcomeStepId>): string {
  return JSON.stringify([...skips]);
}
