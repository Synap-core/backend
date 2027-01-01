"use client";

/**
 * The banner's Comment (plan bef48f0d P2, founder decision a918b09c): ONE
 * quiet button before Stop, opening a popover with a field and Send (the
 * popover's one filled button). A comment becomes a thread in the work
 * session's own room, stamped with the screen (`sessionCommentInput`).
 * Under the field: this session's screen threads, newest first, capped at 3
 * with "Show all N" opening the session room; each shows its replies and who
 * wrote them (the agent's mark, or "You").
 *
 * A picture pasted in the field, or picked, is held until Send, then stored on
 * the pod and named by the comment's anchor (`storePicture`).
 *
 * States, one at a time (`commentListView`): loading (skeleton), failed read
 * (the one failed-read banner, with Retry; never the empty words), empty
 * (EXPLAIN), threads. Send: sending (the button spins), sent (one status
 * line, the thread shows in the list), failed (the pod's words, text kept).
 *
 * The list is read when the popover opens and every 10 s while it is open
 * (the popover's content unmounts when closed, so nothing polls then).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
} from "@heroui/react";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import { formatRelative } from "@synap-core/types/value-format";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../../lib/open-in";
import { podUrl } from "../../../../../lib/pod-address";
import { trpc } from "../../../../../lib/trpc";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../../(admin)/components/resource-row";
import {
  pictureProblem,
  uploadSessionFile,
} from "../../../command-bar/attach-model";
import { COMMAND_BAR_CATALOGS } from "../../../command-bar/copy";
import {
  AttachControl,
  AttachmentChip,
  useAttachment,
} from "../../../command-bar/input-extras";
import { MediaView } from "../../../media/media-view";
import { personError } from "../../../person-error";
import { AgentMark } from "../../provenance-chips";
import { en, fr } from "./copy";
import {
  commentListView,
  objectCommentInput,
  pastedPicture,
  sessionCommentInput,
  storePicture,
  type CommentLine,
  type CommentListFacts,
  type CommentListView,
  type CommentTarget,
  type ObjectCommentTarget,
  type ScreenNow,
} from "./local-pack-comment-model";

const CATALOGS = { en, fr };
type T = TFunction<typeof en>;

/** How often the open popover reads the threads again. */
export const COMMENT_POLL_MS = 10_000;

export function LocalPackComment({ target }: { target: CommentTarget }) {
  const t = useT(CATALOGS);
  const [open, setOpen] = useState(false);
  // A picture's full-size viewer is drawn from inside this popover and takes
  // the focus: closing the popover then would take the viewer with it.
  const viewing = useRef(false);
  const onViewerChange = useCallback((next: boolean) => {
    viewing.current = next;
  }, []);
  return (
    <Popover
      placement="top-end"
      isOpen={open}
      onOpenChange={(next) => {
        if (next || !viewing.current) setOpen(next);
      }}
    >
      <PopoverTrigger>
        <Button size="sm" variant="light" data-local-pack-comment="">
          {t("localPack.comment")}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={t("localPack.comment")} className="w-80 p-0">
        <CommentPanel target={target} onViewerChange={onViewerChange} />
      </PopoverContent>
    </Popover>
  );
}

function newRequestId(): string {
  return crypto.randomUUID();
}

type SendOutcome = { kind: "sent" } | { kind: "failed"; words: string } | null;

export function CommentPanel({
  target,
  screen,
  onViewerChange,
}: {
  /** The work session a screen is commented to, or the view or page itself. */
  target: CommentTarget | ObjectCommentTarget;
  /** What was on screen elsewhere (a preview); absent = this window. */
  screen?: ScreenNow;
  onViewerChange: (open: boolean) => void;
}) {
  const t = useT(CATALOGS);
  const say = useT(COMMAND_BAR_CATALOGS) as (
    key: string,
    vars?: Record<string, string>
  ) => string;
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const about = "object" in target ? target.object : null;
  const listInput = {
    object:
      "object" in target
        ? target.object
        : { type: "session" as const, id: target.sessionId },
    state: "open" as const,
  };
  const list = trpc.comments.list.useQuery(listInput, {
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: COMMENT_POLL_MS,
  });
  const [text, setText] = useState("");
  // One intent, one id: a retry after a failure is the same comment.
  const [requestId, setRequestId] = useState(newRequestId);
  const [outcome, setOutcome] = useState<SendOutcome>(null);
  // Send turns off once the comment is sent and takes the focus with it: it
  // stays in the box (never the field, which would raise a phone's keyboard),
  // so Escape still closes what holds it.
  const box = useRef<HTMLDivElement>(null);
  const sent = outcome?.kind === "sent";
  useEffect(() => {
    if (sent) box.current?.focus();
  }, [sent]);
  const attach = useAttachment(pictureProblem);
  const [storing, setStoring] = useState(false);
  // A picture already stored is not stored again when the comment is retried.
  const stored = useRef<{ file: File; fileId: string } | null>(null);
  const create = trpc.comments.create.useMutation({
    onSuccess: () => {
      setText("");
      attach.clear();
      stored.current = null;
      setRequestId(newRequestId());
      setOutcome({ kind: "sent" });
      void utils.comments.list.invalidate(listInput);
    },
    onError: (err) =>
      setOutcome({
        kind: "failed",
        words: personError(err, t("localPack.comment.sendFailed")),
      }),
  });
  const fail = (words: string) => setOutcome({ kind: "failed", words });
  /** The held picture's file id; null once the failure is said. */
  const pictureId = async (file: File): Promise<string | null> => {
    if (stored.current?.file === file) return stored.current.fileId;
    setStoring(true);
    try {
      const kept = await storePicture({
        readSession: async () => {
          if (!("object" in target))
            return utils.focusSessions.get.fetch({ id: target.sessionId });
          const { type, id } = target.object;
          return type === "view"
            ? (await utils.views.get.fetch({ id, includeContent: false })).view
            : (await utils.documents.get.fetch({ documentId: id })).document;
        },
        upload: (workspaceId) =>
          uploadSessionFile({
            podUrl: podUrl(),
            file,
            fileName: file.name,
            workspaceId,
            channelId: null,
          }),
      });
      if (!kept.ok) {
        fail(say(kept.words.key, kept.words.vars));
        return null;
      }
      stored.current = { file, fileId: kept.fileId };
      return kept.fileId;
    } catch (err) {
      fail(personError(err, t("localPack.comment.sendFailed")));
      return null;
    } finally {
      setStoring(false);
    }
  };
  const send = async () => {
    setOutcome(null);
    const screenshot = attach.file ? await pictureId(attach.file) : undefined;
    if (screenshot === null) return;
    const input =
      "object" in target
        ? objectCommentInput(target, screenshot, text, requestId)
        : sessionCommentInput(
            target,
            {
              ...(screen ?? {
                pathname: window.location.pathname,
                search: window.location.search,
                width: window.innerWidth,
                height: window.innerHeight,
              }),
              screenshot,
            },
            text,
            requestId
          );
    if (!input) {
      fail(t("localPack.comment.unsendable"));
      return;
    }
    create.mutate(input);
  };
  const sending = storing || create.isPending;
  const view = commentListView(
    {
      isError: list.isError,
      data: list.data as unknown as CommentListFacts | undefined,
    },
    me.data?.id ?? null,
    about ? Infinity : undefined
  );
  return (
    <div
      ref={box}
      tabIndex={-1}
      className="flex w-full flex-col gap-3 p-3 outline-none"
    >
      <Textarea
        size="sm"
        aria-label={t("localPack.comment.field")}
        placeholder={t("localPack.comment.placeholder")}
        value={text}
        minRows={2}
        maxRows={6}
        onValueChange={(v) => {
          setText(v);
          if (outcome?.kind === "sent") setOutcome(null);
        }}
        onPaste={(e) => {
          const picture = pastedPicture(e.clipboardData);
          if (!picture) return;
          e.preventDefault();
          attach.pick(picture);
        }}
        isDisabled={sending}
      />
      {attach.problem ? (
        <span role="alert" className="type-meta text-danger">
          {say(attach.problem.key, attach.problem.vars)}
        </span>
      ) : null}
      {outcome ? (
        <span
          role={outcome.kind === "failed" ? "alert" : "status"}
          className={`type-meta ${
            outcome.kind === "failed" ? "text-danger" : "text-foreground-500"
          }`}
        >
          {outcome.kind === "failed"
            ? outcome.words
            : t(about ? "comment.sent" : "localPack.comment.sent")}
        </span>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <span
          className={`mr-auto flex min-w-0 items-center gap-1 ${sending ? "pointer-events-none opacity-60" : ""}`}
        >
          <AttachControl
            attach={attach}
            size="sm"
            picture
            isDisabled={sending}
          />
          <AttachmentChip attach={attach} />
        </span>
        <Button
          size="sm"
          color="primary"
          isLoading={sending}
          isDisabled={!text.trim()}
          onPress={() => void send()}
        >
          {t("localPack.comment.send")}
        </Button>
      </div>
      {about ? (
        <p className="type-meta text-foreground-500">
          {t(
            about.type === "view"
              ? "comment.readers.view"
              : "comment.readers.page"
          )}
        </p>
      ) : null}
      <CommentList
        view={view}
        emptyWords={about ? t("comment.empty") : undefined}
        onViewerChange={onViewerChange}
        t={t}
        locale={locale}
        now={Date.now()}
        roomHref={
          "object" in target
            ? null
            : openIn({
                kind: "object",
                objectKind: "session",
                id: target.sessionId,
              }).href
        }
        onRetry={() => void list.refetch()}
        retrying={list.isFetching}
      />
    </div>
  );
}

/** The session's screen threads, one state at a time. Stateless. */
export function CommentList({
  view,
  t,
  locale,
  now,
  roomHref,
  onRetry,
  retrying,
  onViewerChange,
  emptyWords,
}: {
  view: CommentListView;
  /** What an empty list says; absent: the pack's words. */
  emptyWords?: string;
  /** A thread's picture opens full size, or its viewer is gone. */
  onViewerChange?: (open: boolean) => void;
  t: T;
  locale: Locale;
  now: number;
  /** Where the threads not drawn here are; null: all are drawn. */
  roomHref: string | null;
  onRetry: () => void;
  retrying: boolean;
}) {
  switch (view.state) {
    case "loading":
      return <ResourceRowSkeleton count={2} />;
    case "failed":
      return (
        <ResourceRowError
          compact
          message={t("localPack.comment.listFailed")}
          onRetry={onRetry}
          retrying={retrying}
        />
      );
    case "empty":
      return (
        <ResourceRowEmpty
          message={emptyWords ?? t("localPack.comment.empty")}
        />
      );
    case "threads":
      return (
        <div className="flex flex-col gap-2">
          {view.stale ? (
            <ResourceRowError
              compact
              message={t("localPack.comment.listFailed")}
              onRetry={onRetry}
              retrying={retrying}
            />
          ) : null}
          <ol
            aria-label={t(
              roomHref ? "localPack.comment.threads" : "comment.threads"
            )}
            className="flex max-h-72 flex-col gap-3 overflow-auto border-t border-divider pt-3"
          >
            {view.threads.map((thread) => (
              <li key={thread.id} className="flex flex-col gap-1.5">
                <Line line={thread} t={t} locale={locale} now={now} />
                {thread.picture ? (
                  <MediaView
                    media={{ via: "stored", entityId: thread.picture }}
                    alt={t("localPack.comment.picture")}
                    size="thumb"
                    onViewerChange={onViewerChange}
                  />
                ) : null}
                {thread.replies.length > 0 ? (
                  <ol className="ml-2 flex flex-col gap-1.5 border-l border-divider pl-2">
                    {thread.replies.map((reply) => (
                      <li key={reply.id}>
                        <Line line={reply} t={t} locale={locale} now={now} />
                      </li>
                    ))}
                  </ol>
                ) : null}
              </li>
            ))}
          </ol>
          {roomHref && view.total > view.threads.length ? (
            <Button
              as="a"
              href={roomHref}
              size="sm"
              variant="light"
              className="self-start"
            >
              {t("localPack.comment.showAll", { n: view.total })}
            </Button>
          ) : null}
        </div>
      );
  }
}

/** One message: who wrote it (the agent's mark, or words), when, what. */
function Line({
  line,
  t,
  locale,
  now,
}: {
  line: CommentLine;
  t: T;
  locale: Locale;
  now: number;
}) {
  const who = t(
    line.author === "agent"
      ? "localPack.comment.author.agent"
      : line.author === "you"
        ? "localPack.comment.author.you"
        : "localPack.comment.author.person"
  );
  return (
    <div className="flex flex-col gap-0.5" data-comment-author={line.author}>
      <div className="type-meta flex items-center gap-1.5 text-foreground-500">
        {line.author === "agent" ? <AgentMark name={who} ai /> : null}
        <span className="font-medium text-foreground">{who}</span>
        {line.at ? (
          <span>{formatRelative(line.at, now, { locale })}</span>
        ) : null}
      </div>
      <p className="type-caption whitespace-pre-wrap break-words text-foreground">
        {line.content}
      </p>
    </div>
  );
}
