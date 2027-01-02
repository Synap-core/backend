// @vitest-environment jsdom
/**
 * "View as" as a person uses it (decision 7020a986): the levels they are
 * offered, what a pick sends, and the banner that leads back. Mounted in a DOM
 * with the route's answer stubbed.
 *
 * Not covered: the click-to-reload wiring (jsdom does not navigate; where the
 * reload goes is `afterViewChange`'s), and the account menu's popover around
 * the choice.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@heroui/react", async (actual) => ({
  ...(await actual<typeof import("@heroui/react")>()),
  addToast: toast,
}));

import type { ViewAs } from "../../../lib/route-policy";
import { en } from "./copy";
import { ConsoleRoleProvider } from "./side-nav-role";
import { afterViewChange, ViewAsBanner, ViewAsChoice } from "./view-as";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const post = vi.fn(
  async (_url: string, _init?: RequestInit) =>
    new Response("{}", { status: 503 })
);

beforeEach(() => {
  toast.mockClear();
  post.mockClear();
  vi.stubGlobal("fetch", post);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(view: ViewAs, children: ReactNode) {
  await act(async () => {
    root.render(
      <ConsoleRoleProvider
        role={view.viewAs === "member" ? "member" : "admin"}
        view={view}
      >
        {children}
      </ConsoleRoleProvider>
    );
  });
}

const buttons = () => [...host.querySelectorAll("button")];
const press = async (label: string) => {
  const button = buttons().find((b) => b.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
};
const sent = () =>
  post.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))]);

describe("the choice", () => {
  it("offers an owner and an admin their own level and those below, the current one pressed", async () => {
    for (const [view, labels, current] of [
      [
        { podRole: "owner", viewAs: "admin" },
        ["Owner", "Admin", "Member"],
        "Admin",
      ],
      [{ podRole: "admin", viewAs: "member" }, ["Admin", "Member"], "Member"],
    ] as const) {
      await mount(view, <ViewAsChoice />);
      expect(buttons().map((b) => b.textContent)).toEqual(labels);
      expect(
        buttons()
          .filter((b) => b.getAttribute("aria-pressed") === "true")
          .map((b) => b.textContent)
      ).toEqual([current]);
      expect(host.textContent).toContain(en["viewAs.hint"]);
    }
  });

  it("offers a plain member nothing", async () => {
    await mount({ podRole: null, viewAs: "member" }, <ViewAsChoice />);
    expect(host.textContent).toBe("");
  });

  it("saves the level picked, and says so when the pod refuses", async () => {
    await mount({ podRole: "owner", viewAs: "owner" }, <ViewAsChoice />);
    await press("Owner"); // already theirs: nothing to save
    expect(post).not.toHaveBeenCalled();
    await press("Member");
    expect(sent()).toEqual([["/api/console-view", { viewAs: "member" }]]);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: en["viewAs.failed"] })
    );
  });
});

describe("the banner", () => {
  it("says what they see and leads back to their own level", async () => {
    for (const [view, says, back, viewAs] of [
      [
        { podRole: "owner", viewAs: "member" },
        "You see what a member sees",
        "Back to owner",
        "owner",
      ],
      [
        { podRole: "owner", viewAs: "admin" },
        "You see what an admin sees",
        "Back to owner",
        "owner",
      ],
      [
        { podRole: "admin", viewAs: "member" },
        "You see what a member sees",
        "Back to admin",
        "admin",
      ],
    ] as const) {
      post.mockClear();
      await mount(view, <ViewAsBanner />);
      expect(host.querySelector('[role="status"]')?.textContent).toContain(
        says
      );
      await press(back);
      expect(sent()).toEqual([["/api/console-view", { viewAs }]]);
    }
  });

  it("is absent at one's own level, for a member, and while the pod role is unread", async () => {
    for (const view of [
      { podRole: "owner", viewAs: "owner" },
      { podRole: "admin", viewAs: "admin" },
      { podRole: null, viewAs: "member" },
      { podRole: null, viewAs: "admin" },
    ] as const) {
      await mount(view, <ViewAsBanner />);
      expect(host.textContent, JSON.stringify(view)).toBe("");
    }
  });
});

describe("where a saved choice lands", () => {
  const go = (next: "owner" | "admin" | "member", pathname: string) => {
    const location = { pathname, reload: vi.fn(), assign: vi.fn() };
    afterViewChange(next, location);
    return location.assign.mock.calls[0]?.[0] ?? "reload";
  };

  it("stays on a page the new level may open", () => {
    expect(go("member", "/review")).toBe("reload");
    expect(go("member", "/settings/security")).toBe("reload");
    expect(go("owner", "/keys")).toBe("reload");
    expect(go("admin", "/keys")).toBe("reload");
  });

  it("goes Home from a page a member has not got", () => {
    expect(go("member", "/keys")).toBe("/home");
  });
});
