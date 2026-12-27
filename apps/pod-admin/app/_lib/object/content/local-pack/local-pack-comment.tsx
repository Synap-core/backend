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
 * States, one at a time (`commentListView`): loading (skeleton), failed read
 * (the one failed-read banner, with Retry; never the empty words), empty
 * (EXPLAIN), threads. Send: sending (the button spins), sent (one status
 * line, the thread shows in the list), failed (the pod's words, text kept).
 *
 * The list is read when the popover opens and every 10 s while it is open
 * (the popover's content unmounts when closed, so nothing polls then).
 */

import { useState } from "react";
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
import { trpc } from "../../../../../lib/trpc";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../../(admin)/components/resource-row";
import { personError } from "../../../person-error";
import { AgentMark } from "../../provenance-chips";
import { en, fr } from "./copy";
import {
  commentListView,
  sessionCommentInput,
  type CommentLine,
  type CommentListFacts,
  type CommentListView,
  type CommentTarget,
} from "./local-pack-comment-model";

const CATALOGS = { en, fr };
type T = TFunction<typeof en>;

/** How often the open popover reads the threads again. */
export const COMMENT_POLL_MS = 10_000;

export function LocalPackComment({ target }: { target: CommentTarget }) {
  const t = useT(CATALOGS);
  return (
    <Popover placement="top-end">
      <PopoverTrigger>
        <Button size="sm" variant="light" data-local-pack-comment="">
          {t("localPack.comment")}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={t("localPack.comment")} className="w-80 p-0">
        <CommentPanel target={target} />
      </PopoverContent>
    </Popover>
  );
}

function newRequestId(): string {
  return crypto.randomUUID();
}

type SendOutcome = { kind: "sent" } | { kind: "failed"; words: string } | null;

function CommentPanel({ target }: { target: CommentTarget }) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const listInput = {
    object: { type: "session" as const, id: target.sessionId },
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
  const create = trpc.comments.create.useMutation({
    onSuccess: () => {
      setText("");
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
  const send = () => {
    const input = sessionCommentInput(
      target,
      {
        pathname: window.location.pathname,
        search: window.location.search,
        width: window.innerWidth,
        height: window.innerHeight,
      },
      text,
      requestId
    );
    if (!input) {
      setOutcome({
        kind: "failed",
        words: t("localPack.comment.unsendable"),
      });
      return;
    }
    setOutcome(null);
    create.mutate(input);
  };
  const view = commentListView(
    {
      isError: list.isError,
      data: list.data as unknown as CommentListFacts | undefined,
    },
    me.data?.id ?? null
  );
  return (
    <div className="flex w-full flex-col gap-3 p-3">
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
        isDisabled={create.isPending}
      />
      <div className="flex items-center justify-end gap-2">
        {outcome ? (
          <span
            role={outcome.kind === "failed" ? "alert" : "status"}
            className={`type-meta mr-auto ${
              outcome.kind === "failed" ? "text-danger" : "text-foreground-500"
            }`}
          >
            {outcome.kind === "failed"
              ? outcome.words
              : t("localPack.comment.sent")}
          </span>
        ) : null}
        <Button
          size="sm"
          color="primary"
          isLoading={create.isPending}
          isDisabled={!text.trim()}
          onPress={send}
        >
          {t("localPack.comment.send")}
        </Button>
      </div>
      <CommentList
        view={view}
        t={t}
        locale={locale}
        now={Date.now()}
        roomHref={
          openIn({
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
}: {
  view: CommentListView;
  t: T;
  locale: Locale;
  now: number;
  roomHref: string;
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
      return <ResourceRowEmpty message={t("localPack.comment.empty")} />;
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
            aria-label={t("localPack.comment.threads")}
            className="flex max-h-72 flex-col gap-3 overflow-auto border-t border-divider pt-3"
          >
            {view.threads.map((thread) => (
              <li key={thread.id} className="flex flex-col gap-1.5">
                <Line line={thread} t={t} locale={locale} now={now} />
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
          {view.total > view.threads.length ? (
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
