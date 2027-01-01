/**
 * The CODE a refusal carries over the bridge (frame contract 36). Before it,
 * a host answered a failed read or write with its words alone
 * (`cellBridgeErrorText`), so a frame could not tell "this is not yours to
 * see" from "the pod is down": every refusal drew `failed`.
 *
 * A host now adds `code` beside `error` on `synap:query:result` and
 * `synap:mutate:result` when the door TYPED its refusal with one of
 * {@link CELL_BRIDGE_ERROR_CODES}. Anything else carries no code (a 500, a
 * host's other refusals): the frame reads it as it always did, a failure with
 * a retry. From contract 79 the failures of a READ a person can do something
 * about are typed too (signed out, too many at once, the pod did not answer): a
 * frame said only "couldn't be loaded" for each, and nobody could tell which. A
 * write never carries those ({@link cellBridgeWriteErrorCode}). Backward
 * compatible both ways: an older frame ignores the field, and an older host
 * sends none (the same as "other").
 *
 * `FRAME_READ_UNDECLARED` wins over the FORBIDDEN it travels as: a cell that
 * did not declare its read is a broken cell, and a frame that hid it as "not
 * yours to see" would hide the defect. It must stay LOUD (a failed card),
 * never the quiet `hidden` a FORBIDDEN draws.
 *
 * In the frame, the SDKs put the code on the rejected Error as `code` and
 * `data.code` (the shape `askEmbedRead` and `proposalEmbedRead` read).
 */
import { FRAME_READ_UNDECLARED } from "./declared-reads.js";
import { noPodAnswered } from "./no-answer.js";

/** Every code a bridge refusal may carry. Absent: any other failure. */
export const CELL_BRIDGE_ERROR_CODES = [
  "NOT_FOUND",
  "FORBIDDEN",
  "BAD_REQUEST",
  FRAME_READ_UNDECLARED,
  // The host's own refusal, not the pod's (frame contract 60): the answer is
  // past the read's cap (`cellBridgeAnswerCap`). Asking again gets the same.
  "ANSWER_TOO_LARGE",
  // Failures, not "not yours" (frame contract 79), so a card can say why:
  // the sign-in ended,
  "UNAUTHORIZED",
  // too many at once: the host's own cap, or the door's rate limit,
  "TOO_MANY_REQUESTS",
  // the pod never answered (offline, restarting, a proxy's page).
  "UNREACHABLE",
] as const;
export type CellBridgeErrorCode = (typeof CELL_BRIDGE_ERROR_CODES)[number];

/** True only for a code of {@link CELL_BRIDGE_ERROR_CODES}. */
export function isCellBridgeErrorCode(v: unknown): v is CellBridgeErrorCode {
  return (
    typeof v === "string" &&
    (CELL_BRIDGE_ERROR_CODES as readonly string[]).includes(v)
  );
}

const recordOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : null;

/**
 * The bridge code of a thrown refusal, or undefined. Reads both shapes a host
 * meets: a tRPC client error (`data.code`, and the pod's `data.reasonCode`)
 * and a server-side TRPCError (`code`, and `cause.reasonCode`). The reason
 * `FRAME_READ_UNDECLARED` is read first: it rides a FORBIDDEN.
 */
export function cellBridgeErrorCode(
  err: unknown
): CellBridgeErrorCode | undefined {
  const e = recordOf(err);
  if (!e) return undefined;
  const data = recordOf(e.data);
  const cause = recordOf(e.cause);
  const reason = data?.reasonCode ?? cause?.reasonCode ?? e.reasonCode;
  if (reason === FRAME_READ_UNDECLARED) return FRAME_READ_UNDECLARED;
  if (noPodAnswered(err)) return "UNREACHABLE";
  const code = typeof data?.code === "string" ? data.code : e.code;
  return isCellBridgeErrorCode(code) ? code : undefined;
}

/** Why a read failed, never that a change was refused. */
const READ_FAILURE_CODES: ReadonlySet<string> = new Set<CellBridgeErrorCode>([
  "UNAUTHORIZED",
  "TOO_MANY_REQUESTS",
  "UNREACHABLE",
]);

/**
 * The code a WRITE's answer may carry. A code there says the door refused the
 * change, so nothing was stored and it may be sent again (`send_line`, frame
 * contract 72); no code says it is not known. A write whose answer was lost may
 * have been stored, so what only says why a READ failed is left out.
 */
export function cellBridgeWriteErrorCode(
  code: unknown
): CellBridgeErrorCode | undefined {
  return isCellBridgeErrorCode(code) && !READ_FAILURE_CODES.has(code)
    ? code
    : undefined;
}
