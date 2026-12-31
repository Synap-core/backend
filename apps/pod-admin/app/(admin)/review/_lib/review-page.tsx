"use client";

/**
 * Requests — everything waiting on the viewer, in one place, BY JOB (founder,
 * 30 Dec 2026, decision 46d7b423, design C).
 *
 *   left    "Answer first": the questions that stop work, answered in place
 *           (`answer-first.tsx`); what is decided one at a time (access, a
 *           choice, a notice); and one line for what can wait, with its number.
 *   right   "Ready for your yes": one line per job (`job-list.tsx`), "Approve
 *           N" on each and "Approve all N" on the page, both through the ONE
 *           sweep rule (`proposed-sweep.ts`) and its one confirm.
 *
 * Two reads. What waits, its order and what needs the person NOW: the lens
 * page's Blocking class (`signals.list({ lens: "page" })`, `page.blocking`),
 * the population and the rule the badge, the browser and relay read. The
 * waiting requests themselves (`proposals.list`), each with the viewer's own
 * verdict (`viewerCanReview`) and the names the pod resolved: the signals fold
 * and sample them, so the page lists one row per request from here
 * (`request-signals.ts`). A half that could not be read is said, with a Retry,
 * and never drawn as "nothing waits" (report 1eb818d9).
 *
 * URL: `?type=history` shows decided requests; `access|changes|asks` narrow
 * the page, for the links that name them; `?group=job|project|kind` picks the
 * grouping (the older `package|work|agent|time` open the nearest one);
 * `?project=<id>` and `?session=<id>` narrow to one; `?focus=<id>` opens that
 * row (a row, its target, or any proposal id); `?ids=<a>,<b>` opens a review
 * set an agent handed over (`review-set.tsx`), `?decisions=<a>,<b>` a set of
 * decisions to accept (`decision-set.tsx`), `?guides=` a package's guides.
 *
 * A request opens in the drawer (`review-drawer.tsx`), over the page; it is
 * the whole screen on a phone.
 */

import { useViewerId } from "../../../../lib/viewer-id";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Alert, Button, Textarea } from "@heroui/react";
import { Check, ChevronRight, CircleCheck, History, X } from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { useBatchApproveProposals } from "../../../_lib/presence/use-approve";
import { usePodSensitivity } from "../../../_lib/presence/use-sensitivity";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { isUuid } from "../../../../lib/format";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { LG_UP, SM_UP, useMediaQuery } from "../../../../lib/use-media-query";
import { PageHeader, PageShell } from "../../components/page-header";
import { ConfirmModal } from "../../components/confirm-modal";
import { FilterChip, FilterRow } from "../../components/filter-chip";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import {
  PROPOSAL_BATCH_MAX,
  readPlaceDoubles,
} from "@synap-core/types/proposals";
import {
  accessRequestPageOf,
  expectedRevisionsOf,
  focusedRow,
  liveAskSlot,
  pickedRows,
  reviewFilterOf,
  reviewRows,
  NEEDS_YOU_PAGE_LIMIT,
  reviewSessionOf,
  rejectedRows,
  rowsInView,
  type ProposalFacts,
  type ReviewDetail,
  type ReviewFilter,
  type ReviewRow,
} from "./review-rows";
import {
  ReviewDrawer,
  type OpenReview,
  type ReviewViewer,
} from "./review-drawer";
import { requestSignals, signalIdOf } from "./request-signals";
import { sweepScopeOf } from "./sweep-scope";
import {
  GROUPINGS,
  groupingOf,
  jobGroups,
  jobScope,
  reviewProjectOf,
  reviewSections,
  type JobGroup,
} from "./review-jobs";
import { AnswerFirst } from "./answer-first";
import { JobList, jobGroupTitle } from "./job-list";
import {
  SweepResultPanel,
  SweepRunning,
  sweepResultOf,
  type SweepResult,
} from "./approve-result";
import {
  PENDING_READ_MAX,
  runSweep,
} from "../../../_lib/object/views/proposed-sweep";
import { SweepConfirmPanel } from "../../../_lib/object/views/sweep-confirm";
import {
  requestLine,
  sweepConfirmOf,
  type SweepConfirm,
} from "../../../_lib/object/views/sweep-confirm-model";
import { ReviewListRow } from "./review-list-row";
import { HistoryList } from "../../history/_lib/history-list";
import { useRequestContext } from "../../../_lib/request/use-request-context";
import { reviewRowView, tileNoun } from "./review-row-view";
import { useAllowRequestFromRow } from "../../../_lib/access/use-allow-request";
import { SessionFilter } from "./review-session-filter";
import { ReviewSetPage } from "./review-set";
import { DecisionSetPage } from "./decision-set";
import { GuideSetPage } from "./guide-set";
import { reviewReadState } from "./review-read-state";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { NEEDS_YOU_POLL_MS } from "../../components/attention-live";
import { en, fr } from "./copy";
import {
  batchApproveReceipt,
  batchFailureReceipt,
  batchRejectReceipt,
} from "../../../_lib/receipt/decision-receipt";
import { showReceipt } from "../../../_lib/receipt/decision-receipt-toast";

const CATALOGS = { en, fr };

/** Rows of a side list before "Show N more" (ui-composition §4). */
const SIDE_SHOWN = 8;

/** What an "Approve" is open over: one job by its key, or everything. */
const ALL = "all";

interface Asking {
  key: string;
  /** The job's name; null = everything. */
  name: string | null;
  confirm: SweepConfirm;
}

type Run =
  | { phase: "running"; at: number; total: number }
  | { phase: "done"; name: string | null; result: SweepResult };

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
  const locale = useConsoleLocale();
  const title = t("title");
  const searchParams = useSearchParams();
  const replaceParams = useReplaceParams();
  const filter = reviewFilterOf(searchParams.get("type"));
  const focusId = searchParams.get("focus");
  const sessionId = reviewSessionOf(searchParams.get("session"));
  const projectId = reviewProjectOf(searchParams.get("project"));
  const by = groupingOf(searchParams.get("group"), projectId);
  const utils = trpc.useUtils();
  const router = useRouter();
  const wide = useMediaQuery(LG_UP);
  const phone = !useMediaQuery(SM_UP);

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
  // `summary`: the rows draw a heading and a verdict, never a body; the
  // drawer reads the whole request (`proposals.get`). One pending document
  // edit carried 1.3 MB of body here (finding 9b2f9d5f). Every one of them,
  // up to `PENDING_READ_MAX`: what "Approve all" takes is what waits, never
  // the first page of it.
  const pending = trpc.proposals.list.useQuery(
    {
      status: "pending",
      limit: PENDING_READ_MAX,
      detail: "summary",
      // What approving several of them files, said before the yes.
      filing: true,
      // The badge's own rule: nothing of a session nobody accepted yet.
      excludeDraftSessions: true,
      ...scope,
    },
    { staleTime: 15_000 }
  );
  const pendingItems = useMemo(() => pending.data?.items ?? [], [pending.data]);
  const requestById = useMemo(
    () => new Map(pendingItems.map((p) => [p.id, p])),
    [pendingItems]
  );
  // By project names its lines from the viewer's OWN projects read (their
  // visibility, ONE call, never one per row): a project they cannot read is
  // never named. Read only when something on the page needs it.
  const projectsRead = trpc.projects.list.useQuery(
    { limit: 200 },
    {
      enabled: by === "project" || projectId !== null,
      retry: false,
      staleTime: 60_000,
    }
  );
  const projectNames = useMemo(
    () =>
      projectsRead.data
        ? new Map(projectsRead.data.items.map((p) => [p.id, p.name]))
        : null,
    [projectsRead.data]
  );

  useEffect(() => {
    const err = signals.error ?? pending.error;
    if (err) redirectToLoginIfUnauthorized(err);
  }, [signals.error, pending.error]);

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
        lifetimeHours: p.lifetimeHours,
        cut: p.listOmitted !== undefined,
        // When it ends if nobody decides ("Ends <date>"), told on the row.
        fate: p.fate ?? null,
      });
    }
    return map;
  }, [pendingItems]);

  const blocking = signals.data?.page?.blocking;
  const viewerUserId = useViewerId();
  const rows = useMemo(
    () =>
      reviewRows(
        // One row per request, past the signals' samples and their page.
        requestSignals(blocking?.rows ?? [], pendingItems),
        facts,
        Date.now(),
        viewerUserId
      ),
    [blocking, pendingItems, facts, viewerUserId]
  );
  // A request the list read does not hold has no verdict: it is still being
  // read, could not be (said on the page), or was decided a moment ago.
  // Never drawn as something to decide.
  const visible = (filter === "history" ? [] : rowsInView(rows, filter)).filter(
    (r) =>
      (projectId === null || r.projectId === projectId) &&
      (r.detail?.kind !== "proposal" || requestById.has(r.detail.proposalId))
  );
  const sections = reviewSections(visible);
  const groups = jobGroups(sections.ready, {
    by,
    requests: requestById,
    projectNames,
  });
  // FAILED is not EMPTY: a failed half leaves the rows that loaded, said once.
  const readState = reviewReadState(
    {
      isLoading: signals.isLoading || pending.isLoading,
      isError: signals.isError || pending.isError,
      unreadable: blocking?.unreadable,
    },
    visible.length
  );
  function retry() {
    void signals.refetch();
    void pending.refetch();
  }

  // ── The drawer, and the `?focus=` receiver ────────────────────────────────
  const [open, setOpen] = useState<OpenReview | null>(null);
  // Every request's story, read ONCE for the page and only once one is open.
  const storyContext = useRequestContext({
    sessionId,
    enabled: open !== null,
  });
  const focused = focusedRow(rows, focusId);
  const focusedQuestion =
    focused && sections.questions.some((q) => q.key === focused.key)
      ? focused.key
      : null;
  const handledFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!focusId || handledFocus.current === focusId || signals.isLoading)
      return;
    handledFocus.current = focusId;
    const row = focusedRow(rows, focusId);
    // A question that stops work is opened where it stands.
    if (row && row.detail?.kind === "ask" && !row.reviewLater) return;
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

  /** Open one request whole, by its id, over the page as it stands. */
  const readRequest = (proposalId: string, title: string) =>
    setOpen({ detail: { kind: "proposal", proposalId }, title });

  function closeDrawer() {
    setOpen(null);
    if (focusId) replaceParams((params) => params.delete("focus"));
  }
  /** A question in the drawer (one that can wait) as the pod holds it now. */
  const openAsk = open?.detail.kind === "ask" ? open.detail : null;
  const liveAsk = openAsk ? liveAskSlot(rows, openAsk) : null;

  // ── Approve: one rule, one confirm, one run ───────────────────────────────
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState<Asking | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const picked = pickedRows(visible, selected);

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
  const busy = run?.phase === "running" || batchReject.isPending;

  const confirmOf = (over: readonly ReviewRow[]) =>
    sweepConfirmOf(sweepScopeOf(over, pendingItems), sensitivity);
  /**
   * Counted once, when the button is pressed: the words the person reads are
   * the ones they confirm, and the plan they were counted from is the one
   * sent, whatever the poll reads meanwhile.
   */
  function ask(key: string, name: string | null, over: readonly ReviewRow[]) {
    setRun(null);
    setAsking({ key, name, confirm: confirmOf(over) });
  }

  /**
   * THE approval of this page, one request or all of them: the plan the
   * session page's Approve all sends (`sweepPlan` + `runSweep`), in calls of
   * its own. What was not approved is always listed with the pod's reason;
   * a single approve that went through is a receipt.
   */
  async function approve(confirm: SweepConfirm, name: string | null) {
    if (confirm.total === 0 || busy) return;
    const { plan, total } = confirm;
    setAsking(null);
    setRun({ phase: "running", at: 0, total });
    const results = await runSweep(
      plan,
      (input) => batchApprove.mutateAsync(input),
      (at) => setRun({ phase: "running", at, total })
    );
    const result = sweepResultOf(plan.sweep, results);
    if (total === 1 && result.left.length === 0) {
      setRun(null);
      showReceipt(
        batchApproveReceipt({
          approved: result.approved,
          failed: 0,
          notNeeded: result.notNeeded.length,
          unmailed: result.unmailed,
        })
      );
    } else setRun({ phase: "done", name, result });
    setSelected(new Set());
    refresh();
  }

  /**
   * A row's Approve, or the ticked ones': at once, unless it files records in
   * a project or that could not be checked. Then the confirm says so first.
   */
  function press(over: readonly ReviewRow[]) {
    const { filing } = confirmOf(over);
    if (filing.n > 0 || filing.unread > 0) ask(ALL, null, over);
    else void approve(confirmOf(over), null);
  }

  async function rejectRows(picked: ReviewRow[], reason: string) {
    const proposalIds = picked.flatMap((r) => r.batchIds ?? []);
    const rejectedIds: string[] = [];
    try {
      for (let i = 0; i < proposalIds.length; i += PROPOSAL_BATCH_MAX) {
        const chunk = proposalIds.slice(i, i + PROPOSAL_BATCH_MAX);
        const answer = await batchReject.mutateAsync({
          proposalIds: chunk,
          // As approve: a request revised since the list read it is kept.
          expectedRevisions: expectedRevisionsOf(chunk, facts),
          ...(reason ? { reason } : {}),
        });
        rejectedIds.push(...answer.rejectedIds);
      }
    } catch {
      // `onError` said so; the modal stays up with the reason intact.
      if (rejectedIds.length > 0) refresh();
      return;
    }
    // Counted per row from the pod's answer: a request decided meanwhile is
    // skipped.
    showReceipt(
      batchRejectReceipt(picked.length, rejectedRows(picked, rejectedIds))
    );
    setSelected(new Set());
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

  const activeKey = open ? detailKey(open.detail) : null;
  /** `title`: what the row says; it still opens under the request's own. */
  const drawRow = (
    row: ReviewRow,
    selectable: boolean,
    title = row.title,
    inJob = false
  ) => (
    <ReviewListRow
      inJob={inJob}
      key={row.key}
      row={{ ...row, title }}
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
      onApprove={() => press([row])}
      approving={busy}
      onAllow={() => void allowRow(row)}
      allowing={
        allowFromRow.busyId !== null &&
        allowFromRow.busyId === accessRequestIdOf(row)
      }
    />
  );

  const drawer = (
    <ReviewDrawer
      open={open}
      full={phone}
      storyContext={storyContext}
      viewer={viewer}
      onClose={closeDrawer}
      liveAsk={liveAsk}
      onAskSettled={closeDrawer}
    />
  );
  const narrowing = (
    <Narrowing
      sessionId={sessionId}
      projectName={
        projectId === null
          ? null
          : (projectNames?.get(projectId) ?? t("project.another"))
      }
      filter={filter}
      onClear={(...keys) =>
        replaceParams((params) => {
          for (const key of [...keys, "focus"]) params.delete(key);
        })
      }
    />
  );

  if (filter === "history") {
    return (
      <PageShell>
        <PageHeader
          title={t("view.history")}
          actions={
            <Button
              size="sm"
              variant="flat"
              radius="md"
              onPress={() =>
                replaceParams((params) => {
                  params.delete("type");
                  params.delete("focus");
                })
              }
            >
              {t("view.waiting")}
            </Button>
          }
        />
        {narrowing}
        <section className="divide-y divide-foreground/[0.05] rounded-xl bg-content1 ring-1 ring-inset ring-foreground/10">
          <HistoryList sessionId={sessionId} onOpen={readRequest} />
        </section>
        {drawer}
      </PageShell>
    );
  }

  const n = sections.ready.length;
  // The page's own button only when it takes more than one line's button does.
  const approveAll = groups.length > 1 && !run && asking?.key !== ALL && (
    <Button
      color="primary"
      radius="md"
      data-approve-all=""
      fullWidth={phone}
      startContent={<Check className="h-4 w-4" aria-hidden />}
      isDisabled={busy}
      onPress={() => ask(ALL, null, visible)}
    >
      {t("approveAll", { n })}
    </Button>
  );
  const header = (
    <>
      <PageHeader
        title={title}
        actions={
          // As tall as its tallest button, so the page does not move when
          // "Approve all" gives way to its confirm.
          <div className="flex items-center gap-2 sm:min-h-10">
            <Button
              size="sm"
              variant="light"
              radius="md"
              startContent={<History className="h-3.5 w-3.5" aria-hidden />}
              onPress={() =>
                replaceParams((params) => {
                  params.set("type", "history");
                  params.delete("focus");
                })
              }
            >
              {t("view.history")}
            </Button>
            {!phone && approveAll}
          </div>
        }
      />
      {phone && approveAll && (
        <div data-approve-row="" className="-mt-3 mb-6">
          {approveAll}
        </div>
      )}
    </>
  );

  if (readState === "loading" || readState === "failed") {
    return (
      <PageShell>
        {header}
        {narrowing}
        <section className="rounded-xl bg-content1 ring-1 ring-inset ring-foreground/10">
          {readState === "loading" ? (
            <ResourceRowSkeleton count={5} />
          ) : (
            <ResourceRowError
              message={t("failed")}
              onRetry={retry}
              retrying={signals.isFetching || pending.isFetching}
            />
          )}
        </section>
        {drawer}
      </PageShell>
    );
  }

  const later = sections.later.length > 0 && (
    <CanWait
      key="later"
      rows={sections.later}
      // The signals stopped at their page: more may wait than is listed.
      floor={blocking?.hasMore === true}
      renderRow={(row) => drawRow(row, false)}
    />
  );
  const nothingNow =
    !pending.isLoading &&
    n === 0 &&
    sections.questions.length === 0 &&
    sections.alone.length === 0;
  const narrowed = sessionId
    ? ("session" as const)
    : filter !== "all" || projectId
      ? ("filtered" as const)
      : null;
  if (nothingNow && !run && readState === "empty") {
    return (
      <PageShell>
        {header}
        {narrowing}
        <AllClear narrowed={narrowed} />
        {drawer}
      </PageShell>
    );
  }

  const showReady =
    n > 0 || run !== null || pending.isLoading || pending.isError;
  // The requests' own card says they could not be read: said once, there.
  const requestsUnread =
    pending.isError && n === 0 && !run && asking?.key !== ALL;
  const saidInPlace =
    requestsUnread &&
    !signals.isError &&
    (blocking?.unreadable?.length ?? 0) === 0;
  // Two columns only when each has something: questions beside what is ready.
  // Else one, at the page's usual width.
  const beside = sections.questions.length > 0 && showReady;
  // In one column a confirm or a result comes first: it is what was just
  // asked; and with no question, so does what is ready.
  const readyFirst =
    sections.questions.length === 0 ||
    (!wide && (asking?.key === ALL || run !== null));
  // Grouping is offered when some grouping makes more than one group.
  const canGroup = GROUPINGS.some(
    (g) =>
      jobGroups(sections.ready, { by: g, requests: requestById }).length > 1
  );
  const you = (
    <div
      key="you"
      data-column="you"
      className="flex min-w-0 flex-col gap-6 empty:hidden"
    >
      {sections.questions.length > 0 && (
        <Part
          title={t("answer.title")}
          count={sections.questions.length}
          hint={t("answer.hint")}
        >
          <AnswerFirst
            questions={sections.questions}
            openFirst={wide}
            focusKey={focusedQuestion}
            onSettled={refresh}
          />
        </Part>
      )}
      {sections.alone.length > 0 && (
        <Part title={t("alone.title")} count={sections.alone.length}>
          <SideList
            rows={sections.alone}
            renderRow={(row) => drawRow(row, false)}
          />
        </Part>
      )}
      {wide && later}
    </div>
  );
  const ready = showReady && (
    <div key="ready" data-column="ready" className="min-w-0">
      <Part
        title={t("ready.title")}
        // Of the list below only: not while it is read, could not be, or a
        // run and its result stand in its place.
        count={pending.isLoading || requestsUnread || run ? null : n}
        action={
          canGroup && !run && asking?.key !== ALL ? (
            <FilterChip
              label={t("by.label")}
              param="group"
              allLabel={null}
              clearable={false}
              value={by}
              defaultValue={projectId ? "project" : "job"}
              options={GROUPINGS.map((g) => ({
                id: g,
                label: t(`by.${g}`),
              }))}
            />
          ) : undefined
        }
      >
        {run?.phase === "running" ? (
          <SweepRunning at={run.at} total={run.total} />
        ) : run?.phase === "done" ? (
          <SweepResultPanel
            result={run.result}
            name={run.name}
            questions={sections.questions.length}
            alone={sections.alone.length}
            onRead={readRequest}
            onDone={() => setRun(null)}
          />
        ) : asking?.key === ALL ? (
          <section className="rounded-xl bg-content1 p-5 ring-1 ring-inset ring-foreground/10">
            <SweepConfirmPanel
              confirm={asking.confirm}
              onRead={readRequest}
              onConfirm={() => void approve(asking.confirm, null)}
              onCancel={() => setAsking(null)}
            />
          </section>
        ) : pending.isLoading ? (
          <section className="rounded-xl bg-content1 ring-1 ring-inset ring-foreground/10">
            <ResourceRowSkeleton count={4} />
          </section>
        ) : requestsUnread ? (
          <ResourceRowError
            message={t("ready.failed")}
            onRetry={() => void pending.refetch()}
            retrying={pending.isFetching}
          />
        ) : n === 0 ? (
          <Quiet>{t("ready.none")}</Quiet>
        ) : (
          <>
            {picked.length > 0 && (
              <PickedBar
                count={picked.length}
                busy={busy}
                onClear={() => setSelected(new Set())}
                onReject={() => setRejectOpen(true)}
                onApprove={() => press(picked)}
              />
            )}
            {projectsRead.isError && by === "project" && (
              <p role="status" className="type-meta text-foreground/65">
                {t("project.namesUnread")}
              </p>
            )}
            <JobList
              groups={groups}
              requests={requestById}
              confirming={asking}
              lead={groups.length === 1}
              busy={busy}
              onAsk={(group: JobGroup) =>
                ask(
                  group.key,
                  jobGroupTitle(group, t, locale),
                  jobScope(group, sections)
                )
              }
              onConfirm={() =>
                asking && void approve(asking.confirm, asking.name)
              }
              onCancel={() => setAsking(null)}
              onRead={readRequest}
              renderRow={(row, inJob, name) => {
                const request = requestById.get(row.batchIds?.[0] ?? "");
                return drawRow(
                  row,
                  true,
                  name ?? (request && requestLine(request, row.title)),
                  inJob
                );
              }}
            />
            {pending.data?.pagination.hasMore && (
              <p className="type-meta text-foreground/65">
                {t("ready.capped", { n: pendingItems.length })}
              </p>
            )}
          </>
        )}
      </Part>
    </div>
  );
  return (
    <PageShell width={beside ? "wide" : "console"}>
      {header}
      {narrowing}
      {readState === "partial" && !saidInPlace && (
        <Alert
          color="warning"
          variant="flat"
          className="mb-4"
          title={t("partial.title")}
          description={t("partial.description")}
          endContent={
            <Button
              size="sm"
              color="warning"
              variant="flat"
              isLoading={signals.isFetching || pending.isFetching}
              onPress={retry}
            >
              {t("partial.retry")}
            </Button>
          }
        />
      )}
      {/* All clear only when every read answered. */}
      {nothingNow && !run && readState === "rows" ? (
        <div className="flex flex-col gap-4">
          <AllClear narrowed={narrowed} />
          {later}
        </div>
      ) : (
        <div
          data-layout={beside ? "beside" : "one"}
          className={`grid grid-cols-1 items-start gap-6 ${
            beside ? "lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]" : ""
          }`}
        >
          {/* Keyed, so a half-written answer survives a change of order. */}
          {readyFirst ? [ready, you] : [you, ready]}
          {/* On one narrow column, what can wait comes after what is ready. */}
          {!wide && later}
        </div>
      )}
      {drawer}

      <ConfirmModal
        isOpen={rejectOpen}
        onClose={() => setRejectOpen(false)}
        onConfirm={() => void rejectRows(picked, rejectReason.trim())}
        title={t("reject.title", { n: picked.length })}
        consequence={t("reject.consequence")}
        confirmLabel={t("picked.reject", { n: picked.length })}
        isPending={batchReject.isPending}
      >
        <Textarea
          label={t("reject.reason")}
          description={t("reject.reasonHint")}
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

// ── Parts ────────────────────────────────────────────────────────────────────

/** One part of the page: its name, how many it lists, and what it holds. */
function Part({
  title,
  count,
  hint,
  action,
  children,
}: {
  title: string;
  /** null: not known, so not said. */
  count: number | null;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div className="flex min-h-8 items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="type-heading font-medium text-foreground">
            {title}
            {count !== null && (
              <span className="tabular type-meta font-normal text-foreground/65">
                {" "}
                {count}
              </span>
            )}
          </h2>
          {hint && <p className="type-meta text-foreground/65">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return (
    <section className="rounded-xl bg-content1 ring-1 ring-inset ring-foreground/10">
      <ResourceRowEmpty message={children} />
    </section>
  );
}

/** Rows in one card, the first few, then the rest on a press. */
function SideList({
  rows,
  renderRow,
}: {
  rows: readonly ReviewRow[];
  renderRow: (row: ReviewRow) => ReactNode;
}) {
  const t = useT(CATALOGS);
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, SIDE_SHOWN);
  return (
    <div className="divide-y divide-foreground/10 rounded-xl bg-content1 ring-1 ring-inset ring-foreground/10">
      {shown.map(renderRow)}
      {shown.length < rows.length && (
        <div className="px-2 py-1.5">
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => setAll(true)}
          >
            {t("list.showMore", { n: rows.length - shown.length })}
          </Button>
        </div>
      )}
    </div>
  );
}

/** What the needs-you rule says can wait: one line with its number. */
function CanWait({
  rows,
  floor,
  renderRow,
}: {
  rows: readonly ReviewRow[];
  floor: boolean;
  renderRow: (row: ReviewRow) => ReactNode;
}) {
  const t = useT(CATALOGS);
  const [open, setOpen] = useState(false);
  return (
    <section data-can-wait="" className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-left hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <ChevronRight
          aria-hidden
          className={`h-3.5 w-3.5 shrink-0 text-foreground/55 transition-transform ${
            open ? "rotate-90" : ""
          }`}
        />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="type-body font-medium text-foreground">
            {floor
              ? t("later.titleFloor", { n: rows.length })
              : t("later.title", { n: rows.length })}
          </span>
          <span className="type-meta text-foreground/65">
            {t("later.hint")}
          </span>
        </span>
      </button>
      {open && <SideList rows={rows} renderRow={renderRow} />}
    </section>
  );
}

/** Nothing waits, and every read said so. */
function AllClear({ narrowed }: { narrowed: "session" | "filtered" | null }) {
  const t = useT(CATALOGS);
  return (
    <section
      data-all-clear=""
      className="flex flex-col items-center gap-2 rounded-xl bg-content1 px-6 py-12 text-center ring-1 ring-inset ring-foreground/10"
    >
      <CircleCheck aria-hidden className="h-6 w-6 text-status-healthy" />
      <h2 className="type-heading font-medium text-foreground">
        {narrowed ? t(`empty.${narrowed}`) : t("empty.title")}
      </h2>
      {!narrowed && (
        <p className="max-w-md type-caption text-foreground/75">
          {t("empty.body")}
        </p>
      )}
    </section>
  );
}

/** The ticked requests of an open job: approve or reject them together. */
function PickedBar({
  count,
  busy,
  onClear,
  onReject,
  onApprove,
}: {
  count: number;
  busy: boolean;
  onClear: () => void;
  onReject: () => void;
  onApprove: () => void;
}) {
  const t = useT(CATALOGS);
  return (
    <div
      role="toolbar"
      aria-label={t("picked.label")}
      className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-lg bg-content2 px-3 py-2 ring-1 ring-inset ring-foreground/10"
    >
      <span className="flex-1 type-meta text-foreground/85">
        {t("picked.count", { n: count })}
      </span>
      <Button size="sm" variant="light" isDisabled={busy} onPress={onClear}>
        {t("picked.clear")}
      </Button>
      <Button
        size="sm"
        variant="flat"
        color="danger"
        startContent={<X className="h-3.5 w-3.5" aria-hidden />}
        isDisabled={busy}
        onPress={onReject}
      >
        {t("picked.reject", { n: count })}
      </Button>
      <Button size="sm" variant="flat" isDisabled={busy} onPress={onApprove}>
        {t("picked.approve", { n: count })}
      </Button>
    </div>
  );
}

/**
 * What the address narrows the page to (a session, a project, a type), each
 * with its way back to everything. Nothing when it narrows nothing.
 */
function Narrowing({
  sessionId,
  projectName,
  filter,
  onClear,
}: {
  sessionId: string | null;
  projectName: string | null;
  filter: ReviewFilter;
  onClear: (...params: string[]) => void;
}) {
  const t = useT(CATALOGS);
  const typed = filter === "all" || filter === "history" ? null : filter;
  return (
    <>
      {sessionId && (
        <SessionFilter
          sessionId={sessionId}
          onClear={() => onClear("session")}
        />
      )}
      {(projectName !== null || typed) && (
        <FilterRow
          filters={
            <>
              {projectName !== null && (
                <Button
                  size="sm"
                  variant="flat"
                  radius="md"
                  endContent={<X className="h-3.5 w-3.5" aria-hidden />}
                  onPress={() => onClear("project", "group")}
                >
                  {t("only.project", { name: projectName })}
                </Button>
              )}
              {typed && (
                <FilterChip
                  label={t("only.label")}
                  param="type"
                  allLabel={t("only.all")}
                  value={typed}
                  options={(["access", "changes", "asks"] as const).map(
                    (k) => ({ id: k, label: t(`only.${k}`) })
                  )}
                />
              )}
            </>
          }
        />
      )}
    </>
  );
}

/** The access request a row stands for (Access P3), or null. */
function accessRequestIdOf(row: ReviewRow): string | null {
  return row.detail?.kind === "access-request" ? row.detail.requestId : null;
}

/** What a row opens in the drawer, or null when its door leads elsewhere. */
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
    // The page's context read knows the row by its signal.
    lens: { ...row.lens, key: signalIdOf(row.lens.key) },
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
