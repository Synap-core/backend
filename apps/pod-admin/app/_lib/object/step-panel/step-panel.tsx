"use client";

/**
 * The step panel (founder, 9 Dec 2026: "when I click on a step on the map,
 * it don't open a sidebar"; approved mockup, pod document 40d68144 section
 * `step-panel-mockups`): on a process or automation page of the console, the
 * step the person selected on the flow, in full, in ONE panel on the right
 * (~360 px; a bottom sheet under 1024 px). READ-ONLY: it holds no act.
 *
 * An automation's step says what it DOES (founder, 14 Dec 2026: "the sidebar
 * opening don't render any data"): every field its flow node holds, labelled
 * through the vocabulary, a secret named and never drawn, a long value cut
 * with "Show all" in place (`automationStepFacts`).
 *
 * The flow is the bundle's cell; it only says WHICH step
 * (`frame-selection.ts`, `MapSelection` `step`). Everything drawn here comes
 * from the page's own read (`step-panel-model.ts`). Close, Esc, or an open
 * from the flow (a step that runs another process) clears the selection, so
 * the page never holds this panel and an object opened beside it at once.
 *
 * A page whose bundle does not know the `step` selection never selects: the
 * page reads exactly as it did before it had a panel.
 */

import { Button } from "@heroui/react";
import { X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { MapSelection } from "@synap-core/types/cell-bridge";
import type { ProcessRead } from "@synap-core/types/processes";
import {
  resolveObjectNoun,
  resolveStepFieldLabel,
} from "@synap-core/types/vocabulary";

import { navHref } from "../../../../lib/console-nav";

import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  runnerLabel,
  stepGateLabel,
} from "../../../(admin)/processes/_lib/process-page";
import { useBeside } from "../../beside/beside-host";
import { BESIDE_PARAM } from "../../beside/beside-model";
import { useRemainingHeight } from "../content/fill-height";
import {
  FrameSelectionProvider,
  type FrameSelectionDoor,
} from "../content/frame-selection";
import type { ObjectFrame } from "../views/object-frame";
import { CATALOGS } from "./copy";
import {
  automationStepDetail,
  processStepDetail,
  stepClosesBeside,
  stepMakesOf,
  type AutomationStepDetail,
  type ProcessStepDetail,
  type StepFactValue,
  type StepMakes,
} from "./step-panel-model";

/**
 * The page's selected step and the door its flow frame reports through
 * (`FrameSelectionProvider`). Esc clears it (a key pressed inside the flow's
 * frame stays the frame's: the panel's Close is the door there).
 */
export function useStepSelection(): {
  selection: MapSelection | null;
  door: FrameSelectionDoor;
  close: () => void;
} {
  const [selection, setSelection] = useState<MapSelection | null>(null);
  const close = useCallback(() => setSelection(null), []);
  // One side per screen: a step selected while an object is open beside the
  // page takes its place (the open of an object clears the step, `opens`).
  const closeBeside = useBeside()?.close;
  // The other way round, whoever opens it (a row of the page, the sidebar):
  // an object open beside the page drops the step. Keyed on the address
  // alone, so the step that just closed the beside panel is kept.
  const besideOpen = useSearchParams()?.has(BESIDE_PARAM) ?? false;
  useEffect(() => {
    if (besideOpen) setSelection(null);
  }, [besideOpen]);
  const door = useMemo<FrameSelectionDoor>(
    () => ({
      select: (next) => {
        if (stepClosesBeside(next, window.location.search)) closeBeside?.();
        setSelection(next);
      },
      opens: "pass",
    }),
    [closeBeside]
  );
  useEffect(() => {
    if (!selection) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, close]);
  return { selection, door, close };
}

/**
 * The page beside its step panel. The page keeps its place in the tree
 * whether a step is selected or not, so its flow frame is never mounted
 * again by a selection. `panel` null: the page alone, as before.
 */
export function StepPanelShell({
  panel,
  children,
}: {
  panel: ReactNode | null;
  children: ReactNode;
}) {
  const t = useT(CATALOGS);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const height = useRemainingHeight(rootRef);
  // Closing the panel hands the keyboard back to the flow it was opened
  // from (the page's frame), not to the top of the document.
  const open = panel !== null;
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) {
      rootRef.current?.querySelector<HTMLElement>("iframe")?.focus();
    }
    wasOpen.current = open;
  }, [open]);
  return (
    <div
      ref={rootRef}
      className="flex min-h-full flex-col lg:flex-row lg:items-start"
      data-step-panel-page=""
    >
      <div className="min-w-0 flex-1 max-lg:w-full">{children}</div>
      {panel ? (
        <aside
          aria-label={t("panel.label")}
          data-step-panel=""
          className="sticky z-10 flex shrink-0 flex-col gap-6 overflow-y-auto border-foreground/10 max-lg:bottom-0 max-lg:max-h-[62dvh] max-lg:rounded-t-2xl max-lg:border-t max-lg:bg-content1 max-lg:px-4 max-lg:pb-8 max-lg:pt-2 lg:top-0 lg:h-[var(--step-panel-height)] lg:w-[360px] lg:border-l lg:px-5 lg:pb-10 lg:pt-5"
          style={
            {
              "--step-panel-height": height ? `${height}px` : "100dvh",
            } as CSSProperties
          }
        >
          <span
            className="mx-auto block h-1 w-9 shrink-0 rounded-full bg-foreground/25 lg:hidden"
            aria-hidden
          />
          {panel}
        </aside>
      ) : null}
    </div>
  );
}

/**
 * The page's frame with the step panel beside what it draws: the object is
 * drawn as the frame draws it, under the selection door its flow reports
 * through, and `panel` (null: no step selected) sits on its right.
 */
export function stepPanelFrame(
  frame: ObjectFrame,
  door: FrameSelectionDoor,
  panel: ReactNode | null
): ObjectFrame {
  return {
    ...frame,
    object: (props) => (
      <FrameSelectionProvider value={door}>
        <StepPanelShell panel={panel}>{frame.object(props)}</StepPanelShell>
      </FrameSelectionProvider>
    ),
  };
}

function Head({
  title,
  meta,
  onClose,
}: {
  title: string;
  meta: ReactNode;
  onClose: () => void;
}) {
  const t = useT(CATALOGS);
  return (
    <header className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h1 className="break-words font-heading text-[20px] font-medium tracking-tight text-foreground">
          {title}
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-foreground/65">
          {meta}
        </div>
      </div>
      <Button
        isIconOnly
        size="sm"
        variant="light"
        radius="md"
        aria-label={t("panel.close")}
        onPress={onClose}
      >
        <X className="h-4 w-4" aria-hidden />
      </Button>
    </header>
  );
}

function Field({ field, children }: { field: string; children: ReactNode }) {
  const locale = useConsoleLocale();
  return (
    <div data-step-field={field}>
      <dt className="text-[12px] font-medium text-foreground/65">
        {resolveStepFieldLabel(field, { locale })}
      </dt>
      <dd className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px] text-foreground/85">
        {children}
      </dd>
    </div>
  );
}

function Chip({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return (
    <span
      className={[
        "inline-flex min-h-6 max-w-full items-center break-all rounded-md bg-foreground/[0.07] px-2 text-[11.5px] text-foreground/85",
        mono ? "font-mono" : "",
      ].join(" ")}
    >
      {children}
    </span>
  );
}

/** A text longer than this is cut, with "Show all" in place. */
const TEXT_CAP = 280;
/** A group of more rows than this is cut the same way. */
const ROWS_CAP = 6;

/** "Show all" / "Show less", in place: what it uncovers stays where it is. */
function ShowAll({ all, onToggle }: { all: boolean; onToggle: () => void }) {
  const t = useT(CATALOGS);
  return (
    <Button
      size="sm"
      variant="light"
      radius="md"
      className="h-6 min-w-0 px-1.5 text-[12px] text-foreground/65"
      aria-expanded={all}
      onPress={onToggle}
    >
      {t(all ? "value.showLess" : "value.showAll")}
    </Button>
  );
}

function LongText({ text, mono }: { text: string; mono: boolean }) {
  const [all, setAll] = useState(false);
  const long = text.length > TEXT_CAP;
  if (mono && !long && !text.includes("\n")) return <Chip mono>{text}</Chip>;
  return (
    <span className="flex min-w-0 max-w-full flex-col items-start gap-1">
      <span
        className={
          mono
            ? "max-w-full whitespace-pre-wrap break-all rounded-md bg-foreground/[0.07] px-2 py-1 font-mono text-[11.5px] text-foreground/85"
            : "whitespace-pre-line leading-relaxed"
        }
      >
        {long && !all ? `${text.slice(0, TEXT_CAP).trimEnd()}…` : text}
      </span>
      {long ? <ShowAll all={all} onToggle={() => setAll((v) => !v)} /> : null}
    </span>
  );
}

function Capped<T>({
  items,
  children,
}: {
  items: T[];
  children: (item: T, index: number) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const long = items.length > ROWS_CAP;
  return (
    <span className="flex w-full min-w-0 flex-col items-start gap-1.5">
      {(long && !all ? items.slice(0, ROWS_CAP) : items).map(children)}
      {long ? <ShowAll all={all} onToggle={() => setAll((v) => !v)} /> : null}
    </span>
  );
}

/** One field's value. A secret is said to be set, never drawn. */
function FactValue({ value }: { value: StepFactValue }) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const hidden = (
    <span className="text-foreground/65">{t("value.hidden")}</span>
  );
  switch (value.kind) {
    case "hidden":
      return hidden;
    case "text":
      return <LongText text={value.text} mono={value.mono} />;
    case "list":
      return (
        <Capped items={value.items}>
          {(item, i) => <span key={i}>{item}</span>}
        </Capped>
      );
    case "rows":
      return (
        <Capped items={value.rows}>
          {(row) => (
            <span
              key={row.key}
              className="flex max-w-full flex-wrap items-baseline gap-1.5"
              data-step-row={row.key}
            >
              <span className="text-foreground/65">{row.label}</span>
              {row.value === null ? hidden : <Chip mono>{row.value}</Chip>}
            </span>
          )}
        </Capped>
      );
    case "door":
      return (
        <Link
          href={`${navHref(value.object === "playbook" ? "processes" : "automations")}/${encodeURIComponent(value.id)}`}
          className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground/70"
        >
          {value.name ?? resolveObjectNoun(value.object, locale)}
        </Link>
      );
  }
}

/** One step of a process, in full. Pure of reads: `makes` is handed in. */
export function ProcessStepPanel({
  detail,
  makes,
  onClose,
}: {
  detail: ProcessStepDetail;
  makes: StepMakes;
  onClose: () => void;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const { step } = detail;
  const gate = stepGateLabel(step);
  const fields = (
    <>
      <Field field="runner">{runnerLabel(step, locale)}</Field>
      {detail.uses.length > 0 && (
        <Field field="tools">
          {detail.uses.map((u) => (
            <Chip key={u.key} mono={u.command}>
              {u.label}
            </Chip>
          ))}
        </Field>
      )}
      {makes.state === "failed" ? (
        <Field field="expectedOutputs">
          <span className="text-foreground/65">{t("makes.failed")}</span>
        </Field>
      ) : makes.state === "ready" && makes.outputs.length > 0 ? (
        <Field field="expectedOutputs">
          <span className="flex flex-col gap-1">
            {makes.outputs.map((o) => (
              <span key={o.key}>
                {o.label}
                {o.kind ? (
                  <span className="text-foreground/65"> · {o.kind}</span>
                ) : null}
              </span>
            ))}
          </span>
        </Field>
      ) : null}
      {detail.movesTo && <Field field="subjectStatus">{detail.movesTo}</Field>}
      {detail.onceApproved && (
        <Field field="onApproved">{detail.onceApproved}</Field>
      )}
    </>
  );
  return (
    <>
      <Head
        title={step.name}
        onClose={onClose}
        meta={
          <>
            <span>
              {t("panel.stepOf", { n: detail.index, m: detail.total })}
            </span>
            {gate ? <span>{gate}</span> : null}
          </>
        }
      />
      {step.goal ? (
        <section className="flex flex-col gap-1.5" data-step-field="goal">
          <h2 className="text-[12px] font-medium text-foreground/65">
            {resolveStepFieldLabel("goal", { locale })}
          </h2>
          <p className="whitespace-pre-line text-[13px] leading-relaxed text-foreground/85">
            {step.goal}
          </p>
        </section>
      ) : null}
      <dl className="flex flex-col gap-3.5">{fields}</dl>
    </>
  );
}

/** One node of an automation's flow, in full. */
export function AutomationStepPanel({
  detail,
  onClose,
}: {
  detail: AutomationStepDetail;
  onClose: () => void;
}) {
  const t = useT(CATALOGS);
  const hasFields =
    detail.looksAt !== null ||
    detail.branches.length > 0 ||
    detail.facts.length > 0;
  return (
    <>
      <Head
        title={detail.title}
        onClose={onClose}
        meta={
          <>
            {detail.kind !== detail.title ? <span>{detail.kind}</span> : null}
            {detail.index !== null ? (
              <span>
                {t("panel.stepOf", { n: detail.index, m: detail.total })}
              </span>
            ) : null}
          </>
        }
      />
      {hasFields ? (
        <dl className="flex flex-col gap-3.5">
          {detail.looksAt !== null && (
            <Field field="expression">
              <Chip mono>{detail.looksAt}</Chip>
            </Field>
          )}
          {detail.branches.length > 0 && (
            <Field field="cases">
              <span className="flex flex-col items-start gap-2">
                {detail.branches.map((b) => (
                  <span
                    key={b.value}
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    <Chip mono>{b.value}</Chip>
                    {b.label !== b.value ? <span>{b.label}</span> : null}
                  </span>
                ))}
              </span>
            </Field>
          )}
          {detail.facts.map((fact) => (
            <Field key={fact.field} field={fact.field}>
              <FactValue value={fact.value} />
            </Field>
          ))}
        </dl>
      ) : null}
    </>
  );
}

/**
 * A process page's panel: the selected step from the page's read, and what
 * it makes from `playbooks.get`, read only while a step is selected. Null
 * when the selection names no step of this process.
 */
export function useProcessStepPanel(
  playbookId: string,
  read: Pick<ProcessRead, "steps" | "moves"> | undefined,
  selection: MapSelection | null,
  onClose: () => void
): ReactNode | null {
  const detail = read ? processStepDetail(read, selection) : null;
  const playbook = trpc.playbooks.get.useQuery(
    { id: playbookId },
    { enabled: detail !== null, staleTime: 30_000, retry: false }
  );
  if (!detail) return null;
  return (
    <ProcessStepPanel
      key={detail.step.key}
      detail={detail}
      makes={stepMakesOf(playbook, detail.step.key)}
      onClose={onClose}
    />
  );
}

/** An automation page's panel, from the `flowDefinition` the page read. */
export function automationStepPanel(
  flowDefinition: unknown,
  selection: MapSelection | null,
  onClose: () => void
): ReactNode | null {
  const detail = automationStepDetail(flowDefinition, selection);
  if (!detail) return null;
  return (
    <AutomationStepPanel key={detail.id} detail={detail} onClose={onClose} />
  );
}
