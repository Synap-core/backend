// @vitest-environment jsdom
/**
 * The sheet's hand-back, as rendered: after the person's decision here, a
 * trusted app's registered origin is posted the result and the window closes;
 * an untrusted app gets nothing and the person is told they can close.
 *
 * An already-decided request tells the app (`already: true`) and says so in a
 * status line; sending and failed are said too; "you can close" shows only
 * when the window did not close itself.
 *
 * Negative control: with `SheetOutcome` not asking the trust read (posting for
 * any answer), the "untrusted" case fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const read = vi.hoisted(() => ({
  data: undefined as unknown,
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    proposals: { sheetTarget: { useQuery: () => read } },
  },
}));

import { SheetOutcome } from "./SheetOutcome";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "6c1f0a3e-0000-4000-8000-000000000001";
let root: Root | null = null;
const post = vi.fn();
const close = vi.spyOn(window, "close").mockImplementation(() => undefined);

beforeEach(() => {
  read.isError = false;
  read.refetch.mockClear();
  vi.useFakeTimers();
  post.mockReset();
  close.mockClear();
  Object.defineProperty(window, "opener", {
    value: { postMessage: post },
    configurable: true,
  });
});
afterEach(() => {
  vi.useRealTimers();
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mount(
  decided: boolean,
  status = "approved",
  decidedBy?: string,
  cannotDecide = false,
  returnTo: string | null = null
) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SheetOutcome
        proposalId={ID}
        status={status}
        decided={decided}
        decidedBy={decidedBy}
        cannotDecide={cannotDecide}
        sheet={{
          clientId: "https://app.example.com/c.json",
          returnTo,
          expectedRevision: null,
          state: null,
        }}
      />
    )
  );
  return host;
}

describe("SheetOutcome", () => {
  it("posts to the registered origin and closes, for a trusted app", () => {
    read.data = { trusted: true, redirectUris: ["https://app.example.com/cb"] };
    mount(true);
    expect(post).toHaveBeenCalledWith(
      { type: "synap:proposal-decided", id: ID, status: "approved" },
      "https://app.example.com"
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it("posts nothing for an untrusted app, and says the window can close", () => {
    read.data = { trusted: false };
    const host = mount(true);
    expect(post).not.toHaveBeenCalled();
    // Order: it tries to close itself at once, with no "close" line yet...
    expect(close).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain("You can close this window.");
    // ...and only when the window is still open after the grace, it says so.
    act(() => vi.advanceTimersByTime(400));
    expect(host.textContent).toContain("You can close this window.");
  });

  it("posts nothing before the person decided here", () => {
    read.data = { trusted: true, redirectUris: ["https://app.example.com/cb"] };
    mount(false, "pending");
    expect(post).not.toHaveBeenCalled();
  });

  it("someone who may not decide has a way back: the app hears `closed`", () => {
    read.data = { trusted: true, redirectUris: ["https://app.example.com/cb"] };
    const host = mount(false, "pending", undefined, true);
    expect(post).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Back to the app");
    act(() => host.querySelector("button")!.click());
    expect(post).toHaveBeenCalledWith(
      { type: "synap:proposal-decided", id: ID, status: "closed" },
      "https://app.example.com"
    );
    expect(close).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(400));
    expect(host.textContent).toContain("You can close this window.");
  });

  it("with no opener, the way back only closes, then says to close the window", () => {
    read.data = { trusted: true, redirectUris: ["https://app.example.com/cb"] };
    Object.defineProperty(window, "opener", {
      value: null,
      configurable: true,
    });
    const host = mount(
      false,
      "pending",
      undefined,
      true,
      "https://app.example.com/cb"
    );
    const before = window.location.href;
    act(() => host.querySelector("button")!.click());
    expect(post).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    expect(window.location.href).toBe(before);
    act(() => vi.advanceTimersByTime(400));
    expect(host.textContent).toContain("You can close this window.");
  });

  it("the way back works while the trust read is out: it closes, and posts nothing", () => {
    read.data = undefined;
    const host = mount(false, "pending", undefined, true);
    act(() => host.querySelector("button")!.click());
    expect(post).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("an already-decided request posts back and says so", () => {
    read.data = { trusted: true, redirectUris: ["https://app.example.com/cb"] };
    const host = mount(false, "approved", "Alex");
    expect(post).toHaveBeenCalledWith(
      {
        type: "synap:proposal-decided",
        id: ID,
        status: "approved",
        already: true,
      },
      "https://app.example.com"
    );
    const line = host.querySelector('[role="status"]');
    expect(line?.textContent).toContain("Already decided by Alex");
  });

  it("says it is sending while the trust read is out", () => {
    read.data = undefined;
    const host = mount(true);
    expect(post).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Sending your answer"
    );
  });

  it("says it failed, with a retry that asks again", () => {
    read.data = undefined;
    read.isError = true;
    const host = mount(true);
    expect(post).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "couldn’t send your answer"
    );
    act(() => host.querySelector("button")!.click());
    expect(read.refetch).toHaveBeenCalledOnce();
  });

  it("an expired request posts nothing, says so, and takes the close path", () => {
    read.data = { trusted: true, redirectUris: ["https://app.example.com/cb"] };
    const host = mount(false, "expired");
    expect(post).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Already decided"
    );
    act(() => vi.advanceTimersByTime(400));
    expect(host.textContent).toContain("You can close this window.");
  });
});
