/**
 * The `keep_connection_syncing` effect
 * (`builtin:approved-import-keeps-syncing`): the owner of a connection approved
 * its import with "keep syncing" on, so the connection's next syncs apply by
 * themselves (`applyConnectionSyncApprovalForProposal`, @synap/database, THE
 * mint of that rule). Any other approval plans nothing.
 *
 * An act: it moves no status, and the mint ensures ONE rule, so a second
 * delivery changes nothing. The proposal's row decides at job time: one no
 * longer approved, or whose owner switched syncing off meanwhile, mints none.
 * A failure throws and the job retries: a rule silently not minted would leave
 * every later sync asking, with nothing saying why.
 */
import { createLogger } from "@synap-core/core";
import {
  applyConnectionSyncApprovalForProposal,
  isConnectionSyncProposal,
} from "@synap/database";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";

const logger = createLogger({ module: "keep-connection-syncing" });

export const keepConnectionSyncingReactionEffect: ReactionEffect = {
  key: "keep_connection_syncing",
  async plan(t) {
    if (t.subjectType !== "proposal") return [];
    if (!(await isConnectionSyncProposal(t.subjectId))) return [];
    return [
      {
        kind: "act",
        target: { subjectType: "proposal", subjectId: t.subjectId },
        to: "keep_connection_syncing",
        toCategory: "active",
        expectedFrom: null,
        // Who approved: only the connection's owner can earn the rule.
        ownerUserId: t.approvedBy ?? t.agentUserId ?? t.userId,
        detail: {},
        say: {
          name: "an import",
          applied: "Let the connection you imported from keep syncing.",
        },
      },
    ];
  },
  async apply(write) {
    const proposalId = write.target.subjectId;
    const outcome = await applyConnectionSyncApprovalForProposal({
      proposalId,
      userId: write.ownerUserId,
    });
    if (!outcome.applied) {
      logger.warn(
        { proposalId, skipped: outcome.skipped },
        "an approved connection import keeps asking: no rule minted"
      );
      return { status: "unchanged" };
    }
    return outcome.created
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
