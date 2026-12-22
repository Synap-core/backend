// @vitest-environment jsdom
/**
 * The host's search and stage filter reach a RUNNING frame as one live
 * `synap:update` (frame contract 55), never as a reload: the same iframe
 * element stays, no second init is sent, an unchanged narrow posts nothing,
 * and a narrow with the same value (a new but equal object) posts nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CellFrameViewNarrow } from "@synap-core/types/cell-bridge";

const posted = vi.hoisted(
  () => [] as Array<{ frame: unknown; message: Record<string, unknown> }>
);
vi.mock("@synap-core/types/cell-bridge", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postToFrame: (frame: unknown, message: Record<string, unknown>) => {
    posted.push({ frame, message });
  },
}));

import { useRef } from "react";
import { narrowKey, useFrameNarrow } from "./use-frame-narrow";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({ narrow }: { narrow?: CellFrameViewNarrow | null }) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  useFrameNarrow(frameRef, narrow);
  return createElement("iframe", { ref: frameRef, title: "frame" });
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  posted.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (el: ReactElement) => act(() => root.render(el));

describe("useFrameNarrow", () => {
  it("a changed narrow posts exactly one synap:update on the same iframe, and no init", () => {
    render(createElement(Harness, { narrow: { search: "a" } }));
    const iframe = host.querySelector("iframe");
    expect(iframe).not.toBeNull();
    // The mount is the init's business: nothing is posted.
    expect(posted).toEqual([]);

    render(createElement(Harness, { narrow: { search: "ac" } }));
    expect(posted).toHaveLength(1);
    expect(posted[0]!.message).toEqual({
      type: "synap:update",
      context: { narrow: { search: "ac" } },
    });
    expect(posted[0]!.frame).toBe(iframe!.contentWindow);
    expect(posted.some((p) => p.message.type === "synap:init")).toBe(false);
    // The frame was not rebuilt: the same element.
    expect(host.querySelector("iframe")).toBe(iframe);
  });

  it("an equal narrow (a new object, the same value) posts nothing", () => {
    render(
      createElement(Harness, { narrow: { search: "a", statuses: ["open"] } })
    );
    render(
      createElement(Harness, { narrow: { search: "a", statuses: ["open"] } })
    );
    expect(posted).toEqual([]);
  });

  it("clearing the narrow posts an empty one, so the frame draws the whole saved view", () => {
    render(createElement(Harness, { narrow: { statuses: ["open"] } }));
    render(createElement(Harness, { narrow: null }));
    expect(posted).toHaveLength(1);
    expect(posted[0]!.message).toEqual({
      type: "synap:update",
      context: { narrow: {} },
    });
  });

  it("narrowKey is by value", () => {
    expect(narrowKey({ search: "a" })).toBe(narrowKey({ search: "a" }));
    expect(narrowKey({ search: "a" })).not.toBe(narrowKey({ search: "b" }));
    expect(narrowKey(null)).toBe(narrowKey(undefined));
  });
});
