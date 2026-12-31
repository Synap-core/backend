/**
 * The statement: a fact about someone, as ONE object. Everything a proof
 * proves is in it, so its digest is all a proof has to carry.
 */
import { createHash } from "node:crypto";
import { stableStringify } from "@synap/database";
import { z } from "zod";

const MAX_STATEMENT_BYTES = 64 * 1024;

const statementSchema = z.strictObject({
  v: z.literal(1),
  factType: z.string().min(1).max(128),
  claim: z.json(),
  subject: z.strictObject({
    scheme: z.string().min(1).max(64),
    value: z.string().min(1).max(512),
  }),
  claimedBy: z.string().min(1).max(512),
  /** The first instant the fact no longer holds; null when it has no end. */
  validUntil: z.iso.datetime().nullable(),
  /** sha256 hex of the original document, when there is one. */
  originalHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** Random, so a digest alone does not let anyone guess the fact. */
  salt: z.string().min(16).max(128),
});

export type Statement = z.infer<typeof statementSchema>;
export type StatementSubject = Statement["subject"];

/**
 * A private JSON copy of a value nobody vouches for, or undefined when it is
 * not JSON or is over `maxBytes`. What is checked is then exactly what is
 * hashed: no getter, no `toJSON`, no change made while a method runs.
 */
export function jsonCopy(value: unknown, maxBytes: number): unknown {
  try {
    const text = JSON.stringify(value);
    if (text === undefined || Buffer.byteLength(text) > maxBytes) {
      return undefined;
    }
    return JSON.parse(text);
  } catch {
    // Cyclic, nested too deep, a BigInt, a getter that throws: not JSON.
    return undefined;
  }
}

/** The statement and its digest, or null when it is not a statement. */
export function parseStatement(
  value: unknown
): { statement: Statement; digest: string } | null {
  const copy = jsonCopy(value, MAX_STATEMENT_BYTES);
  try {
    if (!statementSchema.safeParse(copy).success) return null;
    // The copy itself, not the parsed output: the parser drops `__proto__`
    // keys inside a claim, and the digest must cover them.
    const statement = copy as Statement;
    const digest = createHash("sha256")
      .update(stableStringify(statement))
      .digest("hex");
    return { statement, digest };
  } catch {
    // A claim nested deeper than the stack: refused like any other bad shape.
    return null;
  }
}
