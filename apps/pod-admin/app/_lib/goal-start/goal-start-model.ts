/**
 * Starting a goal from a template, pure (no React): the form's first answers,
 * what is still missing, the answers the pod is sent, a check's sentence
 * with the answers written in, and the home choice of a template that opens
 * a sub-project (`tracks.homePreview` read, `home` sent).
 */
import { humanizeToken } from "@synap-core/types/vocabulary";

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

/**
 * A param's name as the person reads it: its label, else its token in words
 * (never the raw `target_count`).
 */
export const paramLabel = (p: PlaybookParam) =>
  p.label?.trim() || humanizeToken(p.name);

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

/**
 * What `tracks.homePreview` answers for a template that opens a sub-project
 * (`GoalHomeReading`, `services/tracks/goal-home.ts`): the home it would open,
 * the homes that may be there already, and the spaces it cannot use.
 */
export interface HomeReading {
  opens: { name: string; inside: { id: string; name: string } };
  existing: Array<{
    id: string;
    name: string;
    why: string;
    status: string;
    onlyReopenedBy?: string;
  }>;
  isHome: boolean;
  unusableSpaces: string[];
}

/** The home the person picked: an existing one by id, or a new one. */
export const NEW_HOME = "new";

/** The `home` the start door takes (`goalHomeChoiceSchema`). */
export interface HomeChoicePayload {
  projectId?: string;
  open?: true;
  name?: string;
  withoutSpaces?: true;
}

/**
 * Whether there is a choice to make, and where it starts: the first home
 * already there that this person may use (putting it in is the quiet way),
 * else a new one. `null` = nothing to choose (none there, or this project is
 * the home).
 */
export function defaultHomeChoice(r: HomeReading): string | null {
  if (r.isHome || r.existing.length === 0) return null;
  return r.existing.find((h) => !h.onlyReopenedBy)?.id ?? NEW_HOME;
}

/** The name the new home gets: the person's, else the template's. */
export function newHomeName(r: HomeReading, name: string | null): string {
  return name === null ? r.opens.name : name.trim();
}

/** A new home's name an active home here already has (the pod refuses it). */
export function homeNameClashes(r: HomeReading, name: string): boolean {
  const key = name.trim().toLowerCase();
  return r.existing.some(
    (h) => h.status === "active" && h.name.trim().toLowerCase() === key
  );
}

/** Whether a new home opens (the choice, or nothing there to choose). */
export function opensNewHome(r: HomeReading, choice: string | null): boolean {
  if (r.isHome) return false;
  return r.existing.length === 0 || choice === NEW_HOME;
}

/** Whether the start may go with this choice (the pod would refuse it else). */
export function homeReady(
  r: HomeReading,
  choice: string | null,
  name: string | null,
  withoutSpaces: boolean
): boolean {
  if (r.unusableSpaces.length > 0 && !withoutSpaces) return false;
  if (opensNewHome(r, choice)) {
    const n = newHomeName(r, name);
    return n !== "" && !homeNameClashes(r, n);
  }
  if (r.isHome) return true;
  const chosen = r.existing.find((h) => h.id === choice);
  return chosen !== undefined && !chosen.onlyReopenedBy;
}

/** The `home` sent with the start; `undefined` = none to send. */
export function homePayload(
  r: HomeReading,
  choice: string | null,
  name: string | null,
  withoutSpaces: boolean
): HomeChoicePayload | undefined {
  const out: HomeChoicePayload = {};
  if (withoutSpaces && r.unusableSpaces.length > 0) out.withoutSpaces = true;
  if (opensNewHome(r, choice)) {
    if (r.existing.length > 0) out.open = true;
    const n = newHomeName(r, name);
    if (n !== r.opens.name) out.name = n;
  } else if (!r.isHome && choice) {
    out.projectId = choice;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
