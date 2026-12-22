"use client";

/**
 * What one kind of a source skips, edited in the Source page's rail (it
 * replaces the rail while open: one side at a time). The tool's suggestions
 * and the person's own rules, each on or off; a rule's values edited (a new
 * rule starts from one that tests a value: the page never writes a record
 * path); "Try these rules" reads the last items through the draft without
 * writing anything; Save replaces the kind's rules
 * (`connectors.setIntakeRules`). The next run applies them; nothing already
 * in the pod changes.
 */

import { useId, useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Input,
  Select,
  SelectItem,
  Textarea,
  addToast,
} from "@heroui/react";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { SOURCE_CATALOGS } from "./source-copy";
import {
  editableTests,
  ruleFormProblem,
  ruleFromForm,
  ruleKeyFor,
  ruleLines,
  ruleTemplates,
  toggleRule,
  upsertRule,
  type EditableTest,
  type IntakeRuleInput,
  type KindIntakeInput,
  type RuleFormProblem,
} from "./source-page-model";
import { TrialLine } from "./source-trial-line";
import { personError } from "../../../_lib/person-error";

/**
 * A ref for a HeroUI Checkbox's input that gives it its description: HeroUI
 * forwards `ref` to the input but not `aria-describedby` (it spreads it on
 * the wrapping label).
 */
function describedBy(id: string) {
  return (input: HTMLInputElement | null) => {
    input?.setAttribute("aria-describedby", id);
  };
}

interface RuleForm {
  /** The rule's key being edited; null = a new rule. */
  replacing: string | null;
  /** The rule whose conditions it keeps. */
  from: IntakeRuleInput;
  label: string;
  values: EditableTest[];
  problem: RuleFormProblem | null;
}

function formFor(rule: IntakeRuleInput, replacing: string | null): RuleForm {
  return {
    replacing,
    from: rule,
    label: replacing ? rule.label : "",
    values: editableTests(rule),
    problem: null,
  };
}

export function SourceRulesPanel({
  connectionId,
  intake,
  onClose,
}: {
  connectionId: string;
  intake: KindIntakeInput;
  onClose: () => void;
}) {
  const t = useT(SOURCE_CATALOGS);
  const ids = useId();
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState<IntakeRuleInput[]>(intake.exclude);
  const [form, setForm] = useState<RuleForm | null>(null);
  const save = trpc.connectors.setIntakeRules.useMutation();
  const trial = trpc.connectors.intakeDryRun.useMutation();

  const lines = ruleLines(draft, intake.suggested);
  const templates = useMemo(
    () => ruleTemplates([...draft, ...intake.suggested]),
    [draft, intake.suggested]
  );
  const labels = useMemo(
    () =>
      new Map(
        [...draft, ...intake.suggested].map((r) => [r.key, r.label] as const)
      ),
    [draft, intake.suggested]
  );

  const changeDraft = (next: IntakeRuleInput[]) => {
    setDraft(next);
    // A trial of other rules no longer says anything about these.
    trial.reset();
  };

  const keepForm = () => {
    if (!form) return;
    const problem = ruleFormProblem(form.label, form.values);
    if (problem) {
      setForm({ ...form, problem });
      return;
    }
    const taken = new Set(
      draft.map((r) => r.key).filter((k) => k !== form.replacing)
    );
    for (const s of intake.suggested) {
      if (s.key !== form.replacing) taken.add(s.key);
    }
    const key = form.replacing ?? ruleKeyFor(form.label, taken);
    const rule = ruleFromForm(form.from, {
      key,
      label: form.label,
      values: form.values,
    });
    changeDraft(upsertRule(draft, rule, form.replacing));
    setForm(null);
  };

  const onSave = () =>
    save.mutate(
      { connectionId, kind: intake.kind, exclude: draft },
      {
        onSuccess: () => {
          void utils.connectors.intakeRules.invalidate({ connectionId });
          addToast({ title: t("rules.saved"), color: "default" });
          onClose();
        },
      }
    );

  return (
    <section
      aria-label={t("rules.title", {
        kind: resolveObjectNounPlural(intake.kind),
      })}
      className="flex flex-col gap-4"
    >
      <h2 className="font-heading text-[16px] font-medium text-foreground">
        {t("rules.title", { kind: resolveObjectNounPlural(intake.kind) })}
      </h2>

      {lines.length === 0 ? (
        <p className="text-[12.5px] text-foreground/65">{t("rules.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {lines.map((line) => (
            <li key={line.rule.key} className="flex items-start gap-2">
              {/* Named by the rule alone, described by its description
                  (Sources wave 9783abbc, defect 7). HeroUI's Checkbox
                  (@heroui/checkbox 2.3.32, use-checkbox) names its input by
                  `aria-labelledby` = the span of its children, so the
                  children are the rule's name only; the description sits
                  outside the label. Its `aria-label` and `aria-describedby`
                  props land on the wrapping <label>, never the input; its
                  `ref` is the input's (`mergeRefs(inputRef, ref)`), so the
                  description is tied to the input there. */}
              <div className="flex min-w-0 flex-col">
                <Checkbox
                  size="sm"
                  isSelected={line.on}
                  onValueChange={(on) =>
                    changeDraft(toggleRule(draft, line.rule, on))
                  }
                  isDisabled={save.isPending}
                  ref={describedBy(`${ids}-${line.rule.key}-about`)}
                >
                  <span className="text-[13px] text-foreground">
                    {line.rule.label}
                  </span>
                </Checkbox>
                <span
                  id={`${ids}-${line.rule.key}-about`}
                  className="pl-7 text-[11.5px] text-foreground/65"
                >
                  {line.rule.description ??
                    t(line.suggested ? "rules.suggested" : "rules.yours")}
                </span>
              </div>
              {/* A suggestion is turned on or off; a rule like it is a new
                  one ("Add a rule"). Only the person's own rules edit. */}
              {!line.suggested &&
                !form &&
                editableTests(line.rule).length > 0 && (
                  <Button
                    size="sm"
                    variant="light"
                    radius="md"
                    className="ml-auto shrink-0"
                    onPress={() => setForm(formFor(line.rule, line.rule.key))}
                  >
                    {t("rules.edit")}
                  </Button>
                )}
            </li>
          ))}
        </ul>
      )}

      {form ? (
        <RuleFormView
          form={form}
          templates={templates}
          onChange={setForm}
          onKeep={keepForm}
          onCancel={() => setForm(null)}
          onRemove={
            form.replacing
              ? () => {
                  changeDraft(draft.filter((r) => r.key !== form.replacing));
                  setForm(null);
                }
              : undefined
          }
        />
      ) : templates.length > 0 ? (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="self-start"
          onPress={() => setForm(formFor(templates[0]!, null))}
        >
          + {t("rules.add")}
        </Button>
      ) : lines.length > 0 ? (
        <p className="text-[11.5px] text-foreground/65">
          {t("rules.noTemplate")}
        </p>
      ) : null}

      <TrialLine
        result={trial.data ?? null}
        error={trial.error ? personError(trial.error) : null}
        isPending={trial.isPending}
        labels={labels}
        onTry={() =>
          trial.mutate({ connectionId, kind: intake.kind, exclude: draft })
        }
      />

      {save.error && (
        <div role="alert" className="text-[12.5px] text-status-down">
          <p>{t("rules.saveFailed")}</p>
          {readableError(save.error.message) && (
            <p className="text-foreground/65">
              {readableError(save.error.message)}
            </p>
          )}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 border-t border-foreground/[0.06] pt-3">
        <Button
          size="sm"
          variant="light"
          radius="md"
          onPress={onClose}
          isDisabled={save.isPending}
        >
          {t("rules.cancel")}
        </Button>
        <Button
          size="sm"
          radius="md"
          color="primary"
          isLoading={save.isPending}
          isDisabled={form !== null}
          onPress={onSave}
        >
          {t("rules.save")}
        </Button>
      </div>
    </section>
  );
}

function RuleFormView({
  form,
  templates,
  onChange,
  onKeep,
  onCancel,
  onRemove,
}: {
  form: RuleForm;
  templates: IntakeRuleInput[];
  onChange: (next: RuleForm) => void;
  onKeep: () => void;
  onCancel: () => void;
  onRemove?: () => void;
}) {
  const t = useT(SOURCE_CATALOGS);
  const presence = form.from.when.length > form.values.length;
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-content2/40 p-3 ring-1 ring-inset ring-foreground/[0.06]">
      <h3 className="text-[13px] font-medium text-foreground">
        {t(form.replacing ? "rules.form.title.edit" : "rules.form.title.new")}
      </h3>
      {!form.replacing && templates.length > 1 && (
        <Select
          size="sm"
          radius="md"
          label={t("rules.form.like")}
          selectedKeys={[form.from.key]}
          onSelectionChange={(keys) => {
            const key = Array.from(keys as Set<string>)[0];
            const from = templates.find((r) => r.key === key);
            if (from) onChange({ ...formFor(from, null), label: form.label });
          }}
        >
          {templates.map((r) => (
            <SelectItem key={r.key}>{r.label}</SelectItem>
          ))}
        </Select>
      )}
      <Input
        size="sm"
        radius="md"
        label={t("rules.form.name")}
        value={form.label}
        onValueChange={(label) => onChange({ ...form, label, problem: null })}
      />
      {form.values.map((v, i) => {
        const set = (value: string) =>
          onChange({
            ...form,
            problem: null,
            values: form.values.map((x, j) => (j === i ? { ...x, value } : x)),
          });
        return v.test === "matches" ? (
          <Textarea
            key={v.index}
            size="sm"
            radius="md"
            label={t("rules.form.matches")}
            value={v.value}
            onValueChange={set}
            minRows={2}
            maxRows={6}
          />
        ) : (
          <Input
            key={v.index}
            size="sm"
            radius="md"
            label={t(
              v.test === "equals" ? "rules.form.equals" : "rules.form.contains"
            )}
            value={v.value}
            onValueChange={set}
          />
        );
      })}
      {presence && (
        <p className="text-[11.5px] text-foreground/65">
          {t("rules.form.present")}
        </p>
      )}
      {form.problem && (
        <p role="alert" className="text-[12px] text-status-down">
          {t(`rules.form.${form.problem}`)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="bordered" radius="md" onPress={onKeep}>
          {t("rules.form.done")}
        </Button>
        <Button size="sm" variant="light" radius="md" onPress={onCancel}>
          {t("rules.cancel")}
        </Button>
        {onRemove && (
          <Button
            size="sm"
            variant="light"
            radius="md"
            color="danger"
            className="ml-auto"
            onPress={onRemove}
          >
            {t("rules.form.remove")}
          </Button>
        )}
      </div>
    </div>
  );
}
