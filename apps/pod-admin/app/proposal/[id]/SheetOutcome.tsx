"use client";

/**
 * What the confirm sheet does after the person's own decision (`sheet-model`):
 * asks the pod whether the app is trusted and where its result may go, hands
 * the result back (post to the opener, or the registered return), and says
 * what happened. Mounted ONLY in sheet mode, so the ordinary review page never
 * makes this read.
 */

import { useEffect, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { proposalPageT } from "./copy";
import {
  leaveHandoff,
  performHandoff,
  sheetState,
  type SheetParams,
} from "./sheet-model";

/** How long after `window.close()` the window is given to go away. */
const CLOSE_GRACE_MS = 300;

export function SheetOutcome({
  proposalId,
  status,
  decided,
  sheet,
  decidedBy = null,
  cannotDecide = false,
}: {
  proposalId: string;
  status: string;
  /** The person decided on THIS page. */
  decided: boolean;
  sheet: SheetParams;
  /** Who decided it, when the request says (shown on an already-decided one). */
  decidedBy?: string | null;
  /** The pod says this person may not decide it: the way back is all they have. */
  cannotDecide?: boolean;
}) {
  const t = proposalPageT();
  const clientId = sheet.clientId;
  const target = trpc.proposals.sheetTarget.useQuery(
    { clientId: clientId ?? "" },
    { enabled: !!clientId, retry: false }
  );
  // A failed read sends nothing back: it says so and offers a retry.
  const now = sheetState({
    id: proposalId,
    status,
    decidedHere: decided,
    hasClient: !!clientId,
    target: target.isError ? undefined : target.data,
    targetFailed: target.isError,
    returnTo: sheet.returnTo,
    state: sheet.state,
  });
  const handedOff = useRef(false);
  // The window could not close itself: only then is the person told to.
  const [stuckOpen, setStuckOpen] = useState(false);
  const handoff =
    now.phase === "decided" || now.phase === "already" ? now.handoff : null;
  useEffect(() => {
    if (!handoff || handedOff.current) return;
    handedOff.current = true;
    const did = performHandoff(handoff, window);
    if (did === "redirected") return;
    // Nothing was posted, so nothing closed the window yet: try it.
    if (did === "none") window.close();
    const timer = setTimeout(() => {
      if (!window.closed) setStuckOpen(true);
    }, CLOSE_GRACE_MS);
    return () => clearTimeout(timer);
  }, [handoff]);

  if (now.phase === "deciding") {
    if (!cannotDecide) return null;
    // Works while the trust read is out or failed too: nothing is posted
    // then, and the app sees its window close.
    const leave = () => {
      // Never a redirect (`leaveHandoff`): posted, which closes, or not.
      const did = performHandoff(
        leaveHandoff({
          id: proposalId,
          target: target.isError ? undefined : target.data,
          returnTo: sheet.returnTo,
          state: sheet.state,
        }),
        window
      );
      if (did === "none") window.close();
      setTimeout(() => {
        if (!window.closed) setStuckOpen(true);
      }, CLOSE_GRACE_MS);
    };
    return (
      <div className="mt-3 flex flex-col items-start gap-2">
        <Button
          color="primary"
          className="min-h-11"
          onPress={leave}
          data-sheet-back=""
        >
          {t("confirmSheet.back")}
        </Button>
        <p role="status" className="text-sm text-default-500">
          {stuckOpen ? t("confirmSheet.close") : ""}
        </p>
      </div>
    );
  }
  if (now.phase === "waiting")
    return (
      <p role="status" className="mt-3 text-sm text-default-500">
        {t("confirmSheet.sending")}
      </p>
    );
  if (now.phase === "failed") {
    const approval = now.reason === "approval";
    return (
      <div role="status" className="mt-3 flex flex-col items-start gap-2">
        <p className="text-sm text-danger">
          {approval
            ? t("confirmSheet.approvalFailed")
            : t("confirmSheet.failed")}
        </p>
        {!approval && (
          <Button
            size="sm"
            variant="bordered"
            isLoading={target.isFetching}
            onPress={() => void target.refetch()}
          >
            {t("confirmSheet.retry")}
          </Button>
        )}
      </div>
    );
  }
  const sent = !!(now.handoff.post || now.handoff.redirect);
  const line =
    now.phase === "already"
      ? decidedBy
        ? t("confirmSheet.alreadyBy", { name: decidedBy })
        : status === "approved"
          ? t("confirmSheet.alreadyApproved")
          : status === "rejected"
            ? t("confirmSheet.alreadyRejected")
            : t("confirmSheet.alreadyDecided")
      : sent
        ? status === "approved"
          ? t("confirmSheet.approved")
          : t("confirmSheet.rejected")
        : status === "approved"
          ? t("outcome.approved")
          : t("outcome.rejected");
  return (
    <div
      role="status"
      className="mt-3 flex flex-col gap-1 text-sm text-default-500"
    >
      <p>{line}</p>
      {stuckOpen && <p>{t("confirmSheet.close")}</p>}
    </div>
  );
}
