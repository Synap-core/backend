/**
 * @synap-core/types/renderer-resolution: the ONE answer to "which renderer
 * draws this object", for every host (the desktop, the web kit, pod admin).
 *
 * Until now the rule lived in three places of synap-app and the browser,
 * each with part of it: the entity card (`EntityBlockCell.tsx`), the entity
 * page (`profileSlotRenderer.tsx` with `profileRendererPrecedence.ts`) and a
 * view (`StructuredViewRenderer.tsx` with `viewAdapterRegistry.ts`). This
 * module copies that behaviour EXACTLY (the table `RENDERER_RESOLUTION_CASES`
 * pins each branch); those places re-export or call it, and a host that has
 * no built-ins of its own (pod admin) asks the same function.
 *
 * Pure and dependency-free. The host supplies what only it knows: which cells
 * are installed (`installed`), its own key (`selfKeys`), and what it draws
 * when nothing is bound (`localFallback`: a cell of its own, its built-in, or
 * nothing).
 *
 * The precedence, per subject:
 *   - entity-card: the entity's OWN look wins: the cell attached in its
 *     `card` slot, else the cell attached in its `detail` slot when that cell
 *     is an `entity-card` cell; each only when installed and not the host
 *     itself. Then the kind's binding (`pickEffectiveRenderer` with no local
 *     fallback: a system default wins too) when it is a cell other than the
 *     host; then the host's fallback.
 *   - entity-detail: the entity's own look wins: the cell attached in its
 *     `detail` slot when installed, or the view or document attached there
 *     (`kind: "surface"`, opened as the object's page on that surface). Then
 *     the kind's binding, where an unconfigured kind (`source: "default"`)
 *     gives the host's fallback the first shot; a FAILED read gives the
 *     host's fallback, marked `readFailed`.
 *   - The entity's own look is ONE store, its attached surfaces (`links
 *     attaches`, metadata `slot`), answered by `profiles.getEffectiveRenderers`
 *     as `attached` when the host names the object (`subjectId`). An answer
 *     without `attached` (a host that does not name the object, a pod that
 *     predates it) falls back to the LEGACY mirror `systemData.renderer`
 *     (`card`: when it is an installed `entity-card` cell that is not the
 *     host; `detail`: when installed). An answer WITH `attached` is the whole
 *     truth: the mirror is not read, so a detached look is gone (decision D2
 *     of the Display wave, 29 Nov 2026).
 *   - view: the view's bound cell (`render.rendererRef`, kind "cell") wins
 *     only when it is installed, runs in a frame and declares this view
 *     type; otherwise the host's fallback (its built-in adapter).
 *   - document (frame contract v6, design 03ceae14 §3; Look picker slice 3):
 *     a document has no kind binding. Its OWN look, the cell attached in its
 *     `detail` slot (`RENDERER_TARGETS.document`, store `attaches`, read by
 *     the host with `profileSlug` = `document`, `subjectId` = the document),
 *     draws it when that cell is installed and is not the host. Anything else
 *     gives the host's fallback, never an error: no look, a look that is not
 *     a cell, a look whose cell was removed or uninstalled (Read, the
 *     default), a host that did not read the look. Pod admin's fallback is
 *     the bundle's `defaults.document` cell for a text document (the live
 *     editor), the desktop's its built-in editor. A FAILED read gives the
 *     host's fallback, marked `readFailed`.
 *   - engine (a playbook, an automation, a run or a capability, slot
 *     `detail`) and home (the Home of a workspace or a project; wave
 *     eb60e1fd, founder 7 Dec 2026): ONE walk, `resolveObjectPage`:
 *       1. the object's own look, the surface attached in its `detail` slot,
 *          when the read carries `attached`: an installed cell that is not
 *          the host, or the view or document it opens on (`kind: "surface"`);
 *       2. its binding — NOT for a home (lane H3: a Home is only the surface
 *          attached in the scope's `detail` slot, and an attached cell Home
 *          the host cannot run is still answered, for the host to EXPLAIN) —
 *          (`renderer_bindings`, read by the host through
 *          `profiles.getEffectiveRenderers` with `profileSlug` = the stored
 *          subject kind and `subjectId` = the object): the per-object row,
 *          then the kind-wide row (subject id null), as the store's one
 *          ladder ranks them (user, then workspace, then pod; inside each
 *          scope the object row before the kind row). A cell that is not the
 *          host draws it; a bound view opens as the object's page
 *          (`kind: "surface"`, `via: "binding"`); any other bound ref (a url
 *          start page) is the host's own business: its fallback;
 *       3. the host's fallback. An unbound answer (`source: "default"`) is
 *          the pod's hardcoded entity fallback, never this object's look, so
 *          it is not read. Pod admin's fallback is the bundle's
 *          `defaults.<kind>` cell when installed, else nothing (its own page);
 *          for a home, nothing: a Home is never drawn by default (decision
 *          544dfb81), the host invites the person to choose one. A FAILED
 *          read gives the host's fallback, marked `readFailed`.
 *   - host-slot (frame contract 22, founder 7 Dec 2026): a slot of the HOST
 *     itself, not an object's page; today the command bar ⌘K opens. Its look
 *     is a whole-kind binding (`renderer_bindings`, subject kind = the slot,
 *     slot `detail`, read with `profileSlug` = the slot and no `subjectId`),
 *     at the pod and overridden per space, project or person like any look.
 *     A bound cell draws it only when it is installed, runs in a frame and is
 *     made for the slot (its contentKind is the slot's name): the host opens
 *     it in an overlay, so a cell made for anything else would be an empty
 *     bar. Otherwise the host's fallback: pod admin's is the bundle's
 *     `defaults.<slot>` cell when installed, else its own built-in bar. A
 *     FAILED read gives the host's fallback, marked `readFailed`.
 *   - THE HOST'S FALLBACK, for a host that draws through renderer PACKS
 *     (pod admin; decision d69849d3): `resolvePackFallback`, re-exported
 *     here, walks the pod's pack for the subject's content type
 *     (`subjectContentType`, re-exported too), then the default pack
 *     (`effectiveDefaultPack`, re-exported too: the chosen one, else the
 *     oldest install, the one rule every surface marks "Default" by), then
 *     nothing. Its answer IS the host's `localFallback`; the cases carrying
 *     `packs` pin that walk. Written beside the choices it reads
 *     (renderables/renderer-packs.ts); a host imports it from HERE, the one
 *     door. This module imports only those two pure renderables modules,
 *     pinned by the leaf test (`renderables/renderables.test.ts`).
 */

import type {
  RendererPackChoices,
  RendererPackDefaultsView,
} from "../renderables/renderer-packs.js";

// The host's fallback through packs: ONE door for every host (rules
// `renderer-work`), written beside the choices it reads.
export {
  effectiveDefaultPack,
  resolvePackFallback,
  type PackFallback,
  type PackFallbackVia,
  type RendererPackChoices,
  type RendererPackDefaultsView,
  type ResolvePackFallbackInput,
} from "../renderables/renderer-packs.js";
export {
  subjectContentType,
  type RendererContentType,
} from "../renderables/content-types.js";

/** A stored renderer reference (a `RendererTarget` of synap-app headless): a cell, or another kind the host dispatches. */
export type RendererCellRef = {
  readonly kind: string;
  readonly cellKey?: string;
  readonly props?: Record<string, unknown>;
  readonly title?: string;
  readonly [field: string]: unknown;
};

/**
 * The engine objects the one resolution draws on their own page (slot
 * `detail`). Each is a per-object renderer target of the pod
 * (`RENDERER_TARGETS`); a capability's binding is its page-set, the others'
 * `renderer_bindings` rows.
 */
export const ENGINE_OBJECT_KINDS = [
  "playbook",
  "automation",
  "run",
  "capability",
] as const;
export type EngineObjectKind = (typeof ENGINE_OBJECT_KINDS)[number];

/**
 * What has a Home: a workspace (a space), a project, a goal (`track`,
 * founder 22 Dec 2026, "Goal Home"), a session (its own page, founder 30 Dec
 * 2026), or a KIND (`profile`, founder 22 Dec 2026, "Kind Home"). A space's, a
 * project's, a goal's and a session's Home is the surface attached in their
 * `detail` slot; a kind's Home is its
 * `entity-profile` binding (the store a kind already has, written with
 * `setProfileRendererOverride`), read in the same resolution.
 */
export const HOME_OWNER_KINDS = [
  "workspace",
  "project",
  "track",
  "session",
  "profile",
] as const;
export type HomeOwnerKind = (typeof HOME_OWNER_KINDS)[number];

/**
 * The host's own slots (frame contract 22): what a host draws on its own,
 * resolved like a look. `command-bar`: the bar ⌘K opens, everywhere. The
 * slot's name is also the contentKind of the cells made for it and its
 * bundle default key (`HOST_SLOT_DEFAULT_SLOTS` of the bundle check).
 */
export const HOST_SLOTS = ["command-bar"] as const;
export type HostSlot = (typeof HOST_SLOTS)[number];

/** True for a host slot's name (`command-bar`): a binding's subject kind that is no profile. */
export function isHostSlot(value: unknown): value is HostSlot {
  return (
    typeof value === "string" &&
    (HOST_SLOTS as readonly string[]).includes(value)
  );
}

/** What is being drawn. */
export type RendererSubject =
  | {
      kind: "entity";
      slot: "entity-card" | "entity-detail";
      entityId: string;
      profileSlug: string;
      /** The entity row's `systemData`, read for its `renderer` override only. */
      systemData?: unknown;
    }
  | {
      kind: "view";
      viewId: string;
      /** The view's effective type (board, table, …). */
      viewType: string;
      /** The view's `config.render`, read for its `rendererRef` only. */
      render?: unknown;
    }
  | {
      kind: "document";
      documentId: string;
      /** The document's stored type (`markdown`, `text`, `html`, `pdf`, …). */
      documentType: string;
      /**
       * It is opened to be edited by hand (a stored page made as slides, or
       * as a page): its own content type, whatever `documentType` says. The
       * host knows it from the page (`madeFrom`), never from its type.
       */
      edits?: "slides" | "page";
    }
  | {
      /** An engine object's own page. */
      kind: "engine";
      objectKind: EngineObjectKind;
      slot: "detail";
      objectId: string;
    }
  | {
      /**
       * The Home of a workspace or a project: the surface attached in the
       * scope's `detail` slot (`RENDERER_TARGETS.home`, store `scope_home`),
       * which the host reads with `profileSlug` = `of`, `subjectId` = `id`.
       * A goal's (`track`) is the same surface, read BY TARGET (`target:
       * {kind: 'track', id}`, `RENDERER_TARGETS.track`): `track` is also an
       * entity kind's slug (the Music template's).
       */
      kind: "home";
      of: HomeOwnerKind;
      id: string;
    }
  | {
      /**
       * A slot of the host itself (the command bar): a whole-kind binding the
       * host reads with `profileSlug` = `slot` and no `subjectId`.
       */
      kind: "host-slot";
      slot: HostSlot;
    };

/**
 * The host's read of `profiles.getEffectiveRenderers` for the subject's
 * kind and slot: its answer, or the fact that it failed. Absent = not asked
 * (a view never asks), read as an answer with nothing bound.
 */
export type EffectiveRenderersRead =
  { state: "ok"; result: unknown } | { state: "failed" };

/** One installed cell, as the host's registry knows it. */
export interface InstalledRenderer {
  key: string;
  /** `frame` = sandboxed; `direct` = runs in the host's own tree. */
  runtime: "frame" | "direct";
  /** The slot the cell is made for (`entity-card`, `entity-detail`, `collection`, …). */
  contentKind: string | null;
  /** The view types a view renderer declares. */
  viewTypes: readonly string[];
}

export interface RendererHost {
  /** The host's own cell keys: a binding to one of them would draw the host inside itself. */
  selfKeys?: readonly string[];
  /** What the host draws when nothing is bound: a cell of its own, its built-in, or nothing. */
  localFallback(subject: RendererSubject): RendererCellRef | "builtin" | null;
}

export type RendererResolution =
  | {
      kind: "cell";
      ref: RendererCellRef;
      via:
        | "attached-surface"
        | "entity-override"
        | "view-binding"
        | "binding"
        | "system-default"
        | "host-fallback";
      readFailed: boolean;
    }
  | {
      /**
       * The object opens on a view or a document attached in its `detail`
       * slot: the host opens that surface as the object's page
       * (`/open/<kind>/<id>?surface=<id>`), it never re-draws it.
       */
      kind: "surface";
      surface: AttachedSurfaceRef;
      body: string;
      title?: string;
      /** `binding`: an engine object's or a home's binding names a view. */
      via: "attached-surface" | "binding";
      readFailed: boolean;
    }
  | { kind: "builtin"; readFailed: boolean }
  | {
      kind: "none";
      readFailed: boolean;
      /**
       * A Home IS set, but this reader cannot open it: never "no Home". Only
       * the fact, never which surface it is.
       */
      hidden?: true;
    };

// ── The object's own look: its attached surfaces ──────────────────────────

/** An attached surface as the links graph stores it (`ATTACHABLE_SURFACE_TYPES`). */
export interface AttachedSurfaceRef {
  type: "view" | "document" | "cell_instance";
  id: string;
}

/**
 * One object's own look in one slot: the surface attached to it there.
 * `body` is the surface body (`cell`, `view`, `bento`, `whiteboard`,
 * `document`, `html`); a cell carries its type key and its instance's props.
 * `surface` is null only for a look the pod could not fold into an
 * attachment (an entity with no space keeps its legacy `systemData.renderer`,
 * a cell lives in a space): the pod answers it here so the mirror is still
 * read in one place.
 */
export interface AttachedLook {
  surface: AttachedSurfaceRef | null;
  body: string;
  cellKey?: string;
  props?: Record<string, unknown>;
  title?: string;
  /**
   * A Home is set that the reader cannot open: `surface` null, body `hidden`,
   * and nothing that names it.
   */
  hidden?: true;
}

/** The look of a Home its reader cannot open. */
export const HIDDEN_LOOK: AttachedLook = {
  surface: null,
  body: "hidden",
  hidden: true,
};

/**
 * What `profiles.getEffectiveRenderers` answers as `attached` when the host
 * names the object (`subjectId`): its look per slot, null when nothing is
 * attached there.
 */
export interface AttachedLooks {
  "entity-detail": AttachedLook | null;
  "entity-card": AttachedLook | null;
}

/** The answer key `profiles.getEffectiveRenderers` carries the looks under. */
export const ATTACHED_LOOKS_KEY = "attached";

/**
 * What `installed` answers for a key when the host does NOT know yet (the
 * installed-cells read failed or has not returned). It is not `undefined`:
 * `undefined` = "known, and not installed" (the look falls through to the next
 * level); unknown keeps the look the pod chose, so a slow or failed read never
 * silently swaps every object to the base card.
 */
export const INSTALLED_UNKNOWN = "unknown" as const;

export interface ResolveObjectRendererInput {
  subject: RendererSubject;
  effective?: EffectiveRenderersRead;
  installed: (
    key: string
  ) => InstalledRenderer | typeof INSTALLED_UNKNOWN | undefined;
  host: RendererHost;
}

// ── The kind's binding: which answer of getEffectiveRenderers wins ─────────

/**
 * REVERSIBLE PRECEDENCE FLIP, the one line to change. `true`: an UNCONFIGURED
 * kind (`source === "default"`) gives the caller's local fallback the first
 * shot, which is what makes a host's own per-kind renderer reachable at all.
 * `false` restores "the pod's answer always wins", its system default too.
 */
export const PREFER_LOCAL_FALLBACK_OVER_SYSTEM_DEFAULT: boolean = true;

/** The slots the flip applies to (`collection` and `entity-profile` have other doors). */
const SOURCE_AWARE_KINDS: readonly string[] = ["entity-detail", "entity-card"];

/** Which layer of the pod answered (the `sources` map of getEffectiveRenderers). */
type BindingSource = "workspace" | "profile" | "default";

type EffectiveRenderersResult = Record<string, unknown> & {
  sources?: Record<string, BindingSource | null | undefined>;
};

type Picked<R> =
  | { ref: R; via: "binding" | "system-default" }
  | { ref: R; via: "fallback" }
  | { ref: null; via: "none" };

function pickWithVia<R extends RendererCellRef>(
  result: unknown,
  contentKind: string,
  fallback: () => R | null
): Picked<R> {
  const typed = result as EffectiveRenderersResult | undefined;
  const target = typed?.[contentKind] as R | null | undefined;
  const source = typed?.sources?.[contentKind];
  if (target) {
    const isSystemDefault =
      PREFER_LOCAL_FALLBACK_OVER_SYSTEM_DEFAULT &&
      source === "default" &&
      SOURCE_AWARE_KINDS.includes(contentKind);
    if (isSystemDefault) {
      const local = fallback();
      if (local) return { ref: local, via: "fallback" };
    }
    return {
      ref: target,
      via: source === "default" ? "system-default" : "binding",
    };
  }
  const local = fallback();
  return local ? { ref: local, via: "fallback" } : { ref: null, via: "none" };
}

/**
 * Decide the winning ref for one slot from a getEffectiveRenderers answer.
 * An EXPLICIT binding (`source` "workspace" or "profile") always wins. When
 * the pod only had its system default (`source === "default"`), `fallback`
 * gets first refusal for a source-aware slot; the default still answers when
 * the fallback yields nothing. A missing entry falls through to `fallback`:
 * `() => null` gets null for "nothing is bound, draw your own thing".
 */
export function pickEffectiveRenderer<R extends RendererCellRef>(
  result: unknown,
  contentKind: string,
  fallback: () => R | null
): R | null {
  return pickWithVia(result, contentKind, fallback).ref;
}

// ── The entity's own override ──────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The per-ENTITY renderer override (`systemData.renderer`, written by
 * `entities.setEntityRenderer`): only a `{ kind: "cell", cellKey }` ref
 * counts. The one reading of that field: no host reads it itself.
 */
export function resolveEntityRendererOverride(
  entity?: { systemData?: unknown } | null
): {
  kind: "cell";
  cellKey: string;
  props: Record<string, unknown>;
  title?: string;
} | null {
  const systemData = entity?.systemData;
  if (!isRecord(systemData)) return null;
  const ref = systemData.renderer;
  if (!isRecord(ref)) return null;
  if (ref.kind !== "cell") return null;
  if (typeof ref.cellKey !== "string" || ref.cellKey.length === 0) return null;
  return {
    kind: "cell",
    cellKey: ref.cellKey,
    props: isRecord(ref.props) ? ref.props : {},
    title: typeof ref.title === "string" ? ref.title : undefined,
  };
}

// ── The view's own binding ─────────────────────────────────────────────────

/**
 * The cell a view is bound to (`config.render.rendererRef`, kind "cell"), or
 * undefined. The one reading of that field: no host reads it itself.
 */
export function readBoundViewCellKey(render: unknown): string | undefined {
  if (render == null || typeof render !== "object") return undefined;
  const ref = (render as { rendererRef?: unknown }).rendererRef;
  if (
    ref != null &&
    typeof ref === "object" &&
    (ref as { kind?: unknown }).kind === "cell"
  ) {
    const key = (ref as { cellKey?: unknown }).cellKey;
    if (typeof key === "string") return key;
  }
  return undefined;
}

/**
 * The part of a view's config its binding is read from: the `render` that
 * `readBoundViewCellKey` and a view subject take. The desktop reads the
 * config ITSELF as `render` and its view settings write the flat
 * `config.rendererRef`; an older nesting, `config.render.rendererRef`, is
 * read when there is no flat one. The one reading of where a view keeps its
 * binding: a host passes a view's config through it, never picks a field.
 */
export function viewBindingRender(config: unknown): unknown {
  if (!isRecord(config)) return undefined;
  if (config.rendererRef !== undefined) return config;
  return config.render;
}

/**
 * A view's config with its renderer bound to one cell: the whole config (the
 * view's write door replaces it) with its flat `rendererRef` set, as the
 * desktop's view settings write it. The one writing of a view's cell binding.
 */
export function viewConfigWithCellBinding(
  config: unknown,
  cellKey: string
): Record<string, unknown> {
  return {
    ...(isRecord(config) ? config : {}),
    rendererRef: { kind: "cell", cellKey },
  };
}

// ── Reading the attached looks out of an answer ───────────────────────────

const SURFACE_TYPES: readonly string[] = ["view", "document", "cell_instance"];

function readLook(value: unknown): AttachedLook | null {
  if (!isRecord(value) || typeof value.body !== "string") return null;
  if (value.hidden === true) return HIDDEN_LOOK;
  const s = value.surface;
  const surface =
    isRecord(s) &&
    typeof s.type === "string" &&
    SURFACE_TYPES.includes(s.type) &&
    typeof s.id === "string" &&
    s.id.length > 0
      ? { type: s.type as AttachedSurfaceRef["type"], id: s.id }
      : null;
  const cellKey =
    typeof value.cellKey === "string" && value.cellKey.length > 0
      ? value.cellKey
      : undefined;
  // A cell needs its key; anything else needs the surface it opens.
  if (value.body === "cell" ? !cellKey : !surface) return null;
  return {
    surface,
    body: value.body,
    ...(cellKey ? { cellKey } : {}),
    ...(isRecord(value.props) ? { props: value.props } : {}),
    ...(typeof value.title === "string" ? { title: value.title } : {}),
  };
}

/**
 * The object's own looks in a `getEffectiveRenderers` answer, or null when
 * the answer does not carry them (the host did not name the object, or the
 * pod predates the field): then, and only then, the legacy mirror is read.
 * The one reading of that field: no host reads it itself.
 */
export function readAttachedLooks(result: unknown): AttachedLooks | null {
  if (!isRecord(result)) return null;
  const looks = result[ATTACHED_LOOKS_KEY];
  if (!isRecord(looks)) return null;
  return {
    "entity-detail": readLook(looks["entity-detail"]),
    "entity-card": readLook(looks["entity-card"]),
  };
}

/** A look that is a cell, as a renderer ref; null for any other body. */
function lookCell(
  look: AttachedLook | null
): (RendererCellRef & { cellKey: string }) | null {
  if (!look || look.body !== "cell" || !look.cellKey) return null;
  return {
    kind: "cell",
    cellKey: look.cellKey,
    props: look.props ?? {},
    ...(look.title !== undefined ? { title: look.title } : {}),
  };
}

/** How a look was chosen: an attachment, or the legacy mirror the pod folded in. */
const lookVia = (look: AttachedLook) =>
  look.surface ? ("attached-surface" as const) : ("entity-override" as const);

// ── The one resolution ─────────────────────────────────────────────────────

function fromFallback(
  local: RendererCellRef | "builtin" | null,
  readFailed: boolean
): RendererResolution {
  if (local === "builtin") return { kind: "builtin", readFailed };
  if (local)
    return { kind: "cell", ref: local, via: "host-fallback", readFailed };
  return { kind: "none", readFailed };
}

const BUILTIN_REF: RendererCellRef = Object.freeze({ kind: "builtin" });

/** The answer slot an object's page is read under (`SLOT_TO_CONTENT_KIND.detail`). */
const PAGE_SLOT = "entity-detail";
/** The slot a KIND's Home is read under: its whole-profile binding. */
const KIND_HOME_SLOT = "entity-profile";

/**
 * An engine object's or a home's page: its attached look, then its binding,
 * then the host's fallback (the header of this module). Shared by both
 * subjects: they differ only in what the host falls back to.
 */
function resolveObjectPage(
  input: ResolveObjectRendererInput,
  self: ReadonlySet<string>
): RendererResolution {
  const { subject, installed, host } = input;
  const fallback = (readFailed: boolean) =>
    fromFallback(host.localFallback(subject), readFailed);
  if (input.effective?.state === "failed") {
    // A failed read still draws something, the host's fallback, and says so.
    const shown = host.localFallback(subject);
    return fromFallback(shown ?? "builtin", true);
  }
  const result =
    input.effective?.state === "ok" ? input.effective.result : undefined;

  // 1. The object's own look: the surface attached in its `detail` slot.
  const look = readAttachedLooks(result)?.[PAGE_SLOT] ?? null;
  const isHome = subject.kind === "home";
  // A KIND's Home is its `entity-profile` binding, not an attached surface:
  // it has no rung 1 and reads the binding under that slot.
  const isKindHome = subject.kind === "home" && subject.of === "profile";
  const slot = isKindHome ? KIND_HOME_SLOT : PAGE_SLOT;
  if (isHome && look?.hidden) {
    return { kind: "none", readFailed: false, hidden: true };
  }
  if (look && !isKindHome) {
    const ref = lookCell(look);
    if (ref) {
      if (!self.has(ref.cellKey) && installed(ref.cellKey)) {
        return { kind: "cell", ref, via: lookVia(look), readFailed: false };
      }
      // A Home is ONE store (lane H3): a cell Home this host cannot run is
      // still THE Home. It is answered as it is, never swapped for the next
      // rung, and the host says it cannot draw it (EXPLAIN, Change Home).
      if (isHome) {
        return { kind: "cell", ref, via: lookVia(look), readFailed: false };
      }
    } else if (look.surface) {
      return {
        kind: "surface",
        surface: look.surface,
        body: look.body,
        ...(look.title !== undefined ? { title: look.title } : {}),
        via: "attached-surface",
        readFailed: false,
      };
    }
  }

  // A Home is never a binding (lane H3, design "Home: one door"): what is
  // not attached in the scope's `detail` slot is no Home, and the host
  // answers (pod admin: the invitation).
  if (isHome && !isKindHome) return fallback(false);

  // 2. Its binding: the per-object row, then the kind-wide row (the store's
  // ladder ranked them). `default` is the pod's hardcoded entity fallback:
  // nothing is bound to this object.
  const typed = result as EffectiveRenderersResult | undefined;
  const bound = (typed as unknown as Record<string, unknown> | undefined)?.[
    slot
  ] as RendererCellRef | null | undefined;
  const source = (
    typed?.sources as unknown as
      Record<string, string | null | undefined> | undefined
  )?.[slot];
  if (bound && source && source !== "default") {
    // A bound cell counts only when it can be drawn here (`installed`);
    // else the next level answers: the host's fallback.
    if (
      bound.kind === "cell" &&
      typeof bound.cellKey === "string" &&
      bound.cellKey.length > 0 &&
      !self.has(bound.cellKey) &&
      installed(bound.cellKey) !== undefined
    ) {
      return { kind: "cell", ref: bound, via: "binding", readFailed: false };
    }
    const viewId = (bound as { viewId?: unknown }).viewId;
    if (bound.kind === "view" && typeof viewId === "string" && viewId) {
      return {
        kind: "surface",
        surface: { type: "view", id: viewId },
        body: "view",
        ...(typeof bound.title === "string" ? { title: bound.title } : {}),
        via: "binding",
        readFailed: false,
      };
    }
  }

  // 3. The host's fallback.
  return fallback(false);
}

/**
 * A host slot (the command bar): its binding when it names a frame cell made
 * for the slot, then the host's fallback (the header of this module).
 */
function resolveHostSlot(
  input: ResolveObjectRendererInput,
  self: ReadonlySet<string>,
  slot: HostSlot
): RendererResolution {
  const { subject, installed, host } = input;
  if (input.effective?.state === "failed") {
    const shown = host.localFallback(subject);
    return fromFallback(shown ?? "builtin", true);
  }
  const result =
    input.effective?.state === "ok" ? input.effective.result : undefined;
  const typed = result as EffectiveRenderersResult | undefined;
  const bound = typed?.[PAGE_SLOT] as RendererCellRef | null | undefined;
  const source = typed?.sources?.[PAGE_SLOT];
  // `default` is the pod's hardcoded entity fallback: nothing is bound.
  if (
    bound &&
    source &&
    source !== "default" &&
    bound.kind === "cell" &&
    typeof bound.cellKey === "string" &&
    bound.cellKey.length > 0 &&
    !self.has(bound.cellKey)
  ) {
    const cell = installed(bound.cellKey);
    if (
      cell &&
      cell !== INSTALLED_UNKNOWN &&
      cell.runtime === "frame" &&
      cell.contentKind === slot
    ) {
      return { kind: "cell", ref: bound, via: "binding", readFailed: false };
    }
  }
  return fromFallback(host.localFallback(subject), false);
}

/** Which renderer draws `subject`, and how it was chosen. */
export function resolveObjectRenderer(
  input: ResolveObjectRendererInput
): RendererResolution {
  const { subject, installed, host } = input;
  const self = new Set(host.selfKeys ?? []);

  if (subject.kind === "view") {
    const key = readBoundViewCellKey(subject.render);
    if (key) {
      const cell = installed(key);
      if (
        cell &&
        cell !== INSTALLED_UNKNOWN &&
        cell.runtime === "frame" &&
        cell.viewTypes.includes(subject.viewType)
      ) {
        return {
          kind: "cell",
          ref: { kind: "cell", cellKey: key, props: {} },
          via: "view-binding",
          readFailed: false,
        };
      }
    }
    return fromFallback(host.localFallback(subject), false);
  }

  // A document: its own look (the cell attached in its `detail` slot) when
  // that cell is installed here, else the host's fallback (Read, the
  // default editor): a removed or uninstalled look is never an error.
  if (subject.kind === "document") {
    // Slides and pages are edited only by a cell that says it can: a look
    // attached to one draws it.
    if (subject.edits) return fromFallback(host.localFallback(subject), false);
    const failed = input.effective?.state === "failed";
    const result =
      input.effective?.state === "ok" ? input.effective.result : undefined;
    const ref = lookCell(readAttachedLooks(result)?.[PAGE_SLOT] ?? null);
    if (ref && !self.has(ref.cellKey) && installed(ref.cellKey)) {
      return {
        kind: "cell",
        ref,
        via: "attached-surface",
        readFailed: false,
      };
    }
    return fromFallback(host.localFallback(subject), failed);
  }

  if (subject.kind === "engine" || subject.kind === "home") {
    return resolveObjectPage(input, self);
  }

  if (subject.kind === "host-slot") {
    return resolveHostSlot(input, self, subject.slot);
  }

  const failed = input.effective?.state === "failed";
  const result =
    input.effective?.state === "ok" ? input.effective.result : undefined;
  // The object's own look: its attachments when the pod answered them, else
  // (legacy) the `systemData.renderer` mirror.
  const looks = readAttachedLooks(result);
  const override = looks
    ? null
    : resolveEntityRendererOverride({ systemData: subject.systemData });

  if (subject.slot === "entity-card") {
    if (looks) {
      // The card's own look; then the page's, when it is made for a card.
      const card = looks["entity-card"];
      const detail = looks["entity-detail"];
      const cardRef = lookCell(card);
      if (card && cardRef && !self.has(cardRef.cellKey)) {
        if (installed(cardRef.cellKey)) {
          const via = lookVia(card);
          return { kind: "cell", ref: cardRef, via, readFailed: false };
        }
      }
      const pageRef = lookCell(detail);
      if (detail && pageRef && !self.has(pageRef.cellKey)) {
        const pageCellInstalled = installed(pageRef.cellKey);
        if (
          pageCellInstalled &&
          pageCellInstalled !== INSTALLED_UNKNOWN &&
          pageCellInstalled.contentKind === "entity-card"
        ) {
          const via = lookVia(detail);
          return { kind: "cell", ref: pageRef, via, readFailed: false };
        }
      }
    }
    if (override && !self.has(override.cellKey)) {
      const overrideInstalled = installed(override.cellKey);
      if (
        overrideInstalled &&
        overrideInstalled !== INSTALLED_UNKNOWN &&
        overrideInstalled.contentKind === "entity-card"
      ) {
        return {
          kind: "cell",
          ref: override,
          via: "entity-override",
          readFailed: false,
        };
      }
    }
    // No local fallback here: an unconfigured kind's system default wins too.
    const bound = pickWithVia<RendererCellRef>(
      result,
      "entity-card",
      () => null
    );
    if (
      bound.ref &&
      bound.ref.kind === "cell" &&
      typeof bound.ref.cellKey === "string" &&
      !self.has(bound.ref.cellKey) &&
      // Bound, or the pod's system default: only when drawable here, else
      // the host's own card answers.
      installed(bound.ref.cellKey) !== undefined
    ) {
      return {
        kind: "cell",
        ref: bound.ref,
        via: bound.via === "system-default" ? "system-default" : "binding",
        readFailed: failed,
      };
    }
    return fromFallback(host.localFallback(subject), failed);
  }

  // entity-detail: the object's own look wins (instance beats class): an
  // installed cell, or the view or document it opens on.
  const look = looks?.["entity-detail"] ?? null;
  if (look) {
    const ref = lookCell(look);
    if (ref) {
      if (installed(ref.cellKey)) {
        return { kind: "cell", ref, via: lookVia(look), readFailed: false };
      }
    } else if (look.surface) {
      return {
        kind: "surface",
        surface: look.surface,
        body: look.body,
        ...(look.title !== undefined ? { title: look.title } : {}),
        via: "attached-surface",
        readFailed: false,
      };
    }
  }
  // Legacy: any installed override wins.
  if (override && installed(override.cellKey)) {
    return {
      kind: "cell",
      ref: override,
      via: "entity-override",
      readFailed: false,
    };
  }
  const local = () => host.localFallback(subject);
  if (failed) {
    // A failed read still draws something, the host's fallback, and says so.
    const shown = local();
    return fromFallback(shown ?? "builtin", true);
  }
  // `builtin` is a local answer like a cell: it travels through the pick as
  // a marker ref and comes back out as the host's built-in.
  const picked = pickWithVia<RendererCellRef>(result, "entity-detail", () => {
    const l = local();
    return l === "builtin" ? BUILTIN_REF : l;
  });
  if (picked.via === "none") return { kind: "none", readFailed: false };
  if (
    picked.via !== "fallback" &&
    picked.ref.kind === "cell" &&
    typeof picked.ref.cellKey === "string" &&
    installed(picked.ref.cellKey) === undefined
  ) {
    // A bound look that cannot be drawn here: the host's fallback answers.
    return fromFallback(local(), false);
  }
  if (picked.via === "fallback") {
    return picked.ref === BUILTIN_REF
      ? { kind: "builtin", readFailed: false }
      : {
          kind: "cell",
          ref: picked.ref,
          via: "host-fallback",
          readFailed: false,
        };
  }
  return { kind: "cell", ref: picked.ref, via: picked.via, readFailed: false };
}

// ── The cases every host runs through its own adapter ──────────────────────

/** One case as data: the host's registry and fallback are values, not functions. */
export interface RendererResolutionCaseInput {
  subject: RendererSubject;
  effective?: EffectiveRenderersRead;
  installed: readonly InstalledRenderer[];
  selfKeys?: readonly string[];
  localFallback: RendererCellRef | "builtin" | null;
  /**
   * For a host that draws through renderer packs: the packs and choices its
   * `localFallback` is walked from (`resolvePackFallback` over `installed`).
   * A case that carries it states `localFallback` as the walk's answer, so a
   * host with built-ins (which ignores this field) gets the same expected
   * answer, and this module's test pins the walk.
   */
  packs?: RendererPacksCaseInput;
}

/** The packs and choices a pack-drawn host's case is walked from. */
export interface RendererPacksCaseInput {
  packs: readonly RendererPackDefaultsView[];
  choices?: RendererPackChoices | null;
}

export interface RendererResolutionCase {
  name: string;
  input: RendererResolutionCaseInput;
  expected: RendererResolution;
}

/** A case's input as the arguments of `resolveObjectRenderer`. */
export function rendererResolutionCaseArgs(
  input: RendererResolutionCaseInput
): ResolveObjectRendererInput {
  return {
    subject: input.subject,
    effective: input.effective,
    installed: (key) => input.installed.find((c) => c.key === key),
    host: {
      selfKeys: input.selfKeys,
      localFallback: () => input.localFallback,
    },
  };
}

const ENTITY = "11111111-1111-4111-8111-111111111111";
const VIEW = "22222222-2222-4222-8222-222222222222";
const CARD_HOST = "__entity-block";

const cardCell: InstalledRenderer = {
  key: "cell:acme:deal-card",
  runtime: "frame",
  contentKind: "entity-card",
  viewTypes: [],
};
const pageCell: InstalledRenderer = {
  key: "cell:acme:deal-page",
  runtime: "frame",
  contentKind: "entity-detail",
  viewTypes: [],
};
const boardCell: InstalledRenderer = {
  key: "cell:acme:board",
  runtime: "frame",
  contentKind: "collection",
  viewTypes: ["board", "kanban"],
};
const documentCell: InstalledRenderer = {
  key: "cell:synap:document",
  runtime: "frame",
  contentKind: "document",
  viewTypes: [],
};
const directBoard: InstalledRenderer = {
  ...boardCell,
  key: "cell:acme:direct-board",
  runtime: "direct",
};

const card = (systemData?: unknown): RendererSubject => ({
  kind: "entity",
  slot: "entity-card",
  entityId: ENTITY,
  profileSlug: "deal",
  ...(systemData !== undefined ? { systemData } : {}),
});
const page = (systemData?: unknown): RendererSubject => ({
  kind: "entity",
  slot: "entity-detail",
  entityId: ENTITY,
  profileSlug: "deal",
  ...(systemData !== undefined ? { systemData } : {}),
});
const view = (render?: unknown, viewType = "board"): RendererSubject => ({
  kind: "view",
  viewId: VIEW,
  viewType,
  ...(render !== undefined ? { render } : {}),
});
const DOCUMENT = "44444444-4444-4444-8444-444444444444";
/** A look cell made for documents (a report), attached to one document. */
const reportCell: InstalledRenderer = {
  key: "cell:acme:report",
  runtime: "frame",
  contentKind: "document",
  viewTypes: [],
};
const documentSubject = (documentType = "markdown"): RendererSubject => ({
  kind: "document",
  documentId: DOCUMENT,
  documentType,
});
const overrideTo = (cellKey: string) => ({
  renderer: { kind: "cell", cellKey, props: { tone: "warm" } },
});
const overrideRef = (cellKey: string): RendererCellRef => ({
  kind: "cell",
  cellKey,
  props: { tone: "warm" },
  title: undefined,
});
const cellRef = (cellKey: string): RendererCellRef => ({
  kind: "cell",
  cellKey,
  props: {},
});
const answer = (
  slot: string,
  ref: RendererCellRef | null,
  source: BindingSource | null
): EffectiveRenderersRead => ({
  state: "ok",
  result: { [slot]: ref, sources: { [slot]: source } },
});
const hostCard = cellRef("entity-detail-deal");
const INSTANCE = "33333333-3333-4333-8333-333333333333";
const attachedCard: InstalledRenderer = {
  ...cardCell,
  key: "cell:acme:deal-card-attached",
};
const attachedPage: InstalledRenderer = {
  ...pageCell,
  key: "cell:acme:deal-page-attached",
};
/** A cell instance attached to the entity (`links attaches`). */
const cellLook = (cellKey: string): AttachedLook => ({
  surface: { type: "cell_instance", id: INSTANCE },
  body: "cell",
  cellKey,
  props: {},
});
/** An answer that carries the object's looks (the host named the object). */
const withLooks = (
  looks: Partial<AttachedLooks>,
  bound?: { slot: string; ref: RendererCellRef; source: BindingSource }
): EffectiveRenderersRead => ({
  state: "ok",
  result: {
    ...(bound
      ? { [bound.slot]: bound.ref, sources: { [bound.slot]: bound.source } }
      : {}),
    [ATTACHED_LOOKS_KEY]: {
      "entity-detail": null,
      "entity-card": null,
      ...looks,
    },
  },
});

const PLAYBOOK = "55555555-5555-4555-8555-555555555555";
const SPACE = "66666666-6666-4666-8666-666666666666";
const PROJECT = "77777777-7777-4777-8777-777777777777";
const GOAL = "88888888-8888-4888-8888-888888888881";
const SESSION = "99999999-9999-4999-8999-999999999991";
const HOME_VIEW = "88888888-8888-4888-8888-888888888888";
const HOME_DOC = "99999999-9999-4999-8999-999999999999";
const playbookCell: InstalledRenderer = {
  key: "cell:acme:playbook-page",
  runtime: "frame",
  contentKind: "entity-detail",
  viewTypes: [],
};
const attachedPlaybookCell: InstalledRenderer = {
  ...playbookCell,
  key: "cell:acme:playbook-page-attached",
};
/** The bundle's default for an engine kind (pod admin: `defaults.<kind>`). */
const bundlePlaybook = cellRef("cell:synap-renderers:playbook");
const engine = (objectKind: EngineObjectKind): RendererSubject => ({
  kind: "engine",
  objectKind,
  slot: "detail",
  objectId: PLAYBOOK,
});
const home = (of: HomeOwnerKind): RendererSubject => ({
  kind: "home",
  of,
  id:
    of === "workspace"
      ? SPACE
      : of === "project"
        ? PROJECT
        : of === "track"
          ? GOAL
          : of === "session"
            ? SESSION
            : "finding",
});
/** The command bar, the host slot every host resolves (contract 22). */
const commandBar: RendererSubject = { kind: "host-slot", slot: "command-bar" };
const barCell: InstalledRenderer = {
  key: "cell:acme:command-bar",
  runtime: "frame",
  contentKind: "command-bar",
  viewTypes: [],
};
/** The bundle's default bar (pod admin: `defaults["command-bar"]`). */
const bundleBar = cellRef("cell:synap-renderers:command-bar");
/** A page answer: the object's binding under `entity-detail`, and its looks. */
const pageAnswer = (input: {
  bound?: { ref: RendererCellRef; source: string };
  look?: AttachedLook | null;
  /** The store row that answered: one object (its id) or the whole kind (null). */
  bindingSubjectId?: string | null;
}): EffectiveRenderersRead => ({
  state: "ok",
  result: {
    "entity-detail": input.bound?.ref ?? null,
    sources: { "entity-detail": input.bound?.source ?? null },
    ...(input.bindingSubjectId !== undefined
      ? {
          bindings: {
            "entity-detail": {
              scope: input.bound?.source,
              subjectId: input.bindingSubjectId,
            },
          },
        }
      : {}),
    ...(input.look !== undefined
      ? {
          [ATTACHED_LOOKS_KEY]: {
            "entity-detail": input.look,
            "entity-card": null,
          },
        }
      : {}),
  },
});

// ── Renderer packs (decision d69849d3): two packs on one pod ──
const SYNAP_PACK = "synap-renderers";
const ACME_PACK = "acme-pack";
const synapPack: RendererPackDefaultsView = {
  slug: SYNAP_PACK,
  defaults: {
    document: "document",
    views: { table: "collection", kanban: "board" },
  },
};
const acmePack: RendererPackDefaultsView = {
  slug: ACME_PACK,
  // Declares a kanban cell it does not ship: never drawn.
  defaults: { views: { table: "grid", kanban: "missing" } },
};
const synapCollection: InstalledRenderer = {
  key: "cell:synap-renderers:collection",
  runtime: "frame",
  contentKind: "collection",
  viewTypes: ["table", "list"],
};
const synapBoard: InstalledRenderer = {
  key: "cell:synap-renderers:board",
  runtime: "frame",
  contentKind: "collection",
  viewTypes: ["kanban"],
};
const synapDocument: InstalledRenderer = {
  key: "cell:synap-renderers:document",
  runtime: "frame",
  contentKind: "document",
  viewTypes: [],
};
const acmeGrid: InstalledRenderer = {
  key: "cell:acme-pack:grid",
  runtime: "frame",
  contentKind: "collection",
  viewTypes: ["table"],
};
const packCells = [synapCollection, synapBoard, synapDocument, acmeGrid];
const bothPacks = [synapPack, acmePack];

/**
 * Every branch of the precedence, as data. A host proves it DELEGATES by
 * running each case through its own adapter (not only through
 * `resolveObjectRenderer`) and getting `expected`.
 *
 * Two branches are pinned in this module's own test instead, until every
 * host names the object (`subjectId`) and reads the looks from the answer:
 * a page whose answer carries its looks ignores the legacy mirror (the
 * desktop still reads its mirror before it asks), and a page that opens on
 * an attached view or document (`kind: "surface"`; only pod admin opens it).
 * The engine and home rows below do carry `kind: "surface"` answers: only
 * pod admin draws those subjects, and every other host filters the table by
 * `subject.kind`.
 */
export const RENDERER_RESOLUTION_CASES: readonly RendererResolutionCase[] = [
  // ── entity-card ──
  {
    name: "card: an installed entity-card override wins over a binding",
    input: {
      subject: card(overrideTo(cardCell.key)),
      effective: answer("entity-card", cellRef("cell:acme:other"), "workspace"),
      installed: [cardCell],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: {
      kind: "cell",
      ref: overrideRef(cardCell.key),
      via: "entity-override",
      readFailed: false,
    },
  },
  {
    name: "card: an override that is not installed falls through to the host",
    input: {
      subject: card(overrideTo("cell:gone:card")),
      installed: [cardCell],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "card: an override made for the entity's page does not replace its card",
    input: {
      subject: card(overrideTo(pageCell.key)),
      installed: [pageCell],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "card: an override to the host itself is refused (it would recurse)",
    input: {
      subject: card(overrideTo(CARD_HOST)),
      installed: [{ ...cardCell, key: CARD_HOST }],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "card: a workspace binding to a cell wins",
    input: {
      subject: card(),
      effective: answer("entity-card", cellRef(cardCell.key), "workspace"),
      installed: [cardCell],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: {
      kind: "cell",
      ref: cellRef(cardCell.key),
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "card: the system default wins over the host's own card (no local fallback on a card)",
    input: {
      subject: card(),
      effective: answer("entity-card", cellRef(cardCell.key), "default"),
      installed: [cardCell],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: {
      kind: "cell",
      ref: cellRef(cardCell.key),
      via: "system-default",
      readFailed: false,
    },
  },
  {
    name: "card: a binding to the host itself is refused",
    input: {
      subject: card(),
      effective: answer("entity-card", cellRef(CARD_HOST), "profile"),
      installed: [],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "card: a binding that is not a cell gives the host's card",
    input: {
      subject: card(),
      effective: answer(
        "entity-card",
        { kind: "view-adapter", adapterKey: "list" },
        "profile"
      ),
      installed: [],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "card: nothing bound gives the host's fallback cell (a host with no built-in)",
    input: {
      subject: card(),
      effective: { state: "ok", result: {} },
      installed: [],
      localFallback: cellRef("cell:synap-renderers:entity-card"),
    },
    expected: {
      kind: "cell",
      ref: cellRef("cell:synap-renderers:entity-card"),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "card: a failed read gives the host's card, marked failed",
    input: {
      subject: card(),
      effective: { state: "failed" },
      installed: [],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: true },
  },
  {
    name: "card: the cell attached in its card slot wins over the binding",
    input: {
      subject: card(overrideTo(cardCell.key)),
      effective: withLooks(
        { "entity-card": cellLook(attachedCard.key) },
        {
          slot: "entity-card",
          ref: cellRef(cardCell.key),
          source: "workspace",
        }
      ),
      installed: [cardCell, attachedCard],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: {
      kind: "cell",
      ref: cellRef(attachedCard.key),
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "card: the page's attached look draws the card when it is a card cell",
    input: {
      subject: card(),
      effective: withLooks({ "entity-detail": cellLook(attachedCard.key) }),
      installed: [attachedCard],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: {
      kind: "cell",
      ref: cellRef(attachedCard.key),
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "card: the page's attached look made for a page leaves the card to the kind",
    input: {
      subject: card(),
      effective: withLooks(
        { "entity-detail": cellLook(pageCell.key) },
        { slot: "entity-card", ref: cellRef(cardCell.key), source: "profile" }
      ),
      installed: [cardCell, pageCell],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: {
      kind: "cell",
      ref: cellRef(cardCell.key),
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "card: an answer that carries the object's looks retires the legacy override",
    input: {
      subject: card(overrideTo(cardCell.key)),
      effective: withLooks({}),
      installed: [cardCell],
      selfKeys: [CARD_HOST],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  // ── entity-detail ──
  {
    name: "page: the cell attached in its detail slot wins over the binding",
    input: {
      subject: page(),
      effective: withLooks(
        { "entity-detail": cellLook(attachedPage.key) },
        {
          slot: "entity-detail",
          ref: cellRef(pageCell.key),
          source: "workspace",
        }
      ),
      installed: [pageCell, attachedPage],
      localFallback: hostCard,
    },
    expected: {
      kind: "cell",
      ref: cellRef(attachedPage.key),
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "page: an attached cell that is not installed falls through to the binding",
    input: {
      subject: page(),
      effective: withLooks(
        { "entity-detail": cellLook("cell:gone:page") },
        {
          slot: "entity-detail",
          ref: cellRef(pageCell.key),
          source: "profile",
        }
      ),
      installed: [pageCell],
      localFallback: hostCard,
    },
    expected: {
      kind: "cell",
      ref: cellRef(pageCell.key),
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "page: any installed override wins, whatever slot it was made for",
    input: {
      subject: page(overrideTo(cardCell.key)),
      effective: answer("entity-detail", cellRef(pageCell.key), "workspace"),
      installed: [cardCell, pageCell],
      localFallback: hostCard,
    },
    expected: {
      kind: "cell",
      ref: overrideRef(cardCell.key),
      via: "entity-override",
      readFailed: false,
    },
  },
  {
    name: "page: an override that is not installed falls through to the binding",
    input: {
      subject: page(overrideTo("cell:gone:page")),
      effective: answer("entity-detail", cellRef(pageCell.key), "profile"),
      installed: [pageCell],
      localFallback: hostCard,
    },
    expected: {
      kind: "cell",
      ref: cellRef(pageCell.key),
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "page: an explicit binding beats the host's own page",
    input: {
      subject: page(),
      effective: answer("entity-detail", cellRef(pageCell.key), "workspace"),
      installed: [pageCell],
      localFallback: hostCard,
    },
    expected: {
      kind: "cell",
      ref: cellRef(pageCell.key),
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "page: an unconfigured kind gives the host's own page the first shot",
    input: {
      subject: page(),
      effective: answer("entity-detail", cellRef("entity-detail"), "default"),
      installed: [],
      localFallback: hostCard,
    },
    expected: {
      kind: "cell",
      ref: hostCard,
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "page: an unconfigured kind and a host built-in: the built-in",
    input: {
      subject: page(),
      effective: answer("entity-detail", cellRef("entity-detail"), "default"),
      installed: [],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "page: the system default answers when the host has nothing and the cell is installed",
    input: {
      subject: page(),
      effective: answer("entity-detail", cellRef("entity-detail"), "default"),
      installed: [{ ...pageCell, key: "entity-detail" }],
      localFallback: null,
    },
    expected: {
      kind: "cell",
      ref: cellRef("entity-detail"),
      via: "system-default",
      readFailed: false,
    },
  },
  {
    name: "page: a system default that is not installed here is not drawn: nothing, the host's own page",
    input: {
      subject: page(),
      effective: answer("entity-detail", cellRef("entity-detail"), "default"),
      installed: [],
      localFallback: null,
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "page: nothing bound and nothing local: none",
    input: {
      subject: page(),
      effective: { state: "ok", result: {} },
      installed: [],
      localFallback: null,
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "page: a failed read gives the host's fallback, marked failed",
    input: {
      subject: page(),
      effective: { state: "failed" },
      installed: [],
      localFallback: hostCard,
    },
    expected: {
      kind: "cell",
      ref: hostCard,
      via: "host-fallback",
      readFailed: true,
    },
  },
  {
    name: "page: a failed read with nothing local still draws the host's built-in",
    input: {
      subject: page(),
      effective: { state: "failed" },
      installed: [],
      localFallback: null,
    },
    expected: { kind: "builtin", readFailed: true },
  },
  // ── view ──
  {
    name: "view: a bound frame cell that declares the view type wins",
    input: {
      subject: view({ rendererRef: { kind: "cell", cellKey: boardCell.key } }),
      installed: [boardCell],
      localFallback: "builtin",
    },
    expected: {
      kind: "cell",
      ref: cellRef(boardCell.key),
      via: "view-binding",
      readFailed: false,
    },
  },
  {
    name: "view: a bound cell that runs outside a frame is refused",
    input: {
      subject: view({
        rendererRef: { kind: "cell", cellKey: directBoard.key },
      }),
      installed: [directBoard],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "view: a bound cell that does not declare this view type is refused",
    input: {
      subject: view(
        { rendererRef: { kind: "cell", cellKey: boardCell.key } },
        "calendar"
      ),
      installed: [boardCell],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "view: a bound cell that is not installed is refused",
    input: {
      subject: view({
        rendererRef: { kind: "cell", cellKey: "cell:gone:board" },
      }),
      installed: [boardCell],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "view: a view-adapter binding is the host's own business",
    input: {
      subject: view({
        rendererRef: { kind: "view-adapter", adapterKey: "kanban" },
      }),
      installed: [boardCell],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "view: unbound, a host with no built-in draws its default cell",
    input: {
      subject: view(),
      installed: [boardCell],
      localFallback: cellRef(boardCell.key),
    },
    expected: {
      kind: "cell",
      ref: cellRef(boardCell.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "view: unbound and nothing local: none",
    input: { subject: view(), installed: [], localFallback: null },
    expected: { kind: "none", readFailed: false },
  },
  // ── document ──
  {
    name: "document: the host's document cell draws it",
    input: {
      subject: documentSubject(),
      installed: [documentCell],
      localFallback: cellRef(documentCell.key),
    },
    expected: {
      kind: "cell",
      ref: cellRef(documentCell.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "document: a host with a built-in editor draws its own",
    input: {
      subject: documentSubject(),
      installed: [documentCell],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "document: nothing local: none (the host's own reader)",
    input: {
      subject: documentSubject("pdf"),
      installed: [documentCell],
      localFallback: null,
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "document: its own look, the cell attached in its detail slot, draws it",
    input: {
      subject: documentSubject(),
      effective: withLooks({ "entity-detail": cellLook(reportCell.key) }),
      installed: [documentCell, reportCell],
      localFallback: cellRef(documentCell.key),
    },
    expected: {
      kind: "cell",
      ref: cellRef(reportCell.key),
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "document: no look attached: exactly as before, the host's editor",
    input: {
      subject: documentSubject(),
      effective: withLooks({}),
      installed: [documentCell, reportCell],
      localFallback: cellRef(documentCell.key),
    },
    expected: {
      kind: "cell",
      ref: cellRef(documentCell.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "document: a look whose cell was removed or uninstalled falls back to Read (the editor), never an error",
    input: {
      subject: documentSubject(),
      effective: withLooks({ "entity-detail": cellLook(reportCell.key) }),
      installed: [documentCell],
      localFallback: cellRef(documentCell.key),
    },
    expected: {
      kind: "cell",
      ref: cellRef(documentCell.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "document: a look that is not a cell is not a document's look: the host's editor",
    input: {
      subject: documentSubject(),
      effective: withLooks({
        "entity-detail": {
          surface: { type: "view", id: VIEW },
          body: "view",
        },
      }),
      installed: [documentCell],
      localFallback: cellRef(documentCell.key),
    },
    expected: {
      kind: "cell",
      ref: cellRef(documentCell.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "document: a look naming the host itself is never drawn inside it",
    input: {
      subject: documentSubject(),
      effective: withLooks({ "entity-detail": cellLook(reportCell.key) }),
      installed: [documentCell, reportCell],
      selfKeys: [reportCell.key],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "document: a failed look read still draws the editor, and says so",
    input: {
      subject: documentSubject(),
      effective: { state: "failed" },
      installed: [documentCell, reportCell],
      localFallback: cellRef(documentCell.key),
    },
    expected: {
      kind: "cell",
      ref: cellRef(documentCell.key),
      via: "host-fallback",
      readFailed: true,
    },
  },
  // ── engine (a playbook, an automation, a run, a capability: its page) ──
  {
    name: "engine: the cell attached in its detail slot wins over its binding",
    input: {
      subject: engine("playbook"),
      effective: pageAnswer({
        look: cellLook(attachedPlaybookCell.key),
        bound: { ref: cellRef(playbookCell.key), source: "workspace" },
      }),
      installed: [playbookCell, attachedPlaybookCell],
      localFallback: bundlePlaybook,
    },
    expected: {
      kind: "cell",
      ref: cellRef(attachedPlaybookCell.key),
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "engine: an attached view opens the object on that view",
    input: {
      subject: engine("playbook"),
      effective: pageAnswer({
        look: { surface: { type: "view", id: HOME_VIEW }, body: "bento" },
        bound: { ref: cellRef(playbookCell.key), source: "pod" },
      }),
      installed: [playbookCell],
      localFallback: bundlePlaybook,
    },
    expected: {
      kind: "surface",
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "engine: an attached cell that is not installed falls through to its binding",
    input: {
      subject: engine("playbook"),
      effective: pageAnswer({
        look: cellLook("cell:gone:playbook"),
        bound: { ref: cellRef(playbookCell.key), source: "user" },
      }),
      installed: [playbookCell],
      localFallback: bundlePlaybook,
    },
    expected: {
      kind: "cell",
      ref: cellRef(playbookCell.key),
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "engine: its own binding beats the bundle's default for its kind",
    input: {
      subject: engine("automation"),
      effective: pageAnswer({
        bound: { ref: cellRef(playbookCell.key), source: "workspace" },
        bindingSubjectId: PLAYBOOK,
      }),
      installed: [playbookCell],
      localFallback: bundlePlaybook,
    },
    expected: {
      kind: "cell",
      ref: cellRef(playbookCell.key),
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "engine: a kind-wide pod binding answers when the object has none",
    input: {
      subject: engine("run"),
      effective: pageAnswer({
        bound: { ref: cellRef(playbookCell.key), source: "pod" },
        bindingSubjectId: null,
      }),
      installed: [playbookCell],
      localFallback: bundlePlaybook,
    },
    expected: {
      kind: "cell",
      ref: cellRef(playbookCell.key),
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "engine: an unbound answer (the pod's entity default) gives the bundle's default",
    input: {
      subject: engine("run"),
      effective: pageAnswer({
        bound: { ref: cellRef("entity-detail"), source: "default" },
      }),
      installed: [],
      localFallback: bundlePlaybook,
    },
    expected: {
      kind: "cell",
      ref: bundlePlaybook,
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "engine: a binding to the host itself is refused",
    input: {
      subject: engine("capability"),
      effective: pageAnswer({
        bound: { ref: cellRef("cell:synap-renderers:playbook"), source: "pod" },
      }),
      installed: [],
      selfKeys: ["cell:synap-renderers:playbook"],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "engine: nothing bound and no bundle default: none (the host's own page)",
    input: {
      subject: engine("capability"),
      effective: { state: "ok", result: {} },
      installed: [],
      localFallback: null,
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "engine: a failed read gives the host's fallback, marked failed",
    input: {
      subject: engine("automation"),
      effective: { state: "failed" },
      installed: [playbookCell],
      localFallback: bundlePlaybook,
    },
    expected: {
      kind: "cell",
      ref: bundlePlaybook,
      via: "host-fallback",
      readFailed: true,
    },
  },
  // ── home (a workspace's or a project's Home) ──
  {
    name: "home: unbound, nothing is drawn (decision 544dfb81)",
    input: {
      subject: home("workspace"),
      effective: pageAnswer({
        bound: { ref: cellRef("entity-detail"), source: "default" },
        look: null,
      }),
      installed: [],
      localFallback: null,
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "engine: a binding to a view opens the object on that view",
    input: {
      subject: engine("playbook"),
      effective: pageAnswer({
        bound: {
          ref: { kind: "view", viewId: HOME_VIEW, title: "Pipeline" },
          source: "workspace",
        },
        bindingSubjectId: PLAYBOOK,
      }),
      installed: [],
      localFallback: bundlePlaybook,
    },
    expected: {
      kind: "surface",
      surface: { type: "view", id: HOME_VIEW },
      body: "view",
      title: "Pipeline",
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "home: a cell left in the home binding is no Home (one store, lane H3)",
    input: {
      subject: home("workspace"),
      effective: pageAnswer({
        bound: { ref: cellRef(boardCell.key), source: "workspace" },
        bindingSubjectId: SPACE,
      }),
      installed: [boardCell],
      localFallback: null,
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "home: a goal opens on the page attached in its detail slot",
    input: {
      subject: home("track"),
      effective: pageAnswer({
        look: { surface: { type: "document", id: HOME_DOC }, body: "html" },
      }),
      installed: [],
      localFallback: null,
    },
    expected: {
      kind: "surface",
      surface: { type: "document", id: HOME_DOC },
      body: "html",
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "home: a session opens on the page attached in its detail slot",
    input: {
      subject: home("session"),
      effective: pageAnswer({
        look: { surface: { type: "document", id: HOME_DOC }, body: "html" },
      }),
      installed: [],
      localFallback: null,
    },
    expected: {
      kind: "surface",
      surface: { type: "document", id: HOME_DOC },
      body: "html",
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "home: one the reader cannot open is said, never drawn as no Home (the host's fallback)",
    input: {
      subject: home("project"),
      effective: pageAnswer({ look: HIDDEN_LOOK }),
      installed: [boardCell],
      localFallback: cellRef(boardCell.key),
    },
    expected: { kind: "none", readFailed: false, hidden: true },
  },
  {
    name: "home: a view left in a project's home binding is no Home",
    input: {
      subject: home("project"),
      effective: pageAnswer({
        bound: {
          ref: { kind: "view", viewId: HOME_VIEW, title: "Pipeline" },
          source: "pod",
        },
        bindingSubjectId: PROJECT,
      }),
      installed: [],
      localFallback: null,
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "home: a kind's Home is its entity-profile binding, a view opens as the Home",
    input: {
      subject: home("profile"),
      effective: {
        state: "ok",
        result: {
          "entity-profile": {
            kind: "view",
            viewId: HOME_VIEW,
            title: "Findings",
          },
          sources: { "entity-profile": "pod" },
        },
      },
      installed: [],
      localFallback: null,
    },
    expected: {
      kind: "surface",
      surface: { type: "view", id: HOME_VIEW },
      body: "view",
      title: "Findings",
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "home: a kind with nothing bound draws its default design (the host's, none here)",
    input: {
      subject: home("profile"),
      effective: {
        state: "ok",
        result: {
          "entity-profile": null,
          sources: { "entity-profile": "default" },
        },
      },
      installed: [],
      localFallback: null,
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "home: an attached view is the Home",
    input: {
      subject: home("workspace"),
      effective: pageAnswer({
        look: { surface: { type: "view", id: HOME_VIEW }, body: "bento" },
      }),
      installed: [],
      localFallback: null,
    },
    expected: {
      kind: "surface",
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "home: an attached cell this host cannot run is still the Home, for the host to explain",
    input: {
      subject: home("workspace"),
      effective: pageAnswer({
        look: cellLook("cell:builder-workspace:home"),
        bound: { ref: cellRef(boardCell.key), source: "workspace" },
      }),
      installed: [boardCell],
      localFallback: null,
    },
    expected: {
      kind: "cell",
      ref: cellRef("cell:builder-workspace:home"),
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "home: a website start page is the browser's; nothing is drawn here",
    input: {
      subject: home("workspace"),
      effective: pageAnswer({
        bound: {
          ref: { kind: "url", url: "https://example.com" },
          source: "workspace",
        },
      }),
      installed: [],
      localFallback: null,
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "home: a page attached to a project opens its Home on that page",
    input: {
      subject: home("project"),
      effective: pageAnswer({
        look: { surface: { type: "document", id: HOME_DOC }, body: "html" },
        bound: { ref: cellRef(boardCell.key), source: "workspace" },
      }),
      installed: [boardCell],
      localFallback: null,
    },
    expected: {
      kind: "surface",
      surface: { type: "document", id: HOME_DOC },
      body: "html",
      via: "attached-surface",
      readFailed: false,
    },
  },
  {
    name: "command bar: a bound bar cell draws it (a space's choice beats the pod's default)",
    input: {
      subject: commandBar,
      effective: pageAnswer({
        bound: { ref: cellRef(barCell.key), source: "workspace" },
      }),
      installed: [barCell],
      localFallback: bundleBar,
    },
    expected: {
      kind: "cell",
      ref: cellRef(barCell.key),
      via: "binding",
      readFailed: false,
    },
  },
  {
    name: "command bar: nothing bound, the bundle's default bar",
    input: {
      subject: commandBar,
      effective: pageAnswer({
        bound: { ref: cellRef("__entity-detail"), source: "default" },
      }),
      installed: [barCell],
      localFallback: bundleBar,
    },
    expected: {
      kind: "cell",
      ref: bundleBar,
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "command bar: no bundle bar, the host's own built-in",
    input: {
      subject: commandBar,
      effective: pageAnswer({}),
      installed: [],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "command bar: a bound cell that is not installed falls back",
    input: {
      subject: commandBar,
      effective: pageAnswer({
        bound: { ref: cellRef("cell:gone:command-bar"), source: "workspace" },
      }),
      installed: [barCell],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "command bar: a bound cell made for another slot is never an empty bar",
    input: {
      subject: commandBar,
      effective: pageAnswer({
        bound: { ref: cellRef(pageCell.key), source: "workspace" },
      }),
      installed: [pageCell, barCell],
      localFallback: bundleBar,
    },
    expected: {
      kind: "cell",
      ref: bundleBar,
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "command bar: a bound bar that runs outside a frame falls back",
    input: {
      subject: commandBar,
      effective: pageAnswer({
        bound: { ref: cellRef(barCell.key), source: "workspace" },
      }),
      installed: [{ ...barCell, runtime: "direct" }],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "command bar: a binding to the host itself is ignored",
    input: {
      subject: commandBar,
      effective: pageAnswer({
        bound: { ref: cellRef(barCell.key), source: "workspace" },
      }),
      installed: [barCell],
      selfKeys: [barCell.key],
      localFallback: "builtin",
    },
    expected: { kind: "builtin", readFailed: false },
  },
  {
    name: "command bar: a failed read still opens a bar, marked",
    input: {
      subject: commandBar,
      effective: { state: "failed" },
      installed: [barCell],
      localFallback: bundleBar,
    },
    expected: {
      kind: "cell",
      ref: bundleBar,
      via: "host-fallback",
      readFailed: true,
    },
  },
  {
    name: "command bar: a failed read with no bundle bar opens the built-in",
    input: {
      subject: commandBar,
      effective: { state: "failed" },
      installed: [],
      localFallback: null,
    },
    expected: { kind: "builtin", readFailed: true },
  },
  // ── the host's fallback through renderer packs (decision d69849d3) ──
  // Each `localFallback` below IS `resolvePackFallback` over `packs` and
  // `installed` (pinned by this module's test), so a host with built-ins
  // gets the same answer.
  {
    name: "pack: the pack chosen for the content type draws it",
    input: {
      subject: view(undefined, "table"),
      installed: packCells,
      localFallback: cellRef(acmeGrid.key),
      packs: {
        packs: bothPacks,
        choices: { default: SYNAP_PACK, types: { "views.table": ACME_PACK } },
      },
    },
    expected: {
      kind: "cell",
      ref: cellRef(acmeGrid.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "pack: a type with no choice of its own is drawn by the default pack",
    input: {
      subject: view(undefined, "table"),
      installed: packCells,
      localFallback: cellRef(acmeGrid.key),
      packs: { packs: bothPacks, choices: { default: ACME_PACK, types: {} } },
    },
    expected: {
      kind: "cell",
      ref: cellRef(acmeGrid.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "pack: a chosen pack that was removed falls to the default pack",
    input: {
      subject: view(undefined, "table"),
      installed: packCells,
      localFallback: cellRef(synapCollection.key),
      packs: {
        packs: bothPacks,
        choices: { default: SYNAP_PACK, types: { "views.table": "gone-pack" } },
      },
    },
    expected: {
      kind: "cell",
      ref: cellRef(synapCollection.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "pack: a chosen pack that lacks the cell falls to the default pack",
    input: {
      subject: view(undefined, "kanban"),
      installed: packCells,
      localFallback: cellRef(synapBoard.key),
      packs: {
        packs: bothPacks,
        choices: { default: SYNAP_PACK, types: { "views.kanban": ACME_PACK } },
      },
    },
    expected: {
      kind: "cell",
      ref: cellRef(synapBoard.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "pack: the default pack that does not draw the type gives the basic look",
    input: {
      subject: documentSubject(),
      installed: packCells,
      localFallback: null,
      packs: { packs: bothPacks, choices: { default: ACME_PACK, types: {} } },
    },
    expected: { kind: "none", readFailed: false },
  },
  {
    name: "pack: no choice and one pack: that pack draws, as before packs",
    input: {
      subject: documentSubject(),
      installed: [synapCollection, synapDocument],
      localFallback: cellRef(synapDocument.key),
      packs: { packs: [synapPack], choices: null },
    },
    expected: {
      kind: "cell",
      ref: cellRef(synapDocument.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "pack: two packs and no default chosen: the oldest install (marked Default) draws an unchosen type",
    input: {
      subject: view(undefined, "kanban"),
      installed: packCells,
      localFallback: cellRef(synapBoard.key),
      packs: {
        packs: bothPacks,
        choices: { default: null, types: { "views.table": ACME_PACK } },
      },
    },
    expected: {
      kind: "cell",
      ref: cellRef(synapBoard.key),
      via: "host-fallback",
      readFailed: false,
    },
  },
  {
    name: "pack: the view's own bound cell beats the pod's packs",
    input: {
      subject: view(
        { rendererRef: { kind: "cell", cellKey: synapCollection.key } },
        "table"
      ),
      installed: packCells,
      localFallback: cellRef(acmeGrid.key),
      packs: {
        packs: bothPacks,
        choices: { default: SYNAP_PACK, types: { "views.table": ACME_PACK } },
      },
    },
    expected: {
      kind: "cell",
      ref: cellRef(synapCollection.key),
      via: "view-binding",
      readFailed: false,
    },
  },
];
