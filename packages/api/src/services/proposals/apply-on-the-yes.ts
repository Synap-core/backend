/**
 * Approved creates written during the yes: a link, a relation, a cell, a
 * project's member. Each through the writer its direct door uses, for the
 * person the request was filed for, and checked again on what they may do now.
 *
 * Answers null for a door it does not write. A refusal throws: the request
 * then reads failed with the reason, and nothing was written.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  cellInstances,
  db,
  eq,
  eventRepository,
  getWorkspaceMembership,
  isUniqueViolation,
  type LinkEndpointType,
  type LinkType,
  projectMembers,
  ProjectMemberRepository,
  projects,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import type { Context } from "../../context.js";
import type { ProposalEffect } from "../../routers/proposals/execution-registry.js";
import { insertCellInstance } from "../cells/create-cell-instance.js";
import { isOutputRefVisible } from "../focus-sessions/assert-output-ref-visible.js";
import { insertLinks } from "../links/links-service.js";
import { assertAnchorAdmin } from "../sharing/anchor-admin.js";

export interface ApprovedCreate {
  proposalId: string;
  /** What the request names as made. */
  targetId: string;
  /** The space the request was filed in. */
  workspaceId: string | null;
  /** The person it was filed for. */
  userId: string;
  /** The agent that asked, when one did. */
  agentUserId: string | null;
  data: Record<string, unknown>;
}

const refused = (message: string) =>
  new TRPCError({ code: "PRECONDITION_FAILED", message });

/** The named fields, all of them text; else the request is refused. */
function texts<K extends string>(
  data: Record<string, unknown>,
  ...keys: K[]
): Record<K, string> {
  const missing = keys.filter((k) => typeof data[k] !== "string" || !data[k]);
  if (missing.length > 0)
    throw refused(`The request is missing ${missing.join(", ")}.`);
  return data as Record<K, string>;
}
const bag = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);

type Writer = (req: ApprovedCreate) => Promise<ProposalEffect>;

const WRITERS: Record<string, Writer> = {
  "link/create": async ({
    data,
    userId,
    workspaceId,
    agentUserId,
    proposalId,
  }) => {
    const edge = texts(
      data,
      "fromType",
      "fromId",
      "toType",
      "toId",
      "linkType"
    );
    const { checkLinkEndpointsVisible } =
      await import("../../routers/hub-protocol/rest/link-endpoint-visibility.js");
    const hidden = await checkLinkEndpointsVisible(edge, userId, workspaceId);
    if (hidden) throw refused(hidden.error);
    const made = await db.transaction((tx) =>
      insertLinks(
        tx,
        [
          {
            workspaceId: workspaceId ?? undefined,
            fromType: edge.fromType as LinkEndpointType,
            fromId: edge.fromId,
            toType: edge.toType as LinkEndpointType,
            toId: edge.toId,
            linkType: edge.linkType as LinkType,
            metadata: bag(data.metadata),
          },
        ],
        { userId, agentUserId, proposalId }
      )
    );
    await made.afterCommit();
    return {
      applied: "verified",
      rows: made.rows.length,
      ids: made.rows.map((row) => row.id),
      subject: "link",
    };
  },

  "relation/create": async (req) => {
    const { data, userId, workspaceId } = req;
    const edge = texts(data, "sourceEntityId", "targetEntityId", "type");
    const { relationsRouter } = await import("../../routers/relations.js");
    const made = await relationsRouter
      .createCaller({
        db,
        authenticated: true as const,
        userId,
        workspaceId,
        agentUserId: req.agentUserId,
        governanceProposalId: req.proposalId,
      } as unknown as Context)
      .create({
        id: text(data.id),
        sourceEntityId: edge.sourceEntityId,
        targetEntityId: edge.targetEntityId,
        type: edge.type,
        metadata: bag(data.metadata),
        workspaceId: workspaceId ?? undefined,
      });
    if (made.status === "proposed") {
      throw refused(
        "The person this was filed for may not link these records, so nothing was changed."
      );
    }
    return {
      applied: "verified",
      rows: made.status === "created" ? 1 : 0,
      subject: "relation",
    };
  },

  "cell/create": async ({
    data,
    userId,
    workspaceId,
    agentUserId,
    targetId,
  }) => {
    if (!workspaceId) throw refused("The request names no space.");
    // Membership, not the right to write: a viewer's request may be approved.
    if (!(await getWorkspaceMembership(db, workspaceId, userId)))
      throw refused("Whoever asked for this cell has left the space.");
    if (data.html && !data.sourceDocumentId) {
      // Filed before a page had its own door: its page was never written.
      throw refused(
        "This request is from an older version and its page was never written. Ask for it again."
      );
    }
    // The cell shows its page to everybody who sees the cell.
    const page = text(data.sourceDocumentId);
    if (
      page &&
      !(await isOutputRefVisible({ userId, kind: "document", refId: page }))
    )
      throw refused("Whoever asked for this cell cannot open its page.");
    const id = isUuid(targetId) ? targetId : undefined;
    const [there] = id
      ? await db
          .select({
            userId: cellInstances.userId,
            in: cellInstances.workspaceId,
          })
          .from(cellInstances)
          .where(eq(cellInstances.id, id))
          .limit(1)
      : [];
    if (there) {
      if (there.userId !== userId || there.in !== workspaceId)
        throw refused("The request names a cell that is not theirs.");
      return { applied: "verified", rows: 0, subject: "cell" };
    }
    const row = await insertCellInstance({
      id,
      workspaceId,
      userId,
      cellType: texts(data, "cellType").cellType,
      config: bag(data.config),
      name: text(data.name),
      isTemplate: data.isTemplate === true,
      sourceDocumentId: page,
      agentUserId,
    });
    return {
      applied: "verified",
      rows: row ? 1 : 0,
      ids: row ? [row.id] : [],
      subject: "cell",
    };
  },

  "projectMember/create": async ({ data, userId }) => {
    const seat = texts(data, "projectId", "userId");
    const [project] = await db
      .select({ workspaceId: projects.workspaceId, userId: projects.userId })
      .from(projects)
      .where(eq(projects.id, seat.projectId))
      .limit(1);
    if (!project) throw refused("The project no longer exists.");
    await assertAnchorAdmin(db, userId, project);
    const held = and(
      eq(projectMembers.projectId, seat.projectId),
      eq(projectMembers.userId, seat.userId)
    );
    const there = async () =>
      (
        await db
          .select({ id: projectMembers.id })
          .from(projectMembers)
          .where(held)
          .limit(1)
      ).length > 0;
    if (await there())
      return { applied: "verified", rows: 0, subject: "projectMember" };
    try {
      await new ProjectMemberRepository(db, eventRepository).add(
        {
          projectId: seat.projectId,
          userId: seat.userId,
          role: (text(data.role) ?? "viewer") as Parameters<
            ProjectMemberRepository["add"]
          >[0]["role"],
        },
        userId
      );
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return { applied: "verified", rows: 0, subject: "projectMember" };
    }
    return { applied: "verified", rows: 1, subject: "projectMember" };
  },
};

export async function applyOnTheYes(
  door: string,
  req: ApprovedCreate
): Promise<ProposalEffect | null> {
  const write = Object.hasOwn(WRITERS, door) ? WRITERS[door] : undefined;
  return write ? write(req) : null;
}
