/**
 * "ALWAYS": the standing answer a person gives from a request — the ONE
 * derivation every surface reads (design c38564eb, founder-validated 3 Dec
 * 2026, B1–B6). Pod admin's sheet reads it today; the desktop app's and
 * Relay's "Next time, do it and tell me" adopt it next.
 *
 * Two levels, both pod-wide, never a space (a space-scoped rule read "your
 * AIs" and said "in Builder only"):
 *   - `agent` — THIS AI × this exact action × this kind: the trust ladder's
 *     narrowest grant ({@link nextRungRuleDraft}, pod-wide), offered first;
 *   - `pod`   — every AI × the same action × the same kind.
 * Each level has its "never" twin: the same target, verdict `deny`. A deny
 * names the kind too, so "Never let Claude Code update changes" refuses
 * updates of changes, never every update of every kind.
 *
 * A request a FLOOR routed ({@link ruleCanReachReason} false: the one reach
 * table, not the narrower non-widenable list) offers NO approve: a rule there
 * would be saved and never fire. It says which floor instead (`refused`).
 * Reject stays: a deny is above every floor (decision 956930ad).
 *
 * A capability run keeps its own pair: "Always let your AIs use '{tool}'"
 * (the tool's run mode, `governanceRules.setActionMode`) and "Never let
 * {agent} use '{tool}'" (an agent deny on the capability).
 *
 * The words come through the vocabulary door (`resolveActionLabel`,
 * `resolveObjectNounPlural`) and this package's catalog. Pure.
 */

import type { Locale } from "../i18n/index.js";
import {
  resolveActionLabel,
  resolveObjectNounPlural,
} from "../vocabulary/index.js";
import { proposalsT } from "../proposals/copy.js";
import { governanceReasonMark } from "../proposals/governance-policy-sentences.js";
import {
  PROPOSE_ONLY_CAPABILITY_VERBS,
  isNonWidenableGovernanceReason,
  type GovernanceRuleDraft,
} from "../proposals/governance-grant-options.js";
import {
  PROFILED_SUBJECTS,
  nextRungRuleDraft,
  ruleCanReachReason,
} from "./index.js";

/** Who a standing answer covers: this AI, or every AI on the pod. */
export type AlwaysRuleLevel = "agent" | "pod";

/** The `governanceRules.create` input an "always" or a "never" writes. */
export type AlwaysRuleDraft = Omit<GovernanceRuleDraft, "verdict"> & {
  verdict: "auto" | "deny";
};

/** The fields of a request this derivation reads. */
export interface AlwaysRuleContext {
  proposalId: string;
  /** The AI that asked (`proposals.agent_user_id`). No AI ⇒ nothing to trust. */
  agentUserId?: string | null;
  /** The AI's name as the page draws it ("Claude Code"). */
  agentName?: string | null;
  /** The governed write (`proposalEventKey(row)`, e.g. `entity.update`). */
  eventKey?: string | null;
  /**
   * The kind the rule store matches the next write against: the payload's,
   * else the target record's stored kind (the resolver reads the same).
   * An `entity` write without one offers nothing: it would cover every kind.
   */
  profileSlug?: string | null;
  /** `proposals.governance_reason`: a floor refuses every approve. */
  governanceReason?: string | null;
  /** A capability run's tool (`resolveCapabilityTarget`). */
  capabilityTarget?: string | null;
  /** The pod's answer for that tool (`governanceRules.actionModes`). */
  capabilityMayRunOnItsOwn?: boolean | null;
}

export interface AlwaysRuleOption {
  level: AlwaysRuleLevel;
  verdict: "auto" | "deny";
  /** What it writes. `via: "action-mode"` sets the tool's run mode instead. */
  rule: AlwaysRuleDraft;
  via: "rule" | "action-mode";
  /** "Always let Claude Code update changes". */
  label: string;
  /** The rule's name once saved: "Claude Code may update changes". */
  name: string;
}

export interface AlwaysRuleOptions {
  /** The change in words: "Update changes". Null when nothing is offered. */
  change: string | null;
  /** The approve levels, the AI first. Empty on a floored request. */
  approve: AlwaysRuleOption[];
  /** The reject levels, the AI first. */
  reject: AlwaysRuleOption[];
  /** What a rule here never covers (and, for a status move, all it does). Null for a tool run (it names its tool). */
  stillAsks: string | null;
  /** The floor that refuses an approve, in words; null when none does. */
  refused: { code: string; label: string; sentence: string } | null;
}

/** "Update" → "update", keeping an acronym ("PR records") as written. */
function midSentence(word: string): string {
  if (/^.[A-Z]/.test(word)) return word;
  return word.charAt(0).toLowerCase() + word.slice(1);
}

function splitKey(eventKey: string): { subject: string; action: string } {
  const dot = eventKey.lastIndexOf(".");
  return dot > 0
    ? { subject: eventKey.slice(0, dot), action: eventKey.slice(dot + 1) }
    : { subject: eventKey, action: eventKey };
}

/** The verb and the things of a rule's target, mid-sentence. */
function targetWords(
  eventKey: string,
  profileSlug: string | null | undefined,
  locale?: Locale
): { verb: string; things: string } {
  const { subject, action } = splitKey(eventKey);
  return {
    verb: midSentence(resolveActionLabel(action, "imperative", locale)),
    things: midSentence(
      resolveObjectNounPlural(profileSlug || subject, locale as Locale)
    ),
  };
}

/** Could a stored `auto` rule run this tool? Mirrors the gate's name list. */
function toolMayRunOnItsOwn(ctx: AlwaysRuleContext): boolean {
  if (ctx.capabilityMayRunOnItsOwn === false) return false;
  const verb = (ctx.capabilityTarget ?? "").trim().toLowerCase();
  return !(PROPOSE_ONLY_CAPABILITY_VERBS as readonly string[]).includes(verb);
}

/**
 * THE always options of a request. Never throws; offers nothing it cannot
 * name precisely (no AI, no single act, an entity write without its kind).
 */
export function deriveAlwaysRuleOptions(
  ctx: AlwaysRuleContext,
  opts: { locale?: Locale } = {}
): AlwaysRuleOptions {
  const t = proposalsT(opts.locale);
  const agent = ctx.agentName?.trim() || t("proposals.always.thisAI");
  // A tool's run mode IS the per-tool governance (`CAPABILITY_PROPOSE`
  // and the outward floor are what it changes), so only a floor no rule
  // widens refuses it; every other write reads the one reach table.
  const reach = ctx.capabilityTarget
    ? !isNonWidenableGovernanceReason(ctx.governanceReason)
    : ruleCanReachReason(ctx.governanceReason);
  const mark = reach
    ? null
    : governanceReasonMark(ctx.governanceReason, {
        targetType: ctx.eventKey?.split(".")[0],
        locale: opts.locale,
      });
  const refused = reach
    ? null
    : {
        code: ctx.governanceReason ?? "",
        label: mark?.label ?? "",
        sentence: mark?.sentence ?? "",
      };
  const none: AlwaysRuleOptions = {
    change: null,
    approve: [],
    reject: [],
    stillAsks: null,
    refused,
  };
  if (!ctx.agentUserId) return none;

  // A tool run: the tool is the target, never `capability.run` (which would
  // name every tool).
  if (ctx.capabilityTarget) {
    const name = ctx.capabilityTarget;
    const base = {
      scopeKind: "pod" as const,
      sourceProposalId: ctx.proposalId,
    };
    const approve: AlwaysRuleOption[] =
      reach && toolMayRunOnItsOwn(ctx)
        ? [
            {
              level: "pod",
              verdict: "auto",
              via: "action-mode",
              rule: {
                ...base,
                principalKind: "any",
                targetKind: "capability",
                targetPattern: name,
                verdict: "auto",
              },
              label: t("proposals.always.tool.approve", { name }),
              name: t("proposals.rule.tool.auto", {
                who: t("proposals.always.yourAIs"),
                name,
              }),
            },
          ]
        : [];
    return {
      change: name,
      approve,
      reject: [
        {
          level: "agent",
          verdict: "deny",
          via: "rule",
          rule: {
            ...base,
            principalKind: "agent",
            agentUserId: ctx.agentUserId,
            targetKind: "capability",
            targetPattern: name,
            verdict: "deny",
          },
          label: t("proposals.always.tool.reject", { agent, name }),
          name: t("proposals.rule.tool.deny", { who: agent, name }),
        },
      ],
      stillAsks: null,
      refused,
    };
  }

  const eventKey = ctx.eventKey ?? "";
  if (!eventKey || eventKey.includes("*") || eventKey === "capability.run")
    return none;
  const { subject } = splitKey(eventKey);
  const profileSlug = ctx.profileSlug || null;
  if (PROFILED_SUBJECTS.includes(subject) && !profileSlug) return none;

  // The AI level IS the trust ladder's narrowest grant, written pod-wide.
  const agentAuto = nextRungRuleDraft({
    proposalId: ctx.proposalId,
    agentUserId: ctx.agentUserId,
    workspaceId: null,
    eventKey,
    profileSlug,
  }) as AlwaysRuleDraft;
  const podAuto: AlwaysRuleDraft = {
    principalKind: "any",
    scopeKind: "pod",
    targetKind: agentAuto.targetKind,
    targetPattern: agentAuto.targetPattern,
    ...(agentAuto.targetProfile
      ? { targetProfile: agentAuto.targetProfile }
      : {}),
    verdict: "auto",
    sourceProposalId: ctx.proposalId,
  };
  const words = targetWords(eventKey, profileSlug, opts.locale);
  const said = { agent, ...words };
  const option = (
    level: AlwaysRuleLevel,
    verdict: "auto" | "deny"
  ): AlwaysRuleOption => ({
    level,
    verdict,
    via: "rule",
    rule: { ...(level === "agent" ? agentAuto : podAuto), verdict },
    label: optionLabel(t, level, verdict, said),
    name: ruleWords(t, level, verdict, said),
  });
  const verb = resolveActionLabel(
    splitKey(eventKey).action,
    "imperative",
    opts.locale
  );
  return {
    change: t("proposals.always.change", { verb, things: words.things }),
    approve: reach ? [option("agent", "auto"), option("pod", "auto")] : [],
    reject: [option("agent", "deny"), option("pod", "deny")],
    // A yes to one status move is a yes to all of them: said where it is given.
    // Not beside "publishing still asks": a kind's done status may publish it.
    stillAsks:
      eventKey === "entity.transition"
        ? t("proposals.always.coversStatus")
        : t("proposals.always.stillAsks"),
    refused,
  };
}

type T = ReturnType<typeof proposalsT>;
type Said = { agent: string; verb: string; things: string };

/** "Always let Claude Code update changes" and its three twins. */
function optionLabel(
  t: T,
  level: AlwaysRuleLevel,
  verdict: "auto" | "deny",
  w: Said
): string {
  if (verdict === "auto")
    return level === "agent"
      ? t("proposals.always.approve.agent", w)
      : t("proposals.always.approve.pod", { verb: w.verb, things: w.things });
  return level === "agent"
    ? t("proposals.always.reject.agent", w)
    : t("proposals.always.reject.pod", { verb: w.verb, things: w.things });
}

/** "Claude Code may update changes" and its three twins. */
function ruleWords(
  t: T,
  level: AlwaysRuleLevel,
  verdict: "auto" | "deny",
  w: Said
): string {
  if (verdict === "auto")
    return level === "agent"
      ? t("proposals.rule.auto.agent", w)
      : t("proposals.rule.auto.pod", { verb: w.verb, things: w.things });
  return level === "agent"
    ? t("proposals.rule.deny.agent", w)
    : t("proposals.rule.deny.pod", { verb: w.verb, things: w.things });
}

/** A stored rule, as the rules readers return it. */
export interface AlwaysRuleRow {
  principalKind: string;
  targetKind: string;
  targetPattern: string;
  targetProfile?: string | null;
  verdict: string;
}

/**
 * A stored rule's name, in the same words its "always" said: "Claude Code may
 * update changes", "Your AIs may not update changes", "Your AIs may use
 * 'Send email'". `agentName` is the rule's AI, when it names one. Null for a
 * row this derivation does not write (a glob, a class, a `propose` row, a
 * pod default such as `@reversible`): a surface keeps its own words there.
 */
export function alwaysRuleName(
  rule: AlwaysRuleRow,
  opts: { agentName?: string | null; locale?: Locale } = {}
): string | null {
  const t = proposalsT(opts.locale);
  if (rule.verdict !== "auto" && rule.verdict !== "deny") return null;
  const level: AlwaysRuleLevel | null =
    rule.principalKind === "agent" && opts.agentName?.trim()
      ? "agent"
      : rule.principalKind === "any"
        ? "pod"
        : null;
  if (!level) return null;
  const agent = opts.agentName?.trim() ?? "";
  if (rule.targetKind === "capability") {
    return t(
      rule.verdict === "auto"
        ? "proposals.rule.tool.auto"
        : "proposals.rule.tool.deny",
      {
        who: level === "agent" ? agent : t("proposals.always.yourAIs"),
        name: rule.targetPattern,
      }
    );
  }
  const pattern = rule.targetPattern;
  if (
    rule.targetKind !== "action" ||
    pattern.includes("*") ||
    pattern.startsWith("@")
  )
    return null;
  if (!pattern.includes(".")) return null;
  const words = targetWords(pattern, rule.targetProfile, opts.locale);
  return ruleWords(t, level, rule.verdict as "auto" | "deny", {
    agent,
    ...words,
  });
}
