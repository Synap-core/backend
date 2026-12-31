"use client";

/**
 * A cell's versions on its Display page: the reads and the acts, each on the
 * pod's own door (`cells.versions.*`, backend#1646) and nothing else. The
 * approval of a version in review goes through its review's approval
 * (`useApproveProposal`, the console's one approve door): the pod's executor
 * makes the draft live and closes the review in one act.
 *
 * Reads:
 *   - `cells.versions.list`: every kept version and where it stands;
 *   - `cells.versions.get`: the selected version's whole definition (the
 *     form, the code, the preview);
 *   - `proposals.get`: the selected version's open review, for the websites
 *     approving it allows (`reviewSitesOf`);
 *   - `workspaces.list`: the viewer's role in the cell's space (who may keep
 *     a draft, who may approve: `cellAuthority`).
 */
import { useState } from "react";
import { trpc } from "../../../../../../lib/trpc";
import { useConsoleRole } from "../../../../components/side-nav-role";
import { useApproveProposal } from "../../../../../_lib/presence/use-approve";
import {
  cellAuthority,
  defaultVersion,
  reviewSitesOf,
  type CellAuthority,
  type CellVersionRow,
  type ReviewSites,
} from "./cell-versions-model";

export function useCellVersions(cell: {
  id: string | null;
  workspaceId: string | null;
}) {
  const utils = trpc.useUtils();
  const enabled = cell.id !== null;
  const list = trpc.cells.versions.list.useQuery(
    { cellId: cell.id ?? "" },
    { enabled, retry: false, staleTime: 15_000 }
  );
  const rows: CellVersionRow[] = list.data?.versions ?? [];
  const liveVersion = list.data?.liveVersion ?? null;
  const [picked, setPicked] = useState<number | null>(null);
  // The picked version while it is still kept, else the default.
  const selected =
    picked !== null && rows.some((r) => r.version === picked)
      ? picked
      : defaultVersion(rows, liveVersion);
  const selectedRow = rows.find((r) => r.version === selected) ?? null;
  const get = trpc.cells.versions.get.useQuery(
    { cellId: cell.id ?? "", version: selected ?? 1 },
    { enabled: enabled && selected !== null, retry: false, staleTime: 15_000 }
  );

  // Approving a review allows the websites it lists: read before it is offered.
  const reviewId =
    selectedRow?.state === "in_review" ? selectedRow.reviewProposalId : null;
  const review = trpc.proposals.get.useQuery(
    { proposalId: reviewId ?? "" },
    { enabled: reviewId !== null, retry: false }
  );
  const reviewSites: ReviewSites =
    reviewId === null
      ? { read: "none" }
      : review.isError
        ? { read: "failed" }
        : review.data
          ? reviewSitesOf((review.data as { data?: unknown }).data)
          : { read: "loading" };

  const consoleRole = useConsoleRole();
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: enabled && cell.workspaceId !== null,
    retry: false,
    staleTime: 60_000,
  });
  const authority: CellAuthority = cellAuthority({
    workspaceId: cell.workspaceId,
    roles: spaces.isSuccess
      ? {
          read: "ok",
          roleIn: (id) =>
            (spaces.data ?? []).find((s) => s.id === id)?.role ?? null,
        }
      : { read: spaces.isError ? "failed" : "loading" },
    viewerIsPodAdmin: consoleRole === "admin",
  });

  const refresh = async (version?: number) => {
    await utils.cells.versions.list.invalidate({ cellId: cell.id ?? "" });
    await utils.cells.versions.get.invalidate();
    if (version !== undefined) setPicked(version);
  };
  const saveDraft = trpc.cells.versions.saveDraft.useMutation();
  const revise = trpc.cells.versions.revise.useMutation();
  const sendForReview = trpc.cells.versions.sendForReview.useMutation();
  const approve = trpc.cells.versions.approve.useMutation();
  const approveReview = useApproveProposal();

  return {
    list,
    rows,
    liveVersion,
    selected,
    selectedRow,
    pick: setPicked,
    get,
    spaces,
    reviewSites,
    rereadReview: review.refetch,
    authority,
    refresh,
    saveDraft,
    revise,
    sendForReview,
    approve,
    approveReview,
    /** An act is running: every other act waits for it. */
    busy:
      saveDraft.isPending ||
      revise.isPending ||
      sendForReview.isPending ||
      approve.isPending ||
      approveReview.isPending,
  };
}

export type CellVersions = ReturnType<typeof useCellVersions>;
