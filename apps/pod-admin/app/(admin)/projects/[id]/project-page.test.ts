/**
 * A project's console page (plan d6587451, wave 3): `/open/project/<id>`
 * lands a pod admin here (`openRedirect`), it is a pod-admin page like the
 * space page, and it opens on the project's map: the bundle's `space-map`
 * cell anchored to the project (so its reads take the project lens), with
 * the link's `?layer=` focus.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { routeAccess } from "../../../../lib/route-policy";
import { openRedirect, parseOpenParams } from "../../../open/open-params";

const UUID = "33333333-3333-4333-8333-333333333333";
const page = readFileSync(
  fileURLToPath(new URL("./page.tsx", import.meta.url)),
  "utf8"
);

describe("the project page", () => {
  it("is where a pod admin's project link lands, and only a pod admin opens it", () => {
    const to = openRedirect(parseOpenParams("project", UUID), true);
    expect(to).toBe(`/projects/${UUID}`);
    expect(routeAccess(to!)).toBe("admin");
  });

  it("opens on the project's map, focused by ?layer=", () => {
    expect(page).toMatch(
      /<SpaceMap\s+anchor=\{\{ kind: "project", id: project\.id \}\}/
    );
    expect(page).toContain('parseMapLayer(useSearchParams().get("layer"))');
    expect(page).toContain("layer={layer}");
  });
});
