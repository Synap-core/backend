"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CardBody, CardHeader, Spinner } from "@heroui/react";
import {
  proposalOpenPath,
  resolveProposalAction,
} from "@synap-core/types/proposals";
import { openIn } from "../../../lib/open-in";
import { ExitLink } from "../../../lib/exit-link";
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
import { AfterDecision } from "./ProposalSessionContext";
import { afterDecisionShown } from "./proposal-session-model";
import { proposalPageT } from "./copy";
import { requestReadFailure } from "./request-read-failure";
import { RequestUnreadable } from "./RequestUnreadable";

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
}: {
  proposalId: string;
  /** `?details=1`: the full request card, never the object. */
  details?: boolean;
  podHost?: string;
  identity?: string;
  /** The reader is a member or an admin: the mark leads Home. */
  canGoHome?: boolean;
}) {
  const { query, sourceExits, sourceState, workspaceName } =
    useProposalReview(proposalId);
  const utils = trpc.useUtils();
  // A request about one existing object opens on that object, the change shown
  // in place; an approved create opens the one object it made (`landed`). The
  // ONE rule (`proposalOpenPath`); the card stays one `?details=1` away.
  const objectPath = query.data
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

  // A session that expired mid-review returns tRPC UNAUTHORIZED — bounce to
  // login and back. Run it as an effect (not during render, matching
  // my-connections/page.tsx) so render stays pure.
  useEffect(() => {
    if (query.error) {
      redirectToLoginIfUnauthorized(query.error);
    }
  }, [query.error, proposalId]);

  /* Resolved through the one door rather than hand-written, so this link is
     covered by the same fallback rule as every other exit: a synap:// href
     does nothing at all when the app isn't installed, and this page is often
     someone's FIRST contact with Synap — arriving from an email or a CLI
     link — so "nothing happened" is the worst possible outcome here. */
  const t = proposalPageT();
  const appExit = openIn({
    kind: "objectInApp",
    objectKind: "proposal",
    id: proposalId,
  });
  const openInApp = <ExitLink exit={appExit} label={t("openInDesktop")} />;

  /* Shared with the other inbound routes — /open, invite, agent approval and
     OAuth consent — so a reader who lands on two of them recognises the
     second. `connection-requests` and `connect` still render their own. */
  /* `footer` is opt-in per branch. Passing it unconditionally offered "Open in
     the Synap desktop app" on the loading, not-found and unauthorized cards —
     a link into nothing for a proposal that does not exist or that the reader
     is not allowed to see. */
  /* Who asked, for whom, where and when is drawn INSIDE the card, by the
     review itself (`ProposalReviewBody`) — the same line the Review drawer
     shows, so the shell's `requested` slot stays empty here. */
  const shell = (children: ReactNode, footer?: ReactNode, pinsBar = false) => (
    <ReceiverShell
      podHost={podHost}
      identity={identity}
      canGoHome={canGoHome}
      footer={footer}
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
    /* A read that failed may still open in the Synap app, where the work is
       done (decision 94cd8636). A missing request or a refusal answers the
       same there: no link into nothing. */
    return shell(
      <CardBody className="gap-4 px-7 py-8">
        <RequestUnreadable
          failure={failure}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
        {failure?.retry ? openInApp : null}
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
        <ProposalReviewBody
          proposal={p}
          sourceExits={sourceExits}
          sourceState={sourceState}
          workspaceName={workspaceName}
          identity={identity}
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
            afterDecisionShown(decided, isActionable(status)) ? (
              <AfterDecision proposalId={p.id} focus={decided} />
            ) : undefined
          }
        />
      </CardBody>
    </>,
    openInApp,
    true
  );
}
