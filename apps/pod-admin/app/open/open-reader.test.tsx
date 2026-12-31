import { beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { OpenObject } from "./open-shell";
import { ReceiverIdentityProvider } from "../_lib/receiver-shell";

/**
 * The frame an `/open` object page draws in: the receiver card for a small
 * object, the full-window reader for big drawn content (`readerLayout`).
 */
const header = { kind: "view", title: "Roadmap board" };
const facts = [{ label: "Layout", value: "Board" }];

describe("OpenObject: the card or the reader", () => {
  beforeEach(() => setAmbientCatalogLocale("en"));

  it("a small object keeps today's card: header, facts, body", () => {
    const out = renderToStaticMarkup(
      <OpenObject header={{ kind: "entity", title: "Alice" }} facts={facts}>
        <p>fields</p>
      </OpenObject>
    );
    expect(out).toContain("min-h-screen");
    expect(out).toContain("<dl");
    expect(out).not.toContain("data-reader");
  });

  it("big content reads in the window: a bar, then a body that owns the scroll", () => {
    const out = renderToStaticMarkup(
      <OpenObject reader="fill" header={header} facts={facts}>
        <p>the board</p>
      </OpenObject>
    );
    expect(out).toContain("h-dvh");
    expect(out).toContain('data-reader="fill"');
    expect(out).toContain("overflow-auto");
    expect(out).not.toContain("min-h-screen");
    // The facts moved into ⋯ (mounted only when opened).
    expect(out).not.toContain("<dl");
    expect(out.indexOf("the board")).toBeGreaterThan(out.indexOf("</header>"));
  });

  it("the bar leads with the mark, then the title and its kind noun", () => {
    const out = renderToStaticMarkup(
      <OpenObject reader="fill" header={header}>
        <p>the board</p>
      </OpenObject>
    );
    const bar = out.slice(0, out.indexOf("</header>"));
    expect(bar.indexOf("<svg")).toBeGreaterThan(-1);
    expect(bar.indexOf("<svg")).toBeLessThan(bar.indexOf("Roadmap board"));
    expect(bar).toContain(">View<");
    // ONE Share button (founder, 11 Dec 2026): its popover copies the link;
    // no Copy link of its own in the bar any more.
    expect(bar.match(/>Share<\/button>/g)).toHaveLength(1);
    expect(bar).not.toContain("Copy link");
    expect(bar).toContain('aria-label="More about Roadmap board"');
  });

  it("a page opened from another object shows its trail in the bar, each parent a door", () => {
    const out = renderToStaticMarkup(
      <OpenObject
        reader="document"
        header={{
          ...header,
          breadcrumb: [
            { label: "Acme deal", href: "/open/entity/e1" },
            { label: "Roadmap board" },
          ],
        }}
      >
        <p>the board</p>
      </OpenObject>
    );
    const bar = out.slice(0, out.indexOf("</header>"));
    expect(bar).toContain('aria-label="Breadcrumb"');
    expect(bar).toMatch(/<a[^>]*href="\/open\/entity\/e1"[^>]*>Acme deal<\/a>/);
    expect(bar.indexOf("Acme deal")).toBeLessThan(bar.indexOf("Roadmap board"));
    // The last crumb is the page itself: the title, never a door.
    expect(bar).not.toMatch(/<a[^>]*>[^<]*Roadmap board/);
  });

  it("the mark leads Home for a member; the title is never a door", () => {
    const out = renderToStaticMarkup(
      <ReceiverIdentityProvider canGoHome>
        <OpenObject reader="document" header={header}>
          <p>body</p>
        </OpenObject>
      </ReceiverIdentityProvider>
    );
    expect(out.match(/href="\/home"/g) ?? []).toHaveLength(1);
    expect(out).not.toMatch(/<a[^>]*>[^<]*Roadmap board/);
  });

  it("a reader the server did not find to be a member gets no Home door", () => {
    const out = renderToStaticMarkup(
      <ReceiverIdentityProvider>
        <OpenObject reader="document" header={header}>
          <p>body</p>
        </OpenObject>
      </ReceiverIdentityProvider>
    );
    expect(out).not.toContain('href="/home"');
    expect(out).toContain(">Synap<");
  });

  it("a page's sentence never floats in the bar or over the body: it waits in ⋯, for every kind", () => {
    for (const reader of ["document", "fill"] as const) {
      for (const kind of ["document", "view"]) {
        const out = renderToStaticMarkup(
          <OpenObject
            reader={reader}
            header={{ ...header, kind, summary: "A sentence about it." }}
          >
            <p>body</p>
          </OpenObject>
        );
        // ⋯ mounts its content only when opened.
        expect(out, `${reader} ${kind}`).not.toContain("A sentence about it.");
      }
    }
  });

  it("at a phone's width the title gives way, never to nothing: it truncates at a minimum, keeps its whole text, and the state mark folds into ⋯", () => {
    const out = renderToStaticMarkup(
      <OpenObject
        reader="fill"
        header={{
          ...header,
          kind: "document",
          status: { kind: "healthy", label: "Live" },
        }}
      >
        <p>page</p>
      </OpenObject>
    );
    const bar = out.slice(0, out.indexOf("</header>"));
    expect(bar).toMatch(
      /<h1 title="Roadmap board" class="min-w-16 truncate[^"]*">Roadmap board<\/h1>/
    );
    // The mark shows from `sm` only; below it, it is in ⋯ (mounted when opened).
    expect(bar).toMatch(
      /<span class="hidden shrink-0 sm:inline-flex">[^]*?Live/
    );
  });

  it("beside a switch, a phone's title keeps its minimum and the first line; the switch stands on the next", () => {
    const out = renderToStaticMarkup(
      <OpenObject
        reader="fill"
        header={{ ...header, kind: "document" }}
        nounDoor={<i data-switch="" />}
      >
        <p>page</p>
      </OpenObject>
    );
    const bar = out.slice(0, out.indexOf("</header>"));
    expect(bar).toMatch(/<h1 title="Roadmap board" class="min-w-16 truncate/);
    // A break that only a phone draws, then the switch after it.
    expect(bar).toContain('class="order-1 basis-full sm:hidden"');
    expect(bar).toContain(
      '<div class="max-sm:order-2 sm:contents"><i data-switch=""></i></div>'
    );
  });

  it("the page's modes sit on the title row as one radio group, after the title, before Share", () => {
    let chosen = "";
    const out = renderToStaticMarkup(
      <OpenObject
        reader="fill"
        header={{ ...header, kind: "document" }}
        modes={{
          label: "How to show this document",
          options: [
            { key: "read", label: "Read" },
            { key: "source", label: "Source" },
          ],
          active: "read",
          onSelect: (key) => {
            chosen = key;
          },
        }}
      >
        <p>page</p>
      </OpenObject>
    );
    const bar = out.slice(0, out.indexOf("</header>"));
    const group = bar.indexOf('role="radiogroup"');
    expect(group).toBeGreaterThan(bar.indexOf("Roadmap board"));
    expect(group).toBeLessThan(bar.indexOf(">Share</button>"));
    expect(bar).toMatch(/role="radio" aria-checked="true"[^>]*>.*?Read</);
    expect(bar).toMatch(/role="radio" aria-checked="false"[^>]*>Source</);
    expect(chosen).toBe("");
    // On a phone the group gives way and scrolls, never under Share.
    const classes = /role="radiogroup"[^>]*class="([^"]*)"/
      .exec(bar)![1]!
      .split(" ");
    expect(classes).toContain("max-sm:min-w-0");
    expect(classes).toContain("max-sm:overflow-x-auto");
    expect(classes).not.toContain("shrink-0");
    // No modes: no group.
    const plain = renderToStaticMarkup(
      <OpenObject reader="fill" header={header}>
        <p>page</p>
      </OpenObject>
    );
    expect(plain).not.toContain('role="radiogroup"');
  });
});
