/**
 * ATTACHED surfaces — the ONE write door and the ONE reader of
 * `<anchor> --attaches--> view | document | cell_instance` (founder
 * decision 23 Nov 2026).
 *
 * An object (entity · profile · workspace · project · track · playbook ·
 * session · document) carries 0..n extra surfaces beside its kind's look (`renders`,
 * kind-level) and its one body. Each is a `links` row whose metadata is
 * `AttachmentMeta {position, slot?, label?}`; one surface may hang on several
 * objects.
 *
 * Every door goes through here: tRPC `surfaces.attach | detach`, MCP
 * `synap_attach_surface`, Hub `POST | DELETE /surfaces/attach`, the create
 * door (`create.ts`) once it made the body, the aliased `entities.
 * setEntityRenderer` and the per-object targets of
 * `synap_promote_cell_to_renderer`. Order:
 *
 *   validate → BOTH ends floored for the acting person (an invisible id and a
 *   missing one get the same refusal) → `checkPermissionOrPropose`
 *   (`surface/attach` | `surface/detach`, in the ANCHOR's space) → write →
 *   `link.<action>.completed`.
 *
 * An agent's call is a proposal (the doors are `disruptive`: a screen on an
 * object everyone who opens it sees); its approval re-runs the same floor as
 * the proposal's OWNER against today's rows (`applyApprovedSurfaceLink`).
 *
 * The reader (`readAttachedSurfaces`) floors each surface for the READER
 * through its own table's rule: a co-worker who cannot see the view attached
 * to a shared deal does not see that row.
 */

import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  liveLinkWhere,
  uuidFromTextSql,
} from "@synap/database";
import {
  cellInstances,
  documents,
  entities,
  focusSessions,
  links,
  playbooks,
  profiles,
  projectTracks,
  projects,
  views,
} from "@synap/database/schema";
import { sql as drizzleSql } from "drizzle-orm";
import {
  ANCHOR_KINDS,
  ATTACHABLE_SURFACE_TYPES,
  ATTACHMENT_LABEL_MAX,
  isOpenableAnchorKind,
  type AnchorKind,
  type AttachmentMeta,
  type AttachSurfaceResult,
  type DetachSurfaceResult,
  type SurfaceAnchor,
  type SurfaceRef,
  type SurfaceRow,
} from "@synap-core/types/surfaces";
import {
  HIDDEN_LOOK,
  resolveEntityRendererOverride,
  type AttachedLook,
  type AttachedLooks,
} from "@synap-core/types/renderer-resolution";
import {
  buildObjectActionTitle,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import {
  presentationFromUiHints,
  type ProfilePresentation,
} from "@synap-core/types/presentation";
import { isLikelyUUID } from "@synap-core/types/proposals";
import { homeDocumentTypeProblem } from "@synap-core/types/workspaces";
import { createLogger } from "@synap-core/core";
import { RENDERER_SLOTS } from "../profiles/renderer-slots.js";
import { scopedDb } from "../../access/scoped-db.js";
import { AccessContext } from "../../access/context.js";
import {
  checkLinkEndpointVisible,
  checkLinkEndpointsVisible,
} from "../../routers/hub-protocol/rest/link-endpoint-visibility.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { openLink } from "../../utils/deep-links.js";
import {
  deleteLinks,
  insertLinks,
  mergeLinkWrites,
  type LinkWrite,
} from "../links/links-service.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { linkFieldsOfDocument } from "./home-link.js";
import { stampAutoApprovedCreate } from "../proposals/stamp-materialized.js";

const logger = createLogger({ module: "surfaces-attach" });

const ATTACHES_LINK_TYPE = "attaches" as const;

/** Who acts, and how the write is attributed. */
export interface SurfaceActor {
  /** The acting PERSON (an agent's linked user on an agent door). */
  userId: string;
  /** Set on an agent door: the write is governed as that agent. */
  agentUserId?: string | null;
  sessionId?: string | null;
  reasoning?: string;
  /** The door, for the undo receipt's log line. */
  door: string;
}

/** A refusal before anything was filed or written. */
export interface SurfaceRefusal {
  status: "refused";
  httpStatus: 400 | 403 | 404;
  error: string;
}
export interface SurfaceDenied {
  status: "denied";
  reason: string;
}

export type AttachOutcome =
  AttachSurfaceResult | SurfaceRefusal | SurfaceDenied;
export type DetachOutcome =
  DetachSurfaceResult | SurfaceRefusal | SurfaceDenied;

const refuse = (
  httpStatus: SurfaceRefusal["httpStatus"],
  error: string
): SurfaceRefusal => ({ status: "refused", httpStatus, error });

// ── Shape checks ───────────────────────────────────────────────────────────

function isAnchorKind(kind: unknown): kind is AnchorKind {
  return (
    typeof kind === "string" &&
    (ANCHOR_KINDS as readonly string[]).includes(kind)
  );
}

function isSurfaceType(type: unknown): type is SurfaceRef["type"] {
  return (
    typeof type === "string" &&
    (ATTACHABLE_SURFACE_TYPES as readonly string[]).includes(type)
  );
}

/**
 * What a KIND anchor takes, said wherever one is refused (session 1109d06b: an
 * agent anchored a surface to the kind `task` by its slug, then by ids it made
 * up, and read "Kind not found" each time with nothing naming the value).
 */
export const KIND_ANCHOR_ID_WORDS =
  "anchor.id must be the kind's id (a uuid), as list_profiles (synap_list_profiles) gives it in `id`; never its slug, never an id you made up";

/**
 * An anchor's refusal (shape, missing or not visible), with what a kind anchor
 * takes added to it. Depends on the anchor's KIND only, never on whether the
 * id exists: a missing and an invisible kind still get the same words.
 */
export function anchorRefusalWords(
  anchor: SurfaceAnchor,
  error: string
): string {
  return anchor?.kind === "profile"
    ? `${error.replace(/\.$/, "")}: ${KIND_ANCHOR_ID_WORDS}.`
    : error;
}

/** One sentence naming what is wrong with an anchor or a surface, or null. */
export function surfaceShapeProblem(
  anchor: SurfaceAnchor,
  surface?: SurfaceRef
): string | null {
  if (!isAnchorKind(anchor?.kind)) {
    return `anchor.kind must be one of: ${ANCHOR_KINDS.join(", ")}.`;
  }
  if (!isLikelyUUID(anchor.id)) {
    return anchor.kind === "profile"
      ? `${KIND_ANCHOR_ID_WORDS}.`
      : `anchor.id must be the ${anchor.kind}'s id (a uuid).`;
  }
  if (surface === undefined) return null;
  if (!isSurfaceType(surface?.type)) {
    return `surface.type must be one of: ${ATTACHABLE_SURFACE_TYPES.join(", ")}.`;
  }
  if (!isLikelyUUID(surface.id)) {
    return `surface.id must be the ${surface.type}'s id (a uuid).`;
  }
  return null;
}

/**
 * The metadata an attachment keeps: `slot` one of the renderer slots, `label`
 * trimmed and bounded, `position` a whole number from 0. Returns the sentence
 * that names what is wrong instead.
 */
export function attachmentMetaProblem(input: {
  slot?: unknown;
  label?: unknown;
  position?: unknown;
}): string | null {
  if (
    input.slot !== undefined &&
    input.slot !== null &&
    !(RENDERER_SLOTS as readonly string[]).includes(input.slot as string)
  ) {
    return `slot must be one of: ${RENDERER_SLOTS.join(", ")}.`;
  }
  if (
    input.label !== undefined &&
    input.label !== null &&
    (typeof input.label !== "string" ||
      input.label.trim().length > ATTACHMENT_LABEL_MAX)
  ) {
    return `label is text of at most ${ATTACHMENT_LABEL_MAX} characters.`;
  }
  if (
    input.position !== undefined &&
    input.position !== null &&
    (!Number.isInteger(input.position) || (input.position as number) < 0)
  ) {
    return "position is a whole number from 0.";
  }
  return null;
}

/**
 * What a slot may hold, by anchor: a DOCUMENT's `detail` slot is its look,
 * which is a cell (Look picker slice 3; the one resolution draws nothing
 * else there). A view or a document attached to a document goes without a
 * slot. Returns the sentence that names what is wrong, or null.
 */
export function slotBodyProblem(
  anchor: SurfaceAnchor,
  slot: string | null | undefined,
  surfaceType: SurfaceRef["type"] | undefined
): string | null {
  if (
    anchor?.kind === "document" &&
    slot === "detail" &&
    surfaceType !== "cell_instance"
  ) {
    return "A document's detail slot holds its look, which is a cell (surface type cell_instance, body 'cell'). Attach a view or a document to it without a slot.";
  }
  return null;
}

// ── The anchor's space ─────────────────────────────────────────────────────

/**
 * The space an anchor lives in — where the attachment is stamped and where
 * governance judges it. Read AFTER the endpoint floor passed, so it never
 * names a row the caller cannot see. NULL for a pod-wide object.
 */
export async function anchorWorkspaceId(
  anchor: SurfaceAnchor
): Promise<string | null> {
  const one = async (q: Promise<Array<{ ws: string | null }>>) =>
    (await q)[0]?.ws ?? null;
  switch (anchor.kind) {
    case "workspace":
      return anchor.id;
    case "entity":
      return one(
        db
          .select({ ws: entities.workspaceId })
          .from(entities)
          .where(eq(entities.id, anchor.id))
          .limit(1)
      );
    case "project":
      return one(
        db
          .select({ ws: projects.workspaceId })
          .from(projects)
          .where(eq(projects.id, anchor.id))
          .limit(1)
      );
    case "track":
      return one(
        db
          .select({ ws: projects.workspaceId })
          .from(projectTracks)
          .innerJoin(projects, eq(projects.id, projectTracks.projectId))
          .where(eq(projectTracks.id, anchor.id))
          .limit(1)
      );
    case "playbook":
      return one(
        db
          .select({ ws: playbooks.workspaceId })
          .from(playbooks)
          .where(eq(playbooks.id, anchor.id))
          .limit(1)
      );
    case "session":
      return one(
        db
          .select({ ws: focusSessions.workspaceId })
          .from(focusSessions)
          .where(eq(focusSessions.id, anchor.id))
          .limit(1)
      );
    case "profile":
      return one(
        db
          .select({ ws: profiles.workspaceId })
          .from(profiles)
          .where(eq(profiles.id, anchor.id))
          .limit(1)
      );
    // A document's look (Look picker slice 3) is judged and stamped in the
    // document's own space.
    case "document":
      return one(
        db
          .select({ ws: documents.workspaceId })
          .from(documents)
          .where(and(eq(documents.id, anchor.id), isNull(documents.deletedAt)))
          .limit(1)
      );
  }
}

/**
 * Both ends must be objects the acting person can see (the links endpoint
 * floor, one canonical read rule per type). Returns the anchor's space, or the
 * refusal (an invisible and a missing id read the same).
 */
export async function validateSurfaceLink(
  anchor: SurfaceAnchor,
  surface: SurfaceRef,
  userId: string
): Promise<{ ok: true; workspaceId: string | null } | SurfaceRefusal> {
  const shape = surfaceShapeProblem(anchor, surface);
  if (shape) return refuse(400, shape);
  const refusal = await checkLinkEndpointsVisible(
    {
      fromType: anchor.kind,
      fromId: anchor.id,
      toType: surface.type,
      toId: surface.id,
    },
    userId,
    null
  );
  if (refusal) {
    // Which end was refused is not said apart (one refusal per type), so the
    // kind's words ride only on a refusal worded as the anchor's.
    const anchorEnd = refusal.error.startsWith(resolveObjectNoun(anchor.kind));
    return refuse(
      refusal.status,
      anchorEnd ? anchorRefusalWords(anchor, refusal.error) : refusal.error
    );
  }
  return { ok: true, workspaceId: await anchorWorkspaceId(anchor) };
}

// ── The link URL ──────────────────────────────────────────────────────────

/**
 * Where an attached surface opens: the object's page on that surface,
 * `/open/<kind>/<id>?surface=<surfaceId>`. A kind (profile) the typed route
 * does not serve opens the surface's own page.
 */
export function attachedSurfaceOpenUrl(
  anchor: SurfaceAnchor,
  surfaceId: string
): string {
  return isOpenableAnchorKind(anchor.kind)
    ? openLink(anchor.id, { kind: anchor.kind, surface: surfaceId })
    : openLink(surfaceId);
}

// ── The store write ────────────────────────────────────────────────────────

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The link door's writes on one transaction: their events, once it commits. */
async function emit(writes: LinkWrite[]): Promise<void> {
  await mergeLinkWrites(...writes).afterCommit();
}

const anchorEdges = (anchor: SurfaceAnchor) =>
  and(
    eq(links.fromType, anchor.kind),
    eq(links.fromId, anchor.id),
    eq(links.linkType, ATTACHES_LINK_TYPE)
  );

const edgeWhere = (anchor: SurfaceAnchor, surface: SurfaceRef) =>
  and(
    anchorEdges(anchor),
    eq(links.toType, surface.type),
    eq(links.toId, surface.id)
  );

/** An edge's position as a number; a value that is not one sorts last. */
const POSITION = drizzleSql<number>`case when ${links.metadata}->>'position' ~ '^[0-9]+$' then (${links.metadata}->>'position')::int end`;

/**
 * After the object's last attached surface: one past the highest position.
 * Read under a lock on the anchor, held until the caller's transaction ends,
 * so two attaches to one object never take the same position.
 */
async function nextPosition(
  tx: DbOrTx,
  anchor: SurfaceAnchor
): Promise<number> {
  await tx.execute(
    drizzleSql`select pg_advisory_xact_lock(hashtext(${`attaches|${anchor.kind}|${anchor.id}`}))`
  );
  const [row] = await tx
    .select({ n: drizzleSql<number>`coalesce(max(${POSITION}) + 1, 0)` })
    .from(links)
    .where(anchorEdges(anchor));
  return Number(row?.n ?? 0);
}

interface AttachmentWrite {
  anchor: SurfaceAnchor;
  surface: SurfaceRef;
  workspaceId: string | null;
  createdBy: string;
  meta: { slot?: string | null; label?: string | null; position?: number };
  attribution?: { agentUserId?: string | null; proposalId?: string | null };
}

/**
 * The edge write on `tx`, through THE link door: its event is owed there and
 * its after-commit returned, not run.
 */
async function writeAttachment(
  tx: DbOrTx,
  input: AttachmentWrite
): Promise<{ linkId: string; inserted: boolean; write: LinkWrite | null }> {
  const metadata: AttachmentMeta = {
    position: input.meta.position ?? (await nextPosition(tx, input.anchor)),
    ...(input.meta.slot ? { slot: input.meta.slot } : {}),
    ...(input.meta.label?.trim() ? { label: input.meta.label.trim() } : {}),
  };
  const write = await insertLinks(
    tx,
    [
      {
        workspaceId: input.workspaceId,
        fromType: input.anchor.kind,
        fromId: input.anchor.id,
        toType: input.surface.type,
        toId: input.surface.id,
        // The literal, not the constant: `links-type-ssot` finds producers by it.
        linkType: "attaches",
        metadata: { ...metadata },
        createdBy: input.createdBy,
      },
    ],
    { ...input.attribution, userId: input.createdBy }
  );
  const created = write.rows[0];
  if (created) {
    return { linkId: created.id, inserted: true, write };
  }
  const [existing] = await tx
    .select({ id: links.id })
    .from(links)
    .where(edgeWhere(input.anchor, input.surface))
    .limit(1);
  return { linkId: existing!.id, inserted: false, write: null };
}

/**
 * THE store write of an attachment. Callers have ALREADY floored both ends and
 * passed the gate (this does no authorization). Idempotent on the unique
 * edge: an existing attachment is reported, never duplicated, its metadata
 * left as it is.
 */
export async function insertAttachment(
  input: AttachmentWrite
): Promise<{ linkId: string; inserted: boolean }> {
  const written = await db.transaction((tx) => writeAttachment(tx, input));
  await emit(written.write ? [written.write] : []);
  return { linkId: written.linkId, inserted: written.inserted };
}

/**
 * Take one edge off, on `tx`. An entity's bento is also mirrored in
 * `entities.system_data.bentoViewId` (the renderer ladder of hosts that do not
 * read attachments yet): the mirror naming this view goes with it, so a
 * detached bento is drawn and listed nowhere.
 */
async function removeAttachment(
  tx: DbOrTx,
  input: {
    anchor: SurfaceAnchor;
    surface: SurfaceRef;
    userId: string;
    attribution?: { agentUserId?: string | null; proposalId?: string | null };
  }
): Promise<{ removed: number; write: LinkWrite }> {
  // Still a delete that says "this stopped showing here" (reason
  // `expresses_change`): L7c turns a detach into a release.
  const write = await deleteLinks(
    tx,
    { where: edgeWhere(input.anchor, input.surface)! },
    {
      actor: { ...input.attribution, userId: input.userId },
      reason: "expresses_change",
    }
  );
  if (input.anchor.kind === "entity" && input.surface.type === "view") {
    await tx
      .update(entities)
      .set({
        systemData: drizzleSql`(coalesce(${entities.systemData}, '{}'::jsonb) - 'bentoViewId') || case when ${entities.systemData}->>'viewMode' = 'bento' then '{"viewMode":"document"}'::jsonb else '{}'::jsonb end`,
      })
      .where(
        and(
          eq(entities.id, input.anchor.id),
          drizzleSql`${entities.systemData}->>'bentoViewId' = ${input.surface.id}`
        )
      );
  }
  return { removed: write.rows.length, write };
}

async function deleteAttachment(
  input: Parameters<typeof removeAttachment>[1]
): Promise<number> {
  const out = await db.transaction((tx) => removeAttachment(tx, input));
  await emit([out.write]);
  return out.removed;
}

// ── The governed doors ────────────────────────────────────────────────────

/** The words a proposal is titled with: `Attach view "Investor radar"`. */
async function surfaceTitle(surface: SurfaceRef): Promise<string | null> {
  const pick = async (q: Promise<Array<{ t: string | null }>>) =>
    (await q)[0]?.t ?? null;
  switch (surface.type) {
    case "view":
      return pick(
        db
          .select({ t: views.name })
          .from(views)
          .where(eq(views.id, surface.id))
          .limit(1)
      );
    case "document":
      return pick(
        db
          .select({ t: documents.title })
          .from(documents)
          .where(eq(documents.id, surface.id))
          .limit(1)
      );
    case "cell_instance":
      return pick(
        db
          .select({
            t: drizzleSql<string>`coalesce(${cellInstances.name}, ${cellInstances.cellType})`,
          })
          .from(cellInstances)
          .where(eq(cellInstances.id, surface.id))
          .limit(1)
      );
  }
}

type Gate =
  | { go: true; receiptId?: string }
  | { go: false; result: SurfaceDenied | AttachSurfaceResult };

async function gate(
  actor: SurfaceActor,
  action: "attach" | "detach",
  workspaceId: string | null,
  data: Record<string, unknown>
): Promise<Gate> {
  const perm = await checkPermissionOrPropose({
    userId: actor.userId,
    agentUserId: actor.agentUserId ?? undefined,
    workspaceId,
    subjectType: "surface",
    action,
    ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
    ...(actor.reasoning?.trim() ? { reasoning: actor.reasoning.trim() } : {}),
    data,
  });
  if ("denied" in perm && perm.denied) {
    return { go: false, result: { status: "denied", reason: perm.reason } };
  }
  if ("proposalId" in perm) {
    return {
      go: false,
      result: {
        status: "proposed",
        proposalId: perm.proposalId,
        ...(perm.reviewPath ? { reviewPath: perm.reviewPath } : {}),
        ...(perm.reviewUrl ? { reviewUrl: perm.reviewUrl } : {}),
      },
    };
  }
  return {
    go: true,
    receiptId: "granted" in perm ? perm.autoApprovedProposalId : undefined,
  };
}

/**
 * Whether an attachment goes in a slot that holds ONE look, so a write there
 * always replaces the one it had (`replaceSlot`):
 *   - the HOME of a space, a project or a goal, its `detail` slot (lane H3,
 *     design "Home: one door"): a scope never carries two concurrent Homes;
 *   - a DOCUMENT's look, its `detail` slot (Look picker slice 3): a document
 *     is drawn by one look at a time.
 */
export function isOneLookSlot(
  anchor: SurfaceAnchor,
  slot: string | null | undefined
): boolean {
  return (hasHome(anchor) || anchor.kind === "document") && slot === "detail";
}

/** What has a Home in its `detail` slot: a space, a project, a goal. */
export function hasHome(anchor: SurfaceAnchor): boolean {
  return (
    anchor.kind === "workspace" ||
    anchor.kind === "project" ||
    anchor.kind === "track"
  );
}

/**
 * Why this document cannot be a Home, or null: only an HTML page or a
 * markdown document is (`HOME_DOCUMENT_TYPES`, founder, 29 Dec 2026). An id
 * with no row answers null: the floor (`validateSurfaceLink`) refuses it in
 * its own words.
 */
export async function homeDocumentProblem(
  documentId: string
): Promise<string | null> {
  const [doc] = await db
    .select({ type: documents.type })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  return doc ? homeDocumentTypeProblem(doc.type) : null;
}

/**
 * Who may set, replace or clear the Home of a project, or of a goal in it,
 * when the project has NO SPACE: whoever may edit the project (its owner, the
 * write floor of `assertMayBindProjectRenderer` and of the goals doors). The
 * gate judges a ROLE in a space, so with none it let through anyone who could
 * see the project (review of backend#2477). A project WITH a space is the
 * gate's: an editor writes, a viewer's choice waits for the owner. Asked
 * before the gate, so an agent of someone without the right files nothing,
 * and again on approval. Null = go on.
 */
export async function homeWriteRefusal(
  anchor: SurfaceAnchor,
  slot: string | null | undefined,
  userId: string
): Promise<SurfaceRefusal | null> {
  if (slot !== "detail") return null;
  const columns = {
    workspaceId: projects.workspaceId,
    ownerId: projects.userId,
  };
  const [project] =
    anchor.kind === "project"
      ? await db
          .select(columns)
          .from(projects)
          .where(eq(projects.id, anchor.id))
          .limit(1)
      : anchor.kind === "track"
        ? await db
            .select(columns)
            .from(projectTracks)
            .innerJoin(projects, eq(projects.id, projectTracks.projectId))
            .where(eq(projectTracks.id, anchor.id))
            .limit(1)
        : [];
  if (!project || project.workspaceId) return null;
  try {
    await assertWorkspaceWrite(db, userId, project);
    return null;
  } catch (err) {
    if (!(err instanceof TRPCError) || err.code !== "FORBIDDEN") throw err;
    return refuse(
      403,
      `Only someone who can edit the project can change the Home of this ${anchor.kind === "track" ? "goal" : "project"}.`
    );
  }
}

/** The slot an attachment is in now, or null (no slot, or no attachment). */
async function slotOf(
  anchor: SurfaceAnchor,
  surface: SurfaceRef
): Promise<string | null> {
  const [edge] = await db
    .select({
      slot: drizzleSql<string | null>`${links.metadata}->>'slot'`,
    })
    .from(links)
    .where(and(edgeWhere(anchor, surface), liveLinkWhere()))
    .limit(1);
  return edge?.slot ?? null;
}

/** What the gate and the approval read: the edge and its metadata. */
function attachData(
  title: string,
  name: string | null,
  anchor: SurfaceAnchor,
  surface: SurfaceRef,
  meta: { slot?: string | null; label?: string | null; position?: number }
): Record<string, unknown> {
  return {
    title,
    // The surface's own name: what the proposal is titled by (`title` is the
    // door's sentence, never a name: `resolveProposalTargetName`).
    ...(name ? { name } : {}),
    anchor,
    surface,
    ...(meta.slot ? { slot: meta.slot } : {}),
    ...(meta.label?.trim() ? { label: meta.label.trim() } : {}),
    ...(meta.position !== undefined ? { position: meta.position } : {}),
  };
}

/**
 * THE governed attach: floor → `checkPermissionOrPropose` (`surface/attach`,
 * in the anchor's space) → write → undo receipt.
 */
export async function attachSurface(
  actor: SurfaceActor,
  input: {
    anchor: SurfaceAnchor;
    surface: SurfaceRef;
    slot?: string | null;
    label?: string | null;
    position?: number;
  }
): Promise<AttachOutcome> {
  const metaProblem =
    attachmentMetaProblem(input) ??
    slotBodyProblem(input.anchor, input.slot, input.surface?.type);
  if (metaProblem) return refuse(400, metaProblem);
  const valid = await validateSurfaceLink(
    input.anchor,
    input.surface,
    actor.userId
  );
  if (!("ok" in valid)) return valid;
  if (
    hasHome(input.anchor) &&
    input.slot === "detail" &&
    input.surface.type === "document"
  ) {
    const notAHome = await homeDocumentProblem(input.surface.id);
    if (notAHome) return refuse(400, notAHome);
  }
  const homeRefusal = await homeWriteRefusal(
    input.anchor,
    input.slot,
    actor.userId
  );
  if (homeRefusal) return homeRefusal;
  const replaced = await hiddenHomeWarning(
    input.anchor,
    input.slot,
    actor.userId
  );
  const name = await surfaceTitle(input.surface);
  const title = buildObjectActionTitle({
    action: "attach",
    objectKind: input.surface.type,
    objectName: name,
  });
  const g = await gate(
    actor,
    "attach",
    valid.workspaceId,
    attachData(title, name, input.anchor, input.surface, input)
  );
  if (!g.go) {
    return g.result.status === "proposed"
      ? { ...g.result, ...replaced }
      : g.result;
  }
  const written = isOneLookSlot(input.anchor, input.slot)
    ? await replaceSlot({
        anchor: input.anchor,
        slot: "detail",
        surface: input.surface,
        workspaceId: valid.workspaceId,
        userId: actor.userId,
        label: input.label ?? null,
        attribution: {
          agentUserId: actor.agentUserId,
          proposalId: g.receiptId,
        },
      }).then((r) => ({
        // Honest: a new edge, or an existing one that moved into the slot,
        // changed the look; an edge already there changed nothing.
        inserted: r.inserted || r.moved,
        linkId: r.linkId!,
      }))
    : await insertAttachment({
        anchor: input.anchor,
        surface: input.surface,
        workspaceId: valid.workspaceId,
        createdBy: actor.userId,
        meta: input,
        attribution: {
          agentUserId: actor.agentUserId,
          proposalId: g.receiptId,
        },
      });
  if (written.inserted) {
    await stampAutoApprovedCreate({
      receiptId: g.receiptId,
      record: { linkIds: [written.linkId] },
      door: actor.door,
    });
  }
  return {
    status: written.inserted ? "attached" : "exists",
    linkId: written.linkId,
    openUrl: attachedSurfaceOpenUrl(input.anchor, input.surface.id),
    ...replaced,
  };
}

/** THE governed detach (`surface/detach`). Reports absence honestly. */
export async function detachSurface(
  actor: SurfaceActor,
  input: { anchor: SurfaceAnchor; surface: SurfaceRef }
): Promise<DetachOutcome> {
  const valid = await validateSurfaceLink(
    input.anchor,
    input.surface,
    actor.userId
  );
  if (!("ok" in valid)) return valid;
  const [existing] = await db
    .select({ id: links.id })
    .from(links)
    .where(edgeWhere(input.anchor, input.surface))
    .limit(1);
  // Nothing to take off: no proposal for a no-op.
  if (!existing) return { status: "absent" };
  const homeRefusal = await homeWriteRefusal(
    input.anchor,
    await slotOf(input.anchor, input.surface),
    actor.userId
  );
  if (homeRefusal) return homeRefusal;
  const name = await surfaceTitle(input.surface);
  const title = buildObjectActionTitle({
    action: "detach",
    objectKind: input.surface.type,
    objectName: name,
  });
  const g = await gate(
    actor,
    "detach",
    valid.workspaceId,
    attachData(title, name, input.anchor, input.surface, {})
  );
  if (!g.go) return g.result as SurfaceDenied | DetachSurfaceResult;
  const removed = await deleteAttachment({
    anchor: input.anchor,
    surface: input.surface,
    userId: actor.userId,
    attribution: { agentUserId: actor.agentUserId, proposalId: g.receiptId },
  });
  return { status: removed > 0 ? "detached" : "absent" };
}

/**
 * Apply an APPROVED `surface/attach` | `surface/detach` proposal, floored on
 * the proposal's OWNER (`proposals.subjectUserId` — never the approver, never
 * the payload) against TODAY's rows: what it names may be gone or hidden since
 * it was filed. Nothing is written on a refusal.
 */
export async function applyApprovedSurfaceLink(input: {
  action: "attach" | "detach";
  data: Record<string, unknown>;
  ownerUserId: string | null | undefined;
  proposalId: string;
}): Promise<{ ok: true; rows: number } | { ok: false; why: string }> {
  const anchor = input.data.anchor as SurfaceAnchor | undefined;
  const surface = input.data.surface as SurfaceRef | undefined;
  if (!anchor || !surface || surfaceShapeProblem(anchor, surface)) {
    return {
      ok: false,
      why: "the proposal does not name an object and a surface.",
    };
  }
  if (!input.ownerUserId) {
    return {
      ok: false,
      why: "the proposal records no owner (subject_user_id), so whose objects these are cannot be established.",
    };
  }
  const valid = await validateSurfaceLink(anchor, surface, input.ownerUserId);
  if (!("ok" in valid)) {
    return {
      ok: false,
      why: `${valid.error}. Both the object and the surface must still exist and be visible to the proposal's owner.`,
    };
  }
  // The right may be gone since it was filed: asked again, of the owner.
  const homeRefusal = await homeWriteRefusal(
    anchor,
    input.action === "detach"
      ? await slotOf(anchor, surface)
      : (input.data.slot as string | undefined),
    input.ownerUserId
  );
  if (homeRefusal) return { ok: false, why: homeRefusal.error };
  const attribution = { proposalId: input.proposalId };
  if (input.action === "detach") {
    const rows = await deleteAttachment({
      anchor,
      surface,
      userId: input.ownerUserId,
      attribution,
    });
    return { ok: true, rows };
  }
  const meta = {
    slot: typeof input.data.slot === "string" ? input.data.slot : undefined,
    label: typeof input.data.label === "string" ? input.data.label : undefined,
    position:
      typeof input.data.position === "number" ? input.data.position : undefined,
  };
  const problem =
    attachmentMetaProblem(meta) ??
    slotBodyProblem(anchor, meta.slot, surface.type);
  if (problem) return { ok: false, why: problem };
  if (isOneLookSlot(anchor, meta.slot)) {
    await replaceSlot({
      anchor,
      slot: "detail",
      surface,
      workspaceId: valid.workspaceId,
      userId: input.ownerUserId,
      label: meta.label ?? null,
      attribution,
    });
    return { ok: true, rows: 1 };
  }
  const written = await insertAttachment({
    anchor,
    surface,
    workspaceId: valid.workspaceId,
    createdBy: input.ownerUserId,
    meta,
    attribution,
  });
  return { ok: true, rows: written.inserted ? 1 : 0 };
}

// ── The reader ─────────────────────────────────────────────────────────────

/** The most rows one store answers for one object (the find door's bound). */
export const SURFACE_SOURCE_LIMIT = 200;

/**
 * The surfaces attached to ONE object, in their order, each read under the
 * READER's floor for its own table (a view, a document, a cell instance):
 * one the reader cannot see is left out. The anchor itself was floored by the
 * caller (`surfacesForObject` loads it first).
 */
export async function readAttachedSurfaces(
  access: AccessContext,
  anchor: SurfaceAnchor,
  limit: number = SURFACE_SOURCE_LIMIT,
  onTruncated?: (limit: number) => void
): Promise<SurfaceRow[]> {
  const edges = await db
    .select({
      toType: links.toType,
      toId: links.toId,
      metadata: links.metadata,
    })
    .from(links)
    .where(anchorEdges(anchor))
    .orderBy(drizzleSql`${POSITION} nulls last`, links.createdAt)
    .limit(limit + 1);
  if (edges.length > limit) {
    edges.length = limit;
    onTruncated?.(limit);
  }
  if (edges.length === 0) return [];
  const idsOf = (type: SurfaceRef["type"]) =>
    edges.filter((e) => e.toType === type).map((e) => e.toId);
  const scoped = scopedDb(access);
  const [viewRows, docRows, cellRows] = await Promise.all([
    idsOf("view").length
      ? scoped.findMany<{ id: string; name: string; type: string }>(views, {
          where: inArray(views.id, idsOf("view")),
          columns: { id: true, name: true, type: true },
        })
      : Promise.resolve([]),
    idsOf("document").length
      ? scoped.findMany<{
          id: string;
          title: string;
          type: string;
          storageUrl: string | null;
          metadata: unknown;
        }>(documents, {
          where: inArray(documents.id, idsOf("document")),
          columns: {
            id: true,
            title: true,
            type: true,
            storageUrl: true,
            metadata: true,
          },
        })
      : Promise.resolve([]),
    idsOf("cell_instance").length
      ? scoped.findMany<{ id: string; name: string | null; cellType: string }>(
          cellInstances,
          {
            where: inArray(cellInstances.id, idsOf("cell_instance")),
            columns: { id: true, name: true, cellType: true },
          }
        )
      : Promise.resolve([]),
  ]);
  const viewById = new Map(viewRows.map((v) => [v.id, v]));
  const docById = new Map(docRows.map((d) => [d.id, d]));
  const cellById = new Map(cellRows.map((c) => [c.id, c]));

  const out: SurfaceRow[] = [];
  for (const e of edges) {
    const meta = (e.metadata ?? {}) as Partial<AttachmentMeta>;
    const label =
      typeof meta.label === "string" && meta.label ? meta.label : null;
    const base = {
      id: e.toId,
      relation: "attached" as const,
      anchor,
      ...(typeof meta.slot === "string" && meta.slot
        ? { slot: meta.slot }
        : {}),
      openUrl: attachedSurfaceOpenUrl(anchor, e.toId),
      source: "attaches",
    };
    if (e.toType === "view") {
      const v = viewById.get(e.toId);
      if (!v) continue;
      const body =
        v.type === "bento"
          ? "bento"
          : v.type === "whiteboard"
            ? "whiteboard"
            : "view";
      out.push({
        ...base,
        body,
        title: label ?? v.name,
        ...(body === "view" ? { viewType: v.type } : {}),
        readOnly: false,
      });
    } else if (e.toType === "document") {
      const d = docById.get(e.toId);
      if (!d) continue;
      // A LINK DOCUMENT (a Home that is a website or an app, `home-link.ts`)
      // is an `app` row carrying where it points.
      const link = linkFieldsOfDocument(d);
      if (link) {
        out.push({
          ...base,
          body: "app",
          title: label ?? d.title,
          ...link,
          readOnly: true,
        });
        continue;
      }
      const html = d.type === "html";
      out.push({
        ...base,
        body: html ? "html" : "document",
        title: label ?? d.title,
        // An HTML artifact reads pod data through the bridge and never writes.
        readOnly: html,
      });
    } else if (e.toType === "cell_instance") {
      const c = cellById.get(e.toId);
      if (!c) continue;
      out.push({
        ...base,
        body: "cell",
        title: label ?? (c.name || c.cellType),
        cellKey: c.cellType,
        readOnly: false,
      });
    } else {
      logger.warn(
        { toType: e.toType, toId: e.toId },
        "attaches edge to an endpoint type no surface reader knows"
      );
    }
  }
  return out;
}

// ── An object's own look (the aliased per-object renderer doors) ──────────

/** The surface a row of the reader names, as the links graph stores it. */
function surfaceOfRow(row: SurfaceRow): SurfaceRef {
  if (row.body === "cell") return { type: "cell_instance", id: row.id };
  // An attached `app` row is a link document (`home-link.ts`).
  if (row.body === "document" || row.body === "html" || row.body === "app") {
    return { type: "document", id: row.id };
  }
  return { type: "view", id: row.id };
}

/** One attached row as a look; a cell carries its instance's props. */
async function lookOfRow(
  row: SurfaceRow | undefined
): Promise<AttachedLook | null> {
  if (!row) return null;
  const surface = surfaceOfRow(row);
  // A link document (`app` row) is drawn by the hosts as the document it is.
  if (row.body !== "cell") {
    return {
      surface,
      body: row.body === "app" ? "document" : row.body,
      title: row.title,
    };
  }
  // The reader already floored this instance for the reader.
  const [instance] = await db
    .select({ config: cellInstances.config })
    .from(cellInstances)
    .where(eq(cellInstances.id, row.id))
    .limit(1);
  return {
    surface,
    body: "cell",
    ...(row.cellKey ? { cellKey: row.cellKey } : {}),
    props: instance?.config ?? {},
  };
}

/** The kind's declared presentation, read off its profile; null when none. */
async function kindPresentation(
  profileId: string | null
): Promise<ProfilePresentation | null> {
  if (!profileId) return null;
  const [row] = await db
    .select({ uiHints: profiles.uiHints })
    .from(profiles)
    .where(eq(profiles.id, profileId))
    .limit(1);
  return presentationFromUiHints(row?.uiHints);
}

/**
 * Which attached row is the entity's detail look: the one in its `detail`
 * slot; else, when its KIND leads its page with an attached page
 * (`presentation.detail: attached-page`, a design's pages), its first
 * attached HTML page (the rows come in position order). The kind is read
 * only when such a page is attached.
 */
export async function detailLookRow(
  rows: readonly SurfaceRow[],
  presentation: () => Promise<ProfilePresentation | null>
): Promise<SurfaceRow | undefined> {
  const slotted = rows.find((r) => r.slot === "detail");
  if (slotted) return slotted;
  const page = rows.find(
    (r) => r.relation === "attached" && r.body === "html" && !r.slot
  );
  if (!page) return undefined;
  return (await presentation())?.detail === "attached-page" ? page : undefined;
}

/**
 * ONE entity's own look per slot: the first surface attached to it in its
 * `detail` and `card` slots, read by `readAttachedSurfaces` under the
 * READER's floors; with nothing in its `detail` slot, its first attached
 * HTML page when its kind leads its page with one (`detailLookRow`). What `profiles.getEffectiveRenderers` answers as
 * `attached` when the caller names the object, and what the one resolution
 * (`resolveObjectRenderer`) reads ahead of the kind's binding (decision D2:
 * the per-object look is the attached surface).
 *
 * An entity with no space could not have its legacy `systemData.renderer`
 * folded into an attachment (a cell lives in a space; conversion
 * `p3.surfaces.entity-renderer` counts and leaves it): that mirror is
 * answered here as its detail look, with no surface, so the resolution still
 * reads it in one place.
 *
 * Null when the entity is not one the reader can see, or the id is not an
 * entity's: the answer then carries no looks.
 */
export async function readEntityLooks(
  access: AccessContext,
  entityId: string
): Promise<AttachedLooks | null> {
  if (!isLikelyUUID(entityId)) return null;
  const entity = await scopedDb(access).findFirst<{
    id: string;
    workspaceId: string | null;
    systemData: unknown;
    profileId: string | null;
  }>(entities, {
    where: eq(entities.id, entityId),
    columns: {
      id: true,
      workspaceId: true,
      systemData: true,
      profileId: true,
    },
  });
  if (!entity) return null;
  const rows = await readAttachedSurfaces(access, {
    kind: "entity",
    id: entityId,
  });
  const detailRow = await detailLookRow(rows, () =>
    kindPresentation(entity.profileId)
  );
  const [detail, card] = await Promise.all([
    lookOfRow(detailRow),
    lookOfRow(rows.find((r) => r.slot === "card")),
  ]);
  const legacy = entity.workspaceId
    ? null
    : resolveEntityRendererOverride({ systemData: entity.systemData });
  return {
    "entity-detail":
      detail ??
      (legacy
        ? {
            surface: null,
            body: "cell",
            cellKey: legacy.cellKey,
            props: legacy.props,
            ...(legacy.title ? { title: legacy.title } : {}),
          }
        : null),
    "entity-card": card,
  };
}

/**
 * ONE non-entity anchor's own look (a playbook, a workspace's, a project's or
 * a goal's Home, a document's look): the first surface attached to it in its `detail` slot, read under
 * the READER's floors. What `profiles.getEffectiveRenderers` answers as
 * `attached` when the caller names a playbook, a workspace, a project or a
 * document, and what the one resolution reads first for an engine object, a
 * home or a document (`resolveObjectRenderer`). An anchor has no card slot.
 *
 * Null when the anchor is not one the reader can see (the links endpoint
 * floor, the same one an attachment write passes): the answer then carries
 * no looks.
 */
export async function readAnchorLooks(
  access: AccessContext,
  anchor: SurfaceAnchor
): Promise<AttachedLooks | null> {
  if (!isLikelyUUID(anchor.id) || !access.userId) return null;
  const refusal = await checkLinkEndpointVisible(
    anchor.kind,
    anchor.id,
    access.userId,
    null
  );
  if (refusal) return null;
  const rows = await readAttachedSurfaces(access, anchor);
  const detail = rows.find((r) => r.slot === "detail");
  return {
    "entity-detail":
      !detail && (await homeStanding(access, anchor)) === "hidden"
        ? HIDDEN_LOOK
        : await lookOfRow(detail),
    "entity-card": null,
  };
}

/**
 * The Home of a space, project or goal, as this reader stands to it:
 *   null      there is none (or its surface was deleted, or is in the trash)
 *   open      they can open it
 *   hidden    it is set and they cannot
 * `readAttachedSurfaces` leaves a surface they cannot see out, so without
 * this a Home nobody told them about read as "no Home" and was replaced
 * unseen (review of backend#2477). Judged on their whole floor, never the
 * space a caller narrows to: a Home they can open in another space is `open`.
 * Only the fact is answered, never which surface.
 */
export async function homeStanding(
  access: AccessContext,
  anchor: SurfaceAnchor
): Promise<"open" | "hidden" | null> {
  if (!hasHome(anchor)) return null;
  const [home] = await db
    .select({ type: links.toType, id: links.toId })
    .from(links)
    .where(
      and(
        anchorEdges(anchor),
        drizzleSql`${links.metadata}->>'slot' = 'detail'`,
        liveLinkWhere()
      )
    )
    .limit(1);
  if (!home) return null;
  // THE floor of each table (`readAttachedSurfaces`), then the table itself.
  const scoped = scopedDb(access.withLens(undefined));
  // One shape for the three: only `id` is read.
  const table = (
    {
      view: views,
      document: documents,
      cell_instance: cellInstances,
    } as unknown as Record<string, typeof views | undefined>
  )[home.type];
  if (!table) return null;
  const seen = await scoped.findFirst<{ id: string }>(table, {
    where: eq(table.id, home.id),
    columns: { id: true },
  });
  if (seen) return "open";
  const [exists] = await db
    .select({ id: table.id })
    .from(table)
    .where(
      home.type === "document"
        ? and(eq(documents.id, home.id), isNull(documents.deletedAt))
        : eq(table.id, home.id)
    )
    .limit(1);
  return exists ? "hidden" : null;
}

/** What a caller is told before a Home nobody showed them is replaced. */
export const HIDDEN_HOME_WARNING =
  "It already has a Home that you cannot open. This changes it for everyone: tell the person.";

/**
 * `{warnings}` for the reply of a write that puts a Home where one is set
 * that `userId` cannot open, or `{}`. Read BEFORE the write.
 */
export async function hiddenHomeWarning(
  anchor: SurfaceAnchor,
  slot: string | null | undefined,
  userId: string
): Promise<{ warnings?: string[] }> {
  if (slot !== "detail") return {};
  const standing = await homeStanding(
    AccessContext.operator({ userId }),
    anchor
  );
  return standing === "hidden" ? { warnings: [HIDDEN_HOME_WARNING] } : {};
}

/**
 * Why `userId` cannot CLEAR this Home: they cannot open it, so the door that
 * takes a surface off would answer "View not found" and tell them its kind.
 */
export async function hiddenHomeClearRefusal(
  anchor: SurfaceAnchor,
  slot: string,
  userId: string
): Promise<SurfaceRefusal | null> {
  const hidden = await hiddenHomeWarning(anchor, slot, userId);
  return hidden.warnings
    ? refuse(
        403,
        "It has a Home that you cannot open, so you cannot take it off. Set another one to replace it for everyone, or ask whoever set it."
      )
    : null;
}

/** The surfaces an object carries in `slot` (a slot holds one look). */
export async function attachmentsInSlot(
  anchor: SurfaceAnchor,
  slot: string
): Promise<SurfaceRef[]> {
  const rows = await db
    .select({ toType: links.toType, toId: links.toId })
    .from(links)
    .where(
      and(anchorEdges(anchor), drizzleSql`${links.metadata}->>'slot' = ${slot}`)
    );
  return rows.map((r) => ({
    type: r.toType as SurfaceRef["type"],
    id: r.toId,
  }));
}

/** The advisory lock key of an object's slot writes (`replaceSlot`). */
export function replaceSlotLockKey(anchor: SurfaceAnchor): string {
  return `surfaces:slot:${anchor.kind}:${anchor.id}`;
}

/**
 * Put `surface` in the object's `slot`, in ONE transaction: its edge is
 * written first, then every other attachment in that slot (of `toType`, when
 * named) is taken off, and a replaced cell instance nothing else attaches or
 * relates to is deleted (it was only this object's look). A failure leaves the
 * object with its earlier look. With no `surface`, the slot is cleared. The
 * store write only: callers floored the object and passed a gate.
 *
 * One write per object at a time (`replaceSlotLockKey`): the slot is read
 * under READ COMMITTED, so two concurrent writes would each miss the other's
 * new edge and leave the object with two looks in one slot (two Homes). The
 * transaction-scoped advisory lock makes the second wait for the first's
 * commit, then read its edge and take it off.
 */
export async function replaceSlot(input: {
  anchor: SurfaceAnchor;
  slot: string;
  surface: SurfaceRef | null;
  /** Before the edge is written, on the same transaction (the new body). */
  makeSurface?: (tx: DbOrTx) => Promise<void>;
  workspaceId: string | null;
  userId: string;
  label?: string | null;
  toType?: SurfaceRef["type"];
  attribution?: { agentUserId?: string | null; proposalId?: string | null };
  /**
   * The caller's own write on the same transaction, after the slot's: a door
   * that OWES its fact with the change (`setPrimarySurface` owes
   * `workspace.update`). A throw rolls the whole slot change back.
   */
  alsoInTx?: (tx: DbOrTx) => Promise<void>;
}): Promise<{
  linkId: string | null;
  removed: number;
  /** A new edge was written. */
  inserted: boolean;
  /** The surface was already attached in ANOTHER slot: its edge moved here. */
  moved: boolean;
}> {
  const attribution = input.attribution ?? {};
  const out = await db.transaction(async (tx) => {
    await tx.execute(
      drizzleSql`select pg_advisory_xact_lock(hashtext(${replaceSlotLockKey(input.anchor)}))`
    );
    const writes: LinkWrite[] = [];
    let linkId: string | null = null;
    let inserted = false;
    let moved = false;
    if (input.surface) {
      await input.makeSurface?.(tx);
      const written = await writeAttachment(tx, {
        anchor: input.anchor,
        surface: input.surface,
        workspaceId: input.workspaceId,
        createdBy: input.userId,
        meta: { slot: input.slot, label: input.label },
        attribution,
      });
      if (written.write) writes.push(written.write);
      linkId = written.linkId;
      inserted = written.inserted;
      if (!written.inserted) {
        // The surface already hangs on this object (one edge per pair):
        // a board pinned there, say. It must BECOME the slot's look, or the
        // slot is emptied below while the door reports success. Its edge
        // moves into the slot; nothing is duplicated.
        const moveRows = await tx
          .update(links)
          .set({
            metadata: drizzleSql`(${links.metadata} - 'slot') || jsonb_build_object('slot', ${input.slot}::text)`,
          })
          .where(
            and(
              eq(links.id, written.linkId),
              drizzleSql`coalesce(${links.metadata}->>'slot', '') <> ${input.slot}`
            )
          )
          .returning({ id: links.id });
        moved = moveRows.length > 0;
        // The look named again: its label follows (a website Home set again
        // with a new title keeps its one edge and shows the new title).
        const label = input.label?.trim();
        if (label) {
          await tx
            .update(links)
            .set({
              metadata: drizzleSql`${links.metadata} || jsonb_build_object('label', ${label}::text)`,
            })
            .where(
              and(
                eq(links.id, written.linkId),
                drizzleSql`coalesce(${links.metadata}->>'label', '') <> ${label}`
              )
            );
        }
      }
    }
    const previous = (
      await tx
        .select({ toType: links.toType, toId: links.toId })
        .from(links)
        .where(
          and(
            anchorEdges(input.anchor),
            drizzleSql`${links.metadata}->>'slot' = ${input.slot}`,
            ...(input.toType ? [eq(links.toType, input.toType)] : [])
          )
        )
    ).filter(
      (p) =>
        !input.surface ||
        p.toType !== input.surface.type ||
        p.toId !== input.surface.id
    );
    let removed = 0;
    for (const p of previous) {
      const r = await removeAttachment(tx, {
        anchor: input.anchor,
        surface: { type: p.toType as SurfaceRef["type"], id: p.toId },
        userId: input.userId,
        attribution,
      });
      removed += r.removed;
      writes.push(r.write);
    }
    const replacedCells = previous
      .filter((p) => p.toType === "cell_instance")
      .map((p) => p.toId);
    if (replacedCells.length > 0) {
      await tx.execute(drizzleSql`
        delete from cell_instances c
        where c.id in (${drizzleSql.join(
          // The value is cast, not the key, so the delete probes the
          // primary key (read-patterns: key-cast-to-text).
          replacedCells.map((id) => uuidFromTextSql(drizzleSql`${id}`)),
          drizzleSql`, `
        )})
          and not exists (select 1 from links l
            where l.to_type = 'cell_instance' and l.to_id = c.id::text)
          and not exists (select 1 from relations r
            where (r.source_cell_id = c.id or r.target_cell_id = c.id)
              and r.state = 'active' and r.replaced_by_link_id is null)`);
    }
    await input.alsoInTx?.(tx);
    return { linkId, removed, writes, inserted, moved };
  });
  await emit(out.writes);
  return {
    linkId: out.linkId,
    removed: out.removed,
    inserted: out.inserted,
    moved: out.moved,
  };
}

/**
 * Make `cellKey` THE look of one object's `detail` slot: a new instance of
 * that cell is made in `workspaceId` and attached in slot `detail`, replacing
 * the object's earlier cell look (`replaceSlot`, one transaction). A null
 * `cellKey` clears the slot.
 *
 * The write half of the doors that used to store a per-object look elsewhere
 * (`entities.setEntityRenderer` → `entities.system_data.renderer`; the
 * per-object targets of `synap_promote_cell_to_renderer`). Callers have
 * floored the object and passed their own gate: this does no authorization.
 * A Home (`setScopeHome`) and a playbook's page given by a template
 * (`playbooks/playbook-page.ts`) are this same write; a Home takes the
 * `wholeSlot`, whatever kind of look it held.
 * A cell lives in a space: with no `workspaceId` nothing is attached and the
 * answer says so (`attached: false`).
 */
export async function replaceDetailCellLook(input: {
  anchor: SurfaceAnchor;
  cellKey: string | null;
  props?: Record<string, unknown> | null;
  workspaceId: string | null;
  ownerUserId: string;
  agentUserId?: string | null;
  proposalId?: string | null;
  /** Replace every look of the slot (a view, a document), not only a cell. */
  wholeSlot?: true;
  /** The caller's own write on the same transaction (`replaceSlot`). */
  alsoInTx?: (tx: DbOrTx) => Promise<void>;
}): Promise<{ attached: boolean; surface?: SurfaceRef; removed: number }> {
  const { cellKey, workspaceId } = input;
  const surface: SurfaceRef | null =
    cellKey && workspaceId ? { type: "cell_instance", id: randomUUID() } : null;
  const { removed } = await replaceSlot({
    anchor: input.anchor,
    slot: "detail",
    surface,
    ...(input.wholeSlot ? {} : { toType: "cell_instance" as const }),
    makeSurface: async (tx) => {
      await tx.insert(cellInstances).values({
        id: surface!.id,
        workspaceId: workspaceId!,
        userId: input.ownerUserId,
        cellType: cellKey!,
        config: input.props ?? {},
        createdByKind: input.agentUserId ? "agent" : "user",
        trustLevel: input.agentUserId ? "generated" : "trusted",
      });
    },
    workspaceId,
    userId: input.ownerUserId,
    attribution: {
      agentUserId: input.agentUserId ?? null,
      proposalId: input.proposalId ?? null,
    },
    alsoInTx: input.alsoInTx,
  });
  return surface
    ? { attached: true, surface, removed }
    : { attached: false, removed };
}

// ── View metadata that anchors (closed to the agent doors) ─────────────────

/**
 * The `views.metadata` keys that ANCHOR a view to an object, read as such by
 * the surface find and the home and board doors: a space's home
 * (`homeScope`), a scoped board (`scopedSurface`), a session's board
 * (`sessionId`), an entity's bento (`entityId`). Only the pod's own doors
 * write them (`views.getHome`, `resolveScopedSurface`, `setEntityViewMode`).
 * An agent door that passed raw metadata through let a key stamp any of them:
 * a view for an object is made with the surface door instead.
 */
const VIEW_ANCHOR_METADATA_KEYS = [
  "homeScope",
  "scopedSurface",
  "sessionId",
  "entityId",
] as const;

/** The sentence refusing anchor keys in agent-supplied view metadata, or null. */
export function viewAnchorMetadataProblem(
  metadata: Record<string, unknown> | null | undefined
): string | null {
  if (!metadata) return null;
  const found = VIEW_ANCHOR_METADATA_KEYS.filter((k) =>
    Object.hasOwn(metadata, k)
  );
  return found.length
    ? `metadata.${found.join(", metadata.")} anchors a view to an object and is written by the pod only. To make a view FOR an object, use synap_create_surface (POST /surfaces) or attach one with synap_attach_surface.`
    : null;
}
