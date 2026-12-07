/**
 * Pod › Storage (ui-design 2b7e9075 A): the forecast is the bundle's
 * `forecast` cell and nothing else draws it; Make room offers the host's disk
 * actions at rest, each with what it frees.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the bundle has the cell: its code is read and run in a frame (rules out
 *    "pod admin draws the forecast itself");
 *  - no bundle, or a bundle without the cell: the plan note and the Pod health
 *    door, no Retry, no frame (rules out "a blank" and "an error tone for a
 *    pod with no plan");
 *  - a failed renderer read: the failure with Retry, never the plan note;
 *  - Make room with no alert open: both disk actions with what they free
 *    (rules out "the actions appear only on an alert", Health's rule);
 *  - nothing to free: said, no action; a failed read: the failure with Retry,
 *    never "nothing to free".
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  cell: { isLoading: true, error: null, data: undefined } as {
    isLoading: boolean;
    error: unknown;
    data: unknown;
  },
  cellAsked: [] as unknown[],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/storage",
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    widgetDefinitions: {
      get: {
        useQuery: (input: unknown) => {
          h.cellAsked.push(input);
          return { ...h.cell, refetch: () => {} };
        },
      },
    },
    surfaces: {
      context: {
        useQuery: () => ({
          data: undefined,
          isError: false,
          refetch: () => {},
        }),
      },
    },
  },
}));

import { bundleCellPlacement } from "../../../_lib/bundle-cell/placement";
import { diskActions, parsePodHealth } from "../../health/_lib/health-model";
import { NOW, wire } from "../../health/_lib/health-fixture";
import { FORECAST_CELL, ForecastSection, RoomSection } from "./storage-view";

const BUNDLE = {
  slug: "synap-renderers",
  version: "1.0.0",
  setSha256: "abc",
  reactVersion: "19",
};
const KEY = "cell:synap-renderers:forecast";
const status = (installed: unknown[], bundle: unknown = BUNDLE) => ({
  isLoading: false,
  error: null,
  data: { bundle, defaults: {}, installed },
});
const forecast = (s: Parameters<typeof bundleCellPlacement>[0]) =>
  renderToStaticMarkup(
    <ForecastSection
      placement={bundleCellPlacement(s, FORECAST_CELL)}
      onRetry={() => {}}
    />
  );
const handlers = { onHostAction: () => {}, sendingAction: null };
const view = (over: Record<string, unknown> = {}) => {
  const v = parsePodHealth(wire(over));
  if (!v) throw new Error("fixture");
  return v;
};

describe("the forecast is the bundle's cell", () => {
  it("is placed as cell:<bundle>:forecast when the bundle runs it", () => {
    expect(
      bundleCellPlacement(status([{ key: KEY, runtime: "frame" }]), "forecast")
    ).toEqual({ state: "cell", cellKey: KEY });
  });

  it("with the cell: reads that cell's code, never draws the forecast itself", () => {
    h.cellAsked.length = 0;
    const out = forecast(status([{ key: KEY, runtime: "frame" }]));
    expect(h.cellAsked).toEqual([{ typeKey: KEY }]);
    expect(out).toContain('aria-busy="true"');
    expect(out).not.toContain("days");
  });

  it("no bundle, or a bundle without the cell: the plan note and the Health door, no Retry", () => {
    for (const s of [
      status([], null),
      status([{ key: "cell:synap-renderers:board", runtime: "frame" }]),
    ]) {
      const out = forecast(s);
      expect(out).toContain("The disk forecast comes with a Synap plan");
      expect(out).toContain("All readings on Pod health");
      expect(out).toContain('href="/health"');
      expect(out).not.toContain("Retry");
      expect(out).not.toContain("<iframe");
    }
  });

  it("a failed renderer read: the failure with Retry, never the plan note", () => {
    const out = forecast({
      isLoading: false,
      error: { data: { code: "INTERNAL_SERVER_ERROR" } },
      data: undefined,
    });
    expect(out).toContain("Retry");
    expect(out).not.toContain("comes with a Synap plan");
  });
});

describe("Make room", () => {
  const room = (state: Parameters<typeof RoomSection>[0]["state"]) =>
    renderToStaticMarkup(
      <RoomSection state={state} handlers={handlers} now={NOW} />
    );

  it("offers the disk actions with what each frees, with no alert open", () => {
    const v = view({ alerts: [], level: "ok" });
    expect(v.alerts).toEqual([]);
    expect(diskActions(v).map((c) => c.action)).toEqual([
      "prune-build-cache",
      "prune-old-images",
    ]);
    const out = room({ kind: "ready", view: v });
    expect(out).toContain("Make room");
    expect(out).toContain(">Trim<");
    expect(out).toContain("Frees up to");
  });

  it("nothing to free: said, and no action", () => {
    const v = view({
      reclaimable: { buildCacheBytes: 0, imagesReclaimableBytes: 0 },
    });
    expect(diskActions(v)).toEqual([]);
    const out = room({ kind: "ready", view: v });
    expect(out).toContain("Nothing to free right now");
    expect(out).not.toContain(">Trim<");
  });

  it("a failed read: the failure with Retry, never nothing to free", () => {
    const out = room({ kind: "failed", onRetry: () => {} });
    expect(out).toContain("Couldn’t read what can be freed.");
    expect(out).toContain(">Retry<");
    expect(out).not.toContain("Nothing to free");
  });
});
