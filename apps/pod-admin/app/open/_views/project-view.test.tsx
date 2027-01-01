/**
 * `/open/project/<id>` (lane G2, decision 544dfb81): a project's ONE link
 * opens its page in pod admin, on its Home (`ScopeHome`, the one resolution:
 * what the Home draws, or the invitation, is tested in
 * `_lib/scope-home/scope-home.test.tsx`), its map a tab away, its surfaces
 * beside the body. A project the reader cannot see is "not found" (no
 * Try again); a failed read is a failure with Try again, never "not found" and never
 * the Home's invitation.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const PROJECT = "33333333-3333-4333-8333-333333333333";
const SPACE = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  project: {} as { isLoading?: boolean; data?: unknown; error?: unknown },
  refetched: 0,
  homes: [] as unknown[],
  versions: [] as unknown[],
  surfaces: [] as unknown[],
  maps: [] as unknown[],
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    projects: {
      get: {
        useQuery: () => ({
          isLoading: false,
          error: null,
          data: undefined,
          refetch: () => {
            h.refetched += 1;
          },
          ...h.project,
        }),
      },
    },
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  usePathname: () => `/open/project/${PROJECT}`,
  useSearchParams: () => new URLSearchParams(),
}));
// The Home, the map and the rail are their own tested pieces: record what
// the page hands each of them.
vi.mock("../../_lib/scope-home/scope-home", () => ({
  ScopeHomeWithPicker: (props: unknown) => {
    h.homes.push(props);
    return <div data-home="" />;
  },
}));
vi.mock("../../_lib/object/surfaces-section", () => ({
  SurfacesSection: (props: unknown) => {
    h.surfaces.push(props);
    return <div data-surfaces="" />;
  },
}));
// Its two versions are the shared rule's (`object-versions.dom.test.tsx`): what
// the page hands it, its normal version drawn.
vi.mock("../../_lib/object/views/object-versions", () => ({
  ObjectVersions: ({ children, ...props }: { children: ReactNode }) => {
    h.versions.push(props);
    return children;
  },
}));
vi.mock("../../_lib/space-map/space-map", () => ({
  SpaceMap: (props: unknown) => {
    h.maps.push(props);
    return <div data-map="" />;
  },
}));

import { ProjectView } from "./project-view";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { en as MAP_EN } from "../../_lib/space-map/copy";

const draw = () =>
  renderToStaticMarkup(<ProjectView id={PROJECT} layer={null} />);

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.project = {};
  h.refetched = 0;
  h.homes = [];
  h.versions = [];
  h.surfaces = [];
  h.maps = [];
});

describe("/open/project/<id>", () => {
  it("opens on the project's Home, anchored to it, without the pod-admin view pick", () => {
    h.project = {
      data: {
        project: {
          id: PROJECT,
          name: "Launch",
          description: "Ship the spring launch",
          workspaceId: SPACE,
        },
      },
    };
    const out = draw();
    expect(out).toContain("Launch");
    expect(out).toContain("data-home");
    expect(h.homes).toEqual([
      {
        scope: {
          of: "project",
          id: PROJECT,
          name: "Launch",
          workspaceId: SPACE,
        },
        canPickView: false,
      },
    ]);
    // A Home chosen for it takes the whole view: the shared rule's.
    expect(h.versions).toMatchObject([
      {
        kind: "project",
        id: PROJECT,
        title: "Launch",
        subject: { kind: "home", of: "project", id: PROJECT },
        workspaceId: SPACE,
      },
    ]);
    // Its surfaces read beside the body, each a door.
    expect(h.surfaces).toEqual([{ anchor: { kind: "project", id: PROJECT } }]);
    // The map is the next tab, not drawn on the Home.
    expect(out).toContain(MAP_EN["map.tab"]);
    expect(h.maps).toEqual([]);
    // Its goals map is a tab too (the work map), under the vocabulary's noun.
    expect(out).toContain(resolveObjectNounPlural("track", "en"));
  });

  it("a map link (?layer=) opens on the Map tab, focused, not on the Home", () => {
    h.project = {
      data: {
        project: { id: PROJECT, name: "Launch", workspaceId: SPACE },
      },
    };
    renderToStaticMarkup(<ProjectView id={PROJECT} layer="data" />);
    expect(h.maps).toHaveLength(1);
    expect(h.maps[0]).toMatchObject({
      anchor: { kind: "project", id: PROJECT },
      layer: "data",
    });
    expect(h.homes).toEqual([]);
  });

  it("a project the reader cannot see is not found, with no Try again", () => {
    h.project = { error: { data: { code: "NOT_FOUND" } } };
    const out = draw();
    expect(out).toContain(MAP_EN["project.notFound"]);
    expect(out).not.toContain(MAP_EN["project.loadFailed"]);
    expect(out).not.toMatch(/>Try again</);
    expect(h.homes).toEqual([]);
  });

  it("a failed read is a failure with Try again: never not found, never the Home", () => {
    h.project = {
      error: { data: { code: "INTERNAL_SERVER_ERROR" }, message: "down" },
    };
    const out = draw();
    expect(out).toContain(MAP_EN["project.loadFailed"]);
    expect(out).not.toContain(MAP_EN["project.notFound"]);
    expect(out).toMatch(/Try again/);
    expect(h.homes).toEqual([]);
  });
});
