/**
 * The command bar AT REST (frame contract 56): `attention.needsYouCount`,
 * `resources.recentOpened`, `launcher.get`. Each is the PERSON's, whatever
 * space or project the bar is drawn on.
 *
 * WHO READS. A key bound to one space, or bounded by a grant, never gets the
 * person's pod-wide floor (the frame read door's rule for such keys):
 *   - the needs-you count is read in the door's space only, grant-narrowed by
 *     `signals.needsYou` itself (`withheld` names what it left out); with no
 *     space, refused;
 *   - what the person opened, pinned and connected are their preference rows,
 *     which no space, kind or object grant covers: refused.
 * A refusal throws (the frame shows an error), never an empty answer.
 */
import {
  and,
  db,
  desc,
  entities,
  eq,
  getRequestGrant,
  inArray,
  isNotNull,
  isNull,
  listableEntityWhere,
  views,
} from "@synap/database";
import { profiles, userResourceState } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";
import {
  LAUNCHER_APPS_MAX,
  RECENT_OPENED_DEFAULT,
  RECENT_OPENED_KINDS,
  type CellBridgeLauncherAnswer,
  type CellBridgeLauncherPin,
  type CellBridgeNeedsYouCountAnswer,
  type CellBridgeRecentOpenedAnswer,
  type CellBridgeRecentOpenedItem,
} from "@synap-core/types/cell-bridge";
import {
  frameReadsWhole,
  isFencedGrant,
} from "../../access/grant-door-fence.js";
import type { Context } from "../../types/context.js";
import { accessScopeWhere } from "../../utils/project-scope.js";
import { viewsShownWhere } from "../extensions/hidden.js";
import { viewReadableWhere } from "../../utils/view-visibility.js";

/** Opened rows looked at: some may name a record since deleted or unshared. */
const RECENT_OPENED_SCAN = 40;

function personOf(ctx: Context): string {
  if (!ctx.userId) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "No viewer." });
  }
  return ctx.userId;
}

/** The viewer with no space: the person's floor, not the page's. */
function podWideContext(ctx: Context): Context {
  return { ...ctx, workspaceId: null, workspaceRole: undefined } as Context;
}

/** The person's own preference rows: a person, or a key nothing bounds. */
function assertReadsPersonsOwn(op: string, ctx: Context): void {
  if (ctx.keyWorkspaceId || isFencedGrant(getRequestGrant())) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `"${op}" is the person's own: a key limited to spaces, kinds or objects does not read it. Nothing was read: this is a refusal, not an empty answer.`,
    });
  }
}

export async function readNeedsYouCount(
  ctx: Context
): Promise<CellBridgeNeedsYouCountAnswer> {
  personOf(ctx);
  const limited = !!ctx.keyWorkspaceId || !frameReadsWhole(getRequestGrant());
  if (limited && !ctx.workspaceId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        '"attention.needsYouCount": a key limited to spaces reads it in one of its spaces: name it.',
    });
  }
  const { signalsRouter } = await import("../../routers/signals.js");
  // THE needs-you read (`signals.needsYou`): the badge's number
  // (`countNeedsYou`) and its rows from one attention read, never a second
  // rule. A failed half throws there.
  const read = await signalsRouter
    .createCaller(limited ? ctx : podWideContext(ctx))
    .needsYou({
      limit: 1,
      detail: "lean",
      ...(limited ? { workspaceId: ctx.workspaceId } : {}),
    });
  const top = read.rows.needs_you[0];
  return {
    count: read.count.needsYou,
    ...(top ? { top: { id: top.id, kind: top.kind, title: top.title } } : {}),
    ...(read.count.truncated ? { truncated: true as const } : {}),
    ...(read.withheld ? { withheld: [...read.withheld] } : {}),
  };
}

export async function readRecentOpened(
  ctx: Context,
  input: {
    limit?: number;
    kinds?: Array<(typeof RECENT_OPENED_KINDS)[number]>;
  }
): Promise<CellBridgeRecentOpenedAnswer> {
  const userId = personOf(ctx);
  assertReadsPersonsOwn("resources.recentOpened", ctx);
  const opened = await db
    .select({
      id: userResourceState.resourceId,
      kind: userResourceState.resourceType,
      at: userResourceState.lastOpenedAt,
    })
    .from(userResourceState)
    .where(
      and(
        eq(userResourceState.userId, userId),
        inArray(userResourceState.resourceType, [
          ...(input.kinds ?? RECENT_OPENED_KINDS),
        ]),
        // Pinned or starred but never opened has no date: not "opened".
        isNotNull(userResourceState.lastOpenedAt)
      )
    )
    .orderBy(desc(userResourceState.lastOpenedAt))
    .limit(RECENT_OPENED_SCAN);
  const idsOf = (kind: string) =>
    opened.filter((r) => r.kind === kind).map((r) => r.id);
  const entityIds = idsOf("entity");
  const viewIds = idsOf("view");
  // The floors of `resourceState.open`, read again now: a record opened once
  // may since be deleted or no longer shared.
  const [entityRows, viewRows] = await Promise.all([
    entityIds.length === 0
      ? []
      : db
          .select({
            id: entities.id,
            title: entities.title,
            type: entities.type,
            slug: profiles.slug,
          })
          .from(entities)
          .leftJoin(profiles, eq(profiles.id, entities.profileId))
          .where(
            and(
              inArray(entities.id, entityIds),
              isNull(entities.deletedAt),
              accessScopeWhere({
                workspaceIdColumn: entities.workspaceId,
                entityIdColumn: entities.id,
                ownerColumn: entities.userId,
                userId,
              }),
              // A LIST a person browses: no probe or demo row (the listing rule).
              listableEntityWhere()
            )
          ),
    viewIds.length === 0
      ? []
      : db
          .select({ id: views.id, name: views.name })
          .from(views)
          .where(
            and(
              inArray(views.id, viewIds),
              viewReadableWhere(userId, undefined),
              // A LIST a person browses: an off extension's views are out.
              await viewsShownWhere()
            )
          ),
  ]);
  const byKey = new Map<
    string,
    Omit<CellBridgeRecentOpenedItem, "lastOpenedAt">
  >();
  for (const e of entityRows) {
    if (!e.title) continue;
    byKey.set(`entity:${e.id}`, {
      kind: "entity",
      id: e.id,
      title: e.title,
      profileSlug: e.slug ?? e.type,
    });
  }
  for (const v of viewRows) {
    byKey.set(`view:${v.id}`, { kind: "view", id: v.id, title: v.name });
  }
  const items = opened.flatMap((r) => {
    const found = byKey.get(`${r.kind}:${r.id}`);
    return found && r.at
      ? [{ ...found, lastOpenedAt: r.at.toISOString() }]
      : [];
  });
  return { items: items.slice(0, input.limit ?? RECENT_OPENED_DEFAULT) };
}

export async function readLauncher(
  ctx: Context
): Promise<CellBridgeLauncherAnswer> {
  const userId = personOf(ctx);
  assertReadsPersonsOwn("launcher.get", ctx);
  const [{ readRailPins }, { externalApps, yourApps }, { readSavedLinksPage }] =
    await Promise.all([
      import("../preferences/rail-pins.js"),
      import("../preferences/your-apps.js"),
      import("../../routers/preferences.js"),
    ]);
  const { readConnectedPodApps } =
    await import("../preferences/connected-pod-apps.js");
  // The arms of `preferences.yourApps` a bar draws, without its spaces and
  // with ONE page of websites. A failed arm fails the read.
  const [railPins, podApps, links] = await Promise.all([
    readRailPins(userId),
    readConnectedPodApps(userId),
    readSavedLinksPage(podWideContext(ctx), 0),
  ]);
  // THE pin rule (`yourApps`): surfaces and documents; a goal is work.
  const pins = yourApps({ pins: railPins, spaces: [], links: [] }).flatMap(
    (p): CellBridgeLauncherPin[] => {
      if (p.kind === "document") {
        return [{ kind: "document", id: p.documentId, title: p.name }];
      }
      if (p.kind !== "surface") return [];
      return [
        p.viewId
          ? { kind: "view", id: p.viewId, title: p.name }
          : { kind: "kind", id: p.profileSlug, title: p.name },
      ];
    }
  );
  const apps = externalApps({ podApps, links: links.items }).map((a) => ({
    kind: a.kind,
    id: a.kind === "app" ? a.publicId : a.entityId,
    title: a.name,
    url: a.url,
  }));
  return {
    pins,
    apps: apps.slice(0, LAUNCHER_APPS_MAX),
    ...(apps.length > LAUNCHER_APPS_MAX || links.pagination.hasMore
      ? { truncated: true as const }
      : {}),
  };
}
