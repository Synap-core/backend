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
 * Its versions are the column of versions that leads the panel
 * (`version-history.tsx`), read through `documents.versions.list`
 * (`use-document-versions.ts`), so no release is dropped by a row cap. A
 * version opens on the document's page, read-only (`?at=`, the page's
 * address). The version column's drawer opens this panel
 * (`version-column.tsx`), beside the page or, where nothing opens beside,
 * in a sheet over it.
 *
 * Each source fails ALONE: the others still draw, and the failed one says so
 * with its own Try again (`source failed`, never "nothing happened"). The
 * reads are the viewer's own floors; nothing here widens one.
 */

import { useMemo, useState, useSyncExternalStore } from "react";
import type { ActivityRow } from "@synap-core/types/activity";
import { trpc } from "../../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { HISTORY_LINE_READ } from "../history/history-line-model";
import { pendingChangesInput } from "../proposed/proposed-changes-model";
import { TIME_CATALOGS } from "./copy";
import { TimePanelView } from "./time-panel-view";
import {
  timeModel,
  type Source,
  type ThreadFacts,
  type TimeFilter,
} from "./time-panel-model";
import { useDocumentVersions } from "./use-document-versions";
import { useVersionAddress } from "./use-version-address";
import { VersionHistory } from "./version-history";
import { waitingOf } from "./waiting-facts";

/** A read as a source: loading, failed with its own retry, or its items. */
function sourceOf<Q extends { isError: boolean; refetch: () => unknown }, T>(
  query: Q,
  items: T[] | undefined
): Source<T> {
  if (query.isError)
    return { status: "failed", retry: () => void query.refetch() };
  return items ? { status: "ok", items } : { status: "loading" };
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

export function TimePanel({
  documentId,
  onLeave,
}: {
  documentId: string;
  /** The page moved to a version: a panel lying over the page closes. */
  onLeave?: () => void;
}) {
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
            waiting.data ? waitingOf(waiting.data) : undefined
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
  const t = useT(TIME_CATALOGS);
  const locale = useConsoleLocale();
  const { address, go } = useVersionAddress();

  return (
    <TimePanelView
      model={model}
      filter={filter}
      onFilter={setFilter}
      online={online}
      versions={
        <VersionHistory
          documentId={documentId}
          model={versions.model}
          waiting={waitingOf(waiting.data)}
          t={t}
          locale={locale}
          // Offered only to who the pod lets release (an owner or admin of
          // the space), never to every editor: it comes with the list read.
          canRelease={versions.canRelease}
          reading={address}
          onOpen={(next) => {
            go(next);
            onLeave?.();
          }}
          loadMore={versions.loadMore}
          loadingMore={versions.loadingMore}
        />
      }
    />
  );
}
