/**
 * THE door that checks a proof: is this statement proven, now?
 *
 *   valid    a method proved it, AND this door saw that the proof is about
 *            this very statement and that the statement has not expired
 *   invalid  expired, about another statement, or falsely signed
 *   unknown  everything else: it could not be judged
 *
 * "valid" is about the statement, not good news: a statement can say that a
 * label was NOT found. Read its claim.
 */
import { createLogger } from "@synap-core/core";
import { z } from "zod";
import { methodKey, proofMethods } from "./methods/index.js";
import {
  methodAnswerSchema,
  type INVALID_REASONS,
  type MethodAnswer,
  type ProofMethod,
  type UNKNOWN_REASONS,
} from "./methods/types.js";
import {
  jsonCopy,
  parseStatement,
  type StatementSubject,
} from "./statement.js";

const logger = createLogger({ module: "proofs" });

const MAX_PROOF_BYTES = 256 * 1024;
export const METHOD_TIMEOUT_MS = 5_000;

const proofSchema = z.strictObject({
  method: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  version: z.int().positive(),
  /** The method's own; nothing about it is said beside it. */
  payload: z.unknown(),
});
export type Proof = z.infer<typeof proofSchema>;

export interface VerifyProofInput {
  /** As stored or received: both are parsed here. */
  statement: unknown;
  proof: unknown;
  now?: Date;
  challenge?: string;
  audience?: string;
}

export interface ProofVerdict {
  result: "valid" | "invalid" | "unknown";
  reason:
    | "verified"
    | (typeof INVALID_REASONS)[number]
    | (typeof UNKNOWN_REASONS)[number];
  /** The method the proof names; null when the proof is not readable. */
  method: string | null;
  /** Who the fact is about. Only on "valid", as the two dates below. */
  subject?: StatementSubject;
  checkedAt?: string;
  validUntil?: string | null;
}

export async function verifyProof(
  input: VerifyProofInput
): Promise<ProofVerdict> {
  const { challenge, audience } = input;
  const nowMs = (input.now ?? new Date()).getTime();
  const proof = proofSchema.safeParse(jsonCopy(input.proof, MAX_PROOF_BYTES));
  if (!proof.success) {
    return { result: "unknown", reason: "malformed", method: null };
  }
  const { method, payload } = proof.data;
  const parsed = parseStatement(input.statement);
  if (!parsed || !Number.isFinite(nowMs)) {
    return { result: "unknown", reason: "malformed", method };
  }
  const known = proofMethods.get(methodKey(proof.data));
  if (!known) return { result: "unknown", reason: "method_unknown", method };

  // Its own Date: a method cannot move the clock the expiry is read on.
  const now = new Date(nowMs);
  const answer = await ask(known, { payload, now, challenge, audience });
  if (answer.result !== "valid") {
    return { result: answer.result, reason: answer.reason, method };
  }

  const { subject, validUntil } = parsed.statement;
  if (answer.digest !== parsed.digest) {
    return { result: "invalid", reason: "digest_mismatch", method };
  }
  if (validUntil !== null && !(nowMs < Date.parse(validUntil))) {
    return { result: "invalid", reason: "expired", method };
  }
  if (
    (challenge !== undefined && answer.challenge !== challenge) ||
    (audience !== undefined && answer.audience !== audience)
  ) {
    return { result: "unknown", reason: "not_bound", method };
  }
  return {
    result: "valid",
    reason: "verified",
    method,
    subject,
    validUntil,
    ...(answer.checkedAt ? { checkedAt: answer.checkedAt } : {}),
  };
}

/** The method's answer, in time and in the closed vocabulary, or "unknown". */
async function ask(
  method: ProofMethod,
  request: Parameters<ProofMethod["verify"]>[0]
): Promise<MethodAnswer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<MethodAnswer>((resolve) => {
    timer = setTimeout(
      () => resolve({ result: "unknown", reason: "method_timeout" }),
      METHOD_TIMEOUT_MS
    );
  });
  try {
    return methodAnswerSchema.parse(
      await Promise.race([method.verify(request), late])
    );
  } catch (err) {
    logger.warn({ err, method: methodKey(method) }, "a proof method failed");
    return { result: "unknown", reason: "method_failed" };
  } finally {
    clearTimeout(timer);
  }
}
