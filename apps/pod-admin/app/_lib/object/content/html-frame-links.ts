/**
 * The host half of the link door: a stored page runs in a script-only sandbox,
 * so a clicked link cannot be allowed to navigate the frame (it would load pod
 * admin inside it). The frame posts `synap:navigate`; this decides what the
 * reader's browser then does, through the shared policy
 * (`resolveFrameLink`, `@synap-core/types/cell-bridge`).
 *
 * Pure of React and of `window`: the page-level `HtmlFrame` passes it the
 * browser's own `FrameLinkEnv`, tests pass fakes.
 */

import {
  FRAME_NAVIGATE_TYPE,
  FRAME_OPEN_KINDS,
  parseCellFrameMessage,
  parseFrameConnectSource,
  parseFrameNavigate,
  parseFrameOpen,
  resolveFrameLink,
  type FrameExternalLink,
  type FrameLinkAction,
  type FrameNavigateMessage,
} from "@synap-core/types/cell-bridge";
import { podUrl } from "../../../../lib/pod-address";
import { navHref } from "../../../../lib/console-nav";
import { objectPage } from "./markdown-model";
import { BESIDE_KINDS, roomOfPath } from "../../beside/beside-model";
import { handOver } from "../../open-door";
import type { FrameOwnGoal } from "../../lens/frame-own-goal";
import { isGoalPage, projectGoalHref } from "../../lens/hrefs";
import {
  flowHref,
  withReturn,
} from "../../../(admin)/sources/add/_lib/add-source-model";

/**
 * The kinds that are not records of a kind page but have the console's own
 * list page: a frame naming one opens that page. `playbook`: the Engine
 * river's line "101 more processes are started by hand, not by an automation" opens Processes
 * (founder, 18 Dec 2026: "Automations only + one line").
 */
const KIND_CONSOLE_PAGES: Readonly<Record<string, "processes">> = {
  playbook: "processes",
};

/**
 * The console page a frame's open names: a kind's own page by its slug
 * (`FRAME_OPEN_SLUG_KINDS`, frame contract 39: `/kinds/<slug>`, the address
 * the Kinds pages use, or the console's own list page for a kind that has
 * one, `KIND_CONSOLE_PAGES`), else the object's page (`objectPage`). The
 * slug was checked by `parseFrameOpen`.
 */
export function frameOpenPage(kind: string, id: string): string | null {
  if (kind === "kind") {
    const page = Object.hasOwn(KIND_CONSOLE_PAGES, id)
      ? KIND_CONSOLE_PAGES[id]
      : undefined;
    return page
      ? navHref(page)
      : `${navHref("kinds")}/${encodeURIComponent(id)}`;
  }
  return objectPage(kind, id);
}

/**
 * What a frame is told the host opens beside (`besideKinds`, frame contract
 * 64): the panel's own kinds (`BESIDE_KINDS`) a frame may name. One stable
 * value: a frame's host is built on it.
 */
export const FRAME_BESIDE_KINDS: readonly string[] = BESIDE_KINDS.filter(
  (kind) => (FRAME_OPEN_KINDS as readonly string[]).includes(kind)
);

/** What the host knows and can do; the browser's own is `browserFrameLinkEnv`. */
export interface FrameLinkEnv {
  /** The origins this console serves: its own and the pod's. */
  ownOrigins: () => readonly string[];
  /** Whether the reader acted a moment ago; `null` when the browser cannot say. */
  activated: () => boolean | null;
  /** The console page the frame is on: where "connect a source" comes back. */
  currentPath: () => string;
  /** The reader's own tab. */
  here: (href: string) => void;
  /** A new tab, opened `noopener`. */
  newTab: (href: string) => void;
  /**
   * Another site: ask the reader first, showing `link.host`, and open
   * `link.href` (origin and path only) in a new tab only on their yes
   * (security review H2: a page that read the viewer's data must not carry
   * it out through a link). The console's own confirmation, never the page's.
   */
  confirmExternal: (link: FrameExternalLink) => void;
  /**
   * Open the object beside the page instead (the beside panel,
   * `app/_lib/beside`): true when it did, false when it does not open
   * beside (switched off, a narrow window, a kind that opens as a page).
   * `asked`: the frame's open said "beside" (`placement: "side"`), without
   * which a document or a view opens as its page. Absent outside a beside
   * host: the page opens, as before.
   */
  beside?: (kind: string, id: string, asked?: boolean) => boolean;
  /**
   * The project the placing page sits in: a goal a cell opens then opens
   * inside it (`projectGoalHref`), the project's sidebar kept. Absent
   * outside a project: the object's own page.
   */
  project?: string | null;
  /**
   * The goal this frame is the Home of: its own link goes to its Progress
   * instead of opening the same Home again. Absent for any other frame.
   */
  ownGoal?: FrameOwnGoal | null;
}

/** An open the console answered by showing the object beside the page. */
export interface FrameOpenBeside {
  action: "beside";
  kind: string;
  id: string;
  href: string;
}

/**
 * The web address a frame asks for, or null. Two ways of asking, one answer:
 * a clicked link, or the cell's own `SynapWidget.navigate({type: "url", url})`.
 */
function askedLink(data: unknown): FrameNavigateMessage | null {
  const clicked = parseFrameNavigate(data);
  if (clicked) return clicked;
  const msg = parseCellFrameMessage(data);
  if (msg?.type !== "synap:navigate" || msg.target.type !== "url") return null;
  return parseFrameNavigate({
    type: FRAME_NAVIGATE_TYPE,
    href: msg.target.url,
  });
}

/**
 * One window message → what was done with it, or null when it is not a link
 * message from THIS frame. Only a message whose source is the frame's own
 * window counts: another window, an extension or the page's own `postMessage`
 * to itself is not the frame asking.
 */
export function handleFrameLink(
  event: { source: unknown; data: unknown },
  frameWindow: unknown,
  env: FrameLinkEnv
): FrameLinkAction | FrameOpenBeside | null {
  if (!frameWindow || event.source !== frameWindow) return null;
  const nav = askedLink(event.data);
  if (!nav) return null;
  const action = resolveFrameLink(nav, {
    ownOrigins: env.ownOrigins(),
    activated: env.activated(),
  });
  const own = env.ownGoal;
  if (
    own &&
    (action.action === "here" || action.action === "newTab") &&
    isGoalPage(action.href, own.goalId)
  ) {
    if (!nav.newTab) {
      own.toProgress();
      return action;
    }
    // On the console's own address: the pod's `/open` keeps no `?tab=`.
    const to = new URL(action.href);
    const progress = new URL(to.pathname, env.ownOrigins()[0] ?? to.origin);
    progress.searchParams.set("tab", "progress");
    env.newTab(progress.toString());
    return { ...action, href: progress.toString() };
  }
  if (action.action === "here") {
    // A room's page (a conversation) opens beside first, as every console
    // door does (`roomOfPath`, founder 19 Dec 2026): a cell's plain
    // `<a href="/open/channel/<id>">` is the same door as
    // `window.synap.open("channel", id)`.
    const room = roomOfPath(action.href);
    if (room && env.beside?.(room.kind, room.id)) {
      return {
        action: "beside",
        kind: room.kind,
        id: room.id,
        href: action.href,
      };
    }
    env.here(action.href);
  } else if (action.action === "newTab") env.newTab(action.href);
  else if (action.action === "external")
    env.confirmExternal({ href: action.href, host: action.host });
  return action;
}

/**
 * The "open this" intent (`window.synap.open(kind, id)`, `parseFrameOpen`):
 * beside the page when the host can (`env.beside`), else the object's
 * console page (`objectPage`, the one door content links use) in the
 * reader's own tab. The page names WHAT, the console decides WHERE. Like a
 * console link, it never opens while the browser says the reader did not
 * act. Null when it is not an open message from THIS frame, or when the
 * console has no page for it.
 */
export function handleFrameOpen(
  event: { source: unknown; data: unknown },
  frameWindow: unknown,
  env: FrameLinkEnv
): FrameLinkAction | FrameOpenBeside | null {
  if (!frameWindow || event.source !== frameWindow) return null;
  const open = parseFrameOpen(event.data);
  if (!open) return null;
  const href =
    env.project && open.surface.objectKind === "track"
      ? projectGoalHref(env.project, open.surface.objectId)
      : frameOpenPage(open.surface.objectKind, open.surface.objectId);
  if (!href) return null;
  if (env.activated() === false) {
    return { action: "ignore", reason: "not-activated" };
  }
  const { objectKind, objectId, placement } = open.surface;
  if (
    env.ownGoal &&
    objectKind === "track" &&
    objectId.toLowerCase() === env.ownGoal.goalId.toLowerCase()
  ) {
    env.ownGoal.toProgress();
    return { action: "here", href };
  }
  if (env.beside?.(objectKind, objectId, placement === "side")) {
    return { action: "beside", kind: objectKind, id: objectId, href };
  }
  env.here(href);
  return { action: "here", href };
}

/**
 * "Connect a source" (`parseFrameConnectSource`, frame contract 62): Add a
 * source, on the service the page named (else on what brings that kind),
 * coming back to this page once connected. Never without the reader's act.
 * Null when it is not that message from THIS frame.
 */
export function handleFrameConnectSource(
  event: { source: unknown; data: unknown },
  frameWindow: unknown,
  env: FrameLinkEnv
): FrameLinkAction | null {
  if (!frameWindow || event.source !== frameWindow) return null;
  const ask = parseFrameConnectSource(event.data);
  if (!ask) return null;
  if (env.activated() === false) {
    return { action: "ignore", reason: "not-activated" };
  }
  const href = withReturn(
    flowHref({
      step: ask.provider ? "service" : "grid",
      intent: ask.sourceKind,
      service: ask.provider,
    }),
    env.currentPath()
  );
  env.here(href);
  return { action: "here", href };
}

/** The origins this console serves: its own and the pod's. */
function consoleOrigins(): string[] {
  const origins = [window.location.origin];
  try {
    // Unset or malformed in a console with no pod address: only its own
    // origin is then ours, which is the safe reading.
    origins.push(new URL(podUrl()).origin);
  } catch {
    /* the console's own origin alone */
  }
  return origins;
}

/** Whether a frame's message is a link to another site, which the reader is asked about first. */
export function asksForAnotherSite(data: unknown): boolean {
  const nav = askedLink(data);
  if (!nav) return false;
  const env = { ownOrigins: consoleOrigins(), activated: true };
  return resolveFrameLink(nav, env).action === "external";
}

type UserActivation = { isActive: boolean };

/**
 * The browser's own environment for `handleFrameLink`. `confirmExternal` is
 * the host's question to the reader (`useFrameLinkDoor` shows it); its yes
 * calls `env.newTab`, a click of its own, so the browser lets the tab open.
 */
export function browserFrameLinkEnv(
  confirmExternal: (link: FrameExternalLink) => void
): FrameLinkEnv {
  return {
    confirmExternal,
    ownOrigins: consoleOrigins,
    activated: () => {
      const activation = (
        navigator as Navigator & { userActivation?: UserActivation }
      ).userActivation;
      return activation ? activation.isActive : null;
    },
    currentPath: () => `${window.location.pathname}${window.location.search}`,
    here: (href) => {
      if (!handOver(href)) window.location.assign(href);
    },
    newTab: (href) => {
      if (!handOver(href)) window.open(href, "_blank", "noopener,noreferrer");
    },
  };
}
