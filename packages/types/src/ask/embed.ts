/**
 * What a `:::synap-ask{sessionId slot}` embed knows about its question, from
 * the viewer's own `focusSessions.get`. PURE and shared: pod admin, the
 * browser, web and relay all read the embed through this one model, so no
 * surface re-derives slot resolution, the read states or the receipt rules.
 * A slot is found as the answer door finds it (key first across every slot,
 * then trimmed + casefolded label), and the matched slot's KEY is what the
 * card answers with (`expectedLabel`).
 *
 * No direct bare imports, no React, no Intl, no regex lookbehind (relay runs
 * on Hermes).
 * What a surface still owns is its own arrangement of the card: it builds the
 * card with `askCardView(askCardSlotOf(open.source), { sessionId, now })`.
 */
import { deriveSlotKeys, normalizeSlotLabel } from "../units/outcome.js";
import {
  CRITERION_SLOT_KIND,
  isCriterionGradeAsk,
} from "../focus-sessions/criterion-slot.js";
import { askSlotStanding, type AskCardSlotSource } from "./card.js";
import type { Ask } from "./index.js";
// The code's TYPE only: its module carries the bridge's op tables.
import type { CellBridgeErrorCode } from "../cell-bridge/error-codes.js";
import { noPodAnswered } from "../cell-bridge/no-answer.js";

/**
 * The read errors that mean "this question is not yours to see": hidden, not
 * failed. UNAUTHORIZED is deliberately absent: a signed-out reader is a failed
 * read (re-auth), never "not available".
 */
export const ASK_EMBED_HIDDEN_CODES: ReadonlySet<string> = new Set([
  "NOT_FOUND",
  "FORBIDDEN",
  "BAD_REQUEST",
]);

/**
 * Why a question could not be read, when the failure said so: the sign-in
 * ended, too much was asked at once, the pod did not answer, or the page
 * drawing it may not read questions. Absent: any other failure.
 */
export type AskReadFailure = "signed-out" | "busy" | "unreachable" | "blocked";

const FAILURE_OF: Partial<Record<CellBridgeErrorCode, AskReadFailure>> = {
  UNAUTHORIZED: "signed-out",
  TOO_MANY_REQUESTS: "busy",
  UNREACHABLE: "unreachable",
  FRAME_READ_UNDECLARED: "blocked",
};

/** The code a failed read carries: typed by a frame's host, or the pod's own. */
function readErrorCode(error: unknown): string | null {
  const data = (
    error as { data?: { code?: unknown; reasonCode?: unknown } } | null
  )?.data;
  // It rides a FORBIDDEN, and must stay loud (`cellBridgeErrorCode`).
  if (data?.reasonCode === "FRAME_READ_UNDECLARED")
    return "FRAME_READ_UNDECLARED";
  if (typeof data?.code === "string") return data.code;
  return noPodAnswered(error) ? "UNREACHABLE" : null;
}

/** The failed line's catalog key (`askEmbedCopy`): the reason, else the plain one. */
export function askFailedLine(read: { why?: AskReadFailure }) {
  return read.why ? (`failed.${read.why}` as const) : "failed.line";
}

/** The embed's reference, or null when it names nothing. */
export function askEmbedRef(
  ref: Record<string, string | undefined>
): { sessionId: string; slot: string } | null {
  const sessionId = ref.sessionId?.trim();
  const slot = ref.slot?.trim();
  return sessionId && slot ? { sessionId, slot } : null;
}

/**
 * A question that was WRITTEN but never sent: a `:::synap-ask` whose props
 * carry an `ask` and that names neither `sessionId` nor `slot` (an unfiled
 * definition, the same test the markdown reader's `missing-ref` diagnostic
 * makes). A reader explains it instead of calling it broken; one that names
 * only one of the two stays a broken reference (null here). `question` is
 * what the card would ask: a confirm's own `prompt`, else the definition's
 * `label` (its heading), else null (the author's prose says it).
 */
export function askEmbedUnfiled(
  ref: Record<string, string | undefined>,
  props: Record<string, unknown> | undefined
): { question: string | null } | null {
  if (ref.sessionId?.trim() || ref.slot?.trim()) return null;
  if (!props || !("ask" in props)) return null;
  const ask = props.ask;
  const prompt =
    ask && typeof ask === "object" && !Array.isArray(ask)
      ? (ask as Record<string, unknown>).prompt
      : undefined;
  const words = [prompt, props.label]
    .map((w) => (typeof w === "string" ? w.trim() : ""))
    .find((w) => w.length > 0);
  return { question: words ?? null };
}

/** How a card settled: the receipt a host may draw. */
export type AskSettleKind = "answered" | "attested" | "handed-back" | "refused";

export type StoredAskSlot = Record<string, unknown>;

/** The owed slot, named the way `askCardSlotOf` reads a needs-you signal. */
export type AskEmbedSource = AskCardSlotSource & {
  kind: "owed-slot";
  title: string;
  slotKind: string | null;
  occurredAt: string | null;
  target: { kind: "session"; id: string };
  sessionTitle: string | null;
  by: { id: string; label: string } | null;
  ask?: Ask | null;
};

export type EmbedAskRead =
  | { state: "unresolved" }
  | { state: "loading" }
  | {
      state: "failed";
      /** What went wrong, when the failure said so. */
      why?: AskReadFailure;
      retry?: () => void;
      retrying: boolean;
    }
  | { state: "hidden" }
  | { state: "closed" }
  | { state: "elsewhere" }
  | {
      state: "open";
      /** The matched slot's KEY: what an answer is sent as `expectedLabel`. */
      key: string;
      /** The slot as the session stores it. */
      stored: StoredAskSlot;
      /** The slot as `askCardSlotOf` reads it (see {@link AskEmbedSource}). */
      source: AskEmbedSource;
      /** The asking agent, named from the session's participants. */
      asker: { id: string; name: string } | null;
      /** Only the session's owner answers; a member reads. */
      canAnswer: boolean;
      /** When this read landed: an answer given before it is superseded. */
      readAt: number;
      /** The work the question comes from, named above the card. */
      session: { id: string; title: string | null; status: string | null };
    }
  | { state: "answered"; answer: string | null; attested: boolean };

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

function standingOf(o: StoredAskSlot) {
  return askSlotStanding({
    owner: o.owner as "human" | "agent" | null | undefined,
    status: str(o.status),
    retiredAt: str(o.retiredAt),
    attestedAt: str(o.attestedAt),
    answer: (o.answer ?? null) as { text?: string | null } | null,
  });
}

/**
 * The door's rule (`findSlotIndex`): a KEY across every slot first, then the
 * LABEL. Several slots sharing a label: the owed one; if that does not settle
 * it the reference is `ambiguous`, never a guess. The slot's key rides along.
 */
export function findAskSlot(
  outputs: unknown,
  ref: string
): { slot: StoredAskSlot; key: string } | "ambiguous" | null {
  if (!Array.isArray(outputs)) return null;
  const wanted = ref.trim();
  if (!wanted) return null;
  const keys = deriveSlotKeys(outputs);
  const pick = (i: number) => ({
    slot: outputs[i] as StoredAskSlot,
    key: keys[i]!,
  });
  const byKey = keys.indexOf(wanted);
  if (byKey !== -1) return pick(byKey);
  const label = normalizeSlotLabel(wanted);
  const same = outputs.flatMap((raw, i) =>
    raw &&
    typeof raw === "object" &&
    normalizeSlotLabel(str((raw as StoredAskSlot).label)) === label
      ? [i]
      : []
  );
  if (same.length <= 1) return same.length ? pick(same[0]!) : null;
  const owed = same.filter(
    (i) => standingOf(outputs[i] as StoredAskSlot) === "owed"
  );
  return owed.length === 1 ? pick(owed[0]!) : "ambiguous";
}

/**
 * ONE question of a session, LEAN (the frame read `sessions.ask`, frame
 * contract 23): the session's title and status, the viewer's role, the asker
 * and the ONE slot the reference names, its key stamped, in the shape
 * {@link askEmbedRead} reads. A frame drawing a `:::synap-ask` card reads
 * this instead of the whole session; `askEmbedRead` over it says what it
 * says over the whole session (the seam test). `session` is the viewer's own
 * `focusSessions` read (owner floored server-side); `null` when the reference
 * names no slot, or several (never a guess): the door answers that as an
 * error, never as an empty question.
 */
export interface AskSlotAnswer {
  title: string | null;
  status: string | null;
  /** `owner` | `member`: only the owner answers. */
  viewerRole: string | null;
  /** The asking agent only, when the session names it. */
  participants: Array<{ id: string; name: string }>;
  /** The one slot, as stored, with its key. */
  expectedOutputs: [StoredAskSlot];
}

export function askSlotAnswer(
  session: unknown,
  ref: string
): AskSlotAnswer | null {
  if (!session || typeof session !== "object") return null;
  const s = session as {
    title?: unknown;
    status?: unknown;
    viewerRole?: unknown;
    participants?: unknown;
    expectedOutputs?: unknown;
  };
  const found = findAskSlot(s.expectedOutputs, ref);
  if (!found || found === "ambiguous") return null;
  const asker = (Array.isArray(s.participants) ? s.participants : []).find(
    (p: { id?: unknown }) => p?.id === found.slot.askedBy
  ) as { id?: unknown; name?: unknown } | undefined;
  return {
    title: str(s.title),
    status: str(s.status),
    viewerRole: str(s.viewerRole),
    participants:
      asker && typeof asker.id === "string" && typeof asker.name === "string"
        ? [{ id: asker.id, name: asker.name }]
        : [],
    // The key the WHOLE session derives (`deriveSlotKeys`), stamped: alone,
    // a legacy slot would derive another one when its label is shared.
    expectedOutputs: [{ ...found.slot, key: found.key }],
  };
}

export function askEmbedRead(
  query: {
    isLoading: boolean;
    isFetching?: boolean;
    error: { data?: { code?: string | null } | null } | null | undefined;
    data: unknown;
    dataUpdatedAt?: number;
    retry?: () => void;
  },
  ref: { sessionId: string; slot: string }
): EmbedAskRead {
  const code = readErrorCode(query.error);
  const why = code ? FAILURE_OF[code as CellBridgeErrorCode] : undefined;
  const failed = (): EmbedAskRead => ({
    state: "failed",
    ...(why ? { why } : {}),
    ...(query.retry ? { retry: query.retry } : {}),
    retrying: query.isFetching === true,
  });
  if (query.error) {
    // By the typed reason: an undeclared read rides a FORBIDDEN and stays loud.
    return code && ASK_EMBED_HIDDEN_CODES.has(code)
      ? { state: "hidden" }
      : failed();
  }
  if (query.isLoading) return { state: "loading" };
  const session = query.data as
    | {
        title?: unknown;
        status?: unknown;
        expectedOutputs?: unknown;
        viewerRole?: unknown;
        participants?: unknown;
      }
    | null
    | undefined;
  // An answer with no readable shape is a broken read, never "no question".
  if (!session || typeof session !== "object") return failed();
  const found = findAskSlot(session.expectedOutputs, ref.slot);
  if (!found || found === "ambiguous") return { state: "hidden" };
  const { slot: stored, key } = found;

  switch (standingOf(stored)) {
    case "attested":
      return { state: "answered", answer: null, attested: true };
    case "answered":
      return {
        state: "answered",
        answer: str((stored.answer as { text?: unknown }).text),
        attested: false,
      };
    case "gone":
      return { state: "closed" };
    case "owed": {
      const ask = (stored.ask ?? null) as Ask | null;
      // A hand-over of a secret or a connection keeps its own panel (what
      // became of it, take it back), which resolves the slot by LABEL: it is
      // answered on the work's page, never inline. A FILE is answered in
      // place (frame contract 50, room wave R4): the person attaches it and
      // the card answers `answer-ask` with `{ type: "provide", ref: { kind:
      // "file", fileId } }`, which the door checks is theirs. A criterion
      // slot is drawn in place only when its ask IS the Pass / Fail grade.
      if (
        (ask?.mode === "provide" &&
          (ask as { provide?: { kind?: unknown } }).provide?.kind !== "file") ||
        (str(stored.kind) === CRITERION_SLOT_KIND && !isCriterionGradeAsk(ask))
      ) {
        return { state: "elsewhere" };
      }
      const asker = (
        Array.isArray(session.participants) ? session.participants : []
      ).find((p: { id?: unknown }) => p?.id === stored.askedBy) as
        { id: string; name: string } | undefined;
      const title = str(session.title);
      return {
        state: "open",
        key,
        stored,
        source: {
          ...stored,
          kind: "owed-slot",
          title: str(stored.label) ?? "",
          slotKind: str(stored.kind),
          occurredAt: str(stored.owedSince),
          target: { kind: "session", id: ref.sessionId },
          sessionTitle: title,
          by: asker ? { id: asker.id, label: asker.name } : null,
        } as AskEmbedSource,
        asker: asker ? { id: asker.id, name: asker.name } : null,
        canAnswer: session.viewerRole === "owner",
        readAt: query.dataUpdatedAt ?? 0,
        session: { id: ref.sessionId, title, status: str(session.status) },
      };
    }
  }
}

/** What the card says it did: the kind of settle, and when. */
export type AskReceipt = { kind: AskSettleKind; at: number };
export type AskCardEvent =
  { type: "settled"; kind: AskSettleKind; at: number } | { type: "moved-on" };

/** The receipt: set by a settle (any kind), untouched by a refusal that moved on. */
export function askCardReceipt(
  receipt: AskReceipt | null,
  event: AskCardEvent
): AskReceipt | null {
  return event.type === "settled"
    ? { kind: event.kind, at: event.at }
    : receipt;
}

/**
 * Does the receipt still stand over what the page reads? Yes, unless a read
 * NEWER than the settle says the question is open again (asked again). Any
 * other read (answered, closed after a hand-back, even a failed refresh)
 * leaves the receipt: it is what the person just did.
 */
export function receiptStands(
  read: { state: string; readAt?: number },
  receipt: AskReceipt | null
): boolean {
  if (!receipt) return false;
  return !(read.state === "open" && (read.readAt ?? 0) > receipt.at);
}
