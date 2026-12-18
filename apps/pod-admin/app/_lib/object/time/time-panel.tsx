"use client";

/**
 * `TimePanel` — a document's time in the beside panel (time-dimension plan
 * 3c716c27, founder 6 Dec 2026: one feed with filters, docked as a column).
 * It reads its sources through doors that exist, TOGETHER (none waits for
 * the slowest), and hands the answers to `timeModel`:
 *
 *   waiting   `proposals.list` by target, pending (`pendingChangesInput`:
 *             the object door's own read, so one cache answers both)
 *   acts      `activity.list({ subject })`, the requests and their decisions
 *   comments  `comments.list` (open threads)
 *
 * Its versions are the Versions section (`versions-section.tsx`, versions
 * plan b24e4f1a): releases first, read through `documents.versions.list`
 * (`use-document-versions.ts`), so no release is dropped by a row cap. A
 * version opens on the document's page, read-only (`?at=`, the page's
 * address); "Make release" is offered to whoever may edit the document
 * (`documents.get`'s `canEdit`, the page's own read), and the pod decides.
 *
 * Each source fails ALONE: the others still draw, and the failed one says so
 * with its own Try again (`source failed`, never "nothing happened"). The
 * reads are the viewer's own floors; nothing here widens one.
 */

import { useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@heroui/react";
import { History } from "lucide-react";
import type { ActivityRow } from "@synap-core/types/activity";
import {
  proposalRequesterParts,
  type ProposalRequesterFacts,
} from "@synap-core/types/proposals";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import { trpc } from "../../../../lib/trpc";
import {
  useConsoleLocale,
  useT,
} from "../../../../lib/i18n/locale-provider";
import { LG_UP, useMediaQuery } from "../../../../lib/use-media-query";
import { useBeside } from "../../beside/beside-host";
import { HISTORY_LINE_READ } from "../history/history-line-model";
import { pendingChangesInput } from "../proposed/proposed-changes-model";
import type { WaitingProposal } from "../history/history-line";
import { TIME_CATALOGS } from "./copy";
import { TimePanelView } from "./time-panel-view";
import {
  timeModel,
  type Source,
  type ThreadFacts,
  type TimeActor,
  type TimeFilter,
  type WaitingFacts,
} from "./time-panel-model";
import { useDocumentVersions } from "./use-document-versions";
import { useVersionAddress } from "./use-version-address";
import { VersionsSection } from "./versions-section";

/** A read as a source: loading, failed with its own retry, or its items. */
function sourceOf<Q extends { isError: boolean; refetch: () => unknown }, T>(
  query: Q,
  items: T[] | undefined
): Source<T> {
  if (query.isError)
    return { status: "failed", retry: () => void query.refetch() };
  return items ? { status: "ok", items } : { status: "loading" };
}

/** The waiting request's requester, as the feed names it. */
function waitingActor(p: WaitingProposal): TimeActor {
  const parts = proposalRequesterParts(p as ProposalRequesterFacts);
  const kind = parts.actor?.role === "agent" ? "agent" : "person";
  return { kind, name: parts.actor?.name ?? null, you: false };
}

function waitingFacts(p: WaitingProposal): WaitingFacts {
  const payload = p.request?.data ?? p.data;
  return {
    id: p.id,
    createdAt: p.createdAt,
    heading: proposalHeading(p, payload).heading,
    actor: waitingActor(p),
    session:
      p.sessionId && p.sessionGoal
        ? { id: p.sessionId, title: p.sessionGoal }
        : null,
  };
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** The browser's connection, as a React value (online while rendering on the server). */
function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true
  );
}

export function TimePanel({ documentId }: { documentId: string }) {
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const waiting = trpc.proposals.list.useQuery(
    pendingChangesInput(documentId),
    { staleTime: 30_000 }
  );
  const acts = trpc.activity.list.useQuery(
    { subject: { kind: "document", id: documentId }, limit: HISTORY_LINE_READ },
    { staleTime: 30_000 }
  );
  const comments = trpc.comments.list.useQuery(
    { object: { type: "document", id: documentId }, state: "open" },
    { staleTime: 30_000 }
  );
  const [filter, setFilter] = useState<TimeFilter>("all");
  const online = useOnline();

  const model = useMemo(
    () =>
      timeModel(
        {
          waiting: sourceOf(
            waiting,
            waiting.data
              ? (
                  (waiting.data.items ?? []) as unknown as WaitingProposal[]
                ).map(waitingFacts)
              : undefined
          ),
          acts: sourceOf(
            acts,
            acts.data ? (acts.data.items as ActivityRow[]) : undefined
          ),
          comments: sourceOf(
            comments,
            comments.data
              ? (comments.data.threads as unknown as ThreadFacts[])
              : undefined
          ),
        },
        me.data?.id ?? null
      ),
    // The query objects change identity every render; their data is the key.
    [
      waiting.data,
      waiting.isError,
      acts.data,
      acts.isError,
      comments.data,
      comments.isError,
      me.data?.id,
    ]
  );

  const viewerId = me.data?.id ?? null;
  const versions = useDocumentVersions(documentId, viewerId);
  // Whoever may edit is offered Make release; the pod says who may release.
  // The page's own read (same input): one cache answers both.
  const doc = trpc.documents.get.useQuery(
    { documentId, format: "raw" },
    { retry: false, staleTime: 30_000 }
  );
  const canRelease = doc.data?.canEdit === true;
  const t = useT(TIME_CATALOGS);
  const locale = useConsoleLocale();
  const { address, go } = useVersionAddress();
  // The release just made: its row takes focus once the list shows it.
  const [landedId, setLandedId] = useState<string | null>(null);
  const renderVersions = (capped: boolean) => (
    <VersionsSection
      documentId={documentId}
      model={versions.model}
      t={t}
      locale={locale}
      canRelease={canRelease}
      reading={address}
      capped={capped}
      onOpen={go}
      loadMore={versions.loadMore}
      loadingMore={versions.loadingMore}
      landedId={landedId}
      onReleased={setLandedId}
    />
  );

  return (
    <TimePanelView
      model={model}
      filter={filter}
      onFilter={setFilter}
      online={online}
      versions={renderVersions}
    />
  );
}

/**
 * The Time door on a document's page header: opens the time panel beside the
 * page. Nothing where nothing opens beside (no host, a window under 1024 px,
 * the person switched it off): a page's door never changes the page.
 */
export function TimeDoor({ documentId }: { documentId: string }) {
  const door = useBeside();
  const t = useT(TIME_CATALOGS);
  const wide = useMediaQuery(LG_UP);
  // The object door's own read (one cache answers both): a dot while a
  // change waits, said in words for a screen reader; nothing while it loads
  // or when the read failed (the page's chip says that failure).
  const waiting = trpc.proposals.list.useQuery(
    pendingChangesInput(documentId),
    { staleTime: 30_000 }
  );
  const waits = (waiting.data?.items?.length ?? 0) > 0;
  if (!door || !door.on || !wide) return null;
  return (
    <Button
      size="sm"
      variant="light"
      radius="full"
      data-time-door=""
      data-time-waits={waits ? "" : undefined}
      title={t("door.title")}
      startContent={<History aria-hidden className="h-3.5 w-3.5" />}
      onPress={() => void door.open("time", documentId)}
    >
      {t("door.time")}
      {waits && (
        <span
          data-time-door-dot=""
          className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-primary"
        >
          <span className="sr-only">{t("door.waits")}</span>
        </span>
      )}
    </Button>
  );
}
