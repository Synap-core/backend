import { describe, expect, it } from "vitest";
import { openRedirect, parseOpenParams } from "../../../open/open-params";
import {
  isOwnPage,
  opensNormal,
  versionHref,
  type Landing,
} from "./versions-address";

const ID = "11111111-1111-4111-8111-111111111111";

describe("which version an address opens", () => {
  const at = (query: string, ...rest: [string?, Landing?]) =>
    opensNormal(new URLSearchParams(query), ...rest);

  it("the page: a bare address, one with something beside it, a run's kind", () => {
    expect(at("")).toBe(false);
    expect(at("beside=track%3A1&flowType=automation", "#")).toBe(false);
    // The object it is opened for points nowhere inside it.
    expect(at(`subject=entity%3A${ID}`)).toBe(false);
  });
  it("the normal version: asked for, or pointed into", () => {
    for (const name of ["tab", "change", "layer", "anything-new"])
      expect(at(`beside=x&${name}=1`), name).toBe(true);
    expect(at("version=normal")).toBe(true);
    expect(at("", "#runs")).toBe(true);
  });
  it("a Home's old tab names the page, and so does the page's own address", () => {
    expect(at("tab=home")).toBe(false);
    expect(at("tab=home&layer=data")).toBe(true);
    expect(at("version=page&tab=runs")).toBe(false);
  });
  it("an object that lands on its normal version reaches its page by an address that says so", () => {
    expect(at("", "", "normal")).toBe(true);
    expect(at("tab=home", "", "normal")).toBe(false);
    const page = versionHref("/open/track/1", null, "page", "normal");
    expect(page).toBe("/open/track/1?version=page");
    expect(at(new URL(page, "http://x").search, "", "normal")).toBe(false);
  });
  it("each version's address opens that version, and drops what pointed inside", () => {
    const from = new URLSearchParams("tab=runs&flowType=automation");
    expect(versionHref("/open/run/1", from, "page")).toBe(
      "/open/run/1?flowType=automation"
    );
    const normal = versionHref("/open/run/1", from, "normal");
    expect(at(new URL(normal, "http://x").search)).toBe(true);
  });
  it("an object's own page is named by its bare address, wherever it opens", () => {
    for (const page of [
      `/open/playbook/${ID}`,
      `/open/${ID}`,
      `/processes/${ID}`,
      `/projects/p1/goals/${ID}`,
      `https://pod.example/open/run/${ID.toUpperCase()}?flowType=automation`,
    ])
      expect(isOwnPage(page, ID), page).toBe(true);
    for (const other of [
      `/open/playbook/${ID}?tab=runs`,
      `/open/playbook/${ID}?surface=s1`,
      `/open/playbook/${ID}?subject=track:${ID}`,
      `/processes/${ID}?version=normal`,
      `/processes/${ID}#runs`,
      `/projects/${ID}/goals/g1`,
      // A space as one project sees it is another page than the space's.
      `/projects/p1/spaces/${ID}`,
      "/open/playbook/other",
    ])
      expect(isOwnPage(other, ID), other).toBe(false);
  });
  it("survives the way of a pod admin's link to the console page", () => {
    const link = parseOpenParams("playbook", ID);
    expect(openRedirect(link, true, null, { normal: true })).toBe(
      `/processes/${ID}?version=normal`
    );
    expect(openRedirect(link, true, null, { normal: false })).toBe(
      `/processes/${ID}`
    );
    // The object it is opened for goes along; a malformed one does not.
    const about = (subject: string) =>
      openRedirect(link, true, null, { subject });
    expect(about(`track:${ID}`)).toBe(`/processes/${ID}?subject=track%3A${ID}`);
    for (const bad of [`run:${ID}`, "track:1", `track:${ID}:x`, ID])
      expect(about(bad), bad).toBe(`/processes/${ID}`);
    const project = parseOpenParams("project", ID);
    expect(openRedirect(project, true, null, { normal: true })).toBe(
      `/projects/${ID}?version=normal`
    );
    expect(
      openRedirect(project, true, null, { normal: true, tab: "map" })
    ).toBe(`/projects/${ID}?tab=map`);
  });
});
