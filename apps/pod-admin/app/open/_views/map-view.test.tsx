/**
 * `/open/workspace/<id>` for a member (decision 0aff1d8a): the space's HOME,
 * its map one tab away; a `?layer=` link opens on the map. The Home's own
 * states (drawn, or the invitation) are tested in
 * `_lib/scope-home/scope-home.test.tsx`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const SPACE = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  homes: [] as unknown[],
  versions: [] as unknown[],
  maps: [] as unknown[],
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    diagnose: {
      resolveOpen: {
        useQuery: () => ({
          isLoading: false,
          error: null,
          refetch: () => {},
          data: {
            type: "workspace",
            id: "22222222-2222-4222-8222-222222222222",
            displayName: "Builder",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            updatedAt: null,
            openable: true,
          },
        }),
      },
    },
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  usePathname: () => "/open/workspace/22222222-2222-4222-8222-222222222222",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../_lib/scope-home/scope-home", () => ({
  ScopeHomeWithPicker: (props: unknown) => {
    h.homes.push(props);
    return <div data-home="" />;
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

import { MapView } from "./map-view";
import { en as MAP_EN } from "../../_lib/space-map/copy";

const draw = (layer: "data" | null) =>
  renderToStaticMarkup(
    <MapView
      type="workspace"
      id={SPACE}
      layer={layer}
      viewerIsPodAdmin={false}
    />
  );

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.homes = [];
  h.versions = [];
  h.maps = [];
});

describe("a member's space page", () => {
  it("opens on the space's Home, the map a tab away", () => {
    const out = draw(null);
    expect(out).toContain("Builder");
    expect(h.homes).toEqual([
      {
        scope: {
          of: "workspace",
          id: SPACE,
          name: "Builder",
          workspaceId: SPACE,
        },
        canPickView: false,
      },
    ]);
    expect(out).toContain(MAP_EN["map.tab"]);
    expect(h.maps).toEqual([]);
    expect(h.versions).toMatchObject([
      {
        kind: "workspace",
        id: SPACE,
        subject: { kind: "home", of: "workspace", id: SPACE },
      },
    ]);
  });

  it("a map link (?layer=) opens on the map, focused", () => {
    draw("data");
    expect(h.maps).toHaveLength(1);
    expect(h.maps[0]).toMatchObject({
      anchor: { kind: "workspace", id: SPACE },
      layer: "data",
    });
    expect(h.homes).toEqual([]);
  });
});
