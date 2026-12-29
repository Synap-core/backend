"use client";

/**
 * "New goal", behind the Goals page's one filled button. This sheet renders
 * ONE new goal so the person can start it: they choose a template (what it
 * counts, from its checks) or start from scratch, answer the few questions it
 * asks with its defaults prefilled, and press the one filled button. The
 * dialog, rows and panes are the shared picker (`../picker`).
 *
 * The templates are the pod's own read (`tracks.readyTemplates`, the one the
 * agent doors name) and the start is the same door an agent uses
 * (`tracks.start` with `playbookId` and `params`). A failed read is an error
 * with Try again, never "no templates"; Start from scratch stays.
 */

import {
  addToast,
  Button,
  Input,
  Select,
  SelectItem,
  Switch,
} from "@heroui/react";
import { FilePlus2, LayoutTemplate } from "lucide-react";
import { useState } from "react";
import {
  resolveActionLabel,
  resolveCalendarPeriodLabel,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { personError } from "../person-error";
import {
  PickerBody,
  PickerFooter,
  PickerHeader,
  PickerHint,
  PickerList,
  PickerModal,
  PickerPanes,
  PickerPreview,
  PickerRow,
  PickerShowAll,
  usePickerSteps,
} from "../picker/picker";
import { capRows } from "../picker/model";
import { GOAL_START_CATALOGS } from "./copy";
import {
  answersPayload,
  countLine,
  initialAnswers,
  missingAnswers,
  paramLabel,
  type FormAnswers,
  type PlaybookParam,
} from "./goal-start-model";

/** Templates a list draws before "Show all". */
const TEMPLATES_CAP = 6;
const SCRATCH = "scratch";

export interface StartedGoal {
  id: string;
  projectId: string;
}

export function GoalStartSheet(props: {
  projectId: string;
  open: boolean;
  onClose: () => void;
  onStarted: (goal: StartedGoal) => void;
}) {
  const t = useT(GOAL_START_CATALOGS);
  const [starting, setStarting] = useState(false);
  return (
    <PickerModal
      isOpen={props.open}
      onClose={() => !starting && props.onClose()}
      closeLabel={t("start.close")}
    >
      <GoalStartBody {...props} starting={starting} setStarting={setStarting} />
    </PickerModal>
  );
}

function GoalStartBody({
  projectId,
  onClose,
  onStarted,
  starting,
  setStarting,
}: {
  projectId: string;
  onClose: () => void;
  onStarted: (goal: StartedGoal) => void;
  starting: boolean;
  setStarting: (on: boolean) => void;
}) {
  const t = useT(GOAL_START_CATALOGS);
  const locale = useConsoleLocale();
  const templates = trpc.tracks.readyTemplates.useQuery(
    { projectId },
    { retry: false, staleTime: 60_000 }
  );
  const start = trpc.tracks.start.useMutation();
  const [chosen, setChosen] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [name, setName] = useState("");
  const [forms, setForms] = useState<Record<string, FormAnswers>>({});
  const [note, setNote] = useState<string | null>(null);
  const steps = usePickerSteps(chosen);

  const all = templates.data?.templates ?? [];
  const { rows, hidden } = capRows(all, {
    query: "",
    expanded,
    cap: TEMPLATES_CAP,
    text: (x) => x.name,
    selectedIndex: all.findIndex((x) => x.id === chosen),
  });
  const template = all.find((x) => x.id === chosen) ?? null;
  const params = (template?.params ?? []) as PlaybookParam[];
  const form = template
    ? (forms[template.id] ?? initialAnswers(params))
    : ({} as FormAnswers);
  const missing = missingAnswers(params, form);
  const goal = resolveObjectNoun("track", locale);

  const canStart =
    !starting &&
    (chosen === SCRATCH
      ? name.trim() !== ""
      : template !== null && missing.length === 0);

  const startNow = async () => {
    if (!canStart) return;
    setNote(null);
    setStarting(true);
    try {
      const done = await start.mutateAsync(
        template
          ? {
              projectId,
              playbookId: template.id,
              params: answersPayload(params, form),
            }
          : { projectId, name: name.trim() }
      );
      setStarting(false);
      onClose();
      if (done.status === "proposed") {
        addToast({ title: t("start.proposed"), color: "default" });
        return;
      }
      // A template that opens a sub-project files the goal in that home.
      onStarted({ id: done.track.id, projectId: done.track.projectId });
    } catch (err) {
      setNote(personError(err, t("start.failed")));
      setStarting(false);
    }
  };

  const list = (
    <PickerList label={t("start.list")}>
      <PickerRow
        selected={chosen === SCRATCH}
        icon={<FilePlus2 className="h-4 w-4" aria-hidden />}
        name={t("start.scratch")}
        meta={t("start.scratch.meta")}
        onPress={() => {
          setChosen(SCRATCH);
          setNote(null);
          steps.toPreview();
        }}
        rowRef={steps.rowRef(SCRATCH)}
      />
      {templates.isError ? (
        <ResourceRowError
          compact
          message={t("start.templates.failed")}
          onRetry={() => void templates.refetch()}
        />
      ) : templates.isLoading ? (
        <ResourceRowSkeleton count={3} />
      ) : (
        rows.map((x) => (
          <PickerRow
            key={x.id}
            selected={chosen === x.id}
            icon={<LayoutTemplate className="h-4 w-4" aria-hidden />}
            name={x.name}
            meta={x.for ?? ""}
            onPress={() => {
              setChosen(x.id);
              setNote(null);
              steps.toPreview();
            }}
            rowRef={steps.rowRef(x.id)}
          />
        ))
      )}
      {hidden > 0 && (
        <PickerShowAll
          label={t("start.more", { n: all.length })}
          onPress={() => setExpanded(true)}
        />
      )}
    </PickerList>
  );

  const setAnswer = (param: string, value: string | boolean) =>
    template &&
    setForms((f) => ({
      ...f,
      [template.id]: { ...(f[template.id] ?? form), [param]: value },
    }));

  return (
    <>
      <PickerHeader>{goal}</PickerHeader>
      <PickerBody>
        <PickerPanes
          steps={steps}
          list={list}
          backLabel={`← ${t("start.list")}`}
          preview={
            chosen === null ? (
              <PickerHint>{t("start.hint")}</PickerHint>
            ) : (
              <PickerPreview
                name={template ? template.name : t("start.scratch")}
                meta={template ? (template.for ?? "") : t("start.scratch.body")}
              >
                <div className="flex flex-col gap-3 overflow-y-auto">
                  {note && (
                    <p role="alert" className="type-meta text-status-down">
                      {note}
                    </p>
                  )}
                  {template ? (
                    <>
                      <div className="flex flex-col gap-1">
                        <p className="text-tiny font-medium uppercase tracking-wide text-foreground/65">
                          {t("start.counts")}
                        </p>
                        {template.counts.length === 0 ? (
                          <p className="type-meta text-foreground/65">
                            {t("start.counts.none")}
                          </p>
                        ) : (
                          <ul className="list-disc ps-5 text-small text-foreground">
                            {template.counts.map((c, i) => (
                              <li key={i}>{countLine(c, params, form)}</li>
                            ))}
                          </ul>
                        )}
                        {template.opensHome && (
                          <p className="type-meta text-foreground/65">
                            {t("start.home")}
                          </p>
                        )}
                      </div>
                      {params.map((p) => (
                        <ParamField
                          key={p.name}
                          param={p}
                          value={form[p.name]}
                          optional={t("start.optional")}
                          yes={t("start.yes")}
                          no={t("start.no")}
                          onChange={(v) => setAnswer(p.name, v)}
                          // A check's calendar period: each option in words.
                          optionLabel={
                            template.periodParams.includes(p.name)
                              ? (o) => resolveCalendarPeriodLabel(o, { locale })
                              : undefined
                          }
                        />
                      ))}
                    </>
                  ) : (
                    <Input
                      label={t("start.name")}
                      value={name}
                      onValueChange={setName}
                      size="sm"
                      isRequired
                    />
                  )}
                  {template && missing.length > 0 && (
                    <p className="type-meta text-foreground/65">
                      {t("start.needs", {
                        names: missing.map(paramLabel).join(", "),
                      })}
                    </p>
                  )}
                </div>
              </PickerPreview>
            )
          }
        />
      </PickerBody>
      <PickerFooter
        steps={steps}
        why={null}
        cancelLabel={t("start.cancel")}
        onCancel={() => !starting && onClose()}
        act={
          chosen !== null && (
            <Button
              color="primary"
              isLoading={starting}
              isDisabled={!canStart}
              onPress={() => void startNow()}
            >
              {resolveActionLabel("start", "imperative", locale)}
            </Button>
          )
        }
      />
    </>
  );
}

function ParamField({
  param,
  value,
  optional,
  yes,
  no,
  onChange,
  optionLabel,
}: {
  param: PlaybookParam;
  value: string | boolean | undefined;
  optional: string;
  yes: string;
  no: string;
  onChange: (v: string | boolean) => void;
  /** A choice's words for each option; the option itself when absent. */
  optionLabel?: (option: string) => string;
}) {
  const label = paramLabel(param);
  if (param.type === "boolean") {
    return (
      <Switch isSelected={value === true} onValueChange={onChange} size="sm">
        {label} · {value === true ? yes : no}
      </Switch>
    );
  }
  if (param.type === "choice" && param.options?.length) {
    return (
      <Select
        label={label}
        size="sm"
        selectedKeys={typeof value === "string" && value ? [value] : []}
        onSelectionChange={(keys) => {
          const k = [...keys][0];
          onChange(k == null ? "" : String(k));
        }}
        isRequired={param.required}
        description={param.required ? undefined : optional}
      >
        {param.options.map((o) => (
          <SelectItem key={o}>{optionLabel ? optionLabel(o) : o}</SelectItem>
        ))}
      </Select>
    );
  }
  return (
    <Input
      label={label}
      size="sm"
      type={param.type === "number" ? "number" : "text"}
      value={typeof value === "string" ? value : ""}
      onValueChange={onChange}
      isRequired={param.required}
      description={param.required ? undefined : optional}
    />
  );
}
