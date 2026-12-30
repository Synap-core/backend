/**
 * The AGENT CONVERSATION behind a piece of work — the one a person can reopen
 * to talk to the agent that did it (debug an error, ask why).
 *
 * The pod groups every agent write by a client key
 * `key:<apiKeyId>|conv:<conversationId>` and stamps it on the session as
 * `metadata.clientKey`. A LOCAL agent's client names its OWN conversation in
 * the conversation half (`X-Synap-Conversation: claude-code:<uuid>`, sent by
 * the synap CLI and its stdio MCP bridge), so that id is resumable. Any other
 * conversation half — the `Mcp-Session-Id` the pod mints for a hosted chat app
 * (claude.ai, ChatGPT), which never exposes its own id — is NOT a door, and
 * this returns null for it rather than a command that resumes nothing.
 *
 * ONE derivation for every surface (browser, relay). Pure.
 *
 * Its sibling, {@link resolveAgentLaunch}, is the door to a NEW conversation:
 * the command a person runs on the agent's computer to open it.
 */

import {
  reopenIdRegExp,
  renderReopenCommand,
  reopenArgs,
  resolveHarnessFacts,
  shellWord,
  type HarnessTemplate,
} from "./harnesses.js";
import { parseReportedModel } from "./model-providers.js";

const CONVERSATION_SEP = "|conv:";

export interface AgentConversationRef {
  /** The harness slug whose reopen template built the command. */
  harness: string;
  /** The harness's own conversation id (Claude Code: the session UUID). */
  conversationId: string;
  /** Where it ran, when its client said so. Display only. */
  cwd: string | null;
  /**
   * The shell command that reopens it, on the computer it ran on. Built only
   * from a validated id and template data, each word quoted when it is not
   * plain, so it is safe to show and copy as-is.
   */
  resumeCommand: string;
  /**
   * The same command as data, for a client that starts the program itself:
   * the program, then its arguments, unquoted. Never to be joined into a
   * shell line (that is `resumeCommand`).
   */
  reopen: { program: string; args: string[] };
}

/** The conversation half of a client key, or null (key scope / none). */
export function conversationOfClientKey(
  clientKey: string | null | undefined
): string | null {
  if (!clientKey) return null;
  const at = clientKey.indexOf(CONVERSATION_SEP);
  return at === -1
    ? null
    : clientKey.slice(at + CONVERSATION_SEP.length) || null;
}

/**
 * The reopenable conversation recorded on a session's metadata, or null when
 * the work came from a conversation we cannot reopen (a hosted chat app, a
 * key-scoped client, a person). The reopen template is the installed
 * template's (`templates`), else the harness floor's (`resolveHarnessFacts`);
 * without `templates`, the floor's.
 */
export function resolveAgentConversation(
  metadata:
    { clientKey?: unknown; conversationCwd?: unknown } | null | undefined,
  templates?: readonly HarnessTemplate[]
): AgentConversationRef | null {
  const clientKey =
    typeof metadata?.clientKey === "string" ? metadata.clientKey : null;
  const half = conversationOfClientKey(clientKey) ?? "";
  const at = half.indexOf(":");
  if (at === -1) return null;
  const facts = resolveHarnessFacts(half.slice(0, at), templates);
  if (!facts?.launch || !facts.reopen) return null;
  const id = half.slice(at + 1);
  if (!reopenIdRegExp(facts.reopen.idPattern).test(id)) return null;
  const conversationId = id.toLowerCase();
  const cwd =
    typeof metadata?.conversationCwd === "string" && metadata.conversationCwd
      ? metadata.conversationCwd
      : null;
  return {
    harness: facts.slug,
    conversationId,
    cwd,
    resumeCommand: renderReopenCommand(
      facts.launch.program,
      facts.reopen.args,
      conversationId
    ),
    reopen: {
      program: facts.launch.program,
      args: reopenArgs(facts.reopen.args, conversationId),
    },
  };
}

export interface AgentLaunchRef {
  /** The harness slug whose launch template built the command. */
  harness: string;
  /**
   * The shell command that opens a new conversation, on the agent's computer.
   * Rendered by the pod from the template's launch data and validated values
   * only, so it is safe to show and copy as-is.
   */
  command: string;
}

/**
 * The command that opens an agent, or null when its harness has no launch
 * template, or when the model asked for is not a model id: a door that would
 * start ANOTHER model is worse than none. `model` is a default (a preset's),
 * never a fact about a run. The launch template is the installed template's
 * (`templates`), else the harness floor's.
 */
export function resolveAgentLaunch(input: {
  agentType: string | null | undefined;
  model?: string | null;
  templates?: readonly HarnessTemplate[];
}): AgentLaunchRef | null {
  const facts = resolveHarnessFacts(input.agentType, input.templates);
  if (!facts?.launch) return null;
  const words: string[] = [shellWord(facts.launch.program)];
  if (input.model != null && input.model !== "") {
    const model = parseReportedModel(input.model);
    if (!model || !facts.launch.modelFlag) return null;
    words.push(facts.launch.modelFlag, shellWord(model));
  }
  return { harness: facts.slug, command: words.join(" ") };
}
