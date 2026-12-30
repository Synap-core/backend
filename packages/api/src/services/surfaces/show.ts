/**
 * Show something on the person's screen: the ONE door behind Hub REST
 * `POST /ui/focus` and MCP `synap_show_surface`. It emits `ui:focus` to the
 * caller's own person and nobody else, and writes no data.
 *
 * Nothing is shown unless the caller may read the object (the person's floor AND
 * the key's grant), the caller is not an app, and the key is under its limit.
 * The receipt says whether a desktop app is connected, never that anyone saw it.
 */
import {
  getRequestApiKeyId,
  getRequestGrant,
  and,
  eq,
  isNull,
} from "@synap/database";
import {
  APP_PERSON_KEY_TYPE,
  channels,
  documents,
  entities,
  focusSessions,
  playbooks,
  projects,
  proposals,
  views,
  widgetDefinitions,
} from "@synap/database/schema";
import { holderOfGrant } from "@synap-core/types/grants";
import { isBuiltinRenderableKey } from "@synap-core/types/renderables";
import type { UiFocusEvent } from "@synap-core/types/events";
import { TRPCError } from "@trpc/server";
import { AccessContext, scopedDb } from "../../access/index.js";
import { assertUserRateLimit } from "../../middleware/ai-rate-limit.js";
import { bridgeRequestHeaders } from "../../utils/chat-realtime-broadcast.js";
import { emitTyped } from "../../utils/event-emit.js";
import { assertProposalVisibleTo } from "../../utils/proposal-visibility.js";

export const SHOW_KINDS = [
  "document",
  "view",
  "entity",
  "cell",
  "session",
  "proposal",
  "playbook",
  "channel",
  "project",
  "marketplace",
  "place",
] as const;
export type ShowKind = (typeof SHOW_KINDS)[number];

/** Pages of the pod that are not one object. The desktop app maps each name. */
export const SHOW_PLACES = [
  "home",
  "approvals",
  "notifications",
  "sessions",
  "projects",
  "documents",
  "automations",
  "marketplace",
  "keys",
  "connections",
  "settings",
] as const;

export type Surface = UiFocusEvent["surface"];

/** Which field of a surface names its object. `app` (a browser app) has none to read. */
const ID_FIELD = {
  document: "documentId",
  view: "viewId",
  entity: "entityId",
  cell: "cellKey",
  session: "sessionId",
  proposal: "proposalId",
  playbook: "playbookId",
  channel: "channelId",
  project: "projectId",
  marketplace: "slug",
  place: "place",
} as const satisfies Record<ShowKind, keyof Surface>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Names, never an address: no slash, no colon. */
const SLUG = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const CELL_KEY = /^(?:(?:cell|generated):)?[a-z0-9][a-z0-9._-]{0,199}$/i;

/** The tool's `{kind, id}` as the surface the screen receives. */
export function surfaceOf(kind: ShowKind, id: string, title?: string): Surface {
  return {
    kind,
    [ID_FIELD[kind]]: id,
    ...(title ? { title } : {}),
  } as Surface;
}

export type Shown = "sent_to_screen" | "no_screen" | "unknown";

export type ShowResult =
  | { ok: true; shown: Shown }
  | { ok: false; status: 400 | 403 | 404 | 429; message: string };

export interface ShowCaller {
  /** The person: whose screen, and whose read floor. Always from the key. */
  userId: string;
  agentUserId?: string | null;
  keyType?: string | null;
}

export const SHOW_LIMIT = { name: "show on screen", max: 5, windowMs: 60_000 };

/**
 * An app is not the person's AI. A service key counts only when an agent acts
 * through it: an integration does not get to open windows.
 */
function isAppCaller(caller: ShowCaller): boolean {
  const grant = getRequestGrant();
  if (grant && holderOfGrant(grant) === "app") return true;
  if (caller.keyType === APP_PERSON_KEY_TYPE) return true;
  return caller.keyType === "service" && !caller.agentUserId;
}

/** May this caller read the object? Through `scopedDb`: floor AND key grant. */
async function canRead(
  caller: ShowCaller,
  kind: Exclude<ShowKind, "marketplace" | "place">,
  id: string
): Promise<boolean> {
  const scoped = scopedDb(AccessContext.agent(caller));
  const one = async (table: object, where: ReturnType<typeof and>) =>
    Boolean(await scoped.findFirst(table, { where, columns: { id: true } }));

  switch (kind) {
    case "document":
      return one(
        documents,
        and(eq(documents.id, id), isNull(documents.deletedAt))
      );
    case "entity":
      return one(
        entities,
        and(eq(entities.id, id), isNull(entities.deletedAt))
      );
    case "view":
      return one(views, eq(views.id, id));
    case "session":
      return one(focusSessions, eq(focusSessions.id, id));
    case "playbook":
      return one(playbooks, eq(playbooks.id, id));
    case "channel":
      return one(channels, eq(channels.id, id));
    case "project":
      return one(projects, eq(projects.id, id));
    case "cell":
      // A built-in cell ships with the pod: there is no row to read.
      return (
        isBuiltinRenderableKey(id) ||
        one(widgetDefinitions, eq(widgetDefinitions.typeKey, id))
      );
    case "proposal": {
      if (!(await one(proposals, eq(proposals.id, id)))) return false;
      // The person's own proposal rule, stricter than the space floor.
      try {
        await assertProposalVisibleTo(id, caller.userId);
        return true;
      } catch (err) {
        if (err instanceof TRPCError && err.code === "NOT_FOUND") return false;
        throw err;
      }
    }
  }
}

/**
 * Is a desktop app of this person connected (realtime `GET /bridge/screens`)?
 * A read that fails is "unknown", never "no screen".
 */
async function screenState(userId: string): Promise<Shown> {
  try {
    const url = process.env.REALTIME_URL || "http://localhost:4001";
    const res = await fetch(
      `${url}/bridge/screens?userId=${encodeURIComponent(userId)}`,
      { headers: bridgeRequestHeaders(), signal: AbortSignal.timeout(1_000) }
    );
    if (!res.ok) return "unknown";
    const { screen } = (await res.json()) as { screen?: unknown };
    if (typeof screen !== "boolean") return "unknown";
    return screen ? "sent_to_screen" : "no_screen";
    // empty-ok: "unknown" is the honest receipt of a read that failed
  } catch {
    return "unknown";
  }
}

export async function showSurface(
  caller: ShowCaller,
  surface: Surface
): Promise<ShowResult> {
  if (isAppCaller(caller)) {
    return {
      ok: false,
      status: 403,
      message:
        "Nothing was shown: only the person's own AI can put something on their screen, not an app.",
    };
  }

  if (surface.kind !== "app") {
    const kind = surface.kind;
    const id = surface[ID_FIELD[kind]];
    const shaped =
      typeof id === "string" &&
      (kind === "place"
        ? (SHOW_PLACES as readonly string[]).includes(id)
        : kind === "marketplace"
          ? SLUG.test(id)
          : kind === "cell"
            ? CELL_KEY.test(id)
            : UUID.test(id));
    if (!shaped) {
      return {
        ok: false,
        status: 400,
        message:
          kind === "place"
            ? `Nothing was shown: a place is one of ${SHOW_PLACES.join(", ")}.`
            : kind === "marketplace" || kind === "cell"
              ? `Nothing was shown: pass the ${kind}'s name, not an address.`
              : `Nothing was shown: pass the ${kind}'s full id.`,
      };
    }
    if (
      kind !== "place" &&
      kind !== "marketplace" &&
      !(await canRead(caller, kind, id))
    ) {
      return {
        ok: false,
        status: 404,
        message: `Nothing was shown: there is no such ${kind} that you can read.`,
      };
    }
  }

  // Per key AND person: the AI service's one key serves every person.
  try {
    assertUserRateLimit(
      `${getRequestApiKeyId() ?? caller.agentUserId}:${caller.userId}`,
      SHOW_LIMIT
    );
  } catch (err) {
    if (!(err instanceof TRPCError)) throw err;
    return {
      ok: false,
      status: 429,
      message: `Nothing was shown: at most ${SHOW_LIMIT.max} a minute. ${err.message.replace(/^.*?(Please wait)/, "$1")}`,
    };
  }

  const shown = await screenState(caller.userId);
  // Sent whatever the answer: a screen that does not say what it is still listens.
  await emitTyped("ui:focus", { surface }, { userId: caller.userId });
  return { ok: true, shown };
}
