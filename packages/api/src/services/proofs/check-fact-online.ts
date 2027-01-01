/**
 * Ask a public source about someone, and keep a signed receipt of the answer.
 *
 * The caller names a known source and an identifier, nothing else: this pod
 * asks, writes the statement from what it was told, and signs that. Nothing a
 * person, an agent or an automation supplies is ever signed as given.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { signPodReceipt } from "../../utils/pod-identity.js";
import { podCheck } from "./methods/pod-check.js";
import { ademeRge } from "./sources/ademe-rge.js";
import type { FactSource, SourceAnswer } from "./sources/types.js";
import { parseStatement, type Statement } from "./statement.js";
import type { Proof } from "./verify-proof.js";

const sources = new Map<string, FactSource>([[ademeRge.id, ademeRge]]);

const inputSchema = z.strictObject({
  sourceId: z.string(),
  subject: z.strictObject({ scheme: z.string(), value: z.string() }),
});

export type OnlineCheck =
  | { status: "checked"; statement: Statement; proof: Proof }
  | {
      status: "unavailable";
      reason: Extract<SourceAnswer, { ok: false }>["reason"];
    }
  | {
      status: "refused";
      reason: "invalid_input" | "unknown_source" | "invalid_subject";
    };

export async function checkFactOnline(
  input: z.infer<typeof inputSchema>
): Promise<OnlineCheck> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { status: "refused", reason: "invalid_input" };
  const { sourceId, subject } = parsed.data;
  const source = sources.get(sourceId);
  if (!source) return { status: "refused", reason: "unknown_source" };
  if (!source.accepts(subject)) {
    return { status: "refused", reason: "invalid_subject" };
  }

  const at = new Date();
  const answer = await source.ask(subject, at);
  if (!answer.ok) return { status: "unavailable", reason: answer.reason };

  const built = parseStatement({
    v: 1,
    factType: source.factType,
    claim: answer.claim,
    subject,
    claimedBy: source.claimedBy,
    validUntil: answer.validUntil,
    salt: randomBytes(16).toString("base64url"),
  });
  if (!built) throw new Error(`source ${source.id} made no valid statement`);
  const payload = signPodReceipt({
    sourceId: source.id,
    checkedAt: at.toISOString(),
    statementDigest: built.digest,
    verdict: answer.verdict,
  });
  const { method, version } = podCheck;
  return {
    status: "checked",
    statement: built.statement,
    proof: { method, version, payload },
  };
}
