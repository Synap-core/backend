"use client";

/**
 * "1 proposed change" ON the object (wave 7 slice 4, design fe9803a4 §3.2 and
 * §3.3, founder F5 / F6): the changes waiting on a document, an entity or a
 * session, decided on its own page.
 *
 *   chip    `✎ 1 proposed change` (or `2 proposed changes · they overlap`)
 *           under the header; OMITTED when nothing waits; a failed read says
 *           so with Try again, never "nothing waits". On an entity it is the
 *           history line's own chip (`HistoryLine` `proposed`).
 *   open    the change drawn IN PLACE of the object's body, through the
 *           request page's own body (`ProposalReviewBody`, `place="object"`):
 *           the same layer (the document with its marks, the entity's
 *           fields, the session's outputs and criteria) and the same
 *           decision bar (`DecisionBar`, `proposals.approve` / `reject`).
 *           A text edit of a document and an entity's change are drawn
 *           INSIDE the object's view (`changeInViewOf`): the document with
 *           its marks, the entity's detail cell (handed `proposed` when it
 *           declared it) or its fields, one line saying who asked, the bar;
 *           no request frame around them.
 *           "Show as it is now" goes back to the object.
 *   itself  a page whose own editor draws the oldest change opens it by
 *           itself (`opensItself`; a document, founder 27 Dec 2026): the
 *           person's own toggle or close wins from then on.
 *   several one at a time, oldest first, never merged; a picker ("2 of 3")
 *           and the overlap said when two touch the same part.
 *   decided the panel closes, the object, the waiting list AND the request
 *           itself are read again: the change is part of the object, the
 *           chip counts what still waits. Where the bar was, ONE line says
 *           it ("Approved by you · Undo") until the page is left, whichever
 *           way the change was opened (the chip or `?change=`); no toast
 *           says it a second time (rule 89d5beaa), unless the request
 *           cannot be read again to draw that line.
 *   named   `?change=<id>`: where the request is drawn is decided by ITS OWN
 *           read (`proposals.get`), never by the waiting list alone. A list
 *           that has not caught up (a stale or failed read, the moment after
 *           a decision) must not draw a request that still waits ABOVE the
 *           object: that drew the page twice, its bar between them. Still
 *           undecided: drawn in place of the object, as
 *           the panel draws it. Decided earlier: nothing above the object
 *           on a page with a history line (the line holds its entry,
 *           `decidedChangeId` is the entry it opens on); on a page without
 *           one (a document, a session, a skill or rule) one line with a
 *           door to the request's details. While its read is asked again,
 *           nothing is guessed: a spinner.
 *
 * Reads: `proposals.list` by target, pending (`pendingChangesInput`, the
 * history line's read, so the two share one answer), then `proposals.get`
 * for the one shown (`useProposalReview`).
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Button, Spinner } from "@heroui/react";
import { ChevronLeft, ChevronRight, PenLine, RotateCw } from "lucide-react";
import {
  proposalRequesterParts,
  type ProposalRequesterFacts,
} from "@synap-core/types/proposals";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { trpc } from "../../../../lib/trpc";
import { formatRelative } from "@synap-core/types/value-format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import {
  ProposalReviewBody,
  useProposalReview,
} from "../../../proposal/[id]/ProposalReviewCard";
import { requestReadFailure } from "../../../proposal/[id]/request-read-failure";
import { RequestUnreadable } from "../../../proposal/[id]/RequestUnreadable";
import { PROPOSED_CHANGES_CATALOGS } from "./copy";
import { leaveBy } from "../content/leave-holds";
import { showReceipt } from "../../receipt/decision-receipt-toast";
import {
  OpenChangeProvider,
  type OpenChangeInPlace,
} from "./open-change-context";
import {
  invalidateAfterDecision,
  oldestFirst,
  openedChange,
  overlapping,
  pendingChangesInput,
  shownChange,
  type PendingChange,
} from "./proposed-changes-model";

export type PendingRead =
  | { status: "loading" }
  | { status: "failed"; retry: () => void }
  | {
      status: "ok";
      /** Oldest first. */
      items: PendingChange[];
      more: boolean;
      /** The ids that touch a part another waiting change touches. */
      overlap: ReadonlySet<string>;
    };

/** What an object page holds about the changes waiting on it. */
export interface ProposedChanges {
  read: PendingRead;
  /** The change is drawn in place of the object's body. */
  open: boolean;
  /** The one drawn when open: the picked one while it waits, else the oldest. */
  shown: PendingChange | null;
  toggle: () => void;
  pick: (id: string) => void;
  close: () => void;
  /**
   * A decision on this request was made here: read the object and the list
   * again, and say it in one line until the page is left.
   */
  decided: (proposalId: string) => void;
  /**
   * The request the address named (`?change=<id>`) that no longer waits. On
   * a page with a history line nothing is drawn above the object: this is
   * the entry the history line opens on. Elsewhere its one decided line,
   * with a door to its details.
   */
  decidedChangeId: string | null;
  /** The request decided on this page, said by one line until it is left. */
  justDecidedId: string | null;
  /** The page's header holds the object's history line (`HistoryLine`). */
  historyLine: boolean;
}

/** The changes waiting on one object, and which one its page shows. */
export function useProposedChanges(
  targetId: string,
  {
    onLanded,
    historyLine = false,
    enabled = true,
    opensItself,
    ownAddress = true,
  }: {
    onLanded?: () => void;
    /** The page draws the object's history line: a decided request is its entry. */
    historyLine?: boolean;
    /**
     * Off while the page does not know the object's id yet, or draws no
     * change on it (a view that is not a board): nothing is read, nothing
     * is drawn above it.
     */
    enabled?: boolean;
    /** Whether the page opens on this waiting change without being asked. */
    opensItself?: (change: PendingChange) => boolean;
    /**
     * The page's address is this object's. Off in the beside panel: the
     * `?change=` there names a request of the page it sits beside.
     */
    ownAddress?: boolean;
  } = {}
): ProposedChanges {
  const list = trpc.proposals.list.useQuery(pendingChangesInput(targetId), {
    staleTime: 30_000,
    enabled: enabled && targetId.length > 0,
  });
  const utils = trpc.useUtils();
  // `/proposal/<id>` sends a request about this object here with `?change=`.
  const inAddress = useSearchParams()?.get("change") ?? null;
  const named = ownAddress ? inAddress : null;
  // Null until the person (or the address) said: then the page's own rule.
  const [asked, setOpen] = useState<boolean | null>(
    named !== null ? true : null
  );
  const [picked, setPicked] = useState<string | null>(named);
  const [looking, setLooking] = useState<string | null>(named);
  // Decided HERE, through the chip or the address alike: one result.
  const [justDecided, setJustDecided] = useState<string | null>(null);

  const read: PendingRead = list.isError
    ? { status: "failed", retry: () => void list.refetch() }
    : list.data
      ? (() => {
          const items = oldestFirst(
            (list.data.items ?? []) as unknown as PendingChange[]
          );
          return {
            status: "ok" as const,
            items,
            more: Boolean(list.data.pagination?.hasMore),
            overlap: overlapping(items),
          };
        })()
      : { status: "loading" };
  const items = read.status === "ok" ? read.items : [];
  const shown = shownChange(items, picked);
  const open = asked ?? (shown !== null && (opensItself?.(shown) ?? false));
  const opened = openedChange(looking, {
    status: read.status,
    ids: items.map((c) => c.id),
  });
  return {
    decidedChangeId: opened.kind === "decided" ? opened.id : null,
    justDecidedId: justDecided,
    historyLine,
    read,
    open: open && shown !== null,
    shown,
    // The change is drawn in place of the body: an editor there may hold it.
    toggle: () => leaveBy(() => setOpen(!open)),
    pick: (id) =>
      leaveBy(() => {
        setPicked(id);
        setLooking(id);
        setOpen(true);
      }),
    close: () => {
      setOpen(false);
      setLooking(null);
    },
    decided: (id) => {
      setOpen(false);
      setPicked(null);
      setJustDecided(id);
      invalidateAfterDecision(utils, targetId);
      onLanded?.();
    },
  };
}

const CHIP =
  "inline-flex h-7 items-center gap-1.5 rounded-full border border-dashed border-primary/70 px-2.5 type-meta rq-ink transition-colors hover:bg-primary/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/**
 * The chip: how many changes wait, whether they overlap; it opens the
 * oldest in place. Nothing while loading or when none waits.
 */
export function ProposedChangesChip({ changes }: { changes: ProposedChanges }) {
  const t = useT(PROPOSED_CHANGES_CATALOGS);
  const { read } = changes;
  if (read.status === "failed")
    return (
      <div
        data-proposed-changes="failed"
        role="alert"
        className="flex flex-wrap items-center gap-2 type-meta text-status-stale"
      >
        <span>{t("read.failed")}</span>
        <Button
          size="sm"
          variant="flat"
          radius="full"
          startContent={<RotateCw aria-hidden className="h-3.5 w-3.5" />}
          onPress={read.retry}
        >
          {t("read.retry")}
        </Button>
      </div>
    );
  if (read.status !== "ok" || read.items.length === 0) return null;
  const n = read.items.length;
  const count = read.more ? t("chip.countMore", { n }) : t("chip.count", { n });
  // In its own box, so a column header never stretches it to its width.
  return (
    <div className="flex">
      <button
        type="button"
        data-proposed-changes="chip"
        aria-expanded={changes.open}
        onClick={changes.toggle}
        className={CHIP}
      >
        <PenLine aria-hidden className="h-3.5 w-3.5" />
        <span>{count}</span>
        {read.overlap.size > 0 && (
          <span data-proposed-overlap="" className="text-foreground/70">
            · {t("chip.overlap")}
          </span>
        )}
      </button>
    </div>
  );
}

/**
 * The object's body, or the change shown in its place. `chip`: draw the
 * chip above it (a page whose header has no history line).
 */
export function ProposedChangesDoor({
  changes,
  chip = true,
  children,
}: {
  changes: ProposedChanges;
  chip?: boolean;
  children: ReactNode;
}) {
  const named = namedRequestOf(changes);
  const showsChip =
    chip &&
    (changes.read.status === "failed" ||
      (changes.read.status === "ok" && changes.read.items.length > 0));
  const waiting = changes.read.status === "ok" ? changes.read.items : [];
  const inPlace: OpenChangeInPlace = {
    has: (id) => waiting.some((c) => c.id === id),
    open: changes.pick,
  };
  return (
    <OpenChangeProvider value={inPlace}>
      {showsChip && <ProposedChangesChip changes={changes} />}
      {changes.open && changes.shown ? (
        <ProposedChangePanel changes={changes} shown={changes.shown} />
      ) : (
        <>
          {named ? (
            <NamedRequest
              key={named.id}
              proposalId={named.id}
              decidedAs={named.as}
              changes={changes}
            >
              {children}
            </NamedRequest>
          ) : (
            children
          )}
        </>
      )}
    </OpenChangeProvider>
  );
}

/**
 * The request drawn with the object when no change is open, and how a
 * decided one is said: the one decided here, as its line ("Approved by you
 * · Undo"); one the address named, as nothing on a page whose history line
 * holds it, else as its line with a door to its details.
 */
function namedRequestOf(
  changes: ProposedChanges
): { id: string; as: DecidedAs } | null {
  if (changes.justDecidedId) return { id: changes.justDecidedId, as: "line" };
  if (changes.decidedChangeId)
    return {
      id: changes.decidedChangeId,
      as: changes.historyLine ? "history" : "details",
    };
  return null;
}

/** How a decided request is said on its object (`namedRequestOf`). */
type DecidedAs = "line" | "details" | "history";

/** The change shown in place: the picker, the overlap, the request itself. */
function ProposedChangePanel({
  changes,
  shown,
  takeFocus = false,
}: {
  changes: ProposedChanges;
  shown: PendingChange;
  /**
   * The request waits again because it was undone HERE: the decided line
   * and its Undo unmounted under the keyboard's focus, so the panel takes it
   * (dogfood, 17 Dec 2026: it fell to the page). Never on arrival.
   */
  takeFocus?: boolean;
}) {
  const t = useT(PROPOSED_CHANGES_CATALOGS);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (takeFocus) panel.current?.focus();
  }, [takeFocus]);
  // The shown one is always in the picker, even when the list has not
  // caught up with it yet (a named request read as still waiting).
  const listed = changes.read.status === "ok" ? changes.read.items : [];
  const items = listed.some((c) => c.id === shown.id)
    ? listed
    : [shown, ...listed];
  const index = Math.max(
    0,
    items.findIndex((c) => c.id === shown.id)
  );
  const overlaps =
    changes.read.status === "ok" && changes.read.overlap.has(shown.id);
  const prev = items[index - 1];
  const next = items[index + 1];
  return (
    <section
      ref={panel}
      data-proposed-change={shown.id}
      aria-label={t("panel.label")}
      {...(takeFocus ? { tabIndex: -1, "data-took-focus": "" } : {})}
      className="flex flex-col gap-4 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary/60"
    >
      <div className="flex flex-wrap items-center gap-2 type-meta text-foreground/70">
        {items.length > 1 && (
          <>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              radius="full"
              aria-label={t("panel.previous")}
              isDisabled={!prev}
              onPress={() => prev && changes.pick(prev.id)}
            >
              <ChevronLeft aria-hidden className="h-4 w-4" />
            </Button>
            <span data-proposed-position="">
              {t("panel.position", { i: index + 1, n: items.length })}
            </span>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              radius="full"
              aria-label={t("panel.next")}
              isDisabled={!next}
              onPress={() => next && changes.pick(next.id)}
            >
              <ChevronRight aria-hidden className="h-4 w-4" />
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="flat"
          radius="full"
          className="ml-auto"
          onPress={changes.close}
        >
          {t("panel.showNow")}
        </Button>
      </div>
      {items.length > 1 && (
        <ol
          aria-label={t("panel.label")}
          data-proposed-picker=""
          className="flex flex-col gap-1"
        >
          {items.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                data-proposed-pick={c.id}
                aria-current={c.id === shown.id ? "true" : undefined}
                onClick={() => changes.pick(c.id)}
                className={`w-full rounded-md px-2.5 py-1.5 text-left type-meta transition-colors hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                  c.id === shown.id
                    ? "bg-primary/[0.08] text-foreground"
                    : "text-foreground/70"
                }`}
              >
                <PickerLine change={c} />
              </button>
            </li>
          ))}
        </ol>
      )}
      {overlaps && (
        <p
          data-proposed-overlap-note=""
          className="type-meta text-foreground/80"
        >
          {t("panel.overlap")}
        </p>
      )}
      <ObjectRequest
        key={shown.id}
        proposalId={shown.id}
        onDecided={changes.decided}
        decided="line"
      />
    </section>
  );
}

/** One waiting change in the picker: what it does, who asked, when. */
function PickerLine({ change }: { change: PendingChange }) {
  const t = useT(PROPOSED_CHANGES_CATALOGS);
  const payload = change.request?.data ?? change.data;
  const { heading } = proposalHeading(change, payload);
  const who =
    proposalRequesterParts(change as ProposalRequesterFacts).actor?.name ??
    null;
  // In the reader's language, as the change line under it says its age.
  const locale = useConsoleLocale();
  const when = change.createdAt
    ? formatRelative(change.createdAt, Date.now(), { locale })
    : "—";
  return (
    <>
      {who
        ? t("picker.itemBy", { title: heading, who, when })
        : t("picker.item", { title: heading, when })}
    </>
  );
}

/** A read still answering, said as one quiet spinner. */
function RequestLoading() {
  const t = useT(PROPOSED_CHANGES_CATALOGS);
  return (
    <div className="flex justify-center py-8">
      <Spinner size="sm" label={t("request.loading")} />
    </div>
  );
}

/**
 * The request the address named that the waiting list does not hold. Its own
 * read says where it goes (the same read `ObjectRequest` draws from, one
 * cache entry): still undecided, in place of the object (the page is drawn
 * once); decided, its slim line above the object. While that read is asked
 * again and still says "waiting" (right after a decision), or has not
 * answered yet, a spinner: neither the verbs again nor the object twice.
 */
function NamedRequest({
  proposalId,
  decidedAs,
  changes,
  children,
}: {
  proposalId: string;
  decidedAs: DecidedAs;
  changes: ProposedChanges;
  children: ReactNode;
}) {
  const read = trpc.proposals.get.useQuery({ proposalId });
  const data = read.data as unknown as
    (PendingChange & { status?: unknown }) | undefined;
  const status = typeof data?.status === "string" ? data.status : null;
  const waits = status !== null && isProposalUndecided(status);
  if (read.isLoading || (waits && read.isFetching)) return <RequestLoading />;
  // Decided here, then waiting again: it was undone on this page.
  if (waits && data)
    return (
      <ProposedChangePanel
        changes={changes}
        shown={data}
        takeFocus={changes.justDecidedId === proposalId}
      />
    );
  // Decided earlier, on a page whose history line holds it: the object alone.
  if (decidedAs === "history") return <>{children}</>;
  return (
    <>
      {/* Its own line, 8px clear of the object under it: a board drawn
          right below it never touches it (whiteboard report, problem 13). */}
      <div className="mb-2" data-testid="object-request-line">
        <ObjectRequest
          proposalId={proposalId}
          onDecided={changes.decided}
          decided={decidedAs}
        />
      </div>
      {children}
    </>
  );
}

/** One request, drawn on the object: the request page's body, placed there. */
function ObjectRequest({
  proposalId,
  onDecided,
  decided,
}: {
  proposalId: string;
  onDecided: (proposalId: string) => void;
  /** Once decided, its one line, with or without the door to its details. */
  decided: "line" | "details";
}) {
  const { query, sourceExits, workspaceName } = useProposalReview(proposalId);
  const unreadLine = useT(PROPOSED_CHANGES_CATALOGS)("decided.unread");
  if (query.isLoading) return <RequestLoading />;
  const p = query.data;
  const failure = requestReadFailure(query.error, !!p);
  if (failure || !p)
    return (
      <RequestUnreadable
        failure={failure}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  return (
    <ProposalReviewBody
      proposal={p}
      place="object"
      objectDecided={decided}
      // The object's page tells no story of the request: its head, its
      // change, why, and the bar (its full story is a door away).
      story={{ story: null, read: { status: "off" } }}
      sourceExits={sourceExits}
      workspaceName={workspaceName}
      // The request itself is read again, as its own page does: the object's
      // page then draws it decided, never the stale "waiting" read with its
      // verbs again above the object.
      onDecided={() => {
        // The bar left the toast to this page's line ("Approved by you ·
        // Undo"): a re-read that fails would draw no line, so it is said.
        void Promise.resolve(query.refetch()).then((read) => {
          if (read?.isError)
            showReceipt({ title: unreadLine, tone: "default", undo: false });
        });
        onDecided(proposalId);
      }}
      barClassName="bottom-0 py-3"
    />
  );
}
