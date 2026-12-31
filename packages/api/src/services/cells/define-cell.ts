/**
 * Define (upsert) a cell from raw renderer source — the shared write path.
 *
 * SINGLE SOURCE OF TRUTH for the "AI-generated cell" create path, used by BOTH
 * the Hub REST route (`POST /cells/define`) AND the MCP `synap_create_cell`
 * verb. Idempotent upsert on (typeKey, workspaceId); when workspaceId is omitted
 * the cell is pod-global (visible in all workspaces). Emits the
 * widget_definition change so connected browsers refresh live.
 *
 * Every write is one transaction (or the caller's) that also KEEPS the
 * definition as written as the cell's next version and points the row at it
 * (`recordCellVersion`, `cell-versions.ts`, migration 0480). Versions are only
 * ever added. Who makes a version live (founder, 6 and 7 Dec 2026): an owner
 * or admin of the cell's space, a pod admin for a pod-wide cell; an agent
 * where the pod's settings let it (30 Dec 2026), else it proposes. This writer
 * judges nobody, agent or person: its callers do (`cell-live-rule.ts`). The
 * direct doors ask the governance gate, which asks `manage` of a person for
 * `cell/define`; an approval asks `cellLiveRefusal` of the approver; the
 * install doors (`trustLevel: "installed"`) keep their own gates. A tripwire
 * (`__tripwires__/widget-definitions-one-writer.test.ts`) classifies every caller.
 */

import {
  getDb,
  and,
  eq,
  isNull,
  or,
  getActingAgentUserId,
  drizzleSql,
} from "@synap/database";
import {
  checkCellSource,
  formatCellSourceRefusal,
  isHtmlPageSource,
  type CellSourceAdviceCode,
  type CellSourceFinding,
  type CellSourceRefusalCode,
} from "@synap-core/types/renderables";
import {
  parseDeclaredReads,
  RENDERER_BUNDLE_DECLARED_READS_MAX,
  parseDeclaredWrites,
  readsNamedInSource,
  withReadsNamedInSource,
  type CellBridgeDeclaredReads,
  type CellBridgeDeclaredWrites,
} from "@synap-core/types/cell-bridge";
import { slugify } from "../sharing/site-config.js";
import { execFieldsChanged } from "../capabilities/skill-exec-fields.js";
import { keepsItsSites } from "./cell-keeps-sites.js";
import { cellSitesNote } from "./cell-sites-note.js";
import { readSites } from "./cell-site-rules.js";
import {
  payloadSites,
  cellContentFingerprint,
  withCellContentFingerprint,
  type StoredCellContent,
} from "./cell-content-fingerprint.js";
import { widgetDefinitions } from "@synap/database/schema";
import type { ContentKind } from "@synap/database/schema";
import { emitHubRealtimeEvent } from "../../utils/domain-event-bridge.js";
import { recordCellVersion } from "./cell-versions.js";
import {
  appendCellTile,
  checkCellPlacement,
  type CellPlacement,
  type DbOrTx,
} from "./place-cell-on-view.js";

// The web and desktop frames load no runtime deps (`checkCellSource` refuses a
// frame cell that names any the host does not provide). The hosts that still
// resolve them (relay-app `CellFrameHost`, telegram `CellFrame`) splice deps
// into esm.sh import-map URLs — the regexes are what stops a crafted
// name/version from manipulating the request path/query there (CSP pins the
// origin, not the path).
// Enforced HERE, inside the one door, so no caller (route, MCP, marketplace
// install, future) can reach the upsert with unvalidated deps.
const NPM_PKG_NAME_RE =
  /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const NPM_VERSION_RE = /^[a-zA-Z0-9^~><= .*|-]{1,64}$/;

/** Returns an error message, or null when valid. */
export function validateDeps(
  deps: Record<string, string> | undefined
): string | null {
  if (!deps) return null;
  const entries = Object.entries(deps);
  if (entries.length > 30) return "deps must have at most 30 entries";
  for (const [pkg, version] of entries) {
    if (!NPM_PKG_NAME_RE.test(pkg)) {
      return `Invalid package name in deps: "${pkg}"`;
    }
    if (!NPM_VERSION_RE.test(version)) {
      return `Invalid version string for "${pkg}": "${version}"`;
    }
  }
  return null;
}

/**
 * Thrown when the definition a caller asked for is internally CONTRADICTORY —
 * a caller error, not a server one, so each door maps it to its own 400 /
 * BAD_REQUEST shape.
 */
export class CellDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CellDefinitionError";
  }
}

/** Machine-readable reason on {@link CellSourceRefusedError}. */
export const CELL_SOURCE_CANNOT_MOUNT = "CELL_SOURCE_CANNOT_MOUNT" as const;

/**
 * The source cannot mount in a Synap frame (`checkCellSource`,
 * `@synap-core/types/renderables`). A `CellDefinitionError`, so every door that
 * already answers that with a 400 / BAD_REQUEST answers this one the same way.
 */
export class CellSourceRefusedError extends CellDefinitionError {
  readonly code = CELL_SOURCE_CANNOT_MOUNT;
  constructor(readonly refusals: CellSourceFinding<CellSourceRefusalCode>[]) {
    super(formatCellSourceRefusal(refusals));
    this.name = "CellSourceRefusedError";
  }
}

/** What `assertCellSourceMounts` hands back: advice, never a refusal. */
export type CellSourceAdvice = CellSourceFinding<CellSourceAdviceCode>[];

/** The typeKey `defineCell` writes for this name, when none is given. */
export function cellTypeKeyFor(name: string, typeKey?: string): string {
  // Accents folded (`Page cédant` -> `page-cedant`), by the one slug helper.
  return typeKey ?? `generated:${slugify(name) ?? ""}`;
}

/**
 * Every key a cell of this name may be stored under: today's, then the one
 * minted before accents were folded (`generated:page-c-dant`). Cells written
 * under the old key keep resolving, binding and updating in place.
 */
export function cellTypeKeysFor(name: string, typeKey?: string): string[] {
  const current = cellTypeKeyFor(name, typeKey);
  if (typeKey) return [current];
  const legacy = `generated:${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")}`;
  return legacy === current ? [current] : [current, legacy];
}

/**
 * The typeKey a write of this cell lands on: the stored row's when the cell
 * already exists under the pre-accent-folding key (updated in place, never
 * duplicated under the new one), else {@link cellTypeKeyFor}.
 */
export async function resolveCellTypeKey(
  cell: { name: string; typeKey?: string },
  workspaceId: string | null,
  reader: CellRowReader
): Promise<string> {
  const keys = cellTypeKeysFor(cell.name, cell.typeKey);
  if (keys.length === 1) return keys[0];
  const rows = await reader
    .select({ typeKey: widgetDefinitions.typeKey })
    .from(widgetDefinitions)
    .where(
      and(
        or(...keys.map((k) => eq(widgetDefinitions.typeKey, k))),
        workspaceId
          ? eq(widgetDefinitions.workspaceId, workspaceId)
          : isNull(widgetDefinitions.workspaceId)
      )
    );
  return rows.some((r) => r.typeKey === keys[0])
    ? keys[0]
    : (rows[0]?.typeKey ?? keys[0]);
}

/**
 * Define-time check (decision Q9, plan 9ad4b2fc lane 16): REFUSE a source that
 * cannot mount in the frame its mechanism draws it in, and hand back advice on
 * words, colour and accessibility. Run by `defineCell` before it writes, and by
 * each door that files a cell proposal before it files one, so an author hears
 * the refusal at once instead of a person approving a cell that then fails on
 * every open.
 *
 * Mechanism: the explicit one, else the one `defineCell` derives from the
 * source. When the source passes, nothing is read. When it does not and the
 * caller was silent on the mechanism or on `externalHosts`, the stored row is
 * read: a row kept as `builtin` / `mcp-app` is not drawn in a Synap frame (no
 * check), and a stored egress grant still counts for a source-only re-push.
 * A site the author DECLARED (`declaredSites`) does not refuse the source
 * either: the cell is stored without it and the frame blocks it until a person
 * allows it.
 *
 * Existing rows are never re-checked: a stored cell that would be refused keeps
 * drawing as it does today, until its next write.
 */
export async function assertCellSourceMounts(
  input: {
    name: string;
    rendererSource: string;
    typeKey?: string;
    workspaceId?: string | null;
    rendererType?: DefineCellInput["rendererType"];
    deps?: Record<string, string>;
    externalHosts?: string[] | null;
    declaredSites?: readonly string[];
  },
  reader?: CellRowReader
): Promise<CellSourceAdvice> {
  const declared = input.declaredSites ?? [];
  const explicit = input.rendererType;
  if (explicit === "builtin" || explicit === "mcp-app") return [];
  const mechanism =
    explicit ?? (isHtmlPageSource(input.rendererSource) ? "iframe" : "frame");
  const first = checkCellSource({
    source: input.rendererSource,
    mechanism,
    deps: input.deps ?? null,
    externalHosts: [...(input.externalHosts ?? []), ...declared],
  });
  if (first.refusals.length === 0) return first.advice;
  if (explicit !== undefined && input.externalHosts !== undefined) {
    throw new CellSourceRefusedError(first.refusals);
  }

  const stored = await readStoredCellContent(input, reader);
  if (
    explicit === undefined &&
    (stored?.rendererType === "builtin" || stored?.rendererType === "mcp-app")
  ) {
    return [];
  }
  const again =
    input.externalHosts === undefined && stored?.externalHosts
      ? checkCellSource({
          source: input.rendererSource,
          mechanism,
          deps: input.deps ?? null,
          externalHosts: [...stored.externalHosts, ...declared],
        })
      : first;
  if (again.refusals.length > 0)
    throw new CellSourceRefusedError(again.refusals);
  return again.advice;
}

type CellRowReader = Pick<Awaited<ReturnType<typeof getDb>>, "select">;

/**
 * The stored row's mechanism and egress at (typeKey, scope): what a write
 * silent on them keeps. Null = no row. Read by the define-time check above and
 * by the fingerprint stamp (`stampCellDefinePayload`), so both see the row the
 * write lands on. `reader` lets a caller read inside its transaction.
 */
export async function readStoredCellContent(
  cell: { name: string; typeKey?: string; workspaceId?: string | null },
  reader?: CellRowReader
): Promise<StoredCellContent | null> {
  const workspaceId = cell.workspaceId ?? null;
  const db = reader ?? (await getDb());
  const [stored] = await db
    .select({
      rendererType: widgetDefinitions.rendererType,
      externalHosts: widgetDefinitions.externalHosts,
      reads: widgetDefinitions.reads,
    })
    .from(widgetDefinitions)
    .where(
      and(
        or(
          ...cellTypeKeysFor(cell.name, cell.typeKey).map((k) =>
            eq(widgetDefinitions.typeKey, k)
          )
        ),
        workspaceId
          ? eq(widgetDefinitions.workspaceId, workspaceId)
          : isNull(widgetDefinitions.workspaceId)
      )
    )
    .limit(1);
  return stored
    ? {
        rendererType: stored.rendererType ?? null,
        externalHosts: stored.externalHosts ?? null,
        reads: stored.reads ?? null,
      }
    : null;
}

/**
 * The row a `cell/define` proposal's approval writes: the payload's own
 * typeKey, else the one derived from its name, at the scope the proposal is
 * filed (or re-targeted) at. Null when the payload names no cell, or no row
 * exists yet.
 */
export async function storedCellContentForPayload(
  payload: Record<string, unknown>,
  workspaceId: string | null,
  reader?: CellRowReader
): Promise<StoredCellContent | null> {
  if (typeof payload.name !== "string" || payload.name === "") return null;
  const typeKey =
    typeof payload.typeKey === "string" && payload.typeKey !== ""
      ? payload.typeKey
      : undefined;
  return readStoredCellContent(
    { name: payload.name, typeKey, workspaceId },
    reader
  );
}

/** The payload key under which a `cell/define` review shows the sites the cell keeps reaching. */
export const KEPT_CELL_SITES_KEY = "keptExternalHosts" as const;

/** The payload key of the sentence that says what those sites can receive. */
export const CELL_SITES_NOTE_KEY = "sitesNote" as const;

/**
 * A `cell/define` payload stamped with the fingerprint of what its approval
 * writes to the row at `workspaceId` (decision Q9): the gate stamps it when the
 * proposal is filed, the revise core again on every revision, both through
 * here, so the stamp and the row's `content_sha256` after approval are the
 * same value even when the row keeps a `builtin` mechanism or an egress grant.
 */
export async function stampCellDefinePayload<T extends Record<string, unknown>>(
  payload: T,
  workspaceId: string | null,
  reader?: CellRowReader
) {
  const stored = await storedCellContentForPayload(
    payload,
    workspaceId,
    reader
  );
  // The new source would run with the sites a person allowed for the old one:
  // whoever approves it reads that list. Always the row's, never the caller's.
  // Nor is the sentence on what a site can receive: it is read off the reads
  // the review runs with (none declared: none).
  const {
    [KEPT_CELL_SITES_KEY]: _claimed,
    [CELL_SITES_NOTE_KEY]: _note,
    ...rest
  } = payload;
  const kept = stored?.externalHosts ?? [];
  const reaches = kept.length > 0 || payloadSites(rest).length > 0;
  return withCellContentFingerprint(
    {
      ...rest,
      ...(kept.length > 0 ? { [KEPT_CELL_SITES_KEY]: kept } : {}),
      ...(reaches
        ? {
            [CELL_SITES_NOTE_KEY]: await cellSitesNote(
              rest.reads,
              workspaceId,
              reader
            ),
          }
        : {}),
    } as unknown as T,
    stored
  );
}

export interface DefineCellInput {
  name: string;
  rendererSource: string;
  /** Omit / null → pod-global cell (workspaceId IS NULL). */
  workspaceId?: string | null;
  /** Explicit typeKey; defaults to `generated:${slug(name)}`. */
  typeKey?: string;
  description?: string | null;
  defaultSize?: { w: number; h: number };
  deps?: Record<string, string>;
  /**
   * Rendering MECHANISM. Omitted ⇒ DERIVED from the source being written:
   * `"iframe"` when it is an HTML page (`isHtmlPageSource`,
   * `@synap-core/types/renderables`), else `"frame"` — the sandboxed ES-module
   * React cell. No agent door names a mechanism (MCP `synap_create_cell`, Hub
   * `POST /cells/define`, a package without one), and an HTML page stored as
   * `frame` is run as a module and fails (document 6aa8d140, 2026-10-28).
   *
   * An EXPLICIT parameter rather than a hardcode because the Cell Studio door
   * (tRPC `widgetDefinitions.upsert`, which now delegates here) legitimately
   * writes `"iframe"` HTML widgets and `"builtin"` rows too. That difference was
   * REAL intent when the two doors were separate; collapsing it to one value
   * would have been the wrong consolidation.
   *
   * `"native"` is absent BY CONSTRUCTION: native bundles executed un-sandboxed
   * in the host origin. Both zod doors already reject it with
   * NATIVE_RENDERER_REJECTED; leaving it out of this union means no delegating
   * door can smuggle it past them. DO-NOT-REVIVE-AS-IS.
   *
   * On an upsert of an EXISTING row, omitted is silence EXCEPT between the two
   * mechanisms that describe a source: a stored `frame` or `iframe` row is
   * re-derived from the source this call writes (the mechanism describes the
   * source, so a re-push of a page onto a `frame` row makes it `iframe` and a
   * module onto an `iframe` row makes it `frame`). A stored `builtin` /
   * `mcp-app` row keeps its mechanism, and an explicit value always wins.
   */
  rendererType?: "builtin" | "iframe" | "frame" | "mcp-app";
  /**
   * Grouping label ("core" | "data" | "ai" | "app-specific" | …). Defaults to
   * `"installed"` — what this door hardcoded while it served only the
   * agent-define and package-install paths.
   *
   * Explicit for the same reason as `rendererType`: a Cell Studio cell is
   * AUTHORED, not installed, and says so with its own category. Free text in the
   * schema; purely a picker grouping, never a trust signal (that is
   * `trustLevel`, which is `generated` on insert unless an install door
   * passes `trustLevel: "installed"`).
   *
   * Omit-is-silence on update.
   */
  category?: string | null;
  /** Lucide icon name for the picker. Omit-is-silence on update. */
  icon?: string | null;
  /** JSONSchema driving the settings form. Omit-is-silence on update. */
  configSchema?: Record<string, unknown>;
  /** Default block config. Omit-is-silence on update. */
  defaultConfig?: Record<string, unknown>;
  /** Minimum grid footprint. Omit-is-silence on update. */
  minSize?: { w: number; h: number };
  /**
   * View-type affinity for using this cell as a VIEW RENDERER, e.g.
   * `["list", "table"]`. Persisted to `widget_definitions.view_renderer_view_types`
   * (migration 0221) and copied onto the browser registration's
   * `viewRenderer.viewTypes` — without it, the render chokepoint and the
   * "Rendering style" picker can never select the cell for a view.
   *
   * OMITTED (undefined) on an upsert of an EXISTING row leaves the stored
   * affinity untouched, so callers that don't know about it (older doors,
   * source-only re-pushes) can't silently erase a declared affinity. Pass an
   * explicit `[]` or `null` to clear it.
   */
  viewTypes?: string[] | null;
  /**
   * WHAT this cell renders — the de-conflated taxonomy that decides which
   * profile-renderer slots it can fill (`renderersForType` in the browser's
   * cell registry). OMITTED ⇒ the column default `widget`, which is placeable
   * but is NEVER offered as an entity-detail / entity-profile / collection
   * renderer. Same omit-is-silence rule as `viewTypes`: undefined on an upsert
   * of an EXISTING row leaves the stored kind untouched.
   */
  contentKind?: ContentKind;
  /**
   * Origins this cell's sandboxed frame may reach, e.g.
   * `["https://api.vendor.com"]`. Persisted to
   * `widget_definitions.external_hosts` (migration 0249) and composed into the
   * per-frame CSP by `buildFrameCsp` — added to `connect-src` / `img-src` and
   * to nothing else. Absent / empty ⇒ the frame reaches no external origin.
   *
   * It grants nothing by itself: without {@link sitesAllowedBy} a list can
   * only shorten what the row has. The AI cell-define doors (`POST
   * /cells/define`, `synap_create_cell`) do not accept it: they take the
   * `sites` the cell NEEDS ({@link declaredSites}), and a person allows them.
   *
   * Omitted: the stored list stays while the code, its modules and its reads
   * did not grow, and goes otherwise (`sitesAsWritten`, the one place that
   * decides, for a package update too). An explicit `[]` or `null` clears it.
   *
   * CHANGING it on an existing row demotes `trustLevel` to `generated` (see
   * `defineCell`), unless an install stamps its own.
   */
  externalHosts?: string[] | null;
  /**
   * Sites the source may NAME without being refused, granting none of them:
   * what an agent says the cell needs, or what a person just took back.
   */
  declaredSites?: readonly string[];
  /**
   * WHO allowed exactly this `externalHosts` for exactly this write, having
   * seen it: a `person` (their own save through `resolveCellSites`, or the
   * approval of a request that lists it) or a `package` (the list it declares,
   * accepted with its install). Never taken from a request body.
   */
  sitesAllowedBy?: "person" | "package";
  /**
   * PACKAGE VERSION this cell was installed at — the source-link half cells
   * were missing (B3). `widget_definitions.version` is a REAL column that has
   * always existed and that every writer left at its column default `'1.0.0'`,
   * so an installed cell reported a version it had never earned.
   *
   * Same omit-is-silence rule as `viewTypes` / `contentKind`: undefined on an
   * upsert of an EXISTING row leaves the stored version untouched, so a door
   * that knows nothing about package versions (the AI cell generator, a
   * source-only re-push) can never erase a stamped one.
   */
  version?: string | null;
  /**
   * PLACE the cell as a tile on this bento view, in the same act
   * (`place-cell-on-view.ts`): the cell row and the view's new `widget` block
   * are written in ONE transaction, so a refused placement (view missing, not
   * a bento, another space, not the caller's to write) writes no cell either.
   * Absent ⇒ the cell is defined and placed nowhere, as before.
   */
  placeOn?: CellPlacement;
  /**
   * Write INSIDE the caller's transaction (a renderer bundle installs its
   * cells and its host modules as one act, `installRendererBundle`). The
   * change is then NOT emitted here: the caller emits each written cell with
   * `emitCellWritten` once its transaction committed, so a rolled-back act
   * never tells a browser to refresh a cell that is not there. Not with
   * `placeOn` (that act opens its own transaction).
   */
  tx?: DbOrTx;
  /**
   * The reads this cell's frame DECLARES (`CellBridgeDeclaredReads`): a
   * subset of `CELL_BRIDGE_READ_OPS`, checked here (a `CellDefinitionError`
   * when it is not) and enforced by the server's frame read door. Same
   * A row never stays undeclared (the read door refuses every read of a
   * cell that declares nothing, finding e8258461): `null` restates it from
   * the source (`readsNamedInSource`: the read ops the source names); omitted
   * keeps the stored declaration whole and adds the ops the new source names
   * that it lacks (`withReadsNamedInSource`), the source's ops on a new row.
   */
  reads?: CellBridgeDeclaredReads | null;
  /**
   * The writes it declares (`CellBridgeDeclaredWrites`), checked the same
   * way. Omit-is-silence: undefined on an upsert of an existing row leaves
   * the stored declaration untouched; `null` clears it.
   */
  writes?: CellBridgeDeclaredWrites | null;
  /**
   * `true`: `writes` may hold a LIVE op (`document.room`, the frame joins its
   * anchor's live room: a direct edit, not a proposal). Only
   * `installRendererBundle` sets it, for a bundle from source `synap`
   * (`FRAME_ROOM_SOURCE`, design 03ceae14 §2); every other door refuses a
   * live op. Never taken from a request body.
   */
  liveRoomAllowed?: true;
  /**
   * `true`: `reads` is a renderer bundle's declaration (the read ops its
   * cells and kit call, `bundleDeclaredReads`), held to the read ceiling's
   * size (`RENDERER_BUNDLE_DECLARED_READS_MAX`), not to the 50 of a
   * hand-written one (`CELL_BRIDGE_DECLARED_MAX`; finding cc552a04). Only
   * `installRendererBundle` sets it. Never taken from a request body.
   */
  bundleReads?: true;
  /**
   * `"installed"`: a PERSON approved installing this content (the install
   * doors: `installMarketplaceCell` for Hub `POST /cells/install` and its
   * `cell/install` approval, `installCellFromDefinition` for tRPC
   * `cells.install`, `market.install`, `/packages/apply` and renderer
   * bundles). Its frame then writes directly (`resolveViewTrust`, founder
   * decision on backend#1290: trusted or installed write, generated
   * proposes).
   *
   * Omitted (every other writer, an agent's approved define included): a new
   * row is `generated`, and a write over an `installed` row DEMOTES it to
   * `generated`, because the content is no longer the bytes a person
   * installed. A `trusted` row keeps its level unless its egress changes
   * (below). Never taken from a request body: only the install functions set it.
   */
  trustLevel?: "installed";
  /**
   * The `cell/define` proposal whose approval this write is, kept on the
   * version it records (`widget_definition_versions.proposal_id`). Only the
   * approve executor passes it. Never taken from a request body.
   */
  proposalId?: string;
  /**
   * The DRAFT version this write approves (`cell-version-lifecycle.ts`), kept
   * on the live version it records (`widget_definition_versions.approved_from`).
   * Only the draft approve path passes it. Never taken from a request body.
   */
  approvedFromVersion?: number;
  /**
   * Acting user — stamped on the realtime event and on the version this write
   * keeps (`created_by`); with `placeOn`, the view's writer.
   */
  userId: string;
}

/** A declaration as stored: undefined = silence, null = clear, else parsed. */
function declaredOrRefuse<T>(
  raw: T[] | null | undefined,
  parse: (
    raw: unknown
  ) => { ok: true; value: T[] } | { ok: false; error: string }
): T[] | null | undefined {
  if (raw === undefined || raw === null) return raw;
  const parsed = parse(raw);
  if (!parsed.ok) throw new CellDefinitionError(parsed.error);
  return parsed.value;
}

/**
 * The reads a cell row holds once written: always a declaration, never NULL
 * (the frame read door refuses every read of a cell that declares nothing,
 * finding e8258461). Stated by the writer: checked against the ceiling.
 * `null`: restated from the source. Omitted: the stored declaration kept
 * whole plus the read ops the new source names that it lacks (the source's
 * ops for a new row). What is derived is checked like a stated list (at most
 * `CELL_BRIDGE_DECLARED_MAX` entries).
 */
async function readsAsWritten(
  input: DefineCellInput,
  typeKey: string,
  workspaceId: string | null,
  db: DbOrTx
): Promise<CellBridgeDeclaredReads> {
  const parseReads = (raw: unknown) =>
    parseDeclaredReads(
      raw,
      input.bundleReads ? { max: RENDERER_BUNDLE_DECLARED_READS_MAX } : {}
    );
  const stated = declaredOrRefuse(input.reads, parseReads);
  if (stated) return stated;
  if (stated === null) return readsNamedInSource(input.rendererSource);
  const [row] = await db
    .select({ reads: widgetDefinitions.reads })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.typeKey, typeKey),
        workspaceId
          ? eq(widgetDefinitions.workspaceId, workspaceId)
          : isNull(widgetDefinitions.workspaceId)
      )
    )
    .limit(1);
  return (
    declaredOrRefuse(
      withReadsNamedInSource(row?.reads ?? null, input.rendererSource),
      parseReads
    ) ?? []
  );
}

/** Normalize a declared string list: trimmed non-empty entries, deduped; `[]` → null. */
function normalizeStringList(
  raw: string[] | null | undefined
): string[] | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  // Trim BEFORE deduping. Deduping first compares the raw strings, so
  // `[" table", "table"]` survives as two distinct entries and only becomes
  // `["table","table"]` after the map — the opposite of what the doc promises.
  const cleaned = [
    ...new Set(
      raw
        .filter((t): t is string => typeof t === "string")
        .map((t) => t.trim())
        .filter((t) => t !== "")
    ),
  ];
  return cleaned.length > 0 ? cleaned : null;
}

export interface DefinedCell {
  id: string;
  typeKey: string;
  changeType: "created" | "updated";
  /** Advice on words, colour and accessibility (`assertCellSourceMounts`). Never a refusal. */
  advice: CellSourceAdvice;
  /**
   * The fingerprint of the content as written (`widget_definitions.content_sha256`),
   * or null when a concurrent write to the same row landed in between: that
   * write stamps its own.
   */
  contentSha256: string | null;
  /** Websites it could reach and, written like this, no longer can. */
  lostSites: string[];
  /** With `placeOn`: the tile the cell now has on that view. */
  placed?: { viewId: string; blockId: string; alreadyPlaced: boolean };
}

export async function defineCell(input: DefineCellInput): Promise<DefinedCell> {
  const placeOn = input.placeOn;
  if (input.tx) {
    if (placeOn) {
      throw new Error(
        "defineCell: a cell written in the caller's transaction cannot also be placed"
      );
    }
    return writeCell(input, input.tx);
  }
  if (!placeOn) {
    // One act: the row and the version it keeps commit together. Emitted
    // after the commit, as below.
    const db = await getDb();
    const cell = await db.transaction((tx) => writeCell(input, tx));
    emitCellWritten(cell, input);
    return cell;
  }

  // Define AND place, one act: refused before any write when the view cannot
  // take the tile, and rolled back whole when the view write fails inside.
  await checkCellPlacement(placeOn, {
    cellWorkspaceId: input.workspaceId ?? null,
    userId: input.userId,
    permission: "write",
  });
  const db = await getDb();
  const { cell, tile } = await db.transaction(async (tx) => {
    const cell = await writeCell(input, tx);
    const tile = await appendCellTile(tx, {
      viewId: placeOn.viewId,
      cellId: cell.id,
      typeKey: cell.typeKey,
      userId: input.userId,
    });
    return { cell, tile };
  });
  // Committed: now say so. Emitted after the commit so a rolled-back act
  // never tells a browser to refresh a cell or a view that is not there.
  emitCellWritten(cell, input);
  if (!tile.alreadyPlaced && tile.workspaceId) {
    emitHubRealtimeEvent({
      eventType: "view.update.completed",
      subjectId: tile.viewId,
      userId: input.userId,
      data: { id: tile.viewId, workspaceId: tile.workspaceId },
    });
  }
  return {
    ...cell,
    placed: {
      viewId: tile.viewId,
      blockId: tile.blockId,
      alreadyPlaced: tile.alreadyPlaced,
    },
  };
}

/** Tell connected hosts a cell changed; after the commit that wrote it. */
export function emitCellWritten(
  cell: Pick<DefinedCell, "typeKey" | "changeType">,
  input: Pick<DefineCellInput, "userId" | "workspaceId">
): void {
  emitHubRealtimeEvent({
    eventType:
      cell.changeType === "created"
        ? "widget_definition.create.completed"
        : "widget_definition.update.completed",
    subjectId: cell.typeKey,
    userId: input.userId,
    data: {
      id: cell.typeKey,
      typeKey: cell.typeKey,
      workspaceId: input.workspaceId ?? undefined,
      changeType: cell.changeType,
    },
  });
}

/**
 * THE WEBSITES A CELL HOLDS ONCE WRITTEN: decided here, for every write.
 *
 *   - a list somebody allowed (`sitesAllowedBy`) is held to the website rules
 *     and written;
 *   - any other write keeps what the row has only while its code, its modules
 *     and its reads did not grow (`keepsItsSites`), and may only shorten it.
 *     Else the cell starts with none: a review, a draft, an install and an
 *     agent's push all alike.
 *
 * The row stays locked until this write commits (`db` is its transaction), so
 * the list decided here is about the code it lands on. The column is left alone
 * (`write` undefined) only for the same code: other code, and a new row,
 * always write their list, an empty one included.
 *
 * `lost`: what the row had and no longer has; the code may still name them, the
 * frame blocks them.
 */
async function sitesAsWritten(
  input: DefineCellInput,
  db: DbOrTx
): Promise<{ write: string[] | undefined; lost: string[] }> {
  if (input.sitesAllowedBy && input.externalHosts !== undefined) {
    return { write: readSites(input.externalHosts ?? []), lost: [] };
  }
  const workspaceId = input.workspaceId ?? null;
  const typeKey = await resolveCellTypeKey(input, workspaceId, db);
  const [row] = await db
    .select({
      externalHosts: widgetDefinitions.externalHosts,
      rendererSource: widgetDefinitions.rendererSource,
      deps: widgetDefinitions.deps,
      reads: widgetDefinitions.reads,
    })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.typeKey, typeKey),
        workspaceId
          ? eq(widgetDefinitions.workspaceId, workspaceId)
          : isNull(widgetDefinitions.workspaceId)
      )
    )
    .limit(1)
    .for("update");
  const had = row?.externalHosts ?? [];
  const stated = input.externalHosts;
  const keeps =
    !!row &&
    keepsItsSites(row, {
      rendererSource: input.rendererSource,
      deps: input.deps,
      reads: await readsAsWritten(input, typeKey, workspaceId, db),
    });
  if (!keeps) {
    // A writer that states a list knows what it leaves out: nothing is lost.
    return { write: [], lost: stated === undefined ? had : [] };
  }
  return {
    write:
      stated === undefined ? undefined : had.filter((h) => stated?.includes(h)),
    lost: [],
  };
}

/**
 * Write the websites of a stored cell and NOTHING else of it: a person's yes, or
 * a site they took back (`setCellSites`, the one caller, which checks the person
 * and the list). The cell runs the same code, so its trust, its reads and
 * everything else stay as they are, and none of the checks of a write runs: a
 * site can always be taken back. Called with the row locked.
 */
export async function writeSitesOnly(
  tx: DbOrTx,
  cellId: string,
  sites: readonly string[],
  by: { userId: string; proposalId?: string }
): Promise<void> {
  const [row] = await tx
    .select()
    .from(widgetDefinitions)
    .where(eq(widgetDefinitions.id, cellId))
    .limit(1);
  if (!row) throw new Error(`writeSitesOnly: cell ${cellId} is not there`);
  await tx
    .update(widgetDefinitions)
    .set({
      externalHosts: sites.length > 0 ? [...sites] : null,
      contentSha256:
        row.rendererSource && row.rendererType
          ? cellContentFingerprint({
              rendererType: row.rendererType,
              rendererSource: row.rendererSource,
              deps: row.deps,
              externalHosts: sites,
              reads: row.reads,
            })
          : null,
      updatedAt: new Date(),
    })
    .where(eq(widgetDefinitions.id, cellId));
  await recordCellVersion(tx, cellId, {
    createdBy: by.userId,
    proposalId: by.proposalId,
  });
}

/** The cell write itself, inside a transaction (its own, the placing one, or the caller's). */
async function writeCell(
  input: DefineCellInput,
  db: DbOrTx
): Promise<DefinedCell> {
  const depsError = validateDeps(input.deps);
  if (depsError) {
    throw new Error(`defineCell: ${depsError}`);
  }
  const { write: sites, lost: lostSites } = await sitesAsWritten(input, db);
  // What cannot mount is refused here, the one writer, whichever door came in
  // (a door that proposes ran it already; an approval re-runs it on the source
  // it materialises).
  const advice = await assertCellSourceMounts(
    {
      name: input.name,
      rendererSource: input.rendererSource,
      typeKey: input.typeKey,
      workspaceId: input.workspaceId,
      rendererType: input.rendererType,
      deps: input.deps,
      externalHosts: sites,
      // A site it just lost may still be named: the frame blocks it.
      declaredSites: [...(input.declaredSites ?? []), ...lostSites],
    },
    db
  );
  const workspaceId = input.workspaceId ?? null;

  const typeKey = await resolveCellTypeKey(input, workspaceId, db);

  const viewTypes = normalizeStringList(input.viewTypes);
  const externalHosts = normalizeStringList(sites);
  // Declared reads / writes: refused here when outside the ceiling, whichever
  // door came in. Reads are always written (`readsAsWritten`); writes are
  // omit-is-silence on update, like `viewTypes`.
  const reads = await readsAsWritten(input, typeKey, workspaceId, db);
  const writes = declaredOrRefuse(input.writes, (raw) =>
    parseDeclaredWrites(raw, { liveOps: input.liveRoomAllowed === true })
  );
  const declaredUpdate = {
    reads,
    ...(writes === undefined ? {} : { writes }),
  };

  // `contentKind` (the renderer SLOT) and `viewTypes` (view-renderer AFFINITY)
  // are DIFFERENT axes, but declaring an affinity IS declaring the cell renders
  // a collection of things — which is what `resolveCellContentKind` already
  // says in prose ("a cell that declares which view types it renders IS a
  // collection renderer"). Persisting `contentKind: "widget"` next to
  // `viewTypes: ["table"]` therefore stores a pair no consumer can honour: the
  // browser registers the cell as a view renderer on `viewTypes.length > 0`
  // alone (`useRegisterFrameCells.ts`), while `renderersForType` filters on the
  // slot and never offers it.
  //
  // REJECT rather than coerce. Forcing `contentKind = "collection"` would
  // silently rewrite an explicit choice, and a cell the author did not choose
  // is worse than an error. Where `contentKind` is ABSENT the derivation in
  // `resolveCellContentKind` still applies and is correct — this fires only when
  // the caller states BOTH, in the same call, and they disagree.
  if (
    input.contentKind !== undefined &&
    input.contentKind !== "collection" &&
    viewTypes !== undefined &&
    viewTypes !== null &&
    viewTypes.length > 0
  ) {
    throw new CellDefinitionError(
      `contentKind "${input.contentKind}" contradicts viewTypes ` +
        `[${viewTypes.join(", ")}]: declaring view types makes this cell a ` +
        'collection renderer, so contentKind must be "collection" (or be ' +
        "omitted, in which case it is derived). Send an empty viewTypes list " +
        `if this cell is a ${input.contentKind} and not a view renderer.`
    );
  }
  // ── The SAME contradiction, assembled ACROSS CALLS ─────────────────────
  // The check above only sees one call. Both fields are omit-is-silence, so the
  // contradiction can be built by two individually-clean calls:
  //
  //   call 1  viewTypes: ["list"]                  (no contentKind)  → ok
  //   call 2  contentKind: "widget"  (viewTypes omitted, stored list survives)
  //
  // Each passes an input-only check; the ROW ends up contradictory. That is not
  // a hypothetical — it is exactly the source-only re-push the omit-is-silence
  // rule exists to serve. So the invariant has to hold on the POST-WRITE state:
  // evaluate {stored ∪ input}, not the input alone.
  //
  // Only reachable when the caller is silent on one of the two fields; when it
  // states both, the check above already ran and this select is skipped.
  // `null` is a STATEMENT ("clear it"), not silence — `normalizeStringList`
  // maps an explicit `[]` to `null`. Only `undefined` is silence. Conflating the
  // two made this check reject `viewTypes: []`, the exact escape hatch its own
  // error message tells the caller to use.
  const statesContentKind = input.contentKind !== undefined;
  const statesViewTypes = viewTypes !== undefined;
  if (statesContentKind !== statesViewTypes) {
    const [row] = await db
      .select({
        contentKind: widgetDefinitions.contentKind,
        viewTypes: widgetDefinitions.viewRendererViewTypes,
      })
      .from(widgetDefinitions)
      .where(
        and(
          eq(widgetDefinitions.typeKey, typeKey),
          workspaceId
            ? eq(widgetDefinitions.workspaceId, workspaceId)
            : isNull(widgetDefinitions.workspaceId)
        )
      )
      .limit(1);
    if (row) {
      const effectiveKind = statesContentKind
        ? input.contentKind
        : row.contentKind;
      const effectiveViews = statesViewTypes
        ? (viewTypes ?? [])
        : ((row.viewTypes as string[] | null) ?? []);
      if (
        effectiveKind &&
        effectiveKind !== "collection" &&
        effectiveViews &&
        effectiveViews.length > 0
      ) {
        throw new CellDefinitionError(
          `this write would leave contentKind "${effectiveKind}" contradicting ` +
            `viewTypes [${effectiveViews.join(", ")}] on the stored cell. ` +
            "Declaring view types makes a cell a collection renderer. Send " +
            "viewTypes: [] in the same call to clear the affinity, or set " +
            'contentKind: "collection".'
        );
      }
    }
  }

  // Only carried into the UPDATE branch when the caller actually spoke about
  // affinity — see `DefineCellInput.viewTypes`.
  const viewTypesUpdate =
    viewTypes === undefined ? {} : { viewRendererViewTypes: viewTypes };
  // Same omit-is-silence rule as `viewTypesUpdate` — see `DefineCellInput.contentKind`.
  const contentKindUpdate =
    input.contentKind === undefined ? {} : { contentKind: input.contentKind };
  // Same omit-is-silence rule — see `DefineCellInput.version`.
  const versionUpdate =
    input.version === undefined ? {} : { version: input.version };

  // The mechanism this source calls for, when the caller names none.
  const derivedRendererType = isHtmlPageSource(input.rendererSource)
    ? ("iframe" as const)
    : ("frame" as const);

  // The fields that used to be HARDCODED here and were the reason a second
  // write door existed. Each is now an explicit parameter carrying its own
  // omit-is-silence rule, so the doors' genuinely-different INTENT survives the
  // consolidation instead of being flattened into one wrong value.
  const presentationUpdate = {
    // Omitted ⇒ re-derive between frame and iframe only, in the same statement
    // as the write (no read-then-write race); `builtin` / `mcp-app` rows keep
    // their mechanism. See `DefineCellInput.rendererType`.
    rendererType:
      input.rendererType ??
      drizzleSql<string>`CASE WHEN ${widgetDefinitions.rendererType} IN ('frame', 'iframe') THEN ${derivedRendererType}::text ELSE ${widgetDefinitions.rendererType} END`,
    ...(input.category === undefined ? {} : { category: input.category }),
    ...(input.icon === undefined ? {} : { icon: input.icon }),
    ...(input.configSchema === undefined
      ? {}
      : { configSchema: input.configSchema }),
    ...(input.defaultConfig === undefined
      ? {}
      : { defaultConfig: input.defaultConfig }),
    // `defaultSize` is DELIBERATELY absent from the update set — it always was.
    // It is user-resizable state once a cell is placed, so a source-only
    // re-push (package re-install, agent re-define) must not snap a resized
    // cell back to the author's default. Insert-only, unchanged.
    ...(input.minSize === undefined ? {} : { minSize: input.minSize }),
  };

  // Egress is the one field here that is a SECURITY GRANT, so changing it on an
  // already-approved row must cost that approval — the same rule skills already
  // live under (`allowedHostsChanged`). `trust_level = 'trusted'` is what lets a
  // frame cell's mutations skip the propose gate (`resolveViewTrust`), so a
  // republish that re-points an approved cell at a new origin while KEEPING its
  // trust would be the ungated edit that rule exists to close.
  //
  // Reuses `execFieldsChanged` — the parameterised comparator that door was
  // carved out of ("each door keeps its own list next to its own entity and
  // calls this"). Value, not presence, and canonical JSON: a re-push of an
  // UNCHANGED list must not demote, which is the regression the presence test
  // caused on the skills door.
  let externalHostsUpdate:
    { externalHosts: string[] | null } | Record<string, never> = {};
  let trustDemotion: { trustLevel: "generated" } | Record<string, never> = {};
  // (`trustUpdate` below folds this demotion with the install stamp.)
  if (externalHosts !== undefined) {
    externalHostsUpdate = { externalHosts };
    const [existing] = await db
      .select({ externalHosts: widgetDefinitions.externalHosts })
      .from(widgetDefinitions)
      .where(
        and(
          eq(widgetDefinitions.typeKey, typeKey),
          workspaceId
            ? eq(widgetDefinitions.workspaceId, workspaceId)
            : isNull(widgetDefinitions.workspaceId)
        )
      )
      .limit(1);
    if (
      existing &&
      execFieldsChanged(
        ["externalHosts"],
        { externalHosts },
        { externalHosts: existing.externalHosts ?? null }
      )
    ) {
      trustDemotion = { trustLevel: "generated" as const };
    }
  }

  // TRUST of the row as written. An install a person approved stamps
  // `installed` (it re-approves the egress too, so it wins over the demotion).
  // Any other write demotes: a changed egress to `generated` (above), and an
  // `installed` row to `generated` (its content is no longer what the person
  // installed). A `trusted` or `generated` row otherwise keeps its level,
  // except under an agent's own write: nobody read that code, so it is
  // `generated` whatever the row was.
  const trustUpdate =
    input.trustLevel === "installed"
      ? { trustLevel: "installed" as const }
      : "trustLevel" in trustDemotion
        ? trustDemotion
        : getActingAgentUserId()
          ? { trustLevel: "generated" as const }
          : {
              trustLevel: drizzleSql<
                "trusted" | "installed" | "generated"
              >`CASE WHEN ${widgetDefinitions.trustLevel} = 'installed' THEN 'generated' ELSE ${widgetDefinitions.trustLevel} END`,
            };

  // ONE instant for the insert's timestamps, set here rather than left to the
  // column default: `now()` has microsecond precision, the `Date` the write
  // hands back has milliseconds, so a row stamped by `defaultNow()` never equals
  // its own returned `updatedAt`, and the fingerprint stamp below (guarded on
  // that equality) would skip every NEW cell. A JS `Date` round-trips exactly.
  const writtenAt = new Date();
  const values = {
    typeKey,
    workspaceId,
    createdAt: writtenAt,
    updatedAt: writtenAt,
    name: input.name,
    description: input.description ?? null,
    // INSERT defaults: `category` is what this door hardcoded before it became
    // the only door; `rendererType` is derived from the source — see
    // `DefineCellInput.category` / `.rendererType`.
    category: input.category ?? "installed",
    rendererType: input.rendererType ?? derivedRendererType,
    icon: input.icon ?? null,
    rendererSource: input.rendererSource,
    deps: (input.deps ?? {}) as Record<string, string>,
    configSchema: input.configSchema ?? {},
    defaultConfig: input.defaultConfig ?? {},
    defaultSize: input.defaultSize ?? { w: 6, h: 4 },
    ...(input.minSize === undefined ? {} : { minSize: input.minSize }),
    isActive: true,
    status: "active" as const,
    trustLevel: input.trustLevel ?? ("generated" as const),
    reads,
    writes: writes ?? null,
    viewRendererViewTypes: viewTypes ?? null,
    // INSERT branch: omitted ⇒ NULL ⇒ the frame reaches no external origin.
    externalHosts: externalHosts ?? null,
    // INSERT branch. Omitted ⇒ the column default `widget` — EXCEPT when the
    // same call declares a view-type affinity, in which case the slot is
    // DERIVED as `collection`.
    //
    // Not an optional nicety: `content_kind` is NOT NULL DEFAULT 'widget', so
    // "unstated" has no representation in the column. Without this derivation an
    // insert carrying only `viewTypes` mints `widget` + a non-empty affinity —
    // the exact contradictory pair the checks above exist to prevent — and the
    // post-write check then REFUSES every later call that touches either field.
    // The door would be minting a state it will not let anyone edit.
    //
    // Same rule as `resolveCellContentKind`'s "a cell that declares which view
    // types it renders IS a collection renderer", applied at the ONE door so no
    // caller can mint the pair. That resolver is untouched: it still runs at the
    // install layer, and when it produces an explicit value this branch never
    // fires.
    ...(input.contentKind !== undefined
      ? { contentKind: input.contentKind }
      : viewTypes && viewTypes.length > 0
        ? { contentKind: "collection" as const }
        : {}),
    // INSERT branch: omitted ⇒ let the column default ('1.0.0') apply.
    ...versionUpdate,
    // Stamped right after the write, from the row as written (see below).
    contentSha256: null,
  };

  // What the fingerprint is computed from: the row AS WRITTEN, read back from
  // the write itself. Not from the input: `rendererType` (re-derived in SQL
  // between frame and iframe, kept for builtin / mcp-app) and `externalHosts`
  // (omit-is-silence) can be the stored values, and the fingerprint covers
  // what the row holds.
  const writtenContent = {
    id: widgetDefinitions.id,
    updatedAt: widgetDefinitions.updatedAt,
    rendererType: widgetDefinitions.rendererType,
    rendererSource: widgetDefinitions.rendererSource,
    deps: widgetDefinitions.deps,
    externalHosts: widgetDefinitions.externalHosts,
    reads: widgetDefinitions.reads,
  };
  let written:
    | {
        updatedAt: Date | null;
        rendererType: string | null;
        rendererSource: string | null;
        deps: Record<string, string> | null;
        externalHosts: string[] | null;
        reads: unknown;
      }
    | undefined;

  let changeType: "created" | "updated" = "created";
  let id: string;

  if (workspaceId) {
    // Workspace-scoped: unique constraint on (typeKey, workspaceId) works normally.
    const result = await db
      .insert(widgetDefinitions)
      .values(values)
      .onConflictDoUpdate({
        target: [widgetDefinitions.typeKey, widgetDefinitions.workspaceId],
        set: {
          name: input.name,
          description: input.description ?? null,
          rendererSource: input.rendererSource,
          deps: (input.deps ?? {}) as Record<string, string>,
          isActive: true,
          status: "active",
          ...presentationUpdate,
          ...viewTypesUpdate,
          ...contentKindUpdate,
          ...versionUpdate,
          ...externalHostsUpdate,
          ...trustUpdate,
          ...declaredUpdate,
          // The content changes in this statement: the old fingerprint no
          // longer describes it. Stamped again right after.
          contentSha256: null,
          updatedAt: new Date(),
        },
      })
      .returning({
        ...writtenContent,
        createdAt: widgetDefinitions.createdAt,
      });
    const row = result[0];
    if (!row)
      throw new Error(`defineCell: upsert of "${typeKey}" returned no row`);
    id = row.id;
    written = row;
    if (
      row.updatedAt &&
      row.createdAt &&
      row.updatedAt.getTime() !== row.createdAt.getTime()
    ) {
      changeType = "updated";
    }
  } else {
    // Pod-global (workspaceId IS NULL): PostgreSQL treats NULLs as distinct in
    // unique indexes, so onConflictDoUpdate won't fire. Manual upsert.
    const updated = await db
      .update(widgetDefinitions)
      .set({
        name: input.name,
        description: input.description ?? null,
        rendererSource: input.rendererSource,
        deps: (input.deps ?? {}) as Record<string, string>,
        isActive: true,
        status: "active",
        ...presentationUpdate,
        ...viewTypesUpdate,
        ...contentKindUpdate,
        ...versionUpdate,
        ...externalHostsUpdate,
        ...trustUpdate,
        ...declaredUpdate,
        // Same as the space branch: cleared here, stamped right after.
        contentSha256: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(widgetDefinitions.typeKey, typeKey),
          isNull(widgetDefinitions.workspaceId)
        )
      )
      .returning(writtenContent);
    if (updated[0]) {
      id = updated[0].id;
      written = updated[0];
      changeType = "updated";
    } else {
      const [inserted] = await db
        .insert(widgetDefinitions)
        .values(values)
        .returning(writtenContent);
      if (!inserted)
        throw new Error(`defineCell: insert of "${typeKey}" returned no row`);
      id = inserted.id;
      written = inserted;
    }
  }

  // APPROVAL PER FINGERPRINT (decision Q9): the row records the fingerprint of
  // the content it now holds, so what was approved (or written by an operator
  // directly) is tied to exactly this content. A second statement because the
  // mechanism is resolved in SQL (above); it is guarded on the write it
  // describes (same updatedAt, same source), so a concurrent write to the row
  // that landed in between is never stamped with this one's fingerprint: that
  // write stamps its own, and until then the row reads NULL, never a stale value.
  let contentSha256: string | null = null;
  if (written?.rendererSource != null && written.rendererType != null) {
    const fingerprint = cellContentFingerprint({
      rendererType: written.rendererType,
      rendererSource: written.rendererSource,
      deps: written.deps,
      externalHosts: written.externalHosts,
      reads: written.reads,
    });
    const stamped = await db
      .update(widgetDefinitions)
      .set({ contentSha256: fingerprint })
      .where(
        and(
          eq(widgetDefinitions.id, id),
          eq(widgetDefinitions.rendererSource, written.rendererSource),
          written.updatedAt
            ? eq(widgetDefinitions.updatedAt, written.updatedAt)
            : isNull(widgetDefinitions.updatedAt)
        )
      )
      .returning({ id: widgetDefinitions.id });
    if (stamped.length > 0) contentSha256 = fingerprint;
  }

  // Keep the definition as written as the cell's next version (or nothing new
  // when it is the live one), in this write's transaction.
  await recordCellVersion(db, id, {
    createdBy: input.userId,
    proposalId: input.proposalId,
    approvedFrom: input.approvedFromVersion,
  });

  return { id, typeKey, changeType, advice, contentSha256, lostSites };
}
