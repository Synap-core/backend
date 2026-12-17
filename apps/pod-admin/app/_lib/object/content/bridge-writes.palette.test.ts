/**
 * The palette brain's writes (frame contract 39) reach the ONE door the
 * browser's palette calls, stamped with the frame's view and the page's lens,
 * and the pod's answer reaches the frame as what it said.
 *
 * Rows, each ruling out a wrong outcome:
 *  - `start_session` → `focusSessions.create` with the goal, the page's space
 *    and project and the view; a started session is approved with its id; a
 *    start the door sent for review (its `SESSION_START_PROPOSED` error) is
 *    proposed with its request (rules out "sent for review reads as
 *    refused"); any other error is not a proposal;
 *  - `create_rule` → `skills.createRule` with the words as its intent, the
 *    page's space for a space rule, and the view; `created`, `proposed` and
 *    `denied` (with the pod's clause sentence) each read as such; a space
 *    rule on a page in no space asks nothing (rules out "the host guesses a
 *    space");
 *  - `run_command` → `intelligence.runCommand` with the inputs as text and
 *    the view, in the page's space; its thread is the answer; on a page with
 *    no space, or an input that is not text, it asks nothing.
 */
import { describe, expect, it } from "vitest";
import {
  CREATE_RULE_NEEDS_SPACE,
  SESSION_START_PROPOSED,
  type CellFrameWriteRequest,
} from "@synap-core/types/cell-bridge";
import {
  COMMAND_RUN_NEEDS_SPACE,
  UNREAD_WRITE_ANSWER,
  readCommandRunAnswer,
  readRuleCreateAnswer,
  readSessionStartAnswer,
  sessionStartProposal,
  writeForFrame,
} from "./bridge-writes";
import type { BridgeClient } from "./html-bridge-reads";

const CMD = "11111111-1111-4111-8111-111111111111";
const VIEW = { typeKey: "cell:synap-renderers:command-bar" };

function recording(answer: unknown | (() => never)) {
  const calls: Array<[string, unknown, unknown]> = [];
  const door = (name: string) => async (input: unknown, opts?: unknown) => {
    calls.push([name, input, opts]);
    if (typeof answer === "function") return (answer as () => never)();
    return answer;
  };
  const client = {
    focusSessions: { create: { mutate: door("focusSessions.create") } },
    skills: { createRule: { mutate: door("skills.createRule") } },
    intelligence: { runCommand: { mutate: door("intelligence.runCommand") } },
  } as unknown as BridgeClient;
  return { client, calls };
}

const req = (
  op: CellFrameWriteRequest["op"],
  payload: Record<string, unknown>,
  lens: { workspaceId: string | null; projectId?: string | null } = {
    workspaceId: "ws-1",
  }
) =>
  ({
    op,
    payload,
    viewContext: VIEW,
    source: "user",
    lens,
  }) as CellFrameWriteRequest;

describe("start_session → focusSessions.create", () => {
  it("carries the goal, the page's space and project, and the view", async () => {
    const { client, calls } = recording({ id: "sess-1", goal: "Ship it" });
    const result = await writeForFrame(
      client,
      req(
        "start_session",
        { goal: "Ship it" },
        { workspaceId: "ws-1", projectId: "pr-1" }
      )
    );
    expect(calls).toEqual([
      [
        "focusSessions.create",
        {
          goal: "Ship it",
          workspaceId: "ws-1",
          projectId: "pr-1",
          viewContext: VIEW,
        },
        undefined,
      ],
    ]);
    expect(result).toEqual({
      status: "approved",
      data: { sessionId: "sess-1" },
    });
  });

  it("a pod-wide page names no space or project", async () => {
    const { client, calls } = recording({ id: "sess-1" });
    await writeForFrame(
      client,
      req("start_session", { goal: "x" }, { workspaceId: null })
    );
    expect(calls[0]![1]).toEqual({ goal: "x", viewContext: VIEW });
  });

  it("a start sent for review is proposed with its request, never refused", async () => {
    const { client } = recording(() => {
      throw Object.assign(
        new Error("Focus session creation proposed for review"),
        {
          data: {
            code: "FORBIDDEN",
            reasonCode: SESSION_START_PROPOSED,
            pendingProposalId: "prop-1",
          },
        }
      );
    });
    expect(
      await writeForFrame(client, req("start_session", { goal: "x" }))
    ).toEqual({ status: "proposed", proposalId: "prop-1" });
  });

  it("another refusal is a denial with the pod's sentence, not a proposal", async () => {
    const { client } = recording(() => {
      throw Object.assign(new Error("No access to this space"), {
        data: { code: "FORBIDDEN" },
      });
    });
    const result = await writeForFrame(
      client,
      req("start_session", { goal: "x" })
    );
    expect(result.status).toBe("denied");
    expect(sessionStartProposal({ data: { code: "FORBIDDEN" } })).toBeNull();
  });

  it("an open session of the same goal is said, and an answer with no id did not start", () => {
    expect(readSessionStartAnswer({ id: "s", deduped: true })).toEqual({
      status: "approved",
      data: { sessionId: "s", deduped: true },
    });
    expect(readSessionStartAnswer({})).toEqual({
      status: "denied",
      error: UNREAD_WRITE_ANSWER,
    });
  });
});

describe("create_rule → skills.createRule", () => {
  it("a rule on a page in a space is that space's, with the view, in the page's lens", async () => {
    const { client, calls } = recording({ status: "created", ruleId: "r-1" });
    const result = await writeForFrame(
      client,
      req("create_rule", { text: "Always tag invoices" })
    );
    expect(calls).toEqual([
      [
        "skills.createRule",
        {
          intent: "Always tag invoices",
          scope: { kind: "workspace", workspaceId: "ws-1" },
          viewContext: VIEW,
        },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
    expect(result).toEqual({ status: "approved", data: { ruleId: "r-1" } });
  });

  it("a space rule on a page in no space asks nothing and says why", async () => {
    const { client, calls } = recording({ status: "created", ruleId: "r" });
    expect(
      await writeForFrame(
        client,
        req(
          "create_rule",
          { text: "x", scope: "workspace" },
          { workspaceId: null }
        )
      )
    ).toEqual({ status: "denied", error: CREATE_RULE_NEEDS_SPACE });
    expect(calls).toEqual([]);
  });

  it("reads the door's three verdicts as the pod said them", () => {
    expect(
      readRuleCreateAnswer({ status: "proposed", proposalId: "p" })
    ).toEqual({ status: "proposed", proposalId: "p" });
    expect(
      readRuleCreateAnswer({ status: "denied", reason: "THEN: no such action" })
    ).toEqual({ status: "denied", error: "THEN: no such action" });
    expect(readRuleCreateAnswer({ status: "weird" })).toEqual({
      status: "denied",
      error: UNREAD_WRITE_ANSWER,
    });
  });
});

describe("run_command → intelligence.runCommand", () => {
  it("carries the command, its inputs and the view, in the page's space; answers its thread", async () => {
    const { client, calls } = recording({ runId: "run-1", threadId: "th-1" });
    const result = await writeForFrame(
      client,
      req("run_command", {
        commandId: CMD,
        argumentValues: { topic: "pricing" },
      })
    );
    expect(calls).toEqual([
      [
        "intelligence.runCommand",
        {
          commandId: CMD,
          argumentValues: { topic: "pricing" },
          viewContext: VIEW,
        },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
    expect(result).toEqual({
      status: "approved",
      data: { threadId: "th-1", runId: "run-1" },
    });
  });

  it("on a page in no space, or with an input that is not text, it asks nothing", async () => {
    const { client, calls } = recording({ threadId: "th" });
    expect(
      await writeForFrame(
        client,
        req("run_command", { commandId: CMD }, { workspaceId: null })
      )
    ).toEqual({ status: "denied", error: COMMAND_RUN_NEEDS_SPACE });
    const notText = await writeForFrame(
      client,
      req("run_command", { commandId: CMD, argumentValues: { n: 3 } })
    );
    expect(notText.status).toBe("denied");
    expect(calls).toEqual([]);
  });

  it("an answer with no thread did not run", () => {
    expect(readCommandRunAnswer({ runId: "r" })).toEqual({
      status: "denied",
      error: UNREAD_WRITE_ANSWER,
    });
  });
});
