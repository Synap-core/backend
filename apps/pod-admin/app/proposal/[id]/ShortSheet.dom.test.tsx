// @vitest-environment jsdom
/**
 * The confirm window's short view, as used: when its button works, what an
 * approval names, what a changed request shows, what Close says, and the way
 * to the whole request. The decision hook is the real one; the pod's answers
 * are set here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const pod = vi.hoisted(() => ({
  request: undefined as unknown,
  fresh: true,
  refetch: vi.fn(),
  approve: vi.fn(),
  approving: false,
  handlers: {} as {
    onSuccess?: (r: unknown) => void;
    onError?: (e: unknown) => void;
  },
}));
vi.mock("../../../lib/trpc", () => {
  const utils = (): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) =>
        typeof key === "string" && key !== "then" ? utils() : undefined,
    });
  const query = (data: unknown) => ({
    useQuery: () => ({ data, isError: false, isFetching: false }),
  });
  const mutation = {
    useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  };
  return {
    trpc: {
      useUtils: utils,
      users: { me: query({ locale: "en" }) },
      presence: { sensitivity: query(null) },
      proposals: {
        get: {
          useQuery: () => ({
            data: pod.request,
            isError: false,
            isFetchedAfterMount: pod.fresh,
            refetch: pod.refetch,
          }),
        },
        sheetTarget: query({
          trusted: true,
          redirectUris: ["https://app.example.com/cb"],
        }),
        reject: mutation,
        revise: mutation,
      },
    },
  };
});
vi.mock("../../_lib/presence/use-approve", () => ({
  useApproveProposal: (handlers: typeof pod.handlers) => {
    pod.handlers = handlers;
    return {
      mutate: pod.approve,
      mutateAsync: pod.approve,
      isPending: pod.approving,
      isSending: false,
    };
  },
}));
vi.mock("./ProposalReview", () => ({
  ProposalReview: () => <div data-whole="">The whole request</div>,
}));

import { READ_MS } from "./ShortSheet";
import { SheetReview } from "./SheetReview";
import { APP_ID, REQUEST_ID, emailRequest } from "./short-sheet-fixture";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const post = vi.fn();
const closeWindow = vi
  .spyOn(window, "close")
  .mockImplementation(() => undefined);

const draw = (expectedRevision: number | null = null) =>
  act(async () =>
    root.render(
      <SheetReview
        proposalId={REQUEST_ID}
        sheet={{
          clientId: APP_ID,
          returnTo: null,
          expectedRevision,
          state: null,
        }}
      />
    )
  );
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const button = (name: string) =>
  host.querySelector<HTMLButtonElement>(`[data-short-${name}]`);
const press = (name: string) => act(async () => button(name)!.click());

beforeEach(() => {
  vi.useFakeTimers();
  pod.request = emailRequest();
  pod.fresh = true;
  pod.approving = false;
  pod.refetch.mockReset();
  pod.approve.mockReset();
  post.mockReset();
  closeWindow.mockClear();
  Object.defineProperty(window, "opener", {
    value: { postMessage: post },
    configurable: true,
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("the short confirm window", () => {
  it("draws the facts, and gives the focus to its title", async () => {
    await draw();
    for (const word of [
      "Asked by Atelier",
      "Ada Lovelace, ada@exemple.fr",
      "grace@exemple.fr",
      "Facture F-2031",
      "Merci, bonne journée.",
    ])
      expect(host.textContent).toContain(word);
    expect(document.activeElement?.textContent).toBe("Send this email?");
  });

  it("the button works once the request has been on screen long enough", async () => {
    await draw();
    await wait(READ_MS - 50);
    expect(button("approve")!.disabled).toBe(true);
    await press("approve");
    expect(pod.approve).not.toHaveBeenCalled();
    await wait(60);
    expect(button("approve")!.disabled).toBe(false);
    await press("approve");
    expect(pod.approve).toHaveBeenCalledOnce();
    expect(pod.approve).toHaveBeenCalledWith({
      proposalId: REQUEST_ID,
      expectedRevision: 0,
    });
  });

  it("waits for the pod's answer of now, not a copy kept in the browser", async () => {
    pod.fresh = false;
    await draw();
    expect(button("approve")).toBeNull();
    expect(host.textContent).not.toContain("Facture");
  });

  it("a changed request is drawn, said, and asked again at its new revision", async () => {
    await draw();
    await wait(READ_MS);
    pod.request = {
      ...emailRequest({ parameters: { body: "A new text." } }),
      revisionHistory: [{}],
    };
    await draw();
    expect(host.textContent).toContain("A new text.");
    expect(host.textContent).toContain(
      "This request changed; review it again."
    );
    expect(button("approve")!.disabled).toBe(true);
    await wait(READ_MS);
    await press("approve");
    expect(pod.approve).toHaveBeenCalledWith({
      proposalId: REQUEST_ID,
      expectedRevision: 1,
    });
  });

  it("says a change since what the app showed", async () => {
    await draw(3);
    expect(host.textContent).toContain(
      "This request changed; review it again."
    );
  });

  it("an approval the pod refused reads the request again", async () => {
    await draw();
    await wait(READ_MS);
    pod.approving = true;
    await draw();
    pod.approving = false;
    await draw();
    expect(pod.refetch).toHaveBeenCalledOnce();
    expect(post).not.toHaveBeenCalled();
  });

  it("an approval hands the result back once the request reads approved", async () => {
    await draw();
    await wait(READ_MS);
    await act(async () => pod.handlers.onSuccess!({ success: true }));
    expect(pod.refetch).toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(button("approve")).toBeNull();
    pod.request = { ...emailRequest(), status: "approved" };
    await draw();
    expect(post).toHaveBeenCalledWith(
      { type: "synap:proposal-decided", id: REQUEST_ID, status: "approved" },
      "https://app.example.com"
    );
    expect(host.querySelector("[data-whole]")).toBeNull();
  });

  it("Close decides nothing: the app hears `closed`", async () => {
    await draw();
    await press("close");
    expect(pod.approve).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith(
      { type: "synap:proposal-decided", id: REQUEST_ID, status: "closed" },
      "https://app.example.com"
    );
    expect(closeWindow).toHaveBeenCalledOnce();
  });

  it("See everything shows the whole request in place", async () => {
    await draw();
    await press("see-all");
    await wait(0);
    expect(host.querySelector("[data-whole]")).not.toBeNull();
    expect(button("approve")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("a request it cannot say in short is drawn whole", async () => {
    pod.request = emailRequest({ parameters: { cc: "alan@exemple.fr" } });
    await draw();
    await wait(0);
    expect(host.querySelector("[data-whole]")).not.toBeNull();
  });
});
