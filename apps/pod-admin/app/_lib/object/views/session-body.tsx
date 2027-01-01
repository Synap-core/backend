"use client";

/**
 * One session — the ONE body, drawn in a frame: `/open/session/:id` (the
 * receiver card, any reader of the session; the console's `/sessions/:id`
 * redirects there since Jobs left the console). The frame owns only the
 * chrome — how loading, a failure and the page itself are wrapped, and where a
 * session lives in it; everything the reader sees and can do is decided here,
 * once, so the two pages cannot drift.
 *
 * Read door: `focusSessions.get` (user-floored; a member of a shared session
 * reads it too). `viewerRole` decides the acts — a member reads, never writes
 * (decision C), so a member sees no buttons at all rather than buttons that
 * fail. For the owner:
 *   • The status moves (`sessionMoves`, `../session-status.ts`): the next one
 *     is the header's primary — Accept on a draft, Close on a running
 *     session, Resume on a paused one, Start on an appointment — and the rest
 *     sit in the overflow menu. Each goes through its own door
 *     (`useSessionMoves`); ending moves (close, cancel, discard) confirm.
 *   • Run again — once it has ended: a NEW session that re-reads this one's
 *     stored sources, added on top (`mode: "add"`). The dry run answers first
 *     and its plan is the confirm's impact preview; `replace`
 *     (revert-then-rerun) stays in the app.
 *   • Revert — undo what this session applied. Secondary: in the danger zone.
 * A door asking for the session's room (`?view=room`, `objectDoorExit`)
 * opens its room beside the session on arrival (`RoomSection`'s
 * `openOnArrival`, `useOpenBesideOnArrival`).
 *
 * Layout A (founder, 2026-10-28): the body at a document's width with a rail
 * beside it, in both frames (`ObjectPage`'s `rail`). The main column, top →
 * down: who started it, the session it is part of, and where it lives
 * (chips, each a door); who runs it now — the agent, its computer, since
 * when, or nobody and what to do about it (`session-run.tsx`, from the
 * packet's `holder`); what it waits
 * on the owner for — the agents' questions and blockers, answered in place,
 * and the changes it proposed, each a door to its review
 * (`session-needs-you.tsx`), led by where its run stands — the stages, the
 * gates waiting, a stop and its Continue (`work-section.tsx`, `statusOf`
 * work); what it left — its report
 * (`focusSessions.document`), its outputs (`focusSessions.outputs`, 5 then
 * "Show all") and the sessions it spawned (the packet's `children`, the rest
 * through `focusSessions.browse` by `parentSessionId`); its
 * room (the session channel, from the continuation packet's `room`), read
 * beside the page (the beside panel, `?beside=channel:<id>`) or on
 * `/open/channel/:id`. The rail: its
 * criteria, one the owner grades graded right there (and so not again in Needs
 * you), what it owes (declared deliverables), then the facts.
 * Every section with nothing in it is OMITTED; a section whose read failed
 * says so. All doors read through the same session floor as `get`.
 *
 * The changes waiting ON the session (wave 7 slice 4; not the ones it
 * proposed, which Needs you lists): "1 proposed change" under the header
 * opens the oldest IN PLACE of the main column, the session with its step,
 * outputs and criteria marked, decided there through the request's own body
 * and bar (`proposed-changes.tsx`); once decided, the session is read again.
 */

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import {
  Activity,
  Ban,
  Check,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock,
  CornerLeftUp,
  Layers,
  MoreHorizontal,
  Pause,
  Play,
  RotateCw,
  TriangleAlert,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import {
  resolveObjectNoun,
  resolveProvenanceLabel,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import {
  OPEN_SESSION_STATUSES,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import { isImportRunSession } from "@synap-core/types/imports";
import { trpc } from "../../../../lib/trpc";
import { openIn, publisherExit } from "../../../../lib/open-in";
import { ExitLink } from "../../../../lib/exit-link";
import {
  formatRelative,
  formatTimestamp,
  isUuid,
} from "../../../../lib/format";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { ErrorNote, errorDetail } from "../../copy-button";
import {
  sessionCanCancel,
  sessionCanRevert,
  sessionSummary,
  shortDescription,
} from "../object-summaries";
import { kindIcon } from "../kind-icon";
import { AgentMark, Pill } from "../provenance-chips";
import {
  ProposedChangesChip,
  ProposedChangesDoor,
  useProposedChanges,
} from "../proposed/proposed-changes";
import {
  criteriaVerdictMark,
  criterionRows,
  deliverableRows,
  draftSummary,
  madeSection,
  outputLanes,
  holdsRun,
  sessionChildren,
  sessionParent,
  railGradedKeys,
  sessionMoves,
  sessionRoom,
  sessionStarter,
  sessionStatusMark,
  type CriterionRow,
  type DeliverableRow,
  type LineageRow,
  type SessionGlyph,
  type SessionMove,
  type SessionMoveKey,
  type SessionChildren,
  type SessionParent,
  type SessionRoom,
  type SessionStarter,
  primaryMoveFilled,
} from "../session-status";
import { objectViewsT } from "./copy";
import { BranchLevel } from "./session-branches";
import { branchInput } from "../session-branches";
import {
  RUN_LINE_REFETCH_MS,
  SessionRunSection,
  runLineRefetchMs,
} from "./session-run";
import { sessionRunView } from "../agent-runs";
import { useSessionMoves } from "../use-session-moves";
import { SESSION_CANCEL_ANCHOR } from "../../needs-you/door-route";
import {
  CriterionGrade,
  NeedsYouSection,
  ProposedChangesSection,
  useSessionAsksWait,
} from "./session-needs-you";
import {
  BesideFirstLink,
  ObjectPageLink,
  useOpenBesideFirst,
  useOpenBesideOnArrival,
} from "../../beside/beside-door";
import { HandBackCard, useSessionHandBack } from "./hand-back-card";
import { SessionGoal } from "./session-goal";
import { firstMadePage, MadePage, MadeRow } from "./session-made";
import { useWorkRead, WorkSection } from "./work-section";
import { PlanStepsSection } from "./plan-steps-section";
import {
  ImportRunSection,
  useImportRunRead,
} from "../import-run/import-run-section";
import { ImportRunLine } from "../import-run/import-run-line";
import { ImportRunMadeSection } from "../import-run/import-run-made";
import { importRunT } from "../import-run/copy";
import {
  importRunRefetchMs,
  importRunStage,
  reviewLeads,
  runMadeOf,
  runMadeShown,
  runProgressOf,
} from "../import-run/import-run-model";
import { sessionReviewHref } from "../../../proposal/[id]/proposal-session-model";
import { gatesDrawnAbove, restartPlace } from "../work-model";
import { couldNotLoad, loadFailure } from "../load-failure";
import { useReauthOnUnauthorized } from "../use-reauth";
import type { ObjectFrame } from "./object-frame";
import { ObjectVersions } from "./object-versions";
import { versionsT } from "./versions-copy";
import { homeSubject } from "../../scope-home/model";
import { SectionCard } from "../../../(admin)/components/section-card";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { ContentBlock, DocumentContentSection } from "../content/content-block";
import { documentContent } from "../content/document-model";
import { objectPage, prepareContent } from "../content/markdown-model";

/** Deliverables, criteria and outputs shown before "Show all". */
const LIST_CAP = 5;

/** The mark's glyph, as an icon. */
const GLYPH_ICON: Partial<Record<SessionGlyph, LucideIcon>> = {
  draft: CircleDashed,
  clock: Clock,
  moving: Activity,
  pause: Pause,
  check: Check,
  stopped: Ban,
  alert: TriangleAlert,
  "dashed-circle": CircleDashed,
};

/** Each move's icon in the overflow menu. */
const MOVE_ICON: Record<SessionMoveKey, LucideIcon> = {
  accept: Check,
  discard: CircleX,
  start: Play,
  pause: Pause,
  resume: Play,
  close: CircleCheck,
  cancel: Ban,
};

export function SessionBody({
  id,
  frame,
  openRoom = false,
}: {
  id: string;
  frame: ObjectFrame;
  /** The page was asked for its room (`?view=room`): open it beside on arrival. */
  openRoom?: boolean;
}) {
  const router = useRouter();
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const query = trpc.focusSessions.get.useQuery(
    { id },
    {
      retry: false,
      // The run line moves on its own while a run is live or starting, or
      // while an import run's background read moves (its progress line).
      refetchInterval: (q) =>
        q.state.data
          ? runLineRefetchMs(runViewOf(q.state.data)) ||
            importProgressRefetchMs(q.state.data.metadata)
          : false,
    }
  );
  // The branches' first level starts WITH the packet, not after it: the
  // Sub-sessions section reads the same key (`branchInput`), so it finds the
  // answer (and each row's agent) already there.
  trpc.focusSessions.browse.useQuery(branchInput(id, false), { retry: false });
  const report = trpc.focusSessions.document.useQuery(
    { sessionId: id },
    { enabled: Boolean(query.data), retry: false }
  );
  const outputs = trpc.focusSessions.outputs.useQuery(
    { sessionId: id },
    { enabled: Boolean(query.data), retry: false }
  );
  // The space's name; a pod-wide session has none (`workspaceId` is TEXT,
  // `workspaces.get` takes a uuid — hence the guard).
  const workspaceId = query.data?.workspaceId ?? null;
  const workspace = trpc.workspaces.get.useQuery(
    { id: workspaceId ?? "" },
    { enabled: !!workspaceId && isUuid(workspaceId), retry: false }
  );
  // The room's name. Its messages come with the session (the packet's room).
  const channelId = query.data?.channelId ?? null;
  const channel = trpc.chat.getChannel.useQuery(
    { channelId: channelId ?? "", includeContext: false },
    { enabled: !!channelId, retry: false }
  );
  // A revert changes the session, the lists it sits in and what the pod says
  // needs attention.
  const invalidate = () =>
    Promise.all([
      utils.focusSessions.get.invalidate({ id }),
      utils.focusSessions.browse.invalidate(),
      utils.focusSessions.owed.invalidate(),
      utils.signals.invalidate(),
    ]);

  const moves = useSessionMoves(id);
  const [confirming, setConfirming] = useState<SessionMove | null>(null);
  // Arriving by the `session:cancel` door: its confirm opens, once.
  const loaded = query.data;
  useEffect(() => {
    if (!loaded || window.location.hash !== `#${SESSION_CANCEL_ANCHOR}`) return;
    const cancel = sessionMoves(loaded).more.find((m) => m.key === "cancel");
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search
    );
    if (cancel) setConfirming(cancel);
  }, [loaded]);
  // Where its work stands (the same read the section below draws): a run the
  // reader may continue keeps ONE restart at rest, and its gate cards are not
  // listed again under Proposed changes.
  // An import run (an import run IS its session) is moved by the pod itself:
  // while it still brings items in or reads them, its stage and its items are
  // read again (`importRunRefetchMs`), and stop once the stage moves on.
  const importRun = isImportRunSession(query.data?.metadata);
  const work = useWorkRead(id, {
    refetchInterval: (read) =>
      importRun ? importRunRefetchMs(importRunStage(read, id)?.key) : false,
  });
  const importStage = importRun ? importRunStage(work.read, id) : null;
  const importRefetchMs = importRunRefetchMs(importStage?.key);
  const runRead = useImportRunRead(id, {
    enabled: importRun,
    refetchMs: importRefetchMs,
  });
  const waitingForReview =
    runRead.data?.status === "import" ? runRead.data.items.proposed.total : 0;

  // Two mutations, not one with a flag: the dry run's pending state must
  // never spin the real run's confirm button (`ConfirmModal.isPending`).
  const rerunPreview = trpc.focusSessions.rerun.useMutation();
  const rerun = trpc.focusSessions.rerun.useMutation({
    onSuccess: (result) => {
      if (result.ok && result.status !== "dry_run") {
        rerunPreview.reset();
        const next = frame.pathFor?.("session", result.sessionId);
        if (next) router.push(next);
      }
    },
  });
  const revert = trpc.focusSessions.revert.useMutation({
    onSuccess: invalidate,
  });
  const proposed = useProposedChanges(id, {
    onLanded: () => void query.refetch(),
  });
  // An agent's hand-back (decision 79eb0b7b): the owner's card leads the
  // body, and its answer is the page's one filled button. Needs you's own
  // read (one query key), only for the owner who answers it.
  const handBackRead = useSessionHandBack(
    id,
    query.data?.viewerRole === "owner"
  );
  // Only the owner is asked (Needs you is the owner's): the same read.
  const asksWait = useSessionAsksWait(id, query.data?.viewerRole === "owner");

  useReauthOnUnauthorized(
    query.error,
    report.error,
    outputs.error,
    workspace.error,
    channel.error,
    ...moves.errors,
    rerunPreview.error,
    rerun.error,
    revert.error
  );

  if (query.isLoading) return frame.loading("Loading session…");
  const session = query.data;
  const fail = loadFailure(query.error, "Session");
  if (fail || !session) {
    return frame.failure({
      kind: "session",
      id,
      failure: fail ?? couldNotLoad("Session"),
    });
  }

  const title = resolveSessionTitle(session) || "Untitled session";
  const owner = session.viewerRole === "owner";
  const run = runViewOf(session);
  const runIsTheNextMove = owner && run.kind === "not_running";
  const handBackOpen = owner && handBackRead.handBack !== null;
  const mark = sessionStatusMark(session);
  const { primary, more } = sessionMoves(session);
  const cancelMove = more.find((m) => m.key === "cancel");
  // An import run on Review with items waiting: the header's ONE filled
  // button is "Review N items" (founder product question B, default), the
  // status move steps back, and the Items section draws no second door.
  const reviewButton =
    owner && importRun && reviewLeads(importStage?.key, waitingForReview) ? (
      <Button
        as={Link}
        href={sessionReviewHref(id)}
        size="sm"
        radius="md"
        color="primary"
        variant="solid"
      >
        {importRunT()("items.reviewButton", { n: waitingForReview })}
      </Button>
    ) : null;
  // What the run made, once a proposal of it is approved (decision
  // 99b638b1): drawn at the top of its body, never while the header leads
  // with Review. Its "Create this vault's home" is then the page's ONE
  // filled button (the owner's), so the status move steps back.
  const runMade =
    importRun && !reviewButton && runRead.data?.status === "import"
      ? runMadeOf(runRead.data)
      : null;
  const madeShown = runMadeShown(runMade) ? runMade : null;
  const homeLeads = owner && !!madeShown?.homeInvite;
  const open = (OPEN_SESSION_STATUSES as readonly string[]).includes(
    session.status
  );
  const starter = sessionStarter(session);
  const room = sessionRoom(
    session.continuation.room,
    session.channelId,
    session.participants,
    owner
  );
  const evaluation = session.continuation.evaluation;
  const criteria =
    evaluation.status === "ok"
      ? criterionRows(
          evaluation.criteria,
          evaluation.evaluations,
          session.metadata
        )
      : [];
  // The criteria the rail grades: those it shows before "Show all". Any
  // further one keeps its grade in Needs you, so no grade is hidden.
  const railGraded = railGradedKeys(criteria, LIST_CAP);
  // The checks the AI used up: no card asks for them, so the rail offers the
  // owner's grade on each, past the cap too.
  const spentChecks = new Set(
    evaluation.status === "ok"
      ? evaluation.evaluations
          .filter((e) => e.checksSpent)
          .map((e) => e.criterionKey)
      : []
  );
  // The grades the owner gave: each keeps a door to change it.
  const givenGrades = new Map<string, "pass" | "fail">();
  if (evaluation.status === "ok")
    for (const e of evaluation.evaluations)
      if (e.evaluatorKind === "human" && e.verdict !== "unmeasured")
        givenGrades.set(e.criterionKey, e.verdict);
  const deliverables = deliverableRows(session.expectedOutputs);
  const project =
    session.continuation.project.status === "ok"
      ? session.continuation.project.project
      : null;
  // Where it came from and what it spawned: each a door to that session's
  // page in this frame (`/open/session/:id`).
  const parent = sessionParent(session.continuation.parent);
  const children = sessionChildren(session.continuation.children);
  // Which lane fills which output (W7): the output names its lanes, each
  // child row names the output it fills.
  const lanes = outputLanes(children);
  const made = madeSection(outputs);
  const madePage = made.state === "ok" ? firstMadePage(made.items) : null;
  const sessionHref = (sid: string) =>
    frame.pathFor?.("session", sid) ?? objectPage("session", sid);
  // Picking a move that ends work opens its confirm; the rest go straight
  // through their door.
  const pick = (m: SessionMove) =>
    m.confirm ? setConfirming(m) : moves.run(m);
  const canRerun =
    owner && !sessionCanCancel(session.status) && session.rerun?.available;
  // Continue (the section below) resumes THIS session where it stopped; Run
  // again starts a NEW one. When Continue is on offer it is the restart at
  // rest, and Run again waits in More, saying the difference.
  const restart = restartPlace({
    canRerun: !!canRerun,
    loading: work.query.isLoading,
    read: work.read,
  });
  const previewRerun = () =>
    rerunPreview.mutate({ sessionId: id, mode: "add", dryRun: true });
  const canRevert = owner && sessionCanRevert(session.status);
  // Named, not inlined: `exit-door.test.ts` reads "Pending: x." as a dead
  // control naming a missing procedure.
  const reverting = revert.isPending;
  const goal = shortDescription(session.goal);
  const preview = rerunPreview.data;
  const refusal =
    rerun.data && !rerun.data.ok
      ? rerun.data.message
      : preview && !preview.ok
        ? preview.message
        : null;

  const normal = frame.object({
    header: {
      breadcrumb: frame.breadcrumb?.(title),
      kind: "session",
      title,
      provenance: <ProposedChangesChip changes={proposed} />,
      // Only the owner decides a draft, so only the owner is told how.
      summary:
        mark?.draft && owner
          ? draftSummary(starter, holdsRun(session.metadata))
          : sessionSummary({
              ...session,
              holder:
                session.continuation.holder?.status === "ok"
                  ? session.continuation.holder.holder
                  : null,
            }),
      status: mark
        ? {
            kind: mark.kind,
            label: mark.label,
            icon: mark.glyph ? GLYPH_ICON[mark.glyph] : undefined,
          }
        : null,
      primaryAction: withReview(
        reviewButton,
        primary ? (
          <Button
            size="sm"
            radius="md"
            color="primary"
            // One filled button: when nobody runs it, getting it run is the
            // next move (Who runs it), reviewing an import run's items is,
            // or an open change's Approve is, so the status move steps back.
            variant={
              !homeLeads &&
              primaryMoveFilled({
                runIsTheNextMove,
                changeOpen: proposed.open,
                handBackOpen,
                reviewIsTheNextMove: !!reviewButton,
                askWaits: owner && asksWait,
              })
                ? "solid"
                : "flat"
            }
            isLoading={moves.pending === primary.key}
            isDisabled={moves.pending !== null && moves.pending !== primary.key}
            onPress={() => pick(primary)}
          >
            {primary.label}
          </Button>
        ) : restart === "header" ? (
          <Button
            size="sm"
            radius="md"
            color="primary"
            variant="flat"
            isLoading={rerunPreview.isPending}
            onPress={previewRerun}
          >
            Run again
          </Button>
        ) : undefined
      ),
      secondaryActions: (
        <>
          {(more.length > 0 || restart === "more") && (
            <MoreMoves
              moves={more}
              busy={moves.pending !== null || rerunPreview.isPending}
              onPick={pick}
              extra={
                restart === "more"
                  ? [
                      {
                        key: "rerun",
                        label: "Run again",
                        description:
                          "Start a new session from the first stage. Continue picks this one up where it stopped.",
                        icon: RotateCw,
                        onPress: previewRerun,
                      },
                    ]
                  : []
              }
            />
          )}
        </>
      ),
    },
    facts: [
      ...(session.createdAt
        ? [{ label: "Started", value: <When at={session.createdAt} /> }]
        : []),
      ...(session.closedAt
        ? [{ label: "Ended", value: <When at={session.closedAt} /> }]
        : session.updatedAt
          ? [{ label: "Updated", value: <When at={session.updatedAt} /> }]
          : []),
      ...(session.liveness?.status === "ok" &&
      session.liveness.lastAgentActivityAt
        ? [
            {
              label: "Agent last acted",
              value: <When at={session.liveness.lastAgentActivityAt} />,
            },
          ]
        : []),
    ],
    // Layout A (founder, 2026-10-28): what "done" means and what it owes sit
    // beside the work, read alongside it; the facts close the rail.
    rail: (
      <>
        <CriteriaSection
          rows={criteria}
          verdict={
            evaluation.status === "ok"
              ? criteriaVerdictMark(evaluation.verdict)
              : null
          }
          failed={evaluation.status === "unavailable"}
          onRetry={() => void query.refetch()}
          gradeIn={owner ? id : null}
          graded={railGraded}
          spent={spentChecks}
          given={givenGrades}
        />
        <DeliverablesSection
          rows={deliverables}
          lanes={lanes}
          hrefFor={sessionHref}
        />
      </>
    ),
    railLabel: "Criteria, deliverables and facts",
    advanced: {
      ids: [
        { label: "Session id", value: session.id },
        ...(session.workspaceId
          ? [{ label: "Space id", value: session.workspaceId }]
          : []),
        ...(session.channelId
          ? [{ label: "Room id", value: session.channelId }]
          : []),
      ],
    },
    danger: canRevert
      ? [
          {
            key: "revert",
            label: "Revert this session",
            description: "Undo the changes this session applied.",
            consequence: (
              <>
                Every change this session applied is undone, newest first,
                through the same revert a single proposal uses. Anything edited
                since is left in place and named. A message or email it already
                sent cannot be unsent. The session itself stays, with a record
                of what was reverted.
              </>
            ),
            confirmLabel: "Revert changes",
            confirmColor: "danger",
            isPending: reverting,
            onConfirm: () => revert.mutateAsync({ sessionId: id }),
          },
        ]
      : undefined,
    children: (
      <ProposedChangesDoor changes={proposed} chip={false}>
        {/* What the agent handed back leads everything: what it did, what
          to look at, the question and what the answer moves. */}
        {owner && (
          <HandBackCard sessionId={id} channelId={session.channelId ?? null} />
        )}
        <Provenance
          starter={starter}
          parent={parent}
          sessionHref={sessionHref}
          space={
            session.workspaceId
              ? {
                  id: session.workspaceId,
                  name: workspace.data?.name ?? null,
                }
              : null
          }
          project={project}
        />
        {goal && goal !== title && (
          <p className="type-caption leading-relaxed text-foreground/80">
            {goal}
          </p>
        )}
        {!owner && (
          <p className="type-meta text-foreground/65">
            You can read this session. Only its owner can change it.
          </p>
        )}
        {revert.data && (
          <p className="type-meta text-foreground/65" role="status">
            Reverted {revert.data.counts.reverted}
            {revert.data.counts.partial > 0
              ? ` · ${revert.data.counts.partial} partly (edited since)`
              : ""}
            {revert.data.counts.skipped > 0
              ? ` · ${revert.data.counts.skipped} left as they were`
              : ""}
            {revert.data.counts.failed > 0
              ? ` · ${revert.data.counts.failed} failed`
              : ""}
            .
          </p>
        )}
        {refusal && <ErrorNote message={refusal} />}
        {moves.notice && (
          <p
            role="status"
            className={
              moves.notice.warning
                ? "type-meta text-warning"
                : "type-meta text-foreground/65"
            }
          >
            {moves.notice.text}
          </p>
        )}

        {/* What an import run made leads its body: the result, and the one
          invitation to draw its home. */}
        {madeShown && (
          <ImportRunMadeSection made={madeShown} canMakeHome={owner} />
        )}

        {/* An open import run with no agent on it runs on the pod: never "Hand it to an agent". */}
        {importRun &&
        open &&
        (run.kind === "unhanded" || run.kind === "none") ? (
          <ImportRunLine
            stage={importStage}
            progress={runProgressOf(session.metadata)}
          />
        ) : (
          <SessionRunSection
            sessionId={id}
            work={session.work}
            view={run}
            owner={owner}
            onRetry={() => void query.refetch()}
            quiet={handBackOpen}
          />
        )}
        {owner && session.playbookId && (
          <SessionGoal sessionId={id} onChanged={() => void query.refetch()} />
        )}
        <WorkSection subjectId={id} self sessionHref={sessionHref} />
        {owner && (
          <NeedsYouSection
            sessionId={id}
            gradedInRail={railGraded}
            channelId={session.channelId ?? null}
            nextMove={{
              move: primary,
              pending: moves.pending,
              onPick: pick,
              ...(cancelMove ? { onCancel: () => pick(cancelMove) } : {}),
            }}
          />
        )}
        <ProposedChangesSection
          sessionId={id}
          drawnAbove={gatesDrawnAbove({
            loading: work.query.isLoading,
            read: work.read,
          })}
        />
        {/* An import run's items, only on a session that is one. */}
        {importRun && (
          <ImportRunSection
            sessionId={id}
            refetchMs={importRefetchMs}
            reviewInHeader={!!reviewButton}
          />
        )}

        {report.isLoading ? (
          <DocumentContentSection title="Report" content={null} />
        ) : report.error ? (
          <DocumentContentSection
            title="Report"
            content={documentContent(report.error, undefined)}
          />
        ) : report.data?.content?.trim() ? (
          <ContentBlock
            title="Report"
            prepared={prepareContent(report.data.content, "markdown")}
          />
        ) : null}

        {made.state === "failed" && (
          <SectionCard variant="flat" title={t("session.made.title")}>
            <ResourceRowError
              message={t("session.made.failed")}
              onRetry={() => void outputs.refetch()}
            />
          </SectionCard>
        )}
        {made.state === "ok" && (
          <SectionCard
            variant="flat"
            title={t("session.made.title")}
            count={made.items.length}
          >
            <CappedList
              items={made.items.map((output) => ({
                key: output.id,
                output,
              }))}
              noun="outputs"
              render={({ output }) => <MadeRow output={output} />}
            />
          </SectionCard>
        )}
        {madePage && (
          <MadePage
            documentId={madePage.documentId}
            title={madePage.output.title || "Untitled"}
          />
        )}
        <PlanStepsSection sessionId={id} hrefFor={sessionHref} />
        <SubSessionsSection
          sessionId={id}
          view={children}
          deliverables={deliverables}
          hrefFor={sessionHref}
          onRetry={() => void query.refetch()}
        />
        <RoomSection
          room={room}
          name={channel.data?.channel.title?.trim() || null}
          onRetry={() => void query.refetch()}
          openOnArrival={openRoom}
        />
        {[...moves.errors, rerunPreview.error, rerun.error, revert.error].map(
          (err, i) =>
            err && err.data?.code !== "UNAUTHORIZED" ? (
              <ErrorNote
                key={i}
                message={
                  err.data?.code === "FORBIDDEN"
                    ? "You can’t change this session."
                    : "That didn’t go through. Try again."
                }
                detail={errorDetail(err)}
              />
            ) : null
        )}

        {confirming && (
          <ConfirmModal
            isOpen
            onClose={() => setConfirming(null)}
            onConfirm={() => moves.run(confirming, () => setConfirming(null))}
            {...confirmCopy(confirming.key, title)}
            confirmColor="warning"
            isPending={moves.pending === confirming.key}
          />
        )}
        <ConfirmModal
          isOpen={Boolean(preview?.ok && preview.status === "dry_run")}
          onClose={() => rerunPreview.reset()}
          onConfirm={() => rerun.mutate({ sessionId: id, mode: "add" })}
          title="Run this session again?"
          consequence={
            preview?.ok && preview.status === "dry_run" ? (
              <>
                A new session re-reads {preview.plan.sources.selected}{" "}
                {preview.plan.sources.selected === 1 ? "source" : "sources"}{" "}
                with the current guidelines and adds its results on top of what
                this one applied — nothing here is reverted. About{" "}
                {preview.plan.estimatedStructureCalls} AI{" "}
                {preview.plan.estimatedStructureCalls === 1 ? "call" : "calls"}
                {preview.plan.cap.withinCap
                  ? "."
                  : `, over the ${preview.plan.cap.max}-call limit — it won’t start.`}
              </>
            ) : null
          }
          confirmLabel="Run again"
          confirmColor="warning"
          isConfirmDisabled={
            !(
              preview?.ok &&
              preview.status === "dry_run" &&
              preview.availability.available &&
              preview.plan.cap.withinCap
            )
          }
          isPending={rerun.isPending}
        />
      </ProposedChangesDoor>
    ),
  });
  return (
    <ObjectVersions
      frame={frame}
      kind="session"
      id={id}
      title={title}
      subject={homeSubject("session", id)}
      workspaceId={session.workspaceId ?? null}
      loading="Loading session…"
      mark={
        owner && (asksWait || runIsTheNextMove || handBackOpen)
          ? versionsT()("mark.needsYou")
          : session.status === "paused"
            ? resolveStatusLabel(session.status)
            : null
      }
    >
      {normal}
    </ObjectVersions>
  );
}

/** A relative time, the absolute one on hover. */
function When({ at }: { at: Date | string | null | undefined }) {
  const d = at instanceof Date ? at : at ? new Date(at) : null;
  if (!d || Number.isNaN(d.getTime())) return <>{formatRelative(at)}</>;
  return (
    <time dateTime={d.toISOString()} title={formatTimestamp(d)}>
      {formatRelative(d)}
    </time>
  );
}

/** The moves after the primary, in the header's overflow menu. */
/** An action in More that is not a status move (Run again). */
interface MoreExtra {
  key: string;
  label: string;
  /** One line saying how it differs from what is on the page. */
  description: string;
  icon: LucideIcon;
  onPress: () => void;
}

function MoreMoves({
  moves,
  busy,
  onPick,
  extra = [],
}: {
  moves: SessionMove[];
  busy: boolean;
  onPick: (m: SessionMove) => void;
  extra?: MoreExtra[];
}) {
  return (
    <Dropdown>
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label="More"
          title="More"
          isDisabled={busy}
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownTrigger>
      <DropdownMenu
        aria-label="More"
        onAction={(key) => {
          const x = extra.find((e) => e.key === key);
          if (x) return x.onPress();
          const m = moves.find((y) => y.key === key);
          if (m) onPick(m);
        }}
      >
        {[
          ...moves.map((m) => {
            const Icon = MOVE_ICON[m.key];
            return (
              <DropdownItem
                key={m.key}
                color={m.confirm ? "warning" : "default"}
                startContent={<Icon aria-hidden className="h-3.5 w-3.5" />}
              >
                {m.label}
              </DropdownItem>
            );
          }),
          ...extra.map((x) => (
            <DropdownItem
              key={x.key}
              description={x.description}
              startContent={<x.icon aria-hidden className="h-3.5 w-3.5" />}
            >
              {x.label}
            </DropdownItem>
          )),
        ]}
      </DropdownMenu>
    </Dropdown>
  );
}

/** What an ending move asks before it goes through. */
function confirmCopy(
  key: SessionMoveKey,
  title: string
): { title: string; consequence: ReactNode; confirmLabel: string } {
  switch (key) {
    case "discard":
      return {
        title: "Discard this draft?",
        consequence: (
          <>
            “{title}” ends as cancelled. Nothing is deleted: it, its room and
            its history stay readable. Changes waiting on its work are
            withdrawn.
          </>
        ),
        confirmLabel: "Discard draft",
      };
    case "close":
      return {
        title: "Close this session?",
        consequence: (
          <>
            “{title}” is marked closed and leaves the open list. Whatever it
            already applied stays; if it declared criteria that are not met, the
            close records that.
          </>
        ),
        confirmLabel: "Close session",
      };
    default:
      return {
        title: "Cancel this session?",
        consequence: (
          <>
            Work still in flight is stopped where it can be. Anything that
            already applied stays; the session records what was stopped and what
            will still finish. You can revert what applied afterwards.
          </>
        ),
        confirmLabel: "Cancel session",
      };
  }
}

/**
 * Who started it and where it lives, as one line of chips — each a door to
 * its own page when the row names the object. OMITTED when the row names
 * none of them.
 */
function Provenance({
  starter,
  parent,
  sessionHref,
  space,
  project,
}: {
  starter: SessionStarter | null;
  parent: SessionParent;
  sessionHref: (id: string) => string | null;
  space: { id: string; name: string | null } | null;
  project: { id: string; name: string } | null;
}) {
  if (!starter && parent.state === "none" && !space && !project) return null;
  const ProjectIcon = kindIcon("project");
  const t = objectViewsT();
  const parentHref = parent.state === "ok" ? sessionHref(parent.row.id) : null;
  return (
    <div
      role="group"
      aria-label="Who started it and where it lives"
      className="flex flex-wrap items-center gap-1.5"
    >
      {starter && <StarterChip starter={starter} />}
      {parent.state === "ok" && (
        <Pill
          exit={parentHref ? { href: parentHref } : undefined}
          title={parent.row.mark?.label}
        >
          <CornerLeftUp
            aria-hidden
            className="h-3.5 w-3.5 text-foreground/55"
          />
          <span className="text-foreground/55">
            {t("session.lineage.partOf")}
          </span>
          <span className="truncate font-medium text-foreground">
            {parent.row.title}
          </span>
        </Pill>
      )}
      {parent.state === "failed" && (
        <Pill>
          <TriangleAlert aria-hidden className="h-3.5 w-3.5 text-warning" />
          <span>{t("session.lineage.parentFailed")}</span>
        </Pill>
      )}
      {space && (
        <Pill
          exit={openIn({
            kind: "object",
            objectKind: "workspace",
            id: space.id,
          })}
          title={resolveObjectNoun("workspace")}
        >
          <Layers aria-hidden className="h-3.5 w-3.5 text-foreground/55" />
          <span className="truncate">
            {space.name ?? resolveObjectNoun("workspace")}
          </span>
        </Pill>
      )}
      {project && (
        <Pill
          exit={openIn({
            kind: "object",
            objectKind: "project",
            id: project.id,
          })}
          title={resolveObjectNoun("project")}
        >
          <ProjectIcon aria-hidden className="h-3.5 w-3.5 text-foreground/55" />
          <span className="truncate">{project.name}</span>
        </Pill>
      )}
    </div>
  );
}

function StarterChip({ starter }: { starter: SessionStarter }) {
  const by = <span className="text-foreground/55">Started by</span>;
  if (starter.by === "agent") {
    const name = starter.name ?? resolveProvenanceLabel("agent");
    return (
      <Pill
        exit={
          starter.id
            ? openIn({ kind: "object", objectKind: "agent", id: starter.id })
            : undefined
        }
      >
        {by}
        <AgentMark name={name} />
        <span className="truncate font-medium text-foreground">{name}</span>
      </Pill>
    );
  }
  if (starter.by === "person") {
    return (
      <Pill>
        {by}
        <UserRound aria-hidden className="h-3.5 w-3.5 text-foreground/55" />
        <span className="truncate font-medium text-foreground">
          {starter.you ? "You" : resolveProvenanceLabel("human")}
        </span>
      </Pill>
    );
  }
  const Icon = kindIcon(starter.by);
  return (
    <Pill
      exit={
        starter.id
          ? openIn({ kind: "object", objectKind: starter.by, id: starter.id })
          : undefined
      }
    >
      {by}
      <Icon aria-hidden className="h-3.5 w-3.5 text-foreground/55" />
      <span className="truncate font-medium text-foreground">
        {resolveObjectNoun(starter.by)}
      </span>
    </Pill>
  );
}

const ROW =
  "flex items-start gap-3 rounded-lg bg-foreground/[0.02] px-3 py-2.5 ring-1 ring-inset ring-foreground/10";
const DOOR =
  "rounded-sm type-meta text-foreground/70 underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/**
 * The session's room: its name, when the newest message landed and what it
 * said, and its door. "Open room" opens it BESIDE the session, in the
 * page's one beside slot (founder, 5 Dec 2026): the page stays, the room
 * reads next to it, and the panel's own "Open as a page" leads on. Where
 * nothing opens beside (no beside host, the person switched it off, a
 * window under 1024 px), it opens the room's page, as before. The room's
 * name is a link to that page. OMITTED when the session has no room; a room
 * that could not be read says so, with a retry, and keeps its doors.
 */
export function RoomSection({
  room,
  name,
  onRetry,
  openOnArrival = false,
}: {
  room: SessionRoom;
  name: string | null;
  onRetry: () => void;
  /** The page was asked for its room (`?view=room`): open it on arrival. */
  openOnArrival?: boolean;
}) {
  const openBesideFirst = useOpenBesideFirst();
  const channelId = room.state === "none" ? null : room.channelId;
  const href = channelId ? objectPage("channel", channelId) : null;
  // Asked for on arrival: beside first, as the "Open room" door below.
  useOpenBesideOnArrival(openOnArrival, "channel", channelId, href);
  if (room.state === "none") return null;
  const RoomIcon = kindIcon("channel");
  const label = name ?? resolveObjectNoun("channel");
  // Side panel first: beside the session, else its page.
  const openRoom = () => {
    if (channelId && href) openBesideFirst("channel", channelId, href);
  };
  return (
    <SectionCard
      variant="flat"
      title="Room"
      actions={
        channelId ? (
          <button type="button" onClick={openRoom} className={DOOR}>
            Open room
          </button>
        ) : undefined
      }
    >
      {room.state === "failed" ? (
        <ResourceRowError
          message="Its room couldn’t be read."
          onRetry={onRetry}
        />
      ) : (
        <div className={ROW}>
          <RoomIcon
            aria-hidden
            className="mt-0.5 h-4 w-4 shrink-0 text-foreground/55"
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="flex flex-wrap items-baseline gap-x-2">
              {href && channelId ? (
                <BesideFirstLink
                  kind="channel"
                  id={channelId}
                  href={href}
                  className="break-words rounded-sm type-caption font-medium text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  {label}
                </BesideFirstLink>
              ) : (
                <span className="type-caption font-medium text-foreground">
                  {label}
                </span>
              )}
              <span className="type-meta text-foreground/65">
                {room.lastAt ? (
                  <>
                    last message <When at={room.lastAt} />
                  </>
                ) : (
                  "No messages yet"
                )}
              </span>
            </p>
            {room.latest && (
              <p className="line-clamp-2 break-words type-meta text-foreground/75">
                <span className="font-medium text-foreground/85">
                  {room.latest.author}:
                </span>{" "}
                {room.latest.text}
              </p>
            )}
          </div>
        </div>
      )}
    </SectionCard>
  );
}

/**
 * The sessions this one spawned, as a tree: each row a door to its page with
 * its status mark and the agent that opened it, and able to disclose its own
 * sub-sessions (`BranchLevel`, `focusSessions.browse` per level). The first
 * level is the packet's first few and the exact total; "Show all N" reads the
 * rest. OMITTED when it spawned nothing; a failed read says so, with a retry.
 * "Open all branches" leads to the Sessions page rooted here.
 */
function SubSessionsSection({
  sessionId,
  view,
  deliverables,
  hrefFor,
  onRetry,
}: {
  sessionId: string;
  view: SessionChildren;
  /** This session's outputs: a lane's row names the one it fills. */
  deliverables: DeliverableRow[];
  hrefFor: (id: string) => string | null;
  onRetry: () => void;
}) {
  const t = objectViewsT();
  if (view.state === "none") return null;
  const title = t("session.subSessions.title");
  if (view.state === "failed") {
    return (
      <SectionCard variant="flat" title={title}>
        <ResourceRowError
          message={t("session.subSessions.failed")}
          onRetry={onRetry}
        />
      </SectionCard>
    );
  }
  return (
    <SectionCard
      variant="flat"
      title={title}
      count={view.total}
      actions={
        <Link
          href={`/sessions?root=${encodeURIComponent(sessionId)}`}
          className={DOOR}
        >
          {t("session.branches.open")}
        </Link>
      }
    >
      <BranchLevel
        parentId={sessionId}
        hrefFor={hrefFor}
        seed={{ rows: view.rows, total: view.total }}
        deliverables={deliverables}
      />
    </SectionCard>
  );
}

/** A capped list with "Show all N" (ui-composition §4). */
function CappedList<T extends { key: string }>({
  items,
  noun,
  render,
}: {
  items: T[];
  noun: string;
  render: (item: T) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, LIST_CAP);
  return (
    <>
      <ul className="flex flex-col">
        {shown.map((item) => (
          <li
            key={item.key}
            className="flex items-start gap-2 border-b border-foreground/[0.05] py-2 last:border-b-0"
          >
            {render(item)}
          </li>
        ))}
      </ul>
      {!all && items.length > LIST_CAP && (
        <button type="button" onClick={() => setAll(true)} className={DOOR}>
          Show all {items.length} {noun}
        </button>
      )}
    </>
  );
}

/** One row's mark: an icon in the state's tone (the word sits beside it). */
function RowMark({ icon: Icon, tone }: { icon: LucideIcon; tone: string }) {
  return <Icon aria-hidden className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`} />;
}

/**
 * What the session declared it would deliver. OMITTED when it declared none.
 * Each one is a door to where it lives (its `ref`: a pull request, an object),
 * and names the lanes spawned to deliver it, each a door to its session.
 */
function DeliverablesSection({
  rows,
  lanes,
  hrefFor,
}: {
  rows: DeliverableRow[];
  lanes: ReadonlyMap<string, LineageRow[]>;
  hrefFor: (id: string) => string | null;
}) {
  const t = objectViewsT();
  if (rows.length === 0) return null;
  const done = rows.filter((r) => r.done).length;
  return (
    <SectionCard
      variant="flat"
      title="Deliverables"
      hint={`${done} of ${rows.length} delivered`}
    >
      <CappedList
        items={rows}
        noun="deliverables"
        render={(r) => (
          <>
            <RowMark
              icon={r.done ? CircleCheck : CircleDashed}
              tone={r.done ? "text-success" : "text-foreground/45"}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <DeliverableLabel row={r} />
              {(lanes.get(r.key)?.length ?? 0) > 0 && (
                <p className="flex flex-wrap items-baseline gap-x-2 type-meta text-foreground/65">
                  <span>{t("session.deliverables.lanes")}</span>
                  {lanes.get(r.key)!.map((lane) => {
                    const href = hrefFor(lane.id);
                    return href ? (
                      <Link
                        key={lane.key}
                        href={href}
                        className="break-words rounded-sm text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                      >
                        {lane.title}
                      </Link>
                    ) : (
                      <span key={lane.key} className="break-words">
                        {lane.title}
                      </span>
                    );
                  })}
                </p>
              )}
            </div>
            <span className="shrink-0 type-meta text-foreground/65">
              {resolveStatusLabel(r.done ? "done" : "pending")}
            </span>
          </>
        )}
      />
    </SectionCard>
  );
}

/**
 * A deliverable's name as a door to where it lives: a page outside the pod
 * through `ExitLink` (only an https address, `publisherExit`), an object in
 * it through its console page. With no door, or one that does not resolve,
 * the name alone.
 */
function DeliverableLabel({ row }: { row: DeliverableRow }) {
  const door = row.door;
  if (door && "url" in door) {
    const exit = publisherExit(door.url);
    if (exit) return <ExitLink exit={exit} label={row.label} />;
  } else if (door) {
    const href = objectPage(door.kind, door.id);
    if (href) {
      return (
        <ObjectPageLink
          href={href}
          className="break-words rounded-sm type-caption text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {row.label}
        </ObjectPageLink>
      );
    }
  }
  return (
    <span className="break-words type-caption text-foreground/85">
      {row.label}
    </span>
  );
}

const VERDICT_MARK: Record<
  NonNullable<CriterionRow["verdict"]>,
  { icon: LucideIcon; tone: string }
> = {
  pass: { icon: CircleCheck, tone: "text-success" },
  fail: { icon: CircleX, tone: "text-danger" },
  unmeasured: { icon: CircleDashed, tone: "text-warning" },
};

/**
 * What "done" means for this session, criterion by criterion, with the
 * current verdict. OMITTED when it declares none; a failed read says so.
 * For the owner (`gradeIn`), a criterion handed to them to grade is graded
 * right under it (`CriterionGrade`), and Needs you leaves it out. So is one
 * the AI's automatic checks are spent on (`spent`), which nobody asks them.
 * One they graded (`given`), pass or fail, keeps a door to change the grade.
 */
export function CriteriaSection({
  rows,
  verdict,
  failed,
  onRetry,
  gradeIn,
  graded,
  spent,
  given,
}: {
  rows: CriterionRow[];
  /** The ONE verdict mark (`criteriaVerdictMark`) — the strip and the list draw it too. */
  verdict: ReturnType<typeof criteriaVerdictMark>;
  failed: boolean;
  onRetry: () => void;
  /** The session the reader grades in (its owner); null = they only read. */
  gradeIn: string | null;
  /** The criteria graded here (`railGradedKeys`); Needs you grades the rest. */
  graded: ReadonlySet<string>;
  /** The criteria whose automatic checks are spent (`checksSpent`). */
  spent: ReadonlySet<string>;
  /** The grades the owner gave, by criterion. */
  given: ReadonlyMap<string, "pass" | "fail">;
}) {
  if (failed) {
    return (
      <SectionCard variant="flat" title="Criteria">
        <ResourceRowError
          message="Its criteria couldn’t be read."
          onRetry={onRetry}
        />
      </SectionCard>
    );
  }
  if (rows.length === 0) return null;
  return (
    <SectionCard
      variant="flat"
      title="Criteria"
      hint={
        verdict && (
          <span title={verdict.state}>
            <StatusPill kind={verdict.kind} label={verdict.label} />
          </span>
        )
      }
    >
      <CappedList
        items={rows}
        noun="criteria"
        render={(r) => {
          const mark = r.verdict
            ? VERDICT_MARK[r.verdict]
            : { icon: CircleDashed, tone: "text-foreground/45" };
          const word = r.held
            ? objectViewsT()(`criterion.held.${r.held}`)
            : resolveStatusLabel(r.verdict ?? "pending");
          return (
            <>
              <RowMark icon={mark.icon} tone={mark.tone} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="flex items-start gap-2">
                  <span className="min-w-0 flex-1 break-words type-caption text-foreground/85">
                    {r.statement}
                    {!r.required && (
                      <span className="text-foreground/55"> · optional</span>
                    )}
                  </span>
                  {!r.held && (
                    <span className="shrink-0 type-meta text-foreground/65">
                      {word}
                    </span>
                  )}
                </p>
                {/* A reason, not one word: its own line, or it squeezes the statement. */}
                {r.held && (
                  <p className="type-meta text-foreground/65">{word}</p>
                )}
                {gradeIn &&
                  (given.has(r.key) ||
                    ((graded.has(r.key) || spent.has(r.key)) &&
                      r.verdict !== "pass")) && (
                    <CriterionGrade
                      sessionId={gradeIn}
                      criterionKey={r.key}
                      held={r.held}
                      spent={spent.has(r.key)}
                      given={given.get(r.key)}
                    />
                  )}
              </div>
            </>
          );
        }}
      />
    </SectionCard>
  );
}

/**
 * The header's actions when an import run leads with "Review N items": that
 * button first, the status move (already flat) beside it.
 */
function withReview(review: ReactNode, rest: ReactNode): ReactNode {
  if (!review) return rest;
  return (
    <>
      {review}
      {rest}
    </>
  );
}

/**
 * The session read's refetch while an import run's background read moves
 * (`metadata.run.progress` running): its progress line follows it.
 */
function importProgressRefetchMs(metadata: unknown): number | false {
  if (!isImportRunSession(metadata)) return false;
  const line = runProgressOf(metadata);
  return line && line.kind !== "failed" ? RUN_LINE_REFETCH_MS : false;
}

/** Who runs it, read once from the session's holder (`sessionRunView`). */
function runViewOf(session: {
  status: string;
  continuation: { holder: Parameters<typeof sessionRunView>[0] };
}) {
  return sessionRunView(
    session.continuation.holder,
    (OPEN_SESSION_STATUSES as readonly string[]).includes(session.status)
  );
}
