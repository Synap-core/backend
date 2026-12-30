// @vitest-environment jsdom
/**
 * Share › Person for a view, mounted for real (jsdom): the REAL `WithShare`,
 * `ShareMenuView` and `PersonSection` against a fake pod whose answers a row
 * sets. HeroUI's popover is drawn open and plain, and told it opened.
 *
 * Rows that rule something out:
 *   - what will happen is on screen BEFORE there is a button that does it, and
 *     Enter before the pod answered sends nothing;
 *   - a copy is sent with exactly the columns that were named;
 *   - a teammate is never sent a copy: there is no button, and the link is the
 *     filled act;
 *   - somebody who can't open the view is added to its space only when the pod
 *     says this person may, as a viewer;
 *   - an invite link given once stays reachable, emailed or not;
 *   - the project is never mentioned; nothing is asked until Share opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

type Answer = { data?: unknown; error?: unknown };
const h = vi.hoisted(() => ({
  standing: {} as { data?: unknown; error?: unknown },
  copies: {} as { data?: unknown; error?: unknown },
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
            return query(() => h.copies, o.enabled);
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
    return createElement("button", { type: "button" }, props.label as string);
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  type P = Record<string, unknown> & { children?: ReactNode };
  const Popover = (p: P) => {
    const onOpenChange = p.onOpenChange as (open: boolean) => void;
    // Once, on mount: the real popover tells the host when it opens.
    useEffect(() => onOpenChange(true), []);
    return createElement("div", null, p.children);
  };
  const Pass = (p: P) => createElement("div", null, p.children);
  const Button = (p: P) =>
    createElement(
      "button",
      {
        type: (p.type as "submit" | undefined) ?? "button",
        "aria-label": p["aria-label"] as string | undefined,
        "data-variant": p.variant as string | undefined,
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
    PopoverTrigger: Pass,
    PopoverContent: Pass,
    Button,
    Input,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu: Pass,
    DropdownItem: Button,
  };
});

import { exportT } from "../export/copy";
import { ASK_AFTER_MS } from "./person-section";
import { ShareLiveRegion, ShareMenuView, WithShare } from "./share-menu";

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
          <ShareMenuView
            link="https://pod.example/x"
            audience="page"
            share={share}
          />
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
  h.copyButtons.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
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

const text = () => host.textContent ?? "";
const mount = () => act(async () => root.render(<Harness />));
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name);
const press = (name: string) => {
  const found = button(name);
  expect(found, name).toBeTruthy();
  return act(async () => found!.click());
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
const topLink = () =>
  h.copyButtons.filter((c) => c.label === "Copy link").at(-1);
const inviteLink = () =>
  h.copyButtons.filter((c) => c.label === "Copy invite link").at(-1)?.text;

describe("before anything is sent", () => {
  it("asks nothing until Share opens, and about nobody until an address is typed", async () => {
    await mount();
    expect(h.listEnabled[0]).toBe(false);
    expect(h.listEnabled.at(-1)).toBe(true);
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
    expect(button("Send a copy")!.getAttribute("data-variant")).toBe("solid");
    expect(topLink()).toMatchObject({ variant: "flat" });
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

  it("somebody who may not share the view gets that line and no form", async () => {
    h.copies = { error: { data: { code: "FORBIDDEN" } } };
    await mount();
    expect(text()).toContain("Only the view’s owner");
    expect(host.querySelector("input")).toBeNull();
    expect(topLink()).toMatchObject({ variant: "solid" });
  });
});

describe("a copy", () => {
  const send = async () => {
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
    expect(text()).toContain("Invitation sent to ana@x.test.");
    expect(inviteLink()).toBe("https://pod.example/invite/tok%2F1");
    expect(host.querySelector("input")!.value).toBe("");
  });

  it("whose email did not go says so, on screen and announced", async () => {
    h.answers.shareViewCopy = invited({
      emailSent: false,
      emailIssue: "no_mailer",
      token: "t",
    });
    await send();
    expect(live()).toContain("Email can’t be sent from here");
    expect(text()).toContain("Email can’t be sent from here");
    expect(live()).not.toContain("Invitation sent");
    expect(inviteLink()).toBe("https://pod.example/invite/t");
  });

  it("to somebody who has one already: no link, and what they see now", async () => {
    h.copies = {
      data: { people: [{ ...holder(1), email: ANA }], truncated: false },
    };
    h.answers.shareViewCopy = {
      status: "updated",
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
    expect(inviteLink()).toBeUndefined();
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
    expect(topLink()).toMatchObject({ variant: "solid" });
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
    expect(button("Send a copy")!.dataset.variant).toBe("solid");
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
  it("lists two, then all; sending again goes through the field", async () => {
    h.copies = {
      data: {
        people: [holder(1), holder(2, "invited"), holder(3)],
        truncated: false,
      },
    };
    await mount();
    const rows = () => host.querySelectorAll("[data-copy-holder]").length;
    expect(rows()).toBe(2);
    await press("Show all 3");
    expect(rows()).toBe(3);
    await press("Send it as it is now");
    expect(h.calls).toEqual([]);
    expect(host.querySelector("input")!.value).toBe("p1@x.test");
  });

  it("Stop says what it does before it does it", async () => {
    h.copies = { data: { people: [holder(1)], truncated: false } };
    await mount();
    await press("Stop sharing");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("They can’t open their copy any more");
    const confirm = [...host.querySelectorAll("[role=group] button")].at(
      -1
    ) as HTMLButtonElement;
    await act(async () => confirm.click());
    expect(h.calls).toEqual([
      { door: "unsharePage", input: { shareId: "s1" } },
    ]);
    expect(live()).toContain("Stopped sharing.");
  });
});
