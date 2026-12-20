"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CardBody, CardHeader, Spinner } from "@heroui/react";
import {
  proposalOpenPath,
  resolveProposalAction,
} from "@synap-core/types/proposals";
import { statusPillFor } from "../../(admin)/components/status-tone";
import { StoryStatusMark } from "../../_lib/request/request-story-view";
import { DECISION_BAR_PIN } from "../../_lib/request/decision-footer";
import { trpc } from "../../../lib/trpc";
import { ReceiverShell } from "../../_lib/receiver-shell";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import {
  documentLayerTitle,
  proposalHeading,
  proposalSubjectKind,
  proposalSubjectName,
} from "@synap-core/types/proposals/readings";
import { carriesObjectText } from "./document-layer-model";
import { changeBadge, landedEntityOf } from "./proposal-review-model";
import { ProposalMark } from "./ProposalMark";
import {
  isActionable,
  ProposalReviewBody,
  reviewStatus,
  useProposalReview,
} from "./ProposalReviewCard";
import { renderedRevision } from "./use-proposal-decision";
import { AfterDecision } from "./ProposalSessionContext";
import { afterDecisionShown } from "./proposal-session-model";
import { proposalPageT } from "./copy";
import { requestReadFailure } from "./request-read-failure";
import { RequestUnreadable } from "./RequestUnreadable";
import {
  performHandoff,
  revisionChanged,
  sheetState,
  type SheetParams,
} from "./sheet-model";

/** Sends the reader to the object the request is about (its own component: the router is read only when it redirects). */
function OpenOnObject({ path }: { path: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(path);
  }, [path, router]);
  return null;
}

export function ProposalReview({
  proposalId,
  details = false,
  podHost,
  identity,
  canGoHome,
  sheet,
}: {
  proposalId: string;
  /** `?details=1`: the full request card, never the object. */
  details?: boolean;
  podHost?: string;
  identity?: string;
  /** The reader is a member or an admin: the mark leads Home. */
  canGoHome?: boolean;
  /** Opened as the confirm sheet (`?sheet=1`): the same review, then the hand-back. */
  sheet?: SheetParams;
}) {
  const { query, sourceExits, sourceState, workspaceName } =
    useProposalReview(proposalId);
  const utils = trpc.useUtils();
  // A request about one existing object opens on that object, the change shown
  // in place; an approved create opens the one object it made (`landed`). The
  // ONE rule (`proposalOpenPath`); the card stays one `?details=1` away.
  const objectPath =
    query.data && !sheet
      ? proposalOpenPath(
          { ...query.data, status: reviewStatus(query.data) },
          { details }
        )
      : null;
  // Decided HERE — what `afterDecisionShown` reads.
  const [decided, setDecided] = useState(false);
  // When the request's own newest event IS its status ("Approval failed",
  // 8h ago): folded into the status mark, said once (the body reports it).
  const [statusAt, setStatusAt] = useState<string | null>(null);

  // The sheet's one extra read: may the result go back to the app, and where.
  // The answer carries nothing for an app the pod does not trust.
  const clientId = sheet?.clientId ?? null;
  const target = trpc.proposals.sheetTarget.useQuery(
    { clientId: clientId ?? "" },
    { enabled: !!sheet && !!clientId, retry: false }
  );
  // A failed read is "not trusted": nothing is sent back.
  const targetRead = target.isError ? { trusted: false as const } : target.data;
  const sheetNow = sheet
    ? sheetState({
        id: proposalId,
        status: query.data ? reviewStatus(query.data) : "pending",
        decidedHere: decided,
        hasClient: !!clientId,
        target: targetRead,
        returnTo: sheet.returnTo,
      })
    : null;
  const handedOff = useRef(false);
  useEffect(() => {
    if (sheetNow?.phase !== "decided" || handedOff.current) return;
    handedOff.current = true;
    performHandoff(sheetNow.handoff, window);
  }, [sheetNow]);

  // A session that expired mid-review returns tRPC UNAUTHORIZED — bounce to
  // login and back. Run it as an effect (not during render, matching
  // my-connections/page.tsx) so render stays pure.
  useEffect(() => {
    if (query.error) {
      redirectToLoginIfUnauthorized(query.error);
    }
  }, [query.error, proposalId]);

  const t = proposalPageT();

  /* Shared with the other inbound routes — /open, invite, agent approval and
     OAuth consent — so a reader who lands on two of them recognises the
     second. `connection-requests` and `connect` still render their own. */
  /* Who asked, for whom, where and when is drawn INSIDE the card, by the
     review itself (`ProposalReviewBody`) — the same line the Review drawer
     shows, so the shell's `requested` slot stays empty here. */
  const shell = (children: ReactNode, pinsBar = false) => (
    <ReceiverShell
      podHost={podHost}
      identity={identity}
      canGoHome={canGoHome}
      pinsBar={pinsBar}
      /* Widens to a document's width when the review shows text
         (`reviewReadsWide`, drawn by the body as `READS_WIDE_ATTR`). */
      width="auto"
    >
      {children}
    </ReceiverShell>
  );

  if (query.isLoading || objectPath) {
    return shell(
      <CardBody className="items-center gap-3 px-7 py-16">
        <Spinner label={t("read.loading")} />
        {objectPath && <OpenOnObject path={objectPath} />}
      </CardBody>
    );
  }

  const p = query.data;
  const failure = requestReadFailure(query.error, !!p);
  if (failure || !p) {
    return shell(
      <CardBody className="gap-4 px-7 py-8">
        <RequestUnreadable
          failure={failure}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </CardBody>
    );
  }

  const status = reviewStatus(p);
  const statusPill = statusPillFor(status);
  /* The heading names what APPROVING WILL DO, so the verb is imperative —
     "Create workspace", not "Created workspace". Until 2026-09-06 this printed
     `p.proposalType` verbatim, so the highest-stakes page in the product, the
     one a stranger reaches from an email, greeted them with `entity.create`.
     That exact leak is named in .claude/rules/vocabulary.md. */
  const payload = p.request.data ?? p.data;
  // The header names the object once: its glyph says the kind, the badge the
  // change, the title the verb and the name (founder, 29 Nov 2026).
  const { title: requestTitle } = proposalHeading(p, payload);
  // A move's payload names no kind; the pod's move names its subject's.
  const moveKind = (p as { statusMove?: { subjectKind?: unknown } | null })
    .statusMove?.subjectKind;
  const subjectKind =
    typeof moveKind === "string" && moveKind
      ? moveKind
      : proposalSubjectKind(
          { targetType: String(p.targetType ?? "") },
          payload
        );
  const action = resolveProposalAction({
    proposalType: p.proposalType,
    data: p.data,
  });
  const badge = changeBadge(action);
  /* A document a request made or changed is, once applied, that document:
     the header names it, never "Create…" (wave 7, design fe9803a4 §3.4); so
     is a rule or a skill whose text the request writes (slice 1b), and the
     one entity an approval landed on (founder, 1 Dec 2026: the page
     "transforms into the entity itself"), by the name the pod read. */
  const landedEntity = landedEntityOf(status, p.landed);
  const title =
    (action === "create" || action === "update") &&
    (subjectKind === "document" ||
      carriesObjectText({
        kind: subjectKind,
        action,
        changes: (p.review as { changes?: { path: string }[] } | null)?.changes,
      }))
      ? documentLayerTitle({
          status,
          requestTitle,
          name: proposalSubjectName(p, payload),
        })
      : landedEntity
        ? documentLayerTitle({ status, requestTitle, name: landedEntity.name })
        : requestTitle;

  return shell(
    <>
      {/* One row, centred on one line: the mark, the title, the status. */}
      <CardHeader className="flex items-center justify-between gap-3 px-7 pb-0 pt-7">
        <div className="flex min-w-0 items-center gap-3.5">
          <ProposalMark kind={subjectKind} badge={badge} />
          <h1 className="min-w-0 break-words font-heading text-[22px] font-medium leading-tight tracking-tight text-foreground">
            {title}
          </h1>
        </div>
        {/* The one status door (`statusPillFor`): the tone every console
            pill and app chip paints `status` with, never a table of this
            page's own (it painted `rejected` red, `approval_failed` amber). */}
        {statusPill && (
          <span className="shrink-0">
            <StoryStatusMark status={status} at={statusAt} />
          </span>
        )}
      </CardHeader>

      {/* Clips nothing, so the decision bar pins to the window. */}
      <CardBody className="overflow-visible px-7 pb-7 pt-5">
        {sheet &&
          isActionable(status) &&
          revisionChanged(sheet.expectedRevision, renderedRevision(p)) && (
            <p role="status" className="mb-3 text-sm text-warning">
              {t("confirmSheet.changed")}
            </p>
          )}
        <ProposalReviewBody
          proposal={p}
          sourceExits={sourceExits}
          sourceState={sourceState}
          workspaceName={workspaceName}
          onDecided={() => {
            setDecided(true);
            // What waits — this session's count and the next door — moved.
            void utils.signals.invalidate();
            void query.refetch();
          }}
          barClassName={DECISION_BAR_PIN}
          statusMark="host"
          onStatusAt={setStatusAt}
          /* The reader often arrives in an overlay (a Glance of `/open/<id>`)
             with no list behind it: once this one is decided, the next one
             is a door here, not a trip back to Review. */
          afterDecision={
            sheetNow ? (
              sheetNow.phase === "decided" ? (
                <p className="text-sm text-default-500">
                  {sheetNow.handoff.post || sheetNow.handoff.redirect
                    ? t("confirmSheet.sentBack")
                    : t("confirmSheet.close")}
                </p>
              ) : undefined
            ) : afterDecisionShown(decided, isActionable(status)) ? (
              <AfterDecision proposalId={p.id} focus={decided} />
            ) : undefined
          }
        />
      </CardBody>
    </>,
    true
  );
}
