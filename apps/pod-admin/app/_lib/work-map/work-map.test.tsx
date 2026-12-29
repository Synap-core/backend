/**
 * The work map in pod admin (a project's goals, one goal's sessions): the
 * `work-map` cell of the renderer bundle, placed by the page; pod admin
 * never draws the map itself (decision c91d26dc).
 *
 * Rows, each ruling out a wrong outcome:
 *  - the bundle runs the cell: `cell:<bundle>:work-map` is read and run
 *    (rules out "pod admin draws the map");
 *  - the frame starts on the project, and a goal rides as `filters.trackId`
 *    (rules out "a goal's map reads the whole project" and "a goal as the
 *    anchor", which the frame door does not take);
 *  - no bundle, or an older bundle without the cell: the page's fallback
 *    when it has one (the goal page's list), else the plan note; no Try again,
 *    no frame (rules out "a blank" and "an error tone for an older bundle");
 *  - a failed renderer read: the failure with Try again, the fallback under it,
 *    never the plan note (rules out "a failed read reads as no plan").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  cellAsked: [] as unknown[],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/projects/p/goals",
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    widgetDefinitions: {
      get: {
        useQuery: (input: unknown) => {
          h.cellAsked.push(input);
          return {
            isLoading: true,
            error: null,
            data: undefined,
            refetch: () => {},
          };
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

import { en as needsPlan } from "../bundle-cell/copy";
import { bundleCellPlacement } from "../bundle-cell/placement";
import { en, fr } from "./copy";
import {
  WORK_MAP_CELL,
  WorkMapView,
  workMapIdentity,
  type WorkMapScope,
} from "./work-map";

const PROJECT = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
const GOAL = "8ee85334-618c-4b5f-b918-7478337ee227";
const KEY = `cell:synap-renderers:${WORK_MAP_CELL}`;
const BUNDLE = {
  slug: "synap-renderers",
  version: "1.0.0",
  setSha256: "abc",
  reactVersion: "19",
};
const status = (installed: unknown[], bundle: unknown = BUNDLE) => ({
  isLoading: false,
  error: null,
  data: { bundle, defaults: {}, installed },
});
const FAILED = {
  isLoading: false,
  error: { data: { code: "INTERNAL_SERVER_ERROR" } },
  data: undefined,
};
const OLD_BUNDLES = [
  status([], null),
  status([{ key: "cell:synap-renderers:space-map", runtime: "frame" }]),
];
const SCOPE: WorkMapScope = {
  projectId: PROJECT,
  workspaceId: null,
  name: "Launch",
};
const draw = (
  s: Parameters<typeof bundleCellPlacement>[0],
  opts: { goal?: boolean; fallback?: boolean } = {}
) =>
  renderToStaticMarkup(
    <WorkMapView
      scope={opts.goal ? { ...SCOPE, goalId: GOAL } : SCOPE}
      placement={bundleCellPlacement(s, WORK_MAP_CELL)}
      onRetry={() => {}}
      fallback={opts.fallback ? <p>THE LIST</p> : undefined}
    />
  );

beforeEach(() => {
  h.cellAsked.length = 0;
});

describe("the work map is the bundle's cell", () => {
  it("with the cell: reads that cell's code and runs it, never the fallback", () => {
    const out = draw(status([{ key: KEY, runtime: "frame" }]), {
      fallback: true,
    });
    expect(h.cellAsked).toEqual([{ typeKey: KEY }]);
    expect(out).toContain('data-testid="work-map-frame"');
    expect(out).not.toContain("THE LIST");
    expect(out).not.toContain(needsPlan["plan.title"]);
  });

  it("starts on the project; a goal rides as the trackId filter, never as the anchor", () => {
    expect(workMapIdentity({ projectId: PROJECT })).toEqual({
      anchor: { kind: "project", id: PROJECT },
      filters: {},
    });
    expect(workMapIdentity({ projectId: PROJECT, goalId: GOAL })).toEqual({
      anchor: { kind: "project", id: PROJECT },
      filters: { trackId: GOAL },
    });
  });

  it("no bundle, or an older bundle without the cell: the plan note, no Try again, no frame", () => {
    for (const s of OLD_BUNDLES) {
      const out = draw(s);
      expect(out).toContain(needsPlan["plan.title"]);
      expect(out).toContain(en["goals.plan.body"]);
      expect(out).not.toContain("Try again");
      expect(out).not.toContain('data-testid="work-map-frame"');
      expect(h.cellAsked).toEqual([]);
    }
  });

  it("an older bundle on a page with a fallback: the page as it was, and no plan note", () => {
    for (const s of OLD_BUNDLES) {
      const out = draw(s, { goal: true, fallback: true });
      expect(out).toContain("THE LIST");
      expect(out).not.toContain(needsPlan["plan.title"]);
      expect(h.cellAsked).toEqual([]);
    }
  });

  it("a failed renderer read: the failure with Try again and the fallback under it, never the plan note", () => {
    const bare = draw(FAILED);
    expect(bare).toContain("Try again");
    expect(bare).not.toContain(needsPlan["plan.title"]);
    const withList = draw(FAILED, { goal: true, fallback: true });
    expect(withList).toContain("Try again");
    expect(withList).toContain("THE LIST");
  });

  it("French has every message, and none points at the desktop app", () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
    for (const text of [...Object.values(en), ...Object.values(fr)]) {
      expect(text).not.toMatch(/open in app|in the app|dans l’app/i);
    }
  });
});
