// @vitest-environment jsdom
/**
 * The sheet's hand-back, as rendered: after the person's decision here, a
 * trusted app's registered origin is posted the result and the window closes;
 * an untrusted app gets nothing and the person is told they can close.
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
  post.mockReset();
  close.mockClear();
  Object.defineProperty(window, "opener", {
    value: { postMessage: post },
    configurable: true,
  });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mount(decided: boolean) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SheetOutcome
        proposalId={ID}
        status="approved"
        decided={decided}
        sheet={{
          clientId: "https://app.example.com/c.json",
          returnTo: null,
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
    expect(close).not.toHaveBeenCalled();
    expect(host.textContent).toContain("You can close this window.");
  });

  it("posts nothing before the person decided here", () => {
    read.data = { trusted: true, redirectUris: ["https://app.example.com/cb"] };
    mount(false);
    expect(post).not.toHaveBeenCalled();
  });
});
