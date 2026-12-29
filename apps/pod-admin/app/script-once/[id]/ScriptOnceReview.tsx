"use client";

/**
 * The card of "script once": an agent asked to run ONE short script on ONE of
 * the person's computers, with a key the person pastes and the agent never
 * reads (docs/architecture/script-once.md). Reached from the link in the
 * session's room (`scriptOnceReviewUrl`) or from the filing route's answer.
 *
 * Top to bottom, what the person must read comes before the verbs:
 *   who asks (its words quoted as its own), on which computer (id and OS
 *   user too), the time limit → the whole script, numbered, long lines
 *   wrapped, nothing cut or scrolled away, odd runs of spaces or blank lines
 *   named → what the agent says it
 *   touches, with the note that nothing checks it → what this does NOT
 *   protect, in full → the masked key → Approve and Refuse, one size.
 *
 * Reused, not rebuilt:
 *  - the proof of presence: the approval goes through `useApproveScriptOnce`
 *    (`app/_lib/presence`), the sensitive-action door `scriptOnce.approve`
 *    that asks for the passkey; the challenge is over the job and the card's
 *    binding, never the key;
 *  - the masked field: `NewSecretInput` (`app/_lib/secret`), never autofilled;
 *  - the page frame of a link that arrives: `ReceiverShell`, like
 *    `/access/requests/<id>`.
 *
 * The key:
 *  - is typed here and nowhere else: never prefilled, never in the address,
 *    never logged, never sent to analytics (there is none on this page);
 *  - leaves the field's state the moment Approve is pressed (before anything
 *    is sent), whatever the outcome, and on `pagehide` (the page leaving, or
 *    going into the back/forward cache); a tab merely hidden keeps what was
 *    typed, which only this tab can see;
 *  - is not kept by the door's state nor by the query cache (`gcTime: 0`, a
 *    reset after the call).
 *
 * The view follows the request's state (`scriptOnceView`): the Approve button
 * exists only for a request that still waits and is still the card that was
 * read (`binding`). Changed, refused, expired or answered: said, no Approve.
 */

import { Button, CardBody } from "@heroui/react";
import { ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { formatTimeOfDay, isUuid } from "../../../lib/format";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { ReceiverShell } from "../../_lib/receiver-shell";
import { NewSecretInput } from "../../_lib/secret/new-secret-field";
import { StatusPill } from "../../(admin)/components/status-pill";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { DECISION_VERB } from "../../_lib/request/decision-footer";
import { useApproveScriptOnce } from "../../_lib/presence/use-sensitive-actions";
import { PresenceDeclined } from "../../_lib/presence/presence-model";
import { SCRIPT_ONCE_CATALOGS } from "./copy";
import {
  isChangedSinceShown,
  isGone,
  readScript,
  reasonCodeOf,
  scriptOnceView,
  seconds,
  type AfterState,
  type Read,
  type ScriptOnceCardFacts,
  type ScriptOnceStatusFacts,
} from "./script-once-model";

type TrpcErrorLike = { data?: { code?: string | null } | null };

/** A read of the pod, as the model takes it. */
function readOf<T>(q: {
  isError: boolean;
  data: T | undefined;
}): Read<T> {
  if (q.data !== undefined) return { state: "ok", data: q.data };
  return q.isError ? { state: "failed" } : { state: "loading" };
}

const POLL_WAITING_MS = 10_000;
const POLL_RUNNING_MS = 3_000;

function pollFor(state: string | undefined): number | false {
  if (state === "awaiting_approval") return POLL_WAITING_MS;
  if (state === "queued" || state === "running") return POLL_RUNNING_MS;
  return false;
}

const AFTER_TONE: Record<AfterState, "healthy" | "stale" | "down" | "unknown"> =
  {
    queued: "unknown",
    running: "unknown",
    succeeded: "healthy",
    failed: "down",
    refused: "unknown",
    expired: "stale",
  };

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5">
      <h2 id={id} className="type-caption font-medium text-foreground">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function ScriptOnceReview({
  jobId,
  podHost,
  identity,
}: {
  jobId: string;
  podHost?: string;
  identity?: string;
}) {
  const t = useT(SCRIPT_ONCE_CATALOGS);
  const locale = useConsoleLocale();
  const wellFormed = isUuid(jobId);
  const utils = trpc.useUtils();

  const status = trpc.scriptOnce.status.useQuery(
    { jobId },
    {
      enabled: wellFormed,
      retry: false,
      staleTime: 0,
      refetchInterval: (query) =>
        pollFor((query.state.data as ScriptOnceStatusFacts | null)?.state),
    }
  );
  const waiting = status.data?.state === "awaiting_approval";
  const awaiting = trpc.scriptOnce.awaiting.useQuery(undefined, {
    enabled: wellFormed && waiting,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: POLL_WAITING_MS,
  });

  const found = (awaiting.data as ScriptOnceCardFacts[] | undefined)?.find(
    (c) => c.id === jobId
  );
  // The card the person first read on this page: a card that moved since is
  // not that one, and never offers Approve.
  const shown = useRef<string | null>(null);
  const seen = useRef<ScriptOnceCardFacts | null>(null);
  if (found) {
    if (shown.current === null) shown.current = found.binding;
    seen.current = found;
  }

  const read = wellFormed
    ? scriptOnceView({
        status: readOf<ScriptOnceStatusFacts | null>({
          isError: status.isError,
          data: status.data as ScriptOnceStatusFacts | null | undefined,
        }),
        card: waiting
          ? readOf<ScriptOnceCardFacts | null>({
              isError: awaiting.isError,
              data:
                awaiting.data === undefined ? undefined : (found ?? null),
            })
          : { state: "loading" },
        shownBinding: shown.current,
      })
    : ({ kind: "gone" } as const);
  // Approved from this page: it waits for the computer from this moment, not
  // from the next read.
  const [sent, setSent] = useState(false);
  const view: typeof read =
    sent && read.kind === "ask"
      ? { kind: "after", state: "queued", exitCode: null, durationMs: null }
      : read;

  // The key, typed here. It is cleared when Approve is pressed, whatever
  // follows, and whenever the page is left, hidden or stops asking for it.
  const [secret, setSecret] = useState("");
  useEffect(() => {
    const clear = () => setSecret("");
    window.addEventListener("pagehide", clear);
    return () => {
      window.removeEventListener("pagehide", clear);
      clear();
    };
  }, []);
  useEffect(() => {
    if (view.kind !== "ask") setSecret("");
  }, [view.kind]);

  const approveDoor = useApproveScriptOnce();
  const refuse = trpc.scriptOnce.refuse.useMutation();
  const stopper = trpc.scriptOnce.stop.useMutation();
  const [busy, setBusy] = useState<"approve" | "refuse" | "stop" | null>(null);
  const [note, setNote] = useState<string | null>(null);

  function refreshAll() {
    void utils.scriptOnce.invalidate();
  }

  async function approve(card: ScriptOnceCardFacts) {
    if (busy || secret === "") return;
    const key = secret;
    // Gone from the field and from this page's state before anything is sent.
    setSecret("");
    setBusy("approve");
    setNote(null);
    try {
      await approveDoor.mutateAsync({
        jobId: card.id,
        // Exactly what the card shown carried.
        binding: card.binding,
        secret: key,
      });
      setSent(true);
    } catch (err) {
      if (redirectToLoginIfUnauthorized(err as TrpcErrorLike)) return;
      if (err instanceof PresenceDeclined) setNote(t("error.declined"));
      else if (isChangedSinceShown(err)) {
        // Not the card that was read: never approve it unread.
        shown.current = "changed";
      } else if (isGone(err)) setNote(t("answered.body"));
      else {
        const code = reasonCodeOf(err);
        setNote(
          code === "bad_key"
            ? t("error.badKey")
            : code === "no_vault"
              ? t("error.noVault")
              : code === "computer_off"
                ? t("error.computerOff")
                : code === "not_signed_in"
                  ? t("error.signedIn")
                  : // Anything else: the answer may have been lost on its
                    // way back. Say so, and read where the request stands.
                    t("error.lost")
        );
      }
    } finally {
      // The call's input is not kept by the mutation either.
      approveDoor.reset();
      setBusy(null);
      refreshAll();
    }
  }

  async function turnDown(card: ScriptOnceCardFacts) {
    if (busy) return;
    setSecret("");
    setBusy("refuse");
    setNote(null);
    try {
      await refuse.mutateAsync({ jobId: card.id });
    } catch (err) {
      if (redirectToLoginIfUnauthorized(err as TrpcErrorLike)) return;
      setNote(t("error.refuseFailed"));
    } finally {
      setBusy(null);
      refreshAll();
    }
  }

  async function stop() {
    if (busy) return;
    setBusy("stop");
    setNote(null);
    try {
      const r = (await stopper.mutateAsync({ jobId })) as {
        state?: string;
      };
      setNote(r.state === "stopped" ? t("stop.done") : t("stop.asked"));
    } catch (err) {
      if (redirectToLoginIfUnauthorized(err as TrpcErrorLike)) return;
      setNote(t("error.stopFailed"));
    } finally {
      setBusy(null);
      refreshAll();
    }
  }

  async function readAgain() {
    // Until the fresh read is in, the card held here is not the one to show.
    shown.current = "reading";
    setNote(null);
    void status.refetch();
    const fresh = await awaiting.refetch();
    const card = (fresh.data as ScriptOnceCardFacts[] | undefined)?.find(
      (c) => c.id === jobId
    );
    shown.current = card?.binding ?? null;
    if (card) seen.current = card;
    refreshAll();
  }

  const frame = { podHost, identity, width: "md" as const };

  if (view.kind === "loading") {
    return (
      <ReceiverShell {...frame}>
        <CardBody className="px-5 py-6 sm:px-7">
          <p role="status" className="type-caption text-foreground/65">
            {t("loading")}
          </p>
        </CardBody>
      </ReceiverShell>
    );
  }

  if (view.kind === "failed") {
    return (
      <ReceiverShell {...frame}>
        <CardBody className="px-5 py-6 sm:px-7">
          <ResourceRowError
            message={t("failed")}
            onRetry={() => {
              void status.refetch();
              void awaiting.refetch();
            }}
          />
        </CardBody>
      </ReceiverShell>
    );
  }

  if (view.kind === "gone") {
    return (
      <ReceiverShell {...frame}>
        <CardBody className="gap-2 px-5 py-6 sm:px-7">
          <h1 className="font-heading type-title font-medium">
            {t("gone.title")}
          </h1>
          <p className="type-caption text-foreground/70">{t("gone.body")}</p>
        </CardBody>
      </ReceiverShell>
    );
  }

  if (view.kind === "changed") {
    return (
      <ReceiverShell {...frame}>
        <CardBody className="gap-3 px-5 py-6 sm:px-7">
          <h1 className="font-heading type-title font-medium">
            {t("changed.title")}
          </h1>
          <p role="alert" className="type-caption text-foreground/80">
            {t("changed.body")}
          </p>
          {/* No Approve here: only a fresh read, which draws the card again. */}
          <Button
            variant="bordered"
            className={`${DECISION_VERB} w-full self-start sm:w-auto`}
            onPress={() => void readAgain()}
          >
            {t("readAgain")}
          </Button>
        </CardBody>
      </ReceiverShell>
    );
  }

  if (view.kind === "after") {
    const card = seen.current;
    const computer =
      card?.computer.name ?? t("after.computerFallback");
    const secs = seconds(view.durationMs);
    const body =
      view.state === "queued"
        ? t("after.queued.body", { computer })
        : view.state === "running"
          ? t("after.running.body", { computer })
          : view.state === "succeeded"
            ? secs
              ? t("after.succeeded.bodyTimed", { computer, seconds: secs })
              : t("after.succeeded.body", { computer })
            : view.state === "failed"
              ? view.exitCode !== null
                ? t("after.failed.bodyCode", {
                    computer,
                    code: view.exitCode,
                  })
                : t("after.failed.body", { computer })
              : view.state === "refused"
                ? t("after.refused.body")
                : t("after.expired.body");
    return (
      <ReceiverShell {...frame}>
        <CardBody className="gap-3 px-5 py-6 sm:px-7">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h1 className="font-heading type-title font-medium">
              {t(`after.${view.state}.title`)}
            </h1>
            <StatusPill
              kind={AFTER_TONE[view.state]}
              label={t(`state.${view.state}`)}
            />
          </div>
          {/* Said when it changes, not only drawn. */}
          <p role="status" className="type-caption text-foreground/85">
            {body}
          </p>
          {note ? (
            <p role="alert" className="type-meta text-foreground/80">
              {note}
            </p>
          ) : null}
          {view.state === "queued" || view.state === "running" ? (
            <div className="flex flex-col gap-2">
              <p className="type-meta text-foreground/70">
                {view.state === "queued" ? t("stop.queued") : t("stop.running")}
              </p>
              <Button
                variant="bordered"
                className={`${DECISION_VERB} w-full sm:w-auto sm:self-start`}
                isDisabled={busy !== null}
                isLoading={busy === "stop"}
                onPress={() => void stop()}
              >
                {busy === "stop" ? t("stopping") : t("stop")}
              </Button>
            </div>
          ) : null}
          <p className="type-meta text-foreground/65">{t("after.agentLearns")}</p>
        </CardBody>
      </ReceiverShell>
    );
  }

  // view.kind === "ask": the card, for this binding.
  const card = view.card;
  // English draws the pod's own sentences; another language, the catalog's.
  const limitText = locale === "en" ? card.honestLimit : t("limit.text");
  const touchesNote = locale === "en" ? card.touchesNote : t("touches.note");
  const computer = card.computer.name ?? t("title.computer");
  const byApiKey = card.askedBy.id === null;
  const reading = readScript(card.script);
  const canApprove = secret !== "" && busy === null;

  return (
    <ReceiverShell
      {...frame}
      requested={
        <span className="type-meta text-foreground/65">
          {t("expires", { time: formatTimeOfDay(card.expiresAt) })}
        </span>
      }
    >
      <CardBody className="gap-5 px-5 py-6 sm:px-7 sm:py-8">
        <header className="flex flex-col gap-1">
          <h1 className="font-heading type-title font-medium">
            {byApiKey
              ? t("title.apiKey")
              : t("title", { who: card.askedBy.name })}
          </h1>
          <p className="type-caption text-foreground/80">
            {t("title.on", { computer })}
          </p>
          {byApiKey ? (
            <p className="type-meta text-foreground/70">{t("apiKeyNote")}</p>
          ) : null}
        </header>

        <Section id="so-purpose" title={t("purposeTitle")}>
          {/* The agent's own words, quoted as such: plain text, never a link,
              never in the pod's voice. */}
          <figure className="flex flex-col gap-1">
            <figcaption className="type-meta text-foreground/65">
              {byApiKey
                ? t("purposeBy.apiKey")
                : t("purposeBy", { who: card.askedBy.name })}
            </figcaption>
            <blockquote className="border-l-2 border-foreground/15 pl-3 type-caption text-foreground/90 [overflow-wrap:anywhere]">
              {card.purpose}
            </blockquote>
          </figure>
          {card.whereToFind ? (
            <p className="type-meta text-foreground/70 [overflow-wrap:anywhere]">
              {t("whereToFind", { where: card.whereToFind })}
            </p>
          ) : null}
        </Section>

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 type-meta">
          <dt className="text-foreground/65">{t("computer")}</dt>
          <dd className="min-w-0 break-words font-medium">{computer}</dd>
          <dt className="text-foreground/65">{t("computerId")}</dt>
          <dd className="min-w-0 break-all font-mono text-xs">
            {card.computer.id}
          </dd>
          <dt className="text-foreground/65">{t("runsAs")}</dt>
          <dd className="min-w-0 break-words font-medium">
            {card.computer.seat ?? t("runsAs.none")}
          </dd>
          <dt className="text-foreground/65">{t("limit")}</dt>
          <dd className="font-medium">
            {t("limit.value", { seconds: card.timeoutSeconds })}
          </dd>
          <dt className="text-foreground/65">{t("logins")}</dt>
          <dd
            data-script-once-logins={card.useMyLogins ? "yes" : "no"}
            className={`min-w-0 break-words ${card.useMyLogins ? "font-semibold" : "font-medium"}`}
          >
            {card.useMyLogins ? t("logins.yes") : t("logins.no")}
          </dd>
          <dt className="text-foreground/65">
            {/* Which program runs it. */}
            {t("program", { interpreter: card.interpreter })}
          </dt>
          <dd className="min-w-0 break-words text-foreground/80">
            {t("keyName", { name: card.envName })}
          </dd>
        </dl>

        <Section id="so-script" title={t("scriptTitle")}>
          <p className="type-meta text-foreground/70">{t("scriptHint")}</p>
          <p data-script-once-lines="" className="type-meta font-medium">
            {t("scriptLines", { n: reading.lines.length })}
          </p>
          {reading.spaceRuns.length + reading.blankRuns.length > 0 ? (
            <div data-script-once-runs="" className="flex flex-col gap-0.5">
              <p className="type-meta font-medium">{t("runs.title")}</p>
              <ul className="list-disc pl-5 type-meta text-foreground/85">
                {reading.spaceRuns.map((r) => (
                  <li key={`s${r.line}-${r.count}`}>
                    {t("runs.spaces", { line: r.line, count: r.count })}
                  </li>
                ))}
                {reading.blankRuns.map((r) => (
                  <li key={`b${r.from}`}>
                    {t("runs.blank", {
                      from: r.from,
                      to: r.to,
                      count: r.count,
                    })}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {/* The whole script, as filed. Long lines wrap and nothing is cut,
              folded or scrolled away: the page itself carries its end, so
              Approve below is below ALL of it. Numbered, so a line can be
              named. */}
          <ol
            aria-label={t("scriptLabel", { n: reading.lines.length })}
            data-script-once-script=""
            className="list-none rounded-md bg-foreground/[0.06] p-3 font-mono text-xs leading-relaxed text-foreground ring-1 ring-inset ring-foreground/10"
          >
            {reading.lines.map((line) => (
              <li
                key={line.n}
                data-line={line.n}
                className="flex min-h-[1.4em] gap-3"
              >
                <span
                  aria-hidden
                  className="w-8 shrink-0 select-none text-right text-foreground/50"
                >
                  {line.n}
                </span>
                <code className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] [tab-size:4]">
                  {line.parts.map((part, i) =>
                    part.longSpaces ? (
                      <mark
                        key={i}
                        data-long-spaces=""
                        className="rounded-sm bg-warning/40 text-foreground underline decoration-dotted"
                      >
                        {part.text}
                      </mark>
                    ) : (
                      part.text
                    )
                  )}
                </code>
              </li>
            ))}
          </ol>
        </Section>

        <Section id="so-touches" title={t("touchesTitle")}>
          {card.touches.length > 0 ? (
            <ul className="flex flex-col gap-0.5 font-mono text-xs">
              {card.touches.map((x, i) => (
                <li key={`${i}-${x}`} className="break-all">
                  {x}
                </li>
              ))}
            </ul>
          ) : (
            <p className="type-meta text-foreground/70">{t("touchesNone")}</p>
          )}
          <p className="type-meta text-foreground/70">{touchesNote}</p>
        </Section>

        <section
          aria-labelledby="so-limit"
          className="flex flex-col gap-1.5 rounded-lg bg-foreground/[0.04] p-3 ring-1 ring-inset ring-foreground/15"
        >
          <h2
            id="so-limit"
            className="flex items-center gap-2 type-caption font-medium text-foreground"
          >
            <ShieldAlert
              aria-hidden
              className="h-4 w-4 shrink-0 text-foreground/70"
              strokeWidth={1.75}
            />
            {t("limitTitle")}
          </h2>
          {/* In full, with no click: it is read before the verbs. */}
          <p data-script-once-limit="" className="type-meta text-foreground/90">
            {limitText}
          </p>
        </section>

        <Section id="so-key" title={t("keyTitle")}>
          <NewSecretInput
            label={t("keyLabel")}
            visibleLabel
            keepFromManagers
            value={secret}
            onValueChange={setSecret}
            isDisabled={busy !== null}
            description={secret === "" ? t("keyEmpty") : t("keyHint")}
          />
        </Section>

        {note ? (
          <p role="alert" className="type-meta text-foreground/90">
            {note}
          </p>
        ) : null}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            color="primary"
            className={`${DECISION_VERB} w-full sm:w-auto`}
            isDisabled={!canApprove}
            isLoading={busy === "approve"}
            onPress={() => void approve(card)}
          >
            {busy === "approve" ? t("approving") : t("approve")}
          </Button>
          <Button
            variant="bordered"
            className={`${DECISION_VERB} w-full sm:w-auto`}
            isDisabled={busy !== null}
            isLoading={busy === "refuse"}
            onPress={() => void turnDown(card)}
          >
            {busy === "refuse" ? t("refusing") : t("refuse")}
          </Button>
        </div>
      </CardBody>
    </ReceiverShell>
  );
}
