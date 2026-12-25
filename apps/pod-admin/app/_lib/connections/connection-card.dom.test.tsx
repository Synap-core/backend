// @vitest-environment jsdom
/**
 * The shared connection card: a door to the connection's page, saying its
 * account label (or name), its kind and its state in the list's own words.
 * Stood in: `next/link`, the language (English). Not covered: the look.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

vi.mock("next/link", () => ({
  default: (p: { children: unknown; href: string; "aria-label"?: string }) => (
    <a href={p.href} aria-label={p["aria-label"]}>
      {p.children as never}
    </a>
  ),
}));

import { ConnectionCard } from "./connection-card";

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

const draw = async (props: Parameters<typeof ConnectionCard>[0]) => {
  await act(async () => {
    root = createRoot(host);
    root.render(<ConnectionCard {...props} />);
  });
};

describe("ConnectionCard", () => {
  it("is a door to the page of its connection, labelled by its account", async () => {
    await draw({
      connection: {
        id: "a b",
        provider: "google",
        kind: "account",
        name: "Google",
        account: "me@x.test",
        state: "live",
      },
    });
    const a = host.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("/sources/a%20b");
    expect(a.getAttribute("aria-label")).toBe("Open me@x.test");
    expect(host.textContent).toContain("Account");
  });

  it("falls to the name for a key, and says a broken state in words", async () => {
    await draw({
      connection: {
        id: "k1",
        provider: "generic",
        kind: "key",
        name: "Maps key",
        account: null,
        state: "needs_you",
      },
    });
    expect(host.textContent).toContain("Maps key");
    expect(host.textContent).toContain("Key");
    expect(host.textContent?.length).toBeGreaterThan("Maps keyKey".length);
  });
});
