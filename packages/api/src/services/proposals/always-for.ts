/**
 * "ALWAYS", the server half (design c38564eb, B1/B5): for one request, the
 * kind a standing rule would name, and the WAITING requests each level's rule
 * would decide — the dry run behind "Also approve the N waiting like this one".
 *
 * Read only. Nothing here approves or saves anything: the sheet saves the rule
 * through `governanceRules.create` and approves the waiting ones it lists
 * through `proposals.batchApprove`, each with its own receipt, only when the
 * person ticks the box (opt-in, off by default).
 *
 * The rules counted are the ONE derivation's (`deriveAlwaysRuleOptions`,
 * `@synap-core/types/trust-ladder`), so the count is about the rule the sheet
 * saves. A waiting request counts when the rule store would match it
 * (`draftRuleMatchesWrite`, the resolver's own scorer, with the kind the
 * resolver reads: the payload's, else the target's stored kind) AND a rule can
 * reach it: its stored reason is not a floor (`ruleCanReachReason`, the one
 * reach table) and its write is not under a floor no rule widens
 * (`nonWidenableFloorFor`). Not `retroImpact`, which counts floored rows as an
 * upper bound.
 */

import {
  db,
  and,
  eq,
  desc,
  drizzleSql,
  isNotNull,
  ne,
  proposals,
} from "@synap/database";
import {
  draftRuleMatchesWrite,
  storedEntityKinds,
} from "@synap/database/agent-governance";
import { nonWidenableFloorFor } from "@synap/governance-policy";
import {
  deriveAlwaysRuleOptions,
  proposalEventKey,
  ruleCanReachReason,
  type AlwaysRuleDraft,
  type AlwaysRuleLevel,
} from "@synap-core/types/trust-ladder";
import {
  countFilings,
  resolveCapabilityTarget,
  type FilingCount,
} from "@synap-core/types/proposals";
import { userVisibleWhere } from "../../utils/user-visible-where.js";
import { assertProposalVisibleTo } from "../../utils/proposal-visibility.js";
import { gateProfileSlug } from "./next-rung.js";
import { requestFilingsOf } from "./request-filing.js";

/** The newest waiting requests the dry run reads. */
export const ALWAYS_PENDING_SCAN = 500;

/** The waiting requests one level's rule would decide. */
export interface AlwaysCovered {
  level: AlwaysRuleLevel;
  /** The ids, newest first, never the request the sheet was opened on. */
  proposalIds: string[];
  /** What approving them files in projects, counted from each one's answer. */
  filing: FilingCount;
}

export interface AlwaysFor {
  /** The kind the rule names, or null when the write names none. */
  kind: string | null;
  /** Per approve level the derivation offers; empty on a floored request. */
  covered: AlwaysCovered[];
}

interface Row {
  id: string;
  status: string;
  targetType: string;
  targetId: string | null;
  proposalType: string;
  workspaceId: string | null;
  agentUserId: string | null;
  governanceReason: string | null;
  data: unknown;
}

const COLUMNS = {
  id: proposals.id,
  status: proposals.status,
  targetType: proposals.targetType,
  targetId: proposals.targetId,
  proposalType: proposals.proposalType,
  workspaceId: proposals.workspaceId,
  agentUserId: proposals.agentUserId,
  governanceReason: proposals.governanceReason,
  data: proposals.data,
};

/**
 * The list of waiting requests reads only the gate's profile slug from each
 * row (`gateProfileSlug`, the pending shape `data.data.profileSlug`), so it
 * projects that one key instead of the whole payload (read-performance:
 * never a whole JSONB in a list; read-patterns `proposal-data-whole`).
 */
const WAITING_COLUMNS = {
  ...COLUMNS,
  data: drizzleSql<unknown>`jsonb_build_object('data', jsonb_build_object('profileSlug', ${proposals.data} -> 'data' -> 'profileSlug'))`,
};

/**
 * The kind the rule store matches each row against: the payload's (what the
 * gate saw), else, for an entity write, the target's stored kind.
 */
async function kindsOf(
  rows: readonly Row[]
): Promise<Map<string, string | null>> {
  const lookups = rows.filter(
    (r) => !gateProfileSlug(r) && r.targetType === "entity" && r.targetId
  );
  const stored = await storedEntityKinds(
    db,
    lookups.map((r) => r.targetId!)
  );
  return new Map(
    rows.map((r) => [
      r.id,
      gateProfileSlug(r) ??
        (r.targetType === "entity" && r.targetId
          ? (stored.get(r.targetId) ?? null)
          : null),
    ])
  );
}

/** Would `rule` decide this waiting request on its own? */
function decides(
  rule: AlwaysRuleDraft,
  row: Row,
  kind: string | null
): boolean {
  if (!row.agentUserId) return false;
  if (!ruleCanReachReason(row.governanceReason)) return false;
  const eventKey = proposalEventKey(row);
  if (nonWidenableFloorFor(eventKey) !== null) return false;
  const dot = eventKey.lastIndexOf(".");
  return draftRuleMatchesWrite(
    {
      principalKind: rule.principalKind,
      agentUserId: rule.agentUserId,
      scopeKind: rule.scopeKind,
      workspaceId: rule.workspaceId,
      targetKind: rule.targetKind,
      targetPattern: rule.targetPattern,
      targetProfile: rule.targetProfile,
      verdict: "auto",
    },
    {
      subjectType: eventKey.slice(0, dot),
      action: eventKey.slice(dot + 1),
      profileSlug: kind,
      agentUserId: row.agentUserId,
      workspaceId: row.workspaceId,
    }
  );
}

/**
 * The "Always" facts for one request the caller can see (NOT_FOUND
 * otherwise, the same answer as a request that does not exist).
 */
export async function readAlwaysFor(params: {
  userId: string;
  proposalId: string;
}): Promise<AlwaysFor> {
  await assertProposalVisibleTo(params.proposalId, params.userId);
  const [row] = (await db
    .select(COLUMNS)
    .from(proposals)
    .where(eq(proposals.id, params.proposalId))
    .limit(1)) as Row[];
  if (!row) return { kind: null, covered: [] };
  const kind = (await kindsOf([row])).get(row.id) ?? null;
  const options = deriveAlwaysRuleOptions({
    proposalId: row.id,
    agentUserId: row.agentUserId,
    eventKey: proposalEventKey(row),
    profileSlug: kind,
    governanceReason: row.governanceReason,
    capabilityTarget: resolveCapabilityTarget(
      (row.data as { data?: unknown } | null)?.data ?? row.data
    ),
  });
  // A tool's run mode is not a rule over waiting writes: nothing to count.
  const rules = options.approve.filter((o) => o.via === "rule");
  if (rules.length === 0) return { kind, covered: [] };

  const waiting = (await db
    .select(WAITING_COLUMNS)
    .from(proposals)
    .where(
      and(
        eq(proposals.status, "pending"),
        isNotNull(proposals.agentUserId),
        ne(proposals.id, row.id),
        userVisibleWhere(proposals.workspaceId, params.userId)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(ALWAYS_PENDING_SCAN)) as Row[];
  const kinds = await kindsOf(waiting);
  const covered = rules.map((o) => ({
    level: o.level,
    proposalIds: waiting
      .filter((w) => decides(o.rule, w, kinds.get(w.id) ?? null))
      .map((w) => w.id),
  }));
  const filings = await requestFilingsOf(
    db,
    [...new Set(covered.flatMap((c) => c.proposalIds))],
    params.userId
  );
  return {
    kind,
    covered: covered.map((c) => ({
      ...c,
      filing: countFilings(c.proposalIds.map((id) => filings.get(id))),
    })),
  };
}
