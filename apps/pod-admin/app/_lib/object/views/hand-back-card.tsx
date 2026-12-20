"use client";

/**
 * THE HAND-BACK CARD (decision 79eb0b7b, D1 and D3): when an agent stops for
 * the person, the session page LEADS with what it handed back, above the run
 * and the work, so a phone shows it without scrolling:
 *
 *   1. what it did (`ask.did`, one line);
 *   2. the picture to look at first (`ask.show[0]`): a still image through
 *      the console's ONE media door (`MediaView`), an HTML page framed
 *      without the pod bridge (`HtmlPagePreview`), a document's first lines;
 *      anything else (a Lottie, a GLB, a view) is a door to its own page;
 *   3. the other refs (`show[1..]`) as doors;
 *   4. the question with its answer controls: the SAME `AskAnswer` Needs you
 *      draws, through the same doors, which then leaves this question out
 *      (`sessionHandBack`);
 *   5. what moves when the person answers (the slot's `unblocks`).
 *
 * OMITTED when no owed ask of the session carries a hand-back. Its read is
 * Needs you's own (`useSessionSignals`: one query key, one request).
 */

import { useState } from "react";
import { ObjectPageLink } from "../../beside/beside-door";
import { AskAnswer } from "../../../(admin)/review/_lib/ask-answer";
import { liveAskSlot } from "../../../(admin)/review/_lib/review-rows";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { trpc } from "../../../../lib/trpc";
import { MediaView } from "../../media/media-view";
import { documentFileMedia } from "../../media/stored-media-model";
import { neighbourMedia, type FileRead } from "../connected-media";
import { HtmlPagePreview } from "../content/html-preview";
import { ContentBody } from "../content/content-block";
import { useDocumentContent } from "../content/use-document-content";
import { objectPage } from "../content/markdown-model";
import { kindIcon } from "../kind-icon";
import { sessionHandBack, type HandBackRef } from "../hand-back-model";
import { objectViewsT } from "./copy";
import { sessionAskRows, useSessionSignals } from "./session-needs-you";

const DOOR =
  "inline-flex min-w-0 items-center gap-1.5 rounded-sm text-[13px] [overflow-wrap:anywhere] text-foreground/80 underline decoration-foreground/25 underline-offset-2 hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** The hand-back the page leads with, read once (`HandBackCard` and the header share it). */
export function useSessionHandBack(sessionId: string, enabled: boolean) {
  const signals = useSessionSignals(sessionId, { enabled });
  const read = signals.data?.signals ?? [];
  return { signals, handBack: sessionHandBack(sessionAskRows(read)) };
}

export function HandBackCard({
  sessionId,
  channelId = null,
}: {
  sessionId: string;
  /** The session's room: the question's conversation door opens it beside. */
  channelId?: string | null;
}) {
  const t = objectViewsT();
  const { signals, handBack } = useSessionHandBack(sessionId, true);
  // Answered here: gone until a read newer than the answer says otherwise.
  const [answeredAt, setAnsweredAt] = useState<number | null>(null);
  if (!handBack || handBack.row.detail?.kind !== "ask") return null;
  if (answeredAt !== null && answeredAt >= signals.dataUpdatedAt) return null;
  const detail = handBack.row.detail;
  const read = signals.data?.signals ?? [];
  const signal = read.find((s) => s.id === handBack.row.key) as
    { unblocks?: string | null } | undefined;
  const unblocks = signal?.unblocks?.trim() || null;
  const settle = () => setAnsweredAt(Date.now());
  return (
    <section
      data-hand-back=""
      aria-label={t("session.handBack.title")}
      className="flex flex-col gap-3 rounded-xl bg-foreground/[0.02] p-4 ring-1 ring-inset ring-foreground/10"
    >
      <h2 className="text-[12px] font-medium text-foreground/65">
        {t("session.handBack.title")}
      </h2>
      {handBack.handBack.did && (
        <p
          data-hand-back-did=""
          className="text-[14px] leading-relaxed text-foreground"
        >
          {handBack.handBack.did}
        </p>
      )}
      {handBack.hero && <HandBackHero item={handBack.hero} />}
      {handBack.others.length > 0 && (
        <div className="flex flex-col gap-1" data-hand-back-others="">
          <p className="text-[12px] text-foreground/65">
            {t("session.handBack.alsoLook")}
          </p>
          <ul className="flex flex-col gap-1">
            {handBack.others.map((item) => (
              <li key={`${item.kind}:${item.id}`}>
                <RefDoor item={item} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <AskAnswer
        key={`${detail.sessionId}:${detail.label}`}
        slot={detail.slot}
        live={liveAskSlot(sessionAskRows(read), detail)}
        onSettled={settle}
        onClose={settle}
        sessionDoor={false}
        roomId={channelId}
      />
      {unblocks && (
        <p
          data-hand-back-unblocks=""
          className="text-[12.5px] text-foreground/70"
        >
          {t("session.handBack.unblocks", { what: unblocks })}
        </p>
      )}
    </section>
  );
}

/** A ref's name, as the pod named it for this reader. */
function refName(item: HandBackRef): string {
  return item.title?.trim() || objectViewsT()("session.handBack.untitled");
}

/** One ref as a door to its own page. */
function RefDoor({ item }: { item: HandBackRef }) {
  const Icon = kindIcon(item.kind);
  const href = objectPage(item.kind, item.id);
  const name = refName(item);
  return (
    <span className="flex min-h-6 min-w-0 items-center gap-2">
      <Icon aria-hidden className="h-4 w-4 shrink-0 text-foreground/50" />
      {href ? (
        <ObjectPageLink href={href} className={DOOR}>
          {name}
        </ObjectPageLink>
      ) : (
        <span className="text-[13px] text-foreground/80">{name}</span>
      )}
    </span>
  );
}

/** The picture first, then its door: the door is how a Lottie or a GLB opens (D3). */
function HandBackHero({ item }: { item: HandBackRef }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-hand-back-hero="">
      {item.kind === "entity" ? (
        <EntityHero item={item} />
      ) : item.kind === "document" ? (
        <DocumentHero documentId={item.id} title={refName(item)} />
      ) : null}
      <RefDoor item={item} />
    </div>
  );
}

function HeroPending() {
  return (
    <div
      aria-hidden
      className="h-64 w-full max-w-xl rounded-lg bg-foreground/[0.07] shimmer-pulse"
    />
  );
}

/** A file entity: its image, or its HTML page; anything else is its door. */
function EntityHero({ item }: { item: HandBackRef }) {
  const t = objectViewsT();
  const read = trpc.entities.get.useQuery(
    { id: item.id },
    { retry: false, staleTime: 30_000 }
  );
  if (read.isLoading) return <HeroPending />;
  if (read.error || !read.data) {
    return (
      <ResourceRowError
        message={t("session.handBack.previewFailed")}
        onRetry={() => void read.refetch()}
      />
    );
  }
  const media = neighbourMedia(item.id, read.data as FileRead);
  if (media.kind === "image") {
    return (
      <MediaView
        media={media.media}
        alt={refName(item)}
        size="full"
        viaEntityId={item.id}
      />
    );
  }
  if (media.kind === "page") {
    return <DocumentHero documentId={media.documentId} title={refName(item)} />;
  }
  return null;
}

/** A document: a page framed, a stored image drawn, a text's first lines. */
function DocumentHero({
  documentId,
  title,
}: {
  documentId: string;
  title: string;
}) {
  const t = objectViewsT();
  const body = useDocumentContent(documentId);
  const content = body.content;
  if (!content) return <HeroPending />;
  switch (content.kind) {
    case "page":
      return (
        <HtmlPagePreview
          html={content.html}
          title={title}
          workspaceId={content.workspaceId}
          note={t("session.handBack.pageNote")}
        />
      );
    case "file": {
      const media = documentFileMedia(documentId, content.mimeType);
      return media ? <MediaView media={media} alt={title} size="full" /> : null;
    }
    case "content":
      return (
        <div
          data-hand-back-lines=""
          className="max-h-48 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]"
        >
          <ContentBody prepared={content.prepared} />
        </div>
      );
    case "error":
      return (
        <ResourceRowError
          message={t("session.handBack.previewFailed")}
          onRetry={body.retry}
        />
      );
    default:
      return null;
  }
}
