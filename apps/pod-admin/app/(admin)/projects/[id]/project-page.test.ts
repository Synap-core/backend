/**
 * A project's console page (plan d6587451, wave 3): `/open/project/<id>`
 * lands a pod admin here (`openRedirect`), it is a pod-admin page like the
 * space page. It opens on the project's Home (wave eb60e1fd lane H: what is
 * bound, else the invitation to make one). Its Map tab left (decision
 * 573c6a88): an old map link lands on the project's Data or Engine.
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

  it("opens on its Home; an old map link goes to the project's section (decision 573c6a88)", () => {
    // The Home is mounted on the page's scope, with the picker as its door
    // (an undrawable Home's "Choose another Home"; lane H3).
    expect(page).toMatch(
      /<ScopeHome\s+scope=\{homeScope\}\s+onChooseHome=\{\(\) => setPicking\(true\)\}\s*\/>/
    );
    expect(page).not.toContain("<SpaceMap");
    expect(page).not.toContain('key: "map"');
    expect(page).toMatch(/mapLinkDestination\(\s*\{ kind: "project", id \}/);
    expect(page).toContain("router.replace(mapLink)");
  });
});
