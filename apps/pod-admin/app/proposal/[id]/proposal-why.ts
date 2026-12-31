/**
 * The review page's two WHYs — kept apart on purpose.
 *
 * `policy` is why a PERSON must decide: the governance engine's sentence,
 * named by `governanceReason`. `proposer` is why the proposer wants the change:
 * their own reasoning. Until 2026-10-12 the pod stored the policy sentence AS
 * the reasoning whenever the proposer gave none, so this page printed "Agent
 * requires proposal for all write operations." as if the agent had said it.
 * Rows written before then still carry it — `isGovernancePolicySentence` is
 * how they are told apart, and a legacy row with no code still yields its
 * policy sentence rather than losing it. The same sentence is never returned
 * twice.
 */

import {
  GOVERNANCE_POLICY_SENTENCES,
  isGovernancePolicySentence,
} from "@synap-core/types/proposals";

export interface ProposalWhy {
  /** Why approval is required, in the policy's words. */
  policy?: string;
  /** The proposer's own reasoning — only when it is genuinely theirs. */
  proposer?: string;
}

export function proposalWhy({
  governanceReason,
  reasoning,
}: {
  governanceReason?: string | null;
  reasoning?: unknown;
}): ProposalWhy {
  const text =
    typeof reasoning === "string" && reasoning.trim()
      ? reasoning.trim()
      : undefined;
  const legacyPolicy = isGovernancePolicySentence(text);
  // `Object.hasOwn`, not `in`: a code is stored text, and "toString" is not a
  // governance reason.
  const coded =
    governanceReason &&
    Object.hasOwn(GOVERNANCE_POLICY_SENTENCES, governanceReason)
      ? GOVERNANCE_POLICY_SENTENCES[
          governanceReason as keyof typeof GOVERNANCE_POLICY_SENTENCES
        ]
      : undefined;
  return {
    policy: coded ?? (legacyPolicy ? text : undefined),
    proposer: text && !legacyPolicy ? text : undefined,
  };
}

/** What the pod writes in a capture's summary itself: never the asker's words. */
const POD_WROTE =
  /^(Proposed (graph|plan): |It also names a record you cannot open)/;

/**
 * What the one who filed a capture says of it: its stored summary, which is
 * never the title. Read from the stored envelope: `request.summary` is the
 * pod's own title by the time the page has it. Null when they said nothing
 * more than `reasoning` already does.
 */
export function captureNote(data: unknown, reasoning?: string): string | null {
  const said = data as { summary?: unknown; _summary?: unknown } | null;
  const text = [said?._summary, said?.summary]
    .find((v): v is string => typeof v === "string" && v.trim() !== "")
    ?.trim();
  return !text || text === reasoning || POD_WROTE.test(text) ? null : text;
}

/**
 * The computer that made this write ask, when the pod says its COMPUTER's
 * pass decided (`askedBy`, the host step: the agent's own setting would have
 * let it act). The reason line names it as a door to its page; the mark
 * beside it (`HOST_ASKS_FIRST`) says why. Null for every other proposal, and
 * when the computer could not be named.
 */
export function askingComputer(p: {
  askedBy?: {
    principal: "agent" | "computer";
    computer?: { id: string; name: string };
  };
}): { id: string; name: string } | null {
  const by = p.askedBy;
  if (by?.principal !== "computer" || !by.computer?.name) return null;
  return by.computer;
}
