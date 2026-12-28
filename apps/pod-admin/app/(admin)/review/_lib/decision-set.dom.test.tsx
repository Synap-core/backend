// @vitest-environment jsdom
/**
 * `/review?decisions=<ids>` in a real DOM, entered through `ReviewPage`: one
 * press accepts a set of proposed decisions through `entities.updateMany`.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the press sends exactly the decisions drawn, bound to `proposed` (rules
 *    out "a link id is accepted because the link names it": one already
 *    rejected, one that is a task, and one the reader cannot see are in the
 *    link and never sent);
 *  - a set past the list's cap is sent whole and the button says how many;
 *  - what the pod did not write is named with its reason, and the receipt
 *    counts only what it wrote (rules out "sent = accepted");
 *  - a failed read says so, never "nothing waits".
 *
 * Stood in: the tRPC client (the batch door's own behaviour for a person and
 * an agent is `status-move-grant.pglite.test.ts`), the router, the toast.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const id = (n: number) =>
  `6f1c2c1e-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Read = {
  data?: { entity: Record<string, unknown> };
  error?: { data: { code: string }; message: string };
};
const h = vi.hoisted(() => ({
  search: "",
  reads: {} as Record<string, unknown>,
  sent: [] as Array<{ items: Array<{ id: string; patch: unknown }> }>,
  answer: undefined as unknown,
  /** The accepted option the lifecycle declares; null = none human-only. */
  humanAccept: true,
  /** The next press throws (a network failure), once. */
  throwNext: false,
  receipts: [] as Array<{ title: string; tone: string }>,
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/review",
  useRouter: () => ({ push() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../_lib/receipt/decision-receipt-toast", () => ({
  showReceipt: (r: { title: string; tone: string }) => h.receipts.push(r),
}));
vi.mock("../../../../lib/i18n/locale-provider", async (original) => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    ...(await original<object>()),
    useConsoleLocale: () => "en",
    useT: (catalogs: Parameters<typeof createT>[1]) => createT("en", catalogs),
  };
});
vi.mock("../../../../lib/trpc", () => {
  const utils: unknown = new Proxy(() => undefined, {
    get: () => utils,
    apply: () => Promise.resolve(),
  });
  return {
    trpc: {
      useUtils: () => utils,
      useQueries: (build: (q: unknown) => string[]) =>
        build({ entities: { get: (i: { id: string }) => i.id } }).map((i) => ({
          isLoading: false,
          error: null,
          refetch() {},
          ...(h.reads[i] as object),
        })),
      lifecycle: {
        get: {
          useQuery: () => ({
            isLoading: false,
            error: null,
            data: {
              property: "decisionStatus",
              options: [
                { key: "proposed", category: "open" },
                {
                  key: "accepted",
                  category: "done",
                  ...(h.humanAccept ? { humanOnly: true } : {}),
                },
                { key: "superseded", category: "lost" },
                { key: "rejected", category: "lost", humanOnly: true },
              ],
            },
          }),
        },
      },
      entities: {
        updateMany: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async (input: (typeof h.sent)[number]) => {
              h.sent.push(input);
              if (h.throwNext) {
                h.throwNext = false;
                throw new Error("network down");
              }
              return (
                h.answer ?? {
                  applied: input.items.map((i) => i.id),
                  denied: [],
                  skipped: [],
                }
              );
            },
          }),
        },
      },
    },
  };
});

import { ReviewPage } from "./review-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.reads = {};
  h.sent.length = 0;
  h.receipts.length = 0;
  h.answer = undefined;
  h.humanAccept = true;
  h.throwNext = false;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const entity = (n: number, over: Record<string, unknown> = {}): Read => ({
  data: {
    entity: {
      id: id(n),
      type: "decision",
      title: `Decision ${n}`,
      status: "proposed",
      properties: {},
      ...over,
    },
  },
});
function open(reads: Record<string, Read>) {
  h.reads = reads;
  h.search = `decisions=${Object.keys(reads).join(",")}`;
  act(() => root.render(<ReviewPage viewer={{} as never} />));
}
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(label)
  );
const press = (label: string) =>
  act(async () => {
    const b = button(label);
    expect(b, `the button "${label}"`).toBeTruthy();
    b!.click();
  });

/** "Accept all N" asks once: the press, then the button that says "Accept N". */
const acceptAll = async (label: string) => {
  await press(label);
  await press(`Accept ${label.match(/\d+$/)![0]}`);
};

describe("/review?decisions=: accept a set in one press", () => {
  it("sends only the decisions still proposed, bound to that status", async () => {
    open({
      [id(1)]: entity(1),
      // The status column empty: the property says it, as the pod reads it.
      [id(2)]: entity(2, {
        status: null,
        properties: { decisionStatus: "proposed" },
      }),
      [id(3)]: entity(3, { status: "rejected" }),
      [id(4)]: entity(4, { type: "task" }),
      [id(5)]: { error: { data: { code: "NOT_FOUND" }, message: "gone" } },
    });
    expect(host.textContent).toContain("Decision 1");
    expect(host.textContent).not.toContain("Decision 3");
    expect(host.textContent).toContain("3 of this set no longer wait for you");
    await acceptAll("Accept all 2");
    expect(h.sent).toEqual([
      {
        items: [1, 2].map((n) => ({
          id: id(n),
          patch: {
            properties: { decisionStatus: "accepted" },
            expectedStatus: "proposed",
          },
        })),
      },
    ]);
    expect(h.receipts).toEqual([
      expect.objectContaining({
        title: "Accepted 2 decisions",
        tone: "success",
      }),
    ]);
  });

  it("a set past the list's cap is one call, whole", async () => {
    const all = Array.from({ length: 28 }, (_, i) => i + 1);
    open(Object.fromEntries(all.map((n) => [id(n), entity(n)])));
    expect(button("Show all 28")).toBeTruthy();
    await acceptAll("Accept all 28");
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.items.map((i) => i.id)).toEqual(all.map(id));
  });

  it("names what the pod did not write, and counts only what it did", async () => {
    h.answer = {
      applied: [id(1)],
      denied: [],
      skipped: [{ id: id(2), reason: "Its status changed" }],
    };
    open({ [id(1)]: entity(1), [id(2)]: entity(2) });
    await acceptAll("Accept all 2");
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "Decision 2: Its status changed"
    );
    expect(h.receipts.map((r) => r.title)).toEqual([
      "Accepted 1 of 2 decisions",
    ]);
  });

  it("a failed read is said, never read as nothing waiting", () => {
    open({
      [id(1)]: {
        error: { data: { code: "INTERNAL_SERVER_ERROR" }, message: "boom" },
      },
    });
    expect(host.textContent).toContain(
      "Some of these decisions couldn’t be read."
    );
    expect(host.textContent).not.toContain("Nothing in this set waits");
    expect(button("Accept")).toBeUndefined();
  });
});

describe("/review?decisions=: the press asks, explains and receipts", () => {
  it("Accept all swaps for one sentence with Confirm and Cancel; Cancel writes nothing", async () => {
    open({ [id(1)]: entity(1), [id(2)]: entity(2) });
    await press("Accept all 2");
    expect(h.sent).toEqual([]);
    expect(host.textContent).toContain(
      "2 decisions will be marked accepted. This page has no undo: open a decision to change it afterwards."
    );
    expect(host.textContent).not.toContain("not shown");
    // The press was swapped, not kept beside the question.
    expect(button("Accept all 2")).toBeUndefined();
    expect(
      [...host.querySelectorAll("button")].map((b) => b.textContent)
    ).toEqual(["Accept 2", "Cancel"]);
    await press("Cancel");
    expect(h.sent).toEqual([]);
    expect(button("Accept all 2")).toBeTruthy();
  });

  it("the confirm names how many are not shown and the button carries the count", async () => {
    const all = Array.from({ length: 28 }, (_, i) => i + 1);
    open(Object.fromEntries(all.map((n) => [id(n), entity(n)])));
    await press("Accept all 28");
    expect(host.textContent).toContain(
      "28 decisions will be marked accepted."
    );
    expect(host.textContent).toContain("20 more not shown.");
    expect(button("Accept 28")).toBeTruthy();
    await press("Cancel");
    await press("Show all 28");
    await press("Accept all 28");
    expect(host.textContent).not.toContain("not shown");
  });

  it("with some decisions unread, Accept all is not offered (it would leave them out)", async () => {
    open({
      [id(1)]: entity(1),
      [id(2)]: {
        error: { data: { code: "INTERNAL_SERVER_ERROR" }, message: "boom" },
      },
    });
    expect(host.textContent).toContain("couldn’t be read");
    expect(host.textContent).toContain("Decision 1");
    expect(button("Accept")).toBeUndefined();
  });

  it("with no human-only accept option it says why, instead of hiding the button", () => {
    h.humanAccept = false;
    open({ [id(1)]: entity(1) });
    expect(button("Accept")).toBeUndefined();
    expect(host.textContent).toContain(
      "no accepted step reserved for a person"
    );
  });

  it("after a full success: ONE receipt with a door back, not 'Nothing waits' beside 'no longer wait'", async () => {
    open({ [id(1)]: entity(1), [id(2)]: entity(2) });
    await acceptAll("Accept all 2");
    // The pod's re-read answers "accepted": the rows no longer wait.
    h.reads = {
      [id(1)]: entity(1, { status: "accepted" }),
      [id(2)]: entity(2, { status: "accepted" }),
    };
    act(() => root.render(<ReviewPage viewer={{} as never} />));
    expect(host.textContent).toContain("2 decisions accepted.");
    expect(host.querySelector("a[href='/review']")?.textContent).toBe(
      "Back to Review"
    );
    expect(host.textContent).not.toContain("Nothing in this set waits");
    expect(host.textContent).not.toContain("no longer wait");
    // The count heading would say "0 decisions waiting" beside the receipt.
    expect(host.textContent).not.toContain("0 decisions waiting");
  });

  it("a failure list from an earlier press is cleared when a retry throws", async () => {
    h.answer = {
      applied: [id(1)],
      denied: [],
      skipped: [{ id: id(2), reason: "Its status changed" }],
    };
    open({ [id(1)]: entity(1), [id(2)]: entity(2) });
    await acceptAll("Accept all 2");
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "Decision 2"
    );
    h.throwNext = true;
    await acceptAll("Accept all 2");
    // The old list described the earlier press, not this one: the toast says
    // it failed and the re-read lists what still waits.
    expect(host.querySelector("[role=alert]")).toBeNull();
    expect(h.receipts.at(-1)).toEqual(
      expect.objectContaining({ title: "Couldn’t accept these decisions" })
    );
    h.answer = undefined;
    await acceptAll("Accept all 2");
    expect(host.querySelector("[role=alert]")).toBeNull();
  });
});
