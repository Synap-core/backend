/**
 * Who draws what, the Renderers page's second tab, rendered (react-dom/server)
 * in the states it answers: loading (a skeleton), a failed read (error +
 * Try again), one pack (an INVITE with the door to the catalog, never an empty
 * picker), the choices with "Default pack (Synap’s renderers)", Save filled
 * only while a choice waits, a refused save as an ErrorNote, and no type to
 * choose (one line saying why). Words a person reads: a view type is named
 * ("Table views", never `views.table`), and a Select's label is not drawn
 * when it only repeats its group's heading.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/settings/renderers",
}));
vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { WhoDrawsBody, type WhoDrawsBodyState } from "./who-draws-card";
import type { PacksView } from "../../../display/renderers/_lib/packs-model";
import { en } from "../../../display/renderers/_lib/copy";

const render = (state: WhoDrawsBodyState) =>
  renderToStaticMarkup(<WhoDrawsBody state={state} />);
const noop = () => {};

const VIEW: PacksView = {
  show: true,
  defaultSlug: "synap-renderers",
  packs: [
    {
      slug: "synap-renderers",
      synap: true,
      version: "h-5f3a9c",
      versionInstalledAt: "2025-03-05T10:00:00.000Z",
      isDefault: true,
      menu: ["remove"],
    },
    {
      slug: "acme-pack",
      synap: false,
      version: "2.0.0",
      versionInstalledAt: null,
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
  over: Partial<Extract<WhoDrawsBodyState, { kind: "ready" }>> = {}
): WhoDrawsBodyState => ({
  kind: "ready",
  view: VIEW,
  dirty: false,
  pending: false,
  last: null,
  onPick: noop,
  onSave: noop,
  ...over,
});

describe("WhoDrawsBody", () => {
  it("loading draws a skeleton", () => {
    expect(render({ kind: "loading" })).toContain('aria-busy="true"');
  });

  it("a failed read is an error with Try again, never an invitation", () => {
    const out = render({ kind: "failed", onRetry: noop });
    expect(out).toContain(en["packs.read.failed"]);
    expect(out).not.toContain(en["packs.who.invite"]);
  });

  // Catches: an empty picker (or nothing at all) on a pod with one pack.
  it("one pack: one sentence and the door to the catalog, no picker", () => {
    const out = render({ kind: "invite" });
    expect(out).toContain(en["packs.who.invite"]);
    expect(out).not.toContain("<a ");
    // A real link (a door), never a button carrying an href.
    expect(out).toMatch(/<a\b[^>]*href="\/marketplace"/);
    expect(out).not.toContain("<select");
    expect(out).not.toContain(en["packs.who.save"]);
    // The page's one filled button is the Installed card's.
    expect(out).not.toContain("bg-primary");
  });

  // Catches: a second name for Synap's pack in the choice.
  it("the default choice names Synap's pack by the page's one name", () => {
    const out = render(ready());
    expect(out).toContain(
      en["packs.who.default"].replace("{name}", en["renderers.name"])
    );
    expect(out).not.toContain("Synap renderers");
  });

  it("names itself once, as the section's heading", () => {
    const out = render(ready());
    expect(
      out.match(new RegExp(`>${en["packs.who.title"]}<`, "g"))
    ).toHaveLength(1);
  });

  it("a view type is named through the vocabulary, never as its raw token", () => {
    const out = render(ready());
    expect(out).toContain("Table views");
    expect(out).not.toMatch(/>table views</);
    expect(out).not.toContain("views.table");
  });

  it("a Select's label is not drawn when it only repeats its group's heading", () => {
    const out = render(
      ready({
        view: {
          ...VIEW,
          groups: [
            {
              group: "documents",
              rows: [
                { type: "document", chosen: null, options: ["acme-pack"] },
              ],
            },
            ...VIEW.groups,
          ],
        },
      })
    );
    // The headings stay: they carry the structure.
    expect(out).toMatch(/>Documents</);
    expect(out).toMatch(/>Views</);
    // "Documents" under "Documents": drawn once, the Select keeps an aria-label.
    expect(out.match(/>Documents</g)).toHaveLength(1);
    expect(out).toContain('aria-label="Documents"');
    // "Table views" under "Views" says more: it stays labelled.
    expect(out).toMatch(/>Table views</);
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

  it("a refused save stays on the tab with the pod's words", () => {
    const out = render(
      ready({ last: { kind: "failed", detail: "does not draw views.kanban" } })
    );
    expect(out).toContain(en["packs.who.failed"]);
    // The pod's words are the note's details (Copy details), never lost.
    expect(out).toContain('role="alert"');
  });

  it("no type another pack draws: one line saying why, no picker, no Save", () => {
    const out = render(ready({ view: { ...VIEW, groups: [] } }));
    expect(out).toContain(en["packs.who.nothing"]);
    expect(out).not.toContain("<select");
    expect(out).not.toContain(en["packs.who.save"]);
  });
});
