// @vitest-environment jsdom
/**
 * A module frame's dictation (frame contract 57, `use-frame-dictation`), in a
 * real DOM. Rows, each ruling out a wrong outcome:
 *  - a frame whose cell did not declare `dictate` is posted nothing, its
 *    dictate is not answered and the microphone is never asked (rules out
 *    "every frame gets a microphone");
 *  - a declared frame is told whether the host takes a request, only once it
 *    has started, and again when that changes (rules out "told before its
 *    init" and "a stale availability");
 *  - `start` begins the host's recording while available, and is answered
 *    `error` with `unavailable` while not (rules out "a dead mic that
 *    records nothing and says nothing");
 *  - the phases reach the frame as they happen: listening, transcribing, then
 *    the words (idle + text) or a reason code (error) (rules out "the frame
 *    never hears the transcript");
 *  - a request from another window, or from the right window at another
 *    origin, is ignored (rules out "any page drives the microphone");
 *  - `stop` ends the recording, `cancel` drops it and tells idle;
 *  - the recording stops, and nothing is sent, when the frame stops or the
 *    host unmounts (rules out "an open mic behind a closed page").
 *
 * Stood in: `useDictation` (the recorder and the pod's door, tested where it
 * lives) and `postToFrame`. The hook is the host's logic over them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  posted: [] as unknown[],
  calls: [] as string[],
  active: [] as boolean[],
  shown: true,
  // The fake recorder throws like a query hook with no QueryClient.
  throwOnUse: false,
  // Drive the fake recorder from the test.
  setPhase: (() => {}) as (p: "idle" | "listening" | "writing") => void,
  setProblem: (() => {}) as (p: { key: string } | null) => void,
  onText: (() => {}) as (said: string) => void,
}));

vi.mock("@synap-core/types/cell-bridge", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@synap-core/types/cell-bridge")>();
  return {
    ...real,
    postToFrame: (_frame: unknown, message: unknown) => {
      h.posted.push(message);
    },
  };
});
vi.mock("../../command-bar/input-extras", async () => {
  const { useState } = await import("react");
  return {
    useDictation: (opts: {
      onText: (said: string) => void;
      active?: boolean;
    }) => {
      if (h.throwOnUse) throw new Error("No QueryClient set");
      const [phase, setPhase] = useState<"idle" | "listening" | "writing">(
        "idle"
      );
      const [problem, setProblem] = useState<{ key: string } | null>(null);
      h.setPhase = setPhase;
      h.setProblem = setProblem;
      h.onText = opts.onText;
      h.active.push(opts.active ?? true);
      return {
        shown: h.shown,
        setup: false,
        phase,
        problem,
        start: () => h.calls.push("start"),
        stop: () => h.calls.push("stop"),
        cancel: () => h.calls.push("cancel"),
        dismiss() {},
      };
    },
  };
});

import { FrameDictationSlot, useFrameDictation } from "./use-frame-dictation";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const FRAME = { name: "frame" };
const OTHER = { name: "other" };

function Probe(props: { enabled: boolean; active: boolean }) {
  useFrameDictation({
    ...props,
    frame: () => FRAME as never,
  });
  return null;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
function render(node: ReactElement) {
  if (!host) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(node));
}
function fromWindow(source: unknown, data: unknown, origin = "null") {
  const event = new MessageEvent("message", { data, origin });
  Object.defineProperty(event, "source", { value: source });
  act(() => {
    window.dispatchEvent(event);
  });
}
const ask = (action: string, source: unknown = FRAME, origin = "null") =>
  fromWindow(source, { type: "synap:dictate", action }, origin);
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  h.posted = [];
  h.calls = [];
  h.active = [];
  h.shown = true;
  h.throwOnUse = false;
});

describe("the slot a frame mounts", () => {
  it("runs no dictation hook for an undeclared frame (no QueryClient needed)", () => {
    h.throwOnUse = true;
    expect(() =>
      render(
        <FrameDictationSlot
          enabled={false}
          active
          frame={() => FRAME as never}
        />
      )
    ).not.toThrow();
    expect(h.posted).toEqual([]);
  });

  it("runs the dictation for a declared one", () => {
    render(<FrameDictationSlot enabled active frame={() => FRAME as never} />);
    expect(h.posted).toEqual([{ type: "synap:dictation", state: "available" }]);
    ask("start");
    expect(h.calls).toEqual(["start"]);
  });
});

describe("a frame that did not declare dictate", () => {
  it("is posted nothing, is not answered and never asks the pod for the microphone", () => {
    render(<Probe enabled={false} active />);
    ask("start");
    fromWindow(FRAME, { type: "synap:dictation:ask" });
    expect(h.posted).toEqual([]);
    expect(h.calls).not.toContain("start");
    expect(h.active.every((a) => a === false)).toBe(true);
  });
});

describe("a frame that declared it", () => {
  it("is told nothing before it has started, then whether the host takes a request", () => {
    render(<Probe enabled active={false} />);
    expect(h.posted).toEqual([]);
    render(<Probe enabled active />);
    expect(h.posted).toEqual([{ type: "synap:dictation", state: "available" }]);
  });

  it("is told again when the host's availability changes", () => {
    h.shown = false;
    render(<Probe enabled active />);
    expect(h.posted).toEqual([
      { type: "synap:dictation", state: "unavailable" },
    ]);
    h.shown = true;
    render(<Probe enabled active />);
    expect(h.posted.at(-1)).toEqual({
      type: "synap:dictation",
      state: "available",
    });
  });

  it("answers a frame's ask with the state, from its own window only", () => {
    render(<Probe enabled active />);
    h.posted = [];
    fromWindow(FRAME, { type: "synap:dictation:ask" });
    expect(h.posted).toEqual([{ type: "synap:dictation", state: "available" }]);
    h.posted = [];
    fromWindow(OTHER, { type: "synap:dictation:ask" });
    fromWindow(FRAME, { type: "synap:dictation:ask" }, "https://evil.example");
    expect(h.posted).toEqual([]);
  });

  it("starts the recording on `start` while available, and answers unavailable when it is not", () => {
    render(<Probe enabled active />);
    ask("start");
    expect(h.calls).toEqual(["start"]);

    h.calls = [];
    h.posted = [];
    h.shown = false;
    render(<Probe enabled active />);
    h.posted = [];
    ask("start");
    expect(h.calls).toEqual([]);
    expect(h.posted).toEqual([
      { type: "synap:dictated", state: "error", reason: "unavailable" },
    ]);
  });

  it("tells each phase, then the words", () => {
    render(<Probe enabled active />);
    h.posted = [];
    ask("start");
    act(() => h.setPhase("listening"));
    ask("stop");
    expect(h.calls).toEqual(["start", "stop"]);
    act(() => h.setPhase("writing"));
    act(() => h.onText("hello there"));
    act(() => h.setPhase("idle"));
    expect(h.posted).toEqual([
      { type: "synap:dictated", state: "listening" },
      { type: "synap:dictated", state: "transcribing" },
      { type: "synap:dictated", state: "idle", text: "hello there" },
    ]);
  });

  it("tells a reason code when the recording fails", () => {
    render(<Probe enabled active />);
    h.posted = [];
    ask("start");
    act(() => h.setPhase("listening"));
    act(() => h.setProblem({ key: "voice.denied" }));
    act(() => h.setPhase("idle"));
    expect(h.posted.at(-1)).toEqual({
      type: "synap:dictated",
      state: "error",
      reason: "denied",
    });
  });

  it("never reports a recording nobody asked for", () => {
    render(<Probe enabled active />);
    h.posted = [];
    act(() => h.setPhase("listening"));
    act(() => h.setPhase("idle"));
    expect(h.posted).toEqual([]);
  });

  it("drops the recording on `cancel` and tells idle with no words", () => {
    render(<Probe enabled active />);
    ask("start");
    h.posted = [];
    h.calls = [];
    ask("cancel");
    expect(h.calls).toEqual(["cancel"]);
    expect(h.posted).toEqual([{ type: "synap:dictated", state: "idle" }]);
  });

  it("ignores a request from another window, another origin, or off the contract", () => {
    render(<Probe enabled active />);
    h.posted = [];
    h.calls = [];
    ask("start", OTHER);
    ask("start", FRAME, "https://evil.example");
    fromWindow(FRAME, { type: "synap:dictate", action: "pause" });
    fromWindow(FRAME, { type: "synap:command-bar:dictate", action: "start" });
    expect(h.calls).toEqual([]);
    expect(h.posted).toEqual([]);
  });

  it("stops the recording, sending nothing, when the frame stops", () => {
    render(<Probe enabled active />);
    ask("start");
    act(() => h.setPhase("listening"));
    h.posted = [];
    h.calls = [];
    render(<Probe enabled active={false} />);
    expect(h.calls).toContain("cancel");
    act(() => h.onText("late words"));
    act(() => h.setPhase("idle"));
    expect(h.posted).toEqual([]);
    // And a request after it stopped is not heard.
    ask("start");
    expect(h.calls).not.toContain("start");
  });

  it("stops hearing the frame when the host unmounts", () => {
    render(<Probe enabled active />);
    act(() => root!.unmount());
    root = createRoot(host!);
    h.calls = [];
    ask("start");
    expect(h.calls).toEqual([]);
  });
});
