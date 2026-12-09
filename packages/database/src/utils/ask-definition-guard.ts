/**
 * An AGENT's markdown never stays stored with a raw question DEFINITION
 * (`:::synap-ask` + a ```json props block with `ask`, no `sessionId` / `slot`):
 * a definition draws nothing and reaches nobody (`ASK_DEFINITION_UNMATERIALIZED`).
 *
 * Interim contract (decision D2, founder 9 Dec 2026: a question is filed at
 * APPROVAL, built in Wave 2): the question is FILED where a door already files
 * it (Hub `createDocument`, `applyDocumentPatch`: `materialize-asks.ts` in
 * @synap/api), and REFUSED at every other door an agent reaches. This module
 * is the one predicate and the one refusal both layers use:
 *   - the agent doors (the surface door, a plan submit, entity create,
 *     capture, the `document.create` capability), before their governance
 *     gate, so nothing is written or proposed;
 *   - the last guard in the shared writers (`createDocumentWithContent`,
 *     `EntityBodyService.setBody` text mode), so a door that forgets, and an
 *     approval of a proposal filed before this guard, is refused, never stored.
 * A person's or the pod's write keeps its bytes.
 */

import { scanAskDefinitions } from "@synap-core/markdown-core/embeds";

/** True when one of `texts` holds a question definition (or a block that tried to be one). */
export function holdsAskDefinition(texts: readonly string[]): boolean {
  return texts.some((t) => {
    const scan = scanAskDefinitions(t);
    return scan.definitions.length > 0 || scan.problems.length > 0;
  });
}

/** Where the refusal is said: the document doors, or an entity's BODY doors. */
export type AskRefusalDoor = "document" | "body";

/** The one working route, named in every refusal. */
const ASK_DEFINITION_FIX: Record<AskRefusalDoor, string> = {
  document:
    'Write the document with synap_create_document (no `attachTo`) in your own session: that door files the question and stores its reference. Then attach it where it belongs with synap_attach_surface. Or ask with synap_ask_person and put its reference here (`:::synap-ask{sessionId="…" slot="…"}`).',
  body: 'Write the body as a document with synap_create_document({entityId}) in your own session: that door files the question, stores its reference and makes the document this entity\'s body. Or ask with synap_ask_person and put its reference here (`:::synap-ask{sessionId="…" slot="…"}`).',
};

/**
 * The refusal text. `write`: an agent's write at a door that does not file
 * questions. `approval`: a proposal (filed before this guard) whose body
 * still holds a definition, refused at approval. `door` picks the fix named.
 */
export function unfiledAskDefinitionMessage(
  at: "write" | "approval",
  door: AskRefusalDoor = "document"
): string {
  const fix = ASK_DEFINITION_FIX[door];
  return at === "write"
    ? `This write holds a question definition (\`:::synap-ask\` with an \`ask\` props block), and this door does not file questions: it would be stored as a block nobody can answer. Nothing was written. ${fix}`
    : `This proposal holds a question definition (\`:::synap-ask\` with an \`ask\` props block) that was never filed as a question: approving it would store a block nobody can answer. Nothing was written. Reject it and have the agent write it again: ${fix}`;
}

/**
 * The refusal an AGENT's words get (`agentUserId` present) when they hold a
 * definition, or null (no agent, or nothing to refuse). A block the scanner
 * could not read as a definition (an indented opener, one inside an HTML
 * comment, an unclosed one) adds the scanner's own sentence, so the writer
 * learns what to fix.
 */
export function unfiledAskDefinitionRefusal(
  texts: readonly string[],
  agentUserId: string | null | undefined,
  at: "write" | "approval" = "write",
  door: AskRefusalDoor = "document"
): string | null {
  if (!agentUserId) return null;
  let problem: string | null = null;
  let found = false;
  for (const text of texts) {
    const scan = scanAskDefinitions(text);
    if (scan.definitions.length > 0) found = true;
    if (scan.problems.length > 0) {
      found = true;
      problem ??= `Line ${scan.problems[0]!.line}: ${scan.problems[0]!.message}`;
    }
  }
  if (!found) return null;
  const message = unfiledAskDefinitionMessage(at, door);
  return problem ? `${message} (${problem})` : message;
}

/**
 * The refusal a shared writer throws. Duck-typed as a SynapError (`code` +
 * `statusCode`) so the tRPC error middleware and the Hub routes answer 400
 * with this sentence.
 */
export class UnfiledAskDefinitionError extends Error {
  readonly code = "BAD_REQUEST";
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "UnfiledAskDefinitionError";
  }
}

/**
 * True for the refusal above, also across a module copy (duck-typed on the
 * name): a worker that retries on a throw must refuse this one ONCE, since it
 * can never succeed on a retry.
 */
export function isUnfiledAskDefinitionError(
  err: unknown
): err is UnfiledAskDefinitionError {
  return (
    err instanceof UnfiledAskDefinitionError ||
    (err instanceof Error && err.name === "UnfiledAskDefinitionError")
  );
}

/**
 * The guard every door and shared writer calls: throws when an AGENT's words
 * (`agentUserId` present) hold a definition. A person's or the pod's write
 * (no agent) passes.
 */
export function assertNoUnfiledAskDefinition(
  texts: readonly string[],
  agentUserId: string | null | undefined,
  at: "write" | "approval" = "write",
  door: AskRefusalDoor = "document"
): void {
  const refusal = unfiledAskDefinitionRefusal(texts, agentUserId, at, door);
  if (refusal) throw new UnfiledAskDefinitionError(refusal);
}
