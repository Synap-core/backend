"use client";

/**
 * A goal's lead and its latest word (founder, "C. The lead's word on top"):
 * above "Done when", what the lead last said, a door to
 * the rest of the conversation, and ONE composer, "Ask about this goal".
 *
 * Nothing here is a second transcript, sender or lead lookup: the words are
 * the goal's room read through `chat.getMessages` and drawn by the console's
 * one content renderer (`ContentBody`); the line goes through `sendLine`
 * (`preview` says who gets it, `send` stores it and says what became of it,
 * `answering` is null unless the person presses "Answer" on the open question
 * drawn right above; a question of the lead that Needs you shows is answered
 * there, and only named here); who leads is `tracks.get`'s `lead`, changed through
 * `tracks.setLead` (the one door, `setSessionHold`). The decisions (which
 * message is the word, which sentence, whether the composer shows) are
 * `goal-lead-model.ts`'s.
 *
 * States: loading (a skeleton), a room nobody wrote in (an invitation), a
 * failed read (the message and Try again, never "empty"), a closed goal (the
 * transcript door only), a long word (clamped, "Read it all"). The page's one
 * filled button is its own: Send is filled only when no other primary shows
 * (`quietSend`).
 */

import {
  addToast,
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Textarea,
} from "@heroui/react";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { formatRelative, formatTimestamp } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { SectionCard } from "../../../(admin)/components/section-card";
import { afterMenu } from "../../after-menu";
import { BesideFirstLink } from "../../beside/beside-door";
import { ContentBody } from "../content/content-block";
import { objectPage, prepareContent } from "../content/markdown-model";
import {
  answerableHere,
  attemptFor,
  chargeChoices,
  composerShows,
  deliveryKey,
  leadBlock,
  leadWord,
  needsClamp,
  previewLine,
  type Attempt,
  type ChargeChoice,
  type GoalLead as GoalLeadFacts,
  type LeadMessage,
} from "../goal-lead-model";
import { useReauthOnUnauthorized } from "../use-reauth";
import {
  MESSAGE_MAX_CHARS,
  TRANSCRIPT_LIMIT,
} from "../../../open/_views/channel-model";
import { GOAL_LEAD_CATALOGS } from "./goal-lead-copy";

const DOOR =
  "self-start rounded-sm type-meta text-foreground/75 underline decoration-foreground/30 underline-offset-2 hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

// ── Who leads: set, release ─────────────────────────────────────────────────

export interface LeadControl {
  pending: boolean;
  /** Put a session in charge (`name` is said in the receipt). */
  put: (choice: ChargeChoice) => Promise<void>;
  /** Release the lead the page read. */
  release: (lead: GoalLeadFacts) => Promise<void>;
}

/** `tracks.setLead`, said plainly: held, released, held for review, refused. */
export function useLeadControl(goalId: string): LeadControl {
  const t = useT(GOAL_LEAD_CATALOGS);
  const utils = trpc.useUtils();
  const setLead = trpc.tracks.setLead.useMutation();
  const run = async (sessionId: string, lead: boolean, name: string) => {
    try {
      const result = await setLead.mutateAsync({ id: goalId, sessionId, lead });
      if (result.status === "held") {
        addToast({
          title: t("goal.lead.charge.held", { name }),
          color: "default",
        });
      } else if (result.status === "released") {
        addToast({
          title: t("goal.lead.released", { name }),
          color: "default",
        });
      } else if (result.status === "proposed") {
        addToast({ title: t("goal.lead.charge.proposed"), color: "default" });
      } else {
        addToast({
          title: t(
            lead ? "goal.lead.charge.refused" : "goal.lead.release.refused"
          ),
          color: "danger",
        });
      }
    } catch (err) {
      if (redirectToLoginIfUnauthorized(err as never)) return;
      addToast({ title: t("goal.lead.charge.failed"), color: "danger" });
    }
    await Promise.all([
      utils.tracks.get.invalidate({ id: goalId }),
      utils.sendLine.preview.invalidate(),
    ]);
  };
  return {
    pending: setLead.isPending,
    put: (choice) => run(choice.id, true, choice.title),
    release: (lead) => run(lead.sessionId, false, lead.title),
  };
}

/**
 * Who gets a line said to this goal, and the question open in its room. One
 * read for the block and for the button of the goal's Home.
 */
export function useGoalLine(goalId: string, enabled: boolean) {
  return trpc.sendLine.preview.useQuery(
    { target: { kind: "track", id: goalId } },
    { enabled, retry: false, staleTime: 15_000 }
  );
}

/** The lead's name, a door to its session (a fact of the page). */
export function LeadFact({ lead }: { lead: GoalLeadFacts }) {
  return (
    <Link
      href={
        openIn({ kind: "object", objectKind: "session", id: lead.sessionId })
          .href
      }
      className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
    >
      {lead.title}
    </Link>
  );
}

// ── The block ───────────────────────────────────────────────────────────────

export function GoalLeadBlock({
  goalId,
  conversationId,
  lead,
  led,
  closed,
  quietSend,
  viewerId,
  inNeedsYou,
  sessions,
  control,
}: {
  goalId: string;
  /** `tracks.get`'s: undefined = the pod did not say, null = no room yet. */
  conversationId: string | null | undefined;
  lead: GoalLeadFacts | null | undefined;
  /** Someone leads it, also when the reader may not open their session. */
  led: boolean | undefined;
  closed: boolean;
  /** Another primary button shows on the page: Send is not filled. */
  quietSend: boolean;
  /** Who is looking, so that only their own words are theirs. */
  viewerId: string | null;
  /** Sessions whose asks the page's Needs you draws. */
  inNeedsYou: readonly string[];
  /** The goal's sessions as the page read them; null while unread or failed. */
  sessions: ReadonlyArray<{ id: string; status: string; title: string }> | null;
  control: LeadControl;
}) {
  const t = useT(GOAL_LEAD_CATALOGS);
  const block = leadBlock({ closed, conversationId });
  const utils = trpc.useUtils();
  const reading = block === "full" && Boolean(conversationId);
  const messages = trpc.chat.getMessages.useQuery(
    { threadId: conversationId ?? "", limit: TRANSCRIPT_LIMIT },
    { enabled: reading, retry: false }
  );
  useReauthOnUnauthorized(messages.error);
  const preview = useGoalLine(goalId, composerShows(block));
  /** The line just sent, drawn until the read shows it. */
  const [echo, setEcho] = useState<{ id: string; text: string } | null>(null);
  if (block === "hidden") return null;

  const href = conversationId ? objectPage("channel", conversationId) : null;
  const door = (label: string) =>
    conversationId && href ? (
      <BesideFirstLink
        kind="channel"
        id={conversationId}
        href={href}
        className={DOOR}
      >
        {label}
      </BesideFirstLink>
    ) : null;
  if (block === "door") {
    return (
      <section aria-label={t("goal.lead.title")} data-testid="goal-lead">
        {door(t("goal.lead.door"))}
      </section>
    );
  }

  const choices = sessions ? chargeChoices(sessions, lead) : [];
  const newestFirst = (messages.data?.messages ??
    []) as unknown as LeadMessage[];
  const word = leadWord(newestFirst);
  const waiting =
    word.waiting ??
    (echo && !newestFirst.some((m) => m.id === echo.id)
      ? ({
          id: echo.id,
          role: "user",
          userId: viewerId,
          content: echo.text,
          timestamp: new Date().toISOString(),
        } satisfies LeadMessage)
      : null);
  const nobodySpoke = !word.agent && !waiting;
  /** Drawn once: in Needs you when that section has the lead's ask, else here. */
  const askedAbove = Boolean(
    word.asking && lead && inNeedsYou.includes(lead.sessionId)
  );

  return (
    <SectionCard
      variant="flat"
      title={t("goal.lead.title")}
      actions={
        lead ? undefined : led ? (
          <span className="type-meta text-foreground/70">
            {t("goal.lead.somebody")}
          </span>
        ) : (
          <NoLead choices={choices} control={control} />
        )
      }
    >
      <div className="flex flex-col gap-3" data-testid="goal-lead">
        {reading && messages.isLoading ? (
          <div
            role="status"
            aria-busy="true"
            aria-label={t("goal.lead.loading")}
          >
            <ResourceRowSkeleton count={2} />
          </div>
        ) : messages.error ? (
          <ResourceRowError
            message={t("goal.lead.failed")}
            onRetry={() => void messages.refetch()}
          />
        ) : (
          <>
            {askedAbove ? (
              <p
                className="type-meta text-foreground/75"
                data-testid="goal-lead-asking"
              >
                {t("goal.lead.asking")}
              </p>
            ) : word.agent ? (
              <Word
                message={word.agent}
                byline={t("goal.lead.byAgent")}
                note={word.asking ? t("goal.lead.question") : undefined}
                data-testid="goal-lead-word"
              />
            ) : null}
            {waiting && (
              <Word
                message={waiting}
                byline={t(
                  viewerId !== null && waiting.userId === viewerId
                    ? "goal.lead.byYou"
                    : "goal.lead.byPerson"
                )}
                note={t("goal.lead.waiting")}
                data-testid="goal-lead-mine"
              />
            )}
            {nobodySpoke && (
              <p
                className="type-meta text-foreground/70"
                data-testid="goal-lead-empty"
              >
                {t("goal.lead.empty")}
              </p>
            )}
          </>
        )}
        {door(
          t(
            messages.data && nobodySpoke
              ? "goal.lead.doorEmpty"
              : "goal.lead.door"
          )
        )}
        {composerShows(block) && (
          <Composer
            goalId={goalId}
            quietSend={quietSend}
            to={preview.data ? previewLine(preview.data) : null}
            question={
              askedAbove ? null : answerableHere(word, preview.data?.question)
            }
            onFailed={() => {
              void utils.sendLine.preview.invalidate();
              void utils.chat.getMessages.invalidate();
            }}
            onSent={async (sent) => {
              setEcho(sent);
              await Promise.all([
                utils.chat.getMessages.invalidate(),
                // A first line makes the goal's room: the page learns its id.
                utils.tracks.get.invalidate({ id: goalId }),
                utils.sendLine.preview.invalidate(),
              ]);
            }}
          />
        )}
      </div>
    </SectionCard>
  );
}

/** "Nobody leads this goal yet" and, when the goal has an active session, the menu. */
function NoLead({
  choices,
  control,
}: {
  choices: ChargeChoice[];
  control: LeadControl;
}) {
  const t = useT(GOAL_LEAD_CATALOGS);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <div
      className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1"
      data-testid="goal-lead-none"
    >
      <span className="type-meta text-foreground/70">
        {t("goal.lead.nobody")}
      </span>
      {choices.length > 0 && (
        <Dropdown placement="bottom-end">
          <DropdownTrigger>
            <Button
              ref={triggerRef}
              size="sm"
              radius="md"
              variant="flat"
              isLoading={control.pending}
              endContent={<ChevronDown className="h-3.5 w-3.5" aria-hidden />}
              aria-label={t("goal.lead.charge.aria")}
            >
              {t("goal.lead.charge")}
            </Button>
          </DropdownTrigger>
          <DropdownMenu
            aria-label={t("goal.lead.charge.aria")}
            onAction={(key) =>
              afterMenu(triggerRef.current, () => {
                const pick = choices.find((c) => c.id === key);
                if (pick) void control.put(pick);
              })
            }
          >
            {choices.map((c) => (
              <DropdownItem key={c.id}>{c.title}</DropdownItem>
            ))}
          </DropdownMenu>
        </Dropdown>
      )}
    </div>
  );
}

/** One message: who, when, its body through the console's one renderer. */
function Word({
  message,
  byline,
  note,
  "data-testid": testId,
}: {
  message: LeadMessage;
  byline: string;
  note?: string;
  "data-testid": string;
}) {
  const t = useT(GOAL_LEAD_CATALOGS);
  const [all, setAll] = useState(false);
  const prepared = prepareContent(message.content, "markdown", {
    maxChars: MESSAGE_MAX_CHARS,
  });
  const clamp = needsClamp(message.content);
  return (
    <article className="flex flex-col gap-1.5" data-testid={testId}>
      <p className="flex flex-wrap items-baseline gap-x-2 type-meta">
        <span className="font-medium text-foreground">{byline}</span>
        <time
          className="text-foreground/65"
          dateTime={new Date(message.timestamp).toISOString()}
          title={formatTimestamp(message.timestamp)}
        >
          {formatRelative(message.timestamp)}
        </time>
        {note && <span className="text-foreground/65">{note}</span>}
      </p>
      <div
        className={
          clamp && !all
            ? "max-h-48 min-w-0 overflow-hidden break-words"
            : "min-w-0 break-words"
        }
        data-clamped={clamp && !all ? "true" : undefined}
      >
        <ContentBody prepared={prepared} />
      </div>
      {clamp && (
        <button
          type="button"
          className={DOOR}
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          {all ? t("goal.lead.readLess") : t("goal.lead.readAll")}
        </button>
      )}
      {prepared.truncated && (
        <p className="type-meta text-foreground/65">
          {t("goal.lead.truncated")}
        </p>
      )}
    </article>
  );
}

// ── The composer ────────────────────────────────────────────────────────────

function Composer({
  goalId,
  quietSend,
  to,
  question,
  onSent,
  onFailed,
}: {
  goalId: string;
  quietSend: boolean;
  /** Who gets the line; null while unread or when the read failed. */
  to: ReturnType<typeof previewLine> | null;
  /** The open question drawn above that a line may answer. */
  question: string | null;
  onSent: (sent: { id: string; text: string }) => Promise<void>;
  onFailed: () => void;
}) {
  const t = useT(GOAL_LEAD_CATALOGS);
  const [text, setText] = useState("");
  const [receipt, setReceipt] = useState<
    ReturnType<typeof deliveryKey> | "failed" | null
  >(null);
  /** The attempt in flight: a retry of the same words goes out under its id. */
  const attempt = useRef<Attempt | null>(null);
  const send = trpc.sendLine.send.useMutation();

  const submit = async (answering: string | null) => {
    const words = text.trim();
    if (!words || send.isPending) return;
    const current = attemptFor(attempt.current, words, answering, () =>
      globalThis.crypto.randomUUID()
    );
    attempt.current = current;
    setReceipt(null);
    try {
      const sent = await send.mutateAsync({
        target: { kind: "track", id: goalId },
        text: current.text,
        clientRequestId: current.id,
        // A question is answered only by the "Answer" button, never by accident.
        answering: current.answering,
      });
      attempt.current = null;
      setText("");
      setReceipt(deliveryKey(sent.delivery));
      await onSent({ id: sent.messageId, text: current.text });
    } catch (err) {
      if (redirectToLoginIfUnauthorized(err as never)) return;
      // The text stays in the box, and so does the attempt's id.
      setReceipt("failed");
      // The question may have closed meanwhile: the choice follows what is open.
      onFailed();
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <Textarea
        size="sm"
        minRows={2}
        label={t("goal.lead.composer.label")}
        labelPlacement="outside"
        placeholder={t("goal.lead.composer.placeholder")}
        value={text}
        onValueChange={(v) => {
          setText(v);
          setReceipt(null);
        }}
        isDisabled={send.isPending}
      />
      {to && (
        <p className="type-meta text-foreground/70" data-testid="goal-lead-to">
          {to.key === "goal.lead.to.session"
            ? t(to.key, { name: to.name ?? "" })
            : t(to.key)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          radius="md"
          // Answer or send beside: the person's choice, so neither is filled.
          color={quietSend || question ? "default" : "primary"}
          variant={quietSend || question ? "flat" : "solid"}
          isLoading={send.isPending}
          isDisabled={text.trim().length === 0}
          onPress={() => void submit(question)}
        >
          {t(question ? "goal.lead.answer" : "goal.lead.send")}
        </Button>
        {question && (
          <Button
            size="sm"
            radius="md"
            variant="flat"
            isDisabled={text.trim().length === 0 || send.isPending}
            onPress={() => void submit(null)}
          >
            {t("goal.lead.beside")}
          </Button>
        )}
        {receipt && (
          <p
            role={receipt === "failed" ? "alert" : "status"}
            className="min-w-0 break-words type-meta text-foreground/75"
            data-testid="goal-lead-receipt"
          >
            {receipt === "failed" ? t("goal.lead.sendFailed") : t(receipt)}
          </p>
        )}
      </div>
    </div>
  );
}
