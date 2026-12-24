/**
 * A state mark shows at every width (founder review, W4a, 21 Nov 2026): a
 * wrapping row used to hide its status pill below `sm`, so a phone saw
 * "Take back" with no "42 of 50 today". The pill now has a narrow twin on its
 * own line under the subline. Deleting that twin turns this test red.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Gauge } from "lucide-react";
import { ResourceRow, ResourceRowError, rowClickSelects } from "./resource-row";

const row = (wrap: boolean) =>
  renderToStaticMarkup(
    <ResourceRow
      Icon={Gauge}
      primary="50 writes a day"
      secondary="Scout · Whole pod"
      status={{ kind: "stale", label: "42 of 50 today" }}
      wrap={wrap}
      actions={<button type="button">Take back</button>}
    />
  );

/** The element whose class list holds `cls`, up to the next one. */
function blockWith(html: string, cls: string): string {
  const at = html.search(new RegExp(`class="[^"]*\\b${cls}\\b[^"]*"`));
  return at < 0 ? "" : html.slice(at, at + 1200);
}

describe("ResourceRow state mark", () => {
  it("keeps the mark below sm on a wrapping row, under the subline", () => {
    const html = row(true);
    const narrow = blockWith(html, "sm:hidden");
    expect(narrow).toContain("42 of 50 today");
    // The wide one stays beside the actions from sm up.
    expect(blockWith(html, "sm:block")).toContain("42 of 50 today");
    // Under the subline: inside the text column, after the secondary line.
    expect(html.indexOf("Scout · Whole pod")).toBeLessThan(
      html.indexOf("sm:hidden")
    );
  });

  it("draws one mark on a row that does not wrap", () => {
    const html = row(false);
    expect(html.split("42 of 50 today")).toHaveLength(2);
    expect(html).not.toContain("sm:hidden");
  });
});

// Rules out (review of backend#1765, audit MUST 3): a link in the row (a
// computer row's "Working · <session>") inside a `role="button"` row, which
// a screen reader reads as plain text and a key on it opened the agent.
describe("ResourceRow selection", () => {
  const selectable = () =>
    renderToStaticMarkup(
      <ResourceRow
        Icon={Gauge}
        primary="Claude"
        secondary={<a href="/open/agent/a">Ada</a>}
        status={{ kind: "healthy", label: "Active" }}
        onSelect={() => undefined}
        actions={<a href="/open/session/x">Working</a>}
      />
    );

  it("the row is not a button: no role, no tab stop; its primary line is a real button", () => {
    const html = selectable();
    expect(html).not.toContain('role="button"');
    expect(html).not.toMatch(/tabindex/i);
    expect(html).toMatch(/<button type="button"[^>]*>(<span[^>]*>)?Claude</);
    // The row's other doors stay reachable, outside any button.
    expect(html).toContain('href="/open/session/x"');
    expect(html).toContain('href="/open/agent/a"');
  });

  it("the primary button is described by the subline and the mark", () => {
    const html = selectable();
    const ids = html.match(/aria-describedby="([^"]+)"/)?.[1].split(" ") ?? [];
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(html).toContain(`id="${id}"`);
  });

  it("a click on a link in the row is the link's; a click on its body selects it", () => {
    const row = {};
    const link = {};
    const inLink = { closest: () => link };
    const onBody = { closest: () => null };
    const onRowItself = { closest: () => row };
    expect(rowClickSelects(inLink as never, row as never)).toBe(false);
    expect(rowClickSelects(onBody as never, row as never)).toBe(true);
    expect(rowClickSelects(onRowItself as never, row as never)).toBe(true);
    expect(rowClickSelects(null, row as never)).toBe(true);
  });

  it("a row with nothing to open draws no button", () => {
    expect(row(false)).not.toContain('<button type="button" aria-describedby');
  });
});

describe("the failed read", () => {
  const draw = (compact = false) =>
    renderToStaticMarkup(
      <ResourceRowError
        message="Couldn’t read the keys."
        onRetry={() => undefined}
        compact={compact}
      />
    );

  it("is a banner: announced words first, Try again after them on the same line", () => {
    const html = draw();
    expect(html).toMatch(/role="alert"[^>]*>Couldn’t read the keys\.</);
    expect(html).toContain("items-center gap-3");
    expect(html).not.toMatch(/flex-col|py-8/);
    expect(html.indexOf("Couldn’t read")).toBeLessThan(html.indexOf("<button"));
  });

  it("is one line with no box in a row", () => {
    const html = draw(true);
    expect(html.startsWith("<span")).toBe(true);
    expect(html).not.toMatch(/ring-|<div|<p/);
    expect(html).toContain("<button");
  });

  it.each([false, true])(
    "Try again shows the read running again (compact: %s)",
    (compact) => {
      const html = renderToStaticMarkup(
        <ResourceRowError
          message="No."
          onRetry={() => undefined}
          retrying
          compact={compact}
        />
      );
      expect(html).toContain('data-loading="true"');
      expect(draw(compact)).not.toContain('data-loading="true"');
    }
  );

  it("draws no button when there is nothing to press", () => {
    expect(
      renderToStaticMarkup(<ResourceRowError message="No." />)
    ).not.toContain("<button");
  });
});

describe("ResourceRow quiet health and marks", () => {
  // Fix 8: a healthy row says its time beside a dot, never a word.
  it("draws a quiet healthy state as a dot and its time", () => {
    const html = renderToStaticMarkup(
      <ResourceRow
        primary="CLI key"
        status={{
          kind: "healthy",
          label: "Works",
          quiet: true,
          time: "2 min ago",
        }}
      />
    );
    expect(html).toContain('data-status-quiet="healthy"');
    expect(html).toContain("2 min ago");
    // The word is for assistive tech only.
    expect(html).toContain('<span class="sr-only">Works</span>');
    expect(html.match(/Works/g)).toHaveLength(2); // the tooltip and sr-only
  });

  // Fix 17: a holder stack is not a control, so the row still says it opens.
  it("keeps the chevron on a clickable row with marks", () => {
    const html = renderToStaticMarkup(
      <ResourceRow
        primary="Standard"
        marks={<span>stack</span>}
        onSelect={() => undefined}
      />
    );
    expect(html).toContain("stack");
    expect(html).toContain("lucide-chevron-right");
  });
});
