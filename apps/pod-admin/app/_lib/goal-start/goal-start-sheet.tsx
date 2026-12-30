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
 *
 * A template that opens a sub-project reads where the goal would go
 * (`tracks.homePreview`) once its questions are answered, and says it before
 * the start: the sub-project it opens, the homes that may be there already
 * (ONE choice: put it in one, or open a new one), a name that is taken (a
 * field to give another), the spaces it cannot use (start without them). The
 * start sends that choice as `home`. A failed read says so with Try again and
 * holds the start.
 */

import {
  Button,
  Checkbox,
  Input,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
  Switch,
} from "@heroui/react";
import { FilePlus2, LayoutTemplate } from "lucide-react";
import { useState } from "react";
import type { TFunction } from "@synap-core/types/i18n";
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
import { personError, PROJECT_NAME_TAKEN, reasonCodeOf } from "../person-error";
import { showReceipt } from "../receipt/decision-receipt-toast";
import { andList } from "../access/access-view";
import { ACCESS_CATALOGS } from "../access/copy";
import { SectionTitle } from "../../(admin)/components/section-title";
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
  useDebounced,
  usePickerSteps,
} from "../picker/picker";
import { capRows } from "../picker/model";
import { GOAL_START_CATALOGS } from "./copy";
import {
  answersPayload,
  countLine,
  defaultHomeChoice,
  homeNameClashes,
  homePayload,
  homeReady,
  initialAnswers,
  missingAnswers,
  NEW_HOME,
  newHomeName,
  opensNewHome,
  paramLabel,
  type FormAnswers,
  type HomeReading,
  type PlaybookParam,
} from "./goal-start-model";

/** Templates a list draws before "Show all". */
const TEMPLATES_CAP = 6;
/** The answers rest this long before where the goal goes is read again. */
const HOME_READ_REST_MS = 250;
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
  const ta = useT(ACCESS_CATALOGS);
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
  const subNoun = resolveObjectNoun("sub_project", locale).toLowerCase();
  const projectNoun = resolveObjectNoun("project", locale).toLowerCase();

  // Where the goal goes, for a template that opens a sub-project: read once
  // its questions are answered, again when the answers rest.
  const payload = template ? answersPayload(params, form) : {};
  const homeKey =
    template?.opensHome && missing.length === 0
      ? JSON.stringify({ playbookId: template.id, params: payload })
      : null;
  const settledKey = useDebounced(homeKey, HOME_READ_REST_MS);
  const homeInput = settledKey
    ? (JSON.parse(settledKey) as {
        playbookId: string;
        params: Record<string, string | number | boolean>;
      })
    : null;
  const homeRead = trpc.tracks.homePreview.useQuery(
    {
      projectId,
      playbookId: homeInput?.playbookId ?? "",
      params: homeInput?.params,
    },
    { enabled: homeInput !== null, retry: false, staleTime: 30_000 }
  );
  const homeSettled = homeKey !== null && settledKey === homeKey;
  const reading: HomeReading | null =
    homeSettled && homeRead.data ? (homeRead.data as HomeReading) : null;
  // The person's choice per template; untouched = where the reading starts.
  const [homeChoices, setHomeChoices] = useState<Record<string, string>>({});
  const [homeNames, setHomeNames] = useState<Record<string, string>>({});
  const [withoutSpaces, setWithoutSpaces] = useState(false);
  // A name the pod refused as taken, until the person changes it.
  const [takenName, setTakenName] = useState<string | null>(null);
  const homeChoice =
    template && reading
      ? (homeChoices[template.id] ?? defaultHomeChoice(reading))
      : null;
  const homeName = template ? (homeNames[template.id] ?? null) : null;
  const homeOk = !template?.opensHome
    ? true
    : homeSettled &&
      homeRead.isSuccess &&
      (reading === null ||
        (homeReady(reading, homeChoice, homeName, withoutSpaces) &&
          (takenName === null ||
            newHomeName(reading, homeName) !== takenName)));

  const canStart =
    !starting &&
    (chosen === SCRATCH
      ? name.trim() !== ""
      : template !== null && missing.length === 0 && homeOk);

  const startNow = async () => {
    if (!canStart) return;
    setNote(null);
    setStarting(true);
    try {
      const home = reading
        ? homePayload(reading, homeChoice, homeName, withoutSpaces)
        : undefined;
      const done = await start.mutateAsync(
        template
          ? {
              projectId,
              playbookId: template.id,
              params: payload,
              ...(home ? { home } : {}),
            }
          : { projectId, name: name.trim() }
      );
      setStarting(false);
      onClose();
      if (done.status === "proposed") {
        // Sent for review is a success: its receipt opens the request.
        showReceipt({
          title: t("start.proposed"),
          tone: "default",
          undo: false,
          ...(done.proposalId
            ? {
                action: {
                  label: t("start.review"),
                  href: `/proposal/${encodeURIComponent(done.proposalId)}`,
                },
              }
            : {}),
        });
        return;
      }
      // A template that opens a sub-project files the goal in that home.
      onStarted({ id: done.track.id, projectId: done.track.projectId });
    } catch (err) {
      setStarting(false);
      if (
        template?.opensHome &&
        reading &&
        reasonCodeOf(err) === PROJECT_NAME_TAKEN
      ) {
        // The new home's name is taken: the field says so, the name kept.
        setTakenName(newHomeName(reading, homeName));
        return;
      }
      if (
        template?.opensHome &&
        (err as { data?: { code?: unknown } } | null)?.data?.code === "CONFLICT"
      ) {
        // A home opened, or a name was taken, meanwhile: read it again.
        setNote(t("start.home.changed"));
        void homeRead.refetch();
        return;
      }
      setNote(personError(err, t("start.failed")));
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
          setTakenName(null);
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
              setTakenName(null);
              setWithoutSpaces(false);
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
      <PickerHeader>{t("start.open")}</PickerHeader>
      <PickerBody>
        <PickerPanes
          steps={steps}
          list={list}
          backLabel={t("start.back")}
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
                        <SectionTitle title={t("start.counts")} />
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
                        {template.opensHome && homeKey === null && (
                          <p className="type-meta text-foreground/65">
                            {t("start.home", { noun: subNoun })}
                          </p>
                        )}
                      </div>
                      {template.opensHome && homeKey !== null && (
                        <HomeChoice
                          t={t}
                          subNoun={subNoun}
                          projectNoun={projectNoun}
                          spacesInWords={(spaces) => andList(ta, spaces)}
                          reading={reading}
                          loading={!homeSettled || homeRead.isLoading}
                          failed={homeSettled && homeRead.isError}
                          onRetry={() => void homeRead.refetch()}
                          choice={homeChoice}
                          onChoice={(c) => {
                            setHomeChoices((m) => ({ ...m, [template.id]: c }));
                            setNote(null);
                          }}
                          name={homeName}
                          takenName={takenName}
                          onName={(v) => {
                            setHomeNames((m) => ({ ...m, [template.id]: v }));
                            setTakenName(null);
                          }}
                          withoutSpaces={withoutSpaces}
                          onWithoutSpaces={setWithoutSpaces}
                        />
                      )}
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
                        names: andList(ta, missing.map(paramLabel)),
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

/**
 * Where a goal goes, for a template that opens a sub-project: what it opens,
 * the ONE choice when a home may be there already, the name field when the
 * new one's name is taken, and the spaces it cannot use. One state at a
 * time: reading, failed (Try again), then the reading.
 */
function HomeChoice({
  t,
  subNoun,
  projectNoun,
  spacesInWords,
  reading,
  loading,
  failed,
  onRetry,
  choice,
  onChoice,
  name,
  takenName,
  onName,
  withoutSpaces,
  onWithoutSpaces,
}: {
  t: TFunction<typeof GOAL_START_CATALOGS.en>;
  subNoun: string;
  projectNoun: string;
  spacesInWords: (spaces: readonly string[]) => string;
  reading: HomeReading | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  choice: string | null;
  onChoice: (choice: string) => void;
  name: string | null;
  takenName: string | null;
  onName: (name: string) => void;
  withoutSpaces: boolean;
  onWithoutSpaces: (on: boolean) => void;
}) {
  if (failed) {
    return (
      <ResourceRowError
        compact
        message={t("start.home.failed")}
        onRetry={onRetry}
      />
    );
  }
  if (loading) return <ResourceRowSkeleton count={1} />;
  // The template opens no home after all: nothing to say.
  if (!reading) return null;
  if (reading.isHome && reading.unusableSpaces.length === 0) {
    return (
      <p className="type-meta text-foreground/65" data-goal-home="here">
        {t("start.home.here", { noun: projectNoun })}
      </p>
    );
  }
  const newName = newHomeName(reading, name);
  const opening = opensNewHome(reading, choice);
  const taken =
    opening &&
    (homeNameClashes(reading, newName) ||
      (takenName !== null && newName === takenName));
  return (
    <div className="flex flex-col gap-2" data-goal-home>
      {reading.isHome ? (
        <p className="type-meta text-foreground/65">
          {t("start.home.here", { noun: projectNoun })}
        </p>
      ) : reading.existing.length > 0 ? (
        <RadioGroup
          size="sm"
          label={t("start.home.where")}
          value={choice ?? undefined}
          onValueChange={onChoice}
        >
          {reading.existing.map((h) => (
            <Radio
              key={h.id}
              value={h.id}
              isDisabled={Boolean(h.onlyReopenedBy)}
              description={
                h.onlyReopenedBy
                  ? t("start.home.onlyReopenedBy", { who: h.onlyReopenedBy })
                  : h.status !== "active"
                    ? t("start.home.reopens")
                    : undefined
              }
            >
              {t("start.home.into", { name: h.name })}
            </Radio>
          ))}
          <Radio value={NEW_HOME}>
            {t("start.home.new", { noun: subNoun, name: newName })}
          </Radio>
        </RadioGroup>
      ) : (
        <p className="type-meta text-foreground/65">
          {t("start.home.opens", {
            noun: subNoun,
            name: newName,
            inside: reading.opens.inside.name,
          })}
        </p>
      )}
      {(taken || (opening && name !== null)) && (
        <Input
          size="sm"
          label={t("start.home.name", { noun: subNoun })}
          value={name ?? reading.opens.name}
          onValueChange={onName}
          isRequired
          isInvalid={taken}
          errorMessage={
            taken
              ? t("start.home.taken", { name: newName, noun: subNoun })
              : undefined
          }
        />
      )}
      {reading.unusableSpaces.length > 0 && (
        <>
          <p className="type-meta text-foreground/65">
            {t("start.home.spaces", {
              spaces: spacesInWords(reading.unusableSpaces),
            })}
          </p>
          <Checkbox
            size="sm"
            isSelected={withoutSpaces}
            onValueChange={onWithoutSpaces}
          >
            {t("start.home.withoutSpaces")}
          </Checkbox>
        </>
      )}
    </div>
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
