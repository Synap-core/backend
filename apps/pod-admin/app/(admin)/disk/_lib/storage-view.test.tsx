/**
 * Pod › Storage (ui-design 2b7e9075 A): the forecast is the bundle's
 * `forecast` cell and nothing else draws it; Make room offers the host's disk
 * actions at rest, each with what it frees.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the bundle has the cell: its code is read and run in a frame (rules out
 *    "pod admin draws the forecast itself");
 *  - no bundle, or a bundle without the cell: the plan note and the Pod health
 *    door, no Try again, no frame (rules out "a blank" and "an error tone for a
 *    pod with no plan");
 *  - a failed renderer read: the failure with Try again, never the plan note;
 *  - Make room with no alert open: both disk actions with what they free
 *    (rules out "the actions appear only on an alert", Health's rule);
 *  - nothing to free: said, no action; a failed read: the failure with Try again,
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
  cellProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../_lib/object/content/rendered-object", async (orig) => {
  const real =
    await orig<typeof import("../../../_lib/object/content/rendered-object")>();
  return {
    ...real,
    CellByKey: (p: Parameters<typeof real.CellByKey>[0]) => {
      h.cellProps.push(p as unknown as Record<string, unknown>);
      return real.CellByKey(p);
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/disk",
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
import {
  FORECAST_CELL,
  ForecastSection,
  RoomSection,
  StorageStateLine,
  storageState,
} from "./storage-view";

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
    // Catches (UI review): a box in a box. The section is the one box; the
    // frame wears no ring around the cell's own cards.
    expect(h.cellProps.at(-1)?.bare).toBe(true);
    expect(out).toContain('aria-busy="true"');
    expect(out).not.toContain("days");
  });

  it("no bundle: the plan note and the Health door, no Try again", () => {
    const out = forecast(status([], null));
    expect(out).toContain("The disk forecast comes with a Synap plan");
    expect(out).toContain("All readings on Pod health");
    expect(out).toContain('href="/health"');
    expect(out).not.toContain("Try again");
    expect(out).not.toContain("<iframe");
  });

  it("a bundle without the cell: the renderers are older, never a plan note; the Health door stays", () => {
    const out = forecast(
      status([{ key: "cell:synap-renderers:board", runtime: "frame" }])
    );
    expect(out).toContain("renderers are older than the disk forecast");
    expect(out).not.toContain("comes with a Synap plan");
    expect(out).toContain('href="/health"');
    expect(out).not.toContain("Try again");
    expect(out).not.toContain("<iframe");
  });

  it("a failed renderer read: the failure with Try again, never the plan note", () => {
    const out = forecast({
      isLoading: false,
      error: { data: { code: "INTERNAL_SERVER_ERROR" } },
      data: undefined,
    });
    expect(out).toContain("Try again");
    expect(out).not.toContain("comes with a Synap plan");
  });
});

// Catches (UI review): Storage had no state line; Backups did. One line at
// the top, one healthy label per level through the vocabulary.
describe("the state line", () => {
  const disk = (mark: string, daysLeft: number | null, label = "data") => ({
    key: `disk:${label}`,
    kind: "disk",
    label,
    value: 50,
    unit: "percent",
    mark,
    since: null,
    alerting: true,
    detail: {
      availBytes: 60 * 1024 ** 3,
      totalBytes: 100 * 1024 ** 3,
      daysLeft,
    },
  });
  const line = (readings: unknown[], over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      <StorageStateLine
        state={storageState(view({ readings, level: "ok", ...over }))}
      />
    );

  it("a disk heading to full: Needs attention, and its days", () => {
    const out = line([disk("ok", 120), disk("critical", 6, "docker")]);
    expect(out).toContain("Needs attention");
    expect(out).toContain("A disk is full in about 6 days.");
  });

  it("calm: Healthy, and the nearest days or that nothing fills", () => {
    expect(line([disk("ok", 120), disk("ok", 90, "docker")])).toContain(
      "Room for about 90 days at the pace of the last two weeks."
    );
    const calm = line([disk("ok", null)]);
    expect(calm).toContain("Healthy");
    expect(calm).toContain("No disk is filling up.");
  });

  it("no readings: said, never Healthy", () => {
    const out = line([], { hostState: "absent" });
    expect(out).toContain("The server has not sent its disk readings yet.");
    expect(out).not.toContain("Healthy");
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

  it("a failed read: the failure with Try again, never nothing to free", () => {
    const out = room({ kind: "failed", onRetry: () => {} });
    expect(out).toContain("Couldn’t read what can be freed.");
    expect(out).toContain(">Try again<");
    expect(out).not.toContain("Nothing to free");
  });
});
