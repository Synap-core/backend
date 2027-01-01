/**
 * Renderer TARGETS — the ONE vocabulary of "what a renderer can be bound to".
 *
 * A renderer binding says: for this target, in this slot, show this cell. Eight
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
 *                    opens on (wave eb60e1fd, founder 7 Dec 2026). Its store
 *                    is `scope_home` (lane H3, founder 8 Dec 2026, design
 *                    "Home: one door"): the surface attached in the scope's
 *                    `detail` slot (`services/surfaces/scope-home.ts`;
 *                    `setProfileRenderer` and `synap_promote_cell_to_renderer`
 *                    route there). No resolution reads a `renderer_bindings`
 *                    row for a Home; the conversion `h3.surfaces.scope-home`
 *                    moved and revoked the rows that existed. A door names a
 *                    Home by the kind its id opens as, `workspace` or
 *                    `project` (`storedAs: "opened"`), never `home`: a person
 *                    may mint a kind of their own named "home".
 *   - `document`   — ONE document's look (Look picker slice 3, decisions
 *                    059ffd49 and 121fed9e): the cell attached in the
 *                    document's `detail` slot, store `attaches`. It is
 *                    written only through the surface doors (`surfaces.
 *                    attach | create`, MCP `synap_create_surface`, and the
 *                    aliased `synap_promote_cell_to_renderer`), never as a
 *                    `renderer_bindings` row, and read by its target
 *                    (`profiles.getEffectiveRenderers` with `target`). It is
 *                    never named by the subject kind `document`, which is
 *                    also an entity kind's slug (`perObjectTargetOfSubjectKind`).
 *                    Shared by everyone who opens the document: no personal
 *                    (`user`) look is stored; pod admin's header switch stays
 *                    the per-device pick. Its scopes are the promote door's
 *                    (`workspace` by default, `pod`): no binding row is
 *                    written at either.
 *
 * Every target in `renderer_bindings` takes the four scopes (`RENDERER_SCOPES`:
 * workspace, pod, user, and project since 0487); a capability page-set only
 * workspace and pod; a Home every scope but `user` (a Home is shared by
 * everyone who opens the scope: there is no personal Home).
 *
 * Every target but `profile` and `capability` names ONE object
 * (`subject_id` = the object). The whole-kind rule was decided
 * for ENTITY kinds, where prior art stops layout assignment at the class; a
 * playbook, a view, an automation or a run is a definition or a record of the
 * engine, and its own page is what a person asks a custom UI for (founder,
 * 2026-11-09: "a custom renderer for the detail page of anything: an entity,
 * a capability, a view, a playbook"). A capability renderer was per-object
 * from the start; these follow it.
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

/**
 * Where a target's binding is stored, and therefore which reader answers it:
 * the binding table, a capability's page-set, (a Home) the surface attached
 * in the scope's `detail` slot, or (a document, a goal, a session) the surface attached
 * in the object's own `detail` slot.
 */
export type RendererStore =
  "renderer_bindings" | "capability_pages" | "scope_home" | "attaches";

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
  | "project"
  | "track"
  | "session"
  | "document";

export interface RendererTargetDef {
  /** `kind` = the binding covers a whole kind (named by slug); `object` = one object (named by id). */
  subject: "kind" | "object";
  store: RendererStore;
  /** The kinds `resolveObjectKind` may report for this target's object. */
  openAs: readonly RendererOpenKind[];
  /**
   * The subject kind a door names this target's object by (`profileSlug` on
   * the write door): `target` = the target kind itself (`playbook`); `opened`
   * = the kind its object opened as (`home`: `workspace` or `project`). Read
   * through `bindingSubjectKinds` / `bindingSubjectKindFor`, never by a door.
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
  // A space's or a project's Home: the surface attached in its `detail`
  // slot. Shared by everyone who opens the scope: no personal (`user`) Home.
  home: {
    subject: "object",
    store: "scope_home",
    openAs: ["workspace", "project"],
    storedAs: "opened",
    slots: ["detail"],
    scopes: ["workspace", "pod", "project"],
  },
  // ONE document's look: the surface attached in its `detail` slot. Shared
  // by everyone who opens the document: no personal (`user`) look.
  document: {
    subject: "object",
    store: "attaches",
    openAs: ["document"],
    storedAs: "target",
    slots: ["detail"],
    scopes: ["workspace", "pod"],
  },
  // ONE goal's Home (founder, 22 Dec 2026): the surface attached in its
  // `detail` slot, the same store and write as a space's or a project's. It
  // is its own target, not a `home` one, because a `home` is named by the
  // subject kind its id opens as, and `track` is also an ENTITY kind's slug
  // (the Music template's), which would capture that kind's looks.
  track: {
    subject: "object",
    store: "attaches",
    openAs: ["track"],
    storedAs: "target",
    slots: ["detail"],
    scopes: ["workspace", "pod"],
  },
  // ONE session's own page: the surface attached in its `detail` slot, the
  // same store and write as a goal's Home (founder, 30 Dec 2026: every object
  // may have its page).
  session: {
    subject: "object",
    store: "attaches",
    openAs: ["session"],
    storedAs: "target",
    slots: ["detail"],
    scopes: ["workspace", "pod"],
  },
} as const satisfies Record<string, RendererTargetDef>;

export type RendererTargetKind = keyof typeof RENDERER_TARGETS;

export const RENDERER_TARGET_KINDS = Object.keys(
  RENDERER_TARGETS
) as RendererTargetKind[];

/** The target kinds whose look is an attached surface, read by target (a document, a goal). */
export type AttachedLookTargetKind = {
  [
    K in RendererTargetKind
  ]: (typeof RENDERER_TARGETS)[K]["store"] extends "attaches" ? K : never;
}[RendererTargetKind];

export const ATTACHED_LOOK_TARGET_KINDS = RENDERER_TARGET_KINDS.filter(
  (k): k is AttachedLookTargetKind => RENDERER_TARGETS[k].store === "attaches"
) as [AttachedLookTargetKind, ...AttachedLookTargetKind[]];

/** A target as the doors receive it: a kind by slug, or one object by id. */
export type RendererTarget =
  | { kind: "profile"; slug: string }
  | { kind: Exclude<RendererTargetKind, "profile">; id: string };

/** A target named by ONE object's id under a subject kind (`playbook`, a Home's `workspace`). */
export type PerObjectBindingTargetKind = Exclude<
  RendererTargetKind,
  "profile" | "capability"
>;

export function isRendererTargetKind(kind: string): kind is RendererTargetKind {
  return Object.hasOwn(RENDERER_TARGETS, kind);
}

/** The subject kinds a door names a target's object by. */
export function bindingSubjectKinds(
  kind: RendererTargetKind
): readonly string[] {
  const def: RendererTargetDef = RENDERER_TARGETS[kind];
  return def.storedAs === "opened" ? def.openAs : [kind];
}

/**
 * The subject kind ONE object is named by, once the prober said what the
 * object opened as (`home` → `workspace` or `project`).
 */
export function bindingSubjectKindFor(
  kind: RendererTargetKind,
  openedAs: string
): string {
  const def: RendererTargetDef = RENDERER_TARGETS[kind];
  return def.storedAs === "opened" ? openedAs : kind;
}

/**
 * The per-object target a door names by `subjectKind` (`playbook` →
 * `playbook`, `workspace` → `home`), or null: any other subject kind is a
 * profile slug, a whole-kind subject. A capability is named by its own door
 * (its page-set), never by a subject kind; a document's look and a goal's
 * Home (store `attaches`) are named by their target (`{kind: 'document',
 * id}`), never by a subject kind either: `document` and `track` are also
 * ENTITY kinds' slugs on real pods (a whole-kind binding of it, an entity
 * record of it), which the subject kind would capture.
 */
export function perObjectTargetOfSubjectKind(
  subjectKind: string
): PerObjectBindingTargetKind | null {
  for (const kind of RENDERER_TARGET_KINDS) {
    const def: RendererTargetDef = RENDERER_TARGETS[kind];
    if (
      def.subject !== "object" ||
      def.store === "capability_pages" ||
      def.store === "attaches"
    ) {
      continue;
    }
    if (bindingSubjectKinds(kind).includes(subjectKind)) {
      return kind as PerObjectBindingTargetKind;
    }
  }
  return null;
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
 * True when `subjectKind` names ONE object's renderer (`playbook`, `view`,
 * `automation`, `run`, and a Home's `workspace` or `project`). The write door
 * admits a `subjectId` for exactly these kinds and refuses it for every other.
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
      : "Name what the renderer is for: target {kind, id} (a capability, playbook, view, automation, run, document, session, track (a goal's Home), or the home of a space or project) or profileSlug (a kind's records).";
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
