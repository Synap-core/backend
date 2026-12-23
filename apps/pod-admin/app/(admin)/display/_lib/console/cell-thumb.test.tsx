/**
 * A Display gallery runs at most `MAX_FRAMED_TILES` module frames at once
 * (code review U1: each frame carries about 3 MB of renderer bundle, and
 * Cells drew 24 per page, Looks every kind), and a preview tells its states
 * apart (U3): a failed read is never "Synap default".
 *
 * Drawn on the server (no IntersectionObserver): every tile counts as on
 * screen, so the gallery's cap is the only limit, which is what is proven.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { Box } from "lucide-react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  get: {
    data: { source: "module" } as unknown,
    isLoading: false,
    isError: false,
  },
}));

vi.mock("../../../../../lib/trpc", () => ({
  trpc: {
    widgetDefinitions: { get: { useQuery: () => h.get } },
  },
}));
// A frame is the bundle: here a marker, counted.
vi.mock("../../../../open/_views/cell-view", () => ({
  CellRun: ({ typeKey }: { typeKey: string }) => <i data-cell-run={typeKey} />,
}));
vi.mock("../../../../_lib/object/content/markdown-model", () => ({
  moduleCellSource: (data: unknown) =>
    (data as { source?: string } | null)?.source === "module" ? "src" : null,
}));

import { en } from "../copy";
import {
  CellThumb,
  MAX_FRAMED_TILES,
  ThumbFrames,
  framedTiles,
} from "./cell-thumb";

beforeEach(() => {
  h.get = { data: { source: "module" }, isLoading: false, isError: false };
});

const ids = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
const runs = (out: string) => out.match(/data-cell-run=/g)?.length ?? 0;

function gallery(n: number): string {
  const order = ids(n);
  return renderToStaticMarkup(
    <ThumbFrames order={order}>
      {order.map((id) => (
        <CellThumb
          key={id}
          id={id}
          cellKey={`cell:${id}`}
          Icon={Box}
          title={id}
        />
      ))}
    </ThumbFrames>
  );
}

describe("a gallery's frame budget", () => {
  it("runs at most MAX_FRAMED_TILES frames, however many tiles", () => {
    expect(MAX_FRAMED_TILES).toBeGreaterThan(0);
    expect(MAX_FRAMED_TILES).toBeLessThan(24);
    const out = gallery(24);
    expect(runs(out)).toBe(MAX_FRAMED_TILES);
    // The first tiles in the gallery's order run; the others show their mark.
    expect(out).toContain('data-cell-run="cell:t0"');
    expect(out).not.toContain(`data-cell-run="cell:t${MAX_FRAMED_TILES}"`);
  });

  it("runs every frame of a small gallery", () => {
    expect(runs(gallery(2))).toBe(2);
  });

  it("frames the first tiles ON SCREEN, in order, capped", () => {
    const near = new Set(["t1", "t3", "t4", "t9"]);
    expect([...framedTiles(ids(10), near, 2)]).toEqual(["t1", "t3"]);
    expect([...framedTiles(ids(10), new Set(), 2)]).toEqual([]);
  });

  it("a tile outside a gallery never runs a frame", () => {
    const out = renderToStaticMarkup(
      <CellThumb id="x" cellKey="cell:x" Icon={Box} title="x" />
    );
    expect(runs(out)).toBe(0);
  });
});

describe("a preview's states", () => {
  const one = (cellKey: string | null = "cell:x") =>
    renderToStaticMarkup(
      <ThumbFrames order={["x"]}>
        <CellThumb id="x" cellKey={cellKey} Icon={Box} title="x" />
      </ThumbFrames>
    );

  it("a failed read says so and keeps its tile", () => {
    h.get = { data: undefined, isLoading: false, isError: true };
    const out = one();
    expect(out).toContain(en["preview.failed"]);
    expect(out).toContain("aspect-[3/2]");
    expect(runs(out)).toBe(0);
  });

  it("a read in flight pulses, with no word", () => {
    h.get = { data: undefined, isLoading: true, isError: false };
    const out = one();
    expect(out).toContain("shimmer-pulse");
  });

  it("a cell with no small preview draws NO tile: the card goes compact", () => {
    h.get = { data: { source: "html" }, isLoading: false, isError: false };
    const out = one();
    expect(out).toBe("");
    expect(runs(out)).toBe(0);
  });

  it("a cell made for a subject draws no tile and never runs bare", () => {
    h.get = {
      data: { source: "module", contentKind: "collection" },
      isLoading: false,
      isError: false,
    };
    const out = one();
    expect(out).toBe("");
    // Non-vacuity: the same module cell with no subject does run, in a tile.
    h.get = {
      data: { source: "module", contentKind: "widget" },
      isLoading: false,
      isError: false,
    };
    const drawn = one();
    expect(runs(drawn)).toBe(1);
    expect(drawn).toContain("aspect-[3/2]");
  });

  it("no cell to draw: no tile at all, no phrase", () => {
    expect(one(null)).toBe("");
  });

  it("a tile that waits for a frame (outside the budget) draws the mark, filling the tile", () => {
    const out = renderToStaticMarkup(
      <CellThumb id="x" cellKey="cell:x" Icon={Box} title="x" />
    );
    expect(out).toContain('data-gallery-tile="thumb"');
    expect(out).toContain("<svg");
    // Filled by its own absolute box, never a percentage of the ratio box.
    expect(out).toContain("absolute inset-0");
    expect(out).not.toContain("h-full w-full rounded-xl bg-foreground/[0.05]");
  });
});
