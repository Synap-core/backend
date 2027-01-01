// @vitest-environment jsdom
/**
 * Share › a view › people, mounted for real (jsdom): the REAL `ShareMenuView`,
 * its state (`WithShare`), list and steps against a fake pod whose answers a
 * row sets. HeroUI's popover is drawn in place, and opened as a press does.
 *
 * Rows that rule something out:
 *   - what will happen is on screen BEFORE there is a button that does it, and
 *     Enter before the pod answered sends nothing;
 *   - a copy is sent with exactly the columns that were named;
 *   - a teammate is never sent a copy: there is no button, and the link is the
 *     filled act;
 *   - somebody who can't open the view is added to its space only when the pod
 *     says this person may, as a viewer;
 *   - an invite link given once stays reachable on that person's step, and
 *     nobody else's act takes it away;
 *   - who has a copy that could not be read is never "nobody";
 *   - the project is never mentioned; nothing is asked until Share opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

type Answer = { data?: unknown; error?: unknown };
const h = vi.hoisted(() => ({
  standing: {} as { data?: unknown; error?: unknown },
  copies: {} as { data?: unknown; error?: unknown },
  listAgain: 0,
  /** What an act does to the pod, by its door. */
  then: {} as Record<string, () => void>,
  asked: [] as string[],
  listEnabled: [] as boolean[],
  calls: [] as Array<{ door: string; input: unknown }>,
  answers: {} as Record<string, unknown>,
  fail: null as unknown,
  copyButtons: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../../lib/trpc", () => {
  const mutation = (door: string) => () => ({
    mutateAsync: async (input: unknown) => {
      h.calls.push({ door, input });
      if (h.fail) throw h.fail;
      h.then[door]?.();
      return h.answers[door];
    },
  });
  const query = (answer: () => Answer, enabled?: boolean) => ({
    data: enabled ? answer().data : undefined,
    error: enabled ? (answer().error ?? null) : null,
    isFetching: false,
    refetch: async () => ({}),
  });
  return {
    trpc: {
      shares: {
        listViewCopies: {
          useQuery: (_i: unknown, o: { enabled?: boolean }) => {
            h.listEnabled.push(Boolean(o.enabled));
            return {
              ...query(() => h.copies, o.enabled),
              refetch: async () => void (h.listAgain += 1),
            };
          },
        },
        viewPerson: {
          useQuery: (i: { email: string }, o: { enabled?: boolean }) => {
            if (o.enabled) h.asked.push(i.email);
            return query(() => h.standing, o.enabled);
          },
        },
        shareViewCopy: { useMutation: mutation("shareViewCopy") },
        unsharePage: { useMutation: mutation("unsharePage") },
      },
      workspaces: { addMember: { useMutation: mutation("addMember") } },
    },
  };
});

vi.mock("../../copy-button", () => ({
  CopyButton: (props: Record<string, unknown>) => {
    h.copyButtons.push(props);
    return createElement(
      "button",
      { type: "button", "data-copy": props.label as string },
      props.label as string
    );
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const { createContext, useContext } = await import("react");
  type P = Record<string, unknown> & { children?: ReactNode };
  const Pop = createContext({ open: false, flip: () => {} });
  const Popover = (p: P) =>
    createElement(
      Pop.Provider,
      {
        value: {
          open: p.isOpen as boolean,
          flip: () => (p.onOpenChange as (v: boolean) => void)(!p.isOpen),
        },
      },
      p.children
    );
  const PopoverTrigger = (p: P) =>
    createElement(
      "span",
      { "data-trigger": "", onClick: useContext(Pop).flip },
      p.children
    );
  const PopoverContent = (p: P) =>
    useContext(Pop).open
      ? createElement("div", { role: "dialog" }, p.children)
      : null;
  const Button = (p: P) =>
    createElement(
      "button",
      {
        type: (p.type as "submit" | undefined) ?? "button",
        "aria-label": p["aria-label"] as string | undefined,
        "data-variant": p.variant as string | undefined,
        "data-color": p.color as string | undefined,
        "data-share-row": p["data-share-row"] as string | undefined,
        onClick: p.onPress as (() => void) | undefined,
      },
      p.children
    );
  const Input = (p: P) =>
    createElement(
      "span",
      null,
      createElement("input", {
        "aria-label": p["aria-label"] as string,
        value: p.value as string,
        readOnly: p.isReadOnly as boolean | undefined,
        onChange: (e: { target: { value: string } }) =>
          (p.onValueChange as ((v: string) => void) | undefined)?.(
            e.target.value
          ),
      }),
      p.errorMessage as string
    );
  return {
    ...real,
    Popover,
    PopoverTrigger,
    PopoverContent,
    Button,
    Input,
  };
});

import { exportT } from "../export/copy";
import { ShareLiveRegion, ShareMenuView, WithShare } from "./share-menu";
import { ASK_AFTER_MS } from "./use-person-share";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function Harness() {
  return (
    <WithShare
      documentId={null}
      subject={{ resourceType: "view", resourceId: "v1" }}
    >
      {(share) => (
        <>
          <ShareLiveRegion share={share} />
          <ShareMenuView link="https://pod.example/x" share={share} />
        </>
      )}
    </WithShare>
  );
}

const ANA = "ana@x.test";
const COPY = {
  mode: "copy",
  here: false,
  copy: {
    rows: 12,
    more: false,
    columns: [
      { key: "title", label: "Title", core: "title" },
      { key: "budget", label: "Budget (k€)", core: null },
    ],
    leftOut: ["Company"],
  },
};
const LIVE = {
  mode: "live",
  rows: { seen: 1, of: 2, more: false },
};
const BLOCKED = {
  mode: "live_blocked",
  copy: COPY.copy as unknown,
  space: { id: "w1", name: "Sales" },
  add: { userId: "u-fay" },
  admins: [],
};
const invited = (person: Record<string, unknown>) => ({
  status: "created",
  shareId: "s-ana",
  email: ANA,
  copy: { ...COPY.copy, rows: 13 },
  person: { status: "invited", expiresAt: null, ...person },
});
const holder = (n: number, status = "joined") => ({
  shareId: `s${n}`,
  email: `p${n}@x.test`,
  name: null,
  status,
  sharedAt: new Date("2026-12-29T10:00:00Z"),
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  setAmbientCatalogLocale("en");
  h.standing = { data: COPY };
  h.copies = { data: { people: [], truncated: false } };
  h.asked.length = 0;
  h.listEnabled.length = 0;
  h.calls.length = 0;
  h.answers = {
    shareViewCopy: invited({ emailSent: true, token: "tok/1" }),
    unsharePage: { status: "revoked" },
    addMember: { status: "added" },
  };
  h.fail = null;
  h.listAgain = 0;
  h.then = {};
  h.copyButtons.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: true,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("location", {
    href: "https://pod.example/open/view/v1",
    origin: "https://pod.example",
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const panel = () => host.querySelector("[role=dialog]");
const text = () => panel()?.textContent ?? "";
const click = (found: Element | null | undefined, name: string) => {
  expect(found, name).toBeTruthy();
  return act(async () => (found as HTMLElement).click());
};
const drawn = () => act(async () => root.render(<Harness />));
/** Share, pressed. */
const share = () => click(host.querySelector("[data-trigger] button"), "Share");
const opened = async () => {
  await drawn();
  await share();
};
const button = (name: string) =>
  [...(panel()?.querySelectorAll("button") ?? [])].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
  );
const press = (name: string) => click(button(name), name);
const row = (shareId: string) =>
  host.querySelector<HTMLElement>(`[data-share-row="${shareId}"]`);
const openRow = (shareId: string) => click(row(shareId), shareId);
const step = () =>
  host.querySelector("[data-share-step]")!.getAttribute("data-share-step");
const filled = () =>
  [...panel()!.querySelectorAll("button")]
    .filter(
      (b) => b.dataset.color === "primary" && b.dataset.variant !== "bordered"
    )
    .map((b) => b.textContent);
/** Share open, on the step that asks for an address. */
const mount = async () => {
  await opened();
  await openRow("invite");
};
const type = (value: string) =>
  act(async () => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const settle = () =>
  act(async () => {
    vi.advanceTimersByTime(ASK_AFTER_MS);
  });
const enter = () =>
  act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
const live = () => host.querySelector("[data-share-live]")?.textContent ?? "";
const copyButton = (label: string) =>
  panel()?.querySelector(`[data-copy="${label}"]`)
    ? h.copyButtons.filter((c) => c.label === label).at(-1)
    : undefined;
const topLink = () => copyButton("Copy link");
const theirLink = () => copyButton("Copy their link");

describe("before anything is sent", () => {
  it("asks nothing until Share opens, and about nobody until an address is typed", async () => {
    await drawn();
    expect(h.listEnabled).not.toContain(true);
    await share();
    expect(h.listEnabled.at(-1)).toBe(true);
    // One thing to do, and the team's link; none filled.
    expect(step()).toBe("home");
    expect(row("invite")!.textContent).toBe("Invite someone");
    expect(filled()).toEqual([]);
    await openRow("invite");
    await settle();
    expect(h.asked).toEqual([]);
    expect(text()).toContain("Someone on your team here sees the live view.");
    expect(text()).not.toMatch(/project/i);
  });

  it("says what they get first; only then is there a button, and Enter does nothing before", async () => {
    await mount();
    await type(` ${ANA.toUpperCase()} `);
    expect(text()).toContain("Checking what");
    expect(button("Send a copy")).toBeUndefined();
    await enter();
    expect(h.calls).toEqual([]);
    await settle();
    expect(h.asked.at(-1)).toBe(ANA);
    expect(text()).toContain(
      "is not on your team here: they get a copy as it is now."
    );
    expect(text()).toContain("Rows: 12. Columns: Title, Budget (k€).");
    expect(text()).toContain("Company");
    expect(filled()).toEqual(["Send a copy"]);
    expect(topLink()).toBeUndefined();
  });

  it("a failed check is a failure with Try again, never a button", async () => {
    h.standing = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    await mount();
    await type(ANA);
    await settle();
    expect(text()).toContain("Couldn’t check what ana@x.test would see.");
    expect(button("Send a copy")).toBeUndefined();
    await enter();
    expect(h.calls).toEqual([]);
  });

  it("asked too often says to wait: no Try again, no button, and Enter sends nothing", async () => {
    h.standing = { error: { data: { code: "TOO_MANY_REQUESTS" } } };
    await mount();
    await type(ANA);
    await settle();
    expect(text()).toContain(exportT()("share.view.failed.often"));
    expect(text()).not.toContain("Couldn’t check");
    expect(button("Send a copy")).toBeUndefined();
    await enter();
    expect(h.calls).toEqual([]);
  });

  it("an address that is not one is said on Enter, and nobody is asked about it", async () => {
    await mount();
    await type("not-an-email");
    await settle();
    await enter();
    expect(text()).toContain("Enter an email address like");
    expect(h.asked).toEqual([]);
  });

  it("somebody who may not share the view: who can, and no way in", async () => {
    h.copies = { error: { data: { code: "FORBIDDEN" } } };
    await opened();
    expect(text()).toContain("Only the view’s owner");
    expect(row("invite")).toBeNull();
    expect(copyButton("Copy link for your team")).toBeTruthy();
    expect(button("Try again")).toBeUndefined();
  });
});

describe("a copy", () => {
  /** The pod has them from now on. */
  const listed = (status = "invited") => {
    h.then.shareViewCopy = () => {
      h.copies = {
        data: {
          people: [{ ...holder(1, status), shareId: "s-ana", email: ANA }],
          truncated: false,
        },
      };
    };
  };
  const send = async () => {
    listed();
    await mount();
    await type(ANA);
    await settle();
    await press("Send a copy");
  };

  it("goes with exactly the columns that were named, and its link stays reachable", async () => {
    await send();
    expect(h.calls).toEqual([
      {
        door: "shareViewCopy",
        input: { viewId: "v1", email: ANA, columns: ["title", "budget"] },
      },
    ]);
    // The rows that went, not the 12 counted before.
    expect(live()).toBe(
      "Invitation sent to ana@x.test. The copy holds 13 rows."
    );
    // Back on the list, which says it, with who has it now.
    expect(step()).toBe("home");
    expect(text()).toContain("Invitation sent to ana@x.test.");
    expect(row("s-ana")!.textContent).toContain("Invited · Copy of 29 Dec");
    await openRow("s-ana");
    expect(theirLink()?.text).toBe("https://pod.example/invite/tok%2F1");
    // Closed and opened again, it is still there: it was given only once.
    await share();
    await share();
    await openRow("s-ana");
    expect(theirLink()?.text).toBe("https://pod.example/invite/tok%2F1");
    await press("Back");
    await openRow("invite");
    expect(host.querySelector("input")!.value).toBe("");
  });

  it("whose email did not go: straight to their link, said on screen and announced", async () => {
    h.answers.shareViewCopy = invited({
      emailSent: false,
      emailIssue: "no_mailer",
      token: "t",
    });
    await send();
    expect(live()).toContain("Email can’t be sent from here");
    expect(text()).toContain("Email can’t be sent from here");
    expect(live()).not.toContain("Invitation sent");
    expect(step()).toBe("person");
    expect(theirLink()).toMatchObject({
      text: "https://pod.example/invite/t",
      variant: "solid",
      color: "primary",
    });
  });

  it("to somebody who has one already: no link, and what they see now", async () => {
    h.copies = {
      data: {
        people: [{ ...holder(1), shareId: "s-ana", email: ANA }],
        truncated: false,
      },
    };
    h.answers.shareViewCopy = {
      status: "updated",
      shareId: "s-ana",
      email: ANA,
      copy: { ...COPY.copy, rows: 1 },
      person: { status: "joined", emailSent: false, expiresAt: null },
    };
    await mount();
    await type(ANA);
    await settle();
    expect(text()).toContain("It replaces the copy they have.");
    await press("Send a copy");
    expect(live()).toBe(
      "ana@x.test sees the new copy now. They aren’t notified. The copy holds 1 row."
    );
    await openRow("s-ana");
    // Theirs is where they open it, which only they do.
    expect(theirLink()?.text).toBe("https://pod.example/shared/s-ana");
  });

  it("refused because the view changed: nothing was sent; no answer: it may have been", async () => {
    h.fail = { data: { code: "CONFLICT" } };
    await send();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain(
      "nothing was sent"
    );
    h.fail = new Error("Failed to fetch");
    await press("Send a copy");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain(
      "it may have happened or not"
    );
    // Said on the step it happened on, and nowhere else; the address is kept.
    expect(step()).toBe("invite");
    expect(host.querySelector("input")!.value).toBe(ANA);
    await press("Back");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("filed for approval: said on the list, and nobody is listed as having it", async () => {
    h.answers.shareViewCopy = { status: "proposed", proposalId: "p1" };
    await mount();
    await type(ANA);
    await settle();
    await press("Send a copy");
    expect(step()).toBe("home");
    expect(text()).toContain("is waiting for approval");
    expect(text()).not.toContain("Shared now");
  });

  it("the list could not be read after: what became of it is said, and the link is there once it can", async () => {
    h.then.shareViewCopy = () => {
      h.copies = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    };
    await mount();
    await type(ANA);
    await settle();
    await press("Send a copy");
    expect(text()).toContain("Couldn’t check who has a copy of this view.");
    expect(text()).toContain("Invitation sent to ana@x.test.");
    listed();
    h.then.shareViewCopy!();
    await drawn();
    await openRow("s-ana");
    expect(theirLink()?.text).toBe("https://pod.example/invite/tok%2F1");
  });
});

describe("somebody on this pod", () => {
  it("sees it live: no button, no copy, and the link is the filled act", async () => {
    h.standing = { data: LIVE };
    await mount();
    await type("vera@x.test");
    await settle();
    expect(text()).toContain(
      "vera@x.test is on your team here: they see the live view."
    );
    expect(text()).toContain("They see 1 of the 2 rows you see.");
    expect(text()).toContain("They aren’t notified");
    expect(host.querySelector('button[type="submit"]')).toBeNull();
    expect(topLink()).toMatchObject({
      text: "https://pod.example/x",
      variant: "solid",
      color: "primary",
    });
    await enter();
    expect(h.calls).toEqual([]);
  });

  it("who can't open it: what adding them opens is said first, and Enter never adds", async () => {
    h.standing = { data: BLOCKED };
    await mount();
    await type("fay@x.test");
    await settle();
    expect(text()).toContain(
      "the Viewer role in Sales: they can read everything in it, not only this view"
    );
    // The copy is the filled one, with what it holds.
    expect(button("Add to Sales as Viewer")!.dataset.variant).toBe("bordered");
    expect(filled()).toEqual(["Send a copy"]);
    expect(text()).toContain("Or send only a copy of this view");
    expect(text()).toContain("Rows: 12.");
    await enter();
    expect(h.calls.map((c) => c.door)).toEqual(["shareViewCopy"]);
  });

  it("is added to its space as a viewer when that is what was pressed", async () => {
    h.standing = { data: { ...BLOCKED, copy: null } };
    await mount();
    await type("fay@x.test");
    await settle();
    expect(button("Send a copy")).toBeUndefined();
    await enter();
    expect(h.calls).toEqual([]);
    await press("Add to Sales as Viewer");
    expect(h.calls).toEqual([
      {
        door: "addMember",
        input: { workspaceId: "w1", userId: "u-fay", role: "viewer" },
      },
    ]);
    expect(live()).toBe("fay@x.test is now in Sales, as Viewer.");
    expect(text()).toContain("fay@x.test is now in Sales, as Viewer.");
  });

  it("whom this person may not add: who can, and no button", async () => {
    h.standing = {
      data: { ...BLOCKED, copy: null, add: null, admins: ["Ada"] },
    };
    await mount();
    await type("fay@x.test");
    await settle();
    expect(text()).toContain("Ask Ada to add them to Sales.");
    expect(button("Add to Sales as Viewer")).toBeUndefined();
    await enter();
    expect(h.calls).toEqual([]);
  });
});

describe("who has a copy", () => {
  it("four, then all of them; how each stands and of which day their copy is", async () => {
    h.copies = {
      data: {
        people: [
          holder(1),
          holder(2, "invited"),
          holder(3, "invite_expired"),
          holder(4),
          holder(5),
        ],
        truncated: false,
      },
    };
    await opened();
    expect(row("s1")!.textContent).toContain("Can open it · Copy of 29 Dec");
    expect(row("s2")!.textContent).toContain("Invited");
    expect(row("s3")!.textContent).toContain("Invitation expired");
    expect(row("s5")).toBeNull();
    await press("Show all 5");
    expect(row("s5")).toBeTruthy();
    expect(row("invite")!.textContent).toBe("Invite someone else");
    expect(filled()).toEqual([]);
  });

  it.each([
    ["joined", "Send it as it is now"],
    ["invite_expired", "Invite again"],
  ])(
    "%s: what is new goes through the field, so what it holds is said first",
    async (status, words) => {
      h.copies = { data: { people: [holder(1, status)], truncated: false } };
      await opened();
      await openRow("s1");
      await press(words);
      expect(h.calls).toEqual([]);
      expect(step()).toBe("invite");
      expect(host.querySelector("input")!.value).toBe("p1@x.test");
      await settle();
      expect(text()).toContain("It replaces the copy they have.");
    }
  );

  it("an invitation link that is gone is said to be, never made up", async () => {
    h.copies = { data: { people: [holder(1, "invited")], truncated: false } };
    await opened();
    await openRow("s1");
    expect(theirLink()).toBeUndefined();
    expect(text()).toContain("invitation link can’t be shown again");
  });

  it("could not be read: a failure with Try again, never nobody", async () => {
    h.copies = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    await opened();
    expect(text()).toContain("Couldn’t check who has a copy of this view.");
    expect(row("invite")).toBeNull();
    await press("Try again");
    expect(h.listAgain).toBe(1);
  });

  it("Stop is a step that says what it does before it does it", async () => {
    h.copies = { data: { people: [holder(1)], truncated: false } };
    h.then.unsharePage = () => {
      h.copies = { data: { people: [], truncated: false } };
    };
    await opened();
    await openRow("s1");
    await press("Stop sharing");
    expect(step()).toBe("stopPerson");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("They can’t open their copy any more");
    await press("Back");
    expect(step()).toBe("person");
    await press("Stop sharing");
    await press("Stop sharing");
    expect(h.calls).toEqual([
      { door: "unsharePage", input: { shareId: "s1" } },
    ]);
    expect(live()).toContain("Stopped sharing.");
    expect(step()).toBe("home");
    expect(row("s1")).toBeNull();
  });
});
