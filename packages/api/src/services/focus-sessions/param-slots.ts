/**
 * The OWED SLOT the missing required params become on a session (ONE question
 * per playbook, plan aad5dabc S7) — ONE shape for
 * every door that mints it: `createFocusSession` (a template's params, or a
 * TRACK's method params passed by `startStageSession`), the
 * `focus_session/create` approval executor (the same track params, re-read at
 * approval), the run funnel (`instantiateSessionRow`) and `followPlaybook`.
 * Each passes its own `circumstance` sentence; the shape is shared.
 *
 * The slot carries the param's typed ASK (`playbookParamAsk`,
 * `@synap-core/types/ask` — the same type map the web run form uses) and its
 * machine name (`paramName`; a form's fields are keyed by theirs), so answering it through the ONE answer door
 * writes the value into `metadata.params` ({@link paramValueFromAnswer}).
 *
 * ONLY FOR WORK A PERSON STARTED (founder decision E3, 2026-10-27). When an
 * agent or an automation launched the session or run from a playbook (a
 * TRACK's method params stay owed: they are the person's own answers on their
 * goal, which no agent door can supply), the missing param goes
 * back to that launcher as a refusal ({@link missingParamsRefusal}; the run
 * doors throw `PlaybookParamsError` with `onMissingRequired: "refuse"`), never
 * as a slot in the person's Needs you: the launcher was given the job of
 * supplying it. The follow door holds the same rule since decision a93a7086
 * Q4 (founder, 8 Dec 2026): an agent's follow is refused, a person's owes.
 *
 * RETIRED WHEN THE VALUE ARRIVES (decision a93a7086 Q4, finding 08c8dd19): a
 * value given by another door (a re-follow's params, the goal's params, an
 * answer to a sibling slot) retires the slot still asking for it
 * ({@link retireSuppliedParamSlots}, `param_supplied`).
 */

import type {
  ExpectedOutput,
  OutputRetiredReason,
  PlaybookParam,
  PlaybookParamType,
  SlotAnswerValue,
} from "@synap/playbooks";
import {
  validatePlaybookParams,
  describeParamTypeError,
  isAbsentParamValue,
} from "@synap/playbooks";
import { PARAM_SLOT_KIND } from "@synap-core/types/focus-sessions";
import { deliverableOwedBy } from "@synap-core/types/units";
import {
  ASK_LIMITS,
  isCredentialFieldName,
  isDeclinedValue,
  playbookParamAsk,
  playbookParamField,
  type DynamicFormField,
} from "@synap-core/types/ask";

/** How the run came to be without the value — the `why`'s last sentence. */
export const PARAM_SLOT_CIRCUMSTANCE = {
  started: "Nobody supplied it when this session was started.",
  run: "Nobody supplied it, so the run started without it.",
  followed: "Nobody supplied it when this session began following it.",
} as const;

/** A param the context answered, and its value: pre-filled, never asked. */
export interface InferredParam {
  param: PlaybookParam;
  value: unknown;
}

/** The value a form field can open with, or undefined when it cannot. */
function initialOf(value: unknown): DynamicFormField["initial"] {
  if (typeof value === "string") {
    return value.length <= 2_000 ? value : undefined;
  }
  return typeof value === "number" || typeof value === "boolean"
    ? value
    : undefined;
}

/**
 * The slots for the missing params: at most ONE question (plan aad5dabc S7).
 *
 *  - nothing missing → nothing asked, whatever was inferred;
 *  - one missing and nothing inferred → its own typed ask (a tap for a choice);
 *  - else → one form: the missing params, then the inferred ones pre-filled.
 *
 * A credential param is never a form field: it keeps its own plain slot.
 */
export function paramOwedSlots(
  missing: readonly PlaybookParam[],
  /** What needs the value — the playbook's or the track's name. */
  sourceName: string,
  owedAt: string,
  circumstance: string = PARAM_SLOT_CIRCUMSTANCE.started,
  inferred: readonly InferredParam[] = []
): ExpectedOutput[] {
  const askable = missing.filter((p) => playbookParamAsk(p) !== null);
  const known = inferred.flatMap(({ param, value }) => {
    const initial = initialOf(value);
    return initial === undefined || playbookParamAsk(param) === null
      ? []
      : [
          {
            ...playbookParamField(param),
            required: param.required === true,
            initial,
          },
        ];
  });
  if (askable.length === 0 || askable.length + known.length === 1) {
    return singleParamSlots(missing, sourceName, owedAt, circumstance);
  }
  const names = askable.map((p) => `"${p.label?.trim() || p.name}"`).join(", ");
  return [
    {
      kind: PARAM_SLOT_KIND,
      label:
        askable.length === 1
          ? `Answer: ${askable[0]!.label?.trim() || askable[0]!.name}`
          : `Inputs for ${sourceName}`,
      owner: "human" as const,
      blockedReason: "decision" as const,
      why: `"${sourceName}" needs ${names}. ${circumstance}`,
      owedSince: owedAt,
      // The first one still asked: what the readers tell a param slot by.
      paramName: askable[0]!.name,
      ask: {
        mode: "form" as const,
        form: {
          fields: [...askable.map(playbookParamField), ...known].slice(
            0,
            ASK_LIMITS.formFieldsMax
          ),
        },
      },
    },
    ...singleParamSlots(
      missing.filter((p) => !askable.includes(p)),
      sourceName,
      owedAt,
      circumstance
    ),
  ];
}

function singleParamSlots(
  missing: readonly PlaybookParam[],
  sourceName: string,
  owedAt: string,
  circumstance: string
): ExpectedOutput[] {
  return missing.map((p) => {
    const ask = playbookParamAsk(p);
    return {
      kind: PARAM_SLOT_KIND,
      label: `Answer: ${p.label?.trim() || p.name}`,
      owner: "human" as const,
      // `decision` is the honest blocker: there is nothing to BUILD to remove
      // it (no credential to mint, no rule to write, no tool to install) — a
      // person has to choose a value. See BLOCKED_REASONS.
      blockedReason: "decision" as const,
      why: `"${sourceName}" needs a value for "${p.label?.trim() || p.name}"${
        p.options?.length
          ? ` (one of ${p.options.map((o) => `"${o}"`).join(", ")})`
          : ` (${p.type})`
      }. ${circumstance}`,
      owedSince: owedAt,
      paramName: p.name,
      ...(ask ? { ask } : {}),
    };
  });
}

/**
 * The refusal an AGENT gets instead of a param slot (E3): what is missing, by
 * name and type, and that nothing was started (a start) or changed (a follow).
 * Same naming as the slot's `why`.
 */
export function missingParamsRefusal(
  missing: readonly PlaybookParam[],
  /** What needs the values — the playbook's or the track's name. */
  sourceName: string,
  /** The door refusing: a start, or a follow of a live session (Q4). */
  door: "start" | "follow" = "start"
): string {
  const named = missing
    .map(
      (p) =>
        `"${p.name}"${
          p.options?.length
            ? ` (one of ${p.options.map((o) => `"${o}"`).join(", ")})`
            : ` (${p.type})`
        }`
    )
    .join(", ");
  const them = missing.length === 1 ? "it" : "them";
  return door === "follow"
    ? `"${sourceName}" needs ${named}. Nothing was changed: pass ${them} in params with followPlaybookId and follow again.`
    : `"${sourceName}" needs ${named}. Nothing was started: pass ${them} in params and start again.`;
}

/**
 * How to come by the record a playbook starts on: ONE wording, for the start
 * that refuses without it and for the next step of a goal, which says it before
 * (`tracks/goal-next-steps.ts`). `role`: the kind is a role a record wears.
 */
export function recordFirstWords(record: {
  kind: string;
  role: boolean;
  /** For a role: the only kinds that may wear it; empty = any. */
  wornBy?: readonly string[] | null;
  /** Where the work is: unfiled, the next reading would miss it again. */
  projectId?: string | null;
  /**
   * The work is in a goal, which lists and counts only what is filed in its
   * project: a record from elsewhere goes in there too.
   */
  inGoal?: boolean;
}): string {
  const filed = record.projectId ? `, projectId ${record.projectId}` : "";
  const worn = record.wornBy?.length
    ? ` with profileSlug ${record.wornBy.map((k) => `"${k}"`).join(" or ")}`
    : "";
  const make = record.role
    ? `make it from what the person told you and give it the role "${record.kind}" (synap_create_entity${worn}${filed}, then synap_attach_facet)`
    : `make it from what the person told you (synap_create_entity, profileSlug "${record.kind}"${filed})`;
  const too =
    record.inGoal && record.projectId
      ? `, filed into this project too (synap_file_into_project, projectId ${record.projectId})`
      : "";
  return `Use one that fits from elsewhere in the pod${too}, else ${make}; then start with its id as subjectEntityId.`;
}

/**
 * The words an AGENT gets when its start names no record for a playbook that
 * works on one: what it is and how to come by it. "guide" (entity) alone told
 * it neither. It says none was NAMED: a start does not look for one.
 */
export function missingRecordRefusal(
  record: Parameters<typeof recordFirstWords>[0] & { label: string },
  /** What it needs besides, to be given in params. */
  others: readonly PlaybookParam[],
  sourceName: string
): string {
  const also =
    others.length > 0
      ? ` It also needs ${others.map((p) => `"${p.name}" (${p.type})`).join(", ")}, in params.`
      : "";
  return `"${sourceName}" works on one ${record.label}, and none was named. Nothing was started. ${recordFirstWords(record)}${also}`;
}

/**
 * The words an AGENT gets when the record its start names is not of the kind
 * the playbook works on: what each is, and how to go on.
 */
export function wrongRecordRefusal(
  record: Parameters<typeof recordFirstWords>[0] & { label: string },
  /** What the named record is: its kind, that kind's parents, its roles. */
  actual: readonly string[],
  sourceName: string
): string {
  const mayWear =
    record.role &&
    (!record.wornBy?.length || record.wornBy.some((k) => actual.includes(k)));
  const other = recordFirstWords(record);
  return `"${sourceName}" works on one ${record.label}, and the record you named is a "${actual[0]}". Nothing was started. ${
    mayWear
      ? `If it is one, give it the role "${record.kind}" (synap_attach_facet) and start again. If not, ${other.charAt(0).toLowerCase()}${other.slice(1)}`
      : other
  }`;
}

/**
 * The declared params still written as a PLACEHOLDER (`{name}` or
 * `@{arg:name}`) in the text a run reads: its goal, title or rendered prompt.
 * A placeholder left in is a run that starts reading "about {count} accounts"
 * (live: two prospect-list runs, sessions a43c5ed9 and d3cae694, then asked the
 * person to confirm the agent's guess). `{{mustache}}` is another grammar and
 * never counts.
 */
export function unfilledPlaceholders(
  texts: ReadonlyArray<string | null | undefined>,
  declared: readonly PlaybookParam[]
): PlaybookParam[] {
  const text = texts.filter((t): t is string => !!t).join("\n");
  if (!text.includes("{")) return [];
  return declared.filter((p) => {
    const name = p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(
      `(?<!\\{)\\{${name}\\}(?!\\})|@\\{arg:${name}(?::[^}]*)?\\}`
    ).test(text);
  });
}

/**
 * The goal text a run reads: the template, or an OVERRIDE the caller handed
 * over. An override still holding one of the playbook's own `{param}` /
 * `@{arg:param}` placeholders was "resolved" by another grammar and nothing
 * rendered it, so it is rendered here with the run's values; an override with
 * none is used as it is. ONE rule for the run funnel (`instantiateSession`)
 * and the generate door (`generate-run`): `render` is the caller's own
 * `resolveGoal(text, values, playbookId)`.
 */
export function resolveGoalOverride(
  override: string | null | undefined,
  template: string,
  declared: readonly PlaybookParam[],
  render: (text: string) => string
): string {
  if (override == null) return render(template);
  return unfilledPlaceholders([override], declared).length > 0
    ? render(override)
    : override;
}

/**
 * The refusal for a start whose goal or title still holds `{input}`: which
 * input, and how to give it. Same voice as {@link missingParamsRefusal}.
 */
export function unfilledPlaceholderRefusal(
  found: readonly PlaybookParam[],
  sourceName: string,
  door: "start" | "follow" = "start"
): string {
  const named = found.map((p) => `{${p.name}}`).join(", ");
  const them = found.length === 1 ? "it" : "them";
  return door === "follow"
    ? `"${sourceName}": the goal still reads ${named}. Nothing was changed: write the value in the goal (synap_update_session goal), pass ${them} in params, and follow again.`
    : `"${sourceName}": the goal still reads ${named}. Nothing was started: write the value in the goal, pass ${them} in params, and start again.`;
}

/**
 * The params a slot still asks the person for: its form's fields that open
 * empty, else its one `paramName`. Empty when it asks nothing any more. Pure.
 */
export function askedParamNames(
  slot: ExpectedOutput | null | undefined
): string[] {
  if (
    !slot ||
    typeof slot !== "object" ||
    slot.kind !== PARAM_SLOT_KIND ||
    !slot.paramName ||
    slot.answer != null ||
    deliverableOwedBy(slot) !== "you"
  ) {
    return [];
  }
  const fields = slot.ask?.mode === "form" ? slot.ask.form.fields : [];
  return fields.length > 1
    ? fields.filter((f) => f.initial === undefined).map((f) => f.key)
    : [slot.paramName];
}

/**
 * The param slots still asking the person for a value that has now ARRIVED,
 * stamped retired `param_supplied` (decision a93a7086 Q4, finding 08c8dd19).
 * `supplied` names the params that now hold a value, whatever door wrote it.
 *
 * A form asking for several drops the ones that arrived and retires with the
 * last. Only a slot the person still owes (`deliverableOwedBy`) and never answered:
 * an answered one keeps its answer, a done or retired one is history. A
 * retirement, never a delete and never `done` (nobody answered THIS card), so
 * clearing the two stamps puts it back. Pure; `null` = nothing to retire.
 */
export function retireSuppliedParamSlots(
  outputs: readonly ExpectedOutput[],
  supplied: Iterable<string>,
  now: Date = new Date()
): ExpectedOutput[] | null {
  const names = new Set(supplied);
  if (names.size === 0) return null;
  const at = now.toISOString();
  let changed = false;
  const next = outputs.map((o) => {
    const asked = askedParamNames(o);
    const left = asked.filter((name) => !names.has(name));
    if (left.length === asked.length) return o;
    changed = true;
    if (left.length > 0 && o.ask?.mode === "form") {
      return {
        ...o,
        paramName: left[0]!,
        ask: {
          ...o.ask,
          form: {
            ...o.ask.form,
            fields: o.ask.form.fields.filter(
              (f) => !asked.includes(f.key) || left.includes(f.key)
            ),
          },
        },
      };
    }
    return {
      ...o,
      retiredAt: at,
      retiredReason: "param_supplied" as const satisfies OutputRetiredReason,
    };
  });
  return changed ? next : null;
}

/** The names in a params bag that hold a value (an empty string is none). Pure. */
export function suppliedParamNames(params: unknown): string[] {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return [];
  }
  return Object.entries(params as Record<string, unknown>)
    .filter(([, v]) => !isAbsentParamValue(v))
    .map(([k]) => k);
}

/**
 * The param type a param slot's ASK was minted from — the inverse of
 * `playbookParamAsk`, so the answer is coerced by the SAME rule the run
 * funnel applies (`validatePlaybookParams`) without re-reading the playbook
 * (a track's params live on its pinned snapshot, a follow's on the playbook).
 */
function paramTypeOfAsk(ask: ExpectedOutput["ask"]): {
  type: PlaybookParamType;
  options?: string[];
} {
  if (ask?.mode === "confirm") return { type: "boolean" };
  if (ask?.mode === "choose") {
    return {
      type: "choice",
      options: ask.options.map((o) => o.value ?? o.label),
    };
  }
  return paramTypeOfField(
    ask?.mode === "form" ? ask.form.fields[0] : undefined
  );
}

function paramTypeOfField(field: DynamicFormField | undefined): {
  type: PlaybookParamType;
  options?: string[];
} {
  switch (field?.type) {
    case "number":
      return { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "entity-link":
      return { type: "entity" };
    case "enum":
      return { type: "choice", options: field.constraints?.enum ?? [] };
    default:
      return { type: "text" };
  }
}

export type ParamAnswer =
  | { status: "none" }
  | { status: "value"; values: Record<string, unknown> }
  | { status: "invalid"; message: string };

/**
 * The values an answer writes into `metadata.params`, for a param slot (one,
 * or each field of its form). Pure.
 *
 * `none` — not a param slot, or one filed before `paramName` existed: the
 * answer is recorded as words and writes no param. `invalid` — the answer
 * cannot be read as the param's type (the answer door refuses it before
 * anything is posted).
 */
export function paramValueFromAnswer(
  slot: ExpectedOutput,
  value: SlotAnswerValue | undefined,
  text: string
): ParamAnswer {
  if (slot.kind !== PARAM_SLOT_KIND || !slot.paramName)
    return { status: "none" };
  // A REFUSAL gives no value: the param stays unset (never `false`, never "").
  if (isDeclinedValue(value)) return { status: "none" };
  const name = slot.paramName;
  // A credential param has no ask (`playbookParamAsk` → null): typing the
  // secret here would store it as words in the slot, the room and the params.
  if (isCredentialFieldName(name)) {
    return {
      status: "invalid",
      message: `"${name}" is a secret. Set it on the run, not in an answer.`,
    };
  }
  const fields = slot.ask?.mode === "form" ? slot.ask.form.fields : [];
  if (fields.length > 1) return formParamValues(fields, value);
  let raw: unknown;
  if (!value || value.type === "text") raw = text;
  else if (value.type === "confirm") raw = value.confirmed;
  else if (value.type === "chip") raw = value.chip.value ?? value.chip.label;
  else if (value.type === "form") raw = value.values[name];
  else return { status: "none" };

  const resolution = validatePlaybookParams(
    [{ name, required: true, ...paramTypeOfAsk(slot.ask) }],
    { [name]: raw }
  );
  if (resolution.typeErrors.length > 0) {
    return {
      status: "invalid",
      message: resolution.typeErrors.map(describeParamTypeError).join(" "),
    };
  }
  if (!(name in resolution.declaredValues)) {
    return { status: "invalid", message: `"${name}" needs a value.` };
  }
  return {
    status: "value",
    values: { [name]: resolution.declaredValues[name] },
  };
}

/**
 * A form of several params. Words (a room reply) name no field, so they write
 * none. A pre-filled value left as it was is already in the run's params: only
 * what the person gave or changed is written, so a value another door wrote
 * since is not undone.
 */
function formParamValues(
  fields: readonly DynamicFormField[],
  value: SlotAnswerValue | undefined
): ParamAnswer {
  if (value?.type !== "form") return { status: "none" };
  const resolution = validatePlaybookParams(
    fields.map((f) => ({
      name: f.key,
      label: f.label,
      required: f.required === true && f.initial === undefined,
      ...paramTypeOfField(f),
    })),
    value.values
  );
  if (resolution.typeErrors.length > 0) {
    return {
      status: "invalid",
      message: resolution.typeErrors.map(describeParamTypeError).join(" "),
    };
  }
  const missing = resolution.missingRequired[0];
  if (missing) {
    return {
      status: "invalid",
      message: `"${missing.label ?? missing.name}" needs a value.`,
    };
  }
  const initial = new Map(fields.map((f) => [f.key, f.initial]));
  const values = Object.fromEntries(
    Object.entries(resolution.declaredValues).filter(
      ([key, v]) => !isAbsentParamValue(v) && v !== initial.get(key)
    )
  );
  return { status: "value", values };
}
