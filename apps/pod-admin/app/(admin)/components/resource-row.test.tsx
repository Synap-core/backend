/**
 * A state mark shows at every width (founder review, W4a, 21 Nov 2026): a
 * wrapping row used to hide its status pill below `sm`, so a phone saw
 * "Take back" with no "42 of 50 today". The pill now has a narrow twin on its
 * own line under the subline. Deleting that twin turns this test red.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Gauge } from "lucide-react";
import { ResourceRow } from "./resource-row";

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

// Rules out (review of backend#1765): Enter on a link in the actions slot
// (a computer row's "Working · <session>") bubbling to the row's role=button,
// which then opened the agent instead of the session.
describe("ResourceRow actions slot", () => {
  type El = { props?: Record<string, unknown> & { children?: unknown } };
  const find = (node: unknown, hit: (el: El) => boolean): El | null => {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const n of node) {
        const f = find(n, hit);
        if (f) return f;
      }
      return null;
    }
    const el = node as El;
    if (hit(el)) return el;
    return find(el.props?.children, hit);
  };

  it("keeps its keys: a key pressed in the slot never reaches the row", () => {
    const action = <a href="/open/session/x">Working</a>;
    const tree = ResourceRow({
      Icon: Gauge,
      primary: "Claude",
      onSelect: () => undefined,
      actions: action,
    });
    const slot = find(tree, (el) => el.props?.children === action);
    expect(slot).not.toBeNull();
    let stopped = false;
    (slot!.props!.onKeyDown as (e: unknown) => void)({
      stopPropagation: () => {
        stopped = true;
      },
    });
    expect(stopped).toBe(true);
  });
});
