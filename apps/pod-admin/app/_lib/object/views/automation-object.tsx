"use client";

/**
 * One automation, the one object page — drawn by `/open/automation/:id`
 * in the receiver card and by `/automations/[id]` in the console (`ObjectFrame`).
 *
 * Read doors are user-floored (`automations.get` / `automations.listRuns`,
 * `protectedProcedure`), so a member who was sent the link reads what the pod
 * would show them anywhere, and an admin reads the same floor (D1a). The
 * header's one act follows its status: a live automation offers PAUSE —
 * de-escalation, which the pod never sends for review ("stopping a
 * misbehaving automation never waits", `automations.pause`); a draft or a
 * paused one offers TURN ON, through the governed door (`useProcessStatus`:
 * an agent's key proposes). Running it now and authoring are not on this page.
 *
 * Three tabs (founder, 18 Dec 2026, decision proposal 010b4e32):
 *   Overview  the automation as a sentence, edited in place on the console
 *             (`automation/sentence-section.tsx`), beside how its runs are
 *             doing (`automation/runs-column.tsx`); a phone stacks them.
 *   Map       its flow, full size, drawn through the one renderer resolution
 *             (wave eb60e1fd, subject `engine` / `automation`,
 *             `RenderedObject`): the bundle's `defaults.automation` cell,
 *             else the hand-drawn description and conditions. (A page chosen
 *             for the automation takes the whole view: `ObjectVersions`.) The cell is anchored to the
 *             automation (its `synap:init` `anchor`). The step panel opens
 *             only here.
 *   Runs      its runs, each opening the console's run drawer.
 * The header, its acts and the Runs list stay the host's.
 */

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@heroui/react";
import { Play } from "lucide-react";
import {
  ruleWhenWords,
  storedTriggerLabel,
} from "@synap-core/types/automations";
import {
  buildObjectActionTitle,
  nounInSentence,
  resolveObjectNoun,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { formatRelative } from "../../../../lib/format";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { ErrorNote, errorDetail } from "../../copy-button";
import { machinePill } from "../../../(admin)/components/status-tone";
import {
  automationSummary,
  runLine,
  shortDescription,
} from "../object-summaries";
import { TurnOnButton, useProcessStatus } from "../use-process-status";
import { couldNotLoad, loadFailure } from "../load-failure";
import { useReauthOnUnauthorized } from "../use-reauth";
import { FactsGrid } from "../facts-grid";
import { OBJECT_TAB_PARAM } from "../object-page";
import { useT } from "../../../../lib/i18n/locale-provider";
import { CATALOGS as AUTOMATION_CATALOGS } from "../automation/copy";
import { startDisplayName } from "../automation/start-name";
import { MAP_TAB, SentenceSection } from "../automation/sentence-section";
import { RunsColumn } from "../automation/runs-column";
import type { ProcessNames } from "../automation/sentence-model";
import type { ObjectFrame } from "./object-frame";
import { ObjectVersions } from "./object-versions";
import { RenderedObject } from "../content/rendered-object";
import {
  automationStepPanel,
  stepPanelFrame,
  useStepSelection,
} from "../step-panel/step-panel";

/** The names `automations.get` read for its steps; null: the read failed. */
function processNamesOf(
  rows: ReadonlyArray<{ id: string; name: string }> | null | undefined
): ProcessNames {
  return rows
    ? { state: "ready", byId: new Map(rows.map((r) => [r.id, r.name])) }
    : { state: "failed" };
}

/** Runs the Runs tab lists — the same window the console's run drawer reads. */
const RUNS_SHOWN = 25;

export function AutomationObject({
  id,
  frame,
  onOpenRun,
  stepPanel = false,
  editInPlace = false,
}: {
  id: string;
  frame: ObjectFrame;
  /** Where a frame can show one run (the console's run drawer); else rows are inert. */
  onOpenRun?: (run: { id: string; flowName: string }) => void;
  /**
   * The step selected on the flow shows in full in ONE panel on the right
   * (`step-panel.tsx`). Only a page with the room for a side: the console's
   * own page of the object, never the receiver card or the beside panel.
   */
  stepPanel?: boolean;
  /**
   * The person may change the sentence in place (the console's own page).
   * The receiver card reads it; the governed door decides who may save.
   */
  editInPlace?: boolean;
}) {
  const utils = trpc.useUtils();
  const query = trpc.automations.get.useQuery({ id }, { retry: false });
  const runs = trpc.automations.listRuns.useQuery(
    { automationId: id, limit: RUNS_SHOWN },
    { enabled: query.isSuccess, retry: false }
  );
  // A space id is not a space. `list` is the reader's own cached array; a
  // pod-wide automation (no space) never asks.
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: Boolean(query.data?.workspaceId),
    retry: false,
  });
  const [confirmPause, setConfirmPause] = useState(false);
  const status = useProcessStatus();
  const pause = trpc.automations.pause.useMutation({
    onSuccess: async () => {
      setConfirmPause(false);
      // The automation, the Automations list and the Runs board all read its status.
      await Promise.all([
        utils.automations.invalidate(),
        utils.runs.groups.invalidate(),
      ]);
    },
  });
  useReauthOnUnauthorized(query.error, runs.error, pause.error);
  const steps = useStepSelection();
  const t = useT(AUTOMATION_CATALOGS);
  // The step panel belongs to the map: leaving the Map tab closes it.
  const onMap = useSearchParams()?.get(OBJECT_TAB_PARAM) === MAP_TAB;
  const closeStep = steps.close;
  useEffect(() => {
    if (!onMap) closeStep();
  }, [onMap, closeStep]);

  // The vocabulary names it ("Automation"); "Rule" is the pod's skill rule.
  const noun = resolveObjectNoun("automation");
  const nounLower = nounInSentence(noun);
  if (query.isLoading) return frame.loading(`Loading ${nounLower}…`);
  const rule = query.data;
  const fail = loadFailure(query.error, noun);
  if (fail || !rule) {
    return frame.failure({
      kind: "automation",
      id,
      failure: fail ?? couldNotLoad(noun),
    });
  }

  // A start a process compiled: its sentence is read-only (changed on the process).
  const startOf = rule.compiledStartOf
    ? {
        id: rule.compiledStartOf.playbookId,
        name: rule.compiledStartOf.playbookName,
      }
    : null;
  // A compiled start is named by its sentence, in the header and breadcrumb too.
  const headerName = startDisplayName(t, rule, rule.compiledStartOf);
  const canPause = rule.status === "active";
  const when = ruleWhenWords(
    rule.triggerType,
    rule.triggerConfig as Record<string, unknown> | null,
    null,
    storedTriggerLabel(rule.flowDefinition)
  );
  const spaceName = rule.workspaceId
    ? (spaces.data ?? []).find((s) => s.id === rule.workspaceId)?.name
    : null;
  const description = shortDescription(rule.description);
  const runRows = runs.data?.runs ?? [];
  // The processes its steps start, named by the same read (`automations.get`).
  const processNames = processNamesOf(rule.processNames);
  const shown =
    stepPanel && onMap
      ? stepPanelFrame(
          frame,
          steps.door,
          automationStepPanel(rule.flowDefinition, steps.selection, steps.close)
        )
      : frame;

  const subject = {
    kind: "engine",
    objectKind: "automation",
    slot: "detail",
    objectId: id,
  } as const;

  return (
    <ObjectVersions
      frame={frame}
      kind="automation"
      id={id}
      title={headerName}
      subject={subject}
      workspaceId={rule.workspaceId ?? null}
      loading={`Loading ${nounLower}…`}
      mark={rule.status === "active" ? null : resolveStatusLabel(rule.status)}
    >
      {shown.object({
        header: {
          kind: "automation",
          title: headerName,
          summary: automationSummary(rule),
          status: machinePill("automation", rule.status),
          breadcrumb: frame.breadcrumb?.(headerName),
          primaryAction: canPause ? (
            <Button
              size="sm"
              radius="md"
              variant="flat"
              onPress={() => setConfirmPause(true)}
            >
              Pause
            </Button>
          ) : rule.status === "draft" || rule.status === "paused" ? (
            <TurnOnButton status={status} target={{ kind: "automation", id }} />
          ) : undefined,
        },
        facts: [
          { label: "Runs on", value: when.text },
          ...(rule.workspaceId
            ? [{ label: "Space", value: spaceName ?? "A space" }]
            : [{ label: "Space", value: "All spaces" }]),
          {
            label: "Last run",
            value: formatRelative(rule.lastRunAt, { empty: "Never" }),
          },
          ...(rule.nextRunAt
            ? [{ label: "Next run", value: formatRelative(rule.nextRunAt) }]
            : []),
          {
            label: "Runs",
            value:
              rule.failureCount > 0
                ? `${rule.runCount} · ${rule.failureCount} failed`
                : String(rule.runCount),
          },
        ],
        children: pause.error && pause.error.data?.code !== "UNAUTHORIZED" && (
          <ErrorNote
            message={
              pause.error.data?.code === "FORBIDDEN"
                ? `You can’t pause this ${nounLower}. Only the person who made it, or an admin of its space, can.`
                : `This ${nounLower} couldn’t be paused. Try again.`
            }
            detail={errorDetail(pause.error)}
          />
        ),
        tabs: [
          {
            key: "overview",
            label: t("tab.overview"),
            content: (
              <div className="flex flex-col gap-8 lg:flex-row lg:items-start">
                <div className="min-w-0 flex-1">
                  <SentenceSection
                    id={id}
                    automation={{
                      triggerType: rule.triggerType,
                      triggerConfig: rule.triggerConfig as Record<
                        string,
                        unknown
                      > | null,
                      flowDefinition: rule.flowDefinition,
                      description: rule.description,
                      workspaceId: rule.workspaceId,
                    }}
                    editable={editInPlace}
                    processNames={processNames}
                    startOf={startOf}
                  />
                </div>
                {/* Narrow screens read the verdict first; wide ones keep it beside. */}
                <aside className="order-first flex w-full min-w-0 flex-col border-b border-foreground/[0.06] pb-6 lg:order-none lg:w-[320px] lg:shrink-0 lg:border-b-0 lg:border-l lg:pb-0 lg:pl-6">
                  <RunsColumn
                    automation={rule}
                    runs={runRows}
                    isLoading={runs.isLoading}
                    error={Boolean(runs.error)}
                    onRetry={() => void runs.refetch()}
                    onOpenRun={
                      onOpenRun
                        ? (run) =>
                            onOpenRun({ id: run.id, flowName: rule.name })
                        : undefined
                    }
                  />
                </aside>
              </div>
            ),
          },
          {
            key: MAP_TAB,
            label: t("tab.map"),
            content: (
              <RenderedObject
                subject={subject}
                workspaceId={rule.workspaceId ?? null}
                title={headerName}
                hostSelects={stepPanel}
                fallback={
                  <div className="flex flex-col gap-4">
                    {description && (
                      <p className="type-caption leading-relaxed text-foreground/80">
                        {description}
                      </p>
                    )}
                    {when.onlyIf.length > 0 && (
                      <FactsGrid
                        columns={2}
                        facts={[
                          {
                            label: "Only if",
                            value: when.onlyIf.join(" and "),
                          },
                        ]}
                      />
                    )}
                    {!description && when.onlyIf.length === 0 && (
                      <p className="type-meta text-foreground/65">
                        No description and no conditions: it runs whenever its
                        trigger happens.
                      </p>
                    )}
                  </div>
                }
              />
            ),
          },
          {
            key: "runs",
            label: rule.runCount > 0 ? `Runs (${rule.runCount})` : "Runs",
            content: runs.isLoading ? (
              <ResourceRowSkeleton count={3} />
            ) : runs.error ? (
              <ResourceRowError
                message="Runs couldn’t be loaded."
                onRetry={() => void runs.refetch()}
              />
            ) : runRows.length === 0 ? (
              <ResourceRowEmpty message={`This ${nounLower} hasn’t run yet.`} />
            ) : (
              <div className="-mx-2 divide-y divide-foreground/[0.05]">
                {runRows.map((run) => {
                  const line = runLine(run);
                  return (
                    <ResourceRow
                      key={run.id}
                      Icon={Play}
                      primary={line.primary}
                      secondary={line.secondary}
                      status={
                        machinePill("run", run.status, {
                          stopReason: run.stopReason,
                        }) ?? undefined
                      }
                      onSelect={
                        onOpenRun
                          ? () => onOpenRun({ id: run.id, flowName: rule.name })
                          : undefined
                      }
                      wrap
                    />
                  );
                })}
                {rule.runCount > runRows.length && (
                  <p className="px-3 pt-2 type-meta text-foreground/65">
                    The newest {runRows.length} of {rule.runCount} runs.
                  </p>
                )}
              </div>
            ),
          },
        ],
        advanced: {
          ids: [
            { label: `${noun} id`, value: rule.id },
            ...(rule.workspaceId
              ? [{ label: "Space id", value: rule.workspaceId }]
              : []),
          ],
        },
      })}
      <ConfirmModal
        isOpen={confirmPause}
        onClose={() => setConfirmPause(false)}
        onConfirm={() => pause.mutate({ id })}
        title={`Pause “${rule.name}”?`}
        consequence={
          <>
            It won’t start new runs until someone turns it back on. Nothing it
            already did is undone.
          </>
        }
        confirmLabel={buildObjectActionTitle({
          action: "pause",
          objectKind: "automation",
        })}
        confirmColor="warning"
        isPending={pause.isPending}
      />
    </ObjectVersions>
  );
}
