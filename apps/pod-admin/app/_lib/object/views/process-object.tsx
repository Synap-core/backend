"use client";

/**
 * One process (a playbook seen whole), the one object page: drawn by
 * `/processes/[id]` in the console and by `/open/playbook/:id` in the
 * receiver card (`ObjectFrame`). It replaces the template page.
 *
 * Reads: `playbooks.process({ playbookId })`, the pod's ONE process read
 * (`@synap-core/types/processes` `ProcessRead`, user-floored). The blocks
 * come in the leaf's order (`blocksToDraw`); an empty block is omitted, a
 * block whose read failed says so. The space's name comes from the reader's
 * own spaces; only a pod admin also asks the all-spaces door.
 *
 * Decision D4 (founder, 16 Nov 2026): pod admin shows the definition, its
 * needs, automations and who may run it, and the COUNTS of its runs.
 *
 * The body is drawn through the one renderer resolution (wave eb60e1fd,
 * subject `engine` / `playbook`): a page chosen for this playbook takes the
 * whole view (`ObjectVersions`). This is its normal version, drawn by the
 * bundle's `defaults.playbook` cell, else the hand-drawn blocks below. The cell is anchored to the playbook (its
 * `synap:init` `anchor`). The header, its acts, the needs (a governed write)
 * and who may run it stay the host's.
 *
 * Acts: Pause / Turn on (`useProcessStatus`: `playbooks.update` status,
 * governed: an agent-owned space proposes, and the receipt opens that request)
 * and Archive. Authoring a process is not on this page.
 */

import { addToast, Button, Select, SelectItem } from "@heroui/react";
import Link from "next/link";
import { ChevronRight, ListChecks, Zap } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type {
  ProcessBlock,
  ProcessNeed,
  ProcessRead,
} from "@synap-core/types/processes";
import { consolePath } from "@synap-core/types/console";
import { ruleWhenWords } from "@synap-core/types/automations";
import type { TFunction } from "@synap-core/types/i18n";
import {
  buildObjectActionTitle,
  humanizeToken,
  resolveActionLabel,
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveRecordKindPlural,
  resolveProcessHealthReason,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { openIn } from "../../../../lib/open-in";
import { ExitLink } from "../../../../lib/exit-link";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import {
  ResourceRow,
  ResourceRowError,
} from "../../../(admin)/components/resource-row";
import { SectionCard } from "../../../(admin)/components/section-card";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { machinePill } from "../../../(admin)/components/status-tone";
import { processSummary } from "../../../(admin)/processes/_lib/summary";
import { CATALOGS } from "../../../(admin)/processes/_lib/copy";
import {
  blocksToDraw,
  blockUnavailable,
  blockedByWords,
  checkLines,
  countDoors,
  countExitTarget,
  healthReasonAddsToChip,
  installedFromWords,
  needCoverageFor,
  needRow,
  providerChoices,
  preApprovalWords,
  processHealthPill,
  runnerLabel,
  sayWith,
  spaceWords,
  stepGateLabel,
  stepUses,
} from "../../../(admin)/processes/_lib/process-page";
import { TurnOnButton, useProcessStatus } from "../use-process-status";
import { RenderedObject } from "../content/rendered-object";
import {
  stepPanelFrame,
  useProcessStepPanel,
  useStepSelection,
} from "../step-panel/step-panel";
import { mayEditProcess } from "../step-panel/step-panel-model";
import { couldNotLoad, loadFailure } from "../load-failure";
import { useReauthOnUnauthorized } from "../use-reauth";
import type { ObjectFrame } from "./object-frame";
import { ObjectVersions } from "./object-versions";
import { personError } from "../../person-error";
import { OpensMarketplace } from "../../../(admin)/marketplace/_lib/marketplace-link";
import { getQueryKey } from "@trpc/react-query";

export function ProcessObject({
  id,
  frame,
  viewerIsPodAdmin,
  onArchived,
  stepPanel = false,
}: {
  id: string;
  frame: ObjectFrame;
  /** Offers only: a pod admin also names spaces they are not a member of. */
  viewerIsPodAdmin: boolean;
  /** After an archive lands (not when it was proposed). */
  onArchived?: () => void;
  /**
   * The step selected on the flow shows in full in ONE panel on the right
   * (`step-panel.tsx`). Only a page with the room for a side: the console's
   * own page of the object, never the receiver card or the beside panel.
   */
  stepPanel?: boolean;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const say = sayWith(t);
  const utils = trpc.useUtils();
  const query = trpc.playbooks.process.useQuery(
    { playbookId: id },
    { retry: false }
  );
  const workspaceId = query.data?.playbook.workspaceId ?? null;
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: Boolean(workspaceId),
    staleTime: 60_000,
    retry: false,
  });
  const allSpaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    enabled: viewerIsPodAdmin && Boolean(workspaceId),
    staleTime: 60_000,
    retry: false,
  });
  const status = useProcessStatus();
  const archive = trpc.playbooks.archive.useMutation();
  useReauthOnUnauthorized(query.error);
  const steps = useStepSelection();
  const panel = useProcessStepPanel(
    id,
    query.data,
    stepPanel ? steps.selection : null,
    steps.close,
    // "Edit step" only for a reader the door would let write (a writing role
    // in the process's space, read from the reader's own spaces).
    mayEditProcess(
      workspaceId,
      (
        mySpaces.data?.find((s) => s.id === workspaceId) as
          { role?: string } | undefined
      )?.role
    )
  );
  const shown = stepPanel ? stepPanelFrame(frame, steps.door, panel) : frame;

  const spaceName = useMemo(() => {
    const names = new Map(
      [...(mySpaces.data ?? []), ...(allSpaces.data ?? [])].map((s) => [
        s.id,
        s.name,
      ])
    );
    // Failed only when no read that could name it answered.
    const failed = mySpaces.isError && (!viewerIsPodAdmin || allSpaces.isError);
    const w = spaceWords(workspaceId, names, failed);
    return typeof w === "string" ? w : t(w.key);
  }, [
    workspaceId,
    mySpaces.data,
    mySpaces.isError,
    allSpaces.data,
    allSpaces.isError,
    viewerIsPodAdmin,
    t,
  ]);

  if (query.isLoading) return frame.loading(t("loading"));
  const read = query.data;
  const noun = resolveObjectNoun("playbook");
  const fail = loadFailure(query.error, noun);
  if (fail || !read) {
    return frame.failure({
      kind: "playbook",
      id,
      failure: fail ?? couldNotLoad(noun),
    });
  }
  const def = read.playbook;
  // Named, not inlined: `exit-door.test.ts` reads "Pending: x." as a dead
  // control naming a missing procedure.
  const archiving = archive.isPending;
  const archiveLabel = buildObjectActionTitle({
    action: "archive",
    objectKind: "playbook",
  });
  const week = countDoors(read.runs.counts);

  const statusAct =
    def.status === "active" ? (
      <Button
        size="sm"
        variant="flat"
        radius="md"
        isLoading={status.pending}
        onPress={() => void status.set({ kind: "playbook", id, to: "paused" })}
      >
        {resolveActionLabel("pause", "imperative")}
      </Button>
    ) : def.status === "paused" || def.status === "draft" ? (
      <TurnOnButton status={status} target={{ kind: "playbook", id }} />
    ) : null;

  const reviewUpdate =
    def.updateAvailable && def.installedFrom ? (
      <Button
        as={Link}
        href={`${navHref("marketplace")}/updates/${encodeURIComponent(def.installedFrom.packageSlug)}`}
        size="sm"
        variant="flat"
        radius="md"
      >
        {t("action.reviewUpdate")}
      </Button>
    ) : null;

  const spaceHref = workspaceId
    ? consolePath({ page: "space", id: workspaceId })
    : null;

  // A count that could not be read is said whenever it happens, beside the
  // counts that could; "nothing" only when every count read as 0.
  const runsFact = (
    <span className="flex flex-col gap-1">
      {week.doors.length > 0 ? (
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          {week.doors.map((door) => {
            const target = countExitTarget(door.key, read.health);
            return target ? (
              <ExitLink
                key={door.key}
                exit={openIn(target)}
                label={say(door.words)}
              />
            ) : (
              <span key={door.key}>{say(door.words)}</span>
            );
          })}
        </span>
      ) : week.unmeasured ? null : (
        <span>{t("count.none")}</span>
      )}
      {week.unmeasured && (
        <span className="text-foreground/65">{t("count.unmeasured")}</span>
      )}
    </span>
  );
  const summary = processSummary(def.description);
  // The chip says the state; its sentence only when it adds to it.
  const reason = healthReasonAddsToChip(read.health)
    ? resolveProcessHealthReason(read.health, { locale })
    : null;

  const blocks = blocksToDraw(read);
  const subject = {
    kind: "engine",
    objectKind: "playbook",
    slot: "detail",
    objectId: id,
  } as const;
  const blockedBy = blockedByWords(read, locale);
  const normal = shown.object({
    header: {
      kind: "playbook",
      title: def.name,
      summary:
        summary || reason ? (
          <>
            {summary}
            {summary && reason ? <br /> : null}
            {reason}
          </>
        ) : undefined,
      status: processHealthPill(read.health, locale),
      breadcrumb: frame.breadcrumb?.(def.name),
      primaryAction: statusAct ?? undefined,
      secondaryActions: reviewUpdate ?? undefined,
    },
    facts: [
      {
        label: resolveObjectNoun("workspace"),
        value: spaceHref ? (
          <Link href={spaceHref} className="hover:underline">
            {spaceName}
          </Link>
        ) : (
          spaceName
        ),
      },
      { label: t("fact.installedFrom"), value: say(installedFromWords(def)) },
      { label: t("fact.version"), value: String(def.version) },
      { label: t("fact.runs"), value: runsFact },
    ],
    factColumns: 4,
    children: (
      <div className="flex flex-col gap-6">
        <RenderedObject
          subject={subject}
          workspaceId={workspaceId}
          title={def.name}
          hostSelects={stepPanel}
          fallback={
            <div className="flex flex-col gap-6">
              {blocks
                .filter((block) => block !== "needs")
                .map((block) => (
                  <Block key={block} block={block} read={read} id={id} t={t} />
                ))}
            </div>
          }
        />
        {/* The needs are a governed write: the host's, whoever draws the rest. */}
        {blocks.includes("needs") && (
          <Block block="needs" read={read} id={id} t={t} />
        )}
        <SectionCard
          title={t("access.title")}
          actions={
            <Button
              as={Link}
              href={navHref("approvals", { view: "work" })}
              size="sm"
              variant="light"
              radius="md"
            >
              {t("access.door")}
            </Button>
          }
        >
          <p className="type-caption text-foreground/85">
            {say(preApprovalWords(def, read))}
          </p>
        </SectionCard>
      </div>
    ),
    advanced: {
      ids: [
        { label: t("ids.process"), value: def.id },
        ...(def.workspaceId
          ? [{ label: t("ids.space"), value: def.workspaceId }]
          : []),
      ],
      raw: read,
    },
    danger:
      def.status === "archived"
        ? []
        : [
            {
              key: "archive",
              label: archiveLabel,
              description: t("archive.description"),
              consequence: t("archive.consequence"),
              confirmLabel: archiveLabel,
              confirmColor: "warning",
              isPending: archiving,
              onConfirm: async () => {
                try {
                  const out = await archive.mutateAsync({ id });
                  if (out.status === "proposed") {
                    addToast({
                      title: t("archive.proposed"),
                      color: "default",
                    });
                    return;
                  }
                  addToast({
                    title: buildObjectActionTitle({
                      action: "archive",
                      objectKind: "playbook",
                      mood: "past",
                    }),
                    color: "default",
                  });
                  await Promise.all([
                    utils.playbooks.process.invalidate({ playbookId: id }),
                    utils.playbooks.processes.invalidate(),
                  ]);
                  onArchived?.();
                } catch (err) {
                  addToast({
                    title: t("archive.failed"),
                    description: personError(err),
                    color: "danger",
                  });
                  throw err;
                }
              },
            },
          ],
  });
  return (
    <ObjectVersions
      frame={frame}
      kind="playbook"
      id={id}
      title={def.name}
      subject={subject}
      workspaceId={workspaceId}
      loading={t("loading")}
      mark={
        blockedBy
          ? say(blockedBy)
          : def.status === "active"
            ? null
            : resolveStatusLabel(def.status, locale)
      }
    >
      {normal}
    </ObjectVersions>
  );
}

type T = TFunction<typeof CATALOGS.en>;

/** One block of the process, in the leaf's order. */
function Block({
  block,
  read,
  id,
  t,
}: {
  block: ProcessBlock;
  read: ProcessRead;
  /** The process's id. */
  id: string;
  t: T;
}) {
  const locale = useConsoleLocale();
  const failed = blockUnavailable(read, block);
  const explain = (
    <p className="type-meta text-foreground/65">{t("block.unavailable")}</p>
  );
  const rows = (children: ReactNode) => (
    <div className="-mx-2 divide-y divide-foreground/[0.05]">{children}</div>
  );
  switch (block) {
    case "when":
      return (
        <SectionCard
          title={resolveObjectNounPlural("automation")}
          count={failed ? null : read.when.automations.length}
        >
          {failed ? (
            explain
          ) : (
            <div className="flex flex-col gap-2">
              {read.when.automations.length > 0 &&
                rows(
                  read.when.automations.map((a) => (
                    <AutomationRow key={a.id} automation={a} />
                  ))
                )}
              {read.when.workers.length > 0 && (
                <p className="type-meta text-foreground/65">
                  {t("when.workers", { n: read.when.workers.length })}
                </p>
              )}
              {read.when.manualStart && (
                <p className="type-meta text-foreground/65">
                  {t("when.manual")}
                </p>
              )}
            </div>
          )}
        </SectionCard>
      );
    case "steps":
      return (
        <SectionCard
          title={resolveObjectNounPlural("stage")}
          count={read.steps.length}
        >
          {rows(
            read.steps.map((step, i) => {
              const uses = stepUses(step);
              const gate = stepGateLabel(step);
              const secondary = [
                // Who works it, as a label on its own, never cased into a
                // sentence.
                runnerLabel(step, locale),
                uses ? `${t("steps.uses")}: ${uses}` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <ResourceRow
                  key={step.key}
                  Icon={ListChecks}
                  primary={`${i + 1}. ${step.name}`}
                  secondary={secondary}
                  // The gate is a fact of the step, not a state: a plain badge.
                  actions={
                    gate ? (
                      <span className="inline-flex min-h-6 items-center rounded-md px-2 type-meta text-foreground/75 ring-1 ring-inset ring-foreground/15">
                        {gate}
                      </span>
                    ) : undefined
                  }
                  wrap
                />
              );
            })
          )}
        </SectionCard>
      );
    case "checks": {
      // Criteria, then the gates the gate door names; nothing to say: OMIT.
      const lines = checkLines(read);
      if (lines.length === 0) return null;
      return (
        <SectionCard title={t("block.checks")} count={lines.length}>
          <ul className="flex list-disc flex-col gap-1 pl-5 type-caption text-foreground/85">
            {lines.map((line) => (
              <li key={line.key}>
                {line.step
                  ? t("checks.ofStep", {
                      statement: line.statement,
                      step: line.step,
                    })
                  : line.statement}
              </li>
            ))}
          </ul>
        </SectionCard>
      );
    }
    case "moves": {
      if (failed || !read.moves) {
        return <SectionCard title={t("block.moves")}>{explain}</SectionCard>;
      }
      const moves = read.moves;
      return (
        <SectionCard
          title={t("block.moves")}
          hint={resolveRecordKindPlural(moves.profileSlug)}
        >
          <ol className="flex flex-wrap gap-2">
            {moves.states.map((s, i) => (
              <li
                key={s.key}
                className="inline-flex items-center gap-1.5 rounded-md bg-foreground/[0.04] px-2.5 py-1 type-meta text-foreground ring-1 ring-inset ring-foreground/10"
              >
                <span className="tabular text-foreground/65">{i + 1}</span>
                {s.label}
              </li>
            ))}
          </ol>
          {moves.undeclaredStatuses.length > 0 && (
            <p className="mt-2 type-meta text-foreground/65">
              {t("moves.undeclared", {
                statuses: moves.undeclaredStatuses
                  .map((x) => humanizeToken(x))
                  .join(", "),
              })}
            </p>
          )}
        </SectionCard>
      );
    }
    case "needs":
      return failed ? (
        <SectionCard title={resolveObjectNounPlural("need")}>
          {explain}
        </SectionCard>
      ) : (
        <NeedsSection read={read} id={id} t={t} />
      );
    case "skills":
      return (
        <SectionCard
          title={t("block.skills")}
          count={failed ? null : read.skills.length}
        >
          {failed ? (
            explain
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {read.skills.map((s) =>
                s.id ? (
                  <Link
                    key={`${s.source}:${s.id}`}
                    href={`/open/skill/${encodeURIComponent(s.id)}`}
                    className="inline-flex min-h-8 items-center rounded bg-foreground/[0.06] px-2.5 type-meta text-foreground hover:bg-foreground/[0.1]"
                  >
                    {s.name}
                  </Link>
                ) : (
                  <span
                    key={`${s.source}:${s.slug ?? s.name}`}
                    className="inline-flex min-h-8 items-center rounded bg-foreground/[0.04] px-2.5 type-meta text-foreground/65"
                  >
                    {s.name}
                  </span>
                )
              )}
            </div>
          )}
        </SectionCard>
      );
    case "runs":
      // D4: runs are counts in the facts.
      return null;
  }
}

/** Rows of the Needs list drawn before its "Show all". */
export const NEEDS_PREVIEW = 5;

/**
 * What the process needs, and who fills each need. A `need:` entry is filled
 * once per SPACE (D2/D3): its provider is chosen here from the installed
 * capabilities that can fill it (`needs.forWorkspace`), written through the
 * ONE governed door (`needs.bind`, `checkPermissionOrPropose`: an answer of
 * "proposed" waits in Requests and is said so). Other entries, a process in
 * no space, or a space whose needs could not be read stay read-only, and a
 * failed read is said, never guessed.
 *
 * The rows a person can act on (a provider to choose, one filled, one that
 * could not be checked) show, capped with "Show all". The needs nothing
 * installed can fill fold into ONE line ("18 have no provider yet"), which
 * opens their list (capped the same way), beside its door to the
 * Marketplace, where a provider is found ("Find one").
 */
function NeedsSection({
  read,
  id,
  t,
}: {
  read: ProcessRead;
  id: string;
  t: T;
}) {
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const workspaceId = read.playbook.workspaceId;
  const hasNeedEntry = read.needs.some((n) => n.kind === "need");
  const coverage = trpc.needs.forWorkspace.useQuery(
    { workspaceId: workspaceId ?? "" },
    {
      enabled: Boolean(workspaceId) && hasNeedEntry,
      staleTime: 30_000,
      retry: false,
    }
  );
  const bind = trpc.needs.bind.useMutation();
  const [unfilledOpen, setUnfilledOpen] = useState(false);
  const rowsOf = coverage.data?.coverage.needs ?? null;

  async function choose(need: string, providerCapabilityId: string) {
    if (!workspaceId) return;
    try {
      const out = await bind.mutateAsync({
        workspaceId,
        need,
        providerCapabilityId,
      });
      addToast({
        title:
          out.status === "proposed"
            ? t("action.proposed")
            : resolveActionLabel("bind_need", "past"),
        color: "default",
      });
      if (out.status !== "proposed") {
        await Promise.all([
          utils.needs.forWorkspace.invalidate({ workspaceId }),
          utils.playbooks.process.invalidate({ playbookId: id }),
        ]);
      }
    } catch (err) {
      addToast({
        title: t("action.failed"),
        description: personError(err),
        color: "danger",
      });
    }
  }

  // Folded once the space's answer is in (no row jumping while it loads).
  const settled = !(hasNeedEntry && workspaceId && coverage.isLoading);
  const { open, unfilled } = splitNeeds(read.needs, rowsOf, settled);

  // `folded`: a row of the unfilled list, whose line already says it.
  const row = (need: ProcessNeed, folded = false) => {
    const words = needRow(need, locale);
    const space = needCoverageFor(need, rowsOf);
    const choices = space ? providerChoices(space) : [];
    return (
      <div
        key={`${need.source}:${need.slug}`}
        className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2"
      >
        <span className="flex min-w-0 flex-col">
          <span
            className={
              words.command
                ? "truncate font-mono type-meta text-foreground"
                : "truncate type-caption font-medium text-foreground"
            }
            title={words.label}
          >
            {words.label}
          </span>
          {words.intentLabel && (
            <span className="truncate type-meta text-foreground/65">
              {words.intentLabel}
            </span>
          )}
        </span>
        {space && choices.length > 0 ? (
          <Select
            size="sm"
            radius="md"
            variant="bordered"
            className="w-full max-w-[240px]"
            aria-label={t("needs.provider", { need: words.label })}
            placeholder={t("needs.empty")}
            selectedKeys={space.provider ? [space.provider.capabilityId] : []}
            isDisabled={bind.isPending}
            onSelectionChange={(keys) => {
              const k = Array.from(keys as Set<string>)[0];
              if (k && k !== space.provider?.capabilityId) {
                void choose(space.need, k);
              }
            }}
          >
            {choices.map((c) => (
              <SelectItem key={c.capabilityId}>
                {c.name ?? resolveObjectNoun("capability")}
              </SelectItem>
            ))}
          </Select>
        ) : words.state === "filled" ? (
          <span className="type-caption text-foreground/85">
            {words.provider}
          </span>
        ) : words.state === "empty" ? (
          folded ? null : (
            <StatusPill kind="unknown" label={t("needs.empty")} />
          )
        ) : (
          <StatusPill kind="unknown" label={t("needs.unknown")} />
        )}
      </div>
    );
  };

  return (
    <SectionCard
      title={resolveObjectNounPlural("need")}
      count={read.needs.length}
    >
      <div className="flex flex-col gap-2">
        {open.length > 0 && (
          <CappedRows
            rows={open}
            row={(need) => row(need)}
            t={t}
            label="open"
          />
        )}
        {unfilled.length > 0 && (
          <div className="flex flex-col gap-1" data-needs-unfilled="">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                size="sm"
                variant="light"
                radius="md"
                aria-expanded={unfilledOpen}
                onPress={() => setUnfilledOpen((v) => !v)}
                startContent={
                  <ChevronRight
                    aria-hidden
                    size={14}
                    className={unfilledOpen ? "rotate-90" : undefined}
                  />
                }
                className="-ml-2 type-caption text-foreground/85"
              >
                {t("needs.unfilled", { n: unfilled.length })}
              </Button>
              <OpensMarketplace
                request={() => ({
                  filter: { kind: "capability" },
                  invalidate: [getQueryKey(trpc.needs.forWorkspace)],
                })}
              >
                <Link
                  href={navHref("marketplace")}
                  className="type-caption font-medium text-foreground underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground"
                >
                  {t("needs.findOne")}
                </Link>
              </OpensMarketplace>
            </div>
            {unfilledOpen && (
              <CappedRows
                rows={unfilled}
                row={(need) => row(need, true)}
                t={t}
                label="unfilled"
              />
            )}
          </div>
        )}
        {hasNeedEntry && workspaceId && coverage.isError && (
          <ResourceRowError
            compact
            message={t("needs.coverageFailed")}
            onRetry={() => void coverage.refetch()}
          />
        )}
        <p className="type-meta text-foreground/65">{t("needs.shared")}</p>
      </div>
    </SectionCard>
  );
}

/**
 * The needs as the section draws them: `unfilled`, the ones nothing
 * installed can fill (no provider, nothing to choose), folded into one line;
 * `open`, every other (a choice to make, a provider named, a need that could
 * not be checked). Before the space's answer is in, nothing folds.
 */
export function splitNeeds(
  needs: readonly ProcessNeed[],
  coverage: Parameters<typeof needCoverageFor>[1],
  settled: boolean
): { open: ProcessNeed[]; unfilled: ProcessNeed[] } {
  const open: ProcessNeed[] = [];
  const unfilled: ProcessNeed[] = [];
  for (const need of needs) {
    const row = needCoverageFor(need, coverage);
    const noChoice = !row || providerChoices(row).length === 0;
    if (settled && need.state === "empty" && noChoice) unfilled.push(need);
    else open.push(need);
  }
  return { open, unfilled };
}

/** Rows capped at `NEEDS_PREVIEW`, with "Show all N" / "Show fewer". */
function CappedRows({
  rows,
  row,
  t,
  label,
}: {
  rows: readonly ProcessNeed[];
  row: (need: ProcessNeed) => ReactNode;
  t: T;
  label: string;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, NEEDS_PREVIEW);
  return (
    <div className="flex flex-col gap-1" data-needs-rows={label}>
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        {shown.map((need) => row(need))}
      </div>
      {rows.length > NEEDS_PREVIEW && (
        <div>
          <Button
            size="sm"
            variant="light"
            radius="md"
            className="-ml-2"
            onPress={() => setAll((v) => !v)}
          >
            {all
              ? t("needs.showFewer")
              : t("needs.showAll", { n: rows.length })}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The roles whose automation IS one of the process's starts (its "when"). */
const START_ROLES = new Set(["activator", "link", "starter"]);

/**
 * One automation of the process: a door to its page, its on/off state. A
 * start (an activator, a link, a hand-written starter) reads as its sentence
 * ("Every Monday at 9:00"), said by the same words as the automation's own
 * page (`ruleWhenWords`); any other automation keeps its name.
 */
function AutomationRow({
  automation,
}: {
  automation: ProcessRead["when"]["automations"][number];
}) {
  const pill = machinePill("automation", automation.status);
  const label = START_ROLES.has(automation.role)
    ? ruleWhenWords(automation.triggerType, automation.triggerConfig ?? null)
        .text
    : automation.name;
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 px-3 py-2">
      <Link
        href={`${navHref("automations")}/${encodeURIComponent(automation.id)}`}
        className="flex min-w-0 items-center gap-2 type-caption text-foreground hover:underline"
      >
        <Zap className="h-4 w-4 shrink-0 text-foreground/40" aria-hidden />
        <span className="truncate">{label}</span>
      </Link>
      {pill && <StatusPill kind={pill.kind} label={pill.label} />}
    </div>
  );
}
