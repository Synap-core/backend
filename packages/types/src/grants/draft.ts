/**
 * GrantDraft — the value a grant selector edits, and the pure operations on it.
 *
 * A draft is exactly the mint door's wire shape (`apiKeys.create` `grant` +
 * `expiresInDays`), so the selector never translates: what you see is what is
 * minted. Every op returns a NEW draft and normalises it, so two drafts that
 * grant the same thing are spelled the same (that is what lets a role be
 * recognised by value).
 *
 * TWO RULES THE OPS KEEP (each has a test that fails without it):
 *  1. Normalising never WIDENS a catalog cell's coverage, and never produces
 *     `*` — full access is only ever chosen explicitly.
 *  2. Turning a cell OFF removes exactly that cell. When it was covered by a
 *     broader pattern (`entity`, `entity.*.read`, `*`), that pattern is broken
 *     into the catalog cells it covered, minus this one. That is a NARROWING:
 *     the broken pattern's coverage outside the catalog (gate verbs under `*`,
 *     other subjects under `*`) is dropped, never kept.
 */

import {
  assertPermissions,
  canonicalPermission,
  DEFAULT_KEY_TTL_DAYS,
  GRANT_ACTIONS,
  parsePermission,
  patternMatches,
  type GrantRequest,
} from "./grammar.js";
import {
  GRANT_SUBJECT_CATALOG,
  grantQualifierValues,
  isKindQualifiedGrantSubject,
  isQualifiedGrantSubject,
  type GrantAction,
  type GrantSubjectSpec,
} from "./catalog.js";

/** The longest lifetime the mint door accepts (`ExpiresInDaysSchema`). */
export const MAX_KEY_TTL_DAYS = 36_500;

/**
 * The most permission patterns one grant may hold. The ONE literal: the mint
 * door's `GrantInputSchema` (api `services/key-grant.ts`) imports it.
 */
export const MAX_GRANT_PERMISSIONS = 128;

export interface GrantDraft {
  /** Permission patterns, `<subject>[.<kind>].<action>`. */
  readonly permissions: readonly string[];
  /** null/undefined/[] = any workspace the person can reach. */
  readonly workspaceIds?: readonly string[] | null;
  /** null/undefined/[] = no project narrowing. */
  readonly projectIds?: readonly string[] | null;
  /** null/undefined/[] = no object pinning. */
  readonly entityIds?: readonly string[] | null;
  /** undefined → DEFAULT_KEY_TTL_DAYS; a number → that many days; null → never. */
  readonly expiresInDays?: number | null;
  /** What the person calls it ("Portfolio site"); a stored grant may have none. */
  readonly label?: string | null;
}

/** One checkbox: a subject × action, and a kind for a qualified subject. */
export interface GrantCell {
  readonly subject: string;
  /** Qualified subjects only: a kind slug, or null/undefined/`*` = every kind. */
  readonly kind?: string | null;
  readonly action: GrantAction;
}

/** What a toggle needs to know about the pod: its kinds, for splitting `*`. */
export interface GrantContext {
  /**
   * Kind slugs offered as rows (an every-kind wildcard is split into these).
   * Another qualified subject splits into its own fixed set
   * (`grantQualifierValues`: the activity families).
   */
  readonly kinds: readonly string[];
  /**
   * The subjects the editor offers (default GRANT_SUBJECT_CATALOG). Turning a
   * cell OFF under a broad pattern (`*`) breaks it into THESE cells — an
   * editor with more subjects (agents: profile, property_def) must pass its
   * catalog, or those subjects would silently fall out of the grant.
   */
  readonly catalog?: readonly GrantSubjectSpec[];
}

export const EMPTY_GRANT_DRAFT: GrantDraft = { permissions: [] };

// ── atoms ───────────────────────────────────────────────────────────────────

/** One catalog cell in canonical form. kind: null = unqualified, `*` = any. */
interface Atom {
  subject: string;
  kind: string | null;
  action: string;
}

function cellAtom(cell: GrantCell): Atom {
  const qualified = isQualifiedGrantSubject(cell.subject);
  return {
    subject: cell.subject,
    kind: qualified ? cell.kind || "*" : null,
    action: cell.action,
  };
}

function atomRequest(a: Atom): GrantRequest {
  return {
    subject: a.subject,
    qualifier: a.kind && a.kind !== "*" ? a.kind : null,
    action: a.action,
  };
}

function atomPattern(a: Atom): string {
  return a.kind === null
    ? `${a.subject}.${a.action}`
    : `${a.subject}.${a.kind}.${a.action}`;
}

function tryParse(pattern: string): string[] | null {
  try {
    return parsePermission(pattern);
  } catch {
    // An invalid pattern grants nothing; validateGrantDraft reports it.
    return null;
  }
}

function safeMatches(pattern: string, req: GrantRequest): boolean {
  return tryParse(pattern) !== null && patternMatches(pattern, req);
}

/** The catalog cells a parsed pattern covers, at the pattern's own generality. */
function expandToAtoms(
  segs: string[],
  catalog: readonly GrantSubjectSpec[] = GRANT_SUBJECT_CATALOG
): Atom[] {
  const specs =
    segs[0] === "*" ? catalog : catalog.filter((s) => s.subject === segs[0]);
  const out: Atom[] = [];
  for (const spec of specs) {
    const qualified = isQualifiedGrantSubject(spec.subject);
    const kind = qualified ? (segs[0] === "*" ? "*" : (segs[1] ?? "*")) : null;
    const actionSeg = segs[0] === "*" ? "*" : segs[qualified ? 2 : 1];
    for (const action of spec.actions) {
      if (actionSeg === undefined || actionSeg === "*" || actionSeg === action)
        out.push({ subject: spec.subject, kind, action });
    }
  }
  return out;
}

// ── reading a draft ────────────────────────────────────────────────────────

/** Is this cell granted (by any pattern, however broad)? */
export function isGranted(draft: GrantDraft, cell: GrantCell): boolean {
  const req = atomRequest(cellAtom(cell));
  return draft.permissions.some((p) => safeMatches(p, req));
}

/** Is the whole draft `*` (explicit full access)? */
export function isFullAccess(draft: GrantDraft): boolean {
  return draft.permissions.some((p) => p.trim() === "*");
}

/**
 * Is the cell granted only because a BROADER row grants it — a kind row under
 * an "every kind" grant? The UI renders such a cell as implied (checked,
 * locked) so a person unticks the row that actually holds it.
 */
export function isImpliedByAllKinds(
  draft: GrantDraft,
  cell: GrantCell
): boolean {
  if (!isQualifiedGrantSubject(cell.subject) || !cell.kind || cell.kind === "*")
    return false;
  return isGranted(draft, { ...cell, kind: "*" });
}

// ── normalising ────────────────────────────────────────────────────────────

/**
 * Does pattern j cover everything pattern k covers? (both canonical, given as
 * their segments) A k that names a gate verb (`entity.note.merge`) is covered
 * only by a j naming that verb too — a bare `entity` never merges (grammar.ts).
 */
function subsumes(js: readonly string[], ks: readonly string[]): boolean {
  if (js[0] === "*") return true;
  if (js.length > ks.length) return false;
  const at = isQualifiedGrantSubject(ks[0]) ? 2 : 1;
  const verb = ks[at];
  if (
    verb !== undefined &&
    verb !== "*" &&
    !(GRANT_ACTIONS as readonly string[]).includes(verb) &&
    js[at] !== verb
  )
    return false;
  return js.every((seg, i) => seg === "*" || seg === ks[i]);
}

function catalogRank(p: string): [number, number, string, number] {
  if (p === "*") return [-1, 0, "", 0];
  const segs = p.split(".");
  const si = GRANT_SUBJECT_CATALOG.findIndex((s) => s.subject === segs[0]);
  const qualified = isQualifiedGrantSubject(segs[0]);
  const kind = qualified ? (segs[1] ?? "") : "";
  const action = qualified ? segs[2] : segs[1];
  const ai =
    action === undefined
      ? -1
      : (GRANT_ACTIONS as readonly string[]).indexOf(action);
  return [
    si === -1 ? GRANT_SUBJECT_CATALOG.length : si,
    kind === "*" || kind === "" ? 0 : 1,
    si === -1 ? p : kind,
    ai,
  ];
}

function compareRank(a: string, b: string): number {
  const ra = catalogRank(a);
  const rb = catalogRank(b);
  for (let i = 0; i < ra.length; i++) {
    if (ra[i] < rb[i]) return -1;
    if (ra[i] > rb[i]) return 1;
  }
  return 0;
}

/** Normalised lists by content (`normalizeGrantPermissions`), cleared when full. */
const NORMALIZED_MAX = 512;
const normalized = new Map<string, readonly string[]>();

/**
 * The canonical spelling of a permission list: the governance spelling
 * normalised (`entity.read` → `entity.*.read`; an every-family event pattern
 * stays `event.create`, `canonicalPermission`), duplicates and patterns
 * covered by a broader one dropped, catalog order. It NEVER compacts ticked
 * actions into a subject pattern: `proposal` grants read, create, update AND
 * delete, while its catalog offers only Read, so "every box I can see" is not
 * the bare subject. A pattern naming a gate verb (`entity.note.merge`) is
 * never dropped under a bare one — only `*` or the same verb covers it.
 * Invalid patterns are kept verbatim at the end — validation reports them;
 * normalising never hides one.
 */
export function normalizeGrantPermissions(
  permissions: readonly string[]
): string[] {
  // Pure in its input, and called with the same few lists over and over (a
  // role's permissions, once per holder in `grantRoles.holders`): remember
  // the answer by content. A copy goes out, so a caller may change it.
  const key = JSON.stringify(permissions);
  const hit = normalized.get(key);
  if (hit) return [...hit];
  const out = normalizeUncached(permissions);
  if (normalized.size >= NORMALIZED_MAX) normalized.clear();
  normalized.set(key, out);
  return [...out];
}

function normalizeUncached(permissions: readonly string[]): string[] {
  const valid = new Set<string>();
  const invalid: string[] = [];
  for (const raw of permissions) {
    const segs = tryParse(raw);
    if (segs) valid.add(segs.join("."));
    else if (!invalid.includes(raw.trim())) invalid.push(raw.trim());
  }

  const all = [...valid];
  const segs = all.map((p) => p.split("."));
  const kept = all.filter(
    (_, ki) => !segs.some((js, ji) => ji !== ki && subsumes(js, segs[ki]!))
  );
  // Compared and ranked in the full segment form; spelled canonically last.
  return [
    ...kept.sort(compareRank).map((k) => canonicalPermission(k.split("."))),
    ...invalid,
  ];
}

function withPermissions(draft: GrantDraft, permissions: string[]): GrantDraft {
  return { ...draft, permissions: normalizeGrantPermissions(permissions) };
}

// ── editing ────────────────────────────────────────────────────────────────

/** Turn one cell on or off (see rule 2 in the header for OFF). */
export function toggleGrant(
  draft: GrantDraft,
  cell: GrantCell,
  on: boolean,
  ctx: GrantContext
): GrantDraft {
  const target = cellAtom(cell);
  const req = atomRequest(target);
  if (on) {
    if (isGranted(draft, cell)) return draft;
    return withPermissions(draft, [...draft.permissions, atomPattern(target)]);
  }
  const out: string[] = [];
  for (const p of draft.permissions) {
    const segs = tryParse(p);
    if (!segs || !patternMatches(p, req)) {
      out.push(p);
      continue;
    }
    // Break the covering pattern into its catalog cells, minus the target.
    for (const atom of expandToAtoms(segs, ctx.catalog)) {
      const covers =
        atom.subject === target.subject &&
        atom.action === target.action &&
        (atom.kind === target.kind || atom.kind === "*");
      if (!covers) {
        out.push(atomPattern(atom));
      } else if (atom.kind === "*" && target.kind !== "*") {
        const values = isKindQualifiedGrantSubject(atom.subject)
          ? ctx.kinds
          : grantQualifierValues(atom.subject);
        for (const kind of values)
          if (kind !== target.kind) out.push(atomPattern({ ...atom, kind }));
      }
    }
  }
  return withPermissions(draft, out);
}

/** Replace the permission list (a preset / role, or "Full access"). */
export function setGrantPermissions(
  draft: GrantDraft,
  permissions: readonly string[]
): GrantDraft {
  return withPermissions(draft, [...permissions]);
}

const emptyToNull = (ids: readonly string[] | null | undefined) =>
  ids && ids.length > 0 ? [...ids] : null;

/** Narrow to these workspaces; [] / null = any workspace. */
export function setGrantWorkspaces(
  draft: GrantDraft,
  ids: readonly string[] | null
): GrantDraft {
  return { ...draft, workspaceIds: emptyToNull(ids) };
}

/** Narrow to these projects; [] / null = no project narrowing. */
export function setGrantProjects(
  draft: GrantDraft,
  ids: readonly string[] | null
): GrantDraft {
  return { ...draft, projectIds: emptyToNull(ids) };
}

/** undefined → the default (90 days); a number → days; null → never. */
export function setGrantLifetime(
  draft: GrantDraft,
  expiresInDays: number | null | undefined
): GrantDraft {
  const next = { ...draft };
  if (expiresInDays === undefined)
    delete (next as { expiresInDays?: unknown }).expiresInDays;
  else
    (next as { expiresInDays?: number | null }).expiresInDays = expiresInDays;
  return next;
}

// ── lifetime ───────────────────────────────────────────────────────────────

export type GrantLifetime =
  | {
      readonly kind: "days";
      readonly days: number;
      readonly isDefault: boolean;
    }
  | { readonly kind: "never" };

/** The lifetime a mint of this draft gets (mirrors `resolveKeyExpiry`). */
export function grantLifetime(draft: GrantDraft): GrantLifetime {
  if (draft.expiresInDays === null) return { kind: "never" };
  if (draft.expiresInDays === undefined)
    return { kind: "days", days: DEFAULT_KEY_TTL_DAYS, isDefault: true };
  return { kind: "days", days: draft.expiresInDays, isDefault: false };
}

// ── validating ─────────────────────────────────────────────────────────────

export type GrantProblem =
  | { readonly code: "no-permissions" }
  | {
      readonly code: "invalid-permission";
      readonly pattern: string;
      readonly message: string;
    }
  | { readonly code: "invalid-lifetime"; readonly days: number }
  | {
      readonly code: "too-many-permissions";
      readonly count: number;
      readonly max: number;
      readonly message: string;
    };

export type GrantValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly problems: readonly GrantProblem[] };

/** Everything the mint door would refuse, before it is asked. */
export function validateGrantDraft(draft: GrantDraft): GrantValidation {
  const problems: GrantProblem[] = [];
  try {
    assertPermissions(draft.permissions);
  } catch {
    // assertPermissions stops at the first problem; list every one.
    if (draft.permissions.length === 0)
      problems.push({ code: "no-permissions" });
    for (const pattern of draft.permissions) {
      try {
        parsePermission(pattern);
      } catch (e) {
        problems.push({
          code: "invalid-permission",
          pattern,
          message: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }
  const count = normalizeGrantPermissions(draft.permissions).length;
  if (count > MAX_GRANT_PERMISSIONS)
    problems.push({
      code: "too-many-permissions",
      count,
      max: MAX_GRANT_PERMISSIONS,
      message: `This grant lists ${count} separate permissions; a key holds at most ${MAX_GRANT_PERMISSIONS}. Tick a broader row, such as "Every kind", instead of many single ones.`,
    });
  const d = draft.expiresInDays;
  if (
    typeof d === "number" &&
    (!Number.isInteger(d) || d < 1 || d > MAX_KEY_TTL_DAYS)
  )
    problems.push({ code: "invalid-lifetime", days: d });
  return problems.length === 0 ? { ok: true } : { ok: false, problems };
}

// ── the mint wire shape ────────────────────────────────────────────────────

export interface GrantMintInput {
  grant: {
    permissions: string[];
    workspaceIds?: string[];
    projectIds?: string[];
    entityIds?: string[];
    label?: string;
    /** The stored role it was built from (lineage) — see `grantRoleLineage`. */
    roleId?: string;
    /** The built-in role (`GRANT_PRESETS` id) it was built from (lineage). */
    presetId?: string;
  };
  /** Omitted → 90 days; null → never. */
  expiresInDays?: number | null;
}

/**
 * The `grant` + `expiresInDays` arguments of `apiKeys.create` /
 * `createForWorkspace`. The door's sets are optional, never nullable, so an
 * absent narrowing is omitted rather than sent as null.
 */
export function toGrantMintInput(draft: GrantDraft): GrantMintInput {
  const grant: GrantMintInput["grant"] = {
    permissions: normalizeGrantPermissions(draft.permissions),
  };
  const ws = emptyToNull(draft.workspaceIds);
  const pr = emptyToNull(draft.projectIds);
  const en = emptyToNull(draft.entityIds);
  if (ws) grant.workspaceIds = ws;
  if (pr) grant.projectIds = pr;
  if (en) grant.entityIds = en;
  if (draft.label?.trim()) grant.label = draft.label.trim();
  return draft.expiresInDays === undefined
    ? { grant }
    : { grant, expiresInDays: draft.expiresInDays };
}
