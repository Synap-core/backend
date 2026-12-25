/**
 * THE ONE VERSION CHECK of a person's answer: every door that acts on a
 * question (answer, "I did this", "Not mine", ask about it, connect) asks it.
 */
import type { ExpectedOutput } from "@synap/database/schema";

/**
 * Was the question revised after the person saw version `seen`? A slot that
 * stores no version is at 1. A caller that names none is not checked.
 */
export function askRevised(
  slot: Pick<ExpectedOutput, "askVersion"> | undefined,
  seen: number | undefined
): boolean {
  return seen !== undefined && (slot?.askVersion ?? 1) !== seen;
}
