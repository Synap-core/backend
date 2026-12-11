/**
 * The Packs card, rendered (react-dom/server) in the states it answers:
 * loading (a skeleton), a failed read (error + Retry), ready (each pack, the
 * Default mark, who draws what with "Default pack (…)"), Save filled only
 * while a choice waits, and a refused act as an ErrorNote.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/display/renderers",
}));
vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { PacksBody, type PacksBodyState } from "./packs-card";
import type { PacksView } from "./packs-model";
import { en } from "./copy";

const render = (state: PacksBodyState) =>
  renderToStaticMarkup(<PacksBody state={state} />);
const noop = () => {};

const VIEW: PacksView = {
  show: true,
  defaultSlug: "synap-renderers",
  packs: [
    {
      slug: "synap-renderers",
      synap: true,
      version: "h-1",
      isDefault: true,
      menu: ["remove"],
    },
    {
      slug: "acme-pack",
      synap: false,
      version: "2.0.0",
      isDefault: false,
      menu: ["make-default", "remove"],
    },
  ],
  groups: [
    {
      group: "views",
      rows: [
        { type: "views.table", chosen: "acme-pack", options: ["acme-pack"] },
      ],
    },
  ],
};

const ready = (
  over: Partial<Extract<PacksBodyState, { kind: "ready" }>> = {}
): PacksBodyState => ({
  kind: "ready",
  view: VIEW,
  dirty: false,
  pending: null,
  last: null,
  onPick: noop,
  onSave: noop,
  onMakeDefault: noop,
  onRemove: noop,
  ...over,
});

describe("PacksBody", () => {
  it("loading draws a skeleton", () => {
    expect(render({ kind: "loading" })).toContain('aria-busy="true"');
  });

  it("a failed read is an error with Retry, never an empty list", () => {
    const out = render({ kind: "failed", onRetry: noop });
    expect(out).toContain(en["packs.read.failed"]);
    expect(out).not.toContain(en["packs.synap"]);
  });

  it("ready: each pack, the Default mark, and who draws what", () => {
    const out = render(ready());
    expect(out).toContain(en["packs.synap"]);
    expect(out).toContain("acme-pack");
    expect(out).toContain(en["packs.default"]);
    expect(out).toContain(en["packs.who.title"]);
    expect(out).toContain("Version 2.0.0");
  });

  it("at rest Save is not filled; a waiting choice fills it", () => {
    const rest = render(ready());
    const dirty = render(ready({ dirty: true }));
    const saveOf = (html: string) =>
      html.match(
        /<button[^>]*>(?:(?!<\/button>)[\s\S])*Save(?:(?!<\/button>)[\s\S])*<\/button>/
      )?.[0] ?? "";
    expect(saveOf(rest)).toContain("disabled");
    expect(saveOf(rest)).not.toContain("bg-primary");
    expect(saveOf(dirty)).toContain("bg-primary");
  });

  it("a refused save stays on the card with the pod's words", () => {
    const out = render(
      ready({
        last: {
          kind: "failed",
          what: "save",
          detail: "does not draw views.kanban",
        },
      })
    );
    expect(out).toContain(en["packs.who.failed"]);
    // The pod's words are the note's details (Copy details), never lost.
    expect(out).toContain('role="alert"');
  });

  it("no type another pack draws: no Who draws what section, no Save", () => {
    const out = render(ready({ view: { ...VIEW, groups: [] } }));
    expect(out).not.toContain(en["packs.who.title"]);
    expect(out).not.toContain(en["packs.who.save"]);
  });
});
