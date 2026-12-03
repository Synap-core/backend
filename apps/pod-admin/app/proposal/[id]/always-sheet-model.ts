/**
 * The "Always" sheet's model (design c38564eb, B1/B5/B6): what it offers is
 * the ONE derivation (`deriveAlwaysRuleOptions`, `@synap-core/types/
 * trust-ladder`), fed from the request as pod admin renders it and from the
 * pod's answer (`governanceRules.alwaysFor`: the kind the rule names and the
 * waiting requests each level's rule would decide). What saving does, in
 * order, is {@link saveAlways}, with the doors injected so the order is tested
 * without a pod. Pure.
 */
import {
  deriveAlwaysRuleOptions,
  type AlwaysRuleContext,
  type AlwaysRuleLevel,
  type AlwaysRuleOption,
  type AlwaysRuleOptions,
} from "@synap-core/types/trust-ladder";
import { resolveCapabilityTarget } from "@synap-core/types";

/** The subset of the proposal's own rendered fields the sheet reads. */
export interface ProposalForRule {
  id: string;
  targetType?: string | null;
  targetId?: string | null;
  proposalType?: string | null;
  agentUserId?: string | null;
  workspaceId?: string | null;
  request?: { data?: unknown } | null;
  revisionHistory?: unknown;
  /** The engine's reason code: a floor offers no "always approve". */
  governanceReason?: string | null;
}

/** The pod's answer for the request (`governanceRules.alwaysFor`). */
export interface AlwaysForAnswer {
  kind: string | null;
  covered: ReadonlyArray<{ level: AlwaysRuleLevel; proposalIds: string[] }>;
}

function stringField(data: unknown, key: string): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const v = (data as Record<string, unknown>)[key];
  return typeof v === "string" && v.trim() ? v : undefined;
}

/** `<subject>.<action>`, whichever form the row stores. */
function eventKeyOf(p: ProposalForRule): string | null {
  if (!p.targetType || !p.proposalType) return null;
  return p.proposalType.startsWith(`${p.targetType}.`)
    ? p.proposalType
    : `${p.targetType}.${p.proposalType}`;
}

/**
 * The derivation's input for this request. The kind is the pod's (`kind`:
 * the payload's, else the target record's stored kind); until it has
 * answered, the payload's own.
 */
export function alwaysContextOf(
  p: ProposalForRule,
  facts: {
    agentName?: string | null;
    kind?: string | null;
    capabilityMayRunOnItsOwn?: boolean | null;
  } = {}
): AlwaysRuleContext {
  return {
    proposalId: p.id,
    agentUserId: p.agentUserId,
    agentName: facts.agentName,
    eventKey: eventKeyOf(p),
    profileSlug:
      facts.kind ?? stringField(p.request?.data, "profileSlug") ?? null,
    governanceReason: p.governanceReason,
    capabilityTarget: resolveCapabilityTarget(p.request?.data),
    capabilityMayRunOnItsOwn: facts.capabilityMayRunOnItsOwn,
  };
}

/**
 * Is there a sheet to open at all: an AI asked, for one act (a tool, or one
 * exact write). Its kind may still be the pod's to answer, so the sheet,
 * not the bar, says when no rule fits.
 */
export function alwaysOffered(p: ProposalForRule): boolean {
  if (!p.agentUserId) return false;
  if (resolveCapabilityTarget(p.request?.data)) return true;
  const key = eventKeyOf(p);
  return !!key && !key.includes("*") && key !== "capability.run";
}

/**
 * The floor that refuses every "always approve" on this request, or null:
 * the bar draws its sentence instead of the trigger.
 */
export function alwaysRefused(
  p: ProposalForRule
): AlwaysRuleOptions["refused"] {
  return alwaysOptionsOf(p).refused;
}

/** The sheet's options for this request. */
export function alwaysOptionsOf(
  p: ProposalForRule,
  facts: Parameters<typeof alwaysContextOf>[1] = {}
): AlwaysRuleOptions {
  return deriveAlwaysRuleOptions(alwaysContextOf(p, facts));
}

/** The waiting requests one level's rule would decide (never this one). */
export function waitingFor(
  answer: AlwaysForAnswer | null | undefined,
  level: AlwaysRuleLevel
): string[] {
  return answer?.covered.find((c) => c.level === level)?.proposalIds ?? [];
}

/** The doors saving goes through. Each throws on a refusal. */
export interface AlwaysDoors {
  /** Decide THIS request (approve or reject). `false` = it did not apply. */
  decide: () => Promise<boolean>;
  /** Save the rule; its id, or null when the door names none. */
  saveRule: (option: AlwaysRuleOption) => Promise<string | null>;
  /** Approve the waiting ones, each through the normal approve door. */
  approveWaiting: (ids: string[]) => Promise<void>;
}

export type AlwaysSaved =
  | { state: "not-decided" }
  | { state: "rule-failed"; error: unknown }
  | { state: "saved"; ruleId: string | null; waitingApproved: number };

/**
 * Save an "always" (or a "never") in the order that keeps every receipt true:
 *   - approve: this request first (a refused approval saves no rule), then
 *     the rule, then, ONLY when the person ticked it, the waiting ones;
 *   - reject: the rule first (the rejection tells the AI "refused for good",
 *     true only once the rule is saved), then this request.
 */
export async function saveAlways(
  input: {
    option: AlwaysRuleOption;
    alsoWaiting: boolean;
    waitingIds: readonly string[];
  },
  doors: AlwaysDoors
): Promise<AlwaysSaved> {
  const { option } = input;
  if (option.verdict === "deny") {
    let ruleId: string | null;
    try {
      ruleId = await doors.saveRule(option);
    } catch (error) {
      return { state: "rule-failed", error };
    }
    if (!(await doors.decide())) return { state: "not-decided" };
    return { state: "saved", ruleId, waitingApproved: 0 };
  }
  if (!(await doors.decide())) return { state: "not-decided" };
  let ruleId: string | null;
  try {
    ruleId = await doors.saveRule(option);
  } catch (error) {
    return { state: "rule-failed", error };
  }
  const waiting = input.alsoWaiting ? [...input.waitingIds] : [];
  if (waiting.length > 0) await doors.approveWaiting(waiting);
  return { state: "saved", ruleId, waitingApproved: waiting.length };
}
