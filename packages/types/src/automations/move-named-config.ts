/**
 * The config of a `move_named` automation step (decision a74280cf), read ONE
 * way by the author-time flow gate (api `services/automations/validate-flow.ts`)
 * and by the step itself (`@synap/jobs` `steps/move-named.ts`).
 *
 * The step moves the records a text names on its `<lineKey>:` lines
 * (`parseKeyedIdLines`) from one of `from` to `to`, and may append a line to
 * one property of each. It names no domain: the kinds, the key, the statuses
 * and the property are configuration (a stored automation).
 */
import { isKeyedLineKey } from "./keyed-id-lines.js";

/** How many records one run may move when the config says nothing. */
export const MOVE_NAMED_DEFAULT_MAX = 20;
/** The most a config may allow. */
export const MOVE_NAMED_MAX_LIMIT = 100;

export interface MoveNamedConfig {
  /** The text the ids are read from (a template, e.g. the trigger's body). */
  text: string;
  /** The line key: `Fixes-finding` reads `Fixes-finding: <id>…` lines. */
  lineKey: string;
  /** Kind slugs a named record must be of; any other record is skipped. */
  kinds: string[];
  /** Statuses a record is moved out of; a record in any other is skipped. */
  from: string[];
  /** The status it moves to. */
  to: string;
  /**
   * The most records one run may move. A text naming more moves NONE and the
   * step answers `too_many` (one body never mass-moves).
   */
  max: number;
  /** A property each moved record gets `appendLine` appended to, once. */
  appendProperty?: string;
  appendLine?: string;
}

export type MoveNamedConfigReading =
  { ok: true; value: MoveNamedConfig } | { ok: false; problems: string[] };

const strings = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((s) => typeof s === "string" && s.trim().length > 0);

/** Read a step's config; every problem at once, never a guess. */
export function readMoveNamedConfig(config: unknown): MoveNamedConfigReading {
  const c =
    config && typeof config === "object" && !Array.isArray(config)
      ? (config as Record<string, unknown>)
      : {};
  const problems: string[] = [];
  if (typeof c.text !== "string")
    problems.push("`text` (the text the ids are read from) is required");
  if (!isKeyedLineKey(c.lineKey))
    problems.push(
      "`lineKey` must be a word (letters, digits, - and _, starting with a letter)"
    );
  if (!strings(c.kinds))
    problems.push("`kinds` must list at least one kind slug");
  if (!strings(c.from)) problems.push("`from` must list at least one status");
  if (typeof c.to !== "string" || !c.to.trim())
    problems.push("`to` (the status to move to) is required");
  let max = MOVE_NAMED_DEFAULT_MAX;
  if (c.max !== undefined) {
    if (
      typeof c.max !== "number" ||
      !Number.isInteger(c.max) ||
      c.max < 1 ||
      c.max > MOVE_NAMED_MAX_LIMIT
    ) {
      problems.push(
        `\`max\` must be a whole number from 1 to ${MOVE_NAMED_MAX_LIMIT}`
      );
    } else {
      max = c.max;
    }
  }
  const appendProperty = c.appendProperty;
  const appendLine = c.appendLine;
  if (
    (appendProperty !== undefined) !== (appendLine !== undefined) ||
    (appendProperty !== undefined &&
      (typeof appendProperty !== "string" ||
        !appendProperty.trim() ||
        typeof appendLine !== "string" ||
        !appendLine.trim()))
  ) {
    problems.push(
      "`appendProperty` and `appendLine` go together, both non-empty"
    );
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    value: {
      text: c.text as string,
      lineKey: c.lineKey as string,
      kinds: c.kinds as string[],
      from: c.from as string[],
      to: (c.to as string).trim(),
      max,
      ...(typeof appendProperty === "string"
        ? { appendProperty, appendLine: appendLine as string }
        : {}),
    },
  };
}
