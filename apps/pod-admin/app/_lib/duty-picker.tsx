"use client";

/**
 * What an agent is FOR — the ONE duty picker pod admin offers wherever a
 * person gives an agent a duty: the agent page, the move dialog and the
 * `/device` approval row (founder, 30 Nov 2026: a catalog, not free text).
 *
 * Its rows are the pod's duties (`agentUsers.duties`), each with its one
 * sentence and what it changes, drawn by the view model `buildDutyPicker`
 * (@synap-core/types/agents) — this file writes no duty word of its own.
 * General (no duty) comes first; the last item, "Add a duty…", opens a small
 * form that adds a pod-local duty (a person adds it at once; an agent's key
 * would file it for review) and selects it.
 *
 * Honest: a failed read says so with a retry, never an empty list.
 */

import {
  Button,
  Input,
  Radio,
  RadioGroup,
  Switch,
  Textarea,
  addToast,
} from "@heroui/react";
import { useState } from "react";
import {
  AGENT_DUTY_LABEL_MAX,
  AGENT_DUTY_SENTENCE_MAX,
  AGENT_WRITE_MODE_CHOICES,
  buildDutyPicker,
  roleOfDutyPickerKey,
  type AgentDuty,
  type AgentDutyWriteMode,
  type DutyPickerModel,
} from "@synap-core/types/agents";
import { trpc } from "../../lib/trpc";
import { appT } from "./copy";

/** The duties' radio list, drawn from the view model (no fetch: testable). */
export function DutyPickerView({
  model,
  label,
  onChange,
  onAdd,
  isDisabled,
}: {
  model: DutyPickerModel;
  /** The section's question, e.g. "Its duty on devbox". */
  label: string;
  onChange: (role: string | null) => void;
  /** Opens "Add a duty…"; omitted, the item is not offered. */
  onAdd?: () => void;
  isDisabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5" data-testid="duty-picker">
      <RadioGroup
        aria-label={label}
        label={label}
        size="sm"
        value={model.selectedKey}
        isDisabled={isDisabled}
        onValueChange={(key) => onChange(roleOfDutyPickerKey(key))}
      >
        {model.options.map((o) => (
          <Radio
            key={o.key}
            value={o.key}
            description={
              <span className="flex flex-col">
                <span className={o.needsSentence ? "italic" : undefined}>
                  {o.sentence}
                </span>
                {o.effects ? (
                  <span className="text-tiny text-foreground/65">
                    {o.effects}
                  </span>
                ) : null}
              </span>
            }
          >
            {o.label}
          </Radio>
        ))}
      </RadioGroup>
      {onAdd ? (
        <Button
          size="sm"
          variant="light"
          className="self-start"
          isDisabled={isDisabled}
          onPress={onAdd}
        >
          {model.addLabel}
        </Button>
      ) : null}
    </div>
  );
}

/** The pod's duties with the picker around them: read, choose, add. */
export function DutyPicker({
  value,
  onChange,
  label,
  isDisabled,
}: {
  /** The chosen duty's slug; null = General. */
  value: string | null;
  onChange: (role: string | null, duty: AgentDuty | null) => void;
  label: string;
  isDisabled?: boolean;
}) {
  const t = appT();
  const duties = trpc.agentUsers.duties.useQuery(undefined, {
    staleTime: 60_000,
  });
  const [adding, setAdding] = useState(false);
  if (duties.error)
    return (
      <div className="flex items-center gap-2">
        <p role="alert" className="text-small text-danger">
          {t("duty.failed")}
        </p>
        <Button size="sm" variant="light" onPress={() => void duties.refetch()}>
          {t("duty.retry")}
        </Button>
      </div>
    );
  if (!duties.data)
    return <p className="text-small text-foreground/65">{t("duty.reading")}</p>;
  const list = duties.data.duties as AgentDuty[];
  const model = buildDutyPicker({ duties: list, current: value });
  const pick = (role: string | null) =>
    onChange(role, list.find((d) => d.slug === role) ?? null);
  return (
    <div className="flex flex-col gap-2.5">
      <DutyPickerView
        model={model}
        label={label}
        onChange={pick}
        onAdd={adding ? undefined : () => setAdding(true)}
        isDisabled={isDisabled}
      />
      {adding ? (
        <AddDutyForm
          onCancel={() => setAdding(false)}
          onAdded={(duty) => {
            setAdding(false);
            onChange(duty.slug, duty);
          }}
        />
      ) : null}
    </div>
  );
}

/** "Add a duty…": a name, one sentence, skills, a write mode, worker. */
function AddDutyForm({
  onCancel,
  onAdded,
}: {
  onCancel: () => void;
  onAdded: (duty: AgentDuty) => void;
}) {
  const t = appT();
  const utils = trpc.useUtils();
  const [name, setName] = useState("");
  const [sentence, setSentence] = useState("");
  const [skills, setSkills] = useState("");
  const [writeMode, setWriteMode] = useState<AgentDutyWriteMode | "none">(
    "none"
  );
  const [worker, setWorker] = useState(false);
  const add = trpc.agentUsers.addDuty.useMutation({
    onSuccess: (res) => {
      void utils.agentUsers.duties.invalidate();
      if (res.status === "added") {
        addToast({
          title: t("duty.add.added", { label: res.duty.label }),
          color: "success",
        });
        onAdded(res.duty as AgentDuty);
      } else {
        addToast({
          title: t("duty.add.proposed", { label: name.trim() }),
          color: "default",
        });
        onCancel();
      }
    },
  });
  const modes = AGENT_WRITE_MODE_CHOICES.filter(
    (c) => c.mode === "ask-first" || c.mode === "create-with-undo"
  );
  return (
    <section
      className="flex flex-col gap-2.5 rounded-medium border border-divider p-3"
      aria-label={t("duty.add.title")}
      data-testid="duty-add"
    >
      <h3 className="text-small font-medium">{t("duty.add.title")}</h3>
      <Input
        size="sm"
        label={t("duty.add.name")}
        value={name}
        maxLength={AGENT_DUTY_LABEL_MAX}
        onValueChange={setName}
        isDisabled={add.isPending}
      />
      <Textarea
        size="sm"
        label={t("duty.add.sentence")}
        value={sentence}
        maxLength={AGENT_DUTY_SENTENCE_MAX}
        minRows={2}
        onValueChange={setSentence}
        isDisabled={add.isPending}
      />
      <Input
        size="sm"
        label={t("duty.add.skills")}
        value={skills}
        onValueChange={setSkills}
        isDisabled={add.isPending}
      />
      <RadioGroup
        label={t("duty.add.writeMode")}
        size="sm"
        value={writeMode}
        isDisabled={add.isPending}
        onValueChange={(v) =>
          setWriteMode(
            v === "ask-first" || v === "create-with-undo" ? v : "none"
          )
        }
      >
        <Radio value="none">{t("duty.add.writeMode.none")}</Radio>
        {modes.map((c) => (
          <Radio key={c.mode} value={c.mode} description={c.line}>
            {c.label}
          </Radio>
        ))}
      </RadioGroup>
      <Switch
        size="sm"
        isSelected={worker}
        onValueChange={setWorker}
        isDisabled={add.isPending}
      >
        {t("duty.add.worker")}
      </Switch>
      {add.error ? (
        <p role="alert" className="text-small text-danger">
          {add.error.message}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button
          size="sm"
          color="primary"
          isDisabled={!name.trim() || !sentence.trim()}
          isLoading={add.isPending}
          onPress={() =>
            add.mutate({
              label: name.trim(),
              sentence: sentence.trim(),
              skills: skills
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
              writeMode: writeMode === "none" ? null : writeMode,
              worker,
            })
          }
        >
          {t("duty.add.save")}
        </Button>
        <Button
          size="sm"
          variant="light"
          isDisabled={add.isPending}
          onPress={onCancel}
        >
          {t("duty.add.cancel")}
        </Button>
      </div>
    </section>
  );
}
