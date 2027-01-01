/**
 * Proposal Execution Registry
 *
 * Singleton registry that maps a proposal's `${targetType}/${proposalType}` key
 * to the executor that materializes it on approval. Mirrors the
 * `@synap-core/event-renderer` registry: the type strings ARE the classification
 * key — no predicate matching needed.
 *
 * Resolution order (the caller does the two-step lookup, same precedence as the
 * old top-down if-chain):
 *   1. Exact composite key match     — `resolve("entity/create")`
 *   2. proposalType-only fallback    — `resolve("messaging.external.send")`
 *   3. Wildcard catch-all (key "* /*", written without the space) — generic path
 *   4. undefined                     — caller throws NOT_IMPLEMENTED (now ONLY
 *      truly-unregistered keys, no longer a silent forgotten-branch)
 *
 * Registration happens at module load (see registerApproveExecutors in
 * proposals.ts). Each executor's body is the verbatim former approve branch, so
 * behaviour — returns, events, ordering, idempotency — is identical.
 */

import {
  deletesItsTarget,
  isDeletion,
} from "../../services/proposals/deletion-target.js";
import { runApprovedAct } from "../../services/proposals/approved-act.js";
import { doorOfRequest } from "../../services/proposals/request-door.js";
import type { GuidesOff } from "@synap-core/types/package-updates";
import type { ProposalPartialApply } from "../../services/proposals/member-fixes.js";
import type {
  ProposalLandedKind,
  ProposalLandedRole,
} from "@synap-core/types/proposals/landed";
import type { ApprovalRunView } from "../../services/proposals/approval-runs.js";
import { TRPCError } from "@trpc/server";
import type { ProposalExecutorKey } from "@synap/governance-policy";
import { createLogger } from "@synap-core/core";
import type { Context } from "../../context.js";
import type { InviteEmailIssue } from "../workspaces/helpers.js";
import { assertFreshAuthentication } from "../../utils/device-session.js";
import type {
  StoredProposalData,
  ProposalMaterializedRecord,
} from "@synap-core/types";
import type { PropertyDecisionMap } from "@synap/database";
import type {
  MaterializeProgress,
  MaterializeRelationFailure,
  MaterializeSkippedTwin,
} from "../../utils/materialize-composite.js";
import type {
  IdentityReceipt,
  IdentityResolutionInput,
} from "./executors/identity-resolution.js";

const logger = createLogger({ module: "proposal-execution-registry" });

/**
 * P1 "every failure carries a next action" — the structured failure scalars an
 * approval failure carries, so `onApprovalFailed` can persist them on the
 * proposal (`data.failure`) for the client to derive a one-click action.
 *
 * The taxonomy, the carriers it understands and the SAFE user sentence all live
 * in `failure-classification.ts`; this module only re-exports them so the
 * executors' existing import path keeps working.
 */
export {
  attachFailureMeta,
  classifyThrownFailure,
  readAttachedFailureMeta,
  safeFailureSentence,
  type ProposalFailureMeta,
} from "./failure-classification.js";
import {
  classifyThrownFailure,
  leavesRowToOtherAttempt,
  keepRowAsRecorded,
  keepsRowAsRecorded,
  safeApprovalError,
  safeFailureSentence,
  type ProposalFailureMeta,
} from "./failure-classification.js";
import { redactForStorage } from "../../utils/redact-secrets.js";

type ProposalRow = {
  id: string;
  targetType: string;
  targetId: string;
  proposalType: string;
  workspaceId: string | null;
  sessionId: string | null;
  projectId: string | null;
  agentUserId: string | null;
  /** The person who asked, when a person did. */
  proposedByUserId?: string | null;
  createdBy?: string | null;
  /** The owner floor (0248) — see `proposals.subjectUserId` in the schema. */
  subjectUserId?: string | null;
  sourceMessageId: string | null;
  /** The request chain id (`proposals.correlation_id`). */
  correlationId?: string | null;
  /** The app whose key filed it (`proposals.app_id`, 0310). */
  appId?: string | null;
  data: unknown;
  /** The revisions applied to the request (`proposals.revision_history`). */
  revisionHistory?: unknown;
};

/**
 * Dependency bag handed to every executor. proposals.ts owns these (module-scope
 * helpers, router callers, db) and passes them in — keeping executor bodies
 * verbatim while avoiding a circular import back into the router module.
 */
export interface ProposalExecutorDeps {
  db: unknown;
  // Helpers (verbatim references from proposals.ts)
  emitProposalReviewed: (
    proposalId: string,
    workspaceId: string | null | undefined,
    status: "approved" | "rejected",
    userId?: string
  ) => void;
  reportProposalOutcome: (params: {
    proposalId: string;
    outcome: "approved" | "rejected";
    sourceMessageId: string | null | undefined;
    agentUserId: string | null | undefined;
    targetType: string | null | undefined;
    proposalType?: string | null | undefined;
    source?: string | null | undefined;
    rejectionReason?: string | null | undefined;
  }) => void;
  stampProjectMembership: (
    proposal: {
      projectId: string | null;
      sessionId: string | null;
      workspaceId: string | null;
    },
    entityIds: string[],
    userId: string
  ) => Promise<void>;
  resolveMessagingAccountForPlatform: (
    userId: string,
    platform?: string,
    /** The account the request was filed for: that one, or none. */
    named?: string | null
  ) => Promise<{ id: string; externalId: string } | null>;
  /** Anything else an executor needs that is cheaper to inject than re-import. */
  [key: string]: unknown;
}

export interface ProposalExecutorArgs {
  proposal: ProposalRow;
  payload: StoredProposalData | null | undefined;
  userId: string;
  input: {
    proposalId: string;
    comment?: string;
    /**
     * Optional per-field property-reconciliation decisions, keyed by proposed
     * property key. Honored ONLY by the `entity/create` and `entity/update`
     * executors (single-entity). Absent ⇒ defaults apply (matched→keep,
     * high-confidence fuzzy→remap, otherwise→keep-as-new + create def).
     */
    propertyDecisions?: PropertyDecisionMap;
    /**
     * Approve-time FACET channel (single-entity path). `facets` is the
     * caller-NAMED list of facets to attach to the created entity — attached
     * verbatim, no default/eligibility logic. Honored by the `entity/create`
     * executor; other executors ignore it.
     */
    facets?: Array<{ profileSlug: string; status?: string }>;
    /**
     * Weak same-name choice for a single entity/create. Absent ⇒ today's create
     * (CONFLICT / ENTITY_WEAK_DEDUP when a same-kind same-name row exists).
     */
    identityResolution?: IdentityResolutionInput;
    /**
     * A PATH status move only (`entity/transition` with a `path`, two moves of
     * one AI merged at filing): approve up to this step ("Stop at Fixed").
     * Absent ⇒ every step. Other executors ignore it.
     */
    stopAt?: string;
  };
  ctx: Context;
  deps: ProposalExecutorDeps;
  /**
   * The approval is a tap inside a trusted app (`ordinary-pass.ts`): it allows
   * this one act and renews no standing right. Read by `playbook/run`, which
   * then leaves the pin of the rule that asked as it was.
   */
  thisRunOnly?: true;
  /** A background approval's progress writer (`approval-runs.ts`); absent in a request. */
  onProgress?: (progress: MaterializeProgress) => Promise<void> | void;
}

/**
 * THE EFFECT RECEIPT — what the approval ACTUALLY did to storage.
 *
 * WHY THIS EXISTS: `{ success: true }` is authored by the same optimistic code
 * path that decides to return it, so it can report a write that never happened.
 * That is not hypothetical — the `*\/*` catch-all returned it for every door
 * with no approval half, and approved playbook runs that never ran and approved
 * deletes that deleted nothing all read GREEN to the reviewer.
 *
 * THE RULE (borrowed from the Kubernetes `spec` vs `status`-subresource split,
 * which is the load-bearing half of that design — not "reconcile"): the actor
 * that DECLARES the intent must not be the actor that REPORTS the observed
 * outcome. Here the executor declares; the STORAGE ENGINE reports. So a
 * `verified` receipt may only be built from a value the engine itself produced —
 * a `RETURNING` row, an affected-row count — never from a service-layer boolean
 * or from "we got here without throwing". A `{ rowsAffected }` computed by the
 * optimistic path reproduces the bug one level down.
 *
 * "Did nothing" is a FIRST-CLASS value (`applied: "none"`), not an absent field,
 * and it must carry a reason: an unexplained no-op is the defect itself.
 */
export type ProposalEffect =
  | {
      /** The storage engine confirmed the write. */
      applied: "verified";
      /**
       * Rows the WRITE STATEMENT reported — `returning().length`, or the driver's
       * affected-row count. Must come from the statement, not be inferred.
       * `0` is legal and meaningful (an `onConflictDoNothing` that hit a conflict).
       */
      rows: number;
      /** Primary keys the engine returned, when the statement returns ids. */
      ids?: string[];
      /** What was written (table / subject), for the reviewer-facing receipt. */
      subject?: string;
    }
  | {
      /**
       * The executor did NOT write; it recorded a `.validated` event, and the
       * materializer worker is what will write. The event id is a real receipt —
       * of the HANDOFF, not of the write. Deliberately a distinct value from
       * `verified` so nothing can read an enqueue as an applied change.
       */
      applied: "deferred";
      /** Event row id returned by the event append — the handoff receipt. */
      validatedEventId: string;
      /** `${subjectType}` the materializer will dispatch on. */
      subject?: string;
    }
  | {
      /** Nothing was written, ON PURPOSE. */
      applied: "none";
      /** WHY nothing was written. Required — an unexplained no-op is the bug. */
      reason: string;
    };

/** The shape every approve branch returns today (superset — branches set a subset). */
export interface ProposalExecutorResult {
  success: boolean;
  alreadyApproved?: boolean;
  primaryId?: string;
  /**
   * The object kind `primaryId` names when it is not the proposal's target
   * kind (a run's session); null when it names no object a person opens (a
   * key, a run). Absent: the target's kind. Read by the landed stamp.
   */
  primaryKind?: ProposalLandedKind | null;
  /** What approving did to `primaryId` when the verb cannot say (a define upserts). */
  primaryRole?: ProposalLandedRole;
  created?: number;
  linked?: number;
  /**
   * The effect receipt (above). OPTIONAL so the ~11 pre-existing executors keep
   * compiling untouched — but ABSENT means "this executor has not been converted
   * and its success is UNVERIFIED", never "nothing happened". Converting an
   * executor means sourcing this from its actual write; `executors/focus-session.ts`
   * (`focus_session/create`) is the reference conversion.
   */
  effect?: ProposalEffect;
  /**
   * Parts of the approved patch the pod DECLINED to apply, each a sentence the
   * reviewer can act on. `success: true` with a non-empty `refusals` is the
   * honest shape for a partial application: the write landed, but not all of it.
   *
   * NOT a general warnings bag — only a governance floor or an equivalent
   * documented refusal belongs here. An unexplained omission is the defect this
   * field exists to stop, so an entry without a reason is worse than none.
   */
  refusals?: string[];
  /**
   * An approved share that made a NEW invitation: did its email go, and why
   * not. The approver holds no link to send instead, so a failed email is
   * theirs to know. Omitted when no invitation was made.
   */
  invitation?: {
    /** What it invites to: how to get a link instead differs. */
    on: "page" | "project";
    emailSent: boolean;
    emailError: string | null;
    emailIssue: InviteEmailIssue | null;
  };
  /** The guides an approved install left off: for the approver, never stored. */
  guidesOff?: GuidesOff;
  /**
   * A capture that applied PART of itself (`success: false`): how much
   * landed, each member that could not be filed with the fix to offer first,
   * and how many links wait on them. The request stays undecided
   * (`approval_failed`) with the same on its record, so approving it again
   * after a fix files the rest (`member-fixes.ts`).
   */
  partial?: ProposalPartialApply;
  /**
   * Relation ops of an approved composite graph that did NOT land, each with
   * the reason the create door gave. Entities are created before edges and each
   * edge fails ALONE, so `success: true` with a non-empty list is a PARTIAL
   * application. Omitted when every submitted edge landed.
   */
  relationsFailed?: MaterializeRelationFailure[];
  /**
   * Records of an approved composite left out on purpose: the reviewer chose
   * "use existing records" for every twin, and several existing records
   * shared the name. Omitted when none was.
   */
  entitiesSkipped?: MaterializeSkippedTwin[];
  /**
   * Set when an identity-resolution verb ran. `filled` / `conflicts` are
   * fill_empty only (conflicts may be empty). Composite approvals with more
   * than one resolved op leave this unset and report `identities` instead —
   * one object is never copied onto every op.
   */
  identity?: IdentityReceipt;
  /** Composite: one entry per op that ran a resolution, keyed by disposition ref. */
  identities?: Array<IdentityReceipt & { ref: string }>;
  /**
   * A LARGE approval handed to the background job (approve door only): the
   * gates passed and the apply is RUNNING, not done. `approvalRun` is its
   * progress as of now; poll `proposals.approvalProgress`. `joined` = an
   * apply of this proposal was already running and this approve joined it.
   */
  queued?: true;
  joined?: boolean;
  approvalRun?: ApprovalRunView;
}

export interface ProposalExecutor {
  /**
   * Exact `${targetType}/${proposalType}`, a proposalType-only key, or the
   * trailing-wildcard catch-all.
   *
   * TYPED AGAINST THE SAME VOCABULARY AS THE CREATION SIDE
   * (`ProposalExecutorKey` ← `GOVERNED_WRITE_DOORS` in
   * `@synap/governance-policy`). Both ends of the governed-write contract now
   * draw their keys from one list, so registering an executor under a key no
   * door files against — `channel/merge` when the real door is
   * `channel/merge_branch` — is a COMPILE error instead of an executor that
   * silently never resolves while the catch-all "approves" the real proposal
   * with no effect.
   */
  key: ProposalExecutorKey;
  /**
   * Approving this proposal CREATES or WIDENS a credential (a grant, an app's
   * reach, an agent's key, a secret's grant). A Synap app's device session may
   * not approve it: `dispatchProposalApproval` refuses one
   * (`assertFreshAuthentication`) — that approval happens on the console. Derived
   * and enforced by tripwire `credential-doors-refuse-device-session`.
   */
  widensCredential?: true;
  /**
   * An ITEM PACK approval (`entity/update_pack`, `entity/delete_pack`, `pod_hygiene/cleanup_pack`,
   * `agent/held_writes`): it reads the reviewer's per-item dispositions and
   * then applies the kept items. `dispatchProposalApproval` runs it under the
   * proposal's apply lock (`withProposalApplyLock`), the one a per-item door
   * (`rejectItem` / `restoreItem`) takes too, and hands it the dispositions of
   * the row as they are THEN: an item left out meanwhile is not applied, and
   * a door that comes while the approval runs waits, then finds the proposal
   * decided. Board changes hold the same lock in `approveBoardChange`.
   */
  holdsItemDecisions?: true;
  execute(args: ProposalExecutorArgs): Promise<ProposalExecutorResult>;
}

class ProposalExecRegistryClass {
  private exact = new Map<string, ProposalExecutor>();
  private wildcards: Array<{ pattern: RegExp; ref: ProposalExecutor }> = [];

  /**
   * Register an executor.
   *
   * The key may include wildcards (same matcher as the event-renderer registry):
   *   - a TRAILING `*` (key ends with `*`) → matches one-or-more segments.
   *   - an INTERIOR `*` → matches exactly one path segment.
   * Later exact registrations overwrite earlier ones.
   */
  register(ref: ProposalExecutor): void {
    if (ref.key.includes("*")) {
      const escaped = ref.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const expanded = escaped
        .replace(/\\\*$/, ".+") // trailing wildcard → any depth
        .replace(/\\\*/g, "[^/]+"); // interior wildcard → one segment
      const pattern = new RegExp(`^${expanded}$`);
      const existingIdx = this.wildcards.findIndex(
        (w) => w.pattern.source === pattern.source
      );
      if (existingIdx !== -1) this.wildcards.splice(existingIdx, 1);
      this.wildcards.push({ pattern, ref });
    } else {
      this.exact.set(ref.key, ref);
    }
  }

  /** Exact-map lookup ONLY (no wildcard fallback). */
  resolveExact(key: string): ProposalExecutor | undefined {
    return this.exact.get(key);
  }

  /** Wildcard-only lookup (first registered pattern that matches wins). */
  resolveWildcard(key: string): ProposalExecutor | undefined {
    for (const { pattern, ref } of this.wildcards) {
      if (pattern.test(key)) return ref;
    }
    return undefined;
  }

  // Resolve with the FULL precedence the approve mutation needs, replicating the
  // old top-down if-chain order:
  //   1. exact composite targetType/proposalType  (e.g. "entity/create")
  //   2. exact proposalType-only key              (e.g. "messaging.external.send")
  //   3. wildcard catch-all                       (the */* generic path)
  //
  // Crucially, BOTH exact lookups run before any wildcard — so a proposalType-only
  // executor is never shadowed by the catch-all.
  resolve(
    compositeKey: string,
    proposalTypeKey?: string
  ): ProposalExecutor | undefined {
    const composite = this.exact.get(compositeKey);
    if (composite) return composite;
    // A type alone names only a type-only executor. One keyed on its target
    // ("entity/create") is reached through that target, so what is judged is
    // what runs.
    if (proposalTypeKey && !proposalTypeKey.includes("/")) {
      const byType = this.exact.get(proposalTypeKey);
      if (byType) return byType;
    }
    return this.resolveWildcard(compositeKey);
  }

  /** All registered executors (debugging / docs). */
  getAll(): ProposalExecutor[] {
    return [...this.exact.values(), ...this.wildcards.map((w) => w.ref)];
  }

  /** Clear all registrations (only for testing). */
  _reset(): void {
    this.exact.clear();
    this.wildcards = [];
  }
}

export const proposalExecRegistry = new ProposalExecRegistryClass();

/** Convenience: register an executor against the singleton. */
export function registerProposalExecutor(ref: ProposalExecutor): void {
  proposalExecRegistry.register(ref);
}

/**
 * Run an item-pack executor under the proposal's apply lock, on the
 * dispositions the row holds once the lock is ours (the proposal the caller
 * loaded may predate a `rejectItem`). `item-pack.js` is imported here, not at
 * the top: this module stays free of the database for every other executor.
 */
async function executeUnderApplyLock(
  executor: ProposalExecutor,
  args: ProposalExecutorArgs
): Promise<ProposalExecutorResult> {
  const {
    withProposalApplyLock,
    readCurrentDispositions,
    stillClaimedByThePod,
  } = await import("../../services/proposals/item-pack.js");
  return withProposalApplyLock(args.input.proposalId, async (tx) => {
    const dispositions = await readCurrentDispositions(
      args.input.proposalId,
      tx
    );
    const data = args.proposal.data;
    const isObject =
      data !== null && typeof data === "object" && !Array.isArray(data);
    // Only the pod's own retry carries a claim: a person's approval drops it.
    const claimed = isObject
      ? (data as { autoApply?: { claimed?: unknown } }).autoApply?.claimed
      : undefined;
    if (
      typeof claimed === "string" &&
      !(await stillClaimedByThePod(args.input.proposalId, claimed, tx))
    ) {
      throw keepRowAsRecorded(
        new TRPCError({
          code: "CONFLICT",
          message:
            "This request was undone or decided before the pod tried it again, so nothing was applied.",
        })
      );
    }
    const proposal =
      isObject && dispositions !== undefined
        ? { ...args.proposal, data: { ...data, dispositions } }
        : args.proposal;
    return executor.execute({ ...args, proposal });
  });
}

/**
 * Resolve + run the executor for ONE proposal — the shared dispatch tail that
 * BOTH approve doors (`proposals.approve` and `proposals.batchApprove`) go
 * through. It lives here rather than in proposals.ts because it is pure
 * registry mechanics with no db/router dependency: the caller injects the
 * APPROVAL_FAILED write via `onApprovalFailed`, which also makes the dispatch
 * unit-testable without booting the router.
 *
 * Why it exists: `batchApprove` used to inline only the generic
 * `.validated`-emit path and never resolved an executor at all, so "Approve
 * all" was a silent no-op for every proposal type whose subject the
 * materializer has no case for. One implementation, two callers — a second
 * copy is what drifted in the first place.
 *
 * Semantics (verbatim from the former single-approve dispatch):
 *   - unregistered key → NOT_IMPLEMENTED (rare: the catch-all matches anything
 *     request-shaped, and itself throws NOT_IMPLEMENTED otherwise)
 *   - executor throws  → `onApprovalFailed` records the terminal failure, then
 *     the error is RE-THROWN so the caller still sees it. Never swallowed —
 *     a silently-failing item is the exact bug this fix closes.
 *   - idempotency      → owned by each executor's already-APPROVED guard.
 */
export async function dispatchProposalApproval(
  args: ProposalExecutorArgs,
  onApprovalFailed: (
    proposalId: string,
    errorMessage: string,
    // P1: structured failure scalars (when the terminal failure carried them) so
    // the caller can persist a next action alongside the human `errorMessage`.
    failure?: ProposalFailureMeta,
    // The error itself, for the owner-only record of its exact cause
    // (`recordProposalFault`); never stored on the proposal.
    err?: unknown
  ) => Promise<void>
): Promise<ProposalExecutorResult> {
  const executor = proposalExecRegistry.resolve(
    doorOfRequest(args.proposal),
    args.proposal.proposalType ?? ""
  );

  if (!executor) {
    throw new TRPCError({
      code: "NOT_IMPLEMENTED",
      message: `Proposal approval for type '${args.proposal.targetType}' is not yet implemented`,
    });
  }
  // A credential-widening approval is a console act, never a device token's.
  if (executor.widensCredential) assertFreshAuthentication(args.ctx);

  return runApprovedAct(args.proposal, args.userId, () =>
    executeOrRecordFailure(executor, args, onApprovalFailed)
  );
}

/** Run the executor; a failure is recorded on the request, then told. */
async function executeOrRecordFailure(
  executor: ProposalExecutor,
  args: ProposalExecutorArgs,
  onApprovalFailed: Parameters<typeof dispatchProposalApproval>[1]
): Promise<ProposalExecutorResult> {
  try {
    // The last word on what a deletion deletes, whatever door approves it.
    if (isDeletion(args.proposal) && !deletesItsTarget(args.proposal)) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "This request names two different records, so nothing was deleted. Reject it and ask again for the right one.",
      });
    }
    return executor.holdsItemDecisions
      ? await executeUnderApplyLock(executor, args)
      : await executor.execute(args);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    // CLASSIFY AT THROW-TIME. Every non-TRPCError used to collapse into one
    // constant sentence while the real text went only to this log — so a
    // failure was, by construction, unexplainable to the user AND to the agent
    // they then asked. The class, the missing fields and the redacted detail
    // are now decided here, once, and persisted alongside the safe sentence.
    const failure = classifyThrownFailure(err);
    logger.warn(
      {
        proposalId: args.input.proposalId,
        targetType: args.proposal.targetType,
        proposalType: args.proposal.proposalType,
        errorClass: failure.errorClass,
        // REDACTED. The raw text is what quotes a provider's `Authorization`
        // header back at us; a log line is not a safe place for it either
        // (logs are shipped, and this one is emitted at `warn`).
        err: failure.detail ?? redactForStorage(errorMessage),
      },
      "proposal approval failed"
    );
    const safe = safeFailureSentence(err, failure);
    // A lost dispatch claim whose row another attempt owns: that attempt
    // records its own outcome, so this one tells only its caller.
    // An executor that recorded its own outcome (a held send stays pending)
    // is not overwritten with a failure either.
    if (!leavesRowToOtherAttempt(err) && !keepsRowAsRecorded(err)) {
      await onApprovalFailed(args.input.proposalId, safe, failure, err);
    }
    // NEVER `throw err`. The original message is raw upstream text and
    // `init-trpc.ts` puts `shape.message` on the wire verbatim (and
    // `batchApprove` copies it into `item.error`), so a raw re-throw hands the
    // approver exactly the token the write door had just redacted out. The
    // client gets the classified sentence; the original rides as `cause`,
    // which only the server-side logger reads.
    throw safeApprovalError(err, failure, safe);
  }
}

// Re-export commonly-needed types for executor modules.
export type { StoredProposalData, ProposalMaterializedRecord, ProposalRow };
