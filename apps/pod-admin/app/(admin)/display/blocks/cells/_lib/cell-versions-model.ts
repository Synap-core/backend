/**
 * A cell's VERSIONS on its Display page, the pure half (slice 1 of the cell
 * page, cell map 96e557eb; validated design 05df194d, states "Edit a cell"
 * and "Review a proposed cell"). Everything the page draws for the selected
 * version derives HERE from (its state, what the viewer may do, whether the
 * form holds unsaved changes) (ui-composition §13), over the pod's version
 * doors only (`cells.versions.*`, backend#1646):
 *
 *   save    unsaved changes → "Save draft" (`saveDraft`, never live);
 *   send    a draft → "Send for review" (`sendForReview`);
 *   approve in review, for an owner or admin of the cell's space (a pod
 *           admin for a pod-wide cell) → "Approve vN" (the review's own
 *           approval, which makes the draft live through the pod's executor);
 *   apply   live, for a cell made for a kind's card or detail → "Apply to a
 *           kind…" (the existing look write).
 *
 * WHO MAY (founder, 7 Dec 2026; `cell-live-rule.ts` on the pod): an owner or
 * admin of the space makes a version live; an editor keeps drafts and sends
 * them for review; a viewer only reads. A pod-wide cell is a pod admin's.
 * The pod re-checks every act: this only decides what is OFFERED, and an act
 * the viewer cannot do is absent, never disabled. When the viewer's role
 * could not be read, nothing is offered and the page says why.
 */

import {
  isSpaceManageRole,
  isSpaceWriteRole,
} from "@synap-core/types/workspaces";

/** Where a kept version stands (`cells.versions.list`, derived on the pod). */
export type CellVersionState =
  "live" | "superseded" | "draft" | "in_review" | "approved";

/** One kept version, the part this page reads (`cells.versions.list`). */
export interface CellVersionRow {
  version: number;
  state: CellVersionState;
  reviewProposalId: string | null;
  createdAt: Date | string;
}

/** May the viewer act on this cell's versions? `unknown` = the role read failed or runs. */
export type Ability = "yes" | "no" | "unknown";

export interface CellAuthority {
  /** Keep drafts and send them for review. */
  draft: Ability;
  /** Make a version live. */
  approve: Ability;
  /** Who approves, said to someone who cannot: the space's owners, or a pod admin. */
  approver: "space" | "pod";
}

/**
 * What the viewer may do on a cell of `workspaceId` (null = pod-wide), from
 * their role in that space (`workspaces.list`, their memberships) and whether
 * they are a pod admin (the console role).
 */
export function cellAuthority(input: {
  workspaceId: string | null;
  roles:
    | { read: "ok"; roleIn: (workspaceId: string) => string | null }
    | { read: "loading" | "failed" };
  viewerIsPodAdmin: boolean;
}): CellAuthority {
  if (input.workspaceId === null) {
    const may: Ability = input.viewerIsPodAdmin ? "yes" : "no";
    return { draft: may, approve: may, approver: "pod" };
  }
  if (input.roles.read !== "ok") {
    return { draft: "unknown", approve: "unknown", approver: "space" };
  }
  const role = input.roles.roleIn(input.workspaceId) ?? "";
  return {
    // A space writer keeps drafts; a space manager makes a version live
    // (the pod's rule, `approverSeatRoles` on its space-manage rung, reads the same list).
    draft: isSpaceWriteRole(role) ? "yes" : "no",
    approve: isSpaceManageRole(role) ? "yes" : "no",
    approver: "space",
  };
}

/**
 * The number the next saved draft gets: one past the newest kept version (the
 * pod numbers it so, `cell-versions.ts`), 1 for a cell that keeps none yet.
 */
export function nextDraftVersion(rows: readonly CellVersionRow[]): number {
  return rows.reduce((max, r) => Math.max(max, r.version), 0) + 1;
}

/**
 * The version the page opens on: the work in progress (the newest draft or
 * version in review), else the live one, else the newest kept. Null when the
 * cell keeps no version yet (a cell written before versions were kept).
 */
export function defaultVersion(
  rows: readonly CellVersionRow[],
  live: number | null
): number | null {
  const newestFirst = [...rows].sort((a, b) => b.version - a.version);
  const working = newestFirst.find(
    (r) => r.state === "draft" || r.state === "in_review"
  );
  if (working) return working.version;
  if (live != null && rows.some((r) => r.version === live)) {
    return live;
  }
  return newestFirst[0]?.version ?? null;
}

/** The header's ONE state mark for a version, as the console's pill draws it. */
export function versionMark(state: CellVersionState): {
  kind: "healthy" | "stale" | "unknown";
  key: `cells.version.state.${CellVersionState}`;
} {
  // In review waits on someone: the attention tone. Live is the good end.
  const kind =
    state === "live" ? "healthy" : state === "in_review" ? "stale" : "unknown";
  return { kind, key: `cells.version.state.${state}` };
}

export type CellMove =
  /** Keep the form as a new draft: `version` is the number it will get (null: unknown). */
  | { kind: "save"; version: number | null }
  | { kind: "send"; version: number }
  /** Make a draft live with no review: an approver's own draft. */
  | { kind: "approve-now"; version: number }
  /** Approve the review that names this draft. */
  | { kind: "approve-review"; version: number; proposalId: string }
  | { kind: "open-review"; proposalId: string }
  | { kind: "apply" };

export interface CellMoves {
  /** The ONE next move for the status, at most one. */
  primary: CellMove | null;
  /** The rest, in the ⋯ menu. */
  menu: CellMove[];
  /**
   * Said in the header when the viewer cannot take the next step: who can
   * (`approve`), or that the viewer's role could not be read (`unknown`).
   */
  waits: "approve" | "unknown" | null;
}

/**
 * The next move and the menu for the selected version (ui-composition §13:
 * the primary is the next lifecycle step; an act that cannot apply is absent).
 */
export function cellMoves(input: {
  selected: CellVersionRow | null;
  dirty: boolean;
  authority: CellAuthority;
  /** The cell is made for a kind's card or detail ("Use it for…" applies). */
  appliesToKind: boolean;
  /** The number a saved draft gets (`nextDraftVersion`); null when the versions are unread. */
  nextVersion: number | null;
}): CellMoves {
  const { selected, authority } = input;
  const roleUnknown =
    authority.draft === "unknown" || authority.approve === "unknown";
  // Unsaved changes: saving them is the only move until they are kept.
  if (input.dirty) {
    return authority.draft === "yes"
      ? {
          primary: { kind: "save", version: input.nextVersion },
          menu: [],
          waits: null,
        }
      : { primary: null, menu: [], waits: roleUnknown ? "unknown" : null };
  }
  if (!selected) {
    return {
      primary: input.appliesToKind ? { kind: "apply" } : null,
      menu: [],
      waits: null,
    };
  }
  const v = selected.version;
  switch (selected.state) {
    case "draft": {
      if (authority.draft !== "yes") {
        return {
          primary: null,
          menu: [],
          waits: roleUnknown ? "unknown" : null,
        };
      }
      return {
        primary: { kind: "send", version: v },
        // An owner or admin may also make their draft live without a review
        // (founder default, design 05df194d "who presses Approve").
        menu:
          authority.approve === "yes"
            ? [{ kind: "approve-now", version: v }]
            : [],
        waits: authority.approve === "yes" ? null : "approve",
      };
    }
    case "in_review": {
      const review: CellMove[] = selected.reviewProposalId
        ? [{ kind: "open-review", proposalId: selected.reviewProposalId }]
        : [];
      if (authority.approve === "yes" && selected.reviewProposalId) {
        return {
          primary: {
            kind: "approve-review",
            version: v,
            proposalId: selected.reviewProposalId,
          },
          menu: review,
          waits: null,
        };
      }
      return {
        primary: null,
        menu: review,
        waits: roleUnknown ? "unknown" : "approve",
      };
    }
    case "live":
      return {
        primary: input.appliesToKind ? { kind: "apply" } : null,
        menu: [],
        waits: null,
      };
    case "approved":
    case "superseded":
      // A step done: its result (the live version) is shown instead. Going
      // back is "Revise as new draft" on the version's row.
      return { primary: null, menu: [], waits: null };
  }
}

/** What approving a review also allows: the websites its new code would reach. */
export type ReviewSites =
  | { read: "none" }
  | { read: "loading" }
  | { read: "failed" }
  | { read: "ok"; sites: string[]; note: string | null };

/**
 * The websites a `cell/define` review lists: those the cell keeps
 * (`keptExternalHosts`, stamped by the pod) and those it asks for (`sites`).
 * `data` is the proposal's stored payload, nested under `data` or flat. Pure.
 */
export function reviewSitesOf(data: unknown): ReviewSites {
  const top = (data ?? {}) as Record<string, unknown>;
  const inner = (
    top.data && typeof top.data === "object" ? top.data : top
  ) as Record<string, unknown>;
  const list = (key: string) =>
    Array.isArray(inner[key])
      ? inner[key].filter((s): s is string => typeof s === "string")
      : [];
  return {
    read: "ok",
    sites: [...new Set([...list("keptExternalHosts"), ...list("sites")])],
    note: typeof inner.sitesNote === "string" ? inner.sitesNote : null,
  };
}

/** May Approve be pressed: only once the page knows, and says, what it allows. */
export function reviewCanBeApproved(sites: ReviewSites): boolean {
  return sites.read === "ok" || sites.read === "none";
}

/**
 * Is the header's move the page's ONE filled button now? Not while a step
 * the page opened carries its own filled button: the "Use it for…" sheet the
 * move opened (the move then shows pressed), or the "Run with my data"
 * permissions card in the preview (ui-composition: one filled button).
 */
export function headerMoveFilled(input: {
  move: CellMove["kind"] | null;
  /** The "Use it for…" sheet is open. */
  applying: boolean;
  /** The preview's permissions card is open. */
  askingToRun: boolean;
}): boolean {
  if (input.askingToRun) return false;
  return !(input.move === "apply" && input.applying);
}

/** Revise a kept version into a new draft: offered to anyone who keeps drafts. */
export function mayRevise(
  row: CellVersionRow,
  authority: CellAuthority
): boolean {
  return authority.draft === "yes" && row.state !== "draft";
}

/** The settings a draft can change from this page, as the form holds them. */
export interface CellDraftForm {
  name: string;
  /** The cell's description (what it shows, for whom). */
  description: string;
  /** The cell's source, as text. */
  source: string;
  /** The props it takes (`configSchema`), as JSON text. */
  props: string;
  /** What it may read (`reads`), as JSON text. */
  reads: string;
}

/** A version's definition, the part the form reads (`cells.versions.get`). */
export interface CellDefinitionLike {
  name?: unknown;
  description?: unknown;
  rendererSource?: unknown;
  configSchema?: unknown;
  reads?: unknown;
}

function jsonText(v: unknown): string {
  return v === null || v === undefined ? "" : JSON.stringify(v, null, 2);
}

/** The form as a kept version fills it. */
export function formOf(
  def: CellDefinitionLike | null | undefined
): CellDraftForm {
  return {
    name: typeof def?.name === "string" ? def.name : "",
    description: typeof def?.description === "string" ? def.description : "",
    source: typeof def?.rendererSource === "string" ? def.rendererSource : "",
    props: jsonText(def?.configSchema),
    reads: jsonText(def?.reads),
  };
}

/** Field problems of a form the person tries to save, by field. */
export type FormProblems = Partial<
  Record<keyof CellDraftForm, "required" | "json" | "object">
>;

/** What a save may change: the part of `cells.versions.saveDraft`'s changes this page edits. */
export interface CellDraftChanges {
  name?: string;
  description?: string | null;
  rendererSource?: string;
  configSchema?: Record<string, unknown>;
  reads?: unknown;
}

/** The `saveDraft` changes: only what differs from the base, checked. */
export type DraftChangesResult =
  | { ok: true; changes: CellDraftChanges; changed: boolean }
  | { ok: false; problems: FormProblems };

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  if (text.trim() === "") return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** The person's JSON when it parses (empty: null), else what the version keeps. */
export function parsedOr(text: string, kept: unknown): unknown {
  const parsed = parseJson(text);
  return parsed.ok ? (parsed.value ?? null) : kept;
}

/**
 * What `cells.versions.saveDraft` receives for this form: only the fields the
 * person changed (the pod keeps the rest from the base version), with the
 * JSON fields parsed. A name and a source are required; props is a JSON
 * object; reads is JSON (the pod checks it against its ceiling).
 */
export function draftChanges(
  form: CellDraftForm,
  base: CellDraftForm
): DraftChangesResult {
  const problems: FormProblems = {};
  const changes: CellDraftChanges = {};
  if (form.name.trim() === "") problems.name = "required";
  else if (form.name !== base.name) changes.name = form.name.trim();
  if (form.description !== base.description) {
    changes.description =
      form.description.trim() === "" ? null : form.description;
  }
  if (form.source.trim() === "") problems.source = "required";
  else if (form.source !== base.source) changes.rendererSource = form.source;
  if (form.props !== base.props) {
    const props = parseJson(form.props);
    if (!props.ok) problems.props = "json";
    else if (
      props.value !== undefined &&
      (props.value === null ||
        typeof props.value !== "object" ||
        Array.isArray(props.value))
    ) {
      problems.props = "object";
    } else
      changes.configSchema = (props.value ?? {}) as Record<string, unknown>;
  }
  if (form.reads !== base.reads) {
    const reads = parseJson(form.reads);
    if (!reads.ok) problems.reads = "json";
    else changes.reads = reads.value ?? null;
  }
  if (Object.keys(problems).length > 0) return { ok: false, problems };
  return { ok: true, changes, changed: Object.keys(changes).length > 0 };
}

/** Does the form hold changes not yet kept? */
export function formDirty(form: CellDraftForm, base: CellDraftForm): boolean {
  return (Object.keys(form) as (keyof CellDraftForm)[]).some(
    (k) => form[k] !== base[k]
  );
}
