/**
 * The "Always" sheet of a request (design c38564eb, founder-validated
 * 3 Dec 2026, B1/B5/B6), one model for every surface (wave 7 slice 6a).
 *
 * WHAT it offers is never decided here: it is the ONE derivation
 * (`deriveAlwaysRuleOptions`, `@synap-core/types/trust-ladder`), fed from the
 * request's own fields and from the pod's answer (`governanceRules.alwaysFor`:
 * the kind the rule names, and per level the waiting requests that rule would
 * decide). This module is the part around it every surface shares: the
 * derivation's input for a request, whether there is a sheet at all, the
 * waiting count per level, and the order saving goes in ({@link saveAlways},
 * with the doors injected so the order is tested without a pod).
 *
 *   - two levels, both pod-wide: this AI (first, preselected), then every AI;
 *   - each "always" has its "never" twin on the same target;
 *   - a request a FLOOR routed offers no "always approve" (`refused` says
 *     which floor); its "never" stays, a deny is above every floor;
 *   - "Also approve the N waiting like this one" is opt-in, off by default.
 *
 * Pure: no React, no client. Moved from pod admin (`always-sheet-model.ts`)
 * on 4 Dec 2026.
 */

import {
  deriveAlwaysRuleOptions,
  proposalEventKey,
  type AlwaysRuleContext,
  type AlwaysRuleLevel,
  type AlwaysRuleOption,
  type AlwaysRuleOptions,
} from "../../trust-ladder/index.js";
import { resolveCapabilityTarget } from "../governance-grant-options.js";
import type { FilingCount } from "../request-filing.js";
import { isImportGraph } from "./import.js";

/** The fields of a request the sheet reads (a `proposals.get` row fits). */
export interface AlwaysRuleRequest {
  id: string;
  targetType?: string | null;
  proposalType?: string | null;
  agentUserId?: string | null;
  request?: { data?: unknown } | null;
  /** The stored envelope (`proposals.data`): an import says so (`./import.ts`). */
  data?: unknown;
  /** The engine's reason code: a floor offers no "always approve". */
  governanceReason?: string | null;
}

/** The pod's answer for the request (`governanceRules.alwaysFor`). */
export interface AlwaysForAnswer {
  kind: string | null;
  covered: ReadonlyArray<{
    level: AlwaysRuleLevel;
    proposalIds: string[];
    filing?: FilingCount;
  }>;
}

/** What the pod said that the request does not carry. */
export interface AlwaysRuleFacts {
  /** The AI's name as the page draws it ("Claude Code"). */
  agentName?: string | null;
  /** The kind the rule names (`alwaysFor.kind`). */
  kind?: string | null;
  /** May this tool run on its own at all (`governanceRules.actionModes`)? */
  capabilityMayRunOnItsOwn?: boolean | null;
}

function stringField(data: unknown, key: string): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const v = (data as Record<string, unknown>)[key];
  return typeof v === "string" && v.trim() ? v : undefined;
}

/** `<subject>.<action>`, whichever form the row stores. */
function eventKeyOf(p: AlwaysRuleRequest): string | null {
  if (!p.targetType || !p.proposalType) return null;
  return proposalEventKey({
    targetType: p.targetType,
    proposalType: p.proposalType,
  });
}

/**
 * The derivation's input for this request. The kind is the pod's (`kind`:
 * the payload's, else the target record's stored kind); until it has
 * answered, the payload's own.
 */
export function alwaysContextOf(
  p: AlwaysRuleRequest,
  facts: AlwaysRuleFacts = {}
): AlwaysRuleContext {
  return {
    proposalId: p.id,
    agentUserId: p.agentUserId ?? null,
    agentName: facts.agentName ?? null,
    eventKey: eventKeyOf(p),
    profileSlug:
      facts.kind ?? stringField(p.request?.data, "profileSlug") ?? null,
    governanceReason: p.governanceReason ?? null,
    capabilityTarget: resolveCapabilityTarget(p.request?.data),
    capabilityMayRunOnItsOwn: facts.capabilityMayRunOnItsOwn ?? null,
  };
}

/**
 * Is there a sheet to open at all: an AI asked, for one act (a tool, or one
 * exact write). Its kind may still be the pod's to answer, so the sheet, not
 * the bar, says when no rule fits. Never on an import: the import door files
 * its graph straight to review and never asks a rule, so an "always" saved
 * from one would decide nothing the person expects (S3 run 6121331d).
 */
export function alwaysOffered(p: AlwaysRuleRequest): boolean {
  if (!p.agentUserId) return false;
  if (
    isImportGraph({
      proposalType: p.proposalType,
      data: p.data,
      payload: p.request?.data,
    })
  ) {
    return false;
  }
  if (resolveCapabilityTarget(p.request?.data)) return true;
  const key = eventKeyOf(p);
  return !!key && !key.includes("*") && key !== "capability.run";
}

/** The sheet's options for this request. */
export function alwaysOptionsOf(
  p: AlwaysRuleRequest,
  facts: AlwaysRuleFacts = {}
): AlwaysRuleOptions {
  return deriveAlwaysRuleOptions(alwaysContextOf(p, facts));
}

/**
 * The floor that refuses every "always approve" on this request, or null:
 * the bar draws its sentence in place of the trigger.
 */
export function alwaysRefused(
  p: AlwaysRuleRequest
): AlwaysRuleOptions["refused"] {
  return alwaysOptionsOf(p).refused;
}

/** The waiting requests one level's rule would decide (never this one). */
export function waitingFor(
  answer: AlwaysForAnswer | null | undefined,
  level: AlwaysRuleLevel
): string[] {
  return answer?.covered.find((c) => c.level === level)?.proposalIds ?? [];
}

/** What approving those files in projects, as the pod counted it. */
export function filingFor(
  answer: AlwaysForAnswer | null | undefined,
  level: AlwaysRuleLevel
): FilingCount | null {
  return answer?.covered.find((c) => c.level === level)?.filing ?? null;
}

/** The doors saving goes through. */
export interface AlwaysDoors {
  /** Decide THIS request (approve or reject). `false` = it did not apply. */
  decide: () => Promise<boolean>;
  /** Save the rule; its id, or null when the door names none. Throws on a refusal. */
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
