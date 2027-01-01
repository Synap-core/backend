// @vitest-environment jsdom
/**
 * An approval the pod is slow to answer: said after a few seconds, then the
 * request is read again. Never a second approval: this piece holds no door.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  query: vi.fn(),
  setData: vi.fn(),
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: { proposals: { get: { query: h.query } } },
      proposals: { get: { setData: h.setData } },
    }),
  },
}));

import { SlowAnswer } from "./slow-answer";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "6c1f0a3e-0000-4000-8000-000000000001";
let root: Root;
let host: HTMLElement;
const draw = (sending: boolean) =>
  act(() => root.render(<SlowAnswer proposalId={ID} sending={sending} />));
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  h.query.mockReset().mockResolvedValue({ id: ID, status: "approved" });
  h.setData.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("SlowAnswer", () => {
  it("says the pod is still working after a few seconds, then reads the request again", async () => {
    draw(true);
    await pass(4_000);
    expect(host.textContent).toBe("");
    await pass(1_500);
    expect(host.textContent).toContain("still working on it");
    expect(h.query).not.toHaveBeenCalled();
    await pass(10_000);
    expect(h.query).toHaveBeenCalledTimes(1);
    expect(h.query).toHaveBeenCalledWith({ proposalId: ID });
    // What it read is what the page now draws.
    expect(h.setData).toHaveBeenCalledWith(
      { proposalId: ID },
      { id: ID, status: "approved" }
    );
    expect(host.textContent).toContain("Reload the page");
  });

  it("a failed re-read leaves the request on screen and is tried again", async () => {
    h.query.mockRejectedValue(new Error("offline"));
    draw(true);
    await pass(31_000);
    expect(h.query).toHaveBeenCalledTimes(2);
    expect(h.setData).not.toHaveBeenCalled();
  });

  it("goes away, and stops reading, once the pod answered", async () => {
    draw(true);
    await pass(6_000);
    draw(false);
    expect(host.textContent).toBe("");
    await pass(60_000);
    expect(h.query).not.toHaveBeenCalled();
  });
});
