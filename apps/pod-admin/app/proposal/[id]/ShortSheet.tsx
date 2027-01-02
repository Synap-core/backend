"use client";

/**
 * The confirm window's short view: who asked, what happens, one button
 * (founder decision b6c627c9; drawing 4792c048). The same decision as the
 * whole review, through the same door (`useProposalDecision`, with the proof
 * of presence when the pod asks for one) and the same hand-back
 * (`SheetOutcome`).
 *
 *  - The button works once what it approves has been on screen for
 *    {@link READ_MS}; anything new on screen starts that time again.
 *  - The approval names the revision drawn here. When the pod refuses it, the
 *    request is read again and what it now says is drawn, to decide again.
 *  - Close is no answer: the app hears `closed`, the request goes on waiting.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button, CardBody } from "@heroui/react";
import { ChevronDown } from "lucide-react";
import { resolveRecordKind } from "@synap-core/types/vocabulary";
import { useConsoleLocale } from "../../../lib/i18n/locale-provider";
import { ReceiverShell } from "../../_lib/receiver-shell";
import { SlowAnswer } from "../../_lib/request/slow-answer";
import { proposalPageT } from "./copy";
import { SheetOutcome } from "./SheetOutcome";
import {
  leaveHandoff,
  performHandoff,
  revisionChanged,
  type SheetParams,
  type SheetTargetRead,
} from "./sheet-model";
import {
  restoreUntil,
  type DeleteFacts,
  type SendFacts,
  type ShortSheetFacts,
} from "./short-sheet-model";
import { useProposalDecision } from "./use-proposal-decision";

/** How long what is approved is on screen before the button works. */
export const READ_MS = 700;
/** How long after `window.close()` the window is given to go away. */
const CLOSE_GRACE_MS = 300;

/** True once `key`'s content has been visible for {@link READ_MS}. */
function useReadOnScreen(key: string): boolean {
  const [read, setRead] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      timer = setTimeout(() => setRead(key), READ_MS);
    };
    start();
    document.addEventListener("visibilitychange", start);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", start);
    };
  }, [key]);
  return read === key;
}

/** Is part of the text, or of the page, still below what is on screen? */
function useMoreBelow(key: string) {
  const text = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const el = text.current;
    const inText = !!el && el.scrollHeight - el.scrollTop - el.clientHeight > 4;
    const onPage =
      !!end.current &&
      !!bar.current &&
      end.current.getBoundingClientRect().top >
        bar.current.getBoundingClientRect().top + 4;
    setMore(inText || onPage);
  }, []);
  useEffect(() => {
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [measure, key]);
  return { text, end, bar, more, measure };
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-foreground/70">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </>
  );
}

const ROWS =
  "grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 type-caption";

function Recipient({ r }: { r: SendFacts["to"][number] }) {
  return <>{[r.name, r.address].filter(Boolean).join(", ")}</>;
}

function SendRows({
  facts,
  onToggle,
}: {
  facts: SendFacts;
  onToggle: () => void;
}) {
  const t = proposalPageT();
  return (
    <dl className={ROWS}>
      <Row label={t("shortSheet.to")}>
        {facts.to.length === 1 ? (
          <Recipient r={facts.to[0]!} />
        ) : (
          <details className="group" onToggle={onToggle}>
            <summary className="-my-3 flex min-h-11 cursor-pointer list-none items-center gap-1 font-medium [&::-webkit-details-marker]:hidden">
              {t("shortSheet.toMany", { n: facts.to.length })}
              <ChevronDown
                aria-hidden
                className="h-4 w-4 motion-safe:transition-transform group-open:rotate-180"
              />
            </summary>
            <ul className="mt-2 flex flex-col gap-1">
              {facts.to.map((r, i) => (
                <li key={`${i}:${r.address}`} className="break-words">
                  <Recipient r={r} />
                </li>
              ))}
            </ul>
          </details>
        )}
      </Row>
      {facts.service && <Row label={t("shortSheet.on")}>{facts.service}</Row>}
      <Row label={t("shortSheet.from")}>{facts.account}</Row>
      {facts.subject && (
        <Row label={t("shortSheet.subject")}>{facts.subject}</Row>
      )}
      {facts.links.length > 0 && (
        <Row label={t("shortSheet.links")}>
          <ul className="flex flex-col gap-1">
            {facts.links.map((link) => (
              <li key={link} className="break-all">
                {link}
              </li>
            ))}
          </ul>
        </Row>
      )}
    </dl>
  );
}

function DeleteRows({ facts }: { facts: DeleteFacts }) {
  const t = proposalPageT();
  const locale = useConsoleLocale();
  const { goes, restore } = facts;
  const parts = [
    goes.versions ? t("shortSheet.versions") : null,
    goes.fields > 0 ? t("removal.fields", { n: goes.fields }) : null,
    goes.links > 0 ? t("removal.links", { n: goes.links }) : null,
    goes.document ? t("removal.document") : null,
    goes.roles.length > 0
      ? t("removal.roles", {
          n: goes.roles.length,
          names: goes.roles.join(", "),
        })
      : null,
  ].filter((part): part is string => part !== null);
  return (
    <dl className={ROWS}>
      {facts.recordKind && (
        <Row label={t("shortSheet.kind")}>
          {resolveRecordKind(facts.recordKind, locale)}
        </Row>
      )}
      <Row label={t("shortSheet.with")}>
        {parts.length > 0 ? parts.join(", ") : t("shortSheet.withNothing")}
      </Row>
      <Row label={t("shortSheet.restore")}>
        {!restore
          ? t("shortSheet.restore.no")
          : restore.days === null
            ? t("shortSheet.restore.always")
            : t("shortSheet.restore.until", {
                date: restoreUntil(restore.days, locale),
              })}
      </Row>
    </dl>
  );
}

function firstLine(facts: SendFacts): string | null {
  if (facts.firstTo === 0) return null;
  const t = proposalPageT();
  if (facts.kind === "message") return t("shortSheet.first.person");
  return facts.to.length === 1
    ? t("shortSheet.first.address")
    : t("shortSheet.first.addresses", { n: facts.firstTo });
}

export function ShortSheet({
  proposalId,
  revertable,
  decidedBy,
  facts,
  status,
  decided,
  sheet,
  target,
  podHost,
  identity,
  onDecided,
  onNotDecided,
  onReady,
  onSeeAll,
}: {
  proposalId: string;
  revertable: boolean | null;
  decidedBy: string | null;
  facts: ShortSheetFacts;
  status: string;
  /** The person decided in this window. */
  decided: boolean;
  sheet: SheetParams;
  target: SheetTargetRead;
  podHost?: string;
  identity?: string;
  onDecided: () => void;
  /** A press ended with no decision: the request is to be read again. */
  onNotDecided: () => void;
  /** The short view is drawn and its button works. */
  onReady: () => void;
  onSeeAll: () => void;
}) {
  const t = proposalPageT();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);

  const key = JSON.stringify(facts);
  const read = useReadOnScreen(key);
  const below = useMoreBelow(key);
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => {
    if (read) ready.current();
  }, [read]);

  // The revision first drawn here: a later one is a change to read again.
  const [firstRevision] = useState(facts.revision);
  const changed =
    !decided &&
    (facts.revision !== firstRevision ||
      revisionChanged(sheet.expectedRevision, facts.revision));

  const settled = useRef(false);
  const decision = useProposalDecision(
    proposalId,
    () => {
      settled.current = true;
      onDecided();
    },
    { expectedRevision: facts.revision, revertable }
  );
  const wasApproving = useRef(false);
  const notDecided = useRef(onNotDecided);
  notDecided.current = onNotDecided;
  useEffect(() => {
    if (wasApproving.current && !decision.approving && !settled.current)
      notDecided.current();
    wasApproving.current = decision.approving;
  }, [decision.approving]);

  const [stuckOpen, setStuckOpen] = useState(false);
  const close = () => {
    const did = performHandoff(
      leaveHandoff({
        id: proposalId,
        target,
        returnTo: sheet.returnTo,
        state: sheet.state,
      }),
      window
    );
    if (did === "none") window.close();
    setTimeout(() => {
      if (!window.closed) setStuckOpen(true);
    }, CLOSE_GRACE_MS);
  };

  const deletes = facts.kind === "delete";
  const first = deletes ? null : firstLine(facts);
  return (
    <ReceiverShell
      podHost={podHost}
      identity={identity}
      width="sm"
      pinsBar
      dense
    >
      <CardBody
        data-short-sheet={facts.kind}
        className="gap-3 overflow-visible rounded-large bg-content1 px-5 pb-0 pt-3"
      >
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 break-words type-caption text-foreground/75">
            {t("shortSheet.askedBy", { app: facts.app })}
          </p>
          <Button
            variant="light"
            className="-mr-3 min-h-11 shrink-0 px-3"
            isDisabled={decision.busy || decided}
            onPress={close}
            data-short-close=""
          >
            {t("shortSheet.close")}
          </Button>
        </div>
        <h1
          ref={title}
          tabIndex={-1}
          className="break-words font-heading type-title font-medium leading-tight tracking-tight text-foreground outline-none"
        >
          {deletes
            ? t("shortSheet.title.delete", { name: facts.name })
            : t(
                facts.kind === "email"
                  ? "shortSheet.title.email"
                  : "shortSheet.title.message"
              )}
        </h1>
        {changed && (
          <p role="status" className="type-caption font-medium text-warning">
            {t("confirmSheet.changed")}
          </p>
        )}
        {deletes ? (
          <DeleteRows facts={facts} />
        ) : (
          <SendRows facts={facts} onToggle={below.measure} />
        )}
        {first && (
          <p
            data-short-first=""
            className="type-caption font-medium text-warning"
          >
            {first}
          </p>
        )}
        {!deletes && (
          <div
            ref={below.text}
            role="region"
            aria-label={t("shortSheet.text")}
            tabIndex={0}
            onScroll={below.measure}
            className="max-h-[38vh] min-h-16 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words rounded-lg bg-foreground/[0.04] px-3.5 py-3 type-body leading-relaxed text-foreground"
          >
            {facts.text}
          </div>
        )}
        <div ref={below.end} aria-hidden />
        <div
          ref={below.bar}
          className="sticky bottom-0 -mx-5 flex flex-col gap-1 rounded-b-large bg-content1 px-5 pb-3 pt-2"
        >
          {decided ? null : (
            <>
              {below.more && (
                <p
                  data-short-more=""
                  className="pb-1 text-center type-meta text-foreground/75"
                >
                  {t("shortSheet.more")}
                </p>
              )}
              <Button
                color={deletes ? "danger" : "primary"}
                className="min-h-12 w-full font-medium"
                isDisabled={!read || decision.busy}
                isLoading={decision.approving}
                onPress={() => decision.approve()}
                data-short-approve=""
              >
                {t(deletes ? "shortSheet.delete" : "shortSheet.send")}
              </Button>
              <Button
                variant="light"
                className="min-h-11 w-full text-foreground/75"
                isDisabled={decision.busy}
                onPress={onSeeAll}
                data-short-see-all=""
              >
                {t("shortSheet.seeAll")}
              </Button>
              <SlowAnswer proposalId={proposalId} sending={decision.sending} />
              <p role="status" className="type-caption text-foreground/75">
                {stuckOpen ? t("confirmSheet.close") : ""}
              </p>
            </>
          )}
          <SheetOutcome
            proposalId={proposalId}
            status={status}
            decided={decided}
            sheet={sheet}
            decidedBy={decidedBy}
          />
        </div>
      </CardBody>
    </ReceiverShell>
  );
}
