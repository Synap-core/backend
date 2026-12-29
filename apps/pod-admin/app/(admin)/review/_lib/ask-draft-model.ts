/**
 * Which waiting document change a question is about, so the person sees the
 * draft they are deciding on. Pure; `ask-draft.tsx` reads and draws.
 *
 *   a document the ask SHOWS (`ask.show`: what the person should look at)
 *       any text change waiting on it, the asker's own first;
 *   a document the asker only READ (`ask.lookedAt`, provenance)
 *       a change the SAME asker filed, else nothing: another's draft on a
 *       page the asker merely read is not what is asked.
 */

import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import {
  documentChanges,
  type DocumentChange,
} from "../../../_lib/object/content/document-changes-model";
import {
  oldestFirst,
  type PendingChange,
} from "../../../_lib/object/proposed/proposed-changes-model";
import type { AskSlot } from "./ask-detail";

export interface AskDraftDocument {
  id: string;
  /** Its name, as the pod resolved it for this reader. */
  title: string;
  /** The ask shows it to the person, not only cites it. */
  shown: boolean;
}

interface NamedRef {
  kind: string;
  id: string;
  title?: string;
}

/** The documents whose waiting change this ask may be about, once each. */
export function askDraftDocuments(
  slot: Pick<AskSlot, "ask" | "askerId">
): AskDraftDocument[] {
  const ask = slot.ask as {
    show?: readonly NamedRef[] | null;
    lookedAt?: readonly NamedRef[] | null;
  } | null;
  const out = new Map<string, AskDraftDocument>();
  const add = (refs: readonly NamedRef[], shown: boolean) => {
    for (const ref of refs) {
      if (ref.kind !== "document" || out.has(ref.id)) continue;
      out.set(ref.id, {
        id: ref.id,
        title: ref.title?.trim() || resolveObjectNoun("document"),
        shown,
      });
    }
  };
  add(ask?.show ?? [], true);
  // With no known asker, none of the changes can be told to be theirs.
  if (slot.askerId) add(ask?.lookedAt ?? [], false);
  return [...out.values()];
}

export interface AskDraft {
  change: PendingChange;
  /** The request's own data (its ops, the revision it was drafted on). */
  payload: unknown;
  regions: DocumentChange[];
  /** Other text changes waiting on the same document. */
  others: number;
}

/** The change to draw for one document, from its waiting list; null = none. */
export function askDraftOf(
  document: AskDraftDocument,
  askerId: string | null | undefined,
  waiting: readonly PendingChange[]
): AskDraft | null {
  const edits = oldestFirst(waiting).flatMap((change) => {
    if (change.targetType !== "document" || change.targetId !== document.id)
      return [];
    const payload = change.request?.data ?? change.data;
    const regions = documentChanges(payload);
    return regions ? [{ change, payload, regions }] : [];
  });
  const own = edits.find((e) => !!askerId && e.change.agentUserId === askerId);
  const drawn = own ?? (document.shown ? edits[0] : undefined);
  return drawn ? { ...drawn, others: edits.length - 1 } : null;
}
