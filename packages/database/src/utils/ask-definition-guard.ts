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
 *
 * WHO is writing is derived HERE, once, so every door inherits it
 * (`askWriterOf`): an agent (named, or acting in the request), a key that
 * acts as NO agent and is not a person's app sign-in (an unattributed key: AI
 * on the gate's ladder, with no agent session a question could be filed on,
 * so its question is refused too), or a person (their app session, their
 * app sign-in, the pod's own work), whose bytes are kept.
 */

import {
  scanAskDefinitions,
  type AskScanOptions,
} from "@synap-core/markdown-core/embeds";
import { isAppPublicId } from "@synap-core/types/membrane";
import {
  getActingAgentUserId,
  getRequestGrant,
} from "./request-write-context.js";

/** Who writes, as the ask guard judges it. */
export type AskWriter = "agent" | "unattributed" | "person";

/**
 * The writer of a request's words. `agentUserId`: the agent the door NAMES as
 * the words' author (null when it says they are not an agent's: a person's,
 * or the pod's own, even inside an agent's request). With none named, a
 * request authenticated by a KEY (a grant is in force) that acts as no agent
 * and is not a person's app sign-in (`app_` client) is `unattributed`: a bare
 * personal token (MCP clients on it too), an inbound hook key, a service
 * key, an AI-service delegation that names no agent.
 */
export function askWriterOf(
  agentUserId: string | null | undefined
): AskWriter {
  if (agentUserId) return "agent";
  if (getActingAgentUserId()) return "person";
  const grant = getRequestGrant();
  return grant && !isAppPublicId(grant.clientId) ? "unattributed" : "person";
}

/**
 * The refusal an UNATTRIBUTED key's question gets, naming the block's line.
 * True for every such key: starting a session does not make it an agent.
 */
export function unattributedAskMessage(
  line: number,
  problem?: string
): string {
  return `This write holds a question (\`:::synap-ask\`, line ${line}), and the key it came with acts as no agent. A question is filed on an agent's session, so only an agent key can write one: nothing was written. Send it with an agent key, or remove the block (or write the question as plain text).${problem ? ` (Line ${line}: ${problem})` : ""}`;
}

/**
 * True when one of `texts` holds a question definition (or a block that tried
 * to be one). `options.unchanged`: blocks a whole-text write carries back
 * byte-identical (`unchangedAskBlocks`) are left alone.
 */
export function holdsAskDefinition(
  texts: readonly string[],
  options?: AskScanOptions
): boolean {
  return texts.some((t) => {
    const scan = scanAskDefinitions(t, options);
    return scan.definitions.length > 0 || scan.problems.length > 0;
  });
}

/**
 * Where the refusal is said: the document doors, an entity's BODY doors, a
 * FILE upload's properties, or an automation's STEP (a playbook or automation output, written with no
 * session of its own to file a question from).
 */
export type AskRefusalDoor = "document" | "body" | "file" | "step";

/** The one working route, named in every refusal. */
const ASK_DEFINITION_FIX: Record<AskRefusalDoor, string> = {
  document:
    'Write the document with synap_create_document (no `attachTo`) in your own session: that door files the question and stores its reference. Then attach it where it belongs with synap_attach_surface. Or ask with synap_ask_person and put its reference here (`:::synap-ask{sessionId="…" slot="…"}`).',
  body: 'If this entity has no body yet, write it as a document with synap_create_document({entityId}) in your own session; if it already has one, change that body with synap_update_document in your own session. Both doors file the question and store its reference. Or ask with synap_ask_person and put its reference here (`:::synap-ask{sessionId="…" slot="…"}`).',
  file: "Drop `properties.content` from the upload: a file's properties file no question. The same properties are refused every time, so sending the upload again with them cannot succeed. Ask with synap_ask_person instead.",
  step: "Remove the question from this step's body, and ask the person from a session instead.",
};

/**
 * The inline body a caller's `properties` carries (`properties.content`) as
 * text to guard, or "" when absent or not a string. ONE pull for every door
 * that guards it (`entities.create`, the governed file upload).
 */
export function inlineBodyText(
  properties: { content?: unknown } | Record<string, unknown> | undefined | null
): string {
  const inline = properties?.["content"];
  return typeof inline === "string" ? inline : "";
}

/**
 * The PERSON's sentence when a request they already approved was refused
 * while it was being applied (the materializer, after the approval): nothing
 * was written, and what moves it on. No tool names; the agent's own advice
 * (the refusal it threw) rides in the agent-only failure detail.
 */
export function unfiledAskAfterApprovalSentence(): string {
  return "This was approved, but nothing was written: it holds a question that was never sent, and a question can only be sent from a session. Ask whoever wrote it to send the question first, or to write it again without it.";
}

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
  // A step's refusal is read on the run by the person it runs for, not by
  // the agent that wrote it: plain words, no block syntax, no tool names.
  if (door === "step") {
    return `This step's body holds a question that was never sent: it would be stored as a question nobody can answer. Nothing was written. ${fix}`;
  }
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
  door: AskRefusalDoor = "document",
  options?: AskScanOptions & { writer?: AskWriter }
): string | null {
  const writer = options?.writer ?? askWriterOf(agentUserId);
  if (writer === "person") return null;
  let problem: string | null = null;
  let firstLine: number | null = null;
  let firstProblem: string | undefined;
  let found = false;
  for (const text of texts) {
    const scan = scanAskDefinitions(text, options);
    if (scan.definitions.length > 0) {
      found = true;
      firstLine ??= scan.definitions[0]!.line;
    }
    if (scan.problems.length > 0) {
      found = true;
      problem ??= `Line ${scan.problems[0]!.line}: ${scan.problems[0]!.message}`;
      if (firstLine === null || scan.problems[0]!.line < firstLine) {
        firstLine = scan.problems[0]!.line;
        firstProblem = scan.problems[0]!.message;
      }
    }
  }
  if (!found) return null;
  if (writer === "unattributed")
    return unattributedAskMessage(firstLine ?? 1, firstProblem);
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
 * The guard every door and shared writer calls: throws when an agent's words,
 * or an unattributed key's (`askWriterOf`), hold a definition. A person's or
 * the pod's write passes.
 */
export function assertNoUnfiledAskDefinition(
  texts: readonly string[],
  agentUserId: string | null | undefined,
  at: "write" | "approval" = "write",
  door: AskRefusalDoor = "document",
  options?: AskScanOptions & { writer?: AskWriter }
): void {
  const refusal = unfiledAskDefinitionRefusal(
    texts,
    agentUserId,
    at,
    door,
    options
  );
  if (refusal) throw new UnfiledAskDefinitionError(refusal);
}
