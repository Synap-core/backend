/**
 * THE edge read (plan "Links keep their history" W2 L4): every `links` edge
 * touching one object, as `EdgeView` (`@synap-core/types/connections`), the
 * one read shape. What a link means (open, delivered, dropped, released,
 * voided, replaced; live or not) is derived on read by `edgeViewOf`, from the
 * row's own state, its settle snapshot and its successor.
 *
 * Default: only LIVE links (`liveLinkWhere`), what "linked now" means. With
 * `history: true`, every row: a released or voided link comes back with who,
 * when and why, never as live.
 *
 * SCOPED like the related panel (`getLinksFor`): `workspaceLensWhere` on the
 * link's workspace for `userId`. Callers own the gate on the object itself.
 */
import {
  and,
  desc,
  eq,
  getDb,
  inArray,
  links,
  liveLinkWhere,
  or,
} from "@synap/database";
import { edgeViewOf, type EdgeView } from "@synap-core/types/connections";
import { workspaceLensWhere } from "../../utils/user-visible-where.js";
import { dropHiddenProjectEnds } from "./links-service.js";

export interface ReadEdgeViewsInput {
  userId: string;
  /** The object whose edges are read. */
  end: { kind: string; id: string };
  /** Which end the object is on; default both. */
  direction?: "from" | "to" | "both";
  /** Only these link types; default all. */
  types?: readonly string[];
  /** The workspace lens; `undefined` = every space the user can see. */
  workspaceId?: string | null;
  /** Every row, released and voided included (default: live only). */
  history?: boolean;
}

/** THE edge read: the object's links as `EdgeView`, oldest first. */
export async function readEdgeViews(
  input: ReadEdgeViewsInput
): Promise<EdgeView[]> {
  const db = await getDb();
  const { kind, id } = input.end;
  const direction = input.direction ?? "both";
  const fromEnd = and(eq(links.fromType, kind as never), eq(links.fromId, id));
  const toEnd = and(eq(links.toType, kind as never), eq(links.toId, id));
  const rows = await db
    .select()
    .from(links)
    .where(
      and(
        workspaceLensWhere(links.workspaceId, input.userId, input.workspaceId),
        direction === "from"
          ? fromEnd
          : direction === "to"
            ? toEnd
            : or(fromEnd, toEnd),
        input.types && input.types.length > 0
          ? inArray(links.linkType, [...input.types] as never[])
          : undefined,
        input.history ? undefined : liveLinkWhere()
      )
    )
    .orderBy(links.createdAt);
  const seen = await dropHiddenProjectEnds(input.userId, rows);
  return seen.map((row) => edgeViewOf(row));
}

/**
 * The ends a relations read names by id alone: a record, a session, a goal.
 * Said, so the read rides the `(type, id)` end indexes instead of a scan.
 */
const RELATION_READ_END_KINDS = ["entity", "session", "track"] as const;

/**
 * The links let go that touch `id` at either end (a record, a session or a
 * goal: {@link RELATION_READ_END_KINDS}): every
 * released or voided row, newest release first, at most `limit`. What
 * `includeReleased` adds to a relations read (MCP `synap_get_relations`, Hub
 * `GET /relations`): each with its state, who, when, why and successor, never
 * as live. Scoped like {@link readEdgeViews}.
 */
export async function readReleasedEdgeViews(input: {
  userId: string;
  id: string;
  workspaceId?: string | null;
  limit: number;
}): Promise<EdgeView[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(links)
    .where(
      and(
        workspaceLensWhere(links.workspaceId, input.userId, input.workspaceId),
        or(
          and(
            inArray(links.fromType, [...RELATION_READ_END_KINDS]),
            eq(links.fromId, input.id)
          ),
          and(
            inArray(links.toType, [...RELATION_READ_END_KINDS]),
            eq(links.toId, input.id)
          )
        ),
        inArray(links.state, ["released", "voided"])
      )
    )
    .orderBy(desc(links.releasedAt), desc(links.id))
    .limit(input.limit);
  return rows.map((row) => edgeViewOf(row));
}
