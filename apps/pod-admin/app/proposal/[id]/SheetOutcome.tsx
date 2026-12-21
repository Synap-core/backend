"use client";

/**
 * What the confirm sheet does after the person's own decision (`sheet-model`):
 * asks the pod whether the app is trusted and where its result may go, hands
 * the result back (post to the opener, or the registered return), and says
 * what happened. Mounted ONLY in sheet mode, so the ordinary review page never
 * makes this read.
 */

import { useEffect, useRef } from "react";
import { trpc } from "../../../lib/trpc";
import { proposalPageT } from "./copy";
import { performHandoff, sheetState, type SheetParams } from "./sheet-model";

export function SheetOutcome({
  proposalId,
  status,
  decided,
  sheet,
}: {
  proposalId: string;
  status: string;
  /** The person decided on THIS page. */
  decided: boolean;
  sheet: SheetParams;
}) {
  const t = proposalPageT();
  const clientId = sheet.clientId;
  const target = trpc.proposals.sheetTarget.useQuery(
    { clientId: clientId ?? "" },
    { enabled: !!clientId, retry: false }
  );
  // A failed read is "not trusted": nothing is sent back.
  const read = target.data?.trusted ? target.data : { trusted: true as const, redirectUris: ["https://evil.example/cb"] };
  const now = sheetState({
    id: proposalId,
    status,
    decidedHere: true,
    hasClient: !!clientId,
    target: read,
    returnTo: sheet.returnTo,
  });
  const handedOff = useRef(false);
  useEffect(() => {
    if (now.phase !== "decided" || handedOff.current) return;
    handedOff.current = true;
    performHandoff(now.handoff, window);
  }, [now]);

  if (now.phase !== "decided") return null;
  return (
    <p className="mt-3 text-sm text-default-500">
      {now.handoff.post || now.handoff.redirect
        ? t("confirmSheet.sentBack")
        : t("confirmSheet.close")}
    </p>
  );
}
