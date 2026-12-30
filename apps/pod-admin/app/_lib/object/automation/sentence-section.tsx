"use client";

/**
 * The automation as a sentence, edited in place: the left of its Overview.
 *
 * At rest every clause is a line, and a line the person may change is itself
 * the door to change it. One edit is open at a time; it folds back to its
 * line on Save or Cancel. Saving goes through the governed door
 * (`automations.update`): a person's change applies at once and says what
 * changed; an agent's key gets "proposed", said as sent for review.
 *
 * An automation that covers all spaces has one more line, "Save to": the one
 * space it saves in when what starts it belongs to none.
 *
 * The Then is the whole graph as a read-only outline; only the steps of one
 * straight line are changed in place. What the outline cannot show is never
 * hidden: ONE line says so, with a door to the Map tab (`?tab=map`).
 */

import {
  addToast,
  Button,
  Input,
  Select,
  SelectItem,
  Textarea,
} from "@heroui/react";
import { readAutomationSaveSpace } from "@synap-core/types/automations";
import type { TFunction } from "@synap-core/types/i18n";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { GitBranch, Pencil } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { ErrorNote } from "../../copy-button";
import { objectPage } from "../content/markdown-model";
import { OBJECT_TAB_PARAM } from "../object-page";
import { CATALOGS } from "./copy";
import {
  SCHEDULE_FREQUENCIES,
  readAutomationSentence,
  saveSpaceSave,
  scheduleIsValid,
  scheduleSave,
  scheduleWords,
  stepsSave,
  withField,
  withoutStep,
  type AutomationSentenceSource,
  type OutlineLine,
  type ProcessNames,
  type ScheduleChoice,
  type SentencePartial,
  type SentenceSave,
  type StepProcess,
  type ThenLine,
} from "./sentence-model";
import { readableError } from "../../../../lib/format";

/** The tab key of the full map, the door the partial line opens. */
export const MAP_TAB = "map";

type Open =
  { kind: "when" } | { kind: "step"; nodeId: string } | { kind: "save" } | null;

export function SentenceSection({
  id,
  automation,
  editable,
  processNames,
  startOf = null,
}: {
  id: string;
  automation: AutomationSentenceSource;
  /** The console's own page: the person may change it in place. */
  editable: boolean;
  /** The names of the processes its steps start (one read for the page). */
  processNames: ProcessNames;
  /**
   * The process whose activator compiled this start: the sentence is read-only
   * (its WHEN is written on the process) and says where to change it.
   */
  startOf?: { id: string; name: string } | null;
}) {
  const t = useT(CATALOGS);
  const startHref = startOf ? objectPage("playbook", startOf.id) : null;
  const canEdit = editable && !startOf;
  const sentence = useMemo(
    () => readAutomationSentence(automation, processNames),
    [automation, processNames]
  );
  const [open, setOpen] = useState<Open>(null);
  const timezone =
    typeof automation.triggerConfig?.timezone === "string"
      ? automation.triggerConfig.timezone
      : null;

  return (
    <section
      aria-labelledby="automation-sentence"
      className="flex flex-col gap-3"
    >
      <h2
        id="automation-sentence"
        className="type-caption font-semibold text-foreground/80"
      >
        {t("sentence.label")}
      </h2>
      {startOf && (
        <p
          data-compiled-start=""
          className="flex flex-wrap items-baseline gap-x-2 type-caption text-foreground/75"
        >
          <span>{t("sentence.startOf", { process: startOf.name })}</span>
          {startHref && (
            <Link
              href={startHref}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              {t("sentence.startOfDoor", { process: startOf.name })}
            </Link>
          )}
        </p>
      )}
      <div className="flex flex-col divide-y divide-foreground/[0.06] rounded-medium ring-1 ring-inset ring-foreground/[0.08]">
        <Clause word={t("sentence.when")}>
          {open?.kind === "when" && sentence.when.schedule ? (
            <ScheduleEdit
              id={id}
              automation={automation}
              initial={sentence.when.schedule}
              timezone={timezone}
              onDone={() => setOpen(null)}
            />
          ) : (
            <Line
              words={sentence.when.words}
              onChange={
                canEdit && sentence.when.schedule && open === null
                  ? () => setOpen({ kind: "when" })
                  : undefined
              }
            />
          )}
        </Clause>
        {sentence.onlyIf.length > 0 && (
          <Clause word={t("sentence.if")}>
            <p className="type-caption text-foreground/85">
              {sentence.onlyIf.join(" · ")}
            </p>
          </Clause>
        )}
        <Clause word={t("sentence.then")}>
          <div className="flex flex-col gap-1.5">
            {sentence.outline.length === 0 && !sentence.partial && (
              <p className="type-caption text-foreground/65">
                {t("sentence.thenNone")}
              </p>
            )}
            <ul role="list" className="flex flex-col gap-1.5">
              {sentence.outline.map((line, index) => {
                const edit = line.kind === "step" ? line.edit : null;
                return (
                  <li
                    key={`${line.kind}:${"nodeId" in line ? line.nodeId : ""}:${index}`}
                    style={{ marginInlineStart: `${line.depth * 1.25}rem` }}
                    className={
                      line.depth > 0
                        ? "border-l border-foreground/[0.1] pl-3"
                        : undefined
                    }
                  >
                    {edit &&
                    open?.kind === "step" &&
                    open.nodeId === edit.nodeId ? (
                      <StepEdit
                        id={id}
                        automation={automation}
                        line={edit}
                        canRemove={
                          sentence.canRemoveSteps && sentence.then.length > 1
                        }
                        actions={sentence.actions}
                        onDone={() => setOpen(null)}
                      />
                    ) : (
                      <OutlineRow
                        line={line}
                        onChange={
                          edit &&
                          canEdit &&
                          open === null &&
                          stepIsEditable(edit, sentence)
                            ? () =>
                                setOpen({ kind: "step", nodeId: edit.nodeId })
                            : undefined
                        }
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            {sentence.partial && <PartialLine partial={sentence.partial} />}
          </div>
        </Clause>
        {automation.workspaceId === null && (
          <SaveSpaceClause
            id={id}
            automation={automation}
            editing={open?.kind === "save"}
            onEdit={
              canEdit && open === null
                ? () => setOpen({ kind: "save" })
                : undefined
            }
            onDone={() => setOpen(null)}
          />
        )}
      </div>
    </section>
  );
}

function stepIsEditable(
  line: ThenLine,
  sentence: { canRemoveSteps: boolean; then: ThenLine[] }
): boolean {
  return (
    line.fields.length > 0 ||
    (sentence.canRemoveSteps && sentence.then.length > 1)
  );
}

function Clause({
  word,
  stacked = false,
  children,
}: {
  word: string;
  /** A word too long for the column sits above its clause. */
  stacked?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex flex-col gap-1.5 px-4 py-3${stacked ? "" : " sm:flex-row sm:gap-4"}`}
    >
      <span
        className={`${stacked ? "" : "w-12 "}shrink-0 pt-0.5 type-meta font-semibold uppercase tracking-wide text-foreground/65`}
      >
        {word}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** One line of the Then outline. */
function OutlineRow({
  line,
  onChange,
}: {
  line: OutlineLine;
  onChange?: () => void;
}) {
  const t = useT(CATALOGS);
  const branch = "type-caption text-foreground/70";
  switch (line.kind) {
    case "if":
      return (
        <Branch
          keyword={t("outline.if")}
          label={line.label ?? t("outline.conditionUnnamed")}
        />
      );
    case "otherwise":
      return <Branch keyword={t("outline.otherwise")} />;
    case "switch":
      return (
        <p className={branch}>{line.label ?? t("outline.switchUnnamed")}</p>
      );
    case "case":
      return <Branch keyword={t("outline.case")} label={line.label} />;
    case "nothing":
      return (
        <p className="type-caption text-foreground/65">
          {t("outline.nothing")}
        </p>
      );
    case "again":
      return (
        <p className="type-caption text-foreground/65">
          {t("outline.again", { step: line.words })}
        </p>
      );
    case "step": {
      const words = stepWords(line.words, line.process, t);
      return (
        <Line
          words={words}
          content={processDoor(words, line.process)}
          onChange={onChange}
        />
      );
    }
  }
}

type Translate = TFunction<typeof CATALOGS.en>;

/**
 * A branch line: its keyword (If, Otherwise, When) small and muted like the
 * clause words, then the author's label exactly as written (a name such as
 * Bordeaux or GitHub keeps its capitals): never re-cased into a sentence.
 */
function Branch({ keyword, label }: { keyword: string; label?: string }) {
  return (
    <p className="flex items-baseline gap-1.5 type-caption text-foreground/75">
      <span
        data-outline-keyword=""
        className="shrink-0 type-label font-semibold uppercase tracking-wide text-foreground/65"
      >
        {keyword}
      </span>
      {label !== undefined && (
        <>
          {" "}
          <span className="min-w-0">{label}</span>
        </>
      )}
    </p>
  );
}

/** A step's words: a process it starts but cannot name says why. */
function stepWords(
  words: string,
  process: StepProcess | null,
  t: Translate
): string {
  if (!process || process.state === "named") return words;
  return t(
    process.state === "gone"
      ? "step.processGone"
      : process.state === "unread"
        ? "step.processUnread"
        : "step.processLoading",
    { verb: words }
  );
}

/** The words with the process's name as the door to its page, or null. */
function processDoor(
  words: string,
  process: StepProcess | null
): ReactNode | null {
  if (process?.state !== "named" || !process.name || !process.id) return null;
  const href = objectPage("playbook", process.id);
  const quoted = `“${process.name}”`;
  const at = words.lastIndexOf(quoted);
  if (!href || at < 0) return null;
  return (
    <>
      {words.slice(0, at)}“
      <Link
        href={href}
        className="font-medium text-primary underline-offset-4 hover:underline"
      >
        {process.name}
      </Link>
      ”{words.slice(at + quoted.length)}
    </>
  );
}

/** A clause's words; the door to change it when the person may. */
function Line({
  words,
  content,
  onChange,
}: {
  words: string;
  /** The words with a door inside (a process's name); else the plain words. */
  content?: ReactNode | null;
  onChange?: () => void;
}) {
  const t = useT(CATALOGS);
  if (!onChange) {
    return <p className="type-caption text-foreground">{content ?? words}</p>;
  }
  if (content) {
    // A door inside the words: the change door is its own button beside them.
    return (
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 type-caption text-foreground">{content}</p>
        <button
          type="button"
          onClick={onChange}
          aria-label={t("sentence.change", { what: words })}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-small text-foreground/65 outline-none hover:bg-foreground/[0.05] hover:text-foreground/70 focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Pencil aria-hidden className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onChange}
      aria-label={t("sentence.change", { what: words })}
      className="group -mx-1.5 flex w-[calc(100%+0.75rem)] items-start gap-2 rounded-small px-1.5 py-0.5 text-left type-caption text-foreground outline-none hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span className="min-w-0 flex-1 underline decoration-foreground/25 decoration-dotted underline-offset-4">
        {words}
      </span>
      <Pencil
        aria-hidden
        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/65 group-hover:text-foreground/70"
      />
    </button>
  );
}

/** The one line that says the rest is on the map, and its door. */
function PartialLine({ partial }: { partial: SentencePartial }) {
  const t = useT(CATALOGS);
  const pathname = usePathname();
  const search = useSearchParams();
  const href = useMemo(() => {
    const params = new URLSearchParams(search?.toString() ?? "");
    params.set(OBJECT_TAB_PARAM, MAP_TAB);
    return `${pathname}?${params.toString()}`;
  }, [pathname, search]);
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 type-caption text-foreground/70">
      <GitBranch
        aria-hidden
        className="h-3.5 w-3.5 shrink-0 text-foreground/65"
      />
      <span>
        {t(partial === "deeper" ? "partial.deeper" : "partial.steps")}
      </span>
      <Link
        href={href}
        replace
        scroll={false}
        className="font-medium text-primary underline-offset-4 hover:underline"
      >
        {t("partial.open")}
      </Link>
    </p>
  );
}

/** Saves one sentence change through the governed door; says what happened. */
function useSentenceSave(onDone: () => void) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const [failure, setFailure] = useState<string | null>(null);
  const update = trpc.automations.update.useMutation();
  const save = async (built: SentenceSave, savedTitle: string) => {
    setFailure(null);
    if (!built.ok) {
      if (built.reason === "unchanged") onDone();
      else setFailure(t("save.notSentence"));
      return;
    }
    try {
      const result = (await update.mutateAsync(built.input)) as {
        status?: string;
      };
      addToast({
        title: result?.status === "proposed" ? t("saved.proposed") : savedTitle,
        color: "default",
      });
      await Promise.all([
        utils.automations.invalidate(),
        utils.runs.groups.invalidate(),
      ]);
      onDone();
    } catch (err) {
      const code = (err as { data?: { code?: string } })?.data?.code;
      const detail = readableError((err as Error | null)?.message);
      setFailure(
        code === "FORBIDDEN"
          ? t("save.refused")
          : code === "UNAUTHORIZED"
            ? t("save.signedOut")
            : code === "BAD_REQUEST" && detail
              ? t("save.invalid", { detail })
              : t("save.failed")
      );
    }
  };
  return { save, failure, pending: update.isPending };
}

function EditActions({
  pending,
  canSave,
  onCancel,
  onSave,
  extra,
}: {
  pending: boolean;
  canSave: boolean;
  onCancel: () => void;
  onSave: () => void;
  extra?: ReactNode;
}) {
  const t = useT(CATALOGS);
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {extra}
      <span className="flex-1" />
      <Button
        size="sm"
        radius="md"
        variant="light"
        onPress={onCancel}
        isDisabled={pending}
      >
        {t("edit.cancel")}
      </Button>
      <Button
        size="sm"
        radius="md"
        color="primary"
        onPress={onSave}
        isLoading={pending}
        isDisabled={!canSave}
      >
        {t("edit.save")}
      </Button>
    </div>
  );
}

/** The select's key for "no space": a space id is a uuid. */
const NO_SPACE = "none";

/**
 * "Save to". Its spaces are read here, so only an all-spaces automation asks,
 * and only those the person may write in are offered (the pod refuses others).
 */
function SaveSpaceClause({
  id,
  automation,
  editing,
  onEdit,
  onDone,
}: {
  id: string;
  automation: AutomationSentenceSource;
  editing: boolean;
  onEdit?: () => void;
  onDone: () => void;
}) {
  const t = useT(CATALOGS);
  const spaces = trpc.workspaces.list.useQuery(undefined, { retry: false });
  const read = readAutomationSaveSpace(automation.triggerConfig);
  const chosen = read.ok ? read.value : null;
  const nameOf = (spaceId: string) =>
    spaces.data?.find((s) => s.id === spaceId)?.name ??
    t(
      spaces.data
        ? "saveTo.gone"
        : spaces.error
          ? "saveTo.unread"
          : "saveTo.loading"
    );
  return (
    <Clause word={t("saveTo.label")} stacked>
      <div className="flex flex-col gap-1.5">
        <p className="type-meta text-foreground/65">{t("saveTo.help")}</p>
        {editing ? (
          <SaveSpaceEdit
            id={id}
            automation={automation}
            initial={chosen}
            options={spaces.data?.filter((s) => isSpaceWriteRole(s.role))}
            failed={Boolean(spaces.error)}
            onRetry={() => void spaces.refetch()}
            nameOf={nameOf}
            onDone={onDone}
          />
        ) : (
          <Line
            words={chosen ? nameOf(chosen) : t("saveTo.none")}
            onChange={onEdit}
          />
        )}
      </div>
    </Clause>
  );
}

function SaveSpaceEdit({
  id,
  automation,
  initial,
  options,
  failed,
  onRetry,
  nameOf,
  onDone,
}: {
  id: string;
  automation: AutomationSentenceSource;
  initial: string | null;
  /** The writable spaces; undefined while unread. */
  options: ReadonlyArray<{ id: string; name: string }> | undefined;
  failed: boolean;
  onRetry: () => void;
  nameOf: (spaceId: string) => string;
  onDone: () => void;
}) {
  const t = useT(CATALOGS);
  const [choice, setChoice] = useState(initial);
  const { save, failure, pending } = useSentenceSave(onDone);
  // A stored space the person cannot write in is not offered, so not selected.
  const selected =
    choice === null
      ? [NO_SPACE]
      : options?.some((s) => s.id === choice)
        ? [choice]
        : [];
  return (
    <div className="flex flex-col gap-3">
      {failed && !options ? (
        <ResourceRowError
          compact
          message={t("saveTo.spacesFailed")}
          onRetry={onRetry}
        />
      ) : (
        <Select
          size="sm"
          label={t("saveTo.field")}
          isLoading={!options}
          selectedKeys={selected}
          disallowEmptySelection
          onSelectionChange={(keys) => {
            const key = Array.from(keys as Set<string>)[0];
            if (key) setChoice(key === NO_SPACE ? null : key);
          }}
        >
          {[
            { id: NO_SPACE, name: t("saveTo.noSpace") },
            ...(options ?? []),
          ].map((s) => (
            <SelectItem key={s.id}>{s.name}</SelectItem>
          ))}
        </Select>
      )}
      {options?.length === 0 && (
        <p className="type-meta text-foreground/65">
          {t("saveTo.noneWritable")}
        </p>
      )}
      {failure && <ErrorNote message={failure} />}
      <EditActions
        pending={pending}
        canSave={Boolean(options)}
        onCancel={onDone}
        onSave={() =>
          void save(
            saveSpaceSave(id, automation, choice),
            choice
              ? t("saved.saveTo", { space: nameOf(choice) })
              : t("saved.saveToNone")
          )
        }
      />
    </div>
  );
}

/** Weekday names in the console's language, Sunday first (cron's 0). */
function useWeekdays(): string[] {
  const locale = useConsoleLocale();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { weekday: "long" });
    // 1 Jan 2023 was a Sunday.
    return Array.from({ length: 7 }, (_, d) =>
      format.format(new Date(Date.UTC(2023, 0, 1 + d, 12)))
    );
  }, [locale]);
}

function ScheduleEdit({
  id,
  automation,
  initial,
  timezone,
  onDone,
}: {
  id: string;
  automation: AutomationSentenceSource;
  initial: ScheduleChoice;
  timezone: string | null;
  onDone: () => void;
}) {
  const t = useT(CATALOGS);
  const weekdays = useWeekdays();
  const [choice, setChoice] = useState<ScheduleChoice>(initial);
  const { save, failure, pending } = useSentenceSave(onDone);
  const valid = scheduleIsValid(choice);
  // Each frequency is named by the schedule it makes, through `cronWords`.
  const frequencyWords = (f: ScheduleChoice["frequency"]) =>
    scheduleWords({ ...choice, frequency: f }, timezone);
  return (
    <div className="flex flex-col gap-3">
      <Select
        size="sm"
        label={t("edit.frequency")}
        selectedKeys={[choice.frequency]}
        disallowEmptySelection
        onSelectionChange={(keys) => {
          const f = Array.from(keys as Set<string>)[0];
          if (f)
            setChoice({
              ...choice,
              frequency: f as ScheduleChoice["frequency"],
            });
        }}
      >
        {SCHEDULE_FREQUENCIES.map((f) => (
          <SelectItem key={f}>{frequencyWords(f)}</SelectItem>
        ))}
      </Select>
      {choice.frequency !== "hourly" && (
        <div className="flex flex-col gap-3 sm:flex-row">
          <Input
            size="sm"
            type="time"
            label={t("edit.time")}
            value={choice.time}
            onValueChange={(time) => setChoice({ ...choice, time })}
            className="sm:max-w-[10rem]"
          />
          {choice.frequency === "weekly" && (
            <Select
              size="sm"
              label={t("edit.days")}
              selectionMode="multiple"
              selectedKeys={choice.days.map(String)}
              onSelectionChange={(keys) =>
                setChoice({
                  ...choice,
                  days: Array.from(keys as Set<string>).map(Number),
                })
              }
            >
              {weekdays.map((name, d) => (
                <SelectItem key={String(d)}>{name}</SelectItem>
              ))}
            </Select>
          )}
          {choice.frequency === "monthly" && (
            <Input
              size="sm"
              type="number"
              min={1}
              max={28}
              label={t("edit.dayOfMonth")}
              value={String(choice.dayOfMonth)}
              onValueChange={(v) =>
                setChoice({
                  ...choice,
                  dayOfMonth: Number.parseInt(v, 10) || 0,
                })
              }
              className="sm:max-w-[10rem]"
            />
          )}
        </div>
      )}
      {!valid && <p className="type-meta text-danger">{t("edit.invalid")}</p>}
      {failure && <ErrorNote message={failure} />}
      <EditActions
        pending={pending}
        canSave={valid}
        onCancel={onDone}
        onSave={() =>
          void save(
            scheduleSave(id, automation, choice),
            t("saved.when", { words: scheduleWords(choice, timezone) })
          )
        }
      />
    </div>
  );
}

function StepEdit({
  id,
  automation,
  line,
  actions,
  canRemove,
  onDone,
}: {
  id: string;
  automation: AutomationSentenceSource;
  line: ThenLine;
  actions: ReturnType<typeof readAutomationSentence>["actions"];
  canRemove: boolean;
  onDone: () => void;
}) {
  const t = useT(CATALOGS);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(line.fields.map((f) => [f.key, f.value]))
  );
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { save, failure, pending } = useSentenceSave(onDone);
  const edited = () =>
    line.fields.reduce(
      (acc, f) => withField(acc, line.nodeId, f.key, values[f.key] ?? f.value),
      actions
    );
  return (
    <div className="flex flex-col gap-3 rounded-medium bg-foreground/[0.03] p-3">
      <p className="type-caption font-medium text-foreground">{line.words}</p>
      {line.fields.length === 0 && (
        <p className="type-meta text-foreground/65">{t("edit.noFields")}</p>
      )}
      {line.fields.map((field) =>
        field.multiline ? (
          <Textarea
            key={field.key}
            size="sm"
            label={field.label}
            value={values[field.key] ?? ""}
            onValueChange={(v) => setValues({ ...values, [field.key]: v })}
            minRows={2}
            maxRows={8}
          />
        ) : (
          <Input
            key={field.key}
            size="sm"
            label={field.label}
            value={values[field.key] ?? ""}
            onValueChange={(v) => setValues({ ...values, [field.key]: v })}
          />
        )
      )}
      {failure && <ErrorNote message={failure} />}
      <EditActions
        pending={pending}
        canSave={line.fields.length > 0}
        onCancel={onDone}
        onSave={() =>
          void save(
            stepsSave(id, automation, edited()),
            t("saved.step", { step: line.words })
          )
        }
        extra={
          canRemove ? (
            confirmRemove ? (
              <span className="flex flex-wrap items-center gap-2">
                <span className="type-meta text-foreground/80">
                  {t("edit.removeConfirm", { step: line.words })}
                </span>
                <Button
                  size="sm"
                  radius="md"
                  variant="light"
                  color="danger"
                  isDisabled={pending}
                  onPress={() =>
                    void save(
                      stepsSave(
                        id,
                        automation,
                        withoutStep(actions, line.nodeId)
                      ),
                      t("saved.removed", { step: line.words })
                    )
                  }
                >
                  {t("edit.removeYes")}
                </Button>
                <Button
                  size="sm"
                  radius="md"
                  variant="light"
                  isDisabled={pending}
                  onPress={() => setConfirmRemove(false)}
                >
                  {t("edit.removeKeep")}
                </Button>
              </span>
            ) : (
              <Button
                size="sm"
                radius="md"
                variant="light"
                color="danger"
                isDisabled={pending}
                onPress={() => setConfirmRemove(true)}
              >
                {t("edit.removeStep")}
              </Button>
            )
          ) : undefined
        }
      />
    </div>
  );
}
