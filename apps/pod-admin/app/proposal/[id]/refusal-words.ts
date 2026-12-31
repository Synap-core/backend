import { en, type proposalPageT } from "./copy";

const REFUSALS = [
  "refusal.accountOfAnother",
  "refusal.ofNobody",
  "refusal.notStarted",
  "refusal.mayNotStart",
  "refusal.wrongRuntime",
] as const;

/**
 * The pod stores a refusal as an English sentence, bare or inside "Couldn't
 * apply — …": one this page knows is said in the reader's language, any other
 * as it came.
 */
export function refusalWords(
  reason: string | null,
  t: ReturnType<typeof proposalPageT>
): string | null {
  const key = REFUSALS.find((k) => reason?.includes(en[k].replace(/\.$/, "")));
  return key ? t(key) : reason;
}
