/**
 * TEST FIXTURE: cleanup packs as `proposals.get` returns them (items at the
 * top of `data`, schema 3), for the model and the page tests.
 */
import {
  stableItemRef,
  widenRuleQualifier,
  type CleanupPackItemV3,
  type CleanupWidenRule,
} from "@synap-core/types/pod-hygiene";

export const PACK_IDS = {
  PROPOSAL: "11111111-1111-4111-8111-111111111111",
  OWNER: "66666666-6666-4666-8666-666666666666",
  LOSER: "22222222-2222-4222-8222-222222222222",
  WINNER: "33333333-3333-4333-8333-333333333333",
  AGENT: "55555555-5555-4555-8555-555555555555",
  KIND: "77777777-7777-4777-8777-777777777777",
} as const;

const AT = "2026-11-01T00:00:00.000Z";

export const WIDEN_RULE: CleanupWidenRule = {
  principalKind: "agent",
  agentUserId: PACK_IDS.AGENT,
  scopeKind: "pod",
  targetKind: "action",
  targetPattern: "update",
  verdict: "auto",
};

/** A duplicate an agent's analysis found: reversible, with measured facts. */
export const mergeItem: CleanupPackItemV3 = {
  ref: stableItemRef("merge_entities", PACK_IDS.LOSER),
  action: "merge_entities",
  subject: { kind: "entity", id: PACK_IDS.LOSER, name: "Acme Corp (old)" },
  params: { winnerId: PACK_IDS.WINNER, winnerName: "Acme Corp" },
  origin: "analysis",
  analysis: { verdict: "evidence", claim: "Same email and website" },
  evidence: {
    createdAt: AT,
    lastActivityAt: null,
    facts: [
      { key: "shared_email", value: 1 },
      { key: "open_deals", value: null },
    ],
  },
  reversible: true,
  risk: "low",
  snapshot: { updatedAt: AT },
};

/** A rule only a person's approval may grant. */
export const widenItem: CleanupPackItemV3 = {
  ref: stableItemRef(
    "widen_auto_approve",
    PACK_IDS.AGENT,
    widenRuleQualifier(WIDEN_RULE)
  ),
  action: "widen_auto_approve",
  subject: { kind: "agent", id: PACK_IDS.AGENT, name: "Claude-code" },
  params: { rule: WIDEN_RULE },
  evidence: { createdAt: AT, lastActivityAt: AT },
  reversible: true,
  risk: "low",
  snapshot: { updatedAt: AT },
};

/** An unused kind: pod admin has no page for a kind, and no undo. */
export const kindItem: CleanupPackItemV3 = {
  ref: stableItemRef("retire_profile", PACK_IDS.KIND),
  action: "retire_profile",
  subject: { kind: "kind", id: PACK_IDS.KIND, name: "Podcast" },
  evidence: {
    createdAt: AT,
    lastActivityAt: null,
    records: 0,
    dependents: { views: 0, automations: 0, relationTypes: 0, facets: 0 },
  },
  reversible: false,
  risk: "irreversible",
  snapshot: { updatedAt: AT },
};

/** A link an agent's analysis found: a note about a PR, with its quote. */
export function linkItem(
  n: number,
  verdict: "evidence" | "inconclusive" = "evidence"
): CleanupPackItemV3 {
  const id = `88888888-8888-4888-8888-${String(n).padStart(12, "0")}`;
  const targetId = `99999999-9999-4999-8999-${String(n).padStart(12, "0")}`;
  return {
    ref: stableItemRef("add_link", id, `relates_to>${targetId}`),
    action: "add_link",
    subject: { kind: "entity", id, name: `Note ${n}` },
    params: {
      relationType: "relates_to",
      targetId,
      targetName: `Target ${n}`,
    },
    origin: "analysis",
    analysis: { verdict, claim: `Quote ${n}: the note is about the target` },
    evidence: { createdAt: AT, lastActivityAt: AT },
    reversible: true,
    risk: "low",
    snapshot: { updatedAt: AT },
  };
}

/** An idle session, numbered so a pack can hold several. */
export function sessionItem(n: number): CleanupPackItemV3 {
  const id = `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
  return {
    ref: stableItemRef("close_session", id),
    action: "close_session",
    subject: { kind: "session", id, name: `Old session ${n}` },
    evidence: { createdAt: AT, lastActivityAt: AT },
    reversible: false,
    risk: "low",
    snapshot: { updatedAt: AT },
  };
}

/** A pack's stored `data`. */
export function packData(
  items: readonly unknown[],
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return { schema: 3, sourceId: PACK_IDS.OWNER, items, ...extra };
}

/** The proposal row `proposals.get` answers for a pack. */
export function packProposal(
  data: Record<string, unknown>,
  status = "pending"
) {
  return {
    id: PACK_IDS.PROPOSAL,
    workspaceId: null,
    targetType: "pod_hygiene",
    targetId: PACK_IDS.OWNER,
    targetName: undefined,
    proposalType: "cleanup_pack",
    status,
    agentUserId: null,
    createdAt: new Date(Date.now() - 3_600_000),
    authorName: null,
    revertable: false,
    data,
    request: { targetType: "pod_hygiene", targetId: PACK_IDS.OWNER, data },
    review: { reasoning: undefined, changes: [] },
  };
}
