"use client";

/**
 * The command bar drawn by a renderer cell (frame contract 22,
 * `@synap-core/types/cell-bridge` `command-bar.ts`), in an overlay frame that
 * is mounted HIDDEN as soon as the bar exists (after sign-in) and kept warm:
 * ⌘K only shows it, it never waits for a boot.
 *
 *   - Its source is read through THE cell seam (`useCellDefinition`): the
 *     cell's row on the viewer's floor, or a local pack's cell
 *     (`local:<slug>:<key>`, `local-pack/`) run on the pack's own host
 *     modules. It runs in the module frame's sandbox through the same frame
 *     host as every module cell (`createModuleFrameHost`): reads go through
 *     THE frame read door as the cell's type (a local cell: as the tab's
 *     draft), stamped with the page's lens (never the cell's), and writes
 *     through the governed doors (`synap:mutate`; none for a local cell
 *     while the tab's writes are off).
 *   - Shown or hidden, it is told so with the page's context and, on a show,
 *     the words the opening was handed (`synap:command-bar`, its `query`) and
 *     pod admin's own pages the viewer may open (its `pages`, frame contract
 *     41, `host-pages.ts`) and its items (its `items`, frame contract 59,
 *     `host-items.ts`): a pick comes back as `synap:command-bar:item`, run
 *     by the host only for an id of the last show; it
 *     asks to close with `synap:command-bar:dismiss`, and ⌘K inside it
 *     closes it too. An object it opens (`synap:navigate`,
 *     `synap:surface:open`, through the frame link door) closes it.
 *   - Escape on the overlay, or a click outside the bar, closes it.
 *   - It may ask the pod AI (frame contract 53, `chat.send` with
 *     `newConversation`): when its installed row declares `chat.send`, its
 *     turn messages go to the turn relay (`use-frame-turn.ts`), which sends
 *     each question AS THE PERSON as a NEW conversation in the page's space
 *     and project (pod-wide on a page with no space) and relays the turn
 *     back; the pod's `start` event names the room it made, and the cell may
 *     keep talking there. A cell that breaks the turn contract fails the bar
 *     (pod admin's own bar opens instead).
 *   - It reports `ready` once the cell says so, and `failed` when the cell
 *     cannot START (no source, no host modules, refused, an error before it
 *     is ready, or no word in time): the host then opens pod admin's own bar
 *     instead. A failed boot is never shown as an empty bar. An error the
 *     cell reports once it is ready stays inside it (it draws its own failed
 *     rows): the bar it started stays the bar.
 */

import {
  buildCellModuleFrameSrcdoc,
  commandBarDictatedMessage,
  commandBarMessage,
  isCommandBarDismiss,
  parseCommandBarDictate,
  parseCommandBarItem,
  parseFrameHotkey,
  postToFrame,
  FRAME_NAVIGATE_TYPE,
  FRAME_SURFACE_OPEN_TYPE,
  cellMaySendPersonOp,
  type CellBridgeTarget,
  type CommandBarContext,
  type CommandBarDictatedReason,
  type CommandBarHostItem,
  type CommandBarPage,
} from "@synap-core/types/cell-bridge";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "next-themes";
import { trpc } from "../../../lib/trpc";
import { useConsoleLocale } from "../../../lib/i18n/locale-provider";
import { personThemeFrameCss } from "../../../lib/theme-frame";
import { useThemeFrameCss } from "../../../lib/use-theme-frame-css";
import { moduleCellSource } from "../object/content/markdown-model";
import { useHostModules } from "../object/content/use-host-modules";
import {
  localCellFrameHost,
  useCellDefinition,
} from "../object/content/local-pack/local-pack-provider";
import {
  FRAME_START_TIMEOUT_MS,
  ModuleSandbox,
  createModuleFrameHost,
  moduleFrameRefusal,
  moduleFrameStatusOf,
} from "../object/content/module-frame";
import { useFrameLinkDoor } from "../object/content/frame-link-door";
import { useFrameModuleDoor } from "../object/content/frame-module-door";
import {
  newConversationTargetFor,
  useFrameTurn,
} from "../object/content/use-frame-turn";
import { frameT } from "../object/content/frame-copy";
import { asksForAnotherSite } from "../object/content/html-frame-links";
import { useCommandBarHost } from "./command-bar-host";
import { rememberCommandBarParts } from "./command-bar-warmup";
import { useDictation } from "./input-extras";
import { dictationReason } from "./voice-model";

/**
 * Where the bar sits, open: the overlay over the page and the box the cell
 * draws in. Shared with the field drawn while the cell starts
 * (`CommandBarStarting`), so the hand-over to the cell does not move. The
 * approved prototype's scrim (the page's own background at 55%, a 2px blur),
 * 9vh from the top, 640px wide.
 */
export const COMMAND_BAR_OVERLAY_CLASS =
  "fixed inset-0 z-[60] flex items-start justify-center bg-[color:color-mix(in_srgb,var(--synap-background)_55%,transparent)] backdrop-blur-[2px] pt-[9vh]";
export const COMMAND_BAR_BOX_CLASS = "relative w-[min(640px,92vw)]";
/**
 * The same two where the bar is the whole page (`command-bar-host.ts`): no
 * scrim, no top offset, and under the host's own question (`z-50`).
 */
export const COMMAND_BAR_BARE_OVERLAY_CLASS =
  "fixed inset-0 z-40 flex items-start justify-center";
export const COMMAND_BAR_BARE_BOX_CLASS = "relative w-full max-w-[640px]";

/** The bar's height until the cell says its own, and the most it takes. */
export const COMMAND_BAR_INITIAL_HEIGHT = 440;
export const COMMAND_BAR_MAX_VIEWPORT = 0.72;

/**
 * The height the bar gets of what its cell asked. `room` is the window it is
 * laid over; for a window that follows the bar it is the SCREEN: a share of
 * its own height would make both shrink at every answer.
 */
export function commandBarHeight(asked: number, room: number): number {
  return Math.max(
    120,
    Math.min(asked, Math.round(room * COMMAND_BAR_MAX_VIEWPORT))
  );
}

/** Most the desktop app's window needs for a bar that says no height. */
export const COMMAND_BAR_WINDOW_HEIGHT = 640;

export type CommandBarFrameState = "starting" | "ready" | "failed";

/**
 * Whether a window message from THIS frame closes the bar: its dismiss, its
 * ⌘K (the bar is open: the chord closes it), or an object it opened. Only
 * this frame's window at the sandbox's opaque origin is heard.
 */
export function closesCommandBar(
  event: { source: unknown; origin: string; data: unknown },
  frameWindow: CellBridgeTarget | null
): boolean {
  if (!frameWindow || event.source !== frameWindow) return false;
  if (event.origin !== "null") return false;
  if (isCommandBarDismiss(event.data)) return true;
  if (parseFrameHotkey(event.data)) return true;
  const type =
    event.data && typeof event.data === "object"
      ? (event.data as { type?: unknown }).type
      : undefined;
  return type === FRAME_NAVIGATE_TYPE || type === FRAME_SURFACE_OPEN_TYPE;
}

// The reason code a failed dictation tells the cell lives in `voice-model.ts`
// (a module frame's dictation tells the same, `use-frame-dictation`).
export { dictationReason };

export function CommandBarFrame({
  cellKey,
  open,
  query: handedQuery = "",
  pages,
  items,
  onItem,
  context,
  onClose,
  onState,
}: {
  cellKey: string;
  /** Shown now. */
  open: boolean;
  /**
   * The words this opening was handed (Home's pill), told to the cell with
   * the show (`synap:command-bar` `query`, frame contract 38): it opens with
   * them typed. Empty: it opens empty.
   */
  query?: string;
  /**
   * Pod admin's own pages the viewer may open from this page (`hostPages`),
   * told to the cell with the show (`synap:command-bar` `pages`, frame
   * contract 41).
   */
  pages?: readonly CommandBarPage[];
  /**
   * Pod admin's own places and actions (`hostItems`), told to the cell with
   * the show (`items`, frame contract 59).
   */
  items?: readonly CommandBarHostItem[];
  /** Runs one of them: called only with an id of the last show. */
  onItem?: (id: string) => void;
  /** The page the person is on: told to the cell, and the lens of its reads. */
  context: CommandBarContext;
  onClose: () => void;
  onState: (state: CommandBarFrameState) => void;
}) {
  const utils = trpc.useUtils();
  const client = utils.client;
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [status, setStatus] = useState<CommandBarFrameState>("starting");
  const host = useCommandBarHost();
  const app = host?.app ?? null;
  const appRef = useRef(app);
  appRef.current = app;
  const away = host?.away ?? false;
  // What the cell asked last; how much of it fits is read as it is drawn.
  const [asked, setAsked] = useState<number | null>(null);
  const height =
    asked === null
      ? COMMAND_BAR_INITIAL_HEIGHT
      : commandBarHeight(
          asked,
          app ? window.screen.availHeight : window.innerHeight
        );
  useEffect(() => {
    if (open) app?.size(height);
  }, [open, app, height]);
  const dictated = useRef<string | null>(null);
  const dictating = useRef(false);
  const { resolvedTheme } = useTheme();
  const theme: "light" | "dark" = resolvedTheme === "dark" ? "dark" : "light";
  const themeCss = useThemeFrameCss();
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const locale = useConsoleLocale();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const openRef = useRef(open);
  openRef.current = open;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onItemRef = useRef(onItem);
  onItemRef.current = onItem;
  // Read at each show, never a reason to post one again: a second show while
  // open would wipe what is typed.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // The ids of the last show: the only ones the frame may pick.
  const sentItemIds = useRef<ReadonlySet<string>>(new Set<string>());

  // Dictation (frame contract 52): the cell's sandbox cannot record, so the
  // host does, through the same hook as the host bar and the pod's one door.
  // The door is asked once the cell is warm (kept 10 minutes), so a show can
  // say whether the mic is there. Only the open bar records.
  const voice = useDictation({
    onText: (said) => {
      dictated.current = said;
    },
    active: status === "ready",
  });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const dictationAvailable = voice.shown;
  const dictationAvailableRef = useRef(dictationAvailable);
  dictationAvailableRef.current = dictationAvailable;
  const tell = (
    state: "idle" | "listening" | "transcribing" | "error",
    extra?: { text?: string; reason?: CommandBarDictatedReason }
  ) => {
    const frame = frameRef.current?.contentWindow;
    if (frame) postToFrame(frame, commandBarDictatedMessage(state, extra));
  };
  const tellRef = useRef(tell);
  tellRef.current = tell;

  // The pod's cell, or a local pack's (`local:<slug>:<key>`): the seam.
  const query = useCellDefinition(cellKey);
  const source = useMemo(() => moduleCellSource(query.data), [query.data]);
  // The kit layers it reaches (frame contract 26) are read from its code; a
  // local cell's from the local pack's own set.
  const modules = useHostModules(
    source !== null,
    source?.code ?? "",
    query.local?.modules ?? null
  );
  // A local cell reads as the tab's draft and writes nothing while the
  // tab's writes are off; by value, so a render never rebuilds the host.
  const draftId = query.local?.draftId ?? null;
  const localReadOnly = query.local?.readOnly ?? false;
  const localHost = useMemo(
    () =>
      localCellFrameHost(
        draftId === null ? null : { draftId, readOnly: localReadOnly }
      ),
    [draftId, localReadOnly]
  );
  const ready = modules.state === "ready" ? modules : null;
  const refusal = useMemo(
    () =>
      source && ready
        ? moduleFrameRefusal(source.code, ready.modules, source.deps)
        : null,
    [source, ready]
  );
  // Nothing pod admin can run: the cell's read failed, it is not a module,
  // the bundle's modules are missing or failed, or the frame refuses it.
  const unusable =
    !!query.error ||
    (!query.isLoading && source === null) ||
    modules.state === "failed" ||
    modules.state === "none" ||
    refusal !== null;

  // Built once per cell: the theme is posted to the running frame after.
  const srcDoc = useMemo(
    () =>
      source && ready && !refusal
        ? buildCellModuleFrameSrcdoc({
            code: source.code,
            language: "react",
            theme: themeRef.current,
            externalHosts: source.externalHosts ?? [],
            hostModules: ready.modules,
            // The person's theme over the host's tokens (`frameTokensWithBrand`).
            themeCss: personThemeFrameCss(),
            // Its ⌘K closes the bar (`closesCommandBar`).
            hotkeys: true,
          })
        : "",
    [source, ready, refusal]
  );
  const live = srcDoc !== "" && status !== "failed";
  // The bar speaks for the person with ONE op (`send_line`, frame contract 72),
  // and only when its INSTALLED row declares it, which only a renderer bundle
  // from Synap may store. A local pack's cell never does: its code is not the
  // pod's verified bundle. No other person-gesture op is ever allowed here.
  const maySend = !query.local && cellMaySendPersonOp(query.data, "send_line");
  const lensKey = context.workspaceId ?? "";
  const projectKey = context.projectId ?? "";

  // Its questions to the pod AI: a new conversation each, in the page's lens
  // (`newConversationTargetFor`; none unless its row declares `chat.send`).
  const turnTarget = useMemo(
    () =>
      newConversationTargetFor(query.data, cellKey, {
        workspaceId: lensKey || null,
        projectId: projectKey || null,
      }),
    [query.data, cellKey, lensKey, projectKey]
  );
  const liveTurn = useFrameTurn({
    target: turnTarget,
    frame: () => frameRef.current?.contentWindow ?? null,
    active: live,
    run: 0,
  });
  const turnGateRef = useRef(liveTurn.gate);
  turnGateRef.current = liveTurn.gate;
  const turnEnded = liveTurn.end !== null;
  useEffect(() => {
    if (turnEnded) setStatus("failed");
  }, [turnEnded]);

  useEffect(() => {
    if (unusable) setStatus("failed");
  }, [unusable]);
  useEffect(() => {
    onState(status);
  }, [status, onState]);
  // The parts of a bar that started, for the next page load to ask at once.
  const kitLayers = ready?.modules.kitLayers;
  useEffect(() => {
    if (status !== "ready") return;
    rememberCommandBarParts({
      cellKey,
      kitLayers: Object.keys(kitLayers ?? {}),
    });
  }, [status, cellKey, kitLayers]);

  // The bridge: the same frame host as every module cell, as the cell's
  // type, in the page's lens (a project page: the project, in its own space,
  // as every project frame). A new page rebuilds the host, never the frame.
  useEffect(() => {
    if (!live) return;
    const host = createModuleFrameHost({
      frameWindow: () => frameRef.current?.contentWindow ?? null,
      client,
      lens: { workspaceId: lensKey || null, projectId: projectKey || null },
      identity: { typeKey: cellKey },
      // The bar may search pod-wide ("Elsewhere in your pod", frame contract
      // 39): only this host honours the frame's ask; the pod checks the cell.
      podLens: true,
      ...(maySend ? { acts: ["send_line"] as const } : {}),
      ...(localHost.readSurface ? { readSurface: localHost.readSurface } : {}),
      ...(localHost.readOnly ? { readOnly: true } : {}),
      theme: () => themeRef.current,
      locale: () => localeRef.current,
      // Only a failed START falls back: once ready, an error the cell
      // reports (a read it could not make) is its own to draw.
      onStatus: (s) =>
        setStatus((current) =>
          moduleFrameStatusOf(s) === "ready" || current === "ready"
            ? "ready"
            : "failed"
        ),
      onResize: setAsked,
    });
    const onMessage = (event: MessageEvent) => {
      const frame = (frameRef.current?.contentWindow ??
        null) as CellBridgeTarget | null;
      // A turn message from THIS frame's window (opaque origin) goes to its
      // turn relay; every other message to the bridge.
      const turnGate = turnGateRef.current;
      const fromFrame =
        !!frame && event.source === frame && event.origin === "null";
      if (turnGate && fromFrame && turnGate.receive(event.data)) return;
      void host(event);
      if (openRef.current && fromFrame) {
        const pick = parseCommandBarItem(event.data, sentItemIds.current);
        if (pick) onItemRef.current?.(pick.id);
      }
      // In a window of its own the bar stays under the question another site
      // asks first: closed, it would take the question away with it.
      if (
        openRef.current &&
        closesCommandBar(event, frame) &&
        !(appRef.current && asksForAnotherSite(event.data))
      )
        onCloseRef.current();
      // Its dictate request: this frame's window only, and only while the
      // bar is open (a hidden bar never records).
      if (frame && event.source === frame && event.origin === "null") {
        const ask = parseCommandBarDictate(event.data);
        if (!ask || !openRef.current) return;
        if (ask.action === "start") {
          if (!dictationAvailableRef.current) {
            tellRef.current("error", { reason: "unavailable" });
            return;
          }
          dictating.current = true;
          dictated.current = null;
          voiceRef.current.start();
        } else if (ask.action === "stop") voiceRef.current.stop();
        else {
          dictating.current = false;
          voiceRef.current.cancel();
          tellRef.current("idle");
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [live, client, cellKey, lensKey, projectKey, localHost, maySend]);

  // A cell that never says it is ready failed: the host's own bar opens.
  useEffect(() => {
    if (!live || status !== "starting") return;
    const timer = setTimeout(
      () => setStatus((s) => (s === "starting" ? "failed" : s)),
      FRAME_START_TIMEOUT_MS
    );
    return () => clearTimeout(timer);
  }, [live, status]);

  // The link door (an object it opens) and the module door (a kit layer on
  // demand), as for every module frame.
  const linkDoor = useFrameLinkDoor(frameRef, live, 0);
  useFrameModuleDoor(frameRef, live, 0);

  // The dictation's phases, told to the cell as they happen; at the end the
  // words (idle + text) or a reason code (error). A recording nobody asked
  // for is never reported.
  const { phase: voicePhase, problem: voiceProblem } = voice;
  useEffect(() => {
    if (!dictating.current) return;
    if (voicePhase === "listening") tellRef.current("listening");
    else if (voicePhase === "writing") tellRef.current("transcribing");
    else if (voicePhase === "idle") {
      dictating.current = false;
      const text = dictated.current;
      dictated.current = null;
      if (text) tellRef.current("idle", { text });
      else if (voiceProblem)
        tellRef.current("error", { reason: dictationReason(voiceProblem) });
      else tellRef.current("idle");
    }
  }, [voicePhase, voiceProblem]);

  // Hidden or dismissed: the microphone stops and nothing is sent. So it
  // does while the window is away, where the cell, still open, is told.
  useEffect(() => {
    if (open && !away) return;
    if (open && dictating.current) tellRef.current("idle");
    dictating.current = false;
    dictated.current = null;
    voiceRef.current.cancel();
  }, [open, away]);

  // Shown or hidden: the cell is told, with the page it is on and, on a
  // show, the words it was handed and the host's pages.
  const contextKey = JSON.stringify(context);
  const pagesKey = JSON.stringify(pages ?? []);
  useEffect(() => {
    if (status !== "ready") return;
    const frame = frameRef.current?.contentWindow;
    if (!frame) return;
    const message = commandBarMessage(
      open,
      JSON.parse(contextKey),
      handedQuery,
      JSON.parse(pagesKey),
      dictationAvailableRef.current ? "available" : "unavailable",
      itemsRef.current
    );
    if (open)
      sentItemIds.current = new Set((message.items ?? []).map((i) => i.id));
    postToFrame(frame, message);
    if (open) frameRef.current?.focus({ preventScroll: true });
  }, [open, status, contextKey, handedQuery, pagesKey]);

  useEffect(() => {
    const frame = frameRef.current?.contentWindow;
    if (frame && status === "ready")
      postToFrame(frame, { type: "synap:theme", theme, themeCss });
  }, [theme, themeCss, status]);

  // Escape while focus is on the overlay itself (inside the frame, the cell
  // handles it and asks to close).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // The dialog is modal: Tab that leaves the frame (its last control, or
  // Shift+Tab from its first) lands on a guard around it and goes back into
  // the frame, never to the page behind.
  const backIntoFrame = () => frameRef.current?.focus({ preventScroll: true });
  const guard = (edge: "start" | "end") =>
    open && srcDoc ? (
      <span
        tabIndex={0}
        data-focus-guard={edge}
        className="absolute h-px w-px overflow-hidden opacity-0 outline-none"
        onFocus={backIntoFrame}
      />
    ) : null;

  const label = frameT()("commandBar.label");
  return (
    <>
      <div
        data-command-bar-frame={open ? "open" : "warm"}
        aria-hidden={open ? undefined : true}
        className={
          open
            ? host
              ? COMMAND_BAR_BARE_OVERLAY_CLASS
              : COMMAND_BAR_OVERLAY_CLASS
            : "pointer-events-none fixed left-0 top-0 h-px w-px overflow-hidden opacity-0"
        }
        onMouseDown={(e) => {
          if (open && e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role={open ? "dialog" : undefined}
          aria-modal={open ? true : undefined}
          aria-label={label}
          // Placement only: the cell draws its own surface (field, list,
          // card). A card here too drew a box around the palette's own
          // (founder, 11 Dec 2026). Width for a one-list palette.
          className={host ? COMMAND_BAR_BARE_BOX_CLASS : COMMAND_BAR_BOX_CLASS}
        >
          {guard("start")}
          {srcDoc && (
            <ModuleSandbox
              frameRef={frameRef}
              title={label}
              srcDoc={srcDoc}
              height={height}
              bare
              hidden={!open}
            />
          )}
          {guard("end")}
        </div>
      </div>
      {linkDoor}
    </>
  );
}
