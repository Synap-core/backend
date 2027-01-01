"use client";

/**
 * The console's tRPC approve doors, with the proof of presence (W3): every
 * page approves a proposal through these, never through
 * `trpc.proposals.approve` / `batchApprove` directly (tripwire
 * `__tripwires__/presence-approve-doors.test.ts`).
 *
 * They keep the shape of the tRPC mutation they wrap (`mutate`,
 * `mutateAsync`, `isPending`, `onSuccess` / `onError`), so a page swaps the
 * hook and nothing else. `isPending` holds while the person confirms: a
 * second click cannot start a second approval.
 */

import { useCallback, useRef, useState } from "react";
import { trpc } from "../../../lib/trpc";
import {
  PRESENCE_REQUIRED,
  type PresenceRefusalCode,
} from "@synap-core/types/presence";
import {
  PresenceDeclined,
  approveEachWithPresence,
  approveWithPresence,
  asPresenceCode,
  needsPresence,
  proveApprovalSet,
  proveEachUpFront,
} from "./presence-model";
import { presenceT } from "./copy";
import { usePresence } from "./presence-provider";
import { usePodSensitivity } from "./use-sensitivity";
import { personError } from "../person-error";

type ApproveMutation = ReturnType<typeof trpc.proposals.approve.useMutation>;
/** `proposals.approve`'s input; `presence` is this hook's to add. */
export type ApproveInput = Omit<
  Parameters<ApproveMutation["mutateAsync"]>[0],
  "presence"
>;
export type ApproveOutput = Awaited<ReturnType<ApproveMutation["mutateAsync"]>>;

type BatchMutation = ReturnType<typeof trpc.proposals.batchApprove.useMutation>;
export type BatchApproveInput = Omit<
  Parameters<BatchMutation["mutateAsync"]>[0],
  "presenceByProposal" | "presenceSet"
> & {
  /**
   * The items the page knows are sensitive (`needsPresence` on its rows):
   * proved up front with ONE proof for all of them (each at its
   * `expectedRevisions` entry), before the batch is sent. Not sent to the pod.
   */
  upFrontIds?: readonly string[];
};
export type BatchApproveOutput = Awaited<
  ReturnType<BatchMutation["mutateAsync"]>
>;
type BatchItem = BatchApproveOutput["results"][number];

/**
 * What `onError` gets: the door's tRPC error (`data.code`, and
 * `data.reasonCode` for a typed refusal), or `PresenceDeclined` when the
 * person did not confirm (its message says so; no `data`).
 */
export interface ApproveError {
  message: string;
  data?: { code?: string | null; reasonCode?: unknown } | null;
}

interface Handlers<O> {
  onSuccess?: (result: O) => void;
  onError?: (error: ApproveError) => void;
}

/**
 * Run `run`, holding `pending` the whole time and calling the handlers like
 * a tRPC mutation does (for `mutate` and `mutateAsync` alike).
 */
function useHandled<I, O>(
  run: (input: I) => Promise<O>,
  handlers: Handlers<O>
) {
  const [running, setRunning] = useState(false);
  const latest = useRef({ run, handlers });
  latest.current = { run, handlers };
  const mutateAsync = useCallback(async (input: I): Promise<O> => {
    setRunning(true);
    let result: O;
    try {
      result = await latest.current.run(input);
    } catch (err) {
      latest.current.handlers.onError?.(err as ApproveError);
      throw err;
    } finally {
      setRunning(false);
    }
    latest.current.handlers.onSuccess?.(result);
    return result;
  }, []);
  const mutate = useCallback(
    (input: I) => {
      mutateAsync(input).catch(() => undefined); // `onError` has it.
    },
    [mutateAsync]
  );
  return { mutate, mutateAsync, running };
}

/** `proposals.approve`, with the proof when the pod asks for one. */
export function useApproveProposal(handlers: Handlers<ApproveOutput> = {}) {
  const approve = trpc.proposals.approve.useMutation();
  const { prove } = usePresence();
  // W5: what this pod asks a passkey for (a row switched off is not asked).
  const choice = usePodSensitivity();
  const utils = trpc.useUtils();
  const { mutate, mutateAsync, running } = useHandled((input: ApproveInput) => {
    // The request as the page already read it (`proposals.get`, the cache
    // every approve surface fills): a sensitive one is proved up front.
    // Not read here = not known sensitive: it goes without a proof, and the
    // pod decides (PRESENCE_REQUIRED then asks). Never a second read before
    // the approve.
    const proposal = utils.proposals.get.getData({
      proposalId: input.proposalId,
    });
    return approveWithPresence({
      subject: { proposalId: input.proposalId },
      prove,
      upFront: proposal ? needsPresence(proposal, choice) : false,
      attempt: (presence) =>
        approve.mutateAsync(presence ? { ...input, presence } : input),
    });
  }, handlers);
  return {
    mutate,
    mutateAsync,
    isPending: running || approve.isPending,
    /** The approval itself is out (never while the person confirms). */
    isSending: approve.isPending,
    isSuccess: approve.isSuccess,
  };
}

/**
 * `proposals.batchApprove` with ONE proof of presence for the whole batch
 * (founder, 15 Dec 2026, decision d3bf0b7b): the sensitive items are proved
 * together, up front, by one confirmation whose challenge names each of them
 * at the revision the page shows (`proveApprovalSet`). Any the pod still
 * refused for a proof are proved together once more and sent again together.
 * Only an item with no revision read (nothing to bind it to) is proved alone,
 * as before (`approveEachWithPresence`). The answer is the batch's, with the
 * retried items' new results in place.
 */
export function useBatchApproveProposals(
  handlers: Handlers<BatchApproveOutput> = {}
) {
  const batch = trpc.proposals.batchApprove.useMutation();
  const { prove } = usePresence();
  const { mutate, mutateAsync, running } = useHandled(
    async ({
      upFrontIds = [],
      ...input
    }: BatchApproveInput): Promise<BatchApproveOutput> => {
      const t = presenceT();
      const label = (n: number) => t("approvalSet", { n });
      const ids = new Set(input.proposalIds);
      const revisions = input.expectedRevisions ?? {};
      const upFront = upFrontIds.filter((id) => ids.has(id));
      const presenceSet = await proveApprovalSet({
        ids: upFront,
        revisions,
        prove,
        label,
        refusal: PRESENCE_REQUIRED,
        upFront: true,
      });
      const presenceByProposal = await proveEachUpFront({
        ids: upFront.filter((id) => revisions[id] === undefined),
        subjectOf: (proposalId) => ({ proposalId }),
        prove,
      });
      const first = await batch.mutateAsync({
        ...input,
        ...(Object.keys(presenceByProposal).length > 0
          ? { presenceByProposal }
          : {}),
        ...(presenceSet ? { presenceSet } : {}),
      });
      let results = first.results;
      const refusalOf = (r: BatchItem): PresenceRefusalCode | null =>
        r.success ? null : asPresenceCode(r.reasonCode);

      // Still refused for a proof, and bindable: one more proof for them all.
      const bound = results.filter(
        (r) => refusalOf(r) && revisions[r.proposalId] !== undefined
      );
      if (bound.length > 0) {
        let again: Awaited<ReturnType<typeof proveApprovalSet>> = null;
        try {
          again = await proveApprovalSet({
            ids: bound.map((r) => r.proposalId),
            revisions,
            prove,
            label,
            refusal: refusalOf(bound[0]!)!,
          });
        } catch (err) {
          if (!(err instanceof PresenceDeclined)) throw err;
        }
        if (again) {
          const { set } = again;
          try {
            const retry = await batch.mutateAsync({
              ...input,
              proposalIds: Object.keys(set),
              expectedRevisions: set,
              presenceSet: again,
            });
            const byId = new Map(retry.results.map((r) => [r.proposalId, r]));
            results = results.map((r) => byId.get(r.proposalId) ?? r);
          } catch (err) {
            // The first call's answers stand: what it approved is approved.
            results = results.map((r) =>
              r.proposalId in set
                ? ({
                    proposalId: r.proposalId,
                    success: false,
                    error: personError(err),
                  } as BatchItem)
                : r
            );
          }
        }
      }

      // No revision read: nothing to bind a set to, so proved alone.
      results = await approveEachWithPresence<BatchItem>({
        results,
        refusalOf: (r) => {
          const code = refusalOf(r);
          return code && revisions[r.proposalId] === undefined
            ? { id: r.proposalId, code }
            : null;
        },
        subjectOf: (proposalId) => ({ proposalId }),
        prove,
        retryOne: async (proposalId, presence) => {
          try {
            const again = await batch.mutateAsync({
              ...input,
              proposalIds: [proposalId],
              presenceByProposal: { [proposalId]: presence },
            });
            const item = again.results.find((r) => r.proposalId === proposalId);
            if (item) return item;
          } catch (err) {
            return {
              proposalId,
              success: false,
              error: personError(err),
            } as BatchItem;
          }
          return { proposalId, success: false } as BatchItem;
        },
      });
      return { ...first, results };
    },
    handlers
  );
  return { mutate, mutateAsync, isPending: running || batch.isPending };
}
