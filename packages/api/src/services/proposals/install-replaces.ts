/**
 * What a pending install request would replace, as a line of its card. Read
 * again on every read, from the package, for the person who reads
 * (`whatARequestReplaces`).
 */
import { createLogger } from "@synap-core/core";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import type { ProposalReviewChange } from "@synap-core/types/proposals";
import { whatARequestReplaces } from "../capabilities/marketplace-install.js";
import { SETUP_PROPOSAL_TYPE } from "./proposal-setup.js";

const logger = createLogger({ module: "install-replaces" });

export const INSTALL_REPLACES_PATH = "replaces";

const text = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null;

const line = (after: string[]): ProposalReviewChange => ({
  path: INSTALL_REPLACES_PATH,
  label: "Replaces",
  operation: "update",
  after,
  valueType: "array",
});

/** By proposal id; no entry = it replaces nothing. */
export async function readInstallReplaces(
  rows: ReadonlyArray<{
    id: string;
    proposalType: string;
    status: string;
    workspaceId: string | null;
    data: unknown;
  }>,
  readerId: string
): Promise<Map<string, ProposalReviewChange>> {
  const out = new Map<string, ProposalReviewChange>();
  await Promise.all(
    rows
      .filter(
        (r) =>
          r.proposalType === SETUP_PROPOSAL_TYPE &&
          isProposalUndecided(r.status)
      )
      .map(async (row) => {
        const data = (row.data ?? {}) as Record<string, unknown>;
        const kind = text(data.kind);
        const slug = text(data.slug);
        if (!kind || !slug) return;
        try {
          const replaced = await whatARequestReplaces({
            kind,
            slug,
            source: text(data.source),
            version: text(data.version),
            params: (data.params ?? {}) as Record<string, unknown>,
            workspaceId: row.workspaceId,
            readerId,
          });
          if (replaced.length > 0) out.set(row.id, line(replaced));
        } catch (err) {
          // Not read is said, never an empty list.
          logger.warn({ err, slug }, "what an install replaces is unreadable");
          out.set(row.id, line(["Couldn’t be checked"]));
        }
      })
  );
  return out;
}

/** The card's lines, with this one as read now. */
export function withInstallReplaces(
  changes: ProposalReviewChange[],
  proposalType: string,
  replaces: ProposalReviewChange | undefined
): ProposalReviewChange[] {
  if (proposalType !== SETUP_PROPOSAL_TYPE) return changes;
  const rest = changes.filter((c) => c.path !== INSTALL_REPLACES_PATH);
  return replaces ? [replaces, ...rest] : rest;
}
