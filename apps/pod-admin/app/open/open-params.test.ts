import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  openDocumentTitle,
  openRedirect,
  parseOpenParams,
  surfaceAnchorOf,
  parseOpenSurfaceParam,
} from "./open-params";

const UUID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

describe("parseOpenParams", () => {
  it("hosts entity and view when the id is a UUID", () => {
    expect(parseOpenParams("entity", UUID)).toEqual({
      status: "host",
      type: "entity",
      id: UUID,
    });
    expect(parseOpenParams("VIEW", UUID)).toEqual({
      status: "host",
      type: "view",
      id: UUID,
    });
  });

  it("rejects a non-UUID host id without fetching", () => {
    expect(parseOpenParams("entity", "not-a-uuid")).toEqual({
      status: "invalid-id",
      type: "entity",
      id: "not-a-uuid",
    });
  });

  it("hosts a project: its page opens on its Home (lane G2)", () => {
    expect(parseOpenParams("project", UUID)).toEqual({
      status: "host",
      type: "project",
      id: UUID,
    });
    expect(parseOpenParams("project", "not-a-uuid").status).toBe("invalid-id");
  });

  it("marks known bounce kinds (safe id) for the app deep link", () => {
    expect(parseOpenParams("workspace", UUID)).toEqual({
      status: "bounce",
      type: "workspace",
      id: UUID,
    });
    expect(parseOpenParams("proposal", UUID)).toEqual({
      status: "bounce",
      type: "proposal",
      id: UUID,
    });
  });

  it("rejects an unsafe bounce id", () => {
    expect(parseOpenParams("cell", "bad id")).toEqual({
      status: "invalid-id",
      type: "cell",
      id: "bad id",
    });
  });

  it("hosts a cell by its type key, colon and all, encoded or not", () => {
    // A document's cell chip links `/open/cell/<key>` (`objectPage`): a
    // `generated:` key that failed here made every such chip a dead link.
    // A cell is a HOST type keyed by its key, never a uuid: its page runs it.
    const host = {
      status: "host",
      type: "cell",
      id: "generated:weekly-pulse",
    };
    expect(parseOpenParams("cell", "generated:weekly-pulse")).toEqual(host);
    expect(parseOpenParams("cell", "generated%3Aweekly-pulse")).toEqual(host);
    expect(parseOpenParams("cell", "cell:synap-renderers:board")).toEqual({
      ...host,
      id: "cell:synap-renderers:board",
    });
    expect(parseOpenParams("cell", "generated:<x>").status).toBe("invalid-id");
    expect(parseOpenParams("cell", "generated:a/b").status).toBe("invalid-id");
  });

  it("returns not-found for an unknown type", () => {
    expect(parseOpenParams("widget", UUID)).toEqual({
      status: "not-found",
      type: "widget",
      id: UUID,
    });
  });

  it("hosts automation and session, still uuid-gated", () => {
    expect(parseOpenParams("automation", UUID).status).toBe("host");
    expect(parseOpenParams("Session", UUID)).toEqual({
      status: "host",
      type: "session",
      id: UUID,
    });
    expect(parseOpenParams("session", "not-a-uuid").status).toBe("invalid-id");
  });
});

describe("open helpers", () => {
  it("titles pages with the registry noun, not Pod Admin", () => {
    expect(openDocumentTitle(parseOpenParams("entity", UUID))).toBe("Entity");
    expect(openDocumentTitle(parseOpenParams("view", UUID))).toBe("View");
    expect(openDocumentTitle(parseOpenParams("automation", UUID))).toBe(
      "Automation"
    );
    expect(openDocumentTitle(parseOpenParams("nope", UUID))).toBe("Not found");
  });
});

describe("openRedirect", () => {
  it("sends a pod admin from a space link to the space's console page", () => {
    expect(openRedirect(parseOpenParams("workspace", UUID), true)).toBe(
      `/workspaces/${UUID}`
    );
  });

  it("leaves a member on /open, where the space's map is drawn (the space page is pod-admin only)", () => {
    expect(openRedirect(parseOpenParams("workspace", UUID), false)).toBeNull();
  });

  it("sends a proposal link to its review page whoever asks", () => {
    expect(openRedirect(parseOpenParams("proposal", UUID), false)).toBe(
      `/proposal/${UUID}`
    );
  });

  it("sends a pod admin from an agent link to the agent's console page", () => {
    expect(openRedirect(parseOpenParams("agent", UUID), true)).toBe(
      `/agents/${UUID}`
    );
  });

  it("leaves a member on the agent's receiver page (the console page is pod-admin only)", () => {
    expect(openRedirect(parseOpenParams("agent", UUID), false)).toBeNull();
    // A malformed agent id is drawn as such, never redirected.
    expect(
      openRedirect(parseOpenParams("agent", "not-a-uuid"), true)
    ).toBeNull();
  });

  it("sends a pod admin from a project link to the project's console page", () => {
    expect(openRedirect(parseOpenParams("project", UUID), true)).toBe(
      `/projects/${UUID}`
    );
  });

  it("leaves a member on /open, where the project's Home is drawn (the project page is pod-admin only)", () => {
    expect(openRedirect(parseOpenParams("project", UUID), false)).toBeNull();
  });

  it("a pod admin's project link keeps its surface: /open draws it, no redirect", () => {
    const SURFACE = "11111111-2222-4333-8444-555555555555";
    expect(
      openRedirect(parseOpenParams("project", UUID), true, null, {
        surface: SURFACE,
      })
    ).toBeNull();
  });

  it("a pod admin's project link keeps its tab (home or map), and only those", () => {
    expect(
      openRedirect(parseOpenParams("project", UUID), true, "data", {
        tab: "map",
      })
    ).toBe(`/projects/${UUID}?layer=data&tab=map`);
    expect(
      openRedirect(parseOpenParams("project", UUID), true, null, {
        tab: "<x>",
      })
    ).toBe(`/projects/${UUID}`);
  });

  it("a space's link that names a surface stays on /open, as a project's does", () => {
    expect(
      openRedirect(parseOpenParams("workspace", UUID), true, null, {
        surface: UUID,
      })
    ).toBeNull();
  });

  it("keeps the link's map focus (?layer=) on a space's and a project's page", () => {
    expect(
      openRedirect(parseOpenParams("workspace", UUID), true, "machinery")
    ).toBe(`/workspaces/${UUID}?layer=machinery`);
    expect(openRedirect(parseOpenParams("project", UUID), true, "data")).toBe(
      `/projects/${UUID}?layer=data`
    );
  });

  it("sends a pod admin's automation and playbook link to its console page", () => {
    expect(openRedirect(parseOpenParams("automation", UUID), true)).toBe(
      `/automations/${UUID}`
    );
    expect(openRedirect(parseOpenParams("playbook", UUID), true)).toBe(
      `/processes/${UUID}`
    );
  });

  it("keeps a member, a ?surface= link and a bad id on /open for automation and playbook", () => {
    for (const type of ["automation", "playbook"]) {
      expect(openRedirect(parseOpenParams(type, UUID), false)).toBeNull();
      expect(
        openRedirect(parseOpenParams(type, UUID), true, null, { surface: UUID })
      ).toBeNull();
      expect(openRedirect(parseOpenParams(type, "builtin:x"), true)).toBeNull();
    }
  });

  it("draws every other kind", () => {
    for (const type of ["entity", "cell", "widget", "session"]) {
      expect(openRedirect(parseOpenParams(type, UUID), true)).toBeNull();
    }
  });
});

describe("a member's space link draws its page on /open (decision 0aff1d8a)", () => {
  const source = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

  it("the bounce case tries the map before the card", () => {
    const surface = source("./[type]/[id]/OpenSurface.tsx");
    const bounce = surface.slice(surface.indexOf('case "bounce":'));
    expect(bounce.indexOf("if (opensOnMap(parsed))")).toBeGreaterThan(-1);
    expect(bounce.indexOf("<MapView")).toBeGreaterThan(-1);
    expect(bounce.indexOf("<MapView")).toBeLessThan(
      bounce.indexOf("<BounceView")
    );
  });

  it("the link's ?layer= reaches the map", () => {
    expect(source("./[type]/[id]/page.tsx")).toContain("layer={focus}");
    expect(source("./[type]/[id]/OpenSurface.tsx")).toMatch(
      /<MapView[^>]*layer=\{layer\}/
    );
    expect(source("./_views/map-view.tsx")).toContain("layer={layer}");
  });

  it("the map view draws the space map from mapOpenTarget, else the card", () => {
    const view = source("./_views/map-view.tsx");
    expect(view).toContain("mapOpenTarget(type, id, resolved.data)");
    expect(view).toMatch(/<SpaceMap\s+anchor=\{target\.anchor\}/);
    expect(view).toContain("workspaceId={target.workspaceId}");
    expect(view).toContain("<BounceView");
  });
});

describe("parseOpenSurfaceParam (?surface=, Surfaces P3)", () => {
  // The shape the pod's `openLink(id, {kind, surface})` and hub-rest-client's
  // `openUrl(pod, id, {kind, surface})` build (their parity is pinned by
  // the api package's `deep-links.surface.test.ts`).
  const SURFACE = "11111111-2222-4333-8444-555555555555";
  const link = `https://pod.example.com/open/entity/${UUID}?surface=${encodeURIComponent(SURFACE)}`;

  it("round-trips the link: the object is hosted, the surface is its id", () => {
    const url = new URL(link);
    const [, , type, id] = url.pathname.split("/");
    expect(parseOpenParams(type!, id!)).toEqual({
      status: "host",
      type: "entity",
      id: UUID,
    });
    expect(parseOpenSurfaceParam(url.searchParams.get("surface"))).toBe(
      SURFACE
    );
  });

  it("drops anything that is not one uuid, never fetching it", () => {
    expect(parseOpenSurfaceParam(undefined)).toBeNull();
    expect(parseOpenSurfaceParam("")).toBeNull();
    expect(parseOpenSurfaceParam("view-1")).toBeNull();
    expect(parseOpenSurfaceParam([SURFACE, "x"])).toBe(SURFACE);
  });
});

describe("surfaceAnchorOf: a link that names a surface opens on it", () => {
  it("for a space, a project and a goal alike (the link setting a Home hands back)", () => {
    for (const kind of ["workspace", "project", "track"]) {
      expect(surfaceAnchorOf(parseOpenParams(kind, UUID))).toEqual({
        kind,
        id: UUID,
      });
    }
  });

  it("never for a kind that carries no surface, or a malformed id", () => {
    expect(surfaceAnchorOf(parseOpenParams("proposal", UUID))).toBeNull();
    expect(surfaceAnchorOf(parseOpenParams("view", UUID))).toBeNull();
    expect(surfaceAnchorOf(parseOpenParams("track", "nope"))).toBeNull();
  });
});
