/**
 * The MODULE DOOR (frame contract v12): a frame asks its host for one of its
 * renderer bundle's host modules ON DEMAND, instead of carrying it in every
 * srcdoc. The first is `kit:fences` (the diagram and math engines, mermaid
 * and KaTeX, about 3.4 MB): a document frame asks for it only when a diagram
 * or an equation mounts, so a document without one pays nothing (founder, 5
 * Dec 2026; lane md-quality, decision b5617e73).
 *
 *   frame → host   `synap:module:get`  { id, name }       name: `kit:<layer>`
 *   host → frame   `synap:module`      { id, source }     the module's text
 *                                      { id, error }      why it has none
 *
 * The host answers from the renderer bundle it runs the frame with (pod
 * admin: `renderers.hostModules` with `modules`, the per-module read it
 * already uses for kit layers), never from the network on the frame's word.
 * The frame turns the text into a `blob:` module and imports it: the module
 * frame's CSP already allows `script-src blob:` (`frame.ts`); nothing is
 * loosened. A module is the bundle's own code, public to every frame of the
 * bundle; the door gives no data.
 *
 * An older host does not answer: the frame's request times out and the
 * feature that asked shows its failed state (a diagram: "didn't load", Try
 * again), never a blank block.
 *
 * From contract 48 a frame may also ask for the BASE KIT by name (`kit`,
 * `FRAME_MODULE_BASE_KIT`): a frame whose srcdoc carries no kit (a cell on a
 * self-contained layer: the document, the room) loads it to draw a saved view
 * or a catalog cell embedded in its text, live. The kit imports only the
 * React modules, from the frame's own import map, so the frame still runs
 * one React; it is the bundle's own code, already public to every frame of
 * the bundle.
 */

import { RENDERER_BUNDLE_KIT_LAYER } from "../renderables/renderer-bundle.js";

export const FRAME_MODULE_GET_TYPE = "synap:module:get" as const;
export const FRAME_MODULE_TYPE = "synap:module" as const;
/** Both messages of the door, in order (the contract's hashed shape reads them). */
export const FRAME_MODULE_MESSAGE_TYPES = [
  FRAME_MODULE_GET_TYPE,
  FRAME_MODULE_TYPE,
] as const;

/**
 * The base kit's module name (contract 48): what a frame that carries no kit
 * asks for to draw a live view or cell embed.
 */
export const FRAME_MODULE_BASE_KIT = "kit" as const;

/**
 * The first frame contract whose host serves the base kit: a frame whose
 * init `hostContract` is below it (or absent) never asks, and says the pod
 * must be updated to draw the embed here.
 */
export const FRAME_BASE_KIT_MIN_CONTRACT = 48;

/** Whether a frame may ask for a module of this name: a kit layer (`kit:<layer>`) or the base kit. */
export function isFrameModuleName(name: string): boolean {
  return name === FRAME_MODULE_BASE_KIT || RENDERER_BUNDLE_KIT_LAYER.test(name);
}

/** How long a frame waits for a module before it says so. */
export const FRAME_MODULE_TIMEOUT_MS = 30_000;

/** Frame → host: send me this host module. */
export interface FrameModuleRequest {
  type: typeof FRAME_MODULE_GET_TYPE;
  /** The frame's own id for the answer (at most 64 characters). */
  id: string;
  /** A host module of the bundle by its name: a kit layer, `kit:<layer>`, or the base kit, `kit` (contract 48). */
  name: string;
}

/** Host → frame: the module's text, or why there is none. */
export type FrameModuleAnswer =
  | { type: typeof FRAME_MODULE_TYPE; id: string; source: string }
  | { type: typeof FRAME_MODULE_TYPE; id: string; error: string };

/**
 * A module request, validated, or null: an id and a kit layer's name or the
 * base kit's (`isFrameModuleName`), nothing else. A frame is stored code the
 * host does not trust: any other name (React, the tokens, a path) is
 * dropped, whatever it claims.
 */
export function parseFrameModuleRequest(
  data: unknown
): FrameModuleRequest | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  if (msg.type !== FRAME_MODULE_GET_TYPE) return null;
  const { id, name } = msg;
  if (typeof id !== "string" || id.length === 0 || id.length > 64) return null;
  if (typeof name !== "string" || !isFrameModuleName(name)) return null;
  return { type: FRAME_MODULE_GET_TYPE, id, name };
}

/** A module answer, validated, or null (the frame's side). */
export function parseFrameModuleAnswer(
  data: unknown
): FrameModuleAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  if (msg.type !== FRAME_MODULE_TYPE || typeof msg.id !== "string") return null;
  if (typeof msg.source === "string")
    return { type: FRAME_MODULE_TYPE, id: msg.id, source: msg.source };
  if (typeof msg.error === "string")
    return { type: FRAME_MODULE_TYPE, id: msg.id, error: msg.error };
  return null;
}
