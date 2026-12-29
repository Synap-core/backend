// @vitest-environment jsdom
/**
 * Share › Person, mounted for real (jsdom): the REAL `WithShare` (its
 * `usePersonShare`), `ShareMenuView` and `PersonSection` against a fake tRPC
 * whose answers a row sets. HeroUI's popover is drawn open and plain, and
 * told it opened (the pod is asked only then).
 *
 * Rows that rule something out:
 *   - Invite sends `shares.share` with audience `guest`, the typed address
 *     and the anchor the VIEW carries (`views.projectId`): reachability, not
 *     shape;
 *   - a view with no project: one line, no form, and `shares.share` is never
 *     called (no project is picked silently);
 *   - the states: sending, sent, sent without mail (the link, once, to copy),
 *     already invited, already a member, refused (pinned elsewhere, not
 *     allowed), a thrown network failure;
 *   - a FAILED read of who can view is a failure with Try again, never "No
 *     one yet", and an empty read says so;
 *   - the list is capped at three with "and N more";
 *   - Invite is the popover's ONE filled button and Copy link steps down; a
 *     view with no project keeps Copy link filled;
 *   - nothing is asked until the popover opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  view: {
    data: { view: { projectId: "p1" } } as unknown,
    error: null as unknown,
  },
  list: { data: undefined as unknown, error: null as unknown },
  viewEnabled: [] as boolean[],
  shared: [] as unknown[],
  answer: {} as unknown,
  fail: null as unknown,
  listRefetches: 0,
  copies: [] as Array<Record<string, unknown>>,
  buttons: [] as Array<{ text: string; variant?: string; color?: string }>,
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    views: {
      get: {
        useQuery: (_i: unknown, o: { enabled?: boolean }) => {
          h.viewEnabled.push(Boolean(o.enabled));
          return {
            data: o.enabled ? h.view.data : undefined,
            error: o.enabled ? h.view.error : null,
            refetch: async () => ({}),
          };
        },
      },
    },
    shares: {
      listShares: {
        useQuery: (_i: unknown, o: { enabled?: boolean }) => ({
          data: o.enabled ? h.list.data : undefined,
          error: o.enabled ? h.list.error : null,
          refetch: async () => {
            h.listRefetches += 1;
            return {};
          },
        }),
      },
      share: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            h.shared.push(input);
            if (h.fail) throw h.fail;
            return h.answer;
          },
        }),
      },
    },
  },
}));

vi.mock("../../copy-button", () => ({
  CopyButton: (props: Record<string, unknown>) => {
    h.copies.push(props);
    return createElement(
      "button",
      {
        type: "button",
        "data-copy": props.text as string,
        "data-variant": props.variant as string,
      },
      props.label as string
    );
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Popover = (props: Record<string, unknown>) => {
    const onOpenChange = props.onOpenChange as (open: boolean) => void;
    // Once, on mount: the real popover tells the host when it opens, not on every render.
    useEffect(() => onOpenChange(true), []);
    return createElement("div", null, props.children as ReactNode);
  };
  const Pass = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  const Button = (props: Record<string, unknown>) => {
    h.buttons.push({
      text: String(props.children),
      variant: props.variant as string | undefined,
      color: props.color as string | undefined,
    });
    return createElement(
      "button",
      {
        type: (props.type as string) ?? "button",
        disabled: props.isDisabled as boolean | undefined,
        "data-variant": props.variant as string | undefined,
        onClick: props.onPress as (() => void) | undefined,
      },
      props.children as ReactNode
    );
  };
  const Input = (props: Record<string, unknown>) =>
    createElement("input", {
      type: "email",
      "aria-label": props.label as string,
      value: props.value as string,
      "data-invalid": String(Boolean(props.isInvalid)),
      onChange: (e: { target: { value: string } }) =>
        (props.onValueChange as (v: string) => void)(e.target.value),
    });
  return {
    ...real,
    Popover,
    PopoverTrigger: Pass,
    PopoverContent: Pass,
    Button,
    Input,
  };
});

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

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.view = { data: { view: { projectId: "p1" } }, error: null };
  h.list = { data: { people: [], truncated: false }, error: null };
  h.viewEnabled.length = 0;
  h.shared.length = 0;
  h.answer = {};
  h.fail = null;
  h.listRefetches = 0;
  h.copies.length = 0;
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
});

async function mount() {
  await act(async () => {
    root.render(<Harness />);
  });
}
const person = (name: string, status = "joined") => ({
  status,
  userId: status === "joined" ? name : null,
  inviteId: status === "invited" ? name : null,
  displayName: name,
});
const section = () =>
  host
    .querySelector("[data-person-section]")
    ?.getAttribute("data-person-section");
const button = (text: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (b) => b.textContent === text
  );
async function type(value: string) {
  const input = host.querySelector("input")!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function invite(address = "ada@example.com") {
  await type(address);
  await act(async () => {
    button("Invite")!.click();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}
const done = () =>
  host.querySelector("[data-person-done]")?.getAttribute("data-person-done");
const live = () => host.querySelector("[data-share-live]")?.textContent;

describe("Share with a person: the invitation", () => {
  it("Invite sends the typed address, as a guest, anchored on the view's own project", async () => {
    h.answer = {
      status: "created",
      invite: { status: "invited", emailSent: true },
    };
    await mount();
    expect(section()).toBe("form");
    await invite("  Ada@Example.com ");
    expect(h.shared).toEqual([
      {
        resourceType: "view",
        resourceId: "v1",
        anchorProjectId: "p1",
        audience: "guest",
        inviteEmail: "Ada@Example.com",
      },
    ]);
    expect(done()).toBe("sent");
    expect(host.textContent).toContain(
      "Invitation sent to ada@example.com. They can view this."
    );
    expect(live()).toContain("Invitation sent to ada@example.com");
    expect(h.listRefetches).toBe(1);
  });

  it("an address that is not one is said, and nothing is sent", async () => {
    await mount();
    await invite("not-an-email");
    expect(h.shared).toEqual([]);
    expect(host.textContent).toContain("Enter an email address like");
    expect(host.querySelector("input")!.getAttribute("data-invalid")).toBe(
      "true"
    );
  });

  it("Invite is off until something is typed", async () => {
    await mount();
    expect(button("Invite")!.hasAttribute("disabled")).toBe(true);
    await type("a@b.co");
    expect(button("Invite")!.hasAttribute("disabled")).toBe(false);
  });

  it("no email went: the reason, and the invite link to copy (shown once)", async () => {
    h.answer = {
      status: "created",
      invite: {
        status: "invited",
        emailSent: false,
        emailError: "No mail service is set up",
        token: "tok/1",
      },
    };
    await mount();
    await invite();
    expect(done()).toBe("copyLink");
    expect(host.textContent).toContain("The email didn’t go.");
    expect(host.textContent).toContain("Reason: No mail service is set up");
    expect(host.textContent).toContain("shown only once");
    const copy = h.copies.find((c) => c.label === "Copy invite link");
    expect(copy?.text).toBe("https://pod.example/invite/tok%2F1");
  });

  it.each([
    ["no_mailer", "Email can’t be sent from here."],
    ["no_answer", "The email may still arrive, but nothing confirmed it."],
    ["not_sent", "The email didn’t go."],
  ])(
    "%s: the same words on screen and announced, never as sent",
    async (emailIssue, words) => {
      h.answer = {
        status: "created",
        invite: {
          status: "invited",
          emailSent: false,
          emailError: "pod detail",
          emailIssue,
          token: "tok/1",
        },
      };
      await mount();
      await invite();
      const said = `Invitation made for ada@example.com. ${words}`;
      expect(host.querySelector("[data-person-done]")!.textContent).toContain(
        said
      );
      expect(live()).toContain(said);
      expect(live()).not.toContain("Invitation sent");
      // The pod's own detail only beside an email that did not go.
      expect(host.textContent!.includes("Reason: pod detail")).toBe(
        emailIssue === "not_sent"
      );
    }
  );

  it("no email went and no token: the reason, never a copy button with nothing to copy", async () => {
    h.answer = {
      status: "created",
      invite: { status: "invited", emailSent: false, emailError: "off" },
    };
    await mount();
    await invite();
    expect(done()).toBe("copyLink");
    expect(h.copies.some((c) => c.label === "Copy invite link")).toBe(false);
  });

  it("an open invitation and a seated person are each said, not re-sent", async () => {
    h.answer = { status: "exists", invite: { status: "already_invited" } };
    await mount();
    await invite();
    expect(done()).toBe("alreadyInvited");
    expect(live()).toContain("already has an open invitation");
    h.answer = { status: "exists", invite: { status: "already_member" } };
    await invite();
    expect(done()).toBe("alreadyMember");
    expect(host.textContent).toContain("can already view this");
  });

  it("an agent's share waits for approval, and says so", async () => {
    h.answer = { status: "proposed", proposalId: "x" };
    await mount();
    await invite();
    expect(done()).toBe("proposed");
    expect(live()).toContain("is waiting for approval");
  });

  it("refusals are in plain words: pinned elsewhere, not allowed, policy, anything else", async () => {
    await mount();
    const cases: Array<[unknown, string]> = [
      [
        {
          message:
            "This view is pinned to another project and cannot be shared with this one.",
        },
        "pinned",
      ],
      [{ message: "nope", data: { code: "FORBIDDEN" } }, "notAllowed"],
      [
        {
          message: "This workspace's exposure policy does not allow sharing",
          data: { code: "FORBIDDEN" },
        },
        "policy",
      ],
      [new Error("Failed to fetch"), "other"],
    ];
    for (const [error, reason] of cases) {
      h.fail = error;
      await invite();
      expect(
        host
          .querySelector("[data-person-refused]")
          ?.getAttribute("data-person-refused")
      ).toBe(reason);
    }
    expect(host.textContent).not.toContain("guest");
  });
});

describe("Share with a person: where it applies", () => {
  it("a view with no project: one line, no form, the pod is never asked to share", async () => {
    h.view = { data: { view: { projectId: null } }, error: null };
    await mount();
    expect(section()).toBe("noProject");
    expect(host.querySelector("input")).toBeNull();
    expect(button("Invite")).toBeUndefined();
    expect(h.shared).toEqual([]);
  });

  it("a failed read of the view is a failure with Try again, not a calm form", async () => {
    h.view = { data: undefined, error: new Error("boom") };
    await mount();
    expect(section()).toBe("unread");
    expect(button("Try again")).toBeTruthy();
    expect(host.querySelector("input")).toBeNull();
  });

  it("nothing is asked before the popover opens", async () => {
    // The harness's popover opens on mount; the first render is before it.
    await mount();
    expect(h.viewEnabled[0]).toBe(false);
    expect(h.viewEnabled.at(-1)).toBe(true);
  });
});

describe("Share with a person: who can view", () => {
  it("lists people, capped at three, with how many more", async () => {
    h.list = {
      data: {
        people: ["Ada", "Bo", "Cy", "Di", "Ed"].map((n) => person(n)),
        truncated: false,
      },
      error: null,
    };
    await mount();
    const rows = host.querySelectorAll("[data-person-list=read] li");
    expect(rows).toHaveLength(4);
    expect(rows[3].textContent).toBe("and 2 more");
    expect(rows[0].textContent).toContain("Ada");
  });

  it("an invited person reads Invited; a seat reads Can view", async () => {
    h.list = {
      data: {
        people: [person("Ada"), person("Bo", "invited")],
        truncated: false,
      },
      error: null,
    };
    await mount();
    const rows = host.querySelectorAll("[data-person-list=read] li");
    expect(rows[0].textContent).toBe("AdaCan view");
    expect(rows[1].textContent).toBe("BoInvited");
  });

  it("an empty read says so; a FAILED read is a failure with Try again, never 'No one yet'", async () => {
    await mount();
    expect(
      host.querySelector("[data-person-list]")?.getAttribute("data-person-list")
    ).toBe("empty");
    act(() => root.unmount());
    root = createRoot(host);
    h.list = { data: undefined, error: new Error("boom") };
    await mount();
    expect(
      host.querySelector("[data-person-list]")?.getAttribute("data-person-list")
    ).toBe("failed");
    expect(host.textContent).not.toContain("No one yet");
    expect(host.textContent).toContain("Couldn’t read who can view this.");
  });
});

describe("Share with a person: the one filled button", () => {
  it("Invite is filled and Copy link steps down", async () => {
    await mount();
    const filled = Array.from(host.querySelectorAll("button")).filter(
      (b) => b.getAttribute("data-variant") === "solid"
    );
    expect(filled.map((b) => b.textContent)).toEqual(["Invite"]);
    const copy = h.copies.filter((c) => c.label === "Copy link").at(-1);
    expect(copy).toMatchObject({ variant: "flat", color: "default" });
  });

  it("with no project there is no Invite, so Copy link stays the filled one", async () => {
    h.view = { data: { view: { projectId: null } }, error: null };
    await mount();
    const copy = h.copies.filter((c) => c.label === "Copy link").at(-1);
    expect(copy).toMatchObject({ variant: "solid", color: "primary" });
  });
});
