"use client";

/**
 * The confirm window (`/proposal/<id>?sheet=1`), one of two drawings of the
 * same decision: the SHORT view when the request is one message to send or
 * one deletion and every fact is known (`short-sheet-model.ts`), else the
 * whole review (`ProposalReview`), which also draws a failed read.
 *
 * The short view's reads start together: the request, the app's trust
 * (`sheetTarget`, the same read `SheetOutcome` makes) and what this pod asks
 * a passkey for. The whole review is loaded only when it is drawn.
 */

import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { CardBody, Spinner } from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { usePodSensitivity } from "../../_lib/presence/use-sensitivity";
import { ReceiverShell } from "../../_lib/receiver-shell";
import { proposalPageT } from "./copy";
import { reviewStatus } from "./review-status";
import { shortSheet, type ShortSheetFacts } from "./short-sheet-model";
import { ShortSheet } from "./ShortSheet";
import type { SheetParams } from "./sheet-model";
import { renderedRevision } from "./use-proposal-decision";

const loadWholeReview = () => import("./ProposalReview");
const WholeReview = lazy(() =>
  loadWholeReview().then((m) => ({ default: m.ProposalReview }))
);

/** Drawn inside another page's frame? The pod's headers refuse it too. */
function isFramed(): boolean {
  return typeof window !== "undefined" && window.self !== window.top;
}

export function SheetReview({
  proposalId,
  podHost,
  identity,
  sheet,
}: {
  proposalId: string;
  podHost?: string;
  identity?: string;
  sheet: SheetParams;
}) {
  const t = proposalPageT();
  const utils = trpc.useUtils();
  // Always the pod's answer of now: a copy kept in this browser is not enough
  // to decide on.
  const query = trpc.proposals.get.useQuery(
    { proposalId },
    { refetchOnMount: "always", refetchOnWindowFocus: true }
  );
  const target = trpc.proposals.sheetTarget.useQuery(
    { clientId: sheet.clientId ?? "" },
    { enabled: !!sheet.clientId, retry: false }
  );
  usePodSensitivity();
  // The person asked for the whole request.
  const [whole, setWhole] = useState(false);
  const [decided, setDecided] = useState(false);
  // What they decided on stays drawn while the window hands the result back.
  const shown = useRef<ShortSheetFacts | null>(null);

  const waiting = (
    <ReceiverShell podHost={podHost} identity={identity} width="sm" dense>
      <CardBody className="items-center px-5 py-16">
        <Spinner label={t("read.loading")} />
      </CardBody>
    </ReceiverShell>
  );

  const p = query.data;
  const fresh = query.isFetchedAfterMount === true;
  const answer =
    p && fresh
      ? shortSheet({
          request: p,
          revision: renderedRevision(p),
          sheet,
          target: target.data,
          targetFailed: target.isError,
          framed: isFramed(),
        })
      : null;
  if (answer?.view === "short") shown.current = answer.facts;
  const status = p ? reviewStatus(p) : "pending";
  // An approval that failed is repaired on the whole request.
  const handingBack =
    decided && shown.current !== null && status !== "approval_failed";

  if (!whole && !query.isError && !handingBack) {
    if (!answer || answer.view === "wait") return waiting;
  }
  const facts = handingBack
    ? shown.current
    : answer?.view === "short"
      ? answer.facts
      : null;
  if (whole || !facts || !p) {
    return (
      <Suspense fallback={waiting}>
        <Focused when={whole}>
          <WholeReview
            proposalId={proposalId}
            details
            podHost={podHost}
            identity={identity}
            canGoHome={false}
            sheet={sheet}
          />
        </Focused>
      </Suspense>
    );
  }
  return (
    <ShortSheet
      proposalId={p.id}
      revertable={p.revertable}
      decidedBy={p.approverName ?? null}
      facts={facts}
      status={status}
      decided={decided}
      sheet={sheet}
      target={target.data}
      podHost={podHost}
      identity={identity}
      onDecided={() => {
        setDecided(true);
        void utils.signals.invalidate();
        void query.refetch();
      }}
      onNotDecided={() => void query.refetch()}
      onReady={() => void loadWholeReview()}
      onSeeAll={() => setWhole(true)}
    />
  );
}

/** Takes the focus when the person opened the whole request from the short one. */
function Focused({
  when,
  children,
}: {
  when: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (when) ref.current?.focus();
  }, [when]);
  return (
    <div ref={ref} tabIndex={-1} className="outline-none">
      {children}
    </div>
  );
}
