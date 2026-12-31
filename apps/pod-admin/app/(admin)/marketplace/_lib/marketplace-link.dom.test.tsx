// @vitest-environment jsdom
/**
 * A Marketplace door opens the window over the page and stays put; a
 * modifier click, and a page with no window, still follow the link.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@heroui/react";
import Link from "next/link";
import { act } from "react";
import { createRoot } from "react-dom/client";

const h = vi.hoisted(() => ({
  open: vi.fn(),
  signedIn: true,
}));
vi.mock("./marketplace-modal", () => ({
  useMarketplaceModal: () =>
    h.signedIn ? { open: h.open, close: () => {} } : null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import { OpensMarketplace } from "./marketplace-link";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const REQUEST = { filter: { kind: "skill" as const } };

async function click(init: MouseEventInit = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    createRoot(host).render(
      <OpensMarketplace request={() => REQUEST}>
        <Button as={Link} href="/marketplace">
          Find a skill
        </Button>
      </OpensMarketplace>
    );
  });
  const link = host.querySelector("a")!;
  // Asked of the dispatch, not of a window listener: react-aria stops a
  // programmatic click at React's root, so nothing above it ever hears one.
  let stopped = false;
  await act(async () => {
    stopped = !link.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ...init })
    );
  });
  return { stopped, href: link.getAttribute("href") };
}

afterEach(() => {
  document.body.innerHTML = "";
  h.open.mockClear();
  h.signedIn = true;
});

describe("a Marketplace door", () => {
  it("opens the window on its request and does not leave", async () => {
    const { stopped, href } = await click();
    expect(href).toBe("/marketplace");
    expect(stopped).toBe(true);
    expect(h.open).toHaveBeenCalledWith(REQUEST);
  });

  it("leaves a modifier click to the link", async () => {
    expect((await click({ metaKey: true })).stopped).toBe(false);
    expect(h.open).not.toHaveBeenCalled();
  });

  it("is the link where there is no window", async () => {
    h.signedIn = false;
    await click();
    expect(h.open).not.toHaveBeenCalled();
  });
});
