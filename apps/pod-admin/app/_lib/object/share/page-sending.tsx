"use client";

/**
 * Share › a web page › what goes out: said before anything is sent, to a
 * person or to the public. The data a copy will hold and what is left out,
 * only when the page reads some; one line for each thing a copy cannot do,
 * only when one applies; and, in each section, the version it sends, with a
 * door to open it.
 *
 * A press sends what was shown, or nothing (`hold`). The page is read again
 * first: when its text, its name, its space, its reads or its release moved, by
 * anybody's hand, nothing goes, what is shown is read again and one line says
 * so. When its text is in no version yet, it is made one first
 * (`documents.saveVersion`, the pod's own door, which answers before the
 * version is there). What is sent carries the version and the page's
 * fingerprint, and the pod refuses it when either moved in between.
 *
 * ONE state per page, held outside the popover by `WithShare`.
 */

import { useMemo, useState } from "react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatRelative } from "@synap-core/types/value-format";
import { trpc } from "../../../../lib/trpc";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { exportT } from "../export/copy";
import { versionHref } from "../time/version-address";
import {
  dataSent,
  isUnknownDoor,
  pageLimits,
  personVersion,
  sameShown,
  publicVersion,
  type PageLimit,
  type PageSendingAnswer,
  type ReadWord,
  type VersionLine,
} from "./page-sending-model";

export type PageSendingRead =
  | { state: "loading" }
  | { state: "failed" }
  /** An older pod, which cannot say. */
  | { state: "unknown" }
  | { state: "read"; data: PageSendingAnswer; limits: PageLimit[] };

export interface PageSending {
  documentId: string;
  read: PageSendingRead;
  onOpen: () => void;
  onRetry: () => void;
  /** A version is being saved, for a press in that section. */
  saving: Door | null;
  /**
   * What a press sends, held to what is shown; null on an older pod, which
   * cannot be held. Throws `PageChanged`, `PageNotRead` or `PageNotSaved` when
   * nothing may go.
   */
  hold: (door: Door) => Promise<Held | null>;
  /** The pod refused what was shown: read it all again. */
  readAgain: () => Promise<void>;
}

type Door = "person" | "public";
/** The version sent, and the page's name, space and reads, as one value. */
export interface Held {
  versionId: string;
  pageFingerprint: string;
}

/** The page is not what was shown any more: nothing was sent. */
export class PageChanged extends Error {}

/** The page has changes that could not be made a version: nothing was sent. */
export class PageNotSaved extends Error {}
/** What goes out could not be read again: nothing was sent. */
export class PageNotRead extends Error {}

/** The version is written by a job: asked again this often, this many times. */
const WAIT_MS = 1_000;
const WAIT_TIMES = 15;

export function usePageSending(documentId: string): PageSending {
  // Asked only once Share is open.
  const [asked, setAsked] = useState(false);
  const query = trpc.shares.pageSending.useQuery(
    { documentId },
    { enabled: asked, retry: false }
  );
  // The page's own read (cached): its text as it is on screen.
  const page = trpc.documents.get.useQuery(
    { documentId, format: "raw" },
    { retry: false }
  );
  const save = trpc.documents.saveVersion.useMutation();
  const html = page.data?.content;
  const { data, error } = query;
  const read = useMemo<PageSendingRead>(
    () =>
      // A failed re-read keeps the last answer: a link shown once must not go
      // with it, and what is sent is read again first (`saveFirst`).
      data && html !== undefined
        ? { state: "read", data, limits: pageLimits(html, data.reads) }
        : error || page.error
          ? { state: isUnknownDoor(error) ? "unknown" : "failed" }
          : { state: "loading" },
    [data, error, html, page.error]
  );
  const [saving, setSaving] = useState<Door | null>(null);

  const now = async () => {
    const answer = await query.refetch();
    if (isUnknownDoor(answer.error)) return null;
    if (answer.error || !answer.data) throw new PageNotRead();
    return answer.data;
  };
  const readAgain = async () => {
    await Promise.all([query.refetch(), page.refetch()]);
  };
  /** A version of the page as it is now, waited for. */
  const saveNow = async (still: (answer: PageSendingAnswer) => boolean) => {
    await save.mutateAsync({ documentId });
    for (let i = 0; i < WAIT_TIMES; i++) {
      const answer = await now();
      if (answer && !still(answer)) throw new PageChanged();
      if (answer?.versions?.newest?.isCurrent) return answer;
      await new Promise((r) => setTimeout(r, WAIT_MS));
    }
    throw new PageNotSaved();
  };
  const hold = async (door: Door): Promise<Held | null> => {
    if (read.state === "unknown") return null;
    if (read.state !== "read" || !read.data.versions) throw new PageNotRead();
    const shown = read.data;
    const onScreen = page.data?.document.contentRevision;
    let answer = await now();
    if (!answer) return null;
    // What is on screen, what was said of it, and what the pod has now.
    if (onScreen !== shown.versions?.revision || !sameShown(shown, answer)) {
      throw new PageChanged();
    }
    const line =
      door === "person" ? personVersion(answer) : publicVersion(answer);
    if (line?.kind === "now") {
      setSaving(door);
      try {
        answer = await saveNow((a) => sameShown(shown, a));
      } catch (error) {
        throw error instanceof PageChanged ? error : new PageNotSaved();
      } finally {
        setSaving(null);
      }
    }
    const { versions, pageFingerprint } = answer;
    const sent =
      door === "public"
        ? (versions?.released ?? versions?.newest)
        : versions?.newest;
    if (!sent || !pageFingerprint) throw new PageNotRead();
    return { versionId: sent.id, pageFingerprint };
  };

  return {
    documentId,
    read,
    saving,
    hold,
    readAgain,
    onOpen: () => {
      // Asked once already: read again, since the page may have changed.
      if (asked) void query.refetch();
      setAsked(true);
    },
    onRetry: () => {
      if (error) void query.refetch();
      if (page.error) void page.refetch();
    },
  };
}

const LINE = "type-meta leading-relaxed text-foreground/65";
const DOOR = "text-foreground underline underline-offset-2";

/** "Sends version 2 (5m ago).", and the door that opens it. */
export function SentVersion({
  sending,
  door,
  opensAbove = false,
}: {
  sending: PageSending;
  door: "person" | "public";
  /** The section above already has the door to this same version. */
  opensAbove?: boolean;
}) {
  const t = exportT();
  const { read, documentId } = sending;
  if (read.state !== "read") return null;
  if (sending.saving === door) {
    return (
      <p className={LINE} role="status" data-sent-version="saving">
        {t("share.sends.saving")}
      </p>
    );
  }
  const line: VersionLine | null =
    door === "person" ? personVersion(read.data) : publicVersion(read.data);
  if (!line) return null;
  if (line.kind === "now") {
    return (
      <p className={LINE} data-sent-version="now">
        {t("share.sends.now")}
      </p>
    );
  }
  const when = formatRelative(new Date(line.version.createdAt), Date.now(), {
    locale: ambientCatalogLocale(),
  });
  return (
    <p className={LINE} data-sent-version={line.version.id}>
      {line.kind === "release"
        ? t("share.sends.release", { n: line.release, when })
        : t("share.sends.version", { n: line.version.number, when })}{" "}
      {!(opensAbove && line.kind === "version") && (
        <a
          href={versionHref(
            `/open/document/${encodeURIComponent(documentId)}`,
            {
              at: line.version.id,
              compare: null,
            }
          )}
          target="_blank"
          rel="noopener"
          className={DOOR}
        >
          {t("share.sends.open")}
        </a>
      )}
      {line.kind === "release" && line.older && (
        <span className="block">{t("share.sends.release.older")}</span>
      )}
    </p>
  );
}

function readWords(read: ReadWord): string {
  const t = exportT();
  if (read.word === "op")
    return t("share.sends.data.op", { op: read.op ?? "" });
  if (read.word !== "records") return t(`share.sends.data.${read.word}`);
  return [
    t("share.sends.data.records", { kind: read.kind ?? "" }),
    ...(read.role ? [t("share.sends.data.role", { role: read.role })] : []),
    ...(read.limit ? [t("share.sends.data.limit", { n: read.limit })] : []),
  ].join(", ");
}

function limitWords(limit: PageLimit): string {
  const t = exportT();
  return limit.kind === "code" || limit.kind === "assets"
    ? t(`share.sends.limit.${limit.kind}`, { hosts: limit.hosts })
    : t(`share.sends.limit.${limit.kind}`);
}

/** The data and the limits of a copy; nothing at all when there are none. */
export function WhatGoesOut({ sending }: { sending: PageSending }) {
  const t = exportT();
  if (sending.read.state !== "read" || !sending.read.data.versions) return null;
  const { data, limits } = sending.read;
  const { goes, left } = dataSent(data.reads);
  if (goes.length + left.length + limits.length === 0) return null;
  return (
    <div className="flex flex-col gap-1" data-goes-out="">
      {goes.length > 0 && (
        <p className={LINE} data-goes-out-data="">
          {t("share.sends.data", { what: goes.map(readWords).join(", ") })}
        </p>
      )}
      {left.length > 0 && (
        <p className={LINE} data-goes-out-left="">
          {t("share.sends.left", { what: left.map(readWords).join(", ") })}
        </p>
      )}
      {limits.map((limit) => (
        <p key={limit.kind} className={LINE} data-goes-out-limit={limit.kind}>
          {limitWords(limit)}
        </p>
      ))}
    </div>
  );
}

/**
 * Why nothing is offered to send yet: still asked, not answered, or a page
 * that is a part of something else. Null: the sections are drawn.
 */
export function NotSendable({ sending }: { sending: PageSending }) {
  const t = exportT();
  const { read } = sending;
  if (read.state === "loading") {
    return (
      <p className={LINE} role="status">
        {t("share.sends.checking")}
      </p>
    );
  }
  if (read.state === "failed") {
    return (
      <ResourceRowError
        compact
        message={t("share.sends.unread")}
        onRetry={sending.onRetry}
      />
    );
  }
  return read.state === "read" && read.data.partOf ? (
    <p className={LINE} data-part-of={read.data.partOf}>
      {t(`share.sends.partOf.${read.data.partOf}`)}
    </p>
  ) : null;
}

/**
 * What may be offered beside its link. An older pod cannot say what goes out:
 * a page made from a document is shared as before (it reads nothing); any
 * other keeps only its PDF, never sent blind.
 */
export function offeredFor(
  sending: PageSending,
  made: boolean
): { send: boolean; pdf: boolean } {
  const { read } = sending;
  if (read.state === "unknown") return { send: made, pdf: true };
  const all = read.state === "read" && read.data.partOf === null;
  return { send: all, pdf: all };
}
