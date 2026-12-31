// @vitest-environment jsdom
/**
 * A page shared with one person (`/shared/<id>`), mounted in jsdom with a
 * stand-in for `shares.openPage` and for the frame (its sandbox has its own
 * tests). Pinned: the page is drawn from what the pod sent; a "no" from the pod
 * is one calm state, drawn even while the last answer is still in memory (a
 * share stopped with the page open); a failure is an alert, never a "no".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({ read: {} as Record<string, unknown> }));
vi.mock("../../../lib/trpc", () => ({
  trpc: { shares: { openPage: { useQuery: () => h.read } } },
}));
vi.mock("../public-copy/published-page-frame", () => ({
  PublishedPageFrame: ({ page }: { page: string }) =>
    createElement("div", { "data-frame": page }),
}));

import { SharedPage } from "./shared-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DATA = {
  title: "Quarterly update",
  page: "<p>first</p>",
  sharedBy: "Ada",
  sharedAt: new Date("2026-12-14T10:00:00Z"),
};
let root: Root;
let host: HTMLDivElement;
const draw = (read: Record<string, unknown>) => {
  h.read = { refetch: vi.fn(), isError: false, error: null, ...read };
  act(() => root.render(createElement(SharedPage, { shareId: "s-1" })));
};
const refused = (code: string) => ({
  isError: true,
  error: { data: { code } },
});
const frame = () => host.querySelector("[data-frame]");

beforeEach(() => {
  setAmbientCatalogLocale("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a page shared with one person", () => {
  it("draws the page the pod sent, and who sent it", () => {
    draw({ data: DATA });
    expect(host.querySelector("h1")?.textContent).toBe("Quarterly update");
    expect(host.textContent).toContain("Shared with you by Ada");
    expect(frame()?.getAttribute("data-frame")).toBe("<p>first</p>");
  });

  it("says a copy of a view is one, and when it does not hold every row", () => {
    draw({ data: { ...DATA, copy: null } });
    expect(host.textContent).not.toContain("A copy of a view");
    draw({ data: { ...DATA, copy: { rows: 12, more: false } } });
    expect(host.textContent).toContain("Rows: 12.");
    draw({ data: { ...DATA, copy: { rows: 500, more: true } } });
    expect(host.textContent).toContain("It holds the first 500 rows");
  });

  it("stopped while it is open: the page goes, though its answer is in memory", () => {
    draw({ data: DATA });
    draw({ data: DATA, ...refused("NOT_FOUND") });
    expect(frame()).toBeNull();
    expect(host.textContent).toContain("This page isn’t shared with you");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("a failed read is an alert to try again, never 'not shared with you'", () => {
    draw(refused("INTERNAL_SERVER_ERROR"));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).not.toContain("isn’t shared with you");
    expect(host.querySelector("button")).not.toBeNull();
  });
});
