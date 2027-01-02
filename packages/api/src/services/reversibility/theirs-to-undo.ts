/**
 * WHOSE IS IT TO TAKE BACK. An undo reads which things a piece of work made
 * from that work's own record. The record says what to look at; it never says
 * the person undoing may touch it. That is asked of each thing's own row:
 *
 *   - the row names this request as its source (`source_proposal_id`): what
 *     the request made is the request's to take back; or
 *   - it is the person's own, or made by an agent that works for them; or
 *   - it is kept in a space, and their role there lets them; or
 *   - it is kept in no space, and they manage the pod.
 *
 * A row that names no source is judged on the person's right alone. A config
 * row a request CHANGED (`row_patch`) was there before it, so no source
 * answers for it: always the right.
 *
 * Property and field restores on records are asked before the undo
 * (`assertMayPutRecordsBack`, `roleUndoRefusal`). A body is put back by
 * somebody who may attach it: the attach door's own question
 * (`assertDocumentAttachable`).
 */
import {
  automations,
  entities,
  entityFacets,
  focusSessions,
  getWorkspaceMembership,
  inArray,
  links,
  ownedByPerson,
  ownsSpace,
  playbooks,
  projects,
  relations,
  rendererBindings,
  skills,
  views,
  widgetDefinitions,
  type db,
} from "@synap/database";
import { RULE_CATEGORY } from "@synap-core/types/skill-rule";
import { isServedAsARule } from "../rules/pod-wide.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { TRPCError } from "@trpc/server";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { podRoleMay } from "../../utils/record-write-rule.js";
import { canWriteSpace } from "../../utils/workspace-write-access.js";
import { assertMayBindRenderer } from "../profiles/renderer-binding-authz.js";
import { mayEditProject } from "../projects/project-parent.js";
import { holdsSkillAuthority } from "../skills/skill-write-authority.js";
import type { RevertTarget } from "./safe-revert.js";

interface Row {
  id: string;
  owner?: string | null;
  workspaceId?: string | null;
  source?: string | null;
  scope?: string | null;
  category?: string | null;
  slug?: string | null;
  metadata?: unknown;
  alwaysOn?: boolean | null;
  projectId?: string | null;
}

interface Kept {
  table: PgTable;
  columns: Record<string, AnyPgColumn>;
  /** The role it takes in the thing's space: who edits there, or who runs it. */
  inSpace: "editor" | "manager";
}

/** Where each kind of thing says whose it is, as its own door reads it. */
const KEPT = {
  entity: {
    table: entities,
    columns: {
      id: entities.id,
      owner: entities.userId,
      workspaceId: entities.workspaceId,
      source: entities.sourceProposalId,
    },
    inSpace: "manager",
  },
  relation: {
    table: relations,
    columns: {
      id: relations.id,
      owner: relations.userId,
      workspaceId: relations.workspaceId,
      source: relations.sourceProposalId,
    },
    inSpace: "manager",
  },
  facet: {
    table: entityFacets,
    columns: {
      id: entityFacets.id,
      owner: entityFacets.userId,
      workspaceId: entityFacets.workspaceId,
      source: entityFacets.sourceProposalId,
    },
    inSpace: "editor",
  },
  skill: {
    table: skills,
    columns: {
      id: skills.id,
      owner: skills.userId,
      workspaceId: skills.workspaceId,
      scope: skills.scope,
      category: skills.category,
      slug: skills.slug,
      metadata: skills.metadata,
      alwaysOn: skills.alwaysOn,
    },
    inSpace: "manager",
  },
  automation: {
    table: automations,
    columns: {
      id: automations.id,
      owner: automations.createdBy,
      workspaceId: automations.workspaceId,
    },
    inSpace: "editor",
  },
  playbook: {
    table: playbooks,
    columns: {
      id: playbooks.id,
      owner: playbooks.createdBy,
      workspaceId: playbooks.workspaceId,
    },
    inSpace: "editor",
  },
  project: {
    table: projects,
    columns: {
      id: projects.id,
      owner: projects.userId,
      workspaceId: projects.workspaceId,
    },
    inSpace: "editor",
  },
  view: {
    table: views,
    columns: {
      id: views.id,
      owner: views.userId,
      workspaceId: views.workspaceId,
    },
    inSpace: "manager",
  },
  cell: {
    table: widgetDefinitions,
    columns: {
      id: widgetDefinitions.id,
      workspaceId: widgetDefinitions.workspaceId,
    },
    inSpace: "editor",
  },
  renderer_binding: {
    table: rendererBindings,
    columns: {
      id: rendererBindings.id,
      owner: rendererBindings.userId,
      workspaceId: rendererBindings.workspaceId,
      projectId: rendererBindings.projectId,
      scope: rendererBindings.scopeKind,
      source: rendererBindings.sourceProposalId,
    },
    inSpace: "editor",
  },
  link: {
    table: links,
    columns: {
      id: links.id,
      owner: links.createdBy,
      workspaceId: links.workspaceId,
    },
    inSpace: "editor",
  },
  focus_session: {
    table: focusSessions,
    columns: {
      id: focusSessions.id,
      owner: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
    },
    inSpace: "editor",
  },
} satisfies Record<string, Kept>;

type KeptKind = keyof typeof KEPT;

/** The thing a target takes back, or null when it is asked about elsewhere. */
function keptAs(
  target: RevertTarget
): { kind: KeptKind; id: string; changed: boolean } | null {
  switch (target.kind) {
    case "property":
    case "entity_field":
    case "entity_body":
      return null;
    case "row_patch":
      return {
        kind: target.table === "rule" ? "skill" : target.table,
        id: target.id,
        changed: true,
      };
    // A rule is a `skills` row.
    case "rule":
      return { kind: "skill", id: target.id, changed: false };
    default:
      return { kind: target.kind, id: target.id, changed: false };
  }
}

/** Does their role in this space let them, editor or manager? */
async function roleLets(
  database: typeof db,
  workspaceId: string,
  userId: string,
  bar: Kept["inSpace"]
): Promise<boolean> {
  if (bar === "editor") return canWriteSpace(database, workspaceId, userId);
  const seat = await getWorkspaceMembership(database, workspaceId, userId);
  return seat
    ? seat.role === "owner" || seat.role === "admin"
    : ownsSpace(database, workspaceId, userId);
}

/** A door's refusal is a no; any other failure is thrown. */
async function allowed(asked: Promise<unknown>): Promise<boolean> {
  try {
    await asked;
    return true;
  } catch (err) {
    if (
      err instanceof TRPCError &&
      (err.code === "FORBIDDEN" || err.code === "NOT_FOUND")
    )
      return false;
    throw err;
  }
}

/** A page's look is bound for a person, a space, a project or the pod. */
async function mayUnbind(row: Row, userId: string): Promise<boolean> {
  if (row.scope === "user") return row.owner === userId;
  return allowed(
    assertMayBindRenderer({
      userId,
      scope: row.scope as "workspace" | "project" | "pod",
      workspaceId: row.workspaceId ?? null,
      projectId: row.projectId ?? null,
    })
  );
}

async function mayTakeBack(
  database: typeof db,
  kind: KeptKind,
  row: Row,
  userId: string,
  inSpace: Kept["inSpace"],
  restores: boolean
): Promise<boolean> {
  if (kind === "renderer_binding") return mayUnbind(row, userId);
  // Making words of a rule for the whole pod come back is writing them: the
  // pod admin's, as the edit was, whoever owns the row.
  if (
    kind === "skill" &&
    restores &&
    isServedAsARule(row) &&
    (row.scope ?? "pod") === "pod"
  )
    return isPodAdmin(userId);
  if (row.owner && (await ownedByPerson(database, row.owner, userId)))
    return true;
  // How far a skill or a rule reaches is its scope, whatever space it names.
  if (kind === "skill") {
    // A space's rule is changed by whoever writes there, as its own door asks.
    if (
      row.category === RULE_CATEGORY &&
      row.scope === "workspace" &&
      row.workspaceId
    )
      return canWriteSpace(database, row.workspaceId, userId);
    return holdsSkillAuthority(userId, {
      workspaceId: row.workspaceId,
      scope: row.scope,
    });
  }
  if (
    row.workspaceId
      ? await roleLets(database, row.workspaceId, userId, inSpace)
      : kind !== "focus_session" && (await podRoleMay(userId, "record.undo"))
  )
    return true;
  // Whoever writes in a session's project works on it there.
  return (
    kind === "focus_session" &&
    !!row.projectId &&
    (await mayEditProject(row.projectId, userId))
  );
}

/** May they make the previous body this record's again, as its door asks? */
async function mayPutBodyBack(
  database: typeof db,
  target: Extract<RevertTarget, { kind: "entity_body" }>,
  userId: string
): Promise<boolean> {
  const documentId = target.previousDocumentId;
  if (!documentId) return true;
  const [record] = await database
    .select({ id: entities.id, workspaceId: entities.workspaceId })
    .from(entities)
    .where(inArray(entities.id, [target.entityId]));
  // Gone: the undo itself says so.
  if (!record) return true;
  const { assertDocumentAttachable } =
    await import("../../routers/entities/mutate.js");
  return allowed(assertDocumentAttachable(userId, record, documentId));
}

/** The most rows one read names. */
const PAGE = 500;

/**
 * The targets that are not `userId`'s to take back. A thing that is gone is
 * not in it: the undo itself says so.
 */
export async function notTheirsToUndo(
  database: typeof db,
  targets: readonly RevertTarget[],
  by: {
    userId: string;
    sourceProposalId: string | null;
    /** To write on it, not to take it back: whoever edits in its space may. */
    inSpace?: Kept["inSpace"];
  }
): Promise<Set<RevertTarget>> {
  const asked = new Map<
    KeptKind,
    Array<{ target: RevertTarget; id: string; changed: boolean }>
  >();
  for (const target of targets) {
    const thing = keptAs(target);
    if (!thing) continue;
    const of = asked.get(thing.kind) ?? [];
    of.push({ target, id: thing.id, changed: thing.changed });
    asked.set(thing.kind, of);
  }
  const refused = new Set<RevertTarget>();
  for (const target of targets)
    if (
      target.kind === "entity_body" &&
      !(await mayPutBodyBack(database, target, by.userId))
    )
      refused.add(target);
  for (const [kind, things] of asked) {
    const { table, columns }: Kept = KEPT[kind];
    const ids = [...new Set(things.map((t) => t.id))];
    const rows = new Map<string, Row>();
    for (let at = 0; at < ids.length; at += PAGE) {
      // The columns are this kind's (`KEPT`), picked at run time: no type of it.
      const page = (await database
        .select(columns)
        .from(table)
        .where(
          inArray(columns.id!, ids.slice(at, at + PAGE))
        )) as unknown as Row[];
      for (const row of page) rows.set(row.id, row);
    }
    // Asked once per owner and place: that is all the right depends on.
    const answers = new Map<string, boolean>();
    for (const { target, id, changed } of things) {
      const row = rows.get(id);
      if (!row) continue;
      if (!changed && by.sourceProposalId && row.source === by.sourceProposalId)
        continue;
      const place = JSON.stringify([
        row.owner,
        row.workspaceId,
        row.scope,
        row.category,
        row.projectId,
        changed,
        kind === "skill" && isServedAsARule(row),
      ]);
      let may = answers.get(place);
      if (may === undefined) {
        may = await mayTakeBack(
          database,
          kind,
          row,
          by.userId,
          by.inSpace ?? KEPT[kind].inSpace,
          changed
        );
        answers.set(place, may);
      }
      if (!may) refused.add(target);
    }
  }
  return refused;
}
