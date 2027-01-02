/**
 * WHERE on an object an ask was asked (a question in a document's margin, an
 * ask block in its body). SERVER-STAMPED on the slot (`ExpectedOutput.anchor`),
 * never authored by a client: the same shape a comment thread's anchor has.
 */
import type { CommentLocator } from "../comment-anchor/index.js";

export type SlotAnchor =
  | {
      kind: "document";
      documentId: string;
      /** The heading the passage sits under, by text and occurrence. */
      blockRef?: { kind: "heading"; text: string; occurrence: number };
      quote?: string;
      offset?: { start: number; end: number };
      revision?: number;
      screenshot?: string;
    }
  | {
      kind: "entity";
      entityId: string;
      field?: string;
      locator?: CommentLocator;
    }
  | { kind: "view"; viewId: string; screenshot?: string };

/** The card's way back to the passage it was asked on. */
export interface AskAbout {
  kind: "document" | "entity";
  id: string;
  heading: string | null;
  quote: string | null;
}

export function askAboutOf(
  anchor: SlotAnchor | null | undefined
): AskAbout | null {
  if (anchor?.kind === "document") {
    return {
      kind: "document",
      id: anchor.documentId,
      heading: anchor.blockRef?.text ?? null,
      quote: anchor.quote ?? null,
    };
  }
  if (anchor?.kind === "entity") {
    return {
      kind: "entity",
      id: anchor.entityId,
      heading: anchor.field ?? null,
      quote: null,
    };
  }
  return null;
}
