"use client";

import { createContext } from "react";
import type { EmbedAskRead } from "./ask-embed-model";
import type { DocumentImageAsk, DocumentImageRead } from "./use-document-image";
import type {
  EmbedCellInstanceRead,
  EmbedCellRead,
  EmbedEntityRead,
  ObjectRefRead,
} from "./markdown-model";

/**
 * What the page around a body lends its embeds: how to read a record or a
 * cell on the viewer's own floor. The
 * renderer stays a pure drawing of its source — without a provider an entity
 * card names its kind only, a cell is its chip, a reference shows its own
 * words, and nothing asks the pod (tests, a surface with no reader).
 */
export interface EmbedHost {
  /** A hook: called once per entity card, unconditionally. */
  useEntity: (id: string) => EmbedEntityRead;
  /** A hook: called once per block cell embed that names a key. */
  useCell?: (cellKey: string) => EmbedCellRead;
  /**
   * A hook: called once per cell embed that names only an instance — its
   * name and type, on the viewer's own floor. Without it the embed is a
   * chip the directive alone names ("Card").
   */
  useCellInstance?: (instanceId: string) => EmbedCellInstanceRead;
  /**
   * A hook: called once per reference in prose (a marker or a bare id) —
   * what the id is, its name and its kind, on the viewer's own floor.
   * Without it a marker shows its label or its kind's noun, a bare id its text.
   */
  useObjectRef?: (id: string) => ObjectRefRead;
  /**
   * A hook: called once per `synap-ask` embed — the session's question, on
   * the viewer's own floor. Without it the embed is a door to its session.
   */
  useAsk?: (sessionId: string, slot: string) => EmbedAskRead;
  /**
   * A hook: called for each image in the text (`document-image.tsx`), read by
   * the pod on the viewer's own floor. Without it an image is only named.
   */
  useImage?: (src: string, ask: DocumentImageAsk) => DocumentImageRead;
  /** The stored document this body is, when it is one. */
  documentId?: string | null;
}

export const EmbedHostContext = createContext<EmbedHost | null>(null);

/**
 * What ONE body (a document, a prose field) lends the embeds drawn in it:
 *   mayFrameEntity  whether this entity embed may run its card in a module
 *                   frame (the body's cap, `entityFrameNodes`); the others
 *                   draw their identity card
 *   busy            a frame is loading: the body's single status region says
 *                   so while any is (call on mount, the returned function on
 *                   unmount), so skeletons never announce one by one
 * Without it (an embed drawn alone) a card may frame and a skeleton is its
 * own status region.
 */
export interface EmbedBody {
  mayFrameEntity: (node: object) => boolean;
  busy: () => () => void;
}

export const EmbedBodyContext = createContext<EmbedBody | null>(null);
