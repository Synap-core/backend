/**
 * Pod hygiene CLEANUP PACK — the shared item model.
 *
 * ONE `pod_hygiene/cleanup_pack` proposal lists independent retirements the
 * owner reviews item by item (`proposals.rejectItem` → `data.dispositions[ref]`).
 * The pod files it, relay reviews it, desktop reads it; this module is the one
 * place the item SHAPE, its ref, its caption and its tolerant reader are
 * decided, so those three surfaces cannot fork the rule.
 *
 * Pure + dependency-free (same contract as `../vocabulary`): no Node APIs, no
 * date library, no clock — every time-dependent output takes `now`.
 *
 * ── Schema history ──────────────────────────────────────────────────────────
 * v1 (no `data.schema`): items `{ ref: "$itemN", action, targetId, label,
 *   reason }`, four actions. Refs were POSITIONAL — meaningless across packs.
 * v2 (`data.schema === 2`): items carry an id-keyed ref, a subject, machine
 *   evidence and a snapshot. `expire_proposal` and `pause_automation` are gone
 *   (founder decisions FD1/FD2: the first is a terminal act a toggle list must
 *   not offer; the second belongs to the automation-health warden). Packs
 *   already filed as v1 still READ, flagged `legacy`.
 * v2, W-B4 (supervision plan, 2026-10-26): two more actions, same schema.
 *   `withdraw_ask` — an ask a session left owed by the person after it ended
 *   (or, from 2026-12-08, went stale); one item per ask (`slot.key`), routed
 *   to its session. `archive_automation`
 *   — the automation-health warden folded in: an enabled, producer-backed
 *   automation that never ran, archived (soft) instead of paused.
 * v3 (`data.schema === 3`, pod health W2, 2026-12-06): six more actions, each
 *   applied through a registered handler that re-measures it first
 *   (`merge_entities`, `merge_playbooks`, `add_link`, `retire_agent`,
 *   `widen_auto_approve`, `propose_reaction`). An item adds its typed
 *   `params`, its `origin` (`scan` = the cron, `analysis` = an agent that
 *   filed it through `pod_hygiene.propose_pack`, which then carries its
 *   `analysis`), and measured `evidence.facts`. A ref may carry a qualifier
 *   after the subject id (`cleanupItemQualifier`). v1 and v2 packs still read.
 */

import {
  humanizeToken,
  resolveActionLabel,
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveRecordKindPlural,
} from "../vocabulary/index.js";
import type { GovernanceRuleDraft } from "../proposals/governance-grant-options.js";
import { proposalsT } from "../proposals/copy.js";
import type { RelationReactionDeclaration } from "../relations/reactions.js";

export const CLEANUP_PACK_SCHEMA = 3;

/** The actions a schema-2 pack could carry. A v2 item names one of these. */
export const V2_CLEANUP_PACK_ACTIONS = [
  "close_session",
  "withdraw_ask",
  "archive_automation",
  "retire_profile",
] as const;

export const CLEANUP_PACK_ACTIONS = [
  ...V2_CLEANUP_PACK_ACTIONS,
  // v3: applied only through a registered handler (`registerCleanupAction`,
  // @synap/api `services/pod-hygiene/actions`); with none, refused.
  "merge_entities",
  "merge_playbooks",
  "add_link",
  "retire_agent",
  "move_agent",
  "widen_auto_approve",
  "propose_reaction",
] as const;
export type CleanupPackAction = (typeof CLEANUP_PACK_ACTIONS)[number];
export type V2CleanupPackAction = (typeof V2_CLEANUP_PACK_ACTIONS)[number];

/** v1-only actions. Readable in an already-filed pack; never filed again. */
export const LEGACY_CLEANUP_PACK_ACTIONS = [
  "expire_proposal",
  "pause_automation",
] as const;
export type LegacyCleanupPackAction =
  (typeof LEGACY_CLEANUP_PACK_ACTIONS)[number];

/** Object-nav kind a surface routes an item with. Never a raw table name. */
export const CLEANUP_ACTION_SUBJECT_KIND = {
  close_session: "session",
  // An ask lives on its session: the item routes there.
  withdraw_ask: "session",
  archive_automation: "automation",
  retire_profile: "kind",
  // The subject is the thing that CHANGES: the record that goes away in a
  // merge, the link's source, the agent whose rule widens, the kind whose
  // relation gains a reaction.
  merge_entities: "entity",
  merge_playbooks: "playbook",
  add_link: "entity",
  retire_agent: "agent",
  move_agent: "agent",
  widen_auto_approve: "agent",
  propose_reaction: "kind",
} as const satisfies Record<CleanupPackAction, string>;
export type CleanupPackSubjectKind =
  (typeof CLEANUP_ACTION_SUBJECT_KIND)[CleanupPackAction];

const LEGACY_ACTION_SUBJECT_KIND = {
  ...CLEANUP_ACTION_SUBJECT_KIND,
  expire_proposal: "proposal",
  pause_automation: "automation",
} as const satisfies Record<
  CleanupPackAction | LegacyCleanupPackAction,
  string
>;

/**
 * Items a pack asks the person to judge one by one — what a phone can review.
 * Every action counts against it but `withdraw_ask` (`MAX_ASKS_PER_PACK`).
 */
export const MAX_ITEMS_PER_PACK = 30;
/** Per action group. The rest is counted in `truncated`, never dropped silently. */
export const MAX_ITEMS_PER_ACTION = 15;
/**
 * An action whose item is a light, one-line call (a new link: "A affects B",
 * with its evidence beside it) may fill the whole judged budget. A merge or a
 * retired kind is a heavy call and keeps `MAX_ITEMS_PER_ACTION`.
 */
const ITEMS_PER_ACTION_OVERRIDE: Partial<Record<CleanupPackAction, number>> = {
  add_link: MAX_ITEMS_PER_PACK,
};
/** How many items of this action one pack may hold. */
export function maxItemsForAction(action: CleanupPackAction): number {
  return ITEMS_PER_ACTION_OVERRIDE[action] ?? MAX_ITEMS_PER_ACTION;
}
/**
 * `withdraw_ask` items in one pack, outside `MAX_ITEMS_PER_PACK`: one approval
 * retires a backlog of moot questions (founder decision a93a7086, Q8). Asks are
 * not judged one by one the way a merge or a retired kind is: each is a
 * question nobody is waiting on any more, they read as ONE group ("Withdraw 80
 * asks…") the person may still leave items out of, a withdrawn ask is kept as
 * "Withdrawn" (never deleted), and each is checked again at approval. 100 =
 * the most candidates one agent filing may name (`MAX_PROPOSE_CANDIDATES`).
 */
export const MAX_ASKS_PER_PACK = 100;
/** "Leave out" is a remembered keep for this many days, by subject kind (FD3). */
export const KEEP_DAYS = {
  kind: 90,
  session: 30,
  // The automation-health warden's re-nag cooldown (RENAG_COOLDOWN_DAYS).
  automation: 30,
  // A merge or a link left out is a judgement about the data: it holds as
  // long as a kind's.
  entity: 90,
  playbook: 90,
  agent: 30,
} as const satisfies Record<CleanupPackSubjectKind, number>;
/** An undecided pack older than this is superseded by a fresh one (FD4). */
export const SUPERSEDE_AFTER_DAYS = 7;

/**
 * Whether a USER-REACHABLE inverse door exists for an applied item — not
 * whether the data model could be reversed by someone with DB access. The
 * filer copies this into `item.reversible`. Both are `false` in v1 (FD5):
 * a closed session has no reopen door, and a retired kind has no reactivate
 * door. Flip a row only in the same change that ships that door.
 */
export const CLEANUP_ACTION_REVERSIBLE: Readonly<
  Record<CleanupPackAction, boolean>
> = {
  close_session: false,
  // No door owes a withdrawn ask again.
  withdraw_ask: false,
  // `automation.activate` revives an archived row, but no surface offers it
  // on an archived automation yet.
  archive_automation: false,
  retire_profile: false,
  // v3: each flips with the handler that ships its `revert`; the inverse
  // door is `proposals.revertItem` (per item).
  // `unmergeEntities` from the stored stamp and snapshots.
  merge_entities: true,
  // The archived playbook goes back to its prior status.
  merge_playbooks: true,
  // `relations.delete` of exactly the relation the item created.
  add_link: true,
  // Undo: resume the agent (`agentUsers.setPaused`).
  retire_agent: true,
  // No door takes an agent off a computer again: the move is one way.
  move_agent: false,
  // Undo: withdraw the rule request it filed, or revoke the rule it led to.
  widen_auto_approve: true,
  // Undo: re-link with the reactions the link had before.
  propose_reaction: true,
};

/**
 * Whether only a PERSON's approval may apply an item of this action: an
 * auto-approved pack, or one an agent approved, refuses it. The one list the
 * review surfaces mark such an item from (pod admin's pack review), and the
 * one the action's handler copies into `humanApprovalOnly` (a test in
 * @synap/api pins every registered handler to this row).
 */
export const CLEANUP_ACTION_HUMAN_APPROVAL_ONLY: Readonly<
  Record<CleanupPackAction, boolean>
> = {
  close_session: false,
  withdraw_ask: false,
  archive_automation: false,
  retire_profile: false,
  merge_entities: false,
  merge_playbooks: false,
  add_link: false,
  retire_agent: false,
  move_agent: false,
  // A rule that lets an agent act without asking is never granted by an
  // automatic approval.
  widen_auto_approve: true,
  propose_reaction: false,
};

// ── v3: params, origin, analysis ─────────────────────────────────────────────

/**
 * The rule a `widen_auto_approve` item would write: the trust ladder's draft
 * (`nextRungRuleDraft`, `next-rung.ts` `RuleGrantDraft`), without the proposal
 * it came from (the pack is). Its `agentUserId` is the item's subject.
 */
export type CleanupWidenRule = Omit<GovernanceRuleDraft, "sourceProposalId">;

/**
 * Per action, what its handler needs beyond the subject. Typed here so the
 * filer, the reader and every handler read one shape.
 */
export interface CleanupActionParams {
  close_session: Record<string, never>;
  withdraw_ask: Record<string, never>;
  archive_automation: Record<string, never>;
  retire_profile: Record<string, never>;
  /** The subject (the loser) merges INTO `winnerId`. */
  merge_entities: { winnerId: string; winnerName: string };
  /** The subject playbook (the loser) folds into `keepPlaybookId`. */
  merge_playbooks: { keepPlaybookId: string; keepName: string };
  /** A link `relationType` (a relation def slug) from the subject to `targetId`. */
  add_link: { relationType: string; targetId: string; targetName: string };
  retire_agent: Record<string, never>;
  /** The agent that runs on no computer moves onto `computerId` (the move door). */
  move_agent: { computerId: string; computerName: string };
  widen_auto_approve: { rule: CleanupWidenRule };
  /**
   * A reaction declared on the pair `profileRelationId` (`profile_relations`,
   * whose key is the triple): `<sourceKindId>><targetKindId>><relationDefId>`.
   */
  propose_reaction: {
    profileRelationId: string;
    reaction: RelationReactionDeclaration;
  };
}

/** Who found the item: the hygiene cron, or an agent's analysis. */
export const CLEANUP_ITEM_ORIGINS = ["scan", "analysis"] as const;
export type CleanupItemOrigin = (typeof CLEANUP_ITEM_ORIGINS)[number];

/** An agent's reading of the item, required when `origin === "analysis"`. */
export interface CleanupItemAnalysis {
  /** `evidence`: the measured facts support the claim; `inconclusive`: they do not settle it. */
  verdict: "evidence" | "inconclusive";
  /** One sentence the reviewer reads. */
  claim: string;
}

/** A measured fact. Unmeasured is `null`, never 0. */
export interface CleanupItemFact {
  key: string;
  value: number | string | null;
}

/** Longest `analysis.claim`, and most facts per item. */
export const MAX_ANALYSIS_CLAIM_CHARS = 500;
export const MAX_ITEM_FACTS = 12;

/**
 * The qualifier an item's ref carries after its subject id, derived from what
 * the item does (so two items on one subject stay apart, and the same act on
 * the same subject has the same ref in every pack). `undefined` = none.
 *
 *   withdraw_ask        the ask's slot key
 *   add_link            `<relationType>><targetId>`
 *   widen_auto_approve  `widenRuleQualifier(rule)`
 *   propose_reaction    `<profileRelationId>.<reaction kind>`
 */
export function cleanupItemQualifier(
  action: CleanupPackAction,
  params: unknown,
  slotKey?: string
): string | undefined {
  const p = isObj(params) ? params : {};
  switch (action) {
    case "withdraw_ask":
      return slotKey;
    case "add_link":
      return typeof p.relationType === "string" &&
        typeof p.targetId === "string"
        ? `${p.relationType}>${p.targetId}`
        : undefined;
    case "widen_auto_approve":
      return isObj(p.rule)
        ? widenRuleQualifier(p.rule as unknown as CleanupWidenRule)
        : undefined;
    case "propose_reaction":
      return typeof p.profileRelationId === "string" &&
        isObj(p.reaction) &&
        typeof p.reaction.kind === "string"
        ? `${p.profileRelationId}.${p.reaction.kind}`
        : undefined;
    default:
      return undefined;
  }
}

/**
 * The rule cell a widen names: what it lets through, where, for which kind.
 * No `:` or NUL in it (a ref is `<action>:<id>:<qualifier>`, and stored JSONB
 * cannot hold NUL).
 */
export function widenRuleQualifier(rule: CleanupWidenRule): string {
  const where =
    rule.scopeKind === "workspace" ? (rule.workspaceId ?? "") : "pod";
  return `${rule.targetKind}=${rule.targetPattern}@${where}${
    rule.targetProfile ? `#${rule.targetProfile}` : ""
  }`;
}

export interface CleanupPackItemV2 {
  /**
   * `${action}:${subject.id}` — id-keyed, so stable ACROSS packs. A
   * `withdraw_ask` item adds its slot: `withdraw_ask:${sessionId}:${slot.key}`.
   */
  ref: string;
  action: V2CleanupPackAction;
  subject: {
    kind: (typeof CLEANUP_ACTION_SUBJECT_KIND)[V2CleanupPackAction];
    id: string;
    name: string;
  };
  /** `withdraw_ask` only: the ask on the subject session, by its slot key. */
  slot?: { key: string };
  /** Machine facts, so each surface formats and nothing re-queries. */
  evidence: {
    /** ISO. */
    createdAt: string;
    /** ISO, or null when no activity was ever recorded. */
    lastActivityAt: string | null;
    /** Kinds: live entities (0 at filing). */
    records?: number;
    /** Kinds: what depends on it. `automations: null` = not measured. */
    dependents?: {
      views: number;
      automations: number | null;
      relationTypes: number;
      facets: number;
    };
  };
  /** True only when a user-reachable inverse door exists. See CLEANUP_ACTION_REVERSIBLE. */
  reversible: boolean;
  /**
   * `medium`: undoable, but it stops something the person used lately (a
   * `same_place` agent used in the last day, 0530); said in the item's reason.
   */
  risk: "low" | "medium" | "irreversible";
  /** Apply-time re-validation baseline. */
  snapshot: { updatedAt: string; revisionCount?: number };
}

/**
 * A schema-3 item: the v2 item over every action, plus what an agent-filed or
 * handler-applied item needs. `params` is required for the v3 actions
 * (`CleanupActionParams`) and absent or `{}` for the v2 ones; `origin` absent
 * reads as `scan`.
 */
export interface CleanupPackItemV3 extends Omit<
  CleanupPackItemV2,
  "action" | "subject" | "evidence" | "snapshot"
> {
  action: CleanupPackAction;
  /**
   * Apply-time re-validation baseline: the handler's `inspect` measures it
   * again at approval and any difference refuses the item ("changed since it
   * was proposed"). `fingerprint` is the handler's own digest of whatever
   * else it read (a v3 field).
   */
  snapshot: { updatedAt: string; revisionCount?: number; fingerprint?: string };
  subject: { kind: CleanupPackSubjectKind; id: string; name: string };
  evidence: CleanupPackItemV2["evidence"] & {
    /** Measured facts the handler's `inspect` read. Unmeasured is `null`, never 0. */
    facts?: CleanupItemFact[];
  };
  params?: CleanupActionParams[CleanupPackAction];
  origin?: CleanupItemOrigin;
  /** Required when `origin === "analysis"`. */
  analysis?: CleanupItemAnalysis;
}

/** The item a filer writes today. */
export type CleanupPackItem = CleanupPackItemV3;

/** A v3 item narrowed to one action, its params typed. What a handler receives. */
export type CleanupPackItemOf<A extends CleanupPackAction> = Omit<
  CleanupPackItemV3,
  "action" | "params"
> & { action: A; params: CleanupActionParams[A] };

/**
 * The id-keyed item ref. The key `rejectItem` dispositions and don't-nag
 * memory use: `<action>:<subjectId>` or `<action>:<subjectId>:<qualifier>`.
 */
export function stableItemRef(
  action: CleanupPackAction,
  subjectId: string,
  qualifier?: string
): string {
  return qualifier === undefined
    ? `${action}:${subjectId}`
    : `${action}:${subjectId}:${qualifier}`;
}

// ── Group heading ────────────────────────────────────────────────────────────

/**
 * Per action: the vocabulary verb and noun tokens (resolved through the one
 * door), plus the product adjective, which is copy and stays local. The verb
 * is the act the item really does (an idle agent is PAUSED, undoable, never
 * removed). Legacy actions keep their phrase so a v1 pack still reads with
 * headings. `qualify` gets the count so a phrase agrees with it.
 */
const ACTION_PHRASE: Record<
  CleanupPackAction | LegacyCleanupPackAction,
  {
    verb: string;
    noun: string;
    qualify: (noun: string, count: number) => string;
  }
> = {
  close_session: {
    verb: "close",
    noun: "session",
    qualify: (n) => `idle ${n}`,
  },
  retire_profile: {
    verb: "retire",
    noun: "kind",
    qualify: (n) => `unused ${n}`,
  },
  withdraw_ask: {
    verb: "withdraw",
    noun: "ask",
    qualify: (n) => `${n} nobody is waiting on`,
  },
  archive_automation: {
    verb: "archive",
    noun: "automation",
    qualify: (n) => `${n} that never ran`,
  },
  merge_entities: {
    verb: "merge",
    noun: "entity",
    qualify: (n) => `duplicate ${n}`,
  },
  merge_playbooks: {
    verb: "merge",
    noun: "playbook",
    qualify: (n) => `overlapping ${n}`,
  },
  add_link: {
    verb: "add",
    noun: "link",
    qualify: (n) => `missing ${n}`,
  },
  retire_agent: {
    verb: "pause",
    noun: "agent",
    qualify: (n) => `idle ${n}`,
  },
  move_agent: {
    verb: "move",
    noun: "agent",
    qualify: (n, count) =>
      count === 1 ? `${n} onto its computer` : `${n} onto their computers`,
  },
  widen_auto_approve: {
    verb: "grant",
    noun: "rule",
    qualify: (n) => `auto-approve ${n}`,
  },
  propose_reaction: {
    verb: "add",
    noun: "rule",
    qualify: (n) => `roll-up ${n}`,
  },
  expire_proposal: {
    verb: "expire",
    noun: "proposal",
    qualify: (n) => `old ${n}`,
  },
  pause_automation: {
    verb: "pause",
    noun: "automation",
    qualify: (n) => `${n} that never ran`,
  },
};

/** PURE: "Close 3 idle sessions" — verb and noun from the vocabulary door. */
export function describeCleanupAction(
  action: CleanupPackAction | LegacyCleanupPackAction,
  count: number
): string {
  const phrase = ACTION_PHRASE[action];
  const noun = (
    count === 1
      ? resolveObjectNoun(phrase.noun)
      : resolveObjectNounPlural(phrase.noun)
  ).toLowerCase();
  return `${resolveActionLabel(phrase.verb, "imperative")} ${count} ${phrase.qualify(noun, count)}`;
}

// ── Caption ──────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function wholeDaysBetween(fromIso: string, now: Date): number {
  return Math.max(
    0,
    Math.floor((now.getTime() - Date.parse(fromIso)) / DAY_MS)
  );
}

function daysPhrase(days: number): string {
  if (days < 1) return "less than a day";
  return days === 1 ? "1 day" : `${days} days`;
}

/** "3 Aug", or "3 Aug 2025" outside `now`'s year. UTC, so identical on every device. */
function shortDate(iso: string, now: Date): string {
  const d = new Date(iso);
  const head = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return d.getUTCFullYear() === now.getUTCFullYear()
    ? head
    : `${head} ${d.getUTCFullYear()}`;
}

function countOf(kind: string, n: number): string {
  return `${n} ${(n === 1 ? resolveObjectNoun(kind) : resolveObjectNounPlural(kind)).toLowerCase()}`;
}

/**
 * PURE: the one-glance evidence line under an item's name.
 *
 *   session  "Idle 41 days · no activity since 3 Aug"
 *   kind     "0 records · created 64 days ago · used by 2 views"
 *   merge    "Duplicate of Acme Corp · Same email and website"
 *
 * It states facts only. It NEVER promises the act can be undone — no v1 item
 * has a user-reachable inverse door (FD5) — whatever `reversible` says; a
 * surface that has such a door renders its own affordance for it. An item an
 * agent filed (`origin: "analysis"`) ends with its claim; an inconclusive one
 * says so.
 */
export function cleanupItemReason(item: CleanupPackItemV3, now: Date): string {
  const base = baseReason(item, now);
  const analysis = item.origin === "analysis" ? item.analysis : undefined;
  if (!analysis) return base;
  const claim =
    analysis.verdict === "inconclusive"
      ? `not confirmed: ${analysis.claim}`
      : analysis.claim;
  return `${base} · ${claim}`;
}

function idleLine(evidence: CleanupPackItemV2["evidence"], now: Date): string {
  if (evidence.lastActivityAt === null) {
    return `Created ${daysPhrase(wholeDaysBetween(evidence.createdAt, now))} ago · no activity recorded`;
  }
  return `Idle ${daysPhrase(wholeDaysBetween(evidence.lastActivityAt, now))} · no activity since ${shortDate(evidence.lastActivityAt, now)}`;
}

function baseReason(item: CleanupPackItemV3, now: Date): string {
  const { evidence } = item;
  const p = (isObj(item.params) ? item.params : {}) as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  switch (item.action) {
    case "close_session":
      return idleLine(evidence, now);
    case "retire_agent": {
      // The measured why: a computer the person revoked, or no runner ever
      // served it. Anything else (and every older item) is plain idleness.
      const fact = (key: string) =>
        evidence.facts?.find((f) => f.key === key)?.value;
      const computer = resolveObjectNoun("machine").toLowerCase();
      if (fact("why") === "same_place") {
        // A second agent of the same program in one place (0530): the older
        // one is kept; pausing this one is the first step, removing it frees
        // the place. What that costs is said first: work it did in the last
        // day stops, and a role the one kept does not wear yet is lost
        // with it (its history, and the CLI's saved key for that role).
        const t = proposalsT();
        const text = (v: unknown) => (typeof v === "string" ? v : "");
        const kept =
          text(fact("keptName")) ||
          t("proposals.cleanup.samePlace.anOlderAgent");
        const role = text(fact("role"));
        return [
          fact("usedWithinDay") === "yes"
            ? t("proposals.cleanup.samePlace.usedWithinDay")
            : null,
          t("proposals.cleanup.samePlace", { kept, computer }),
          role && fact("keptWearsRole") === "no"
            ? t("proposals.cleanup.samePlace.keptLacksRole", {
                kept,
                role: text(fact("roleLabel")) || role,
                slug: role,
                extra: item.subject.name,
              })
            : null,
        ]
          .filter((part): part is string => part !== null)
          .join(" · ");
      }
      if (fact("why") === "host_revoked") {
        const host = fact("hostName");
        return `Its ${computer}${typeof host === "string" && host ? ` ${host}` : ""} was revoked · it cannot work`;
      }
      if (fact("why") === "never_served") {
        // Unmeasured is not zero: with no day count, say only what is known.
        const days = fact("daysIdle");
        return typeof days === "number" && Number.isFinite(days)
          ? `Nothing has ever run it · no call in ${daysPhrase(days)}`
          : "Nothing has ever run it";
      }
      return idleLine(evidence, now);
    }
    case "move_agent": {
      const name = typeof p.computerName === "string" ? p.computerName : "";
      return `Runs on no ${resolveObjectNoun("machine").toLowerCase()} · its calls come from ${name}`;
    }
    case "withdraw_ask": {
      // Its session ended, or the reaper marked it idle: either way the
      // evidence is when it was last active.
      return `Quiet for ${daysPhrase(wholeDaysBetween(evidence.lastActivityAt ?? evidence.createdAt, now))} · owed since ${shortDate(evidence.createdAt, now)}`;
    }
    case "archive_automation": {
      return `Never ran · created ${daysPhrase(wholeDaysBetween(evidence.createdAt, now))} ago`;
    }
    case "merge_entities":
      return `Duplicate of ${str(p.winnerName)}`;
    case "merge_playbooks":
      return `Overlaps ${str(p.keepName)}`;
    case "add_link":
      // The relation's slug through the one token door ("works_at" → "Works at").
      return `${humanizeToken(str(p.relationType))} ${str(p.targetName)}`;
    case "widen_auto_approve": {
      const rule = (isObj(p.rule) ? p.rule : {}) as Partial<CleanupWidenRule>;
      const act = resolveActionLabel(
        str(rule.targetPattern),
        "imperative"
      ).toLowerCase();
      const what = rule.targetProfile
        ? ` ${resolveRecordKindPlural(rule.targetProfile).toLowerCase()}`
        : "";
      return `Without asking: ${act}${what}`;
    }
    case "propose_reaction":
      return "Moves the parent when every part is done";
    case "retire_profile": {
      const parts: string[] = [];
      if (evidence.records !== undefined) {
        // "record" is product copy for a live entity, not a model token.
        parts.push(
          evidence.records === 1 ? "1 record" : `${evidence.records} records`
        );
      }
      parts.push(
        `created ${daysPhrase(wholeDaysBetween(evidence.createdAt, now))} ago`
      );
      if (evidence.lastActivityAt !== null) {
        parts.push(`last used ${shortDate(evidence.lastActivityAt, now)}`);
      }
      const deps = evidence.dependents;
      if (deps) {
        const used = [
          deps.views > 0 ? countOf("view", deps.views) : null,
          deps.automations ? countOf("automation", deps.automations) : null,
          deps.relationTypes > 0
            ? countOf("relation_def", deps.relationTypes)
            : null,
          deps.facets > 0 ? countOf("facet", deps.facets) : null,
        ].filter((s): s is string => s !== null);
        if (used.length > 0) parts.push(`used by ${used.join(", ")}`);
        // Unmeasured is not zero: never let a missing count read as "unused".
        if (deps.automations === null) parts.push("automations not checked");
        else if (used.length === 0) parts.push("nothing depends on it");
      }
      const line = parts.join(" · ");
      return line.charAt(0).toUpperCase() + line.slice(1);
    }
  }
}

// ── Tolerant reader ──────────────────────────────────────────────────────────

/** One readable item, v1, v2 or v3, normalised for rendering and applying. */
export interface ReadCleanupPackItem {
  ref: string;
  action: CleanupPackAction | LegacyCleanupPackAction;
  subject: {
    kind: CleanupPackSubjectKind | "proposal" | "automation";
    id: string;
    name: string;
  };
  /** Filed by v1: positional ref, no evidence, possibly a dropped action. */
  legacy: boolean;
  /** The ref's qualifier after the subject id (`cleanupItemQualifier`); null when none. */
  qualifier: string | null;
  /** Who found it. A v1 or v2 item is the scan's. */
  origin: CleanupItemOrigin;
  /** The full item (a v2 item reads as v3 without params); null for a legacy row. */
  item: CleanupPackItemV3 | null;
}

export interface CleanupPackRead {
  /** `data.schema` when 2 or 3; 1 for an items array without it; null when there are no items. */
  schema: 1 | 2 | 3 | null;
  items: ReadCleanupPackItem[];
  /** Entries present but not parseable. A count, so a failed read never looks empty. */
  unreadable: number;
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function isIso(v: unknown): v is string {
  return typeof v === "string" && Number.isFinite(Date.parse(v));
}

function isCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/**
 * Per v3 action, its `params` shape. The v2 actions take none (absent or an
 * empty object). Shapes only: whether the ids still name live rows is the
 * handler's `inspect`.
 */
function paramsReadable(action: CleanupPackAction, params: unknown): boolean {
  switch (action) {
    case "close_session":
    case "withdraw_ask":
    case "archive_automation":
    case "retire_profile":
    case "retire_agent":
      return (
        params === undefined ||
        (isObj(params) && Object.keys(params).length === 0)
      );
    case "merge_entities":
      return (
        isObj(params) &&
        isText(params.winnerId) &&
        typeof params.winnerName === "string"
      );
    case "move_agent":
      return (
        isObj(params) &&
        isText(params.computerId) &&
        typeof params.computerName === "string"
      );
    case "merge_playbooks":
      return (
        isObj(params) &&
        isText(params.keepPlaybookId) &&
        typeof params.keepName === "string"
      );
    case "add_link":
      return (
        isObj(params) &&
        isText(params.relationType) &&
        !params.relationType.includes(">") &&
        isText(params.targetId) &&
        typeof params.targetName === "string"
      );
    case "widen_auto_approve": {
      if (!isObj(params) || !isObj(params.rule)) return false;
      const r = params.rule;
      return (
        r.principalKind === "agent" &&
        isText(r.agentUserId) &&
        (r.scopeKind === "pod" ||
          (r.scopeKind === "workspace" && isText(r.workspaceId))) &&
        (r.targetKind === "action" ||
          r.targetKind === "profile" ||
          r.targetKind === "capability") &&
        isText(r.targetPattern) &&
        (r.targetProfile === undefined || isText(r.targetProfile)) &&
        r.verdict === "auto"
      );
    }
    case "propose_reaction":
      return (
        isObj(params) &&
        isText(params.profileRelationId) &&
        isObj(params.reaction) &&
        isText(params.reaction.kind)
      );
  }
}

function parseItem(raw: unknown, schema: 2 | 3): CleanupPackItemV3 | null {
  if (!isObj(raw)) return null;
  const action = raw.action;
  const allowed: readonly unknown[] =
    schema === 2 ? V2_CLEANUP_PACK_ACTIONS : CLEANUP_PACK_ACTIONS;
  if (!allowed.includes(action)) return null;
  const act = action as CleanupPackAction;
  const { subject, evidence, snapshot } = raw;
  if (
    !isObj(subject) ||
    subject.kind !== CLEANUP_ACTION_SUBJECT_KIND[act] ||
    typeof subject.id !== "string" ||
    subject.id === "" ||
    typeof subject.name !== "string"
  )
    return null;
  // An ask is named by its slot key; no other action carries one.
  const slot = raw.slot;
  let slotKey: string | undefined;
  if (act === "withdraw_ask") {
    if (!isObj(slot) || typeof slot.key !== "string" || slot.key === "")
      return null;
    slotKey = slot.key;
  } else if (slot !== undefined) return null;
  // v3 fields. A v2 pack carries none of them.
  if (schema === 2) {
    if (
      raw.params !== undefined ||
      raw.origin !== undefined ||
      raw.analysis !== undefined
    )
      return null;
  } else {
    if (!paramsReadable(act, raw.params)) return null;
    const origin = raw.origin ?? "scan";
    if (origin !== "scan" && origin !== "analysis") return null;
    const analysis = raw.analysis;
    if (origin === "analysis" || analysis !== undefined) {
      if (
        !isObj(analysis) ||
        (analysis.verdict !== "evidence" &&
          analysis.verdict !== "inconclusive") ||
        !isText(analysis.claim) ||
        analysis.claim.length > MAX_ANALYSIS_CLAIM_CHARS
      )
        return null;
    }
    if (origin === "scan" && analysis !== undefined) return null;
    // A widen names its own subject: the agent whose rule it is.
    if (
      act === "widen_auto_approve" &&
      (raw.params as { rule: { agentUserId: string } }).rule.agentUserId !==
        subject.id
    )
      return null;
  }
  // A ref that is not id-keyed would silently disable don't-nag memory.
  const qualifier = cleanupItemQualifier(act, raw.params, slotKey);
  const needsQualifier =
    act === "withdraw_ask" ||
    act === "add_link" ||
    act === "widen_auto_approve" ||
    act === "propose_reaction";
  if (needsQualifier && qualifier === undefined) return null;
  if (raw.ref !== stableItemRef(act, subject.id, qualifier)) return null;
  if (
    !isObj(evidence) ||
    !isIso(evidence.createdAt) ||
    !(evidence.lastActivityAt === null || isIso(evidence.lastActivityAt))
  )
    return null;
  if (evidence.records !== undefined && !isCount(evidence.records)) return null;
  const deps = evidence.dependents;
  if (
    deps !== undefined &&
    !(
      isObj(deps) &&
      isCount(deps.views) &&
      (deps.automations === null || isCount(deps.automations)) &&
      isCount(deps.relationTypes) &&
      isCount(deps.facets)
    )
  )
    return null;
  const facts = evidence.facts;
  if (facts !== undefined) {
    if (
      schema === 2 ||
      !Array.isArray(facts) ||
      facts.length > MAX_ITEM_FACTS ||
      !facts.every(
        (f) =>
          isObj(f) &&
          isText(f.key) &&
          (f.value === null ||
            typeof f.value === "string" ||
            (typeof f.value === "number" && Number.isFinite(f.value)))
      )
    )
      return null;
  }
  if (typeof raw.reversible !== "boolean") return null;
  if (
    raw.risk !== "low" &&
    raw.risk !== "medium" &&
    raw.risk !== "irreversible"
  )
    return null;
  if (
    !isObj(snapshot) ||
    !isIso(snapshot.updatedAt) ||
    (snapshot.revisionCount !== undefined &&
      !isCount(snapshot.revisionCount)) ||
    (snapshot.fingerprint !== undefined &&
      (schema === 2 || typeof snapshot.fingerprint !== "string"))
  )
    return null;
  return raw as unknown as CleanupPackItemV3;
}

function parseV1(raw: unknown): ReadCleanupPackItem | null {
  if (!isObj(raw)) return null;
  const action = raw.action;
  if (
    ![...CLEANUP_PACK_ACTIONS, ...LEGACY_CLEANUP_PACK_ACTIONS].includes(
      action as CleanupPackAction
    )
  )
    return null;
  if (
    typeof raw.ref !== "string" ||
    typeof raw.targetId !== "string" ||
    raw.targetId === ""
  )
    return null;
  const act = action as CleanupPackAction | LegacyCleanupPackAction;
  return {
    ref: raw.ref,
    action: act,
    subject: {
      kind: LEGACY_ACTION_SUBJECT_KIND[act],
      id: raw.targetId,
      name: typeof raw.label === "string" ? raw.label : "",
    },
    legacy: true,
    qualifier: null,
    origin: "scan",
    item: null,
  };
}

/**
 * PURE, never throws: a stored pack's `data` → its items. `data.schema` 2 or
 * 3 reads id-keyed items strictly (v2: the four v2 actions, no v3 fields);
 * anything else reads as a v1 pack (flagged legacy). An entry that does not
 * parse is COUNTED in `unreadable`, never dropped silently and never thrown —
 * so "none of these items could be read" and "nothing to tidy" stay two
 * different screens.
 */
export function readPackItems(data: unknown): CleanupPackRead {
  const raw = isObj(data) ? data.items : undefined;
  if (!Array.isArray(raw)) return { schema: null, items: [], unreadable: 0 };
  const stored = (data as Obj).schema;
  const schema: 1 | 2 | 3 = stored === 3 ? 3 : stored === 2 ? 2 : 1;
  const items: ReadCleanupPackItem[] = [];
  let unreadable = 0;
  for (const entry of raw) {
    if (schema === 1) {
      const read = parseV1(entry);
      if (read) items.push(read);
      else unreadable += 1;
      continue;
    }
    const item = parseItem(entry, schema);
    if (!item) {
      unreadable += 1;
      continue;
    }
    const prefix = `${item.action}:${item.subject.id}`;
    items.push({
      ref: item.ref,
      action: item.action,
      subject: item.subject,
      legacy: false,
      qualifier:
        item.ref.length > prefix.length
          ? item.ref.slice(prefix.length + 1)
          : null,
      origin: item.origin ?? "scan",
      item,
    });
  }
  return { schema, items, unreadable };
}
