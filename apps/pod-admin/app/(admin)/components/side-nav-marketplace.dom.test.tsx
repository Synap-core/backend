// @vitest-environment jsdom
/**
 * The Marketplace's row (decision 7020a986): a click opens the Marketplace
 * window over the page; the row stays a link to the Marketplace page, which a
 * ctrl or command click follows, and every click where there is no window.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  door: null as null | { open: () => void; close: () => void },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
// A plain anchor: what the row's own handler prevents is what is measured.
vi.mock("next/link", () => ({
  default: (props: Record<string, unknown>) => <a {...props} />,
}));
vi.mock("./side-nav-badges", () => ({ useConsoleBadges: () => ({}) }));
vi.mock("../marketplace/_lib/marketplace-modal", () => ({
  useMarketplaceModal: () => h.door,
}));

import { SideNav } from "./side-nav";
import { ConsoleRoleProvider } from "./side-nav-role";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const open = vi.fn();

beforeEach(() => {
  open.mockClear();
  h.door = { open, close() {} };
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** Clicks the row at `href`; true when the browser would follow the link. */
async function follows(href: string, init: MouseEventInit = {}) {
  await act(async () => {
    root.render(
      <ConsoleRoleProvider role="admin">
        <SideNav />
      </ConsoleRoleProvider>
    );
  });
  const row = host.querySelector(`a[href="${href}"]`);
  expect(row, href).not.toBeNull();
  let followed = false;
  // Bubbles last, after the row's handler; stops jsdom from navigating.
  const seen = (e: Event) => {
    followed = !e.defaultPrevented;
    e.preventDefault();
  };
  window.addEventListener("click", seen, { once: true });
  await act(async () => {
    row!.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ...init })
    );
  });
  return followed;
}

it("opens the window on a plain click", async () => {
  expect(await follows("/marketplace")).toBe(false);
  expect(open).toHaveBeenCalledTimes(1);
});

it("follows the link on a ctrl or command click", async () => {
  expect(await follows("/marketplace", { ctrlKey: true })).toBe(true);
  expect(await follows("/marketplace", { metaKey: true })).toBe(true);
  expect(open).not.toHaveBeenCalled();
});

it("follows the link where there is no window, and on every other row", async () => {
  expect(await follows("/tools")).toBe(true);
  h.door = null;
  expect(await follows("/marketplace")).toBe(true);
  expect(open).not.toHaveBeenCalled();
});
