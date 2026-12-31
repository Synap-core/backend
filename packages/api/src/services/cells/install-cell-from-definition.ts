/**
 * Install a cell from a PACKAGE payload — the shared mapping onto `defineCell`.
 *
 * A cell reaches the pod from two different package shapes:
 *   - `market.install({kind:"cell"})` — the cell IS the package
 *     (`services/capabilities/marketplace-install.ts`)
 *   - `POST /api/hub/packages/apply` — a WORKSPACE package carrying inline
 *     `cells[]` (`services/package-apply-post-workspace.ts`)
 *
 * Both need the identical mapping: derive the namespaced `typeKey`, and thread
 * `viewTypes` through so an installed renderer registers WITH its view-type
 * affinity. Dropping `viewTypes` is not cosmetic — the render chokepoint mounts
 * a bound cell only when the registration declares an affinity for the view's
 * type, so a cell installed without it can never be selected. That drop has
 * already shipped twice at other layers; this file exists so the two install
 * doors cannot drift into a third copy of it.
 *
 * The actual write stays in the ONE door `defineCell` (undefined-preserving
 * upsert, dep validation, realtime emit). This is mapping only.
 */

import { isLabPod } from "@synap/shared-utils";
import { defineCell } from "./define-cell.js";
import { askForLostSites } from "./ask-for-lost-sites.js";
import { refuseAgentCell } from "./refuse-agent-cell.js";
import type { DbOrTx } from "./place-cell-on-view.js";
import {
  CELL_PRESENTATION_CONFIG_KEY,
  type CellBridgeDeclaredReads,
  type CellBridgeDeclaredWrites,
  type CellPresentation,
} from "@synap-core/types/cell-bridge";
import {
  CONTENT_KINDS,
  isPackageCellRendererType,
  type ContentKind,
  type PackageCellRendererType,
} from "@synap/database/schema";

/**
 * The renderer SLOT to store for an installed cell — the same drop as
 * `viewTypes`, one column over.
 *
 * `renderersForType('entity-detail'|'entity-profile'|'collection')` (the browser
 * cell registry, and therefore the renderer picker) filters on `contentKind`. A
 * row written without one lands as the column default `widget`, so the cell
 * installs fine and is then invisible to every renderer assignment — installed
 * but unpickable.
 *
 * Prefer the package's explicit `contentKind`. Fall back to DERIVING
 * `collection` from a non-empty `viewTypes`: a cell that declares which view
 * types it renders IS a collection renderer, and every package published before
 * the CP carried `contentKind` has only that signal. No signal at all ⇒
 * `undefined`, which leaves `defineCell` to apply the column default on insert
 * and to leave an existing row's kind untouched (the same omit-is-silence rule
 * as `viewTypes`).
 */
/**
 * INFERENCE FROM SILENCE — and deliberately more permissive than the CLI.
 *
 * `synap-cli`'s `validateStandalonePackage` requires `contentKind` outright; this
 * does not. Strict-in / permissive-out, on purpose: authoring is the cheap moment
 * to catch an omission, while INSTALL must keep already-published packages
 * working — including ones authored before that rule existed, which nobody can
 * now re-publish. A package may therefore be door-valid and validator-invalid.
 *
 * `raw` WINS when it is a recognised kind. It does NOT correct a contradiction:
 * an explicit non-"collection" `contentKind` alongside a non-empty `viewTypes` is
 * rejected upstream by `defineCell`, not silently coerced here — coercing would
 * hand an author a cell they never chose to be a view renderer.
 */
export function resolveCellContentKind(
  raw: string | undefined,
  viewTypes: string[] | undefined
): ContentKind | undefined {
  if (raw && (CONTENT_KINDS as readonly string[]).includes(raw)) {
    return raw as ContentKind;
  }
  if (Array.isArray(viewTypes) && viewTypes.length > 0) return "collection";
  return undefined;
}

/** A cell as authored inside a package definition (CP `cells[]` entry). */
export interface PackageCellDefinition {
  key?: string;
  name?: string;
  code?: string;
  deps?: Record<string, string>;
  defaultSize?: { w: number; h: number };
  /** Package that owns the cell, when the payload names it itself. */
  packageSlug?: string;
  /** View types this cell can render — see the header. */
  viewTypes?: string[];
  /**
   * Origins this cell's sandboxed frame may reach. The PACKAGE is the only
   * producer of this list (a human sees it in `EgressDisclosure` before
   * approving the install); it is persisted to
   * `widget_definitions.external_hosts` and composed into the frame CSP by
   * `buildFrameCsp`. Absent ⇒ the frame is network-contained.
   */
  externalHosts?: string[];
  /** Renderer slot this cell fills — see `resolveCellContentKind`. */
  contentKind?: string;
  /**
   * Rendering MECHANISM the package declares — `"frame"` (sandboxed ESM React
   * cell) or `"iframe"` (raw HTML document). Absent ⇒ undefined ⇒ `defineCell`
   * derives it from the source (`iframe` for an HTML page, else `frame`) and
   * re-derives a stored frame/iframe row the same way (see
   * `DefineCellInput.rendererType`).
   *
   * This slot exists because the export→publish→install round trip was
   * `rendererType`-BLIND: an `iframe` HTML Card installed elsewhere as an ESM
   * React cell and failed to mount, at every hop, with no error.
   */
  rendererType?: PackageCellRendererType;
  /**
   * How a host presents the cell (`cell-presentation.ts`). Kept in the cell's
   * config, as a renderer bundle's is; absent ⇒ the config is left as stored.
   */
  presentation?: CellPresentation;
  /**
   * Minimum grid footprint the package declares. Absent ⇒ undefined ⇒
   * omit-is-silence in `defineCell` (insert-only there, like `defaultSize`).
   */
  minSize?: { w: number; h: number };
  /**
   * The reads the cell's frame declares (`CellBridgeDeclaredReads`, checked
   * by `defineCell` against the ceiling: a bad entry refuses the install).
   * Absent ⇒ `defineCell` stores the read ops the code names (finding
   * e8258461: a cell that declares nothing reads nothing).
   */
  reads?: CellBridgeDeclaredReads;
}

export interface InstallCellFromDefinitionInput {
  definition: PackageCellDefinition;
  /** Display name for the widget-definition row. */
  name: string;
  /**
   * Description for the row. Omitted ⇒ `defineCell` writes NULL (its existing
   * behaviour for every caller that has no description to give).
   */
  description?: string | null;
  /** Owning package slug — first segment of the typeKey. */
  packageSlug: string;
  /** Cell key within the package — second segment. Defaults to `definition.key`. */
  cellKey?: string;
  /** Omit / null → pod-global cell. */
  workspaceId?: string | null;
  /**
   * CP package version this cell is installed at (B3). Cells were the ONE
   * package kind carrying no version at all — the natural key
   * `cell:<package>:<key>` names WHICH package a row came from, but nothing
   * recorded WHICH VERSION, so no installed-list could report drift and a
   * republished fix was invisible. Stamped onto the real
   * `widget_definitions.version` column (no migration; it has always existed
   * and every writer left it at the default `'1.0.0'`).
   *
   * DELIBERATELY NOT a `metadata.marketSource` stamp like view/skill/automation.
   * That stamp's load-bearing member is `baseline` — the merge base a
   * comparator reads — and cells have NO reconciler and no comparator. Writing a
   * baseline nothing ever compares would be a marker asserting a convergence
   * that never runs, which is the exact defect `backend-rules.md`'s
   * "Template→installed convergence" section forbids. Version + natural key is
   * what we can honestly earn today; a `baseline` belongs in the same change
   * that adds the cell reconciler, not before it.
   */
  packageVersion?: string | null;
  /**
   * Write inside this transaction; the caller emits the change after its
   * commit (`emitCellWritten`, see `DefineCellInput.tx`).
   */
  tx?: DbOrTx;
  /**
   * The reads the cell's frame declares (`[]` = none allowed; the frame read
   * door refuses an undeclared op), set by a renderer bundle
   * (`installRendererBundle`). Absent: the package's own `definition.reads`,
   * else `defineCell` keeps what is stored and adds the ops the code names.
   */
  reads?: CellBridgeDeclaredReads;
  /**
   * Renderer bundles only (`installRendererBundle`): the writes the cell's
   * frame declares, `null` for none. Absent: left as stored (omit-is-silence).
   */
  writes?: CellBridgeDeclaredWrites | null;
  /** With `writes`: a live op may be declared (`DefineCellInput.liveRoomAllowed`). */
  liveRoomAllowed?: true;
  /** With `reads`: a bundle's declaration, held to the read ceiling (`DefineCellInput.bundleReads`). */
  bundleReads?: true;
  /**
   * A lab preview (`POST /api/hub/renderer-bundles/lab-preview`), whose door
   * already judged the caller: a pod admin or their agent, whose key may
   * install packages. Ignored on a pod that is not a lab.
   */
  labPreview?: true;
  /** Renderer bundles only: the cell's config (`{ editorSchema }`). */
  defaultConfig?: Record<string, unknown>;
  userId: string;
}

/**
 * Namespaced widget-definition key: `cell:<package>:<cellKey>`. Keeping the
 * derivation here (rather than at each call site) is what makes a re-install
 * through the OTHER door converge onto the same row instead of minting a
 * duplicate renderer.
 */
export function packageCellTypeKey(
  packageSlug: string,
  cellKey: string
): string {
  return `cell:${packageSlug}:${cellKey}`;
}

export async function installCellFromDefinition(
  input: InstallCellFromDefinitionInput
): Promise<{ typeKey: string; changeType: "created" | "updated" }> {
  // Its callers ask about the package, never about this cell. A lab preview's
  // door judges an agent itself, so it is the one install an agent may make.
  if (!(input.labPreview && isLabPod())) refuseAgentCell(input.name);
  const { definition } = input;
  if (!definition?.code) {
    throw new Error(
      `Cell "${input.cellKey ?? definition?.key ?? input.name}" is missing its renderer source (code)`
    );
  }
  const cellKey = input.cellKey ?? definition.key;
  if (!cellKey) {
    throw new Error(
      `Cell "${input.name}" has no key — a package cell needs a stable key to install under`
    );
  }
  const cell = await defineCell({
    name: input.name,
    description: input.description,
    rendererSource: definition.code,
    workspaceId: input.workspaceId,
    typeKey: packageCellTypeKey(input.packageSlug, cellKey),
    deps: definition.deps,
    defaultSize: definition.defaultSize,
    // The floor a Card needs to render. Dropped, an installed Card can be
    // placed in a grid too small to show anything.
    minSize: definition.minSize,
    // Undefined (not `[]`) when the payload says nothing about affinity, so an
    // upsert over an existing row leaves a declared affinity untouched — the
    // contract `DefineCellInput.viewTypes` documents.
    viewTypes: Array.isArray(definition.viewTypes)
      ? definition.viewTypes
      : undefined,
    // The websites it declares are the list a person accepts with it. When it
    // names none, an update with other code or more reads loses the ones a
    // person had allowed (`sitesAsWritten`): a silent update keeps no grant.
    ...(Array.isArray(definition.externalHosts)
      ? {
          externalHosts: definition.externalHosts,
          sitesAllowedBy: "package" as const,
        }
      : {}),
    contentKind: resolveCellContentKind(
      definition.contentKind,
      definition.viewTypes
    ),
    // Undefined when the package says nothing — `defineCell` then derives it
    // from the source (`DefineCellInput.rendererType`). An
    // unrecognised value is dropped rather than forwarded: the payload is
    // caller-supplied and `"builtin"`/`"native"` must never reach the column
    // through a package.
    rendererType: isPackageCellRendererType(definition.rendererType)
      ? definition.rendererType
      : undefined,
    // Omitted when the caller has no version to give, so an upsert can never
    // erase a stamp a versioned install wrote — see `packageVersion`.
    version: input.packageVersion ?? undefined,
    // Every caller is a person's install (tRPC `cells.install`,
    // `market.install`, `/packages/apply`, a renderer bundle; an acting
    // agent is refused above): the frame of what they installed writes
    // directly (`resolveViewTrust`).
    trustLevel: "installed",
    tx: input.tx,
    ...(input.reads !== undefined
      ? { reads: input.reads }
      : Array.isArray(definition.reads)
        ? { reads: definition.reads }
        : {}),
    ...(input.writes !== undefined ? { writes: input.writes } : {}),
    ...(input.liveRoomAllowed ? { liveRoomAllowed: true as const } : {}),
    ...(input.bundleReads ? { bundleReads: true as const } : {}),
    ...(input.defaultConfig !== undefined
      ? { defaultConfig: input.defaultConfig }
      : definition.presentation !== undefined
        ? {
            // Stored only when it is not the default, as a bundle's is; a
            // declared `content` resets an earlier `page`.
            defaultConfig:
              definition.presentation === "content"
                ? {}
                : {
                    [CELL_PRESENTATION_CONFIG_KEY]: definition.presentation,
                  },
          }
        : {}),
    userId: input.userId,
  });
  // Not inside a bundle's own transaction: its cell is not there yet.
  if (!input.tx) await askForLostSites(cell, input.userId);
  return cell;
}
