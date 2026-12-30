/**
 * Show something on the person's screen: the ONE door behind Hub REST
 * `POST /ui/focus` and MCP `synap_show_surface`. It emits `ui:focus` to the
 * caller's own person and nobody else, and writes no data.
 *
 * Nothing is shown unless the caller may read the object (the person's floor AND
 * the key's grant), the caller is not an app, and the key is under its limit.
 * The title is the object's own name, read here: a window's title and a
 * notification speak for the app, so a caller's words never go there.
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
import { OLD_DESKTOP_APP_IDS } from "@synap-core/types/surfaces";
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

/** The `app` ids the desktop app has a page for (`review` is its own alias). */
const DESKTOP_APP_IDS: readonly string[] = [...SHOW_PLACES, "review"];

/** Which field of a surface names its object. `app` (an app's page) has none to read. */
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
export function surfaceOf(kind: ShowKind, id: string): Surface {
  return { kind, [ID_FIELD[kind]]: id } as Surface;
}

const TITLE_MAX = 80;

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

/**
 * The object as this caller may read it (`scopedDb`: floor AND key grant), with
 * its name when it has one. `null`: there is nothing to show them.
 */
async function readObject(
  caller: ShowCaller,
  kind: Exclude<ShowKind, "marketplace" | "place">,
  id: string
): Promise<{ name?: string } | null> {
  const scoped = scopedDb(AccessContext.agent(caller));
  const one = async (
    table: object,
    where: ReturnType<typeof and>,
    nameColumn?: "title" | "name"
  ) => {
    const row = (await scoped.findFirst(table, {
      where,
      columns: { id: true, ...(nameColumn ? { [nameColumn]: true } : {}) },
    })) as Record<string, unknown> | undefined;
    if (!row) return null;
    const name = nameColumn ? row[nameColumn] : null;
    return typeof name === "string" && name ? { name } : {};
  };

  switch (kind) {
    case "document":
      return one(
        documents,
        and(eq(documents.id, id), isNull(documents.deletedAt)),
        "title"
      );
    case "entity":
      return one(
        entities,
        and(eq(entities.id, id), isNull(entities.deletedAt)),
        "title"
      );
    case "view":
      return one(views, eq(views.id, id), "name");
    case "session":
      return one(focusSessions, eq(focusSessions.id, id), "title");
    case "playbook":
      return one(playbooks, eq(playbooks.id, id), "name");
    case "channel":
      return one(channels, eq(channels.id, id), "title");
    case "project":
      return one(projects, eq(projects.id, id), "name");
    case "cell":
      // A built-in cell ships with the pod: there is no row to read.
      return isBuiltinRenderableKey(id)
        ? {}
        : one(widgetDefinitions, eq(widgetDefinitions.typeKey, id), "name");
    case "proposal": {
      if (!(await one(proposals, eq(proposals.id, id)))) return null;
      // The person's own proposal rule, stricter than the space floor.
      try {
        await assertProposalVisibleTo(id, caller.userId);
        return {};
      } catch (err) {
        if (err instanceof TRPCError && err.code === "NOT_FOUND") return null;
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

  let name: string | undefined;
  // Whether a connected desktop app can open what is sent.
  let desktopOpens = true;
  if (surface.kind === "app") {
    const appId = surface.appId ?? "";
    desktopOpens = DESKTOP_APP_IDS.includes(appId);
    // An id nobody knows opens nothing, and a receipt for it would only say
    // whether the app is connected.
    if (!desktopOpens && !OLD_DESKTOP_APP_IDS.includes(appId)) {
      return {
        ok: false,
        status: 400,
        message: `Nothing was shown: there is no app page by that id. For a page of the pod, use one of ${SHOW_PLACES.join(", ")}.`,
      };
    }
  } else {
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
    if (kind !== "place" && kind !== "marketplace") {
      const found = await readObject(caller, kind, id);
      if (!found) {
        return {
          ok: false,
          status: 404,
          message: `Nothing was shown: there is no such ${kind} that you can read.`,
        };
      }
      name = found.name;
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

  // A page only the old desktop app has: the pod cannot ask whether that one
  // is connected, so it claims nothing about a screen.
  const shown = desktopOpens ? await screenState(caller.userId) : "unknown";
  // Sent whatever the answer: a screen that does not say what it is still listens.
  const { title: _callers, ...target } = surface;
  await emitTyped(
    "ui:focus",
    {
      surface: name ? { ...target, title: name.slice(0, TITLE_MAX) } : target,
    },
    { userId: caller.userId }
  );
  return { ok: true, shown };
}
