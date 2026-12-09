"use client";

/**
 * A tool's settings as a form (decision 8023c577, step "fill the tool's
 * settings"), drawn from THE shared form vocabulary (wave d7da2a59, founder
 * decision 0cdd4dff): each setting is the field `settingsToFormSpec` makes of
 * it (`formRows`), and each form type has exactly ONE control here
 * (`CONTROLS`, a `satisfies Record<FormFieldType, …>` floor: a type added to
 * `FORM_FIELD_TYPES` does not build until it is drawn). Pod admin never maps
 * a setting type to a control itself.
 *
 * Interim, said plainly: the shared renderer (`DynamicForm`) cannot draw
 * here yet, because no renderer bundle can hand form values back to the
 * host (the frame contract carries reads and governed pod writes only; no
 * bundle cell draws a form). Until a form cell exists, these HeroUI
 * controls draw the shared vocabulary one-to-one; the card around them
 * (computer picker, consent, the button) is pod admin's own chrome.
 *
 * It holds no rule: a value is checked by the pod (`installations.request`
 * answers `INVALID_SETTINGS` with each problem by key). The early hints
 * (a folder or a location the pod will refuse, a size over the free space
 * where it applies) are read off the pod's own rules and reads.
 */

import {
  Autocomplete,
  AutocompleteItem,
  Button,
  Chip,
  Input,
  Select,
  SelectItem,
  Slider,
  Switch,
  Textarea,
} from "@heroui/react";
import { ChevronDown, ChevronUp, Plus, X } from "lucide-react";
import Link from "next/link";
import { useState, type ComponentType, type ReactNode } from "react";
import {
  locationPathProblem,
  settingsToFormSpec,
  type SettingField,
  type SettingsDeclaration,
} from "@synap-core/types/capability-manifest";
import {
  SIZE_UNIT_BYTES,
  type FormField,
  type FormFieldOption,
  type FormFieldType,
  type SizeUnit,
} from "@synap-core/types/form-spec";
import { formatBytes, formatRelative } from "@synap-core/types/value-format";
import {
  resolveDeviceStatusLabel,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import type { Locale } from "@synap-core/types/i18n";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { InlinePicture } from "../media/media-view";
import { en, fr } from "./copy";
import {
  blankRow,
  subFieldShown,
  choicesNote,
  folderAccessOf,
  folderHolding,
  folderKeys,
  folderLooksWrong,
  foldedKeys,
  formRows,
  freeSpaceFor,
  holdsMany,
  isComputerFolderDraft,
  problemsByField,
  sizeCeiling,
  unitFactor,
  type Draft,
  type DraftValue,
  type FormRow,
  type FreeSpace,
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
  targets,
  computerId = null,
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
  /**
   * The person's computers with their folders and free space
   * (`forCapability.locationTargets`). `null` = the pod did not read them:
   * said, never drawn as "no computer".
   */
  targets: readonly LocationTarget[] | null;
  /** The computer it installs on: where a size applies when no location says. */
  computerId?: string | null;
  isDisabled?: boolean;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const rows = formRows(declaration);
  const { byKey, whole } = problemsByField(declaration, problems);
  const ctx: FormContext = {
    firstInstall,
    consent,
    folders: folderKeys(declaration),
    defaults: settingsToFormSpec(declaration).initial,
    targets,
    free: freeSpaceFor(rows, draft, targets, computerId),
    isDisabled,
    locale,
  };
  // Over the card's control budget, what the tool sets by itself waits one
  // rung away (rule ui-composition §0.3); what needs the person stays, and
  // so does a folded row the pod refused. Latched when the form opens: a
  // row never vanishes while the person types.
  const [folded] = useState(() =>
    foldedKeys(rows, draft, ctx.free, ctx.defaults)
  );
  const [showAll, setShowAll] = useState(false);
  const keyOf = (r: FormRow) =>
    r.kind === "field" ? r.field.key : r.setting.key;
  const shown = showAll
    ? rows
    : rows.filter((r) => !folded.has(keyOf(r)) || !!byKey[keyOf(r)]);
  const hidden = rows.length - shown.length;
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
      {shown.map((row) => {
        if (row.kind === "objectList")
          return (
            <ObjectList
              key={row.setting.key}
              field={row.setting}
              rows={
                Array.isArray(draft[row.setting.key])
                  ? (draft[row.setting.key] as Array<
                      Record<string, string | boolean>
                    >)
                  : []
              }
              onChange={(v) => onChange(row.setting.key, v)}
              description={row.setting.description}
              error={byKey[row.setting.key]?.join(" ")}
              isDisabled={isDisabled}
            />
          );
        const Control = CONTROLS[row.field.type];
        return (
          <div key={row.field.key} data-setting={row.field.key}>
            <Control
              field={row.field}
              value={draft[row.field.key]}
              onChange={(v) => onChange(row.field.key, v)}
              problems={byKey[row.field.key] ?? []}
              ctx={ctx}
            />
          </div>
        );
      })}
      {(showAll ? folded.size > 0 : hidden > 0) && (
        <Button
          size="sm"
          radius="md"
          variant="light"
          className="w-fit"
          aria-expanded={showAll}
          startContent={
            showAll ? <ChevronUp size={14} /> : <ChevronDown size={14} />
          }
          onPress={() => setShowAll((v) => !v)}
        >
          {showAll ? t("form.fewer") : t("form.more", { n: hidden })}
        </Button>
      )}
    </div>
  );
}

// ── One control per form type ───────────────────────────────────────────────

interface FormContext {
  firstInstall: boolean;
  consent: Pick<InstallConsent, "folders"> | null;
  /** Keys whose text is a folder on the computer (its rules and access are said). */
  folders: ReadonlySet<string>;
  /** Each field's declared default (the mapping's `initial` with nothing kept). */
  defaults: Record<string, unknown>;
  targets: readonly LocationTarget[] | null;
  free: FreeSpace;
  isDisabled: boolean;
  locale: Locale;
}

interface ControlProps {
  field: FormField;
  value: DraftValue | undefined;
  onChange: (value: DraftValue) => void;
  /** The pod's problems with this field. */
  problems: string[];
  ctx: FormContext;
}

/**
 * Every control validates the ARIA way, never natively: the pod checks the
 * values (`INVALID_SETTINGS`), and a native constraint (a `max` read off a
 * disk that has since filled, a step a kept 1.5 GB misses, a custom
 * validity) would block every save of the form it sits in.
 */
const FIELD = {
  size: "sm" as const,
  radius: "md" as const,
  variant: "bordered" as const,
  className: "max-w-md",
  validationBehavior: "aria" as const,
};

/** The props every control's HeroUI field shares. */
function common({ field, problems, ctx }: ControlProps) {
  return {
    ...FIELD,
    label: field.label,
    isRequired: field.required === true,
    isDisabled: ctx.isDisabled,
    isInvalid: problems.length > 0,
    errorMessage: problems.length > 0 ? problems.join(" ") : undefined,
  };
}

/** The lines under a field: its help, the choices note, its default. */
function useDescription(
  { field, ctx }: ControlProps,
  extra: Array<string | null | undefined> = [],
  sayDefault = true
): string | undefined {
  const t = useT(CATALOGS);
  const note = choicesNote(field, ctx.firstInstall);
  const raw = ctx.defaults[field.key];
  // A choice's default is said by its option's label, never its stored value.
  const def =
    field.constraints?.options?.find((o) => o.value === raw)?.label ?? raw;
  const lines = [
    field.help,
    note === "later" ? t("field.choicesLater") : null,
    note === "notYet" ? t("field.choicesNotYet") : null,
    sayDefault &&
    def !== undefined &&
    def !== null &&
    typeof def !== "object" &&
    typeof def !== "boolean"
      ? t("field.default", { value: String(def) })
      : null,
    ...extra,
  ].filter((l): l is string => !!l);
  return lines.length > 0 ? lines.join(" ") : undefined;
}

const textOf = (v: DraftValue | undefined) => (typeof v === "string" ? v : "");

/** A size's unit as the byte formatter writes it in the reader's language (GB, Go). */
function sizeUnitLabel(field: FormField, locale: Locale): string {
  const unit = field.constraints?.unit;
  const bytes =
    unit && Object.hasOwn(SIZE_UNIT_BYTES, unit)
      ? SIZE_UNIT_BYTES[unit as SizeUnit]
      : null;
  return bytes
    ? formatBytes(bytes, { locale }).replace(/^[\d.,\s]+/, "")
    : (unit ?? "");
}

/** A one-line text; a folder setting says what the tool may do there and its rules. */
function textControl(
  inputType: "text" | "url" | "email" | "tel" | "date" | "password"
) {
  return function TextControl(props: ControlProps) {
    const t = useT(CATALOGS);
    const { field, value, onChange, ctx } = props;
    const folder = ctx.folders.has(field.key);
    const access = folder ? folderAccessOf(ctx.consent, field.key) : null;
    const description = useDescription(props, [
      access === "rw" ? t("field.folderRw") : null,
      access === "r" ? t("field.folderR") : null,
      folder ? t("field.folderRules") : null,
    ]);
    const base = common(props);
    const wrong = folder && folderLooksWrong(value);
    return (
      <Input
        {...base}
        type={inputType}
        description={description}
        placeholder={folder ? "~/" : undefined}
        value={textOf(value)}
        onValueChange={onChange}
        autoComplete="off"
        spellCheck={folder ? "false" : undefined}
        isInvalid={base.isInvalid || wrong}
        errorMessage={
          base.errorMessage ?? (wrong ? t("field.folderWrong") : undefined)
        }
      />
    );
  };
}

/** A plain one-line text (and a typed choice, until the computer's list is offered). */
const TextControl = textControl("text");

function LongTextControl(props: ControlProps) {
  const description = useDescription(props);
  return (
    <Textarea
      {...common(props)}
      minRows={2}
      description={description}
      value={textOf(props.value)}
      onValueChange={props.onChange}
    />
  );
}

function NumberControl(props: ControlProps) {
  const { field } = props;
  const description = useDescription(props);
  return (
    <Input
      {...common(props)}
      type="number"
      inputMode="decimal"
      description={description}
      min={field.constraints?.min}
      max={field.constraints?.max}
      step="any"
      value={textOf(props.value)}
      onValueChange={props.onChange}
    />
  );
}

function SwitchControl(props: ControlProps) {
  const { field, value, onChange, problems, ctx } = props;
  const description = useDescription(props, [], false);
  return (
    <div className="flex flex-col gap-1">
      <Switch
        size="sm"
        isSelected={value === true}
        isDisabled={ctx.isDisabled}
        onValueChange={onChange}
      >
        <span className="text-[12.5px] text-foreground">{field.label}</span>
      </Switch>
      {description && (
        <p className="text-[12px] text-foreground/65">{description}</p>
      )}
      <FieldError problems={problems} />
    </div>
  );
}

/** One choice: among its options, else typed (the computer lists them once installed). */
function EnumControl(props: ControlProps) {
  const options = props.field.constraints?.options;
  const description = useDescription(props);
  if (!options) return <TextControl {...props} />;
  const text = textOf(props.value);
  return (
    <Select
      {...common(props)}
      description={description}
      selectedKeys={text ? [text] : []}
      onSelectionChange={(keys) =>
        props.onChange(Array.from(keys as Set<string>)[0] ?? "")
      }
    >
      {options.map((o) => (
        <SelectItem key={o.value}>
          {optionLabel(props.field, o, props.ctx)}
        </SelectItem>
      ))}
    </Select>
  );
}

/**
 * An option's words: its declared label; a status or a priority with none
 * reads through the vocabulary door, any other value as it is.
 */
function optionLabel(
  field: FormField,
  o: FormFieldOption,
  ctx: FormContext
): string {
  if (o.label) return o.label;
  return field.type === "status" || field.type === "priority"
    ? resolveStatusLabel(o.value, ctx.locale)
    : o.value;
}

const listOf = (v: DraftValue | undefined): string[] =>
  Array.isArray(v) ? (v as unknown[]).map(String) : [];

/** Several choices: among its options, else typed values. */
function TagsControl(props: ControlProps) {
  const t = useT(CATALOGS);
  const { field } = props;
  const options = field.constraints?.options;
  const max = field.constraints?.maxItems;
  const description = useDescription(
    props,
    [max ? t("field.maxItems", { n: max }) : null],
    false
  );
  if (!options) return <TypedValues {...props} description={description} />;
  return (
    <Select
      {...common(props)}
      selectionMode="multiple"
      description={description}
      selectedKeys={listOf(props.value)}
      onSelectionChange={(keys) =>
        props.onChange(Array.from(keys as Set<string>).slice(0, max ?? 100))
      }
    >
      {options.map((o) => (
        <SelectItem key={o.value}>{o.label ?? o.value}</SelectItem>
      ))}
    </Select>
  );
}

/** An app's picture through the one image door (`InlinePicture`), else its initial. */
function AppIcon({ option }: { option: FormFieldOption | undefined }) {
  const name = option?.label ?? option?.value ?? "?";
  return (
    <InlinePicture
      value={option?.icon}
      edge={16}
      className="size-4 shrink-0 rounded-[4px]"
      fallback={
        <span
          aria-hidden
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-foreground/10 text-[10px] font-medium text-foreground/70"
        >
          {(Array.from(name)[0] ?? "?").toUpperCase()}
        </span>
      }
    />
  );
}

/**
 * An app, or several: a searchable pick among its options with their icons
 * (the picked ones as chips). Its choices read from the computer
 * (`choicesFrom`) are not offered yet: typed, with the note.
 */
function AppControl(props: ControlProps) {
  const t = useT(CATALOGS);
  const { field, value, onChange, ctx } = props;
  const options = field.constraints?.options;
  const many = holdsMany(field);
  const max = field.constraints?.maxItems;
  const description = useDescription(
    props,
    [many && max ? t("field.maxItems", { n: max }) : null],
    !many
  );
  const [query, setQuery] = useState("");
  if (!options) {
    if (many) return <TypedValues {...props} description={description} />;
    return <TextControl {...props} />;
  }
  const byValue = new Map(options.map((o) => [o.value, o]));
  const nameOf = (v: string) => byValue.get(v)?.label ?? v;
  if (!many) {
    const picked = textOf(value);
    return (
      <Autocomplete
        {...common(props)}
        description={description}
        selectedKey={picked || null}
        startContent={picked ? <AppIcon option={byValue.get(picked)} /> : null}
        onSelectionChange={(key) => onChange(key === null ? "" : String(key))}
        listboxProps={{ emptyContent: t("field.noMatch") }}
      >
        {options.map((o) => (
          <AutocompleteItem
            key={o.value}
            textValue={o.label ?? o.value}
            startContent={<AppIcon option={o} />}
          >
            {o.label ?? o.value}
          </AutocompleteItem>
        ))}
      </Autocomplete>
    );
  }
  const picked = listOf(value);
  const full = max !== undefined && picked.length >= max;
  const left = options.filter((o) => !picked.includes(o.value));
  return (
    <fieldset className="flex flex-col gap-2">
      <Legend field={field} />
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {picked.map((v) => (
            <Chip
              key={v}
              size="sm"
              variant="flat"
              startContent={<AppIcon option={byValue.get(v)} />}
              onClose={
                ctx.isDisabled
                  ? undefined
                  : () => onChange(picked.filter((p) => p !== v))
              }
            >
              {nameOf(v)}
            </Chip>
          ))}
        </div>
      )}
      <Autocomplete
        {...FIELD}
        aria-label={t("field.addApp")}
        placeholder={t("field.addApp")}
        isDisabled={ctx.isDisabled || full}
        inputValue={query}
        onInputChange={setQuery}
        selectedKey={null}
        onSelectionChange={(key) => {
          if (key === null) return;
          onChange([...picked, String(key)]);
          setQuery("");
        }}
        listboxProps={{ emptyContent: t("field.noMatch") }}
      >
        {left.map((o) => (
          <AutocompleteItem
            key={o.value}
            textValue={o.label ?? o.value}
            startContent={<AppIcon option={o} />}
          >
            {o.label ?? o.value}
          </AutocompleteItem>
        ))}
      </Autocomplete>
      {description && (
        <p className="text-[12px] text-foreground/65">{description}</p>
      )}
      <FieldError problems={props.problems} />
    </fieldset>
  );
}

/** Several typed values (the computer's list is not offered yet): chips, and a line to add one. */
function TypedValues(
  props: ControlProps & { description: string | undefined }
) {
  const t = useT(CATALOGS);
  const { field, value, onChange, ctx, description } = props;
  const [typed, setTyped] = useState("");
  const values = listOf(value);
  const max = field.constraints?.maxItems;
  const full = max !== undefined && values.length >= max;
  const add = () => {
    const v = typed.trim();
    if (!v || full) return;
    if (!values.includes(v)) onChange([...values, v]);
    setTyped("");
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <Legend field={field} />
      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {values.map((v) => (
            <Chip
              key={v}
              size="sm"
              variant="flat"
              onClose={
                ctx.isDisabled
                  ? undefined
                  : () => onChange(values.filter((x) => x !== v))
              }
            >
              {v}
            </Chip>
          ))}
        </div>
      )}
      <Input
        {...FIELD}
        aria-label={field.label}
        placeholder={t("field.addValue")}
        isDisabled={ctx.isDisabled || full}
        value={typed}
        onValueChange={setTyped}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add();
          }
        }}
        onBlur={add}
        autoComplete="off"
        spellCheck="false"
      />
      {description && (
        <p className="text-[12px] text-foreground/65">{description}</p>
      )}
      <FieldError problems={props.problems} />
    </fieldset>
  );
}

/**
 * A size: a slider and a number in the declared unit (the value is bytes),
 * the slider's end the declared max capped by the free space where it
 * applies (`boundBy: "freeSpace"`); where that free space is said.
 */
function SizeControl(props: ControlProps) {
  const t = useT(CATALOGS);
  const { field, value, onChange, ctx } = props;
  const unit = sizeUnitLabel(field, ctx.locale);
  const bound = field.constraints?.boundBy === "freeSpace";
  const ceiling = sizeCeiling(field, ctx.free);
  const floor = +((field.constraints?.min ?? 0) / unitFactor(field)).toFixed(3);
  const typed = Number(textOf(value));
  const free = ctx.free.state === "known" ? ctx.free : null;
  const freeText = free
    ? formatBytes(free.freeBytes, { locale: ctx.locale })
    : "";
  // Over the free space is a warning, never a block: only for a size bound
  // by it, and with no native `max` (a kept value may predate a full disk).
  const over =
    bound &&
    !!free &&
    textOf(value).trim() !== "" &&
    typed * unitFactor(field) > free.freeBytes;
  const description = useDescription(
    props,
    bound
      ? [
          free
            ? t("field.freeOn", {
                free: freeText,
                path: free.path,
                computer: free.computerName,
                when: formatRelative(free.checkedAt, Date.now(), {
                  locale: ctx.locale,
                }),
              })
            : ctx.free.state === "unread"
              ? t("field.computersUnread")
              : t("field.freeUnknown"),
        ]
      : [],
    false
  );
  const base = common(props);
  const step = ceiling !== null && ceiling - floor >= 20 ? 1 : 0.1;
  return (
    <div className="flex max-w-md flex-col gap-2">
      <Input
        {...base}
        type="number"
        inputMode="decimal"
        description={description}
        classNames={{ description: "break-words" }}
        min={floor}
        step="any"
        endContent={
          <span className="text-[12px] text-foreground/60">{unit}</span>
        }
        value={textOf(value)}
        onValueChange={onChange}
        isInvalid={base.isInvalid || over}
        errorMessage={
          base.errorMessage ??
          (over ? t("field.overFree", { free: freeText }) : undefined)
        }
      />
      {ceiling !== null && ceiling > floor && (
        <Slider
          size="sm"
          aria-label={field.label}
          minValue={floor}
          maxValue={ceiling}
          step={step}
          isDisabled={ctx.isDisabled}
          value={
            Number.isFinite(typed)
              ? Math.min(Math.max(typed, floor), ceiling)
              : floor
          }
          onChange={(v) => onChange(String(Array.isArray(v) ? v[0] : v))}
          getValue={(v) => `${Array.isArray(v) ? v[0] : v} ${unit}`}
        />
      )}
    </div>
  );
}

/** A duration: a number in the declared unit (the value is seconds). */
function DurationControl(props: ControlProps) {
  const t = useT(CATALOGS);
  const { field } = props;
  const unit = field.constraints?.unit;
  const shown = t(
    unit === "seconds"
      ? "field.unit.seconds"
      : unit === "hours"
        ? "field.unit.hours"
        : "field.unit.minutes"
  );
  const factor = unitFactor(field);
  const description = useDescription(props, [], false);
  return (
    <Input
      {...common(props)}
      type="number"
      inputMode="decimal"
      description={description}
      min={
        field.constraints?.min !== undefined
          ? +(field.constraints.min / factor).toFixed(3)
          : undefined
      }
      max={
        field.constraints?.max !== undefined
          ? +(field.constraints.max / factor).toFixed(3)
          : undefined
      }
      step="any"
      endContent={
        <span className="text-[12px] text-foreground/60">{shown}</span>
      }
      value={textOf(props.value)}
      onValueChange={props.onChange}
    />
  );
}

/**
 * A location: one of the person's computers (online or offline, through the
 * vocabulary door) and a folder on it, with the folder rules of that
 * computer's system and the free space of that folder when it was checked.
 * Computers not read is said, never drawn as "no computer".
 */
function ComputerFolderControl(props: ControlProps) {
  const t = useT(CATALOGS);
  const { field, value, onChange, problems, ctx } = props;
  const loc = isComputerFolderDraft(value)
    ? value
    : { computerId: "", path: "" };
  const description = useDescription(props, [], false);
  const targets = ctx.targets;
  const target = targets?.find((c) => c.id === loc.computerId) ?? null;
  const pathProblem =
    target && loc.path.trim() !== ""
      ? locationPathProblem(loc.path.trim(), target.os)
      : null;
  const known = target && !pathProblem ? folderHolding(target, loc.path) : null;
  return (
    <fieldset className="flex flex-col gap-2">
      <Legend field={field} />
      {description && (
        <p className="text-[12px] text-foreground/65">{description}</p>
      )}
      {targets === null ? (
        <p role="alert" className="text-[12px] text-status-down">
          {t("field.computersUnread")}
        </p>
      ) : targets.length === 0 ? (
        <p className="text-[12px] text-foreground/65">
          {t("field.noComputers")}{" "}
          <Link
            href="/my-devices"
            className="font-medium text-primary hover:underline"
          >
            {t("install.openComputers")}
          </Link>
        </p>
      ) : (
        <>
          <Select
            {...FIELD}
            label={t("field.computer")}
            isDisabled={ctx.isDisabled}
            selectedKeys={loc.computerId ? [loc.computerId] : []}
            onSelectionChange={(keys) =>
              onChange({
                ...loc,
                computerId: Array.from(keys as Set<string>)[0] ?? "",
              })
            }
          >
            {targets.map((c) => (
              <SelectItem
                key={c.id}
                textValue={c.name}
                description={resolveDeviceStatusLabel(
                  c.online ? "online" : "offline",
                  { locale: ctx.locale }
                )}
              >
                {c.name}
              </SelectItem>
            ))}
          </Select>
          <Input
            {...FIELD}
            label={t("field.folderOn")}
            placeholder="/data/"
            isDisabled={ctx.isDisabled || !loc.computerId}
            description={[
              t("field.locationRules"),
              known
                ? t("field.freeOn", {
                    free: formatBytes(known.freeBytes!, { locale: ctx.locale }),
                    path: known.path,
                    computer: target!.name,
                    when: formatRelative(known.checkedAt, Date.now(), {
                      locale: ctx.locale,
                    }),
                  })
                : target && loc.path.trim() && !pathProblem
                  ? t("field.freeUnknown")
                  : null,
            ]
              .filter(Boolean)
              .join(" ")}
            classNames={{ description: "break-words" }}
            isInvalid={!!pathProblem}
            errorMessage={pathProblem ? t("field.locationWrong") : undefined}
            value={loc.path}
            onValueChange={(path) => onChange({ ...loc, path })}
            autoComplete="off"
            spellCheck="false"
          />
        </>
      )}
      <FieldError problems={problems} />
    </fieldset>
  );
}

/**
 * THE floor: one control per member of the shared form vocabulary. A type
 * no tool setting maps to today (`settingsToFormSpec`) still has its
 * nearest control, so the table is whole and a new type fails the build.
 */
export const CONTROLS = {
  text: TextControl,
  number: NumberControl,
  boolean: SwitchControl,
  date: textControl("date"),
  enum: EnumControl,
  status: EnumControl,
  priority: EnumControl,
  person: TextControl,
  tags: TagsControl,
  url: textControl("url"),
  email: textControl("email"),
  phone: textControl("tel"),
  currency: NumberControl,
  rating: NumberControl,
  "entity-link": TextControl,
  richtext: LongTextControl,
  secret: textControl("password"),
  size: SizeControl,
  duration: DurationControl,
  app: AppControl,
  "computer-folder": ComputerFolderControl,
} satisfies Record<FormFieldType, ComponentType<ControlProps>>;

function Legend({ field }: { field: { label: string; required?: boolean } }) {
  return (
    <legend className="text-[12.5px] font-medium text-foreground">
      {field.label}
      {field.required ? " *" : ""}
    </legend>
  );
}

function FieldError({ problems }: { problems: readonly string[] }): ReactNode {
  if (problems.length === 0) return null;
  return (
    <p role="alert" className="text-[12px] text-status-down">
      {problems.join(" ")}
    </p>
  );
}

/**
 * A list of small objects: one row of sub-field controls per item. The one
 * setting shape the flat form vocabulary does not carry (`unmapped` of
 * `settingsToFormSpec`); kept editable here so nothing a person could set
 * before is lost.
 */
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
      <Legend field={field} />
      {description && (
        <p className="text-[12px] text-foreground/65">{description}</p>
      )}
      {rows.map((row, i) => (
        <div key={i} className="flex flex-wrap items-end gap-2">
          {subs
            .filter((sub) => subFieldShown(sub, row, subs))
            .map((sub) =>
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
              ) : (sub.type === "choice" || sub.type === "app") &&
                sub.options ? (
                <Select
                  key={sub.key}
                  size="sm"
                  radius="md"
                  variant="bordered"
                  label={sub.label}
                  className="w-44"
                  validationBehavior="aria"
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
                  step={sub.type === "number" ? "any" : undefined}
                  validationBehavior="aria"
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
