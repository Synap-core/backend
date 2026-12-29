/**
 * Starting a goal from a template, pure (no React): the form's first answers,
 * what is still missing, the answers the pod is sent, and a check's sentence
 * with the answers written in.
 */

/** One question a template asks, as `tracks.readyTemplates` sends it. */
export interface PlaybookParam {
  name: string;
  label?: string;
  type: string;
  options?: string[];
  default?: unknown;
  required?: boolean;
}

/** What the form holds per param: text for a field, a boolean for a switch. */
export type FormAnswers = Record<string, string | boolean>;

/** The template's own defaults, prefilled. */
export function initialAnswers(params: readonly PlaybookParam[]): FormAnswers {
  const out: FormAnswers = {};
  for (const p of params) {
    if (p.type === "boolean") out[p.name] = p.default === true;
    else out[p.name] = p.default == null ? "" : String(p.default);
  }
  return out;
}

const blank = (v: string | boolean | undefined) =>
  typeof v === "string" && v.trim() === "";

/** The required params with no answer yet (a switch always answers). */
export function missingAnswers(
  params: readonly PlaybookParam[],
  form: FormAnswers
): PlaybookParam[] {
  return params.filter((p) => p.required && blank(form[p.name]));
}

/**
 * The `params` the pod is sent: a number as a number, a switch as a boolean,
 * a blank left out so the pod's own default and refusal stand.
 */
export function answersPayload(
  params: readonly PlaybookParam[],
  form: FormAnswers
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const p of params) {
    const v = form[p.name];
    if (v === undefined || blank(v)) continue;
    if (typeof v === "boolean") out[p.name] = v;
    else if (p.type === "number" && Number.isFinite(Number(v)))
      out[p.name] = Number(v);
    else out[p.name] = v.trim();
  }
  return out;
}

/** A param's name as the person reads it. */
export const paramLabel = (p: PlaybookParam) => p.label?.trim() || p.name;

/**
 * A check's statement with the answers written in; a placeholder with no
 * answer yet reads as the question's name, never as bare braces.
 */
export function countLine(
  statement: string,
  params: readonly PlaybookParam[],
  form: FormAnswers
): string {
  return statement.replace(/\{([A-Za-z_][A-Za-z0-9_-]*)\}/g, (all, name) => {
    const p = params.find((q) => q.name === name);
    if (!p) return all;
    const v = form[name];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : paramLabel(p);
  });
}
