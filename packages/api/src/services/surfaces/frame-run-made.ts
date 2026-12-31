/**
 * What a run MADE, for the playbook's own page (the frame read `run.made`).
 *
 * `sessions.outputs` tells every output of any session the viewer reads, so
 * only Synap's own renderers may ask it. A playbook's page has to show what
 * its run made: this read answers that page alone, and the run's id is all it
 * sends. The rest is the pod's own rows:
 *
 *   - the run is the VIEWER'S own (its owner, never a member of its room);
 *   - it is a run of the playbook whose own page (the `detail` slot) is, now,
 *     the cell asking (`cell`, from the surface the door loaded): the same
 *     key AND the same row, for a space may keep its own cell under that key;
 *   - the caller's key reaches the run's space.
 *
 * Any of them missing is the same NOT_FOUND, so an id is never told to exist.
 *
 * It answers the kind, id and title of each thing the viewer may OPEN, never
 * its content nor what was said about it. A link to another site has no owner
 * on the pod to ask, so it is left out: the run's page shows it.
 */
import {
  and,
  db,
  eq,
  focusSessions,
  inArray,
  isNull,
  or,
} from "@synap/database";
import { widgetDefinitions } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";

import type { Context } from "../../types/context.js";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { isOutputRefVisible } from "../focus-sessions/assert-output-ref-visible.js";
import { SESSION_ARTIFACT_KINDS } from "../focus-sessions/record-session-artifact.js";
import { listSessionOutputs } from "../focus-sessions/session-outputs.js";
import { detailLook } from "../template-apply/template-home.js";

/** The most things one answer names; `total` counts them all. */
export const RUN_MADE_MAX = 50;

/** The stored cell a frame draws: its key, and the space of its row. */
export interface AskingCell {
  key: string;
  workspaceId: string | null;
}

export interface RunMadeAnswer {
  things: Array<{ kind: string; id: string; title: string }>;
  total: number;
}

const notFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "This run was not found." });

/** A cell the viewer may open: one of the pod's, or of a space they are in. */
async function cellVisible(userId: string, typeKey: string): Promise<boolean> {
  const spaces = await getUserWorkspaceIds(userId);
  const [row] = await db
    .select({ id: widgetDefinitions.id })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.typeKey, typeKey),
        eq(widgetDefinitions.isActive, true),
        or(
          isNull(widgetDefinitions.workspaceId),
          ...(spaces.length > 0
            ? [inArray(widgetDefinitions.workspaceId, spaces)]
            : [])
        )
      )
    )
    .limit(1);
  return Boolean(row);
}

async function mayOpen(
  userId: string,
  kind: string,
  refId: string
): Promise<boolean> {
  if (kind === "url") return false;
  if (kind === "cell") return cellVisible(userId, refId);
  const known = SESSION_ARTIFACT_KINDS.find((k) => k === kind);
  return known ? isOutputRefVisible({ userId, kind: known, refId }) : false;
}

export async function readRunMade(
  ctx: Context,
  runId: string,
  cell: AskingCell | undefined
): Promise<RunMadeAnswer> {
  const { userId } = ctx;
  if (!userId || !cell) throw notFound();
  const [run] = await db
    .select({
      playbookId: focusSessions.playbookId,
      workspaceId: focusSessions.workspaceId,
    })
    .from(focusSessions)
    .where(and(eq(focusSessions.id, runId), eq(focusSessions.userId, userId)))
    .limit(1);
  if (!run?.playbookId) throw notFound();
  const { callerPrincipal, keyBindingReaches, resolveCellType } =
    await import("./frame-read.js");
  if (!keyBindingReaches(callerPrincipal({ ...ctx, userId }), run.workspaceId))
    throw notFound();
  const page = await detailLook({ kind: "playbook", id: run.playbookId });
  if (page?.identity !== `cell:${cell.key}`) throw notFound();
  const pageCell = await resolveCellType(cell.key, page.cellSpace ?? null);
  if (pageCell?.workspaceId !== cell.workspaceId) throw notFound();

  const read = await listSessionOutputs({ db, userId, sessionId: runId });
  if (!read) throw notFound();
  const seen = await Promise.all(
    read.outputs.map((o) => mayOpen(userId, o.kind, o.refId))
  );
  const things = read.outputs
    .filter((_, i) => seen[i])
    .map(({ kind, refId, title }) => ({ kind, id: refId, title }));
  return { things: things.slice(0, RUN_MADE_MAX), total: things.length };
}
