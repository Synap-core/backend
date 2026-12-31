"use client";

/**
 * One GOAL (a `project_tracks` row; people say "Goal") — drawn by
 * `/open/track/:id`. The page a goal link lands on: how close it is to done,
 * what its judge decides, and the work filed in it.
 *
 * Every decision is the shared goal model's (`@synap-core/types/goal`, the
 * desk's and the phone's): the header facts, the "Done when" rows and count,
 * which verbs this viewer has (the judge's Accept / Send back, Declare done,
 * the status moves), the verdict choice and how a write answered. This file
 * only lays them out (skills `ui-surface-design`, `lens-page`) in the order
 * of a promise and its progress (design note 94361622 §6, founder 21 Dec
 * 2026): Done when, Drop it if, Who's on it, where it sits (the rollup
 * line), Needs you (only this goal's asks), Moving (its open sessions
 * grouped by what they wait on, `goal-work.tsx`), then what it Produced
 * (`GoalGallery`). It is drawn in two frames: the `/open/track/:id` receiver
 * card (a link from outside) and the project's own page
 * `/projects/<p>/goals/<id>` (the project's sidebar kept).
 *
 * A goal that has a HOME (founder, 22 Dec 2026, concept 3adcbe61) opens on
 * it, and this standard page is the tab beside it, "Progress"
 * (`goal-tabs-model.ts`). The header (name, status, the ONE filled button)
 * stays above both tabs, so a Home never hides what waits on the person. With
 * no Home there are no tabs and no invitation: "Give it a Home" is in ⋯.
 *
 * Reads: `tracks.get` (floored on the goal's project), `users.me` (who is
 * looking — no identity, no judge verb), `projects.get` (the project's name),
 * `focusSessions.list({ trackId, nextMove })` (in `GoalWork`). Writes:
 * `tracks.acceptCriterion`, `tracks.setStatus` (with `expectedStatus`),
 * `tracks.reopen`; moving it to another project, and back (`goal-move/`), from
 * ⋯. Above "Done when" on Progress sits the lead's latest word and one
 * composer (`goal-lead.tsx`, `goal-lead-model.ts`): `sendLine.preview` and
 * `.send`, `chat.getMessages`, and `tracks.setLead` to put a session in
 * charge or release it. Editing the goal, staffing it and its loop are not on
 * this page. Its pillars and KPI sit among the header facts
 * (`goal-standing.tsx`, founder 9 Dec 2026). Under each open criterion of an
 * open goal: who works on it, or the playbook that can move it and Start
 * (`goal-criterion-next.tsx`); the first of them holds the page's filled
 * button (`nextCriterion`). The goals MAP is the project's
 * Goals page, not this one.
 */

import {
  addToast,
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Radio,
  RadioGroup,
  Textarea,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent,
  type SetStateAction,
} from "react";
import {
  goalCopy,
  goalViewFor,
  goalWriteFailure,
  readGoalWrite,
  verdictBarCopy,
  verdictChoice,
  type GoalCriterionRow,
  type GoalStatusMove,
  type GoalView,
  type GoalWriteAct,
  type GoalWriteResult,
  type VerdictEnding,
} from "@synap-core/types/goal";
import {
  trackStatusCategory,
  type TrackVerdict,
} from "@synap-core/types/units";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { formatDate } from "../../../../lib/format";
import { trpc } from "../../../../lib/trpc";
import { openIn } from "../../../../lib/open-in";
import { usePushParams } from "../../../../lib/use-replace-params";
import { useConsoleRole } from "../../../(admin)/components/side-nav-role";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { SegmentedChoice } from "../../../(admin)/components/segmented-choice";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { couldNotLoad, loadFailure } from "../load-failure";
import { useReauthOnUnauthorized } from "../use-reauth";
import {
  goalPill,
  goalStatusPill,
  goalSummaryText,
  goalWriteNotice,
} from "../goal-page-model";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import {
  ASK_VERB_KEY,
  goalPageLayout,
  type GoalSectionKey,
} from "../goal-sections-model";
import {
  criterionMove,
  nextCriterion,
  type NextCriterion,
} from "../goal-next-model";
import {
  GOAL_TABS,
  goalHomeAct,
  goalTabs,
  type GoalTab,
} from "../goal-tabs-model";
import { OBJECT_TAB_PARAM } from "../object-page";
import {
  homeAccessOf,
  HomePicker,
  ScopeHome,
  useHomeControl,
  useHomeState,
  type HomeControl,
  type HomeScope,
} from "../../scope-home/scope-home";
import { afterMenu } from "../../after-menu";
import { opensBesideOnClick } from "../../beside/beside-model";
import { FrameOwnGoalProvider } from "../../lens/frame-own-goal";
import { isGoalPage, projectGoalHref } from "../../lens/hrefs";
import { GOAL_MOVE_CATALOGS } from "../goal-move/copy";
import { GoalMoveSheet } from "../goal-move/goal-move-sheet";
import {
  GoalMovedLines,
  UndoGoalMoveSheet,
  useUndoGoalMove,
} from "../goal-move/goal-moved";
import { SCOPE_HOME_CATALOGS } from "../../scope-home/copy";
import type { HomeState } from "../../scope-home/model";
import { GoalRollup, useGoalStanding } from "./goal-standing";
import { GoalMoving, GoalNeedsYou, useGoalSessions } from "./goal-work";
import { CriterionNext } from "./goal-criterion-next";
import { GoalGallery } from "./goal-gallery";
import { GoalProgress } from "./goal-progress";
import { GOAL_WORK_CATALOGS } from "./goal-work-copy";
import { GOAL_LEAD_CATALOGS } from "./goal-lead-copy";
import { GoalLeadBlock, LeadFact, useLeadControl } from "./goal-lead";
import type { ObjectFrame } from "./object-frame";

/** `?moved=1`: the reader just moved it here. */
const MOVED_PARAM = "moved";

export function GoalObject({ id, frame }: { id: string; frame: ObjectFrame }) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const query = trpc.tracks.get.useQuery({ id }, { retry: false });
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const projectId = query.data?.projectId ?? null;
  const project = trpc.projects.get.useQuery(
    { id: projectId ?? "" },
    { enabled: Boolean(projectId), retry: false, staleTime: 60_000 }
  );
  const acceptCriterion = trpc.tracks.acceptCriterion.useMutation();
  const setStatus = trpc.tracks.setStatus.useMutation();
  const reopen = trpc.tracks.reopen.useMutation();
  const startWork = trpc.focusSessions.create.useMutation();
  const t = useT(GOAL_WORK_CATALOGS);
  const tHome = useT(SCOPE_HOME_CATALOGS);
  const tLead = useT(GOAL_LEAD_CATALOGS);
  const leadControl = useLeadControl(id);
  const [declaring, setDeclaring] = useState(false);
  /** The criterion whose start form is open: the page keeps to that one job. */
  const [startingKey, setStartingKey] = useState<string | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [movingAway, setMovingAway] = useState(false);
  const tMove = useT(GOAL_MOVE_CATALOGS);
  const pathname = usePathname();
  useReauthOnUnauthorized(query.error);

  const goal = query.data;
  const moveState = trpc.tracks.moveState.useQuery(
    { id },
    { enabled: Boolean(goal?.movedAt), retry: false }
  );
  /** It now sits in another project: read it, and its page, there. */
  const landIn = (projectId: string, justMoved: boolean) => {
    void utils.tracks.invalidate();
    void utils.projects.invalidate();
    const page = pathname?.startsWith("/projects/")
      ? projectGoalHref(projectId, id)
      : (pathname ?? "");
    router.replace(justMoved ? `${page}?${MOVED_PARAM}=1` : page);
  };
  const undoMove = useUndoGoalMove({
    goalId: id,
    onUndone: (to) => landIn(to.id, false),
  });
  const homeScope: HomeScope = {
    of: "track",
    id,
    name: goal?.name ?? "",
    // A goal's Home lives in its project's space, as the project's does.
    workspaceId: project.data?.project.workspaceId ?? null,
  };
  const home = useHomeState(homeScope);
  const homeControl = useHomeControl(homeScope);
  // The picker lists views through a pod-admin read: a member is not shown
  // one that can only fail (as `/open/project/<id>`).
  const canPickView = useConsoleRole() === "admin";
  const tabParam = frame.tabParam ?? OBJECT_TAB_PARAM;
  const searchParams = useSearchParams();
  const asked = searchParams?.get(tabParam);
  const pushParams = usePushParams();
  const selectTab = useCallback(
    (tab: GoalTab) => pushParams((p) => p.set(tabParam, tab)),
    [pushParams, tabParam]
  );
  const toProgress = useCallback(() => selectTab("progress"), [selectTab]);
  const viewerId = me.data?.id ?? null;
  const sits = useGoalStanding({
    goalId: id,
    projectId,
    kpi: goal?.kpi ?? null,
    viewerId,
    participants: goal?.participants ?? null,
    enabled: query.isSuccess,
  });
  const sessions = useGoalSessions(id, query.isSuccess);
  const locale = useConsoleLocale();
  const view = useMemo(
    () =>
      goal
        ? goalViewFor(goal, {
            viewer: { userId: viewerId, kind: "person" },
            locale,
          })
        : null,
    [goal, viewerId, locale]
  );

  if (query.isLoading) return frame.loading(t("goal.loading"));
  const fail = loadFailure(query.error, "Goal");
  if (fail || !goal || !view) {
    return frame.failure({
      kind: "track",
      id,
      failure: fail ?? couldNotLoad("Goal"),
    });
  }

  const refresh = () =>
    Promise.all([
      utils.tracks.get.invalidate({ id }),
      utils.focusSessions.list.invalidate({ trackId: id }),
    ]);

  /** Say how a write answered; a failure keeps the page and says so plainly. */
  const settle = async (
    act: GoalWriteAct,
    done: string,
    write: () => Promise<GoalWriteResult>
  ): Promise<GoalWriteResult | null> => {
    try {
      const result = await write();
      const notice = goalWriteNotice(done, result, t);
      addToast({ title: notice.title, color: "default" });
      await refresh();
      return result;
    } catch {
      addToast({ title: goalWriteFailure(act, locale), color: "danger" });
      return null;
    }
  };

  const judge = (
    row: GoalCriterionRow,
    decision: "accepted" | "changes_asked",
    note?: string
  ) =>
    settle(
      decision === "accepted" ? "accept" : "send_back",
      decision === "accepted"
        ? t("goal.done.accepted")
        : t("goal.done.sentBack"),
      async () =>
        readGoalWrite(
          await acceptCriterion.mutateAsync({
            id,
            criterionKey: row.key,
            decision,
            ...(note?.trim() ? { note: note.trim() } : {}),
          })
        )
    );

  const move = (m: Extract<GoalStatusMove, { kind: "move" }>) =>
    settle(
      m.verb === "pause" ? "pause" : m.verb === "resume" ? "resume" : "move",
      t("goal.done.move", { label: m.label }),
      async () =>
        readGoalWrite(
          await setStatus.mutateAsync({
            id,
            status: m.to,
            expectedStatus: goal.status as typeof m.to,
          })
        )
    );

  const reopenGoal = async () => {
    const result = await settle("reopen", t("goal.done.reopened"), async () =>
      readGoalWrite(await reopen.mutateAsync({ id }))
    );
    if (result?.goalId && result.goalId !== id) {
      router.push(
        openIn({ kind: "object", objectKind: "track", id: result.goalId }).href
      );
    }
  };

  const openSession = (sessionId: string) =>
    router.push(
      openIn({ kind: "object", objectKind: "session", id: sessionId }).href
    );

  const header = view.header;
  const projectName = project.data?.project.name ?? null;
  const plainMoves = view.moves.filter(
    (m): m is Extract<GoalStatusMove, { kind: "move" }> => m.kind === "move"
  );
  const reopenMove = view.moves.find((m) => m.kind === "reopen");
  const moving = setStatus.isPending;

  // ONE derivation of what the page shows and its one filled button.
  const ready = sessions.status === "ready" ? sessions : null;
  const next = nextCriterion(view.criteria);
  const layout = goalPageLayout({
    status: goal.status,
    criteria: { met: view.count.met, total: view.count.total },
    mayDeclare: view.declare !== null,
    next,
    sessions: ready
      ? {
          total: ready.rows.length,
          open: ready.work.open,
          asks: ready.work.asks,
        }
      : "unread",
  });
  const closed = layout.state === "closed";
  // ONE reading of "paused", shared by the header pill, the rail and the
  // body, so the three never tell different stories.
  const paused = trackStatusCategory(goal.status) === "paused";
  const emptyMoving: "none" | "paused" | "waits" | "pausedWaits" =
    ready && ready.work.asks.length > 0
      ? paused
        ? "pausedWaits"
        : "waits"
      : paused
        ? "paused"
        : "none";
  const { tabs, shown } = goalTabs({ home: home.state, closed, asked });
  const criterionLeads = layout.primary?.kind === "criterion";

  const startGoalWork = async () => {
    try {
      const made = await startWork.mutateAsync({
        goal: view.doneWhen.endState?.trim() || goal.name,
        trackId: id,
        projectId: goal.projectId,
      });
      openSession(made.id);
    } catch {
      addToast({ title: t("goal.start.failed"), color: "danger" });
    }
  };

  const copySummary = async () => {
    try {
      await navigator.clipboard.writeText(goalSummaryText(goal.name, view, t));
      addToast({ title: t("goal.menu.copied"), color: "default" });
    } catch {
      addToast({
        title: goalWriteFailure("move", locale),
        color: "danger",
      });
    }
  };

  // Its Home, set or changed from ⋯: once whether it has one is known, for a
  // reader who may write in the goal's space.
  const homeAct = goalHomeAct(home.state);
  const homeWaits = homeControl.write.state.kind === "proposed";
  const homeMenu =
    homeAct &&
    project.data &&
    homeAccessOf(homeScope, homeControl.write) !== "read-only"
      ? [
          {
            key: "home",
            label: homeWaits
              ? tHome("home.waiting.title")
              : homeAct === "give"
                ? t("goal.menu.giveHome")
                : tHome("home.change"),
            disabled: homeWaits,
            run: homeControl.open,
          },
        ]
      : [];

  // ⋯: the quieter moves, Reopen and the summary (never at rest on the page).
  const menu: Array<{
    key: string;
    label: string;
    disabled?: boolean;
    run: () => void;
  }> = [
    ...(view.declare && layout.primary?.kind !== "declare"
      ? [
          {
            key: "declare",
            label: view.declare.label,
            run: () => setDeclaring(true),
          },
        ]
      : []),
    ...plainMoves.map((m) => ({
      key: `${m.verb}-${m.to}`,
      label: m.label,
      run: () => void move(m),
    })),
    ...(reopenMove
      ? [
          {
            key: "reopen",
            label: reopenMove.label,
            run: () => void reopenGoal(),
          },
        ]
      : []),
    ...homeMenu,
    ...(goal.lead && !closed
      ? [
          {
            key: "release-lead",
            label: tLead("goal.lead.release"),
            disabled: leadControl.pending,
            run: () => void leadControl.release(goal.lead!),
          },
        ]
      : []),
    {
      key: "move-project",
      label: tMove("move.menu"),
      run: () => setMovingAway(true),
    },
    ...(moveState.data?.undo === "yes" || moveState.data?.undo === "gone"
      ? [
          {
            key: "undo-move",
            // Never gone without a word: how long, or why it no longer can.
            label:
              moveState.data.undo === "gone"
                ? tMove("undo.menu.gone")
                : moveState.data.undoUntil
                  ? tMove("undo.menu.until", {
                      date: formatDate(moveState.data.undoUntil),
                    })
                  : tMove("undo.menu"),
            disabled: moveState.data.undo === "gone" || undoMove.pending,
            run: undoMove.start,
          },
        ]
      : []),
    { key: "copy", label: t("goal.menu.copy"), run: () => void copySummary() },
  ];

  const startButton = (
    <Button
      size="sm"
      radius="md"
      color="primary"
      isLoading={startWork.isPending}
      onPress={() => void startGoalWork()}
    >
      {t("goal.start")}
    </Button>
  );

  /**
   * The header's filled button. With tabs it is the page's one move whatever
   * it is, above both; without, only Declare done sits here and the others
   * stay in their section.
   */
  const headerAction = () => {
    const primary = layout.primary;
    if (view.declare && primary?.kind === "declare") {
      return (
        <Button
          size="sm"
          radius="md"
          color="primary"
          onPress={() => setDeclaring(true)}
        >
          {view.declare.label}
        </Button>
      );
    }
    if (!tabs || !primary) return undefined;
    if (primary.kind === "start") return startButton;
    // Its button is in its row, on Progress: from the Home, the way there.
    if (primary.kind === "criterion") {
      return shown === "progress" ? undefined : (
        <Button size="sm" radius="md" color="primary" onPress={toProgress}>
          <span className="max-w-[14rem] truncate sm:max-w-[20rem]">
            {t("goal.next.see", {
              what:
                view.criteria.find((c) => c.key === primary.next.key)
                  ?.statement ?? "",
            })}
          </span>
        </Button>
      );
    }
    if (primary.kind === "ask") {
      const verb = resolveActionLabel(
        ASK_VERB_KEY[primary.reason],
        "imperative"
      );
      const about = ready?.work.needsYou.find(
        (s) => s.id === primary.sessionId
      )?.title;
      return (
        <Button
          size="sm"
          radius="md"
          color="primary"
          onPress={() => openSession(primary.sessionId)}
        >
          <span className="max-w-[14rem] truncate sm:max-w-[20rem]">
            {about ? `${verb}: ${about}` : verb}
          </span>
        </Button>
      );
    }
    return undefined;
  };

  const section = (key: GoalSectionKey) => {
    switch (key) {
      case "done-when":
        return (
          <DoneWhen
            key={key}
            view={view}
            onJudge={judge}
            onOpenSession={openSession}
            work={
              closed
                ? null
                : {
                    goalId: id,
                    startingKey,
                    onStarting: setStartingKey,
                    projectId: goal.projectId,
                    next,
                    leads: criterionLeads,
                    judgeName:
                      (view.header.ownerJudges
                        ? view.header.owner
                        : view.header.judge
                      )?.name ?? null,
                    judgedByPerson: new Set(
                      goal.criteria
                        .filter((c) => c.check.kind === "human")
                        .map((c) => c.key)
                    ),
                    onStarted: (sessionId) => {
                      void refresh();
                      openSession(sessionId);
                    },
                  }
            }
          />
        );
      case "needs-you":
        return (
          <GoalNeedsYou
            key={key}
            sessions={sessions}
            onOpen={openSession}
            quiet={tabs}
          />
        );
      case "moving":
        return (
          <GoalMoving
            key={key}
            sessions={sessions}
            onOpen={openSession}
            empty={emptyMoving}
            aside={startingKey !== null}
            nothingWaits={
              layout.state === "moving" &&
              ready?.work.asks.length === 0 &&
              next?.act !== "accept"
            }
          />
        );
      case "produced":
        return (
          <GoalGallery
            key={key}
            projectId={goal.projectId}
            goalId={id}
            emptyAnswer={closed}
          />
        );
      case "invite":
        return (
          <section
            key={key}
            className="flex flex-col items-start gap-2 rounded-lg px-4 py-4 ring-1 ring-inset ring-foreground/10"
            data-testid="goal-invite"
          >
            <h2 className="type-caption font-medium text-foreground">
              {t("goal.invite.title")}
            </h2>
            <p className="type-meta text-foreground/70">
              {t("goal.invite.body")}
            </p>
            {!tabs && startButton}
          </section>
        );
    }
  };

  const tabStrip = tabs ? (
    <SegmentedChoice<GoalTab>
      ariaLabel={t("goal.tabs.aria")}
      radio
      active={shown === "home" ? "home" : "progress"}
      onSelect={selectTab}
      options={GOAL_TABS.map((key) => ({
        key,
        label: key === "home" ? tHome("home.tab") : t("goal.tab.progress"),
      }))}
    />
  ) : null;
  const onProgress = shown === "progress";

  return (
    <>
      {frame.object({
        wide: true,
        header: {
          kind: "track",
          title: goal.name,
          // On both tabs, so they stay in place when the reader switches.
          summary: header.purpose ? (
            <span
              className="line-clamp-3 block break-words"
              title={header.purpose}
              data-testid="goal-purpose"
            >
              {header.purpose}
            </span>
          ) : undefined,
          status: goalStatusPill(header.status),
          breadcrumb: frame.breadcrumb?.(goal.name),
          primaryAction: headerAction(),
          overflow: (
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <Button
                  isIconOnly
                  size="sm"
                  radius="md"
                  variant="light"
                  ref={moreRef}
                  isLoading={moving || reopen.isPending}
                  aria-label={t("goal.menu.aria")}
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden />
                </Button>
              </DropdownTrigger>
              <DropdownMenu
                aria-label={t("goal.menu.aria")}
                disabledKeys={menu.filter((m) => m.disabled).map((m) => m.key)}
                onAction={(key) =>
                  afterMenu(moreRef.current, () =>
                    menu.find((m) => m.key === key)?.run()
                  )
                }
              >
                {menu.map((m) => (
                  <DropdownItem key={m.key}>{m.label}</DropdownItem>
                ))}
              </DropdownMenu>
            </Dropdown>
          ),
        },
        // The Home fills the page: the facts, the rail and Advanced are
        // Progress's.
        facts: !onProgress
          ? undefined
          : [
              ...(projectName && projectId
                ? [
                    {
                      label: t("goal.fact.project"),
                      value: (
                        <Link
                          href={
                            openIn({
                              kind: "object",
                              objectKind: "project",
                              id: projectId,
                            }).href
                          }
                          className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
                        >
                          {projectName}
                        </Link>
                      ),
                    },
                  ]
                : []),
              ...sits.facts,
              ...(goal.lead
                ? [
                    {
                      label: tLead("goal.lead.fact"),
                      value: <LeadFact lead={goal.lead} />,
                    },
                  ]
                : []),
              ...(header.owner?.label
                ? [{ label: header.owner.role, value: header.owner.name ?? "" }]
                : []),
              ...(header.judge?.label
                ? [{ label: header.judge.role, value: header.judge.name ?? "" }]
                : []),
              ...(header.kind
                ? [
                    {
                      label: t("goal.fact.kind"),
                      value: header.kind.mark.label,
                    },
                  ]
                : []),
            ],
        railLabel: t("goal.rail.aria"),
        rail: !onProgress ? undefined : (
          <>
            {paused && (
              <p
                className="type-meta text-foreground/70"
                data-testid="goal-paused-note"
              >
                {t("goal.rail.paused")}
              </p>
            )}
            {header.marks.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {header.marks.map((m) => (
                  <StatusPill key={m.state} {...goalPill(m)} />
                ))}
              </div>
            )}
            <GoalProgress
              pillars={sits.pillars}
              sessions={
                ready
                  ? ready.rows.map((r) => ({
                      status: r.status,
                      workspaceId: r.workspaceId ?? null,
                      needsYou: ready.work.asks.some(
                        (a) => a.sessionId === r.id
                      ),
                    }))
                  : null
              }
              onRetry={sits.retryPillars}
            />
            <WhoIsOnIt
              view={view}
              onRetry={() => void query.refetch()}
              retrying={query.isFetching}
            />
            <GoalRollup standing={sits.standing} onRetry={sits.retry} />
          </>
        ),
        children: (
          <div className="flex flex-col gap-6">
            {goal.movedAt && moveState.isError && (
              <ResourceRowError
                compact
                message={tMove("state.failed")}
                onRetry={() => void moveState.refetch()}
                retrying={moveState.isFetching}
              />
            )}
            {moveState.data && (
              <GoalMovedLines
                goalId={id}
                projectName={projectName}
                justMoved={searchParams?.get(MOVED_PARAM) === "1"}
                state={moveState.data}
                pausedWorkers={moveState.data.pausedWorkers}
                undo={undoMove}
                onRetried={() => moveState.refetch()}
              />
            )}
            {tabStrip}
            {shown === "home" && !project.isLoading ? (
              <GoalHome
                scope={homeScope}
                read={home}
                control={homeControl}
                onProgress={toProgress}
              />
            ) : shown !== "progress" ? (
              // Whether it has a Home, or the space its Home reads in, is
              // still being read.
              <ResourceRowSkeleton count={3} />
            ) : (
              <>
                <GoalLeadBlock
                  goalId={id}
                  conversationId={goal.conversationId}
                  lead={goal.lead}
                  led={goal.led}
                  closed={closed}
                  quietSend={layout.primary !== null}
                  viewerId={viewerId}
                  inNeedsYou={ready?.work.asks.map((a) => a.sessionId) ?? []}
                  sessions={
                    ready
                      ? ready.rows.map((r) => ({
                          id: r.id,
                          status: r.status,
                          title: resolveSessionTitle({
                            title: r.title ?? null,
                            goal: r.goal ?? null,
                          }),
                        }))
                      : null
                  }
                  control={leadControl}
                />
                {layout.sections.map(section)}
              </>
            )}
          </div>
        ),
        advanced: !onProgress
          ? undefined
          : {
              ids: [
                { label: t("goal.id.goal"), value: goal.id },
                { label: t("goal.id.project"), value: goal.projectId },
              ],
              raw: goal,
            },
      })}
      <HomePicker
        scope={homeScope}
        control={homeControl}
        canPickView={canPickView}
      />
      <GoalMoveSheet
        goal={goal}
        open={movingAway}
        onClose={() => setMovingAway(false)}
        onMoved={(to) => landIn(to.id, true)}
      />
      <UndoGoalMoveSheet
        undo={undoMove}
        goalName={goal.name}
        projectName={projectName}
      />
      {view.declare && (
        <DeclareDone
          open={declaring}
          onClose={() => setDeclaring(false)}
          view={view}
          onDeclare={async (declaration) => {
            const result = await settle(
              declaration.verdict === "retired"
                ? "retire"
                : declaration.to === "archived"
                  ? "drop"
                  : "close",
              t("goal.done.declared"),
              async () =>
                readGoalWrite(
                  await setStatus.mutateAsync({
                    id,
                    status: declaration.to,
                    verdict: declaration.verdict,
                    expectedStatus: goal.status as typeof declaration.to,
                    ...(declaration.verdictReason
                      ? { verdictReason: declaration.verdictReason }
                      : {}),
                  })
                )
            );
            if (result) setDeclaring(false);
          }}
        />
      )}
    </>
  );
}

// ── Home ────────────────────────────────────────────────────────────────────

/**
 * The goal's Home: the shared `ScopeHome`, read and chosen as a project's is.
 * The header above it holds the page's one filled button, so nothing here is
 * filled (`quiet`).
 *
 * A link of the Home to its OWN goal goes to Progress, never to the same Home
 * again: a frame's link or open (`FrameOwnGoalProvider`), and a console link
 * the Home itself draws (the click below).
 */
function GoalHome({
  scope,
  read,
  control,
  onProgress,
}: {
  scope: HomeScope;
  read: HomeState;
  control: HomeControl;
  onProgress: () => void;
}) {
  const own = useMemo(
    () => ({ goalId: scope.id, toProgress: onProgress }),
    [scope.id, onProgress]
  );
  const onClickCapture = (event: MouseEvent) => {
    if (!opensBesideOnClick(event)) return;
    const link = (event.target as Element | null)?.closest?.("a[href]");
    const href = link?.getAttribute("href");
    if (!href || !isGoalPage(href, scope.id)) return;
    event.preventDefault();
    event.stopPropagation();
    onProgress();
  };
  return (
    <div data-testid="goal-home" onClickCapture={onClickCapture}>
      <FrameOwnGoalProvider value={own}>
        <ScopeHome scope={scope} read={read} control={control} quiet />
      </FrameOwnGoalProvider>
    </div>
  );
}

// ── Done when ───────────────────────────────────────────────────────────────

/** What the rows of an open goal need to offer their next move. */
interface CriterionWork {
  goalId: string;
  projectId: string;
  /** The criterion with the next move, if any. */
  next: NextCriterion | null;
  /** It leads the page: open at rest, its button the one filled one. */
  leads: boolean;
  judgeName: string | null;
  judgedByPerson: ReadonlySet<string>;
  onStarted: (sessionId: string) => void;
  /** The criterion whose start form is open; the others step back meanwhile. */
  startingKey: string | null;
  onStarting: Dispatch<SetStateAction<string | null>>;
}

function DoneWhen({
  view,
  onJudge,
  onOpenSession,
  work,
}: {
  view: GoalView;
  onJudge: (
    row: GoalCriterionRow,
    decision: "accepted" | "changes_asked",
    note?: string
  ) => Promise<unknown>;
  onOpenSession: (id: string) => void;
  /** `null`: a closed goal, nothing is next. */
  work: CriterionWork | null;
}) {
  const { doneWhen, criteria, count, period, dropConditions } = view;
  const t = useT(GOAL_WORK_CATALOGS);
  return (
    <section className="flex flex-col gap-3" data-testid="goal-done-when">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="type-caption font-medium text-foreground">
          {t("goal.doneWhen.title")}
        </h2>
        {count.label && (
          <span className="tabular type-meta text-foreground/65">
            {count.label}
          </span>
        )}
      </div>
      {doneWhen.endState && (
        <p className="type-caption leading-relaxed text-foreground/90">
          {doneWhen.endState}
        </p>
      )}
      {period && (
        <p className="flex items-center gap-2 type-meta text-foreground/75">
          {period.label}
          <StatusPill {...goalPill(period.markView)} />
        </p>
      )}
      {doneWhen.lasting && (
        <p className="type-meta text-foreground/65">
          {doneWhen.lasting.title}
          {doneWhen.lasting.tone === "explain"
            ? ` ${doneWhen.lasting.description}`
            : null}
        </p>
      )}
      {criteria.length > 0 && (
        <ol className="flex flex-col divide-y divide-foreground/[0.06] rounded-lg ring-1 ring-inset ring-foreground/10">
          {criteria.map((row) => (
            <CriterionItem
              key={row.key}
              row={row}
              onJudge={onJudge}
              onOpenSession={onOpenSession}
              work={work}
            />
          ))}
        </ol>
      )}
      {dropConditions && (
        <details className="type-meta text-foreground/80">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
            {t("goal.drop.fold", {
              label: dropConditions.label,
              n: dropConditions.items.length,
            })}
          </summary>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
            {dropConditions.items.map((c) => (
              <li key={c.key}>{c.text}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** What the judge is asked before a decision that carries their words. */
const NOTE_ASKS = {
  send_back: {
    label: "goal.view.sendBackAsk",
    decision: "changes_asked",
    act: "send_back",
    optional: false,
  },
  source: {
    label: "goal.view.sourceAsk",
    decision: "accepted",
    act: "accept",
    optional: false,
  },
  own: {
    label: "goal.view.acceptOwnAsk",
    decision: "accepted",
    act: "accept",
    optional: true,
  },
  take_back: {
    label: "goal.view.takeBackOwnAsk",
    decision: "changes_asked",
    act: "take_back",
    optional: false,
  },
} as const;

function CriterionItem({
  row,
  onJudge,
  onOpenSession,
  work,
}: {
  row: GoalCriterionRow;
  onJudge: (
    row: GoalCriterionRow,
    decision: "accepted" | "changes_asked",
    note?: string
  ) => Promise<unknown>;
  onOpenSession: (id: string) => void;
  work: CriterionWork | null;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const tGoal = useT(goalCopy);
  const locale = useConsoleLocale();
  const move = work ? criterionMove(row) : null;
  // The page leads with this row: it is open at rest and holds the filled
  // button. Every other one is a press away, and so are they all while
  // something waits on the person first.
  const filled = work?.leads === true && work.next?.key === row.key;
  const [shown, setShown] = useState(false);
  const open = filled || shown;
  // One start form at a time: while another check's is open this one only
  // steps back, kept as it was (what a start answered is not lost). The open
  // form then holds the filled button, unless a claim waits on the person.
  const starting = work?.startingKey ?? null;
  const steppedBack = starting !== null && starting !== row.key;
  const formLeads =
    starting === row.key && work?.leads === true && work.next?.act === "start";
  const onStarting = work?.onStarting;
  const key = row.key;
  const onAsking = useCallback(
    (on: boolean) =>
      onStarting?.((was) => (on ? key : was === key ? null : was)),
    [onStarting, key]
  );
  // The note the judge is writing: sending back (what should change) or
  // accepting an outside decision (who or what decided it) or their own check
  // (how they know, if they want to say), or taking that answer back (why).
  const [asking, setAsking] = useState<keyof typeof NOTE_ASKS | null>(null);
  const ask = asking && NOTE_ASKS[asking];
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (decision: "accepted" | "changes_asked", text?: string) => {
    setBusy(true);
    try {
      await onJudge(row, decision, text);
      setAsking(null);
      setNote("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 px-3 py-3">
      <div className="flex flex-wrap items-start gap-2">
        <StatusPill {...goalPill(row.mark)} />
        <p className="min-w-0 flex-1 type-caption leading-relaxed text-foreground">
          {row.statement}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 type-meta text-foreground/65">
        <span>{row.meaning.label}</span>
        {row.aboutMethod && <span>{tGoal("goal.view.aboutMethod")}</span>}
        {!row.required && <span>{tGoal("goal.view.optional")}</span>}
        {row.currentValue && <span>{row.currentValue}</span>}
        {move?.kind === "start" && row.servedByLabel && (
          <span>{row.servedByLabel}</span>
        )}
        {move?.kind === "working" &&
          (move.session ? (
            <span>
              {t("goal.next.workedIn")}{" "}
              <button
                type="button"
                onClick={() => onOpenSession(move.session!.sessionId)}
                className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {row.servedByLabel}
              </button>
            </span>
          ) : (
            <span>{t("goal.next.working")}</span>
          ))}
        {move?.kind === "judge" && (
          <span>
            {t("goal.next.judge", {
              named: work?.judgeName ? "yes" : "no",
              name: work?.judgeName ?? "",
            })}
          </span>
        )}
        {move?.kind === "start" && !filled && starting === null && (
          <button
            type="button"
            aria-expanded={shown}
            aria-label={t("goal.next.howFor", {
              how: t("goal.next.how"),
              statement: row.statement,
            })}
            onClick={() => setShown(!shown)}
            className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("goal.next.how")}
          </button>
        )}
      </div>
      {row.uncounted && (
        <p className="type-meta text-foreground/80">{row.uncounted}</p>
      )}
      {row.acceptance && (
        <p className="type-meta text-foreground/80">
          {row.acceptance.note ? (
            t("goal.acceptance.withNote", {
              label: row.acceptance.label,
              note: row.acceptance.note,
            })
          ) : (
            <span className="font-medium">{row.acceptance.label}</span>
          )}
        </p>
      )}
      {row.claim && (
        <div className="flex flex-col gap-1 rounded-md bg-foreground/[0.04] px-3 py-2 type-meta text-foreground/80">
          <span>
            {row.claim.by}
            {row.claim.session && (
              <>
                {" · "}
                <button
                  type="button"
                  onClick={() => onOpenSession(row.claim!.session!.id)}
                  className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  {row.claim.session.title}
                </button>
              </>
            )}
          </span>
          {/* Each sentence once: a claim often repeats what was measured above. */}
          {[...new Set([row.claim.evidence, row.claim.note])]
            .filter((words) => words && words !== row.currentValue)
            .map((words) => (
              <span key={words} className="break-words text-foreground/70">
                {words}
              </span>
            ))}
        </div>
      )}
      {work && move?.kind === "start" && open && asking === null && (
        <div hidden={steppedBack}>
          <CriterionNext
            onAsking={onAsking}
            goalId={work.goalId}
            projectId={work.projectId}
            row={row}
            judgedByPerson={work.judgedByPerson.has(row.key)}
            primary={filled || formLeads}
            onStarted={work.onStarted}
            onAcceptWithSource={
              row.acceptWithSource ? () => setAsking("source") : undefined
            }
            onAcceptOwn={row.acceptOwn ? () => setAsking("own") : undefined}
          />
        </div>
      )}
      {(row.judgeable ||
        row.takeBackOwn ||
        ((row.acceptWithSource || row.acceptOwn) &&
          !steppedBack &&
          !(work && open))) &&
        asking === null && (
          <div className="flex flex-wrap gap-2">
            {row.judgeable && (
              <>
                <Button
                  size="sm"
                  radius="md"
                  {...(filled
                    ? { color: "primary" as const }
                    : { variant: "flat" as const })}
                  isLoading={busy}
                  onPress={() => void run("accepted")}
                >
                  {resolveActionLabel("accept", "imperative", locale)}
                </Button>
                <Button
                  size="sm"
                  radius="md"
                  variant="flat"
                  onPress={() => setAsking("send_back")}
                >
                  {resolveActionLabel("send_back", "imperative", locale)}
                </Button>
              </>
            )}
            {row.acceptWithSource && (
              <Button
                size="sm"
                radius="md"
                variant="flat"
                onPress={() => setAsking("source")}
              >
                {tGoal("goal.view.acceptWithSource")}
              </Button>
            )}
            {row.acceptOwn && (
              <Button
                size="sm"
                radius="md"
                variant="flat"
                onPress={() => setAsking("own")}
              >
                {tGoal("goal.view.acceptOwn")}
              </Button>
            )}
            {row.takeBackOwn && (
              <Button
                size="sm"
                radius="md"
                variant="light"
                onPress={() => setAsking("take_back")}
              >
                {tGoal("goal.view.takeBackOwn")}
              </Button>
            )}
          </div>
        )}
      {ask && (
        <div className="flex flex-col gap-2">
          <Textarea
            minRows={1}
            label={tGoal(ask.label)}
            description={t("goal.note.readers")}
            value={note}
            onValueChange={setNote}
            autoFocus
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              radius="md"
              {...(filled
                ? { color: "primary" as const }
                : { variant: "flat" as const })}
              isDisabled={!ask.optional && !note.trim()}
              isLoading={busy}
              onPress={() => void run(ask.decision, note)}
            >
              {ask.act === "take_back"
                ? t("goal.act.takeBack")
                : resolveActionLabel(ask.act, "imperative", locale)}
            </Button>
            <Button
              size="sm"
              radius="md"
              variant="light"
              onPress={() => {
                setAsking(null);
                setNote("");
              }}
            >
              {resolveActionLabel("cancel", "imperative", locale)}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

// ── Who's on it ─────────────────────────────────────────────────────────────

function WhoIsOnIt({
  view,
  onRetry,
  retrying,
}: {
  view: GoalView;
  /** Reads the goal again: who is on it comes with it. */
  onRetry: () => void;
  retrying: boolean;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const rows = view.participants;
  // Not read: say so, with Retry. The owner alone: the header already names
  // them (OMIT).
  if (rows === null) {
    return (
      <ResourceRowError
        compact
        message={t("goal.who.failed")}
        onRetry={onRetry}
        retrying={retrying}
      />
    );
  }
  if (rows.length <= 1) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="type-caption font-medium text-foreground">
        {t("goal.who.title")}
      </h2>
      <ul className="flex flex-col gap-2">
        {rows.map((p) => (
          <li
            key={p.key}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 type-caption"
          >
            <span className="font-medium text-foreground">
              {p.name ?? p.roles}
            </span>
            {p.name && <span className="text-foreground/65">{p.roles}</span>}
            {p.commitment && (
              <span className="text-foreground/75">· {p.commitment}</span>
            )}
            {p.commitmentMark && <StatusPill {...goalPill(p.commitmentMark)} />}
            {p.silence && <StatusPill {...goalPill(p.silence)} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Declare done ────────────────────────────────────────────────────────────

function DeclareDone({
  open,
  onClose,
  view,
  onDeclare,
}: {
  open: boolean;
  onClose: () => void;
  view: GoalView;
  onDeclare: (
    declaration: NonNullable<ReturnType<typeof verdictChoice>["declaration"]>
  ) => Promise<void>;
}) {
  const [ending, setEnding] = useState<VerdictEnding | null>(null);
  const [picked, setPicked] = useState<TrackVerdict | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const locale = useConsoleLocale();
  const bar = verdictChoice({
    verdicts: view.verdicts,
    ending,
    picked,
    reason,
    replacementId: null,
    locale,
  });
  const uncounted = view.criteria.filter((c) => c.uncounted);
  const switchSide = () => {
    setEnding(bar.ending === "close" ? "drop" : "close");
    setPicked(null);
    setReason("");
  };
  return (
    <Modal isOpen={open} onClose={onClose} size="lg" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader>{view.declare?.label}</ModalHeader>
        <ModalBody className="flex flex-col gap-4">
          {!bar.shown ? (
            <p className="type-caption text-foreground/75">
              {view.verdicts.refusal}
            </p>
          ) : (
            <>
              {/* A yes that no count backs any more is known before it ends. */}
              {bar.ending === "close" && uncounted.length > 0 && (
                <ul className="flex flex-col gap-1 type-meta text-foreground/80">
                  {uncounted.map((c) => (
                    <li key={c.key}>
                      “{c.statement}” {c.uncounted}
                    </li>
                  ))}
                </ul>
              )}
              <RadioGroup
                label={bar.legend}
                value={picked ?? ""}
                onValueChange={(v) => setPicked(v as TrackVerdict)}
              >
                {bar.choices.map((c) => (
                  <Radio
                    key={c.verdict}
                    value={c.verdict}
                    isDisabled={c.unavailable !== null}
                    description={c.unavailable ?? c.consequence}
                  >
                    {c.label}
                  </Radio>
                ))}
              </RadioGroup>
              {bar.ask?.kind === "text" && (
                <Textarea
                  minRows={1}
                  label={bar.ask.label}
                  value={reason}
                  onValueChange={setReason}
                />
              )}
              {bar.ask?.kind === "goal" && (
                <p className="type-meta text-foreground/65">
                  {bar.ask.label} It can’t be picked here yet.
                </p>
              )}
              {bar.switchLabel && (
                <div>
                  <Button size="sm" variant="light" onPress={switchSide}>
                    {bar.switchLabel}
                  </Button>
                </div>
              )}
            </>
          )}
        </ModalBody>
        <ModalFooter className="flex flex-wrap items-center justify-end gap-2">
          {bar.blocked && (
            <span className="mr-auto type-meta text-foreground/65">
              {bar.blocked}
            </span>
          )}
          <Button variant="light" onPress={onClose}>
            {verdictBarCopy(locale).notYet}
          </Button>
          <Button
            color="primary"
            isDisabled={!bar.declaration}
            isLoading={busy}
            onPress={async () => {
              if (!bar.declaration) return;
              setBusy(true);
              try {
                await onDeclare(bar.declaration);
              } finally {
                setBusy(false);
              }
            }}
          >
            {bar.confirmLabel}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
