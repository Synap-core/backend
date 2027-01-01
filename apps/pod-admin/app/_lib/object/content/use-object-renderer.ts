"use client";

/**
 * Which renderer draws an object in pod admin: the ONE resolution
 * (`resolveObjectRenderer`, `@synap-core/types/renderer-resolution`), fed
 * with what only this host knows.
 *
 *   installed      the pod's frame and HTML page cells (`renderers.status`)
 *   effective      the bindings (`profiles.getEffectiveRenderers`): an
 *                  entity slot's kind, an engine object's or a scope's Home
 *                  (`profileSlug` = its stored subject kind, `subjectId` =
 *                  the object), a document's own look (`target`, drawn
 *                  with the editor while it is read); a view reads none
 *   localFallback  the pod's PACKS (decision d69849d3): the pack chosen for
 *                  the subject's content type, else the default pack, else
 *                  the only pack (`resolvePackFallback`, the one walk), its
 *                  default cell for the slot, the view type, (a text
 *                  document) `document`, or an engine object's kind, when
 *                  that cell is installed; else nothing. Pod admin has no
 *                  built-in renderer of its own: when nothing resolves, the
 *                  page draws its own content (an engine object: its
 *                  hand-drawn page). A scope's Home has NO fallback
 *                  (decision 544dfb81, founder 7 Dec 2026: no look is drawn
 *                  by default): nothing bound, the page invites to make one.
 *
 * Pod admin never re-derives the precedence: `resolveForPodAdmin` is the
 * adapter the hook calls, and its test runs every `RENDERER_RESOLUTION_CASES`
 * case through it.
 *
 * States: loading · failed (the status read failed: never "nothing to
 * draw"; it carries its cause, step `resolve`) · resolved (a cell, or nothing, each with `readFailed` when the
 * bindings read failed).
 *
 * A pod with no frame cell that could draw the subject (a self-hosted pod
 * with no bundle, a view type no installed cell declares) resolves to
 * nothing as soon as the status answers: the bindings are not read, and
 * the page draws its own content with no skeleton. A record's page
 * (`entity-detail`) still reads them: its own look may be an attached page
 * (`readsBindings`), which needs no cell.
 */

import {
  resolveObjectRenderer,
  readAttachedLooks,
  resolvePackFallback,
  subjectContentType,
  type AttachedLook,
  type EffectiveRenderersRead,
  type EngineObjectKind,
  type InstalledRenderer,
  type RendererCellRef,
  type RendererResolution,
  type RendererPackChoices,
  type RendererResolutionCaseInput,
  type RendererSubject,
} from "@synap-core/types/renderer-resolution";
import { isInstalledRenderableKey } from "@synap-core/types/renderables";
import { trpc } from "../../../../lib/trpc";
import { readFailure, type DrawFailure } from "./draw-failure";
import {
  overlayLocalPack,
  type LocalPackOverlay,
} from "./local-pack/local-pack-model";
import { useLocalPack } from "./local-pack/local-pack-provider";

/** A pack's defaults, by the pack's cell KEY (`board`); the cell is `cell:<slug>:<key>`. */
export type RendererPackDefaults = {
  "entity-card"?: string;
  "entity-detail"?: string;
  views?: Record<string, string>;
  /** The live document editor (frame contract v6, `defaults.document`). */
  document?: string;
  /** Where slides are edited by hand (frame contract 66, `defaults.slides`). */
  slides?: string;
  /** Where a made page is edited by hand (frame contract 73, `defaults.page`). */
  page?: string;
  /** The command bar ⌘K opens (frame contract 22, `defaults["command-bar"]`). */
  "command-bar"?: string;
} & Partial<Record<EngineObjectKind, string>>;

/** One installed pack (`renderers.status.packs`). */
export interface RenderersPack {
  slug: string;
  /** The machine version (`h-<hash>` for Synap's): a detail, never the line a person reads. */
  version: string;
  /**
   * When its CURRENT version was installed (ISO; an update moves it): what a
   * person reads as its version. Null or absent: the pod did not say.
   */
  versionInstalledAt?: string | null;
  setSha256: string;
  /** The catalog source it came from (`synap`). */
  source: string;
  defaults: RendererPackDefaults;
  /** The type keys of its cells the caller may read. */
  cells: readonly string[];
}

/** `renderers.status`, as pod admin reads it. */
export interface RenderersStatus {
  bundle: {
    slug: string;
    version: string;
    setSha256: string;
    reactVersion: string;
    /** Which part of the bundle the pod holds. Absent: the pod did not say. */
    part?: "full" | "public";
  } | null;
  /**
   * The bundle's defaults, by the bundle's cell KEY (`board`); the cell is
   * `cell:<bundle.slug>:<key>` (`bundleCellKey`). `{}` with no bundle.
   */
  defaults: RendererPackDefaults;
  installed: readonly InstalledRenderer[];
  /**
   * Every installed pack, oldest install first. A pod that predates packs
   * answers none: its one bundle is read as the only pack.
   */
  packs: readonly RenderersPack[];
  /** Which pack draws what, pod-wide (`default` = the default pack). */
  choices: RendererPackChoices;
}

const isStr = (v: unknown): v is string => typeof v === "string";

function readInstalled(row: unknown): InstalledRenderer | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (!isStr(r.key) || (r.runtime !== "frame" && r.runtime !== "direct"))
    return null;
  return {
    key: r.key,
    runtime: r.runtime,
    contentKind: isStr(r.contentKind) ? r.contentKind : null,
    viewTypes: Array.isArray(r.viewTypes) ? r.viewTypes.filter(isStr) : [],
  };
}

/** The engine kinds a bundle may carry a default page cell for. */
const ENGINE_DEFAULT_KINDS: readonly EngineObjectKind[] = [
  "playbook",
  "automation",
  "run",
  "capability",
];

/** The bundle's engine page defaults (`defaults.playbook`, …), by kind. */
function engineDefaults(
  raw: Record<string, unknown>
): Partial<Record<EngineObjectKind, string>> {
  const out: Partial<Record<EngineObjectKind, string>> = {};
  for (const kind of ENGINE_DEFAULT_KINDS) {
    const key = raw[kind];
    if (isStr(key)) out[kind] = key;
  }
  return out;
}

/**
 * The pod's answer, checked. Null when it is not a status at all: a broken
 * answer is a failed read, never "no bundle".
 */
export function readRenderersStatus(data: unknown): RenderersStatus | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.installed)) return null;
  const b = d.bundle as Record<string, unknown> | null | undefined;
  // Typed, so `part` stays one of its two words.
  const bundle: RenderersStatus["bundle"] =
    b && isStr(b.slug) && isStr(b.setSha256)
      ? {
          slug: b.slug,
          version: isStr(b.version) ? b.version : "",
          setSha256: b.setSha256,
          reactVersion: isStr(b.reactVersion) ? b.reactVersion : "",
          ...(b.part === "full" || b.part === "public" ? { part: b.part } : {}),
        }
      : null;
  const defaults = readDefaults(d.defaults);
  const installed = d.installed
    .map(readInstalled)
    .filter((r): r is InstalledRenderer => r !== null);
  const packs = Array.isArray(d.packs)
    ? d.packs.map(readPack).filter((p): p is RenderersPack => p !== null)
    : bundle
      ? [
          {
            slug: bundle.slug,
            version: bundle.version,
            setSha256: bundle.setSha256,
            source: "",
            defaults,
            cells: installed
              .filter((c) => c.key.startsWith(`cell:${bundle.slug}:`))
              .map((c) => c.key),
          },
        ]
      : [];
  return {
    bundle,
    defaults,
    installed,
    packs,
    choices: readChoices(d.choices),
  };
}

/** A pack's `defaults`, checked (a key that is not a string is dropped). */
function readDefaults(value: unknown): RendererPackDefaults {
  const raw = (value ?? {}) as Record<string, unknown>;
  const views: Record<string, string> = {};
  if (raw.views && typeof raw.views === "object") {
    for (const [type, key] of Object.entries(
      raw.views as Record<string, unknown>
    )) {
      if (isStr(key)) views[type] = key;
    }
  }
  return {
    ...(isStr(raw["entity-card"]) ? { "entity-card": raw["entity-card"] } : {}),
    ...(isStr(raw["entity-detail"])
      ? { "entity-detail": raw["entity-detail"] }
      : {}),
    ...(isStr(raw.document) ? { document: raw.document } : {}),
    ...(isStr(raw.slides) ? { slides: raw.slides } : {}),
    ...(isStr(raw.page) ? { page: raw.page } : {}),
    ...(isStr(raw["command-bar"]) ? { "command-bar": raw["command-bar"] } : {}),
    ...engineDefaults(raw),
    views,
  };
}

function readPack(row: unknown): RenderersPack | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (!isStr(r.slug) || !isStr(r.setSha256)) return null;
  return {
    slug: r.slug,
    version: isStr(r.version) ? r.version : "",
    versionInstalledAt: isStr(r.versionInstalledAt)
      ? r.versionInstalledAt
      : null,
    setSha256: r.setSha256,
    source: isStr(r.source) ? r.source : "",
    defaults: readDefaults(r.defaults),
    cells: Array.isArray(r.cells) ? r.cells.filter(isStr) : [],
  };
}

function readChoices(value: unknown): RendererPackChoices {
  const raw = (value ?? {}) as Record<string, unknown>;
  const types: Record<string, string> = {};
  if (raw.types && typeof raw.types === "object") {
    for (const [type, slug] of Object.entries(
      raw.types as Record<string, unknown>
    )) {
      if (isStr(slug)) types[type] = slug;
    }
  }
  return {
    default: isStr(raw.default) ? raw.default : null,
    types: types as RendererPackChoices["types"],
  };
}

/** A bundle cell's type key, from the bundle's slug and the cell's key. */
export function bundleCellKey(slug: string, key: string): string {
  return `cell:${slug}:${key}`;
}

/**
 * The document types the bundle's document cell edits: text the editor reads
 * as markdown. An html page, a pdf or a Word file keeps its own reader.
 */
export const EDITABLE_DOCUMENT_TYPES: ReadonlySet<string> = new Set([
  "markdown",
  "text",
]);

/**
 * The host's fallback for a subject, through the pod's packs (decision
 * d69849d3): `resolvePackFallback` walks the pack chosen for the subject's
 * content type (`subjectContentType`), then the default pack, then the only
 * pack; the answer is that pack's default cell for the slot, the view type,
 * (a text document) `document`, an engine page or the command bar, only when
 * that cell is installed. A Home is never drawn by default (decision
 * 544dfb81), and a document the pack's editor does not edit (an html page, a
 * pdf) keeps its own reader. Pod admin has no built-in, so it is never
 * "builtin".
 */
export function bundleFallback(
  status: RenderersStatus,
  subject: RendererSubject
): RendererCellRef | null {
  if (
    subject.kind === "document" &&
    !subject.edits &&
    !EDITABLE_DOCUMENT_TYPES.has(subject.documentType)
  ) {
    return null;
  }
  return (
    resolvePackFallback({
      contentType: subjectContentType(subject),
      packs: status.packs,
      choices: status.choices,
      installed: (key) => status.installed.find((c) => c.key === key),
    })?.ref ?? null
  );
}

/**
 * The pack that owns a cell (`cell:<slug>:<key>` of an installed pack), or
 * undefined for any other cell (a standalone cell, a generated page): its
 * frame then runs on the default pack's modules. What a frame passes as
 * `bundleSlug` to read its own pack's host modules.
 */
export function packOfCell(
  status: Pick<RenderersStatus, "packs"> | null | undefined,
  cellKey: string
): string | undefined {
  const pack = status?.packs.find((p) => cellKey.startsWith(`cell:${p.slug}:`));
  return pack?.slug;
}

/**
 * The pack a frame names when it reads its host modules: the pack that owns
 * its cell when that is NOT the default pack; else undefined, so the frame
 * reads the default set exactly as every other reader does (one cache entry,
 * the same as a pod with one pack).
 */
export function framePackOf(
  status: Pick<RenderersStatus, "packs" | "bundle"> | null | undefined,
  cellKey: string
): string | undefined {
  const pack = packOfCell(status, cellKey);
  return pack && pack !== status?.bundle?.slug ? pack : undefined;
}

/**
 * The adapter: this host's inputs → the one resolution. What the hook calls,
 * and what the delegation test runs every shared case through.
 */
export function resolveForPodAdmin(
  input: RendererResolutionCaseInput
): RendererResolution {
  return resolveObjectRenderer({
    subject: input.subject,
    effective: input.effective,
    installed: (key) => input.installed.find((c) => c.key === key),
    host: {
      selfKeys: input.selfKeys,
      localFallback: () => input.localFallback,
    },
  });
}

/**
 * Whether any installed cell could draw `subject` here: for a view, a frame
 * cell that declares its type (or the bundle's default for it); for an entity
 * slot, any installed cell (a binding or an override may name any of them,
 * a kind's HTML card included, which needs no bundle); for a document, only
 * the bundle's document cell (nothing binds a document). False → nothing can
 * resolve to a cell pod admin runs, so nothing is read further and nothing
 * waits.
 */
export function couldDrawHere(
  status: RenderersStatus,
  subject: RendererSubject
): boolean {
  if (subject.kind === "entity") return status.installed.length > 0;
  const frames = status.installed.filter((c) => c.runtime === "frame");
  if (frames.length === 0) return false;
  if (subject.kind === "document")
    return bundleFallback(status, subject) !== null;
  // The command bar: a frame cell made for it (a binding names one), or the
  // bundle's own default, found by name like the document cell: a pod that
  // installed its bundle before `command-bar` became a content kind (16 Dec
  // 2026) stores the bundle's bar as "widget" until its next bundle install.
  if (subject.kind === "host-slot")
    return (
      frames.some((c) => c.contentKind === subject.slot) ||
      bundleFallback(status, subject) !== null
    );
  // An engine object's page or a scope's Home: a binding may name any cell
  // (its pages are wired by lane H of wave eb60e1fd).
  if (subject.kind !== "view") return true;
  return (
    frames.some((c) => c.viewTypes.includes(subject.viewType)) ||
    bundleFallback(status, subject) !== null
  );
}

/**
 * Whether the subject's bindings read is worth making: whenever a cell here
 * could draw it, and ALWAYS for a record's page (`entity-detail`), an engine
 * object's page and a scope's Home: their own look may be a page or a view
 * attached or bound to them, which pod admin opens with no cell at all, so a
 * pod with no bundle still opens it.
 */
export function readsBindings(
  status: RenderersStatus,
  subject: RendererSubject
): boolean {
  if (subject.kind === "engine" || subject.kind === "home") return true;
  // A document's own look is a cell attached to it (Look picker slice 3):
  // worth reading whenever a cell is installed here (any one may be it).
  // Slides and pages are edited by the pack's own cell: no look of theirs is read.
  if (subject.kind === "document")
    return !subject.edits && status.installed.length > 0;
  if (subject.kind === "host-slot") return couldDrawHere(status, subject);
  if (subject.kind !== "entity") return false;
  return subject.slot === "entity-detail" || couldDrawHere(status, subject);
}

/** A read's state, as `useQuery` hands it. */
export interface ReadLike {
  isLoading: boolean;
  error: unknown;
  data: unknown;
}

export type ObjectRendererState =
  | { state: "loading" }
  | { state: "failed"; failure: DrawFailure; retry?: () => void }
  | {
      state: "resolved";
      resolution: RendererResolution;
      status: RenderersStatus;
      /**
       * The look attached to the object itself, whether or not the pod-wide
       * list names its cell (one that lives in a space is not in it).
       */
      attached?: AttachedLook;
      /**
       * The cell a person or a template bound to the object's page or its
       * kind's, when this reader's list does not name it.
       */
      missing?: string;
      /** Re-read the bindings (a resolution with `readFailed`). */
      retry?: () => void;
    };

/**
 * The reads → what to draw. The status read failing (or answering something
 * that is not a status) is FAILED; the bindings read failing still resolves,
 * marked `readFailed` by the resolution itself.
 */
export function objectRendererState(input: {
  subject: RendererSubject;
  status: ReadLike;
  /** For an entity slot, an engine object, a Home or a document; a view reads no bindings. */
  effective?: ReadLike;
  retry?: () => void;
  /**
   * A local pack drawing in this browser (`local-pack/`): applied over the
   * pod's answer for the content types it was chosen for and declares.
   */
  localOverlay?: LocalPackOverlay | null;
  /**
   * Resolve as if nothing had been chosen for the object or its kind: how its
   * normal version draws while its page is the chosen one.
   */
  withoutChoice?: boolean;
  /**
   * A document waits for its look too: its page is drawn by it or not at all,
   * never the editor first (`views/object-versions.tsx`).
   */
  waits?: boolean;
}): ObjectRendererState {
  const failed = (failure: DrawFailure): ObjectRendererState => ({
    state: "failed",
    failure,
    ...(input.retry ? { retry: input.retry } : {}),
  });
  if (input.status.error) {
    return failed(readFailure("resolve", input.status.error));
  }
  if (input.status.isLoading) return { state: "loading" };
  const status = readRenderersStatus(input.status.data);
  if (!status) return failed({ step: "resolve", unusable: true });
  // The pod's answer, then the local pack over it (this browser only).
  const local = (resolution: RendererResolution): RendererResolution =>
    overlayLocalPack({
      resolution,
      subject: input.subject,
      podBundleSlug: status.bundle?.slug ?? null,
      podPackSlugs: status.packs.map((p) => p.slug),
      overlay: input.localOverlay ?? null,
    }).resolution;
  if (
    !couldDrawHere(status, input.subject) &&
    !readsBindings(status, input.subject)
  ) {
    return {
      state: "resolved",
      resolution: local({ kind: "none", readFailed: false }),
      status,
      ...(input.retry ? { retry: input.retry } : {}),
    };
  }
  let effective: EffectiveRenderersRead | undefined;
  if (readsEffective(input.subject) && input.effective) {
    if (input.effective.error) effective = { state: "failed" };
    else if (input.effective.isLoading) {
      // A document never waits on its look: the editor (the fallback) draws
      // at once, and an attached look takes its place when the read lands.
      if (input.waits || input.subject.kind !== "document")
        return { state: "loading" };
    } else effective = { state: "ok", result: input.effective.data };
  }
  const attached =
    effective?.state === "ok"
      ? readAttachedLooks(effective.result)?.["entity-detail"]
      : null;
  const bound =
    effective?.state === "ok" ? boundPageCell(effective.result) : null;
  const missing = bound && !status.installed.some((c) => c.key === bound);
  const resolution = resolveForPodAdmin({
    subject: input.withoutChoice ? unchosen(input.subject) : input.subject,
    effective: input.withoutChoice ? undefined : effective,
    installed: status.installed,
    localFallback: bundleFallback(status, input.subject),
  });
  return {
    state: "resolved",
    resolution: local(resolution),
    status,
    ...(attached ? { attached } : {}),
    ...(missing ? { missing: bound } : {}),
    ...(input.retry ? { retry: input.retry } : {}),
  };
}

/**
 * The installed cell bound to the page slot, or null: nothing bound, the
 * pod's own default, or a built-in name only the desktop app draws.
 */
function boundPageCell(result: unknown): string | null {
  const answer = result as
    | {
        "entity-detail"?: { cellKey?: unknown } | null;
        sources?: Record<string, string | null | undefined>;
      }
    | undefined;
  const source = answer?.sources?.["entity-detail"];
  const key = answer?.["entity-detail"]?.cellKey;
  if (!source || source === "default" || typeof key !== "string") return null;
  return isInstalledRenderableKey(key) ? key : null;
}

/** The subject without the choice it carries itself (a view's, a record's older one). */
function unchosen(subject: RendererSubject): RendererSubject {
  if (subject.kind === "view") return { ...subject, render: undefined };
  if (subject.kind === "entity") return { ...subject, systemData: undefined };
  return subject;
}

/** Whether a subject's look is read from `profiles.getEffectiveRenderers`. */
export function readsEffective(subject: RendererSubject): boolean {
  return (
    subject.kind === "entity" ||
    subject.kind === "engine" ||
    subject.kind === "home" ||
    subject.kind === "host-slot" ||
    subject.kind === "document"
  );
}

/**
 * The bindings read (`profiles.getEffectiveRenderers`): one input, so the
 * switch's Save reads the very answer the drawing used. A record names its
 * kind and itself; an engine object and a Home name their STORED subject
 * kind (`playbook`, `automation`, `run`, `capability`; a Home's `workspace`
 * or `project`, `RENDERER_TARGETS.home`) and the object, in the page slot; a
 * document and a goal's Home name their TARGET (`RENDERER_TARGETS.document`,
 * `RENDERER_TARGETS.track`).
 */
export function effectiveRenderersInput(
  subject: RendererSubject,
  lens: { workspaceId: string | null; projectId?: string | null }
) {
  switch (subject.kind) {
    case "entity":
      return {
        profileSlug: subject.profileSlug,
        contentKind: subject.slot,
        workspaceId: lens.workspaceId,
        subjectId: subject.entityId,
      };
    case "engine":
      return {
        profileSlug: subject.objectKind,
        contentKind: "entity-detail" as const,
        workspaceId: lens.workspaceId,
        subjectId: subject.objectId,
      };
    case "home":
      // A KIND's Home is its whole-profile binding (`entity-profile`), read
      // by the kind's slug (the Home's id); no object.
      if (subject.of === "profile") {
        return {
          profileSlug: subject.id,
          contentKind: "entity-profile" as const,
          workspaceId: lens.workspaceId,
        };
      }
      // A GOAL's Home is read BY TARGET, as a document's look is: `track` is
      // an entity kind's slug too (the Music template's). An attached surface
      // reads the same in every space, so no lens: the read does not wait on
      // the goal's project, nor run twice. A SESSION's page is read the same.
      if (subject.of === "track" || subject.of === "session") {
        return {
          target: { kind: subject.of, id: subject.id },
          contentKind: "entity-detail" as const,
          workspaceId: null,
        };
      }
      return {
        profileSlug: subject.of,
        contentKind: "entity-detail" as const,
        workspaceId: lens.workspaceId,
        subjectId: subject.id,
      };
    case "document":
      // Its own look: the cell attached in its `detail` slot
      // (`RENDERER_TARGETS.document`), read BY TARGET and answered as
      // `attached`. Never `profileSlug: "document"`: that is an entity
      // kind's slug, whose bindings and records answer under it.
      return {
        target: { kind: "document" as const, id: subject.documentId },
        contentKind: "entity-detail" as const,
        workspaceId: lens.workspaceId,
      };
    case "host-slot":
      // A whole-kind look: the slot is its subject kind, no object; inside a
      // project its choice beats the space's (the binding's project rung).
      return {
        profileSlug: subject.slot,
        contentKind: "entity-detail" as const,
        workspaceId: lens.workspaceId,
        ...(lens.projectId ? { projectId: lens.projectId } : {}),
      };
    default:
      return {
        profileSlug: "",
        contentKind: "entity-detail" as const,
        workspaceId: lens.workspaceId,
      };
  }
}

/** Which renderer draws `subject`, read on the viewer's own floor. */
export function useObjectRenderer(
  subject: RendererSubject,
  lens: { workspaceId: string | null; projectId?: string | null },
  {
    withoutChoice = false,
    waits = false,
  }: { withoutChoice?: boolean; waits?: boolean } = {}
): ObjectRendererState {
  // With the space's own cells: a template's page for a kind is one of them.
  const status = trpc.renderers.status.useQuery(
    lens.workspaceId ? { workspaceId: lens.workspaceId } : undefined,
    { retry: false }
  );
  const { overlay } = useLocalPack();
  const reads = readsEffective(subject);
  // The bindings are read only when a cell here could draw the subject.
  const parsed = readRenderersStatus(status.data);
  const worthReading = parsed !== null && readsBindings(parsed, subject);
  const effective = trpc.profiles.getEffectiveRenderers.useQuery(
    effectiveRenderersInput(subject, lens),
    { enabled: worthReading, retry: false }
  );
  return objectRendererState({
    subject,
    status,
    localOverlay: overlay,
    withoutChoice,
    waits,
    ...(reads ? { effective } : {}),
    retry: () => {
      void status.refetch();
      if (reads) void effective.refetch();
    },
  });
}
