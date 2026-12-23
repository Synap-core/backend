/**
 * The Local pack card, connected and drawing "These types": its choices
 * (Use for, the groups, the view types) read at the card's text size,
 * HeroUI's `sm` (`text-small`, as the documents switch), never the larger
 * default (`text-medium`, founder 14 Dec 2026), and view types are named
 * through the vocabulary ("Table views").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/** Whether this browser is connected to a local pack. */
let connected = true;

vi.mock(
  "../../../../_lib/object/content/local-pack/local-pack-provider",
  () => ({
    useLocalPack: () => ({
      available: true,
      settings: connected
        ? {
            url: "http://localhost:4777",
            use: { mode: "types", types: ["views.table", "document"] },
          }
        : null,
      tab: { writes: false },
      connection: {
        state: "drawing",
        read: {
          status: {
            bundle: {
              slug: "local",
              version: "dev",
              setSha256: "x",
              reactVersion: "19",
            },
            defaults: {
              document: "editor",
              "entity-card": "card",
              views: { table: "grid", kanban: "board", calendar: "cal" },
            },
            installed: [{ key: "cell:local:editor", contentKind: "document" }],
          },
          manifest: {},
          unmet: [],
          builtAt: "2026-12-11T16:00:00.000Z",
        },
      },
      overlay: null,
      modules: null,
      detail: null,
      connect: () => undefined,
      setUse: () => undefined,
      setWrites: () => undefined,
      retry: () => undefined,
      stop: () => undefined,
    }),
  })
);

import { LocalPackCard } from "./local-pack-card";

beforeEach(() => {
  connected = true;
});

describe("LocalPackCard", () => {
  // Review of the renderers wave (ui-podadmin #3): the not-connected form
  // put a second filled button on the Renderers tab, at rest.
  it("not connected: one quiet row, Connect… opens the address on demand, nothing filled", () => {
    connected = false;
    const out = renderToStaticMarkup(<LocalPackCard />);
    expect(out).toContain("Local pack");
    expect(out).toContain("Connect…");
    expect(out).toContain('aria-expanded="false"');
    // The address and its Connect are one rung away, not at rest.
    expect(out).not.toContain("Address");
    expect(out).not.toContain("<form");
    expect(out.match(/<button[^>]*\bbg-primary\b/g) ?? []).toHaveLength(0);
  });

  // Catches: radio and checkbox labels drawn larger than the card's text.
  it("its choices read at the card's text size, never the larger default", () => {
    const out = renderToStaticMarkup(<LocalPackCard />);
    // The choices are there: the radios, a group, the view types.
    expect(out).toContain("These types");
    expect(out).toContain("Documents");
    expect(out).toContain("Table views");
    expect(out).toContain("text-small");
    expect(out).not.toContain("text-medium");
  });
});
