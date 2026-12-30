"use client";

/**
 * Review — everything waiting on the viewer's decision, in one place.
 *
 * ONE read: the lens page's Blocking class (`signals.list({ lens: "page" })`,
 * `page.blocking`), the needs-you population and order the browser and relay
 * trays read, so a count here can never disagree with theirs. The page names
 * each half it could not read (`unreadable`) instead of failing whole: what
 * did load is listed, with a note that the list may be missing some and a
 * Retry (FAILED is not EMPTY; the single needs-you lens threw on the first
 * failed half, so one broken read blanked every request, report 1eb818d9). `proposals.list` adds, per pending proposal, the viewer's own
 * verdict (`viewerCanReview`) and the names the pod resolved — what decides
 * whether a row may be approved inline or batched (`review-rows.ts`).
 *
 * Members reach this page too (D8): the access requests are read for pod
 * admins only, so a member's Access chip simply holds their own proposals.
 *
 * Grouped by the decision each item asks (founder B-1, 27 Oct 2026): eight
 * packages in a fixed order, each with its count, oldest age, one action and
 * its own layout (`review-groups.tsx`). "Group by" at the top switches to
 * Work, Agent or Time (`?group=`).
 *
 * URL: `?type=history` shows decided proposals (the older
 * `access|changes|asks` still narrow the list, for links that name them);
 * `?group=work|agent|time` picks the grouping; `?focus=<id>`
 * opens that row's decision (a row, its target, or any proposal id);
 * `?session=<id>` narrows every view to one session — the door a proposal's
 * review offers to "what else from this session waits for you";
 * `?ids=<a>,<b>` opens a review set an agent handed over (`review-set.tsx`), and
 * `?decisions=<a>,<b>` a set of decisions to accept (`decision-set.tsx`). From
 * `lg` up the decision docks beside the list (the list at most 470 px, the
 * request's story the rest, D7); below, it opens in a drawer.
 * An agent's question is answered in the same place (`ask-answer.tsx`);
 * once it is, the detail closes and focus moves to the next row. What waited
 * more than 7 days stays in the one list, counted and selectable
 * (`review-rows.ts`).
 */

import { keepPreviousData } from "@tanstack/react-query";
import { useViewerId } from "../../../../lib/viewer-id";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { TRPCClientError } from "@trpc/client";
import { Alert, Button, Tab, Tabs, Textarea } from "@heroui/react";
import { Check, SlidersHorizontal, X } from "lucide-react";
import { navHref } from "../../../../lib/console-nav";
import { trpc } from "../../../../lib/trpc";
import { useBatchApproveProposals } from "../../../_lib/presence/use-approve";
import { needsPresence } from "../../../_lib/presence/presence-model";
import { usePodSensitivity } from "../../../_lib/presence/use-sensitivity";
import { useCreateGovernanceRule } from "../../../_lib/presence/use-sensitive-actions";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { isUuid } from "../../../../lib/format";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { LG_UP, useMediaQuery } from "../../../../lib/use-media-query";
import { PageHeader, PageShell } from "../../components/page-header";
import { ConfirmModal } from "../../components/confirm-modal";
import { FilterRow } from "../../components/filter-chip";
import { SegmentedChoice } from "../../components/segmented-choice";
import { useNeedsYouCount } from "../../components/side-nav-badges";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import {
  REVIEW_GROUP_BYS,
  isReviewGroupBy,
  type ReviewGroupBy,
} from "@synap-core/types/proposals/review-package";
import { readPlaceDoubles } from "@synap-core/types/proposals";
import { resolveReviewGroupByLabel } from "@synap-core/types/vocabulary";
import {
  accessRequestPageOf,
  bookkeepingSuggestion,
  reviewRowMembers,
  type RowGroup,
  batchOf,
  expectedRevisionsOf,
  focusedRow,
  liveAskSlot,
  reviewChipCounts,
  reviewCounts,
  reviewFilterOf,
  reviewRows,
  NEEDS_YOU_PAGE_LIMIT,
  unreadProposalIds,
  reviewSessionOf,
  rejectedRows,
  rowsInView,
  endedNotNeeded,
  summarizeBatch,
  type ProposalFacts,
  type ReviewDetail,
  type ReviewRow,
} from "./review-rows";
import {
  ReviewDock,
  ReviewDrawer,
  ReviewInline,
  type OpenReview,
  type ReviewViewer,
} from "./review-drawer";
import { ReviewGroups, type SweepScope } from "./review-groups";
import {
  runConfirmed,
  runSweepOf,
  sweepConfirmOf,
  type SweepConfirm,
} from "./review-sweep-confirm";
import { SweepConfirmBody } from "./review-sweep-confirm-body";
import { ReviewListRow } from "./review-list-row";
import { useReviewPreferences } from "./review-preferences";
import { handOffRuleFor } from "./hand-off-rule";
import { ReviewOnboarding } from "./review-onboarding";
import { showReviewOnboarding } from "./review-onboarding-model";
import { HistoryList } from "../../history/_lib/history-list";
import { useRequestContext } from "../../../_lib/request/use-request-context";
import { reviewRowView, tileNoun } from "./review-row-view";
import { useAllowRequestFromRow } from "../../../_lib/access/use-allow-request";
import { SessionFilter } from "./review-session-filter";
import { ReviewSetPage } from "./review-set";
import { DecisionSetPage } from "./decision-set";
import { GuideSetPage } from "./guide-set";
import { nextRowKey } from "./ask-detail";
import { reviewReadState } from "./review-read-state";
import { useT } from "../../../../lib/i18n/locale-provider";
import { NEEDS_YOU_POLL_MS } from "../../components/attention-live";
import { useConsoleRole } from "../../components/side-nav-role";
import { en, fr } from "./copy";
import {
  batchApproveReceipt,
  batchFailureReceipt,
  batchRejectReceipt,
  failureReceipt,
  unmailedIn,
} from "../../../_lib/receipt/decision-receipt";
import { showReceipt } from "../../../_lib/receipt/decision-receipt-toast";

const CATALOGS = { en, fr };

/** The most one `proposals.list` read answers, by page or by id. */
const LIST_READ_MAX = 100;

/**
 * What is waiting, or what was decided. The packages replaced the old
 * Access · Changes · Asks chips (founder B-1); a link naming one of those
 * still narrows the list and keeps "Waiting" selected.
 *
 * TABS, not a filter (page-grammar §9): they switch what the page is for,
 * deciding what waits or reading what was decided; the grouping and the
 * layout offer exist on Waiting only.
 */
const VIEWS: Array<{ key: "all" | "history"; label: keyof typeof en }> = [
  { key: "all", label: "view.waiting" },
  { key: "history", label: "view.history" },
];

/**
 * The grouping: a link's `?group=` wins (it names a view to land on), else
 * the person's saved choice, else Package (the default, B-4).
 */
function groupByOf(param: string | null, saved: ReviewGroupBy): ReviewGroupBy {
  return isReviewGroupBy(param) ? param : saved;
}

/**
 * `?ids=` opens a review set an agent handed over, `?decisions=` a set of
 * decisions, `?guides=` a package's guides that are off; anything else, the
 * queue.
 */
export function ReviewPage({ viewer }: { viewer: ReviewViewer }) {
  const params = useSearchParams();
  const set = params.get("ids");
  const decisions = params.get("decisions");
  if (decisions !== null) return <DecisionSetPage param={decisions} />;
  const guides = params.get("guides");
  if (guides !== null) return <GuideSetPage slug={guides} />;
  return set !== null ? (
    <ReviewSetPage param={set} />
  ) : (
    <ReviewQueuePage viewer={viewer} />
  );
}

function ReviewQueuePage({ viewer }: { viewer: ReviewViewer }) {
  const t = useT(CATALOGS);
  const role = useConsoleRole();
  const title = t("title");
  const searchParams = useSearchParams();
  const replaceParams = useReplaceParams();
  const filter = reviewFilterOf(searchParams.get("type"));
  const focusId = searchParams.get("focus");
  const sessionId = reviewSessionOf(searchParams.get("session"));
  const reviewPrefs = useReviewPreferences();
  const groupBy = groupByOf(searchParams.get("group"), reviewPrefs.groupBy);
  const utils = trpc.useUtils();
  const router = useRouter();

  // The pod narrows by session itself (`signals.list`'s session lens, the
  // proposals' `session_id`) — never a client filter over the pod-wide page.
  const scope = sessionId ? { sessionId } : {};
  const signals = trpc.signals.list.useQuery(
    {
      lens: "page",
      // Only what waits on the person: no liveness, outputs or activity
      // read on every poll (the page reads Blocking alone).
      classes: ["blocking"],
      caps: { blocking: NEEDS_YOU_PAGE_LIMIT },
      ...scope,
    },
    // Live through `useAttentionLive`; the poll is the fallback.
    { staleTime: 15_000, refetchInterval: NEEDS_YOU_POLL_MS }
  );
  const count = useNeedsYouCount();
  // Group by Project names its sections from the viewer's OWN projects read
  // (their visibility, ONE call, never one per row): a project they cannot
  // read is never named. Read only when the grouping needs it.
  const projectsRead = trpc.projects.list.useQuery(
    { limit: 200 },
    { enabled: groupBy === "project", retry: false, staleTime: 60_000 }
  );
  const projectNames = useMemo(
    () =>
      projectsRead.data
        ? new Map(projectsRead.data.items.map((p) => [p.id, p.name]))
        : null,
    [projectsRead.data]
  );
  // `summary`: the rows draw a heading and a verdict, never a body; the
  // drawer reads the whole request (`proposals.get`). One pending document
  // edit carried 1.3 MB of body here (finding 9b2f9d5f).
  const pending = trpc.proposals.list.useQuery(
    { status: "pending", limit: LIST_READ_MAX, detail: "summary", ...scope },
    { staleTime: 15_000 }
  );
  // That read stops at its newest page while a row may be an older request:
  // the ones on screen it did not carry are read by id, so every listed
  // request has its verdict and "Approve everything" can take it.
  const unread = useMemo(
    () =>
      pending.data
        ? unreadProposalIds(
            signals.data?.page?.blocking.rows ?? [],
            new Set(pending.data.items.map((p) => p.id)),
            LIST_READ_MAX
          )
        : [],
    [pending.data, signals.data]
  );
  const older = trpc.proposals.list.useQuery(
    {
      status: "pending",
      limit: LIST_READ_MAX,
      detail: "summary",
      proposalIds: unread,
      ...scope,
    },
    {
      enabled: unread.length > 0,
      staleTime: 15_000,
      // The set changes as requests are decided: rows keep their verdict and
      // their project while the next set is read.
      placeholderData: keepPreviousData,
    }
  );
  const pendingItems = useMemo(() => {
    const first = pending.data?.items ?? [];
    if (unread.length === 0) return first;
    const seen = new Set(first.map((p) => p.id));
    return [
      ...first,
      ...(older.data?.items ?? []).filter((p) => !seen.has(p.id)),
    ];
  }, [pending.data, older.data, unread]);

  useEffect(() => {
    if (signals.isError) redirectToLoginIfUnauthorized(signals.error);
  }, [signals.isError, signals.error]);

  const facts = useMemo(() => {
    const map = new Map<string, ProposalFacts>();
    for (const p of pendingItems) {
      map.set(p.id, {
        id: p.id,
        proposalType: p.proposalType,
        targetType: p.targetType,
        targetId: p.targetId,
        targetProfileSlug: (p as { targetProfileSlug?: string | null })
          .targetProfileSlug,
        viewerCanReview: p.viewerCanReview,
        viewerCanReviewReason: p.viewerCanReviewReason,
        workspaceId: p.workspaceId,
        sessionId: p.sessionId,
        projectId: p.projectId,
        appName: p.appName,
        agentName: p.agentName,
        authorName: p.authorName,
        agentActorName: p.agentActorName,
        principal: p.principal,
        actorKind: p.actorKind,
        subjectUserId: (p as { subjectUserId?: string | null }).subjectUserId,
        workspaceName: p.workspaceName,
        data: p.data,
        placeDoubles: readPlaceDoubles(p),
        requestData: p.request?.data,
        ...(Array.isArray(p.revisionHistory)
          ? { revision: p.revisionHistory.length }
          : {}),
        requestSummary: p.request?.summary ?? null,
        // The title reader's inputs (`proposalHeading`): one title, as the
        // session page says it.
        targetName: p.targetName,
        review: p.review,
        // What the ONE sweep rule reads (`sweepEligibility`).
        revisionHistory: p.revisionHistory,
        class: p.class,
        revertable: p.revertable,
        createdAt: p.createdAt,
        // When it ends if nobody decides ("Ends <date>"), told on the row.
        fate: p.fate ?? null,
      });
    }
    return map;
  }, [pendingItems]);

  const viewerUserId = useViewerId();
  const rows = useMemo(
    () =>
      reviewRows(
        signals.data?.page?.blocking.rows ?? [],
        facts,
        Date.now(),
        viewerUserId
      ),
    [signals.data, facts, viewerUserId]
  );
  // Narrowed to a session, the pod-wide count says nothing about its rows.
  const counts = reviewChipCounts(
    rows,
    sessionId ? null : (count.data ?? null)
  );
  const visible = filter === "history" ? [] : rowsInView(rows, filter);
  // FAILED is not EMPTY: a failed half leaves the rows that loaded, said once.
  const readState = reviewReadState(
    {
      isLoading: signals.isLoading,
      isError: signals.isError,
      unreadable: signals.data?.page?.blocking.unreadable,
    },
    visible.length
  );
  const [pickerOpen, setPickerOpen] = useState(false);

  // ── The drawer, and the `?focus=` receiver ────────────────────────────────
  const [open, setOpen] = useState<OpenReview | null>(null);
  // Every request's story, read ONCE for the page and only once one is open.
  const storyContext = useRequestContext({
    sessionId,
    enabled: open !== null,
  });
  const docked = useMediaQuery(LG_UP);
  const handledFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!focusId || handledFocus.current === focusId || signals.isLoading)
      return;
    handledFocus.current = focusId;
    const row = focusedRow(rows, focusId);
    const opened = row ? openOf(row) : null;
    if (opened) {
      setOpen(opened);
    } else if (!row && isUuid(focusId)) {
      // Not waiting any more (or never on this page): a proposal id still
      // opens its decision, which says how it ended.
      setOpen({
        detail: { kind: "proposal", proposalId: focusId },
        title,
      });
    }
  }, [focusId, rows, signals.isLoading, title]);

  function closeDrawer() {
    setOpen(null);
    if (focusId) replaceParams((params) => params.delete("focus"));
  }

  // An answered ask leaves the list on the next read: close it, and hand
  // keyboard focus to the row after it (else the one before).
  const liveAsk =
    open?.detail.kind === "ask" ? liveAskSlot(rows, open.detail) : null;
  function askSettled() {
    const answered = open ? detailKey(open.detail) : null;
    const keys = visible.map((r) => r.key);
    const at = visible.find(
      (r) =>
        r.detail && r.detail.kind !== "open" && detailKey(r.detail) === answered
    );
    const next = at ? nextRowKey(keys, at.key) : null;
    closeDrawer();
    if (next) {
      window.requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(
            `[data-row-id="${CSS.escape(next)}"] button`
          )
          ?.focus();
      });
    }
  }

  // ── Selection + batch (Changes rows the viewer may approve whole) ─────────
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const batch = batchOf(rows, selected);
  const [failures, setFailures] = useState<
    Array<{ title: string; error: string }>
  >([]);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  function refresh() {
    void utils.signals.invalidate();
    void utils.proposals.invalidate();
  }

  // With the proof of presence for each item the pod asks it for (W3), by
  // what this pod asks a passkey for (W5).
  const sensitivity = usePodSensitivity();
  const batchApprove = useBatchApproveProposals({
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      showReceipt(batchFailureReceipt("approve", err));
    },
  });
  const batchReject = trpc.proposals.batchReject.useMutation({
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      showReceipt(batchFailureReceipt("reject", err));
    },
  });

  async function approveRows(picked: ReviewRow[]) {
    const proposalIds = picked.flatMap((r) => r.batchIds ?? []);
    if (proposalIds.length === 0) return;
    let res: Awaited<ReturnType<typeof batchApprove.mutateAsync>>;
    try {
      res = await batchApprove.mutateAsync({
        proposalIds,
        // Bound to the revision the list read: an item that acts on its own
        // passes the pod only so, one changed since is refused alone
        // (decision d3bf0b7b).
        expectedRevisions: expectedRevisionsOf(proposalIds, facts),
        // The sensitive ones are proved up front (proof of presence, W3).
        upFrontIds: proposalIds.filter((id) => {
          const f = facts.get(id);
          return f !== undefined && needsPresence(f, sensitivity);
        }),
      });
    } catch {
      return; // `onError` said so.
    }
    const outcome = summarizeBatch(picked, res.results);
    setFailures(outcome.failures);
    showReceipt(
      batchApproveReceipt({
        approved: outcome.approved,
        failed: outcome.failures.length,
        notNeeded: outcome.notNeeded,
        unmailed: unmailedIn(res.results),
      })
    );
    setSelected(new Set());
    refresh();
  }

  /**
   * A group's "Approve all": THE plan the session page's Approve all sends
   * (`sweepPlan` + `runSweep`): only what the sweep rule takes, structure
   * first, each id bound to the revision this page read.
   */
  async function sweepRows(picked: ReviewRow[], confirmed?: SweepConfirm) {
    const send = (input: Parameters<typeof batchApprove.mutateAsync>[0]) =>
      batchApprove.mutateAsync(input);
    const results = confirmed
      ? await runConfirmed(confirmed, send)
      : await runSweepOf(picked, pendingItems, sensitivity, send);
    if (results.length === 0) return;
    const outcome = summarizeBatch(picked, results);
    setFailures(outcome.failures);
    if (confirmed) {
      // The receipt of an "Approve everything": counted per item the pod
      // answered, with what stays said (the refused ones remain listed).
      const done = results.filter((r) => r.success).length;
      const notNeeded = results.filter(endedNotNeeded).length;
      showReceipt(
        batchApproveReceipt({
          approved: done - notNeeded,
          failed: results.length - done,
          notNeeded,
          needsInput: confirmed.stays,
          unmailed: unmailedIn(results),
        })
      );
    } else if (outcome.approved > 0 || outcome.failures.length === 0) {
      showReceipt(
        batchApproveReceipt({
          approved: outcome.approved,
          failed: outcome.failures.length,
          notNeeded: outcome.notNeeded,
          unmailed: unmailedIn(results),
        })
      );
    }
    setSelected(new Set());
    refresh();
  }

  // ── "Approve everything" (the page's, or one project's): ONE confirm ─────
  // Counted once, when the button is pressed: the words the person reads
  // are the ones they confirm, and the plan they were counted from is the
  // one sent, whatever the poll reads meanwhile.
  const [confirmFor, setConfirmFor] = useState<{
    confirm: SweepConfirm;
    scope: SweepScope;
  } | null>(null);
  function askToSweep(picked: ReviewRow[], scope: SweepScope) {
    setConfirmFor({
      confirm: sweepConfirmOf(picked, pendingItems, sensitivity),
      scope,
    });
  }
  const confirm = confirmFor?.confirm ?? null;
  async function confirmSweep() {
    if (!confirm || confirm.total === 0) return;
    setConfirmFor(null);
    await sweepRows(confirm.rows, confirm);
  }

  async function rejectRows(picked: ReviewRow[], reason: string) {
    const proposalIds = picked.flatMap((r) => r.batchIds ?? []);
    let answer: { rejectedIds: string[] };
    try {
      answer = await batchReject.mutateAsync({
        proposalIds,
        // As batch approve: a request revised since the list read it is kept.
        expectedRevisions: expectedRevisionsOf(proposalIds, facts),
        ...(reason ? { reason } : {}),
      });
    } catch {
      return; // `onError` said so; the modal stays up with the reason intact.
    }
    // Counted per row from the pod's answer, like batch approve: a request
    // decided meanwhile is skipped.
    showReceipt(
      batchRejectReceipt(
        picked.length,
        rejectedRows(picked, answer.rejectedIds)
      )
    );
    setSelected(new Set());
    setFailures([]);
    setRejectOpen(false);
    setRejectReason("");
    refresh();
  }

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // ── "Always for this agent" (B-3): a governance rule, human door only ─────
  const [alwaysFor, setAlwaysFor] = useState<RowGroup | null>(null);
  // With the proof of presence (W3 slice 3): a sensitive action.
  const createRule = useCreateGovernanceRule();
  const alwaysRule = alwaysFor ? alwaysRuleOf(alwaysFor) : null;
  async function confirmAlways() {
    if (!alwaysRule || !alwaysFor) return;
    try {
      await createRule.mutateAsync(
        // The shared draft IS the door's input (AlwaysApproveMenu casts alike).
        alwaysRule as Parameters<typeof createRule.mutateAsync>[0]
      );
      showReceipt({
        title: t("always.done", {
          name: alwaysFor.title ?? t("always.thisAgent"),
        }),
        description: t("always.doneHint"),
        tone: "success",
        undo: false,
      });
      setAlwaysFor(null);
    } catch (err) {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      showReceipt(
        failureReceipt(
          t("always.failed"),
          err instanceof TRPCClientError ? err : {}
        )
      );
    }
  }

  // ── A request to widen a key (Access P3): its own page, or Allow inline ──
  // Its page decides it (it says when a computer's limit must rise first);
  // the row's Allow sends what the row shows, and a refusal that needs
  // the page to say more (PRECONDITION_FAILED) opens the page instead.
  const allowFromRow = useAllowRequestFromRow();
  function openRow(row: ReviewRow) {
    const page = accessRequestPageOf(row.detail);
    if (page) {
      router.push(page);
      return;
    }
    const opened = openOf(row);
    if (opened) setOpen(opened);
  }
  async function allowRow(row: ReviewRow) {
    const id = accessRequestIdOf(row);
    if (!id || !row.inlineAllow) return;
    const out = await allowFromRow.allow(id, row.inlineAllow);
    if (out === "review") openRow(row);
    else if (out === "done") refresh();
  }

  const suggestion =
    groupBy === "package" && filter === "all"
      ? bookkeepingSuggestion(visible)
      : null;

  const selectable = visible.some((r) => r.batchIds);
  const busy = batchApprove.isPending || batchReject.isPending;
  // The pod-wide count says nothing about one session's rows: narrowed, the
  // page says only that its read hit the limit.
  // Every row the read carried, Review later included (the chip's All).
  const shown = reviewCounts(rows).all;
  const waiting = count.data ? count.data.needsYou + count.data.reviewLater : 0;
  const shownOfTotal = sessionId
    ? rows.length >= NEEDS_YOU_PAGE_LIMIT
      ? `Showing the newest ${rows.length} from this session.`
      : null
    : count.data && waiting > shown
      ? `Showing the newest ${shown} of ${count.data.truncated ? "more than " : ""}${waiting}.`
      : null;

  const activeKey = open ? detailKey(open.detail) : null;

  // The layout step (B-4) is an OFFER, never a gate (audit abbc7a19 PA-D-11, value before
  // setup): the requests show at once in the default layout, and a person
  // who never chose sees one quiet line to choose another, or keep it.
  const offerLayout = showReviewOnboarding({
    role,
    prefsLoaded: !reviewPrefs.isLoading,
    prefsFailed: reviewPrefs.isError,
    hasSavedChoice: reviewPrefs.saved !== null,
    waiting: rows.length,
    narrowed:
      !!sessionId ||
      !!focusId ||
      filter !== "all" ||
      searchParams.get("group") !== null,
  });
  if (pickerOpen) {
    return (
      <PageShell>
        <ReviewOnboarding
          rows={rows}
          saving={reviewPrefs.isSaving}
          onChoose={(g) => {
            setPickerOpen(false);
            // A failed save is said by the hook (`onError`).
            void reviewPrefs.save({ groupBy: g }).catch(() => {});
          }}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title={title}
        description={t("description")}
        actions={
          filter !== "history" && (
            <>
              <span className="type-meta font-medium text-foreground/65">
                {t("groupBy")}
              </span>
              <SegmentedChoice
                ariaLabel={t("groupBy")}
                active={groupBy}
                options={REVIEW_GROUP_BYS.map((g) => ({
                  key: g,
                  label: resolveReviewGroupByLabel(g),
                }))}
                onSelect={(g) => {
                  // A choice made here is remembered; the link's view is done.
                  reviewPrefs.setGroupBy(g);
                  replaceParams((params) => params.delete("group"));
                }}
              />
              <Button
                as="a"
                href={navHref("settings")}
                size="sm"
                variant="flat"
                startContent={
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
                }
              >
                {t("settings")}
              </Button>
            </>
          )
        }
      />

      {/* A queue beside its detail (page-grammar, founder default D7): the
          list at most 470 px, the request's story takes the rest of the width
          — a timeline needs it. */}
      <div
        className={
          docked && open
            ? "grid grid-cols-[minmax(0,470px)_minmax(0,1fr)] items-start gap-6"
            : undefined
        }
      >
        <div className="min-w-0">
          {sessionId && (
            <SessionFilter
              sessionId={sessionId}
              onClear={() =>
                replaceParams((params) => {
                  params.delete("session");
                  params.delete("focus");
                })
              }
            />
          )}
          <FilterRow
            tabs={
              <Tabs
                aria-label={t("title")}
                variant="underlined"
                selectedKey={filter === "history" ? "history" : "all"}
                onSelectionChange={(next) =>
                  replaceParams((params) => {
                    if (next === "history") params.set("type", "history");
                    else params.delete("type");
                    params.delete("focus");
                  })
                }
                classNames={{
                  tabList: "gap-4 px-0",
                  tab: "h-9 px-1",
                  cursor: "bg-primary",
                  tabContent:
                    "type-meta font-medium text-foreground/65 group-data-[selected=true]:text-foreground",
                }}
              >
                {VIEWS.map((v) => (
                  <Tab
                    key={v.key}
                    title={
                      <span className="inline-flex items-center gap-1.5">
                        {t(v.label)}
                        {v.key === "all" && signals.data && (
                          <span className="tabular type-label text-foreground/65">
                            {counts.all}
                          </span>
                        )}
                      </span>
                    }
                  />
                ))}
              </Tabs>
            }
          />

          {offerLayout && (
            <div className="mb-3 flex flex-wrap items-center gap-2 px-1 type-meta text-foreground/65">
              <span className="flex-1">{t("layout.note")}</span>
              <Button
                size="sm"
                variant="light"
                isDisabled={reviewPrefs.isSaving}
                onPress={() =>
                  void reviewPrefs.save({ groupBy }).catch(() => {})
                }
              >
                {t("layout.keep")}
              </Button>
              <Button
                size="sm"
                variant="flat"
                onPress={() => setPickerOpen(true)}
              >
                {t("layout.choose")}
              </Button>
            </div>
          )}

          {/* With no row loaded, the list's own error row says it (once). */}
          {filter !== "history" && readState === "partial" && (
            <Alert
              color="warning"
              variant="flat"
              className="mb-3"
              title={t("partial.title")}
              description={t("partial.description")}
              endContent={
                <Button
                  size="sm"
                  color="warning"
                  variant="flat"
                  isLoading={signals.isFetching}
                  onPress={() => void signals.refetch()}
                >
                  {t("partial.retry")}
                </Button>
              }
            />
          )}

          {suggestion && (
            <Alert
              color="success"
              variant="flat"
              className="mb-3"
              title="Suggestion"
              description={`${suggestion.count} items are agents keeping notes on their own ${suggestion.sessions === 1 ? "session" : `${suggestion.sessions} sessions`}. Keep them all as one?`}
              endContent={
                <Button
                  size="sm"
                  color="success"
                  variant="flat"
                  isDisabled={busy}
                  onPress={() => void sweepRows(suggestion.rows)}
                >
                  Keep all {suggestion.count}
                </Button>
              }
            />
          )}

          {batch.rows.length >= 2 && (
            <div
              role="toolbar"
              aria-label="Batch actions"
              className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-foreground/[0.04] px-3 py-2 ring-1 ring-inset ring-foreground/10"
            >
              <span className="type-meta text-foreground/85">
                {batch.rows.length} changes selected
                <span className="text-foreground/65">
                  {" "}
                  · access requests are never batched
                </span>
              </span>
              {batch.tooMany && (
                <span className="type-meta text-status-down">
                  At most 50 proposals in one batch.
                </span>
              )}
              <div className="ml-auto flex items-center gap-2">
                <Button
                  size="sm"
                  variant="light"
                  isDisabled={busy}
                  onPress={() => setSelected(new Set())}
                >
                  Clear
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  color="danger"
                  startContent={<X className="h-3.5 w-3.5" />}
                  isDisabled={busy || batch.tooMany}
                  onPress={() => setRejectOpen(true)}
                >
                  Reject
                </Button>
                <Button
                  size="sm"
                  color="success"
                  startContent={<Check className="h-3.5 w-3.5" />}
                  isLoading={batchApprove.isPending}
                  isDisabled={busy || batch.tooMany}
                  onPress={() => void approveRows(batch.rows)}
                >
                  Approve {batch.rows.length}
                </Button>
              </div>
            </div>
          )}

          {failures.length > 0 && (
            <Alert
              color="warning"
              variant="flat"
              className="mb-3"
              title={`${failures.length} could not be approved`}
              onClose={() => setFailures([])}
            >
              <ul className="flex flex-col gap-0.5">
                {failures.map((f) => (
                  <li key={f.title} className="type-meta">
                    <span className="font-medium">{f.title}</span> — {f.error}
                  </li>
                ))}
              </ul>
            </Alert>
          )}

          {filter !== "history" && visible.length > 0 ? (
            <ReviewGroups
              rows={visible}
              groupBy={groupBy}
              layoutOf={reviewPrefs.layoutOf}
              onLayout={reviewPrefs.setLayout}
              projectNames={projectNames}
              projectNamesFailed={projectsRead.isError}
              actions={{
                renderRow: (row, opts) => (
                  <ReviewListRow
                    key={row.key}
                    row={row}
                    showPackage={opts?.showPackage}
                    active={
                      activeKey !== null &&
                      row.detail !== null &&
                      row.detail.kind !== "open" &&
                      detailKey(row.detail) === activeKey
                    }
                    selectable={selectable}
                    selected={selected.has(row.key)}
                    onToggle={() => toggle(row.key)}
                    onOpen={() => openRow(row)}
                    onApprove={() => void approveRows([row])}
                    approving={busy}
                    onAllow={() => void allowRow(row)}
                    allowing={
                      allowFromRow.busyId !== null &&
                      allowFromRow.busyId === accessRequestIdOf(row)
                    }
                  />
                ),
                open: openRow,
                keep: (picked) => void sweepRows(picked),
                confirmKeep: askToSweep,
                busy,
                renderInline: (row) => {
                  const opened = openOf(row);
                  return opened ? (
                    <ReviewInline
                      open={opened}
                      storyContext={storyContext}
                      viewer={viewer}
                      onClose={refresh}
                      liveAsk={null}
                      onAskSettled={refresh}
                    />
                  ) : null;
                },
                alwaysForAgent: setAlwaysFor,
              }}
            />
          ) : (
            <section className="divide-y divide-foreground/[0.05] rounded-lg bg-foreground/[0.02] ring-1 ring-inset ring-foreground/10">
              {filter === "history" ? (
                <HistoryList
                  sessionId={sessionId}
                  onOpen={(proposalId, title) =>
                    setOpen({ detail: { kind: "proposal", proposalId }, title })
                  }
                />
              ) : readState === "loading" ? (
                <ResourceRowSkeleton count={5} />
              ) : readState === "failed" ? (
                <ResourceRowError
                  message={t("failed")}
                  onRetry={() => void signals.refetch()}
                />
              ) : (
                <ResourceRowEmpty
                  message={
                    sessionId
                      ? t("empty.session")
                      : filter === "all"
                        ? t("empty.all")
                        : t("empty.filtered")
                  }
                />
              )}
            </section>
          )}

          {filter !== "history" && shownOfTotal && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 type-meta text-foreground/65">
              <span>{shownOfTotal}</span>
            </div>
          )}
        </div>
        {docked && (
          <ReviewDock
            open={open}
            storyContext={storyContext}
            viewer={viewer}
            onClose={closeDrawer}
            liveAsk={liveAsk}
            onAskSettled={askSettled}
          />
        )}
      </div>

      {!docked && (
        <ReviewDrawer
          open={open}
          storyContext={storyContext}
          viewer={viewer}
          onClose={closeDrawer}
          liveAsk={liveAsk}
          onAskSettled={askSettled}
        />
      )}

      <ConfirmModal
        isOpen={confirmFor !== null}
        onClose={() => setConfirmFor(null)}
        onConfirm={() => void confirmSweep()}
        title={t("sweep.confirm.title", { n: confirm?.total ?? 0 })}
        consequence={
          confirm && confirmFor ? (
            <SweepConfirmBody confirm={confirm} scope={confirmFor.scope} />
          ) : null
        }
        confirmLabel={t("sweep.confirm.label", { n: confirm?.total ?? 0 })}
        confirmColor="primary"
        isConfirmDisabled={!confirm || confirm.total === 0}
        isPending={batchApprove.isPending}
      />

      <ConfirmModal
        isOpen={alwaysFor !== null}
        onClose={() => setAlwaysFor(null)}
        onConfirm={() => void confirmAlways()}
        title={`Always let ${alwaysFor?.title ?? "this agent"} take hand-offs?`}
        consequence="From now on, when this agent hands a session to an agent, it applies without asking you. It never covers deletes or access. You can revoke it in Settings › How I review."
        confirmLabel="Always allow"
        isPending={createRule.isPending}
      />

      <ConfirmModal
        isOpen={rejectOpen}
        onClose={() => setRejectOpen(false)}
        onConfirm={() => void rejectRows(batch.rows, rejectReason.trim())}
        title={`Reject ${batch.rows.length} change${batch.rows.length === 1 ? "" : "s"}?`}
        consequence="Each one is refused and nothing it proposed is applied. Whoever proposed it sees your reason, if you give one."
        confirmLabel={`Reject ${batch.rows.length}`}
        isPending={batchReject.isPending}
      >
        <Textarea
          label="Reason"
          description="Optional. Say what would change your mind."
          value={rejectReason}
          onValueChange={setRejectReason}
          minRows={3}
          size="sm"
          isDisabled={batchReject.isPending}
        />
      </ConfirmModal>
    </PageShell>
  );
}

/** "Always for this agent" over a hand-off block: the one rule (B-3). */
function alwaysRuleOf(group: RowGroup) {
  return group.id
    ? handOffRuleFor(group.id, group.rows.flatMap(reviewRowMembers)[0])
    : null;
}

/** The access request a row stands for (Access P3), or null. */
function accessRequestIdOf(row: ReviewRow): string | null {
  return row.detail?.kind === "access-request" ? row.detail.requestId : null;
}

/** What a row opens beside the list, or null when its door leads elsewhere. */
function openOf(row: ReviewRow): OpenReview | null {
  const detail = row.detail;
  if (!detail || detail.kind === "open" || detail.kind === "access-request")
    return null;
  const view = reviewRowView(row);
  return {
    detail,
    // An ask's row title is its question (`askCardView`), so the frame
    // names the question once and the detail does not repeat it.
    title: row.title,
    lens: row.lens,
    family: view.family,
    noun: tileNoun(view),
    // What it is for, in the agent's words: the ask's why, else what
    // answering unblocks.
    sentence: row.lens.detail?.trim() || row.lens.unblocks?.trim() || null,
  };
}

/** One identity per decision, so the row whose detail is open can say so. */
function detailKey(detail: Exclude<ReviewDetail, { kind: "open" }>): string {
  switch (detail.kind) {
    case "ask":
      return `ask:${detail.sessionId}:${detail.label}`;
    case "proposal":
      return `proposal:${detail.proposalId}`;
    case "issuer":
      return `issuer:${detail.issuerId}`;
    case "app-request":
      return `app-request:${detail.requestId}`;
    case "access-request":
      return `access-request:${detail.requestId}`;
  }
}
