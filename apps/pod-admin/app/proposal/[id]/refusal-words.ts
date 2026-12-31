import { en, type proposalPageT } from "./copy";

const REFUSALS = [
  "refusal.accountOfAnother",
  "refusal.nobodyMayApprove",
  "refusal.ofNobody",
  "refusal.notStarted",
  "refusal.mayNotStart",
  "refusal.wrongRuntime",
  "refusal.notInSpace",
  "refusal.projectNotTheirs",
  "refusal.sessionsOfAnother",
  "refusal.cannotOpenRun",
  "refusal.homeNotTheirs",
  "refusal.newChecks",
  "refusal.personLeft",
] as const;

/** The refusal that names who asked (`askers-account.ts`), by its two sentences. */
const ASKER_MAY_NOT_APPROVE =
  /asked with (.+)'s account, so nothing was sent\. .+ may not approve it here, so nobody can/;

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
  if (key) return t(key);
  const name = reason ? ASKER_MAY_NOT_APPROVE.exec(reason)?.[1] : undefined;
  if (!name) return reason;
  return name === "another person"
    ? t("refusal.nobodyMayApprove")
    : t("refusal.askerMayNotApprove", { name });
}
