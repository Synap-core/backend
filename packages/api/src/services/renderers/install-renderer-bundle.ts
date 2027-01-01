/**
 * Install a RENDERER BUNDLE (decision c91d26dc, spec c9b1e4d0 §3a–§3b): its
 * host-module set, its frame cells and its defaults, as ONE act.
 *
 *   1. the definition passes `validateRendererBundleDefinition` (shape, sizes,
 *      kit imports, each cell's source under the frame rule);
 *   2. the pod RE-HASHES every module and cell with node crypto, and the set
 *      (`rendererSetSha256`), and refuses any declared hash that differs —
 *      the declared ones are never trusted;
 *   3. one transaction, one change of the pod's packs at a time (an advisory
 *      lock, `RENDERER_PACKS_LOCK_KEY`: two installs run one after the other;
 *      a key violation that still gets through is refused CONFLICT
 *      `RENDERER_BUNDLE_INSTALL_RACED`, retry-safe, never a raw error): the
 *      pack's OWN host-module set (several packs per pod, decision d69849d3:
 *      a second slug installs beside the first and an update replaces only
 *      its own set), the modules, the cells through the
 *      one cell door (`installCellFromDefinition`: `cell:<slug>:<key>`,
 *      mechanism `frame`, its slot, view types and the bundle's version: the
 *      catalog row's, `options.version`, never `_meta.version`), and
 *      the bundle row LAST, carrying `defaults` (never `renderer_bindings`:
 *      a binding would beat the desktop's own adapters), then the default
 *      pack kept (`keepDefaultPackAfterInstall`: a second pack makes the
 *      first one the pod's default, so it draws only what is chosen for it);
 *   4. after the commit, each written cell is announced (`emitCellWritten`).
 *
 * Before any of it, the bundle's requirements are checked against this pod's
 * contract (`unmetRendererBundleRequirements`: the bundle API, the bridge ops
 * its cells call): one this pod does not meet is refused PRECONDITION_FAILED
 * `RENDERER_BUNDLE_REQUIRES_UNMET`, nothing written (the update pass holds it
 * for the owner instead: the bundle is built against backend `main`).
 *
 * DECLARED WRITES (frame contract v6): each cell's `writes` is parsed against
 * the write and live ceilings (`parseDeclaredWrites`, the one parser every
 * cell door uses; a bad op is RENDERER_BUNDLE_INVALID) and stored on the cell
 * (`widget_definitions.writes`), its `editorSchema` in the cell's config. A
 * cell may declare the live room (`document.room`: a direct edit of the
 * page's document, the person's own power, not a proposal) only in a bundle
 * from source `synap` (`FRAME_ROOM_SOURCE`, design 03ceae14 §2): from any
 * other source the install is refused FORBIDDEN RENDERER_BUNDLE_ROOM_NOT_SYNAP,
 * nothing written. The room-ticket door checks it again. The same holds for
 * a conversation's READS (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`: `chat.channel`,
 * `chat.messages`, `chat.members`, `chat.mentionables`, `chat.search`, and
 * from frame contract 49 a session room's cards `sessions.room`, in
 * `requires.bridgeOps`) and the room's read mark (the live op
 * `chat.markRead`, frame contract 37): from any other
 * source the install is refused RENDERER_BUNDLE_ROOM_NOT_SYNAP, and the
 * frame read door refuses them again.
 *
 * DECLARED READS: a bundle declares the bridge ops its cells call
 * (`requires.bridgeOps`, part of the definition its digest covers), and the
 * build knows no finer split per cell. Each cell is stored with the READ ops
 * of that list as its declared reads (`widget_definitions.reads`,
 * `bundleDeclaredReads`), so the frame read door refuses any other op
 * (FRAME_READ_UNDECLARED) instead of answering every op of the ceiling, as
 * it does for a cell that declares nothing. No `requires.bridgeOps`: the
 * cells declare `[]`, every read refused (a bundle states its cells whole).
 *
 * DECLARED INPUTS (frame contract v9): a cell's `inputs` (`["proposed"]`: it
 * draws an object as a pending request would leave it) is checked by
 * `validateRendererBundleDefinition` (`parseCellFrameInputs`) and stored in
 * the cell's config beside its `editorSchema`, where every host reads it
 * (`cellDeclaresInput`) before handing the frame a proposed state.
 *
 * KEPT VERSIONS (0449). The same transaction records the definition with
 * the digest computed here (`officialContentHash`, what Synap's index lists)
 * in `renderer_bundle_versions` and on the bundle row, and keeps only the new
 * version and the one it replaced (N-1): Undo re-installs N-1 from the pod,
 * never from the control plane. The answer names the version replaced
 * (`previousVersion`), so a caller can tell an install from an update.
 *
 * Who may call it: the install door decides (`market.install` kind
 * `renderer-bundle`: a person installs, an agent proposes). The cell mapper
 * (`installCellFromDefinition`) refuses an acting agent here too, except for a
 * lab preview, whose own door judged the agent.
 *
 * Honest limits (W1): a cell a newer version drops stays installed (only
 * removing the whole pack retires its cells, `removeRendererPack`), and the delivery gate is the control plane's, not a
 * protection of the code (the licence is).
 */

import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { isLabPod } from "@synap/shared-utils";
import {
  getDb,
  and,
  eq,
  ne,
  desc,
  notInArray,
  drizzleSql,
  findPgError,
  PG_UNIQUE_VIOLATION,
  uniqueViolationConstraint,
} from "@synap/database";
import {
  rendererBundles,
  rendererBundleVersions,
  rendererHostModules,
} from "@synap/database/schema";
import {
  RENDERER_BUNDLE_KIND,
  rendererSetDigestText,
  validateRendererBundleDefinition,
  type RendererBundleDefinition,
  type RendererBundleHostModules,
} from "@synap-core/types/renderables";
import {
  CELL_BRIDGE_LIVE_OP_NAMES,
  CELL_BRIDGE_PERSON_WRITE_OPS,
  CELL_FRAME_INPUTS_CONFIG_KEY,
  CELL_PRESENTATION_CONFIG_KEY,
  FRAME_ROOM_SOURCE,
  isCellBridgeLiveOp,
  isCellBridgePersonWriteOp,
  isCellBridgeReadOp,
  isCellBridgeSynapOnlyReadOp,
  parseDeclaredWrites,
  unmetRendererBundleRequirements,
  type CellBridgeDeclaredReads,
  type CellBridgeDeclaredWrites,
} from "@synap-core/types/cell-bridge";
import { officialContentHash } from "@synap/jobs/workers/marketplace-source-verify.js";
import { installCellFromDefinition } from "../cells/install-cell-from-definition.js";
import { emitCellWritten } from "../cells/define-cell.js";
import {
  startRendererInstallTimer,
  type RendererInstallTimer,
} from "./install-timing.js";
import {
  RENDERER_BUNDLE_PUBLIC_PART,
  rendererBundlePart,
} from "./renderer-bundle-part.js";
import {
  keepDefaultPackAfterInstall,
  RENDERER_PACKS_LOCK_KEY,
} from "./renderer-pack-choices.js";

/** Machine reasons on the refusals below (`error.data.reasonCode`). */
export const RENDERER_BUNDLE_INVALID = "RENDERER_BUNDLE_INVALID" as const;
export const RENDERER_BUNDLE_HASH_MISMATCH =
  "RENDERER_BUNDLE_HASH_MISMATCH" as const;
export const RENDERER_BUNDLE_INSTALL_RACED =
  "RENDERER_BUNDLE_INSTALL_RACED" as const;
export const RENDERER_BUNDLE_REQUIRES_UNMET =
  "RENDERER_BUNDLE_REQUIRES_UNMET" as const;
export const RENDERER_BUNDLE_LAB_ONLY = "RENDERER_BUNDLE_LAB_ONLY" as const;
export const RENDERER_BUNDLE_ROOM_NOT_SYNAP =
  "RENDERER_BUNDLE_ROOM_NOT_SYNAP" as const;

/**
 * The reads a bundle's cells declare: the read ops of its
 * `requires.bridgeOps` (write and live ops are declared per cell, as
 * `writes`), each with any params, once and sorted. None declared: `[]`.
 */
export function bundleDeclaredReads(
  definition: Pick<RendererBundleDefinition, "requires">
): CellBridgeDeclaredReads {
  const ops = (definition.requires?.bridgeOps ?? []).filter(isCellBridgeReadOp);
  return [...new Set(ops)].sort().map((op) => ({ op }));
}

/** sha256 (hex) of a string's UTF-8 bytes. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * The identity of a host-module set: sha256 of `rendererSetDigestText` (the
 * contract's ONE text: `"<module> <sha256>\n"` lines sorted by module name,
 * the same the official bundle's build and every host use); a host caches
 * the set under it.
 */
export function rendererSetSha256(
  hashes: Readonly<Record<string, string>>
): string {
  return sha256Hex(rendererSetDigestText({ ...hashes }));
}

/** Every declared hash that does not match its source, by definition path. */
export function rendererBundleHashMismatches(
  definition: RendererBundleDefinition
): string[] {
  const wrong: string[] = [];
  const actual: Record<string, string> = {};
  for (const [name, mod] of Object.entries(definition.hostModules)) {
    if (!mod) continue;
    actual[name] = sha256Hex(mod.source);
    if (actual[name] !== mod.sha256) wrong.push(`hostModules.${name}.sha256`);
  }
  if (rendererSetSha256(actual) !== definition.setSha256)
    wrong.push("setSha256");
  definition.cells.forEach((cell, i) => {
    if (sha256Hex(cell.code) !== cell.sha256) wrong.push(`cells[${i}].sha256`);
  });
  return wrong;
}

export interface InstallRendererBundleOptions {
  /** The person installing (an approved proposal's approver). */
  userId: string;
  /** The catalog source the definition came from (`synap`). */
  source: string;
  /**
   * The bundle's version: the catalog row's (`package.version`, what Synap's
   * signed index lists), never the definition's own `_meta.version`.
   */
  version: string;
  /**
   * `rendererBundleContentHash(definition)` when the caller already computed
   * it from THIS definition (the official door does, once, for the signed
   * index check): reused instead of hashing the 7.8 MB again. Omitted, the
   * install computes it.
   */
  contentHash?: string;
  /**
   * The caller's phase timer (the official door times fetch and admit, then
   * logs one line for the whole install). Omitted, this install times itself
   * and logs its own line.
   */
  timer?: RendererInstallTimer;
  /**
   * A LAB PREVIEW (UI loop, founder decision D1): installed from the lab
   * preview door (`POST /api/hub/renderer-bundles/lab-preview`), not from
   * Synap's signed index. Refused unless this pod is a lab (`isLabPod()`).
   * Everything else holds (validation, requirements, every sha256 re-hash);
   * the source fence on a person-acting cell is judged as the official
   * source, because the lab previews Synap's own bundle before it ships. The
   * caller stores `source: "lab-preview"` and a `lab-preview-<hash>` version,
   * so the normal sync (installed version != the official one) replaces it.
   */
  labPreview?: boolean;
}

export interface InstalledRendererBundle {
  slug: string;
  version: string;
  /** The digest recorded for this version (`officialContentHash`). */
  contentHash: string;
  /** The version this install replaced; null on a first install. */
  previousVersion: string | null;
  setSha256: string;
  cells: Array<{ typeKey: string; changeType: "created" | "updated" }>;
}

/** The digest of a bundle definition, as Synap's signed index lists it. */
export function rendererBundleContentHash(
  definition: Record<string, unknown>
): string {
  return officialContentHash(RENDERER_BUNDLE_KIND, definition);
}

/** The host-module constraint a racing install of the same slug can meet. */
const HOST_MODULE_CONSTRAINTS = ["renderer_host_modules_pkey"] as const;

/**
 * The database refused a host-module row (another install of this slug,
 * committed while this one ran): the (bundle, module) key.
 */
function isHostModuleViolation(err: unknown): boolean {
  const e = findPgError(err, PG_UNIQUE_VIOLATION);
  if (!e) return false;
  // A driver that names no constraint still names it in its message.
  const name = uniqueViolationConstraint(err) ?? "";
  const message = String((e as { message?: unknown }).message ?? "");
  return HOST_MODULE_CONSTRAINTS.some((c) => name === c || message.includes(c));
}

/**
 * The version of `slug` this pod has installed, or null when none. For the
 * failed-install report (`renderer-bundle-outcome.ts`); the install itself
 * reads it inside its transaction.
 */
export async function readInstalledRendererBundleVersion(
  slug: string
): Promise<string | null> {
  const db = await getDb();
  const [row] = await db
    .select({ version: rendererBundles.version })
    .from(rendererBundles)
    .where(eq(rendererBundles.slug, slug))
    .limit(1);
  return row?.version ?? null;
}

/** The part of `slug` this pod runs: `full`, `public`, or null when none is installed. */
export async function installedRendererBundlePart(
  slug: string
): Promise<"full" | typeof RENDERER_BUNDLE_PUBLIC_PART | null> {
  const db = await getDb();
  const [row] = await db
    .select({ part: rendererBundles.part })
    .from(rendererBundles)
    .where(eq(rendererBundles.slug, slug))
    .limit(1);
  if (!row) return null;
  return row.part === RENDERER_BUNDLE_PUBLIC_PART
    ? RENDERER_BUNDLE_PUBLIC_PART
    : "full";
}

export async function installRendererBundle(
  definition: unknown,
  options: InstallRendererBundleOptions
): Promise<InstalledRendererBundle> {
  // The caller's timer logs the line (it covers more phases); else our own.
  const own = options.timer ? null : startRendererInstallTimer(null);
  const timer = options.timer ?? own!;
  try {
    const out = await installTimed(definition, options, timer);
    own?.finish("installed", { slug: out.slug, version: out.version });
    return out;
  } catch (err) {
    own?.finish("failed");
    throw err;
  }
}

async function installTimed(
  definition: unknown,
  options: InstallRendererBundleOptions,
  timer: RendererInstallTimer
): Promise<InstalledRendererBundle> {
  if (options.labPreview && !isLabPod()) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "A renderer bundle can be previewed unsigned only on a lab pod. Nothing was installed.",
      cause: { reasonCode: RENDERER_BUNDLE_LAB_ONLY },
    });
  }
  // The source fence below judges a lab preview as the official source.
  const fenceSource = options.labPreview ? FRAME_ROOM_SOURCE : options.source;
  // First: a bundle built for a newer pod is "not yet", never "invalid".
  const unmet = await timer.time("requirements", () =>
    unmetRendererBundleRequirements(definition)
  );
  if (unmet.length > 0) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `This pod cannot run this renderer bundle yet: ${unmet.join(" ")} Update the pod first. Nothing was installed.`,
      cause: { reasonCode: RENDERER_BUNDLE_REQUIRES_UNMET, unmet },
    });
  }
  const problems = await timer.time("validate", () =>
    validateRendererBundleDefinition(definition)
  );
  if (problems.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `The renderer bundle cannot be installed: ${problems
        .slice(0, 5)
        .map((p) => (p.path ? `${p.path}: ${p.message}` : p.message))
        .join(" ")}`,
      cause: { reasonCode: RENDERER_BUNDLE_INVALID, problems },
    });
  }
  const def = definition as RendererBundleDefinition;
  // Each cell's declared writes, through the one parser (the renderables
  // check reads only their shape: it may not import the op tables).
  const writesByKey = new Map<string, CellBridgeDeclaredWrites | null>();
  const writeProblems: Array<{ path: string; message: string }> = [];
  def.cells.forEach((cell, i) => {
    if (cell.writes === undefined) {
      writesByKey.set(cell.key, null);
      return;
    }
    const parsed = parseDeclaredWrites(cell.writes, { liveOps: true });
    if (parsed.ok) writesByKey.set(cell.key, parsed.value);
    else
      writeProblems.push({ path: `cells[${i}].writes`, message: parsed.error });
  });
  if (writeProblems.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `The renderer bundle cannot be installed: ${writeProblems
        .slice(0, 5)
        .map((p) => `${p.path}: ${p.message}`)
        .join(" ")}`,
      cause: { reasonCode: RENDERER_BUNDLE_INVALID, problems: writeProblems },
    });
  }
  // Every cell declares the bundle's read ops (the module doc).
  const reads = bundleDeclaredReads(def);
  // A cell that acts as the person (the live room, or a block's action:
  // `act`, frame contract 23) comes only from a bundle from Synap; the host
  // lets a frame act only when its installed cell declares it.
  const roomCells = def.cells
    .filter((cell) =>
      (writesByKey.get(cell.key) ?? []).some(
        (w) => isCellBridgeLiveOp(w.op) || isCellBridgePersonWriteOp(w.op)
      )
    )
    .map((cell) => cell.key);
  if (roomCells.length > 0 && fenceSource !== FRAME_ROOM_SOURCE) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Only a renderer bundle from Synap may join a document's live room, send or mark read in a channel, or act for the person (${[...CELL_BRIDGE_LIVE_OP_NAMES, ...CELL_BRIDGE_PERSON_WRITE_OPS].join(", ")}): ${roomCells.join(", ")} of "${def._meta.slug}" (source "${options.source}") ${roomCells.length === 1 ? "declares" : "declare"} it. Nothing was installed.`,
      cause: { reasonCode: RENDERER_BUNDLE_ROOM_NOT_SYNAP, cells: roomCells },
    });
  }
  // A conversation's reads (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`: a channel, its
  // messages, its members) come only from a bundle from Synap, the same
  // fence as `chat.send`; the frame read door refuses them again (rule 14).
  const chatReads = reads
    .map((r) => r.op)
    .filter((op) => isCellBridgeSynapOnlyReadOp(op));
  if (chatReads.length > 0 && fenceSource !== FRAME_ROOM_SOURCE) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Only a renderer bundle from Synap may read a conversation (${chatReads.join(", ")}): "${def._meta.slug}" (source "${options.source}") declares it in requires.bridgeOps. Nothing was installed.`,
      cause: { reasonCode: RENDERER_BUNDLE_ROOM_NOT_SYNAP, reads: chatReads },
    });
  }
  const mismatches = await timer.time("hashCheck", () =>
    rendererBundleHashMismatches(def)
  );
  if (mismatches.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `The renderer bundle's sources do not match their declared sha256 (${mismatches.join(", ")}). Nothing was installed.`,
      cause: { reasonCode: RENDERER_BUNDLE_HASH_MISMATCH, mismatches },
    });
  }

  const { slug } = def._meta;
  const { version } = options;
  const contentHash =
    options.contentHash ??
    (await timer.time("contentHash", () =>
      rendererBundleContentHash(definition as Record<string, unknown>)
    ));
  const modules = Object.entries(def.hostModules) as Array<
    [keyof RendererBundleHostModules, { source: string; sha256: string }]
  >;
  const db = await getDb();
  let cells: InstalledRendererBundle["cells"];
  let previousVersion: string | null = null;
  try {
    cells = await timer.time("writes", () =>
      db.transaction(async (tx) => {
        // One change of the pod's packs at a time: a second install (the same
        // slug or another) or a removal waits here, then sees the first one
        // committed, so the same slug re-installs over it and another slug
        // installs beside it.
        await tx.execute(
          drizzleSql`select pg_advisory_xact_lock(hashtext(${RENDERER_PACKS_LOCK_KEY}))`
        );

        const [before] = await tx
          .select({ version: rendererBundles.version })
          .from(rendererBundles)
          .where(eq(rendererBundles.slug, slug))
          .limit(1);
        previousVersion = before?.version ?? null;

        await tx
          .delete(rendererHostModules)
          .where(eq(rendererHostModules.bundleSlug, slug));
        await tx.insert(rendererHostModules).values(
          modules.map(([name, mod]) => ({
            bundleSlug: slug,
            module: name,
            source: mod.source,
            sha256: mod.sha256,
            byteLength: Buffer.byteLength(mod.source, "utf8"),
          }))
        );

        const written: InstalledRendererBundle["cells"] = [];
        for (const cell of def.cells) {
          const result = await installCellFromDefinition({
            definition: {
              key: cell.key,
              code: cell.code,
              contentKind: cell.contentKind,
              viewTypes: cell.viewTypes,
              defaultSize: cell.defaultSize,
              minSize: cell.minSize,
              rendererType: "frame",
            },
            name: cell.name,
            packageSlug: slug,
            cellKey: cell.key,
            workspaceId: null,
            packageVersion: version,
            userId: options.userId,
            tx,
            ...(options.labPreview ? { labPreview: true as const } : {}),
            // A bundle states its cells whole: no writes declared = none;
            // its reads are the bundle's read ops (`bundleDeclaredReads`),
            // held to the read ceiling, not to a hand-written 50 (cc552a04).
            reads,
            bundleReads: true,
            writes: writesByKey.get(cell.key) ?? null,
            ...(roomCells.includes(cell.key)
              ? { liveRoomAllowed: true as const }
              : {}),
            // The cell's own declarations a host reads before it runs it:
            // the editor schema its room writes, and the inputs it draws
            // (contract v9, `cellDeclaresInput`). A bundle states its cells
            // whole: no inputs declared = none, on an update too.
            defaultConfig: {
              ...(cell.editorSchema !== undefined
                ? { editorSchema: cell.editorSchema }
                : {}),
              ...(cell.inputs !== undefined && cell.inputs.length > 0
                ? { [CELL_FRAME_INPUTS_CONFIG_KEY]: [...cell.inputs] }
                : {}),
              // How a host presents it (`cellPresentation`): stored only when
              // it is not the default (`control`, and from frame contract 37
              // `page`), on an update too.
              ...(cell.presentation !== undefined &&
              cell.presentation !== "content"
                ? { [CELL_PRESENTATION_CONFIG_KEY]: cell.presentation }
                : {}),
            },
          });
          written.push({
            typeKey: result.typeKey,
            changeType: result.changeType,
          });
        }

        // The definitions kept for Undo: this one, and the one it replaces.
        await tx
          .insert(rendererBundleVersions)
          .values({
            slug,
            version,
            contentHash,
            definition: definition as Record<string, unknown>,
          })
          .onConflictDoUpdate({
            target: [
              rendererBundleVersions.slug,
              rendererBundleVersions.version,
            ],
            set: {
              contentHash,
              definition: drizzleSql`excluded.definition`,
              installedAt: new Date(),
            },
          });
        // N-1 is the newest OTHER version: a reinstall of the same version
        // keeps the one before it, so its Undo still has somewhere to go.
        const [prior] = await tx
          .select({ version: rendererBundleVersions.version })
          .from(rendererBundleVersions)
          .where(
            and(
              eq(rendererBundleVersions.slug, slug),
              ne(rendererBundleVersions.version, version)
            )
          )
          .orderBy(desc(rendererBundleVersions.installedAt))
          .limit(1);
        const keep = prior ? [version, prior.version] : [version];
        await tx
          .delete(rendererBundleVersions)
          .where(
            and(
              eq(rendererBundleVersions.slug, slug),
              notInArray(rendererBundleVersions.version, keep)
            )
          );

        // Last: the bundle row is the install's commit marker.
        const row = {
          version,
          contentHash,
          setSha256: def.setSha256,
          reactVersion: def.reactVersion,
          kitExports: def.kitExports,
          defaults: def.defaults,
          // Which part runs (0524): the public part, or the full bundle.
          part: rendererBundlePart(def),
          source: options.source,
          installedBy: options.userId,
        };
        await tx
          .insert(rendererBundles)
          .values({ slug, ...row })
          .onConflictDoUpdate({
            target: rendererBundles.slug,
            set: {
              ...row,
              kitExports: drizzleSql`excluded.kit_exports`,
              defaults: drizzleSql`excluded.defaults`,
              updatedAt: new Date(),
            },
          });
        // A second pack never takes over what the first one drew.
        await keepDefaultPackAfterInstall(tx, slug);
        return written;
      })
    );
  } catch (err) {
    // Another install of this slug committed its host modules while this one
    // ran (the lock above serialises installs, this is the floor under it):
    // a race, and retrying is safe (nothing of this attempt was written).
    if (isHostModuleViolation(err)) {
      throw new TRPCError({
        code: "CONFLICT",
        message: `Another install of the renderer bundle "${slug}" ran at the same moment. Nothing of this one was written: retry it.`,
        cause: { reasonCode: RENDERER_BUNDLE_INSTALL_RACED },
      });
    }
    throw err;
  }

  await timer.time("emit", () => {
    for (const cell of cells) {
      emitCellWritten(cell, { userId: options.userId, workspaceId: null });
    }
  });
  return {
    slug,
    version,
    contentHash,
    previousVersion,
    setSha256: def.setSha256,
    cells,
  };
}
