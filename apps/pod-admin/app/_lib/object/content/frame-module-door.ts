"use client";

/**
 * The host half of the MODULE DOOR (frame contract v12,
 * `@synap-core/types/cell-bridge` `frame-modules.ts`): a running module frame
 * asks for one of its bundle's kit layers on demand (`synap:module:get`), and
 * the console answers with the layer's text (`synap:module`), read through
 * the manifest and the page's shared downloads it already uses for kit
 * layers (`host-module-fetch.ts`, decision a2e3315c: the module at its
 * immutable URL, kept by the browser). The first layer asked this way is `kit:fences`, the
 * diagram and math engines a document frame loads only when a diagram or an
 * equation is on the page (founder, 5 Dec 2026; decision b5617e73). From
 * frame contract 48 a frame that carries no kit (the document, the room) may
 * also ask for the base kit (`kit`) to draw a saved view or a catalog cell
 * embedded in its text.
 *
 * When the caller knows the set the frame runs on (`setSha256`), an answer
 * from another set (the bundle was replaced meanwhile) is an error, never a
 * module of another build. Only this frame's own window is answered, on its
 * reply port (`postToFrame`).
 */

import { useEffect, type RefObject } from "react";
import {
  FRAME_MODULE_TYPE,
  parseFrameModuleRequest,
  postToFrame,
  type CellBridgeTarget,
  type FrameModuleAnswer,
} from "@synap-core/types/cell-bridge";
import { trpc } from "../../../../lib/trpc";
import {
  fetchHostModule,
  manifestFromWire,
  readHostModulesFromManifest,
} from "./host-module-fetch";

/** The per-module read: the set's sha and the asked modules' sources. */
export type ReadHostModule = (
  name: string
) => Promise<{ setSha256?: unknown; modules?: unknown } | null | undefined>;

/** Words a frame gets back (developer-facing: the frame shows its own failed state). */
export const MODULE_DOOR_ERRORS = {
  missing: (name: string) => `This renderer bundle has no ${name} module.`,
  otherSet: "The renderer bundle changed since this frame started. Reload it.",
  failed: (why: string) => `The module could not be read: ${why}`,
} as const;

/**
 * The answer to one module request. Pure of React and of `window`: tests pass
 * a fake read.
 */
export async function answerModuleRequest(
  id: string,
  name: string,
  setSha256: string | null,
  read: ReadHostModule
): Promise<FrameModuleAnswer> {
  try {
    const answer = await read(name);
    if (setSha256 && answer?.setSha256 !== setSha256) {
      return {
        type: FRAME_MODULE_TYPE,
        id,
        error: MODULE_DOOR_ERRORS.otherSet,
      };
    }
    const modules =
      answer?.modules && typeof answer.modules === "object"
        ? (answer.modules as Record<string, unknown>)
        : {};
    const entry = modules[name];
    const source =
      typeof entry === "string"
        ? entry
        : entry &&
            typeof entry === "object" &&
            typeof (entry as { source?: unknown }).source === "string"
          ? (entry as { source: string }).source
          : null;
    if (!source)
      return {
        type: FRAME_MODULE_TYPE,
        id,
        error: MODULE_DOOR_ERRORS.missing(name),
      };
    return { type: FRAME_MODULE_TYPE, id, source };
  } catch (err) {
    // raw-detail: answered to the sandboxed renderer's code, not drawn
    const why = err instanceof Error ? err.message : String(err);
    return {
      type: FRAME_MODULE_TYPE,
      id,
      error: MODULE_DOOR_ERRORS.failed(why),
    };
  }
}

/**
 * One module through the set's manifest and the page's shared downloads:
 * the manifest names the module's sha, the download is the one every frame
 * of the page shares. A manifest that is not one, or a failed download,
 * throws (the frame gets the error, never an empty module).
 */
export async function readModuleThroughManifest(
  name: string,
  readManifest: () => Promise<unknown>,
  fetchModule: (sha256: string) => Promise<string> = (sha) =>
    fetchHostModule(sha)
): Promise<{ setSha256: string; modules: Record<string, string> }> {
  const manifest = manifestFromWire(await readManifest());
  if (!manifest) {
    throw new Error("The pod answered no usable renderer module list.");
  }
  return readHostModulesFromManifest(manifest, [name], fetchModule);
}

/**
 * One window message → the answer posted to this frame, or false when it is
 * not a module request from THIS frame's window.
 */
export function handleFrameModuleRequest(
  event: { source: unknown; data: unknown },
  frameWindow: CellBridgeTarget | null,
  setSha256: string | null,
  read: ReadHostModule,
  post: (
    frame: CellBridgeTarget,
    message: FrameModuleAnswer
  ) => void = postToFrame
): boolean {
  if (!frameWindow || event.source !== frameWindow) return false;
  const request = parseFrameModuleRequest(event.data);
  if (!request) return false;
  void answerModuleRequest(request.id, request.name, setSha256, read).then(
    (answer) => post(frameWindow, answer)
  );
  return true;
}

/**
 * Answers this frame's module requests while `live`. The set is not pinned
 * here (the frame does not hold its sha): a layer asked on demand imports
 * nothing of the set (`kit:fences` is self-contained), so a layer of a newer
 * build cannot mix two Reacts or two kits. The base kit (contract 48) imports
 * only the React modules, from the frame's own import map, so it runs on the
 * frame's one React; it is asked only by a frame that carries no kit. Its
 * limit: a pack replaced between the frame's start and the ask hands the
 * newer kit to the older frame (same React unless the pack moved React).
 */
export function useFrameModuleDoor(
  frameRef: RefObject<HTMLIFrameElement | null>,
  live: boolean,
  run: number,
  /** The pack the frame's cell belongs to; absent: the default pack. */
  bundleSlug?: string
): void {
  const utils = trpc.useUtils();
  useEffect(() => {
    if (!live) return;
    const read: ReadHostModule = (name) =>
      readModuleThroughManifest(name, () =>
        utils.renderers.hostModuleManifest.fetch(
          bundleSlug ? { bundleSlug } : undefined,
          { staleTime: Infinity }
        )
      );
    const onMessage = (event: MessageEvent) => {
      const frame = (frameRef.current?.contentWindow ??
        null) as CellBridgeTarget | null;
      handleFrameModuleRequest(event, frame, null, read);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameRef, live, run, utils, bundleSlug]);
}
