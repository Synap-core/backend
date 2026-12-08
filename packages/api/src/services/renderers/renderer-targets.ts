/**
 * Renderer TARGETS — the ONE vocabulary of "what a renderer can be bound to".
 *
 * A renderer binding says: for this target, in this slot, show this cell. Seven
 * kinds of target carry one today, and every door reads this table instead of
 * spelling its own list:
 *
 *   - `profile`    — a whole entity KIND (every task, every deal). The slot is
 *                    one of the four entity slots. Whole-kind only (decision
 *                    2026-09-07, `renderer-bindings.ts`).
 *   - `capability` — ONE capability's page. Stored as the capability's ordered
 *                    page-set (`capabilities.metadata.renderers` or the
 *                    workspace overlay), the store the desktop's capability
 *                    page already reads.
 *   - `playbook`   — ONE playbook's detail page.
 *   - `view`       — ONE view's detail page.
 *   - `automation` — ONE automation's detail page.
 *   - `run`        — ONE run's detail page (an automation run or a playbook
 *                    run: the prober tells which; both are stored as `run`).
 *   - `home`       — the Home of ONE workspace or ONE project: what its page
 *                    opens on (wave eb60e1fd, founder 7 Dec 2026). RETIRED
 *                    as a store (lane H3, founder 8 Dec 2026, design "Home:
 *                    one door"): the target still parses, so a door may name
 *                    it, but its writes are aliases onto the ONE Home store,
 *                    the surface attached in the scope's `detail` slot
 *                    (`services/surfaces/scope-home.ts`; `setProfileRenderer`
 *                    and `synap_promote_cell_to_renderer` route there), and
 *                    no resolution reads a `renderer_bindings` row for a
 *                    Home. The conversion `h3.surfaces.scope-home` moved and
 *                    revoked the rows that existed.
 *
 * Every target in `renderer_bindings` takes the four scopes (`RENDERER_SCOPES`:
 * workspace, pod, user, and project since 0487); a capability page-set only
 * workspace and pod.
 *
 * Every target but `profile` and `capability` lives in `renderer_bindings` as
 * per-OBJECT rows (`subject_id` = the object). The whole-kind rule was decided
 * for ENTITY kinds, where prior art stops layout assignment at the class; a
 * playbook, a view, an automation or a run is a definition or a record of the
 * engine, and its own page is what a person asks a custom UI for (founder,
 * 2026-11-09: "a custom renderer for the detail page of anything: an entity,
 * a capability, a view, a playbook"). A capability renderer was per-object
 * from the start; these follow it.
 *
 * HOW A HOME NAMES ITS OBJECT. A home row is stored with `subject_kind` = the
 * kind its id opens as, `workspace` or `project`, and `subject_id` = that
 * workspace's or project's id; its slot is `detail` (content kind
 * `entity-detail`): a scope's Home IS its page. Not a `home` subject kind:
 *   - `subject_kind` is the object-nav kind string for every non-entity
 *     subject (`renderer-bindings.ts`), and no entity profile can take either
 *     word: `project` is a reserved profile slug (`reserved-profile-slugs.ts`)
 *     and `workspace` is its own object kind (`OBJECT_KINDS`). A `home`
 *     subject kind is free for a person to mint as a kind of their own (a
 *     real-estate pod's "home"), and that kind's whole-kind rows would then
 *     answer as every scope's Home;
 *   - a kind-wide row keeps its meaning per owner: `workspace` with no subject
 *     id is every space's Home, `project` with none every project's.
 * So the `home` target lists the kinds its rows are stored under
 * (`storedAs: "opened"`): a door resolves the id once, through the one
 * prober, and writes or reads the row under the kind it opened as.
 *
 * Dependency-free on purpose (like `renderer-slots.ts`): a wire schema and a
 * tripwire need the vocabulary, not the write path.
 *
 * Every target kind names the openable kinds it resolves as (`openAs`, kinds
 * of `resolveObjectKind`'s probe list) and the store that holds its binding.
 * `renderer-targets-have-a-resolver.tripwire.test.ts` fails when a target kind
 * is not openable, or its store has no reader.
 */

import {
  RENDERER_SCOPES,
  RENDERER_SLOTS,
  type RendererScope,
  type RendererSlot,
} from "../profiles/renderer-slots.js";

/** Where a target's binding is stored, and therefore which reader answers it. */
export type RendererStore = "renderer_bindings" | "capability_pages";

/** A kind `resolveObjectKind` reports (its `PROBE_ORDER`), as far as targets use it. */
export type RendererOpenKind =
  | "entity"
  | "capability"
  | "playbook"
  | "view"
  | "automation"
  | "automation_run"
  | "playbook_run"
  | "workspace"
  | "project";

export interface RendererTargetDef {
  /** `kind` = the binding covers a whole kind (named by slug); `object` = one object (named by id). */
  subject: "kind" | "object";
  store: RendererStore;
  /** The kinds `resolveObjectKind` may report for this target's object. */
  openAs: readonly RendererOpenKind[];
  /**
   * The `subject_kind` a `renderer_bindings` row of this target is stored
   * under: `target` = the target kind itself (`playbook`); `opened` = the kind
   * its object opened as (`home`: `workspace` or `project`). Read through
   * `bindingSubjectKinds` / `bindingSubjectKindFor`, never by a door.
   */
  storedAs: "target" | "opened";
  /** The slots this target has. A slot outside this list is refused. */
  slots: readonly RendererSlot[];
  /** The scopes this target's store can hold. */
  scopes: readonly RendererScope[];
}

export const RENDERER_TARGETS = {
  profile: {
    subject: "kind",
    store: "renderer_bindings",
    openAs: ["entity"],
    storedAs: "target",
    slots: RENDERER_SLOTS,
    scopes: RENDERER_SCOPES,
  },
  // A capability page-set has no personal layer: `workspace` is the overlay,
  // `pod` is the capability's own default (seen in every space). The desktop
  // shows the `dashboard` page first, then the first page.
  capability: {
    subject: "object",
    store: "capability_pages",
    openAs: ["capability"],
    storedAs: "target",
    slots: ["detail", "dashboard"],
    scopes: ["workspace", "pod"],
  },
  playbook: {
    subject: "object",
    store: "renderer_bindings",
    openAs: ["playbook"],
    storedAs: "target",
    slots: ["detail"],
    scopes: RENDERER_SCOPES,
  },
  view: {
    subject: "object",
    store: "renderer_bindings",
    openAs: ["view"],
    storedAs: "target",
    slots: ["detail"],
    scopes: RENDERER_SCOPES,
  },
  automation: {
    subject: "object",
    store: "renderer_bindings",
    openAs: ["automation"],
    storedAs: "target",
    slots: ["detail"],
    scopes: RENDERER_SCOPES,
  },
  // Either run table: a run's page is one page, whatever started the run.
  run: {
    subject: "object",
    store: "renderer_bindings",
    openAs: ["automation_run", "playbook_run"],
    storedAs: "target",
    slots: ["detail"],
    scopes: RENDERER_SCOPES,
  },
  // A space's or a project's Home (the header: how a home names its object).
  home: {
    subject: "object",
    store: "renderer_bindings",
    openAs: ["workspace", "project"],
    storedAs: "opened",
    slots: ["detail"],
    scopes: RENDERER_SCOPES,
  },
} as const satisfies Record<string, RendererTargetDef>;

export type RendererTargetKind = keyof typeof RENDERER_TARGETS;

export const RENDERER_TARGET_KINDS = Object.keys(
  RENDERER_TARGETS
) as RendererTargetKind[];

/** A target as the doors receive it: a kind by slug, or one object by id. */
export type RendererTarget =
  | { kind: "profile"; slug: string }
  | { kind: Exclude<RendererTargetKind, "profile">; id: string };

/** A target whose binding is ONE object's row in `renderer_bindings`. */
export type PerObjectBindingTargetKind = Exclude<
  RendererTargetKind,
  "profile" | "capability"
>;

export function isRendererTargetKind(kind: string): kind is RendererTargetKind {
  return Object.hasOwn(RENDERER_TARGETS, kind);
}

/** The `subject_kind` values a target's `renderer_bindings` rows are stored under. */
export function bindingSubjectKinds(
  kind: RendererTargetKind
): readonly string[] {
  const def: RendererTargetDef = RENDERER_TARGETS[kind];
  return def.storedAs === "opened" ? def.openAs : [kind];
}

/**
 * The `subject_kind` ONE object's row is stored under, once the prober said
 * what the object opened as (`home` → `workspace` or `project`).
 */
export function bindingSubjectKindFor(
  kind: RendererTargetKind,
  openedAs: string
): string {
  const def: RendererTargetDef = RENDERER_TARGETS[kind];
  return def.storedAs === "opened" ? openedAs : kind;
}

/**
 * The per-object target whose rows are stored under `subjectKind` (`playbook`
 * → `playbook`, `workspace` → `home`), or null: any other subject kind is a
 * profile slug, a whole-kind subject.
 */
export function perObjectTargetOfSubjectKind(
  subjectKind: string
): PerObjectBindingTargetKind | null {
  for (const kind of RENDERER_TARGET_KINDS) {
    const def: RendererTargetDef = RENDERER_TARGETS[kind];
    if (def.subject !== "object" || def.store !== "renderer_bindings") continue;
    if (bindingSubjectKinds(kind).includes(subjectKind)) {
      return kind as PerObjectBindingTargetKind;
    }
  }
  return null;
}

/**
 * The workspace lens a binding of this subject resolves in. A space's Home
 * (`subject_kind` `workspace`) resolves in THAT space whatever lens the host
 * passed: its start page is a binding at the space's own `workspace` scope
 * (`applyWorkspaceStartPage`), which a pod-wide or another space's lens would
 * never read. Every other subject keeps the host's lens.
 */
export function bindingLensFor(
  subjectKind: string,
  subjectId: string | null | undefined,
  lens: string | null
): string | null {
  return subjectKind === "workspace" && subjectId ? subjectId : lens;
}

/**
 * The project context a binding of this subject resolves (and is written) in.
 * A project's Home (`subject_kind` `project`) is THAT project's whatever the
 * host passed: inside the project its own choice is a `project`-scope row of
 * the project itself (the same row family as every other project look).
 * Every other subject keeps the host's project context, or none.
 */
export function bindingProjectFor(
  subjectKind: string,
  subjectId: string | null | undefined,
  projectId: string | null | undefined
): string | null {
  return subjectKind === "project" && subjectId
    ? subjectId
    : (projectId ?? null);
}

/**
 * True when `subjectKind` is stored as ONE object's row in
 * `renderer_bindings` (`playbook`, `view`, `automation`, `run`, and a home's
 * `workspace` or `project`). The write door admits a `subjectId` for exactly
 * these kinds and refuses it for every other.
 */
export function isPerObjectBindingKind(subjectKind: string): boolean {
  return perObjectTargetOfSubjectKind(subjectKind) !== null;
}

/**
 * Why `slot` / `scope` cannot be bound on `kind`, or null when they can. One
 * sentence that names what IS allowed, so an agent can retry right.
 */
export function rendererTargetProblem(
  kind: RendererTargetKind,
  slot: string,
  scope: string
): string | null {
  const def: RendererTargetDef = RENDERER_TARGETS[kind];
  if (!(def.slots as readonly string[]).includes(slot)) {
    return `A ${kind} has no '${slot}' renderer slot. Its slots: ${def.slots.join(", ")}.`;
  }
  if (!(def.scopes as readonly string[]).includes(scope)) {
    return `A ${kind} renderer cannot be bound at scope '${scope}'. Its scopes: ${def.scopes.join(", ")}.`;
  }
  return null;
}

/**
 * Read a door's target from its arguments: `target: {kind, id | slug}`, or the
 * older `profileSlug` (a kind's records). Returns the target, or one sentence
 * saying what to pass instead.
 */
export function readRendererTarget(
  args: Record<string, unknown>
): RendererTarget | string {
  const raw = args.target as Record<string, unknown> | undefined;
  const profileSlug =
    typeof args.profileSlug === "string" && args.profileSlug.trim()
      ? args.profileSlug.trim()
      : null;
  if (raw === undefined || raw === null) {
    return profileSlug
      ? { kind: "profile", slug: profileSlug }
      : "Name what the renderer is for: target {kind, id} (a capability, playbook, view, automation, run, or the home of a space or project) or profileSlug (a kind's records).";
  }
  if (profileSlug) {
    return "Pass target or profileSlug, not both.";
  }
  const kind = typeof raw.kind === "string" ? raw.kind : "";
  if (!isRendererTargetKind(kind)) {
    return `target.kind must be one of: ${RENDERER_TARGET_KINDS.join(", ")}.`;
  }
  if (kind === "profile") {
    const slug = typeof raw.slug === "string" ? raw.slug.trim() : "";
    return slug
      ? { kind, slug }
      : "target {kind:'profile'} needs slug (the profile slug).";
  }
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  return id
    ? { kind, id }
    : `target {kind:'${kind}'} needs id (the ${kind} id).`;
}
