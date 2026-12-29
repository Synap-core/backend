"use client";

/**
 * The Review of a request to widen an EXISTING key (page grammar: Review;
 * design 8a6437cb §5 variant 5A). Header (who needs what, on which key, its
 * status) → the change first (each permission with its level mark) → why
 * (its refusals, its agent's words as a quote) → what happens if you allow →
 * the decision bar: Allow (the one primary), Allow less… and Not now.
 *
 *  - The decision bar is the Review pages' one bar (`DecisionFooter`, pinned
 *    with `DECISION_BAR_PIN`, like a proposal's): on the card's own surface
 *    under a hairline, never a box inside the card, its verbs one size
 *    (`DECISION_VERB`), primary first (founder, 29 Nov 2026).
 *  - The change shows 5 lines, then "Show all N" opens the rest in place.
 *  - Allow widens the key in place, exactly what is still missing
 *    (`access.requests.allow`, with the proof of presence). It raises the
 *    computer's limit only when the page said so above (`raiseComputer` =
 *    the preview's `ceilingRaise`): nothing is saved unseen.
 *  - Allow less… opens the Change dialog at the levels Allow would give and
 *    saves through the same door with the levels chosen.
 *  - Status drives every word (`requestView`): decided, already allowed or a
 *    key that ended has no Allow; proposed says nothing changed yet.
 *  - A request that cannot be read is a failure with Retry, never an Allow
 *    on an unread request; NOT_FOUND (another person's, or a wrong link) is
 *    said as such, like the key request page.
 */

import { Button, CardBody } from "@heroui/react";
import { Bot, Monitor } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { isUuid } from "../../../../lib/format";
import { navHref } from "../../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { ReceiverShell } from "../../../_lib/receiver-shell";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { AccessLevelMark } from "../../../_lib/access/level-mark";
import { useAllowAccessRequest } from "../../../_lib/presence/use-sensitive-actions";
import {
  typedDetail,
  type DecisionError,
} from "../../../_lib/receipt/decision-receipt";
import {
  DECISION_BAR_PIN,
  DECISION_VERB,
  DecisionFooter,
} from "../../../_lib/request/decision-footer";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import {
  AccessEditor,
  type AccessChangeOutcome,
  type AccessEditorSubmit,
} from "../../../_lib/access/access-editor";
import { useHolderAccess } from "../../../_lib/access/access-summary";
import { AGENT_ACCESS_CATALOGS } from "../../../_lib/access/agent-access-copy";
import { allowLessPresets } from "../../../_lib/access/allow-less-presets";
import { AccessRequestVerbs } from "../../../_lib/access/request-verbs";
import type { AccessReadingLike } from "../../../_lib/access/access-view";
import {
  allowAnswerOf,
  allowPendingProposalId,
  lessRaiseSentences,
  requestView,
  shownOf,
  type AccessRequestLike,
  type DoorSentence,
} from "../../../_lib/access/request-view";
import { ResourceRowError } from "../../../(admin)/components/resource-row";

/** A name that opens its page (the holder, the key); plain text without one. */
function Door({ href, children }: { href: string | null; children: string }) {
  return href ? (
    <Link
      href={href}
      className="rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {children}
    </Link>
  ) : (
    <span className="font-medium">{children}</span>
  );
}

function WithDoor({
  sentence,
  door,
}: {
  sentence: DoorSentence;
  door: ReactNode;
}) {
  return (
    <>
      {sentence.before}
      {door}
      {sentence.after}
    </>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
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

export function AccessRequestReview({
  requestId,
  podHost,
  identity,
}: {
  requestId: string;
  podHost?: string;
  identity?: string;
}) {
  const t = useT(ACCESS_CATALOGS);
  const ta = useT(AGENT_ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const wellFormed = isUuid(requestId);
  const request = trpc.access.requests.get.useQuery(
    { id: requestId },
    { retry: false, enabled: wellFormed }
  );
  const utils = trpc.useUtils();
  // With the proof of presence: Allow widens a credential.
  const allowDoor = useAllowAccessRequest();
  const dismiss = trpc.access.requests.dismiss.useMutation();
  const [busy, setBusy] = useState<"allow" | "dismiss" | null>(null);
  const [error, setError] = useState<{
    title: string;
    detail?: string;
  } | null>(null);
  // Allow answered `proposed`: nothing has changed yet, or (keyChanged) the
  // key has it and its agent's limit waits.
  const [proposed, setProposed] = useState<{
    proposalId: string | null;
    keyChanged: boolean;
  } | null>(null);
  // What was shown when "Allow less…" opened (a refetch never moves it).
  const [editing, setEditing] = useState<ReturnType<typeof shownOf> | null>(
    null
  );
  // "Show all N": the rest of the change, opened in place.
  const [allLines, setAllLines] = useState(false);

  useEffect(() => {
    if (request.error) redirectToLoginIfUnauthorized(request.error);
  }, [request.error]);

  const data = request.data as AccessRequestLike | undefined;
  const view = data ? requestView(t, data, locale) : null;
  // "Allow less…" opens the key's own reading in the Change dialog.
  const keyAccess = useHolderAccess(
    data && view?.actions.allowLess ? { kind: "key", id: data.key.id } : null
  );

  function refresh() {
    void utils.access.invalidate();
    void utils.signals.invalidate();
    void utils.apiKeys.list.invalidate();
  }

  function failed(err: unknown, title: string) {
    const e = err as DecisionError;
    if (redirectToLoginIfUnauthorized(e)) return;
    setError({ title, detail: typedDetail(e) });
    // What the pod refused may have moved (decided elsewhere, a key ended).
    void request.refetch();
  }

  async function allowWith(
    args: Partial<AccessEditorSubmit>,
    shown = data ? shownOf(data) : null
  ): Promise<AccessChangeOutcome> {
    // Nothing shown, nothing to allow (the verbs are drawn from `data`).
    if (!shown) throw new Error("The request has not been read yet.");
    const out = await allowDoor.mutateAsync({
      id: requestId,
      shown: {
        ...shown,
        ...(args.areasRaised ? { areas: args.areasRaised } : {}),
      },
      ...(args.levels && Object.keys(args.levels).length > 0
        ? { levels: args.levels }
        : {}),
      ...(args.raiseComputer ? { raiseComputer: true } : {}),
    });
    if (out.status === "proposed")
      setProposed({
        proposalId: allowPendingProposalId(out),
        keyChanged: allowAnswerOf(out) === "partly",
      });
    refresh();
    return {
      status: out.status === "proposed" ? "proposed" : "applied",
      proposalId: allowPendingProposalId(out),
      rewiden: out.change?.rewiden ?? null,
    };
  }

  async function allow() {
    if (!view || busy) return;
    setBusy("allow");
    setError(null);
    try {
      // The computer's limit rises only when the page said so above.
      await allowWith({ raiseComputer: view.raiseComputer });
    } catch (err) {
      failed(err, t("access.request.failed"));
    } finally {
      setBusy(null);
    }
  }

  async function notNow() {
    if (busy) return;
    setBusy("dismiss");
    setError(null);
    try {
      await dismiss.mutateAsync({ id: requestId });
      refresh();
    } catch (err) {
      failed(err, t("access.request.dismissFailed"));
    } finally {
      setBusy(null);
    }
  }

  function openAllowLess() {
    setError(null);
    if (keyAccess.data && data) setEditing(shownOf(data));
    else {
      setError({ title: t("access.panel.loadFailed") });
      void keyAccess.refetch();
    }
  }

  if (wellFormed && request.isLoading) {
    return (
      <ReceiverShell podHost={podHost} identity={identity} width="md">
        <CardBody className="px-7 py-6">
          <p role="status" className="type-caption text-foreground/65">
            {t("access.request.loading")}
          </p>
        </CardBody>
      </ReceiverShell>
    );
  }

  if (!wellFormed || request.isError || !data || !view) {
    const missing = !wellFormed || request.error?.data?.code === "NOT_FOUND";
    return (
      <ReceiverShell podHost={podHost} identity={identity} width="md">
        <CardBody className="gap-2 px-7 py-6">
          {missing ? (
            <>
              <h1 className="font-heading type-title font-medium">
                {t("access.request.notFound.title")}
              </h1>
              <p className="type-caption text-foreground/70">
                {t("access.request.notFound.body")}
              </p>
            </>
          ) : (
            <ResourceRowError
              message={t("access.request.loadFailed")}
              onRetry={() => void request.refetch()}
            />
          )}
        </CardBody>
      </ReceiverShell>
    );
  }

  const HolderIcon = data.holder.kind === "computer" ? Monitor : Bot;
  const bar = !proposed && (view.actions.allow || view.actions.notNow);

  return (
    <ReceiverShell
      podHost={podHost}
      identity={identity}
      requested={
        <span className="type-meta text-foreground/65">{view.filed}</span>
      }
      width="md"
      pinsBar={bar}
    >
      <CardBody className="gap-5 px-7 py-8">
        <header className="flex flex-col gap-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h1 className="flex min-w-0 items-start gap-2 font-heading type-title font-medium">
              <HolderIcon
                aria-hidden
                className="mt-1 h-4 w-4 shrink-0 text-foreground/60"
                strokeWidth={1.75}
              />
              <span className="min-w-0">
                <WithDoor
                  sentence={view.title}
                  door={<Door href={view.holder.href}>{view.holder.name}</Door>}
                />
              </span>
            </h1>
            <StatusPill kind={view.chip.kind} label={view.chip.label} />
          </div>
          <p className="type-meta text-foreground/70">
            <WithDoor
              sentence={view.onKey}
              door={<Door href={view.key.href}>{view.key.name}</Door>}
            />
          </p>
        </header>

        <Section
          id="access-request-change"
          title={t("access.request.change.title")}
        >
          <ul id="access-request-lines" className="flex flex-col gap-1">
            {(allLines ? view.lines : view.lines.slice(0, view.shown)).map(
              (line) => (
                <li
                  key={line.key}
                  data-level={line.level}
                  className="flex flex-wrap items-center gap-x-3 gap-y-0.5 type-meta"
                >
                  <span aria-hidden className="text-foreground/55">
                    +
                  </span>
                  <span className="inline-flex min-w-24 items-center">
                    <AccessLevelMark level={line.level} locale={locale} />
                  </span>
                  <span className="font-medium text-foreground">
                    {line.noun}
                  </span>
                  {line.detail ? (
                    <span className="text-foreground/60">{line.detail}</span>
                  ) : null}
                </li>
              )
            )}
          </ul>
          {view.showAll && !allLines ? (
            <Button
              variant="light"
              size="sm"
              radius="md"
              className="self-start text-foreground/70"
              aria-expanded={false}
              aria-controls="access-request-lines"
              onPress={() => setAllLines(true)}
            >
              {view.showAll}
            </Button>
          ) : null}
        </Section>

        <Section id="access-request-why" title={t("access.request.why.title")}>
          {view.why.map((s, i) => (
            <p key={i} className="type-meta text-foreground/85">
              {s}
            </p>
          ))}
          {view.quote ? (
            <figure className="flex flex-col gap-1">
              <figcaption className="type-meta text-foreground/65">
                {view.quote.by}
              </figcaption>
              <blockquote className="border-l-2 border-foreground/15 pl-3 type-meta text-foreground/85">
                {view.quote.text}
              </blockquote>
            </figure>
          ) : null}
        </Section>

        {view.effect.length > 0 && !proposed ? (
          <Section
            id="access-request-effect"
            title={t("access.request.effect.title")}
          >
            {view.effect.map((s, i) => (
              <p key={i} className="type-meta text-foreground/85">
                {s}
              </p>
            ))}
          </Section>
        ) : null}

        {view.outcome ? (
          <p role="status" className="type-caption text-foreground/80">
            {view.outcome}
          </p>
        ) : null}

        {proposed ? (
          /* What was decided takes the bar's place, as on a proposal. */
          <DecisionFooter
            className={DECISION_BAR_PIN}
            verbs={
              <div
                role="status"
                className="flex flex-wrap items-center gap-x-3 gap-y-2"
              >
                <p className="type-meta text-foreground">
                  {proposed.keyChanged && data
                    ? t("access.request.partly", { key: data.key.name })
                    : t("access.request.proposed")}
                </p>
                {proposed.proposalId ? (
                  <Button
                    as={Link}
                    href={navHref("review", { focus: proposed.proposalId })}
                    variant="bordered"
                    className={DECISION_VERB}
                  >
                    {t("access.editor.review")}
                  </Button>
                ) : null}
              </div>
            }
          />
        ) : null}

        {bar ? (
          <DecisionFooter
            className={`sticky ${DECISION_BAR_PIN}`}
            verbs={
              <>
                {error ? (
                  <div role="alert" className="flex flex-col gap-0.5">
                    <p className="type-meta text-danger">{error.title}</p>
                    {error.detail ? (
                      <p className="type-meta text-foreground/70">
                        {error.detail}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <AccessRequestVerbs
                  actions={view.actions}
                  busy={busy}
                  labels={{
                    allow: t("access.request.allow"),
                    allowLess: t("access.request.allowLess"),
                    notNow: t("access.request.notNow"),
                  }}
                  onAllow={() => void allow()}
                  onAllowLess={openAllowLess}
                  onNotNow={() => void notNow()}
                />
              </>
            }
          />
        ) : null}
      </CardBody>

      {editing && keyAccess.data && data.preview ? (
        <AccessEditor
          reading={keyAccess.data as AccessReadingLike}
          initialLevels={{ ...data.preview.levels }}
          submit={async (args) => {
            try {
              return await allowWith(args, editing);
            } catch (err) {
              // The page says why, over the request as it is now.
              setEditing(null);
              failed(err, t("access.request.failed"));
              throw err;
            }
          }}
          raisesToo={(changed, areasRaised) =>
            lessRaiseSentences(
              t,
              data.preview?.ceilingRaise ?? null,
              changed,
              areasRaised,
              locale
            )
          }
          onClose={() => setEditing(null)}
          presets={allowLessPresets(ta, data.preview.levels, {
            // An app's key (its reading says its access is changed on the
            // app's page): What it asks for plus Customise only.
            app:
              (keyAccess.data as AccessReadingLike).changeDoor === "app-page",
          })}
        />
      ) : null}
    </ReceiverShell>
  );
}
