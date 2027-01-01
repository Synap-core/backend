// @vitest-environment jsdom
/**
 * A goal's lead and its latest word (`GoalLeadBlock`): the REAL block over a
 * tRPC stub that answers the room's messages, `sendLine.preview` and records
 * `sendLine.send` and `tracks.setLead`. Pinned here: each state (loading, a
 * room nobody wrote in, a failed read, a closed goal, a long word, an open
 * question drawn once), the one composer (the line says who gets it, the same
 * clientRequestId on a retry of the same words, the text kept on failure, a
 * sentence for each of the five deliveries, a question answered only by the
 * Answer button, Send not
 * filled when another primary shows), and who leads (a menu of the goal's
 * ACTIVE sessions only, none when there are none).
 *
 * NOT covered: the beside panel itself (the door is pinned as the room's
 * link; a plain click opening beside is `beside-door`'s), a real tRPC
 * round trip, the phone-width layout (classes only), and French.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  ROOM: "5b1c2c1e-0000-4000-8000-0000000000aa",
  GOAL: "8ee85334-618c-4b5f-b918-7478337ee227",
  /** Newest first, as `chat.getMessages` answers; or a read in flight / failed. */
  messages: [] as unknown[] | "loading" | "failed",
  messagesAsked: [] as unknown[],
  refetched: 0,
  preview: undefined as unknown,
  /** What `sendLine.send` does: resolve with a delivery, or throw. */
  send: null as null | ((input: unknown) => Promise<unknown>),
  sent: [] as Array<Record<string, unknown>>,
  setLead: [] as Array<Record<string, unknown>>,
  invalidated: [] as string[],
  toasts: [] as string[],
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => `/open/track/${h.GOAL}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addToast: ({ title }: { title: string }) => void h.toasts.push(title),
}));
vi.mock("../../../../lib/trpc", async () => {
  const { useState } = await import("react");
  /** A mutation with the one state the block reads: pending. */
  const mutation =
    (run: (input: Record<string, unknown>) => Promise<unknown>) => () => {
      const [isPending, setPending] = useState(false);
      return {
        isPending,
        mutateAsync: async (input: Record<string, unknown>) => {
          setPending(true);
          try {
            return await run(input);
          } finally {
            setPending(false);
          }
        },
      };
    };
  const invalidate = (name: string) => async () =>
    void h.invalidated.push(name);
  return {
    trpc: {
      useUtils: () => ({
        chat: { getMessages: { invalidate: invalidate("chat.getMessages") } },
        tracks: { get: { invalidate: invalidate("tracks.get") } },
        sendLine: { preview: { invalidate: invalidate("sendLine.preview") } },
      }),
      chat: {
        getMessages: {
          useQuery: (input: unknown, options?: { enabled?: boolean }) => {
            if (options?.enabled !== false) h.messagesAsked.push(input);
            const off = options?.enabled === false;
            return {
              data:
                Array.isArray(h.messages) && !off
                  ? { messages: h.messages, hasMore: false }
                  : undefined,
              isLoading: !off && h.messages === "loading",
              error: !off && h.messages === "failed" ? new Error("boom") : null,
              refetch: async () => void (h.refetched += 1),
            };
          },
        },
      },
      sendLine: {
        preview: {
          useQuery: () => ({
            data: h.preview,
            isLoading: false,
            error: null,
          }),
        },
        send: {
          useMutation: mutation(async (input) => {
            h.sent.push(input);
            if (!h.send) throw new Error("no send stub");
            return h.send(input);
          }),
        },
      },
      tracks: {
        setLead: {
          useMutation: mutation(async (input) => {
            h.setLead.push(input);
            return { status: "held" };
          }),
        },
      },
    },
  };
});

import { en as ROW_EN } from "../../../(admin)/components/copy";
import { GoalLeadBlock, useLeadControl, type LeadControl } from "./goal-lead";
import { en } from "./goal-lead-copy";

// jsdom has no `CSS.escape`; a menu that takes the keyboard asks for it.
globalThis.CSS ??= { escape: (v: string) => v } as typeof CSS;
// The renderer is loaded on demand: loaded once here, so a draw finds it ready.
beforeAll(async () => {
  await import("../content/markdown-view");
}, 60_000);

let root: Root | null = null;
let host: HTMLElement;
const settle = (ms = 20) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const NOW = new Date().toISOString();
const agent = (id: string, content: string, extra: object = {}) => ({
  id,
  role: "assistant",
  authorType: "ai_agent",
  content,
  timestamp: NOW,
  ...extra,
});
const ME = "me";
const LEAD = {
  sessionId: "s-lead",
  title: "The lead",
  channelId: null,
  status: "active",
};
const person = (id: string, content: string, userId = ME) => ({
  id,
  role: "user",
  authorType: "human",
  userId,
  content,
  timestamp: NOW,
});

type Props = Partial<Parameters<typeof GoalLeadBlock>[0]>;

function Harness(props: Props) {
  const control = useLeadControl(h.GOAL);
  return (
    <GoalLeadBlock
      goalId={h.GOAL}
      conversationId={h.ROOM}
      lead={null}
      led={false}
      closed={false}
      quietSend={false}
      viewerId={ME}
      inNeedsYou={[]}
      sessions={[]}
      control={control as LeadControl}
      {...props}
    />
  );
}

const mount = async (props: Props = {}) => {
  act(() => root!.render(<Harness {...props} />));
  await settle();
};
const text = () => host.textContent ?? "";
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label
  );
const type = async (value: string) => {
  const box = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};
const press = async (el: HTMLElement) => {
  await act(async () => {
    el.focus();
    el.click();
  });
  await settle(300);
};

beforeEach(() => {
  h.messages = [];
  h.messagesAsked = [];
  h.refetched = 0;
  h.preview = undefined;
  h.send = async () => ({ messageId: "m-new", delivery: "delivered" });
  h.sent = [];
  h.setLead = [];
  h.invalidated = [];
  h.toasts = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

describe("the lead's latest word", () => {
  it("draws the newest agent message with who and when, in the console's renderer", async () => {
    h.messages = [
      agent("a2", "The **second** report is ready."),
      agent("a1", "older"),
    ];
    await mount();
    const word = host.querySelector('[data-testid="goal-lead-word"]')!;
    expect(word.textContent).toContain(en["goal.lead.byAgent"]);
    expect(word.querySelector("strong")?.textContent).toBe("second");
    expect(word.querySelector("time")).not.toBeNull();
    expect(text()).not.toContain("older");
    expect(h.messagesAsked).toEqual([{ threadId: h.ROOM, limit: 30 }]);
  });

  it("the door to the rest is the room's own link", async () => {
    h.messages = [agent("a", "hi")];
    await mount();
    const door = [...host.querySelectorAll("a")].find(
      (a) => a.textContent === en["goal.lead.door"]
    )!;
    expect(door.getAttribute("href")).toBe(`/open/channel/${h.ROOM}`);
  });

  it("a long word is clamped, and read whole on request", async () => {
    h.messages = [agent("a", "word ".repeat(300))];
    await mount();
    const clamped = () =>
      host.querySelector('[data-testid="goal-lead-word"] [data-clamped]');
    expect(clamped()).not.toBeNull();
    await press(button(en["goal.lead.readAll"])!);
    expect(clamped()).toBeNull();
    expect(button(en["goal.lead.readLess"])).toBeDefined();
  });

  it("a short word has no clamp and no toggle", async () => {
    h.messages = [agent("a", "short")];
    await mount();
    expect(button(en["goal.lead.readAll"])).toBeUndefined();
  });

  it("an open question is left to Needs you: said once, never drawn here", async () => {
    h.messages = [
      agent("q", "EU or US?", { metadata: { roomPost: { kind: "question" } } }),
    ];
    await mount({ lead: LEAD, inNeedsYou: [LEAD.sessionId] });
    expect(text()).toContain(en["goal.lead.asking"]);
    expect(text()).not.toContain("EU or US?");
    expect(host.querySelector('[data-testid="goal-lead-word"]')).toBeNull();
  });

  it("a question Needs you does not show is drawn here, and only Answer answers it", async () => {
    h.messages = [
      agent("q", "EU or US?", { metadata: { roomPost: { kind: "question" } } }),
    ];
    h.preview = { holder: null, question: { id: "q", kind: "question" } };
    await mount({ lead: LEAD, inNeedsYou: ["another-session"] });
    expect(text()).toContain("EU or US?");
    expect(text()).toContain(en["goal.lead.question"]);
    expect(text()).not.toContain(en["goal.lead.asking"]);
    expect(button(en["goal.lead.send"])).toBeUndefined();

    await type("Tell me more");
    await press(button(en["goal.lead.beside"])!);
    await type("EU");
    await press(button(en["goal.lead.answer"])!);
    expect(h.sent.map((s) => s["answering"])).toEqual([null, "q"]);
  });

  it("a question a line may not answer has no Answer button", async () => {
    h.messages = [
      agent("q", "Approve it?", {
        metadata: { roomPost: { kind: "question" } },
      }),
    ];
    h.preview = { holder: null, question: { id: "q", kind: "commitment" } };
    await mount();
    expect(text()).toContain("Approve it?");
    expect(button(en["goal.lead.answer"])).toBeUndefined();
    expect(button(en["goal.lead.send"])).toBeDefined();
  });

  it("another person's words are never signed You", async () => {
    h.messages = [person("p", "Where are we?", "somebody-else")];
    await mount();
    const line = host.querySelector('[data-testid="goal-lead-mine"]')!;
    expect(line.textContent).toContain(en["goal.lead.byPerson"]);
    expect(line.textContent).not.toContain(en["goal.lead.byYou"]);
  });

  it("the person's own line waits, marked, until the lead answers", async () => {
    h.messages = [person("p", "Where are we?"), agent("a", "Drafting.")];
    await mount();
    const mine = host.querySelector('[data-testid="goal-lead-mine"]')!;
    expect(mine.textContent).toContain("Where are we?");
    expect(mine.textContent).toContain(en["goal.lead.waiting"]);
    h.messages = [
      agent("a2", "Here it is."),
      person("p", "Where are we?"),
      agent("a", "Drafting."),
    ];
    await mount();
    expect(host.querySelector('[data-testid="goal-lead-mine"]')).toBeNull();
  });
});

describe("states", () => {
  it("a read in flight is a skeleton named for what loads", async () => {
    h.messages = "loading";
    await mount();
    const status = host.querySelector('[role="status"][aria-busy="true"]')!;
    expect(status.getAttribute("aria-label")).toBe(en["goal.lead.loading"]);
  });

  it("a room nobody wrote in invites the first question; it is not an error", async () => {
    h.messages = [];
    await mount();
    expect(text()).toContain(en["goal.lead.empty"]);
    expect(text()).not.toContain(en["goal.lead.failed"]);
    expect(host.querySelector("textarea")).not.toBeNull();
    // Nothing came earlier: the door does not say so.
    expect(text()).toContain(en["goal.lead.doorEmpty"]);
    expect(text()).not.toContain(en["goal.lead.door"]);
  });

  it("a goal with no room yet asks nothing of the room and invites the same", async () => {
    await mount({ conversationId: null });
    expect(h.messagesAsked).toEqual([]);
    expect(text()).toContain(en["goal.lead.empty"]);
    expect(host.querySelector("textarea")).not.toBeNull();
  });

  it("a failed read says so with Try again, never an empty room", async () => {
    h.messages = "failed";
    await mount();
    expect(text()).toContain(en["goal.lead.failed"]);
    expect(text()).not.toContain(en["goal.lead.empty"]);
    await press(button(ROW_EN["retry"])!);
    expect(h.refetched).toBe(1);
  });

  it("a closed goal keeps the transcript door and no composer, and reads nothing", async () => {
    h.messages = [agent("a", "Done.")];
    await mount({ closed: true });
    expect(host.querySelector("textarea")).toBeNull();
    expect(text()).toContain(en["goal.lead.door"]);
    expect(h.messagesAsked).toEqual([]);
  });

  it("a pod that does not say draws nothing", async () => {
    await mount({ conversationId: undefined });
    expect(host.querySelector('[data-testid="goal-lead"]')).toBeNull();
  });
});

describe("the composer", () => {
  it("says in one line who gets the line", async () => {
    h.preview = { holder: { kind: "session", title: "Writer" } };
    await mount();
    expect(
      host.querySelector('[data-testid="goal-lead-to"]')?.textContent
    ).toBe("Goes to Writer, who leads this goal.");
  });

  it("says nobody leads when nobody does", async () => {
    h.preview = { holder: null };
    await mount();
    expect(
      host.querySelector('[data-testid="goal-lead-to"]')?.textContent
    ).toBe(en["goal.lead.to.nobody"]);
  });

  it("Send is empty-disabled, and quiet when the page has another primary", async () => {
    await mount({ quietSend: true });
    const send = button(en["goal.lead.send"])!;
    expect(send.disabled).toBe(true);
    // HeroUI draws a filled primary with its `primary` colour class.
    expect(send.className).not.toMatch(/bg-primary\b/);
    act(() => root!.unmount());
    root = createRoot(host);
    await mount({ quietSend: false });
    expect(button(en["goal.lead.send"])!.className).toMatch(/bg-primary\b/);
  });

  it("sends under a client id, answering nothing, and keeps the person's line visible", async () => {
    h.send = async () => ({ messageId: "m-new", delivery: "woken" });
    await mount();
    await type("  Where are we?  ");
    await press(button(en["goal.lead.send"])!);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      target: { kind: "track", id: h.GOAL },
      text: "Where are we?",
      answering: null,
    });
    expect(h.sent[0]!["clientRequestId"]).toMatch(/^[0-9a-f-]{36}$/);
    // The box is emptied, the sentence is said, and the line stays on the page
    // until the lead answers (the read has not shown it yet).
    expect(host.querySelector("textarea")!.value).toBe("");
    expect(
      host.querySelector('[data-testid="goal-lead-receipt"]')?.textContent
    ).toBe(en["goal.lead.sent.woken"]);
    expect(
      host.querySelector('[data-testid="goal-lead-mine"]')?.textContent
    ).toContain("Where are we?");
    expect(h.invalidated).toEqual(
      expect.arrayContaining(["chat.getMessages", "tracks.get"])
    );
  });

  it("each delivery has its own plain words", async () => {
    const seen: string[] = [];
    for (const delivery of [
      "woken",
      "delivered",
      "nobody_to_wake",
      "unknown",
      "answered",
    ]) {
      h.send = async () => ({ messageId: `m-${delivery}`, delivery });
      act(() => root!.unmount());
      root = createRoot(host);
      await mount();
      await type(`line ${delivery}`);
      await press(button(en["goal.lead.send"])!);
      seen.push(
        host.querySelector('[data-testid="goal-lead-receipt"]')!.textContent!
      );
    }
    expect(seen).toEqual([
      en["goal.lead.sent.woken"],
      en["goal.lead.sent.delivered"],
      en["goal.lead.sent.nobody"],
      en["goal.lead.sent.unknown"],
      en["goal.lead.sent.answered"],
    ]);
    expect(en["goal.lead.sent.nobody"]).toBe(
      "Saved. Nobody is there to answer yet."
    );
  });

  it("a failed send keeps the text and says so; the retry of the same words reuses the id", async () => {
    let fail = true;
    h.send = async () => {
      if (fail) throw new Error("network");
      return { messageId: "m-late", delivery: "delivered" };
    };
    await mount();
    await type("Same words");
    await press(button(en["goal.lead.send"])!);
    expect(host.querySelector("textarea")!.value).toBe("Same words");
    expect(
      host.querySelector('[data-testid="goal-lead-receipt"]')?.textContent
    ).toBe(en["goal.lead.sendFailed"]);
    // What is open there is read again before the next try.
    expect(h.invalidated).toContain("sendLine.preview");
    expect(host.querySelector('[data-testid="goal-lead-mine"]')).toBeNull();

    fail = false;
    await press(button(en["goal.lead.send"])!);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]!["clientRequestId"]).toBe(h.sent[0]!["clientRequestId"]);

    // Other words, sent next, are another message.
    await type("Other words");
    await press(button(en["goal.lead.send"])!);
    expect(h.sent[2]!["clientRequestId"]).not.toBe(
      h.sent[0]!["clientRequestId"]
    );
  });

  it("editing the text after a failure is a new message, under a new id", async () => {
    h.send = async () => {
      throw new Error("network");
    };
    await mount();
    await type("First try");
    await press(button(en["goal.lead.send"])!);
    await type("First try, reworded");
    await press(button(en["goal.lead.send"])!);
    expect(h.sent[1]!["clientRequestId"]).not.toBe(
      h.sent[0]!["clientRequestId"]
    );
  });
});

describe("who leads", () => {
  const sessions = [
    { id: "s-active", status: "active", title: "Writer" },
    { id: "s-closed", status: "closed", title: "Old one" },
  ];

  it("with no lead, says so and offers the goal's active sessions only", async () => {
    await mount({ sessions });
    expect(
      host.querySelector('[data-testid="goal-lead-none"]')?.textContent
    ).toContain(en["goal.lead.nobody"]);
    await press(button(en["goal.lead.charge"])!);
    const items = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].map((i) => i.textContent);
    expect(items).toEqual(["Writer"]);
    await press(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')][0]!
    );
    await settle(1200);
    expect(h.setLead).toEqual([
      { id: h.GOAL, sessionId: "s-active", lead: true },
    ]);
    expect(h.toasts).toContain("Writer now leads this goal.");
  });

  it("with no active session there is no menu, never a dead button", async () => {
    await mount({ sessions: [sessions[1]!] });
    expect(text()).toContain(en["goal.lead.nobody"]);
    expect(button(en["goal.lead.charge"])).toBeUndefined();
  });

  it("a session list that could not be read offers no menu either", async () => {
    await mount({ sessions: null });
    expect(button(en["goal.lead.charge"])).toBeUndefined();
  });

  it("with a lead this reader may not open, says someone leads, and offers no menu", async () => {
    await mount({ led: true, sessions });
    expect(text()).toContain(en["goal.lead.somebody"]);
    expect(text()).not.toContain(en["goal.lead.nobody"]);
    expect(button(en["goal.lead.charge"])).toBeUndefined();
  });

  it("with a lead, the 'nobody leads' line and the menu are gone", async () => {
    await mount({
      lead: {
        sessionId: "s-active",
        title: "Writer",
        channelId: null,
        status: "active",
      },
      sessions,
    });
    expect(text()).not.toContain(en["goal.lead.nobody"]);
    expect(button(en["goal.lead.charge"])).toBeUndefined();
  });
});
