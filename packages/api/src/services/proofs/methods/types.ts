/** What a proof method is, and the closed list of words it may answer. */
import { z } from "zod";

export const INVALID_REASONS = [
  "expired",
  "digest_mismatch",
  "bad_signature",
] as const;

export const UNKNOWN_REASONS = [
  /** Someone said it; nothing proves it. */
  "declared",
  "malformed",
  "method_unknown",
  "key_not_found",
  /** This pod signed it under another address. */
  "issuer_changed",
  "source_unreachable",
  "method_failed",
  "method_timeout",
  /** The proof does not carry the challenge or audience the caller asked for. */
  "not_bound",
] as const;

/** Parsed by the door: a method's answer is not trusted either. */
export const methodAnswerSchema = z.discriminatedUnion("result", [
  z.object({
    result: z.literal("valid"),
    /** The statement digest READ FROM THE PROOF. The door compares it. */
    digest: z.string(),
    checkedAt: z.iso.datetime().optional(),
    /** The challenge and audience the proof is bound to, when it is. */
    challenge: z.string().optional(),
    audience: z.string().optional(),
  }),
  z.object({ result: z.literal("invalid"), reason: z.enum(INVALID_REASONS) }),
  z.object({ result: z.literal("unknown"), reason: z.enum(UNKNOWN_REASONS) }),
]);
export type MethodAnswer = z.infer<typeof methodAnswerSchema>;

/**
 * One way to check a proof. It owns the shape of its `payload`, and is never
 * given the statement: it says which digest the proof carries, and the door
 * decides whether that is the statement in hand.
 */
export interface ProofMethod {
  method: string;
  version: number;
  verify(request: {
    payload: unknown;
    now: Date;
    challenge?: string;
    audience?: string;
  }): Promise<MethodAnswer>;
}
