"use client";

/**
 * Pod health's Machine section (pod health W3, plan Q1, brief D3): the pod's
 * machine against its alert thresholds, as pod admin's own section of the
 * page (its host actions are writes, which a frame cannot make). Every state
 * it answers (loading, failed with Retry, unreadable, ready) from props only,
 * so a render test pins each one. The data and the mutations live in
 * `../page.tsx`.
 *
 * Progressive disclosure: the mark and the state sentence first; behind
 * "Readings and what frees room", the readings (worst first), the actions
 * that help the CURRENT alerts only (none when all is well) and the
 * thresholds behind "Change thresholds". Its buttons are never filled: the
 * page's one filled button is the header's.
 */

import { Button, Input, Select, SelectItem } from "@heroui/react";
import {
  Activity,
  ArrowLeftRight,
  Cpu,
  Database,
  Gauge,
  HardDrive,
  HardDriveDownload,
  MemoryStick,
  RadioTower,
  Timer,
  Archive,
  type LucideIcon,
} from "lucide-react";
import { formatBytes } from "@synap-core/types/value-format";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { navHref } from "../../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { ConfirmModal } from "../../components/confirm-modal";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill } from "../../components/status-pill";
import { HEALTH_CATALOGS } from "./copy";
import {
  actionResultLine,
  actionsFor,
  checkThresholdDraft,
  draftFrom,
  markLabel,
  markTone,
  metricName,
  readingRows,
  serviceName,
  stateSentence,
  THRESHOLD_METRICS,
  type ActionCard,
  type HostAction,
  type PodHealthView,
  type ThresholdDraft,
  type ThresholdProblem,
  type ThresholdMetric,
  type Thresholds,
} from "./health-model";
import type { MachineState } from "./health-page-model";

const READING_ICONS: Record<string, LucideIcon> = {
  readings: RadioTower,
  memory: MemoryStick,
  swap: ArrowLeftRight,
  memoryPressure: Gauge,
  disk: HardDrive,
  postgresConnections: Database,
  cpuPressure: Cpu,
  ioPressure: HardDriveDownload,
  load: Activity,
  databaseSize: Database,
  eventLoop: Timer,
  backup: Archive,
};

export interface HealthHandlers {
  onHostAction: (action: HostAction, service?: string) => void;
  /** The action whose request is being sent right now, if any. */
  sendingAction: HostAction | null;
  onSaveThresholds: (patch: Thresholds) => void;
  savingThresholds: boolean;
  /**
   * The pod reported "its host stopped reporting" to its operator and the
   * Control Plane filed it (`operatorNotices`, GET /api/pod-updates): only
   * then does the readings card say "Your operator has been told".
   */
  hostNotReportingTold?: boolean;
}

export function MachineSection({
  state,
  handlers,
  now = Date.now(),
}: {
  state: MachineState;
  handlers: HealthHandlers;
  now?: number;
}) {
  const t = useT(HEALTH_CATALOGS);
  let body: ReactNode;
  if (state.kind === "loading") {
    body = (
      <div aria-busy="true">
        <ResourceRowSkeleton count={2} />
      </div>
    );
  } else if (state.kind !== "ready") {
    // A failed read is an error with Retry, never an empty healthy section.
    body = (
      <ResourceRowError
        message={
          state.kind === "failed" ? t("read.failed") : t("read.unreadable")
        }
        onRetry={state.onRetry}
      />
    );
  } else {
    body = <MachineReady view={state.view} handlers={handlers} now={now} />;
  }
  return (
    <SectionCard title={t("machine.title")}>
      <div data-testid="health-machine">{body}</div>
    </SectionCard>
  );
}

function MachineReady({
  view,
  handlers,
  now,
}: {
  view: PodHealthView;
  handlers: HealthHandlers;
  now: number;
}) {
  const t = useT(HEALTH_CATALOGS);
  const locale = useConsoleLocale();
  const { sentence, more } = stateSentence(t, view, locale, now);
  const tone = markTone(view.level);
  const [open, setOpen] = useState(false);

  return (
    <div className="flex flex-col gap-3">
      <div
        aria-live="polite"
        className="flex flex-wrap items-center gap-3"
        data-testid="health-state"
      >
        {tone && (
          <StatusPill kind={tone} label={markLabel(t, view.level) ?? ""} />
        )}
        <p className="text-[15px] font-medium text-foreground">{sentence}</p>
        {more && <p className="text-[13px] text-foreground/65">{more}</p>}
      </div>
      <div>
        <Button
          size="sm"
          radius="md"
          variant="light"
          aria-expanded={open}
          onPress={() => setOpen((v) => !v)}
        >
          {open ? t("machine.details.hide") : t("machine.details.show")}
        </Button>
      </div>
      {open && <MachineDetails view={view} handlers={handlers} now={now} />}
    </div>
  );
}

/** Behind the disclosure: readings, what frees room, the thresholds. */
export function MachineDetails({
  view,
  handlers,
  now,
}: {
  view: PodHealthView;
  handlers: HealthHandlers;
  now: number;
}) {
  const t = useT(HEALTH_CATALOGS);
  const locale = useConsoleLocale();
  const rows = readingRows(t, view, locale, now);
  const cards = actionsFor(view);
  const [showThresholds, setShowThresholds] = useState(false);
  const router = useRouter();

  return (
    <div className="flex flex-col gap-4" data-testid="health-machine-details">
      <SectionCard
        variant="flat"
        title={t("section.readings")}
        hint={t("section.readings.hint")}
      >
        <div className="flex flex-col divide-y divide-foreground/[0.05]">
          {rows.map((row) => {
            const reading = view.readings.find((r) => r.key === row.key);
            const Icon = READING_ICONS[reading?.kind ?? ""] ?? Gauge;
            const judged = reading?.alerting === true || row.key === "backup";
            return (
              <ResourceRow
                key={row.key}
                Icon={Icon}
                primary={row.name}
                secondary={
                  row.value && row.detail
                    ? t("row.valueDetail", {
                        value: row.value,
                        detail: row.detail,
                      })
                    : (row.value ?? row.detail ?? undefined)
                }
                status={
                  row.tone && row.markLabel && judged
                    ? { kind: row.tone, label: row.markLabel }
                    : undefined
                }
                // The backup and disk readings are doors to the pages that
                // own them (a disk's forecast lives on Storage).
                onSelect={
                  row.key === "backup"
                    ? () => router.push(navHref("backups"))
                    : reading?.kind === "disk"
                      ? () => router.push(navHref("storage"))
                      : undefined
                }
              />
            );
          })}
        </div>
      </SectionCard>

      {cards.length > 0 && (
        <SectionCard
          variant="flat"
          title={t("section.actions")}
          hint={t("section.actions.hint")}
        >
          <div className="flex flex-col gap-4">
            {cards.map((card) => (
              <ActionCardView
                key={card.kind === "host" ? card.action : card.kind}
                card={card}
                view={view}
                handlers={handlers}
                now={now}
              />
            ))}
          </div>
        </SectionCard>
      )}

      <div>
        <Button
          size="sm"
          radius="md"
          variant="flat"
          aria-expanded={showThresholds}
          onPress={() => setShowThresholds((v) => !v)}
        >
          {showThresholds ? t("thresholds.hide") : t("thresholds.show")}
        </Button>
      </div>
      {showThresholds && (
        <ThresholdsForm
          thresholds={view.thresholds}
          saving={handlers.savingThresholds}
          onSave={handlers.onSaveThresholds}
        />
      )}
    </div>
  );
}

/** One action the host offers, with its last answer (Health and Storage). */
export function ActionCardView({
  card,
  view,
  handlers,
  now,
}: {
  card: ActionCard;
  view: PodHealthView;
  handlers: Pick<
    HealthHandlers,
    "onHostAction" | "sendingAction" | "hostNotReportingTold"
  >;
  now: number;
}) {
  const t = useT(HEALTH_CATALOGS);
  const locale = useConsoleLocale();
  const waiting = view.actions.pending !== null;

  if (card.kind === "pause") {
    return (
      <ActionBlock
        title={t("action.pause.title")}
        body={t("action.pause.body")}
      >
        <div className="flex flex-wrap gap-2">
          <Button
            as={Link}
            href={navHref("automations")}
            size="sm"
            radius="md"
            variant="flat"
          >
            {t("action.pause.rules")}
          </Button>
          <Button
            as={Link}
            href={navHref("agents")}
            size="sm"
            radius="md"
            variant="flat"
          >
            {t("action.pause.agents")}
          </Button>
        </div>
      </ActionBlock>
    );
  }

  if (card.kind === "readings") {
    return (
      // Never a command to type on the server (founder, 21 Dec 2026).
      <ActionBlock
        title={t("action.readings.title")}
        body={t(
          handlers.hostNotReportingTold
            ? "action.readings.told"
            : "action.readings.untold"
        )}
      >
        {null}
      </ActionBlock>
    );
  }

  if (card.kind === "restart") {
    return (
      <RestartBlock
        services={card.services}
        view={view}
        handlers={handlers}
        now={now}
      />
    );
  }

  const freed =
    card.freesBytes !== null && card.freesBytes > 0
      ? formatBytes(card.freesBytes, { locale })
      : null;
  const isCache = card.action === "prune-build-cache";
  const body = isCache
    ? freed
      ? t("action.buildCache.body", { bytes: freed })
      : t("action.buildCache.bodyUnknown")
    : freed
      ? t("action.images.body", { bytes: freed })
      : t("action.images.bodyUnknown");
  const result = actionResultLine(t, card.action, view, locale, now);
  return (
    <ActionBlock
      title={isCache ? t("action.buildCache.title") : t("action.images.title")}
      body={body}
      result={result}
    >
      <Button
        size="sm"
        radius="md"
        variant="flat"
        isLoading={handlers.sendingAction === card.action}
        isDisabled={waiting || handlers.sendingAction !== null}
        onPress={() => handlers.onHostAction(card.action)}
      >
        {isCache ? t("action.buildCache.run") : t("action.images.run")}
      </Button>
    </ActionBlock>
  );
}

function RestartBlock({
  services,
  view,
  handlers,
  now,
}: {
  services: string[];
  view: PodHealthView;
  handlers: Pick<HealthHandlers, "onHostAction" | "sendingAction">;
  now: number;
}) {
  const t = useT(HEALTH_CATALOGS);
  const locale = useConsoleLocale();
  const [service, setService] = useState(services[0] ?? "");
  const [confirming, setConfirming] = useState(false);
  const name = serviceName(t, service);
  const waiting = view.actions.pending !== null;
  const result = actionResultLine(t, "restart-service", view, locale, now);
  return (
    <ActionBlock
      title={t("action.restart.title")}
      body={t("action.restart.body")}
      result={result}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Select
          size="sm"
          radius="md"
          variant="bordered"
          className="max-w-[220px]"
          aria-label={t("action.restart.select")}
          selectedKeys={service ? [service] : []}
          onSelectionChange={(keys) => {
            const k = Array.from(keys as Set<string>)[0];
            if (k) setService(k);
          }}
        >
          {services.map((s) => (
            <SelectItem key={s}>{serviceName(t, s)}</SelectItem>
          ))}
        </Select>
        <Button
          size="sm"
          radius="md"
          variant="flat"
          isDisabled={!service || waiting || handlers.sendingAction !== null}
          isLoading={handlers.sendingAction === "restart-service"}
          onPress={() => setConfirming(true)}
        >
          {t("action.restart.run")}
        </Button>
      </div>
      <ConfirmModal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          handlers.onHostAction("restart-service", service);
        }}
        title={t("confirm.restart.title", { service: name })}
        consequence={t("confirm.restart.body", { service: name })}
        confirmLabel={t("confirm.restart.confirm", { service: name })}
        confirmColor="warning"
      />
    </ActionBlock>
  );
}

function ActionBlock({
  title,
  body,
  result,
  children,
}: {
  title: string;
  body: string;
  result?: {
    text: string;
    tone: Parameters<typeof StatusPill>[0]["kind"];
  } | null;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h4 className="text-[13px] font-medium text-foreground">{title}</h4>
        <p className="text-[12.5px] text-foreground/65">{body}</p>
      </div>
      {result && (
        <div>
          <StatusPill kind={result.tone} label={result.text} />
        </div>
      )}
      {children}
    </div>
  );
}

function ThresholdsForm({
  thresholds,
  saving,
  onSave,
}: {
  thresholds: Thresholds;
  saving: boolean;
  onSave: (patch: Thresholds) => void;
}) {
  const t = useT(HEALTH_CATALOGS);
  const [draft, setDraft] = useState<ThresholdDraft>(() =>
    draftFrom(thresholds)
  );
  const [problems, setProblems] = useState<
    Partial<Record<ThresholdMetric, ThresholdProblem>>
  >({});
  const set = (m: ThresholdMetric, field: "warn" | "critical", value: string) =>
    setDraft((d) => ({ ...d, [m]: { ...d[m], [field]: value } }));

  return (
    <SectionCard
      variant="flat"
      title={t("section.thresholds")}
      hint={t("thresholds.hint")}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const checked = checkThresholdDraft(draft);
          if (!checked.ok) {
            setProblems(checked.problems);
            return;
          }
          setProblems({});
          onSave(checked.patch);
        }}
      >
        {THRESHOLD_METRICS.map((m) => {
          const problem = problems[m];
          return (
            <fieldset key={m} className="flex flex-col gap-1">
              <legend className="text-[13px] font-medium text-foreground">
                {metricName(t, m)}
              </legend>
              <div className="flex flex-wrap gap-3">
                <Input
                  size="sm"
                  radius="md"
                  type="number"
                  min={1}
                  max={100}
                  label={t("thresholds.warn")}
                  className="max-w-[140px]"
                  value={draft[m].warn}
                  onValueChange={(v) => set(m, "warn", v)}
                  isInvalid={!!problem}
                  endContent={t("unit.percent")}
                />
                <Input
                  size="sm"
                  radius="md"
                  type="number"
                  min={1}
                  max={100}
                  label={t("thresholds.critical")}
                  className="max-w-[140px]"
                  value={draft[m].critical}
                  onValueChange={(v) => set(m, "critical", v)}
                  isInvalid={!!problem}
                  endContent={t("unit.percent")}
                />
              </div>
              {problem && (
                <p role="alert" className="text-[12px] text-status-down">
                  {t(`problem.${problem}`)}
                </p>
              )}
              {m === "disk" && (
                <p className="text-[12px] text-foreground/65">
                  {t("thresholds.diskNote")}
                </p>
              )}
            </fieldset>
          );
        })}
        <div>
          <Button
            type="submit"
            size="sm"
            radius="md"
            variant="flat"
            color="primary"
            isLoading={saving}
          >
            {t("thresholds.save")}
          </Button>
        </div>
      </form>
    </SectionCard>
  );
}
