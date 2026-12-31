"use client";

/**
 * One run, the one body — drawn by `/open/run/:id` as an object page in the
 * receiver card (`RunObject`) and by the console's run drawer (`RunDrawer`,
 * opened from Runs, a rule or a template). Both read the run through
 * `useRunDetail` and draw it with `RunDetailBody`, `RunActButtons` and
 * `RunActConfirm`, so the two never disagree on what a run says or allows.
 *
 * `runs.get` is user-floored (the same door the desktop's run detail and
 * diagnose read). The acts are the ones the pod's doors take: cancel a live
 * template run (`playbookRuns.cancelRun`, person-only) and run a rule again
 * (`automations.trigger` — an operator's run starts directly; one the pod
 * routes to review comes back `proposed` and is said so).
 *
 * A run is addressed by `{flowType, id}`. A link that lost its flow type is
 * read through the resolver (`runFlowTypeOf`); when neither can tell, the page
 * says so instead of guessing the automation reader.
 *
 * The object page's body is drawn through the one renderer resolution (wave
 * eb60e1fd, subject `engine` / `run`, `RenderedObject`): the bundle's
 * `defaults.run` cell, else `RunDetailBody`; a page chosen for the run takes
 * the whole view (`ObjectVersions`). The cell
 * is anchored to the run by the table it lives in (`runFrameAnchor`:
 * `playbook_run` or `automation_run`). The header and its acts stay the
 * host's, ordered as every engine page orders them (the act, then "Open in
 * app"); the console's run drawer keeps `RunDetailBody`. Its facts open the
 * rule or process it is a run of, and count its steps done, failed and
 * skipped (a skipped step is said, never hidden).
 */

import { addToast, Button } from "@heroui/react";
import Link from "next/link";
import { useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { PRIMARY_CLASS } from "../../../../lib/exit-link";
import { BesideFirstLink } from "../../beside/beside-door";
import { openIn } from "../../../../lib/open-in";
import { formatRelative, formatTimestamp } from "../../../../lib/format";
import { FactsGrid } from "../facts-grid";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import { StatusPill } from "../../../(admin)/components/status-pill";
import {
  machinePill,
  statusPillFor,
} from "../../../(admin)/components/status-tone";
import { runResultMessage } from "../../../(admin)/automations/_lib/rule-rows";
import {
  flowNoun,
  runActions,
  triggeredByLabel,
} from "../../../(admin)/runs/_lib/run-board";
import { runFlowTypeOf, type RunFlowType } from "../../../open/open-model";
import { couldNotLoad, loadFailure } from "../load-failure";
import { ContentBody } from "../content/content-block";
import { objectPage, prepareContent } from "../content/markdown-model";
import { useReauthOnUnauthorized } from "../use-reauth";
import type { ObjectFrame } from "./object-frame";
import { ObjectVersions } from "./object-versions";
import { BoxRunSection, boxRunFacts } from "./box-run-section";
import { RenderedObject } from "../content/rendered-object";
import type { FrameAnchor } from "../content/use-frame-context";
import { objectViewsT } from "./copy";
import { personError } from "../../person-error";

/** The anchor a run's page cell reads: the run by the table it lives in. */
export function runFrameAnchor(target: RunAddress): FrameAnchor {
  return {
    kind: target.flowType === "playbook" ? "playbook_run" : "automation_run",
    id: target.id,
  };
}

export interface RunAddress {
  flowType: RunFlowType;
  id: string;
}

/** Timeline entries drawn; the rest is one click away in the app. */
const TIMELINE_MAX = 30;
/** How often an open run is re-read while it is still going. */
const LIVE_POLL_MS = 5_000;

/** A run's read, its acts and their confirm state — one per drawn run. */
export function useRunDetail(target: RunAddress | null) {
  const utils = trpc.useUtils();
  const detail = trpc.runs.get.useQuery(
    { flowType: target?.flowType ?? "automation", id: target?.id ?? "" },
    {
      enabled: target !== null,
      retry: false,
      // A live run's status, steps and timeline move while it is open.
      refetchInterval: (query) =>
        query.state.data?.run.status === "running" ? LIVE_POLL_MS : false,
    }
  );
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const cancel = trpc.playbookRuns.cancelRun.useMutation();
  const trigger = trpc.automations.trigger.useMutation();
  const stopBox = trpc.runs.stopBox.useMutation();
  const [confirming, setConfirming] = useState<
    "cancel" | "again" | "stop" | null
  >(null);
  const [actError, setActError] = useState<string | null>(null);

  const run = detail.data?.run;
  // A box run (code-runtime B0): its own story, and Stop while it is not
  // over (the pod's unified status says so: one derivation).
  const boxRun = detail.data?.boxRun ?? null;
  const canStopBox =
    !!boxRun && !boxRun.stopRequested && run?.status === "running";

  async function confirmAct() {
    if (!run) return;
    setActError(null);
    try {
      if (confirming === "cancel") {
        await cancel.mutateAsync({ runId: run.id });
        addToast({ title: "Run cancelled", color: "default" });
      } else if (confirming === "stop") {
        const out = await stopBox.mutateAsync({ id: run.id });
        addToast({
          title:
            out.status === "stop_requested"
              ? "Stopping — your computer ends it at its next check-in"
              : out.status === "stopped"
                ? "Run stopped"
                : "This run had already finished",
          color: "default",
        });
      } else if (confirming === "again" && run.flowId) {
        const result = await trigger.mutateAsync({ id: run.flowId });
        addToast({
          title: runResultMessage(run.flowName, result),
          color: "default",
        });
      }
      setConfirming(null);
      await Promise.all([
        utils.runs.invalidate(),
        utils.automations.listPage.invalidate(),
      ]);
    } catch (err) {
      setActError(personError(err, "That didn’t work."));
    }
  }

  return {
    detail,
    run,
    acts: run
      ? { ...runActions(run), stop: canStopBox }
      : { cancel: false, runAgain: false, stop: false },
    boxRun,
    pill: run
      ? machinePill("run", run.status, { stopReason: run.stopReason })
      : null,
    who: run ? triggeredByLabel(run.triggeredBy, me.data?.id ?? null) : null,
    activity: (detail.data?.activity ?? []).slice(0, TIMELINE_MAX),
    activityTotal: detail.data?.activity.length ?? 0,
    // Counted over the whole timeline, not the drawn part.
    stepsSkipped: (detail.data?.activity ?? []).filter(
      (item) => item.kind === "step" && item.status === "skipped"
    ).length,
    confirming,
    ask: (act: "cancel" | "again" | "stop") => setConfirming(act),
    dismiss: () => {
      setConfirming(null);
      setActError(null);
    },
    confirmAct,
    actError,
    isActing: cancel.isPending || trigger.isPending || stopBox.isPending,
  };
}

export type RunDetailState = ReturnType<typeof useRunDetail>;

/** "Run again" / "Cancel run", when the run allows either. */
export function RunActButtons({ state }: { state: RunDetailState }) {
  const { acts } = state;
  if (!acts.cancel && !acts.runAgain && !acts.stop) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {acts.stop && (
        <Button
          size="sm"
          variant="flat"
          radius="md"
          color="warning"
          onPress={() => state.ask("stop")}
        >
          Stop
        </Button>
      )}
      {acts.runAgain && (
        <Button
          size="sm"
          variant="flat"
          radius="md"
          onPress={() => state.ask("again")}
        >
          Run again
        </Button>
      )}
      {acts.cancel && (
        <Button
          size="sm"
          variant="flat"
          radius="md"
          color="warning"
          onPress={() => state.ask("cancel")}
        >
          Cancel run
        </Button>
      )}
    </div>
  );
}

/** The confirm both acts go through, with the pod's refusal under it. */
export function RunActConfirm({ state }: { state: RunDetailState }) {
  const { confirming, run } = state;
  return (
    <ConfirmModal
      isOpen={confirming !== null}
      onClose={state.dismiss}
      onConfirm={() => void state.confirmAct()}
      title={
        confirming === "stop"
          ? `Stop “${run?.flowName ?? "this script"}”?`
          : confirming === "cancel"
            ? "Cancel this run?"
            : `Run “${run?.flowName ?? "this rule"}” again?`
      }
      consequence={
        confirming === "stop" ? (
          <>
            A run still waiting never starts. A running one is stopped by your
            computer at its next check-in (within a minute); what it already
            sent out stays sent, and its log so far comes back here.
          </>
        ) : confirming === "cancel" ? (
          <>
            The agent working on it is stopped and the run ends as cancelled.
            What it already made or changed stays.
          </>
        ) : (
          <>
            The rule runs its whole flow once more, as if its trigger had
            happened — including anything it sends or changes. If the pod needs
            someone to approve it, it is proposed instead and waits in Review.
          </>
        )
      }
      confirmLabel={
        confirming === "stop"
          ? "Stop"
          : confirming === "cancel"
            ? "Cancel run"
            : "Run again"
      }
      confirmColor="warning"
      isPending={state.isActing}
    >
      {state.actError && (
        <p className="type-meta text-status-down">{state.actError}</p>
      )}
    </ConfirmModal>
  );
}

/** What the run did: when, who, why it failed, and its timeline. */
export function RunDetailBody({
  state,
  showFacts = true,
}: {
  state: RunDetailState;
  /** An object page draws the facts in its own grid, above the body. */
  showFacts?: boolean;
}) {
  const { run, activity, boxRun } = state;
  if (!run) return null;
  return (
    <div className="flex flex-col gap-5">
      {showFacts && <FactsGrid columns={2} facts={runFacts(state)} />}
      {boxRun && <BoxRunSection box={boxRun} summary={run.summary} />}

      {run.error?.trim() && (
        <section className="flex flex-col gap-1 rounded-lg bg-status-down/[0.06] px-3 py-2.5 ring-1 ring-inset ring-status-down/30">
          <h3 className="type-meta font-medium text-status-down">
            Why it failed
          </h3>
          <p className="whitespace-pre-wrap break-words type-meta leading-relaxed text-foreground/85">
            {run.error.trim()}
          </p>
        </section>
      )}
      {/* A run's room is where its story was told (a chat turn's
          conversation, a rule's run channel). It opens beside the page
          first, else on its own page (side panel first, 16 Dec 2026). */}
      {run.channelId && (
        <BesideFirstLink
          kind="channel"
          id={run.channelId}
          href={
            openIn({
              kind: "object",
              objectKind: "channel",
              id: run.channelId,
            }).href
          }
          className={PRIMARY_CLASS}
        >
          Read the conversation
        </BesideFirstLink>
      )}
      {/* A summary is markdown, often with object markers (an agent's
          "[[entity:…|Ana]]"): drawn by the one renderer, each marker a link
          to its page. */}
      {!run.error && run.summary?.trim() && (
        <ContentBody
          prepared={prepareContent(run.summary.trim(), "markdown")}
        />
      )}

      {!boxRun && (
        <section className="flex flex-col gap-2">
          <h3 className="type-caption font-medium text-foreground">
            What happened
          </h3>
          {activity.length === 0 ? (
            <p className="type-meta text-foreground/65">
              This run left no step-by-step record.
            </p>
          ) : (
            <ol className="flex flex-col">
              {activity.map((item) => {
                const itemPill = statusPillFor(item.status);
                return (
                  <li
                    key={item.id}
                    className="flex items-start gap-3 border-b border-foreground/[0.05] py-2 last:border-b-0"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="break-words type-meta text-foreground">
                        {item.label}
                      </span>
                      <span className="type-meta text-foreground/65">
                        {formatRelative(item.at, { empty: "—" })}
                        {item.hint ? ` · ${item.hint}` : ""}
                      </span>
                    </div>
                    {itemPill && (
                      <StatusPill kind={itemPill.kind} label={itemPill.label} />
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {state.activityTotal > TIMELINE_MAX && (
            <p className="type-meta text-foreground/65">
              The first {TIMELINE_MAX} of {state.activityTotal} entries.
            </p>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * A run's steps in words: "1 done · 5 skipped", "3 done · 1 failed". A count
 * of 0 is left out, except "done", which is always said.
 */
export function runStepsWords(steps: {
  done: number;
  failed: number | null;
  skipped: number;
}): string {
  const t = objectViewsT();
  return [
    t("run.steps.done", { n: steps.done }),
    ...(steps.failed ? [t("run.steps.failed", { n: steps.failed })] : []),
    ...(steps.skipped > 0
      ? [t("run.steps.skipped", { n: steps.skipped })]
      : []),
  ].join(" · ");
}

/** The page a run's rule or process opens on; null when it has none. */
export function runFlowHref(
  run: { flowId: string | null },
  flowType: RunFlowType
): string | null {
  if (!run.flowId) return null;
  if (flowType === "automation") return objectPage("automation", run.flowId);
  if (flowType === "playbook") return objectPage("playbook", run.flowId);
  return null;
}

function runFacts(state: RunDetailState, flowType?: RunFlowType) {
  const { run, who, boxRun } = state;
  if (!run) return [];
  const flowHref = flowType ? runFlowHref(run, flowType) : null;
  return [
    // The door back to what it is a run of.
    ...(flowHref && flowType
      ? [
          {
            label: flowNoun(flowType),
            value: (
              <Link href={flowHref} className="hover:underline">
                {run.flowName || flowNoun(flowType)}
              </Link>
            ),
          },
        ]
      : []),
    {
      label: boxRun ? "Queued" : "Started",
      value: formatTimestamp(run.startedAt),
    },
    ...(boxRun ? boxRunFacts(boxRun) : []),
    {
      label: "Finished",
      value: run.completedAt
        ? formatTimestamp(run.completedAt)
        : run.status === "running"
          ? "Still running"
          : "—",
    },
    ...(who ? [{ label: "Started by", value: who }] : []),
    ...(run.stepsCompleted !== null
      ? [
          {
            label: "Steps",
            value: runStepsWords({
              done: run.stepsCompleted,
              failed: run.stepsFailed,
              skipped: state.stepsSkipped,
            }),
          },
        ]
      : []),
  ];
}

const PLACEHOLDER_UUID = "00000000-0000-4000-8000-000000000000";

/**
 * The run as an object page. `flowType` is the link's raw `?flowType=`; a
 * missing or unknown one is read through the resolver.
 */
export function RunObject({
  id,
  flowType,
  frame,
}: {
  id: string;
  flowType: string | undefined;
  frame: ObjectFrame;
}) {
  const fromLink = runFlowTypeOf(flowType, undefined);
  const resolved = trpc.diagnose.resolveOpen.useQuery(
    { id: fromLink ? PLACEHOLDER_UUID : id },
    { enabled: !fromLink, retry: false }
  );
  useReauthOnUnauthorized(resolved.error);

  if (!fromLink && resolved.isLoading) return frame.loading("Loading run…");
  const address = runFlowTypeOf(flowType, resolved.data);
  if (!address) {
    return frame.failure({
      kind: "run",
      id,
      failure: loadFailure(resolved.error, "Run") ?? {
        title: "This run can’t be told apart",
        message:
          "The link doesn’t say what kind of run this is, and the pod couldn’t tell. Open it from the page that lists it.",
        chip: "Unknown run",
      },
    });
  }
  return <RunPage id={id} flowType={address} frame={frame} />;
}

function RunPage({ id, flowType, frame }: RunAddress & { frame: ObjectFrame }) {
  const state = useRunDetail({ flowType, id });
  const { detail, run, pill } = state;
  useReauthOnUnauthorized(detail.error);

  if (detail.isLoading) return frame.loading("Loading run…");
  const fail = loadFailure(detail.error, "Run");
  if (fail || !run) {
    return frame.failure({
      kind: "run",
      id,
      failure: fail ?? couldNotLoad("Run"),
    });
  }
  const noun = `${flowNoun(flowType)} run`;
  const title = run.flowName || noun;
  const subject = {
    kind: "engine",
    objectKind: "run",
    slot: "detail",
    objectId: id,
  } as const;
  const anchor = runFrameAnchor({ flowType, id });
  return (
    <ObjectVersions
      frame={frame}
      kind="run"
      id={id}
      title={title}
      subject={subject}
      anchor={anchor}
      workspaceId={run.workspaceId ?? null}
      loading="Loading run…"
    >
      {frame.object({
        header: {
          kind: "run",
          noun,
          title,
          summary: state.boxRun
            ? (run.summary ?? undefined)
            : run.error?.trim()
              ? "It failed. Why is below."
              : run.status === "running"
                ? "It is still running."
                : undefined,
          status: pill,
          breadcrumb: frame.breadcrumb?.(title),
          primaryAction: <RunActButtons state={state} />,
        },
        facts: runFacts(state, flowType),
        children: (
          <RenderedObject
            subject={subject}
            anchor={anchor}
            workspaceId={run.workspaceId ?? null}
            title={title}
            fallback={<RunDetailBody state={state} showFacts={false} />}
          />
        ),
        advanced: {
          ids: [
            { label: "Run id", value: run.id },
            ...(run.flowId ? [{ label: "Flow id", value: run.flowId }] : []),
          ],
        },
      })}
      <RunActConfirm state={state} />
    </ObjectVersions>
  );
}
