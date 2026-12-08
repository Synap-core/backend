"use client";

/**
 * A tool's settings as a form (decision 8023c577, step "fill the tool's
 * settings"), drawn from the capability's `settings` declaration: every
 * field type has its control (`fieldControl`), the pod's problems sit under
 * the field they are about, and the rest above the form. The same form
 * serves the first install (defaults filled in, a `choicesFrom` field typed)
 * and a later edit (the installation's kept values).
 *
 * It holds no rule: a value is checked by the pod (`installations.request`
 * answers `INVALID_SETTINGS` with each problem by key). The one early hint
 * is a folder the pod will refuse, read off the pod's own rule.
 */

import {
  Button,
  Input,
  Select,
  SelectItem,
  Switch,
  Textarea,
} from "@heroui/react";
import { Plus, X } from "lucide-react";
import type {
  SettingField,
  SettingsDeclaration,
} from "@synap-core/types/capability-manifest";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import {
  blankRow,
  choicesNote,
  fieldControl,
  folderAccessOf,
  folderLooksWrong,
  isComputerFolderDraft,
  problemsByField,
  settingUnit,
  type Draft,
  type DraftValue,
  type InstallConsent,
  type LocationTarget,
  type SettingsProblem,
} from "./model";

const CATALOGS = { en, fr };

export function ToolSettingsForm({
  declaration,
  draft,
  onChange,
  problems = [],
  firstInstall,
  consent,
  targets = [],
  isDisabled = false,
}: {
  declaration: SettingsDeclaration;
  draft: Draft;
  onChange: (key: string, value: DraftValue) => void;
  /** The pod's `INVALID_SETTINGS` problems from the last try. */
  problems?: readonly SettingsProblem[];
  /** The first install (a `choicesFrom` field has no list yet). */
  firstInstall: boolean;
  /** For a folder: what the tool may do there. */
  consent: Pick<InstallConsent, "folders"> | null;
  /** For a location: the person's computers (`forCapability.locationTargets`). */
  targets?: readonly LocationTarget[];
  isDisabled?: boolean;
}) {
  const t = useT(CATALOGS);
  const { byKey, whole } = problemsByField(declaration, problems);
  return (
    <div className="flex flex-col gap-3">
      {whole.length > 0 && (
        <div role="alert" className="rounded-lg bg-status-down/10 p-3">
          <p className="text-[12.5px] font-medium text-status-down">
            {t("form.problems")}
          </p>
          <ul className="mt-1 list-disc pl-5 text-[12px] text-foreground/75">
            {whole.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {declaration.fields.map((field) => (
        <SettingControl
          key={field.key}
          field={field}
          value={draft[field.key]}
          onChange={(v) => onChange(field.key, v)}
          problems={byKey[field.key] ?? []}
          firstInstall={firstInstall}
          access={
            field.type === "folder" ? folderAccessOf(consent, field.key) : null
          }
          targets={targets}
          isDisabled={isDisabled}
        />
      ))}
    </div>
  );
}

function SettingControl({
  field,
  value,
  onChange,
  problems,
  firstInstall,
  access,
  targets,
  isDisabled,
}: {
  field: SettingField;
  value: DraftValue | undefined;
  onChange: (value: DraftValue) => void;
  problems: string[];
  firstInstall: boolean;
  access: "r" | "rw" | null;
  targets: readonly LocationTarget[];
  isDisabled: boolean;
}) {
  const t = useT(CATALOGS);
  const control = fieldControl(field);
  const invalid = problems.length > 0;
  const error = invalid ? problems.join(" ") : undefined;
  const note = choicesNote(field, firstInstall);
  const lines = [
    field.description,
    note === "later" ? t("field.choicesLater") : null,
    note === "notYet" ? t("field.choicesNotYet") : null,
    field.default !== undefined &&
    control !== "switch" &&
    control !== "size" &&
    control !== "duration" &&
    !Array.isArray(field.default)
      ? t("field.default", { value: String(field.default) })
      : null,
  ].filter((l): l is string => !!l);
  const description = lines.length > 0 ? lines.join(" ") : undefined;
  const common = {
    size: "sm" as const,
    radius: "md" as const,
    variant: "bordered" as const,
    label: field.label,
    isRequired: field.required === true,
    isDisabled,
    isInvalid: invalid,
    errorMessage: error,
    className: "max-w-md",
  };
  const text = typeof value === "string" ? value : "";

  switch (control) {
    case "text":
    case "typedChoice":
      return (
        <Input
          {...common}
          description={description}
          value={text}
          onValueChange={onChange}
          autoComplete="off"
        />
      );
    case "number":
      return (
        <Input
          {...common}
          type="number"
          inputMode="decimal"
          description={description}
          min={field.min}
          max={field.max}
          step={field.integer ? 1 : undefined}
          value={text}
          onValueChange={onChange}
        />
      );
    case "folder": {
      const wrong = folderLooksWrong(value);
      return (
        <Input
          {...common}
          description={[
            description,
            access === "rw"
              ? t("field.folderRw")
              : access === "r"
                ? t("field.folderR")
                : null,
            t("field.folderRules"),
          ]
            .filter(Boolean)
            .join(" ")}
          placeholder="~/"
          value={text}
          onValueChange={onChange}
          autoComplete="off"
          spellCheck="false"
          isInvalid={invalid || wrong}
          errorMessage={error ?? (wrong ? t("field.folderWrong") : undefined)}
        />
      );
    }
    case "size":
    case "duration": {
      const unit = settingUnit(field) ?? "";
      const shown =
        control === "duration"
          ? t(
              unit === "seconds"
                ? "field.unit.seconds"
                : unit === "hours"
                  ? "field.unit.hours"
                  : "field.unit.minutes"
            )
          : unit;
      return (
        <Input
          {...common}
          type="number"
          inputMode="decimal"
          description={description}
          endContent={
            <span className="text-[12px] text-foreground/60">{shown}</span>
          }
          value={text}
          onValueChange={onChange}
        />
      );
    }
    case "computerFolder": {
      const loc = isComputerFolderDraft(value)
        ? value
        : { computerId: "", path: "" };
      return (
        <fieldset className="flex flex-col gap-2" data-setting={field.key}>
          <legend className="text-[12.5px] font-medium text-foreground">
            {field.label}
            {field.required ? " *" : ""}
          </legend>
          {description && (
            <p className="text-[12px] text-foreground/65">{description}</p>
          )}
          <Select
            size="sm"
            radius="md"
            variant="bordered"
            label={t("field.computer")}
            className="max-w-md"
            isDisabled={isDisabled}
            selectedKeys={loc.computerId ? [loc.computerId] : []}
            onSelectionChange={(keys) =>
              onChange({
                ...loc,
                computerId: Array.from(keys as Set<string>)[0] ?? "",
              })
            }
          >
            {targets.map((c) => (
              <SelectItem key={c.id}>
                {c.online
                  ? c.name
                  : t("field.computerOffline", { name: c.name })}
              </SelectItem>
            ))}
          </Select>
          <Input
            size="sm"
            radius="md"
            variant="bordered"
            label={t("field.folderOn")}
            className="max-w-md"
            placeholder="/data/"
            isDisabled={isDisabled}
            value={loc.path}
            onValueChange={(path) => onChange({ ...loc, path })}
            autoComplete="off"
            spellCheck="false"
          />
          {error && (
            <p role="alert" className="text-[12px] text-status-down">
              {error}
            </p>
          )}
        </fieldset>
      );
    }
    case "switch":
      return (
        <div className="flex flex-col gap-1" data-setting={field.key}>
          <Switch
            size="sm"
            isSelected={value === true}
            isDisabled={isDisabled}
            onValueChange={onChange}
          >
            <span className="text-[12.5px] text-foreground">{field.label}</span>
          </Switch>
          {description && (
            <p className="text-[12px] text-foreground/65">{description}</p>
          )}
          {error && (
            <p role="alert" className="text-[12px] text-status-down">
              {error}
            </p>
          )}
        </div>
      );
    case "choice":
      return (
        <Select
          {...common}
          description={description}
          selectedKeys={text ? [text] : []}
          onSelectionChange={(keys) => {
            const picked = Array.from(keys as Set<string>)[0];
            onChange(picked ?? "");
          }}
        >
          {(field.options ?? []).map((o) => (
            <SelectItem key={o.value}>{o.label ?? o.value}</SelectItem>
          ))}
        </Select>
      );
    case "choiceList":
      return (
        <Select
          {...common}
          selectionMode="multiple"
          description={
            [
              description,
              field.maxItems
                ? t("field.maxItems", { n: field.maxItems })
                : null,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          selectedKeys={Array.isArray(value) ? (value as string[]) : []}
          onSelectionChange={(keys) =>
            onChange(Array.from(keys as Set<string>))
          }
        >
          {(field.options ?? []).map((o) => (
            <SelectItem key={o.value}>{o.label ?? o.value}</SelectItem>
          ))}
        </Select>
      );
    case "typedChoiceList":
      return (
        <Textarea
          {...common}
          minRows={2}
          description={[description, t("field.onePerLine")]
            .filter(Boolean)
            .join(" ")}
          value={text}
          onValueChange={onChange}
        />
      );
    case "objectList":
      return (
        <ObjectList
          field={field}
          rows={
            Array.isArray(value)
              ? (value as Array<Record<string, string | boolean>>)
              : []
          }
          onChange={onChange}
          description={description}
          error={error}
          isDisabled={isDisabled}
        />
      );
  }
}

/** A list of small objects: one row of sub-field controls per item. */
function ObjectList({
  field,
  rows,
  onChange,
  description,
  error,
  isDisabled,
}: {
  field: SettingField;
  rows: Array<Record<string, string | boolean>>;
  onChange: (value: DraftValue) => void;
  description: string | undefined;
  error: string | undefined;
  isDisabled: boolean;
}) {
  const t = useT(CATALOGS);
  const subs = field.items?.type === "object" ? field.items.fields : [];
  const full = field.maxItems !== undefined && rows.length >= field.maxItems;
  const set = (i: number, key: string, v: string | boolean) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  return (
    <fieldset className="flex flex-col gap-2" data-setting={field.key}>
      <legend className="text-[12.5px] font-medium text-foreground">
        {field.label}
        {field.required ? " *" : ""}
      </legend>
      {description && (
        <p className="text-[12px] text-foreground/65">{description}</p>
      )}
      {rows.map((row, i) => (
        <div key={i} className="flex flex-wrap items-end gap-2">
          {subs.map((sub) =>
            sub.type === "boolean" ? (
              <Switch
                key={sub.key}
                size="sm"
                isSelected={row[sub.key] === true}
                isDisabled={isDisabled}
                onValueChange={(v) => set(i, sub.key, v)}
              >
                <span className="text-[12px]">{sub.label}</span>
              </Switch>
            ) : sub.type === "choice" ? (
              <Select
                key={sub.key}
                size="sm"
                radius="md"
                variant="bordered"
                label={sub.label}
                className="w-44"
                isDisabled={isDisabled}
                selectedKeys={row[sub.key] ? [String(row[sub.key])] : []}
                onSelectionChange={(keys) =>
                  set(i, sub.key, Array.from(keys as Set<string>)[0] ?? "")
                }
              >
                {(sub.options ?? []).map((o) => (
                  <SelectItem key={o.value}>{o.label ?? o.value}</SelectItem>
                ))}
              </Select>
            ) : (
              <Input
                key={sub.key}
                size="sm"
                radius="md"
                variant="bordered"
                label={sub.label}
                type={sub.type === "number" ? "number" : "text"}
                className="w-44"
                isDisabled={isDisabled}
                value={
                  typeof row[sub.key] === "string"
                    ? (row[sub.key] as string)
                    : ""
                }
                onValueChange={(v) => set(i, sub.key, v)}
              />
            )
          )}
          <Button
            size="sm"
            radius="md"
            variant="light"
            isIconOnly
            aria-label={t("field.removeRow")}
            isDisabled={isDisabled}
            onPress={() => onChange(rows.filter((_, j) => j !== i))}
          >
            <X size={14} />
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        radius="md"
        variant="flat"
        className="w-fit"
        startContent={<Plus size={14} />}
        isDisabled={isDisabled || full}
        onPress={() => onChange([...rows, blankRow(field)])}
      >
        {t("field.addRow")}
      </Button>
      {error && (
        <p role="alert" className="text-[12px] text-status-down">
          {error}
        </p>
      )}
    </fieldset>
  );
}
