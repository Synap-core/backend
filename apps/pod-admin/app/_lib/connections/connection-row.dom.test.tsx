// @vitest-environment jsdom
/**
 * The shared connection row: a card per connection, an "Add another" card
 * that opens Add a source on the service and comes back, one invitation when
 * none, a failed read that says so with Try again. Stood in: `next/link`, the
 * language (English), the tRPC client (never reached: the row is given its
 * read). Not covered: the look, the scrolling.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

vi.mock("next/link", () => ({
  default: (p: {
    children: unknown;
    href: string;
    "aria-label"?: string;
    [k: string]: unknown;
  }) => (
    <a
      href={p.href}
      aria-label={p["aria-label"]}
      data-connection-add={p["data-connection-add"] as never}
      data-connection-empty={p["data-connection-empty"] as never}
    >
      {p.children as never}
    </a>
  ),
}));
vi.mock("../../../lib/trpc", () => ({ trpc: {} }));

import { ConnectionRow } from "./connection-row";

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

const draw = async (props: Parameters<typeof ConnectionRow>[0]) => {
  await act(async () => {
    root = createRoot(host);
    root.render(<ConnectionRow {...props} />);
  });
};

const account = (id: string, label: string) => ({
  id,
  provider: "spotify",
  kind: "account" as const,
  name: "Spotify",
  store: "connection",
  ownerName: "Ada",
  ownedByCaller: true,
  account: label,
  state: "live" as const,
});

const base = {
  service: "spotify",
  serviceName: "Spotify",
  returnTo: "/open/capability/c1",
  onRetry: () => {},
};

describe("ConnectionRow", () => {
  it("lists a card per connection, each a door to its page, then Add another", async () => {
    await draw({
      ...base,
      read: {
        state: "ok",
        partial: false,
        connections: [account("a1", "me@x.test"), account("a2", "work@x.test")],
      },
    });
    const hrefs = [...host.querySelectorAll("li a")].map((a) =>
      a.getAttribute("href")
    );
    expect(hrefs).toEqual([
      "/sources/a1",
      "/sources/a2",
      "/sources/add?step=service&service=spotify&add=1&return=%2Fopen%2Fcapability%2Fc1",
    ]);
    expect(host.textContent).toContain("me@x.test");
    expect(host.textContent).toContain("work@x.test");
    expect(host.querySelector("[data-connection-add]")?.textContent).toContain(
      "Add another"
    );
  });

  it("with none, offers one invitation to connect the service", async () => {
    await draw({
      ...base,
      read: { state: "ok", partial: false, connections: [] },
    });
    const invite = host.querySelector("[data-connection-empty]")!;
    expect(invite.textContent).toContain("Connect Spotify");
    expect(host.querySelector("[data-connection-add]")).toBeNull();
    expect(host.querySelectorAll("a")).toHaveLength(1);
  });

  it("a failed read says so with Try again, never a blank or an empty row", async () => {
    const onRetry = vi.fn();
    await draw({ ...base, read: { state: "failed" }, onRetry });
    expect(host.textContent).toContain("Couldn’t read the connections.");
    expect(host.querySelector("[data-connection-empty]")).toBeNull();
    const retry = [...host.querySelectorAll("button")].find((b) =>
      /try again|retry/i.test(b.textContent ?? "")
    );
    expect(retry).toBeTruthy();
    await act(async () => retry!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("names a store that could not be read beside the cards", async () => {
    await draw({
      ...base,
      read: {
        state: "ok",
        partial: true,
        connections: [account("a1", "me@x.test")],
      },
    });
    expect(host.textContent).toContain("Some connections couldn’t be read.");
  });

  it("reading shows a quiet placeholder, not an invitation", async () => {
    await draw({ ...base, read: { state: "loading" } });
    expect(host.querySelector('[role="status"]')).toBeTruthy();
    expect(host.querySelector("[data-connection-empty]")).toBeNull();
  });
});
