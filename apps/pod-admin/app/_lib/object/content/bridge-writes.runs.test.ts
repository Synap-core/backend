/**
 * A frame's RUNS (frame contract 22: the command bar's quick-run) reach the
 * ONE door that runs each for a person, stamped with the frame's view, and
 * the pod's answer reaches the frame as what it said.
 *
 * Rows, each ruling out a wrong outcome:
 *  - `run_playbook` → `playbooks.run` with the view and the params, never a
 *    runner the frame chose; `running` is approved with the run's ids, a
 *    proposal (an untrusted cell's run) is proposed, an agent's held draft
 *    is proposed, a skipped run is refused with the pod's sentence, an
 *    answer it cannot read is refused (rules out "unknown = started");
 *  - `run_capability` → `capabilities.execute` with the view, in the page's
 *    space; `run` is approved with its result, `proposed` proposed, `deny`
 *    and `error` refused with the pod's sentence; on a page with no space it
 *    asks nothing and says why (rules out "the host guesses a space").
 */
import { describe, expect, it } from "vitest";
import type { CellFrameWriteRequest } from "@synap-core/types/cell-bridge";
import {
  CAPABILITY_RUN_NEEDS_SPACE,
  UNREAD_WRITE_ANSWER,
  readCapabilityRunAnswer,
  readPlaybookRunAnswer,
  writeForFrame,
} from "./bridge-writes";
import type { BridgeClient } from "./html-bridge-reads";

const PB = "11111111-1111-4111-8111-111111111111";
const VIEW = { typeKey: "cell:synap-renderers:command-bar" };

function recording(answer: unknown) {
  const calls: Array<[string, unknown]> = [];
  const door = (name: string) => async (input: unknown) => {
    calls.push([name, input]);
    return answer;
  };
  const client = {
    playbooks: { run: { mutate: door("playbooks.run") } },
    capabilities: { execute: { mutate: door("capabilities.execute") } },
  } as unknown as BridgeClient;
  return { client, calls };
}

const req = (
  op: CellFrameWriteRequest["op"],
  payload: Record<string, unknown>,
  workspaceId: string | null = "ws-1"
) =>
  ({
    op,
    payload,
    viewContext: VIEW,
    source: "user",
    lens: { workspaceId },
  }) as CellFrameWriteRequest;

describe("run_playbook → playbooks.run", () => {
  it("carries the view, the params and the page's space", async () => {
    const { client, calls } = recording({
      status: "running",
      run: { id: "run-1" },
      session: { id: "sess-1" },
    });
    const result = await writeForFrame(
      client,
      req("run_playbook", { playbookId: PB, params: { topic: "launch" } })
    );
    expect(calls).toEqual([
      [
        "playbooks.run",
        {
          playbookId: PB,
          params: { topic: "launch" },
          workspaceId: "ws-1",
          source: "user",
          viewContext: VIEW,
        },
      ],
    ]);
    expect(result).toEqual({
      status: "approved",
      data: { sessionId: "sess-1", runId: "run-1" },
    });
  });

  it("a pod-wide page names no space: the playbook's own home decides", async () => {
    const { client, calls } = recording({ status: "running" });
    await writeForFrame(client, req("run_playbook", { playbookId: PB }, null));
    expect(calls[0]![1]).not.toHaveProperty("workspaceId");
  });

  it("reads each answer as what the pod said", () => {
    expect(
      readPlaybookRunAnswer({ status: "proposed", proposalId: "p-1" })
    ).toEqual({ status: "proposed", proposalId: "p-1" });
    expect(
      readPlaybookRunAnswer({ status: "draft", proposalId: null })
    ).toEqual({ status: "proposed" });
    expect(
      readPlaybookRunAnswer({ status: "skipped", message: "Cooling down." })
    ).toEqual({ status: "denied", error: "Cooling down." });
    expect(readPlaybookRunAnswer({ status: "started?" })).toEqual({
      status: "denied",
      error: UNREAD_WRITE_ANSWER,
    });
  });
});

describe("run_capability → capabilities.execute", () => {
  it("carries the view and the arguments, in the page's space", async () => {
    const { client, calls } = recording({ kind: "run", result: { ok: 1 } });
    const result = await writeForFrame(
      client,
      req("run_capability", { verbId: "web.read", params: { url: "x" } })
    );
    expect(calls).toEqual([
      [
        "capabilities.execute",
        {
          verbId: "web.read",
          workspaceId: "ws-1",
          parameters: { url: "x" },
          viewContext: VIEW,
        },
      ],
    ]);
    expect(result).toEqual({ status: "approved", data: { result: { ok: 1 } } });
  });

  it("on a page with no space, asks nothing and says why", async () => {
    const { client, calls } = recording({ kind: "run" });
    expect(
      await writeForFrame(client, req("run_capability", { verbId: "x" }, null))
    ).toEqual({ status: "denied", error: CAPABILITY_RUN_NEEDS_SPACE });
    expect(calls).toEqual([]);
  });

  it("reads each answer as what the pod said", () => {
    expect(
      readCapabilityRunAnswer({ kind: "proposed", proposalId: "p-2" })
    ).toEqual({ status: "proposed", proposalId: "p-2" });
    expect(
      readCapabilityRunAnswer({ kind: "deny", reason: "Not on." })
    ).toEqual({ status: "denied", error: "Not on." });
    expect(
      readCapabilityRunAnswer({ kind: "error", message: "It failed." })
    ).toEqual({ status: "denied", error: "It failed." });
    expect(readCapabilityRunAnswer({})).toEqual({
      status: "denied",
      error: UNREAD_WRITE_ANSWER,
    });
  });
});
