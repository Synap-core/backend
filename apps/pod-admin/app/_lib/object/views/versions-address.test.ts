import { describe, expect, it } from "vitest";
import { openRedirect, parseOpenParams } from "../../../open/open-params";
import { opensNormal, versionHref } from "./versions-address";

const ID = "11111111-1111-4111-8111-111111111111";

describe("which version an address opens", () => {
  it("the page: a bare address, one with something beside it, a run's kind", () => {
    expect(opensNormal([])).toBe(false);
    expect(opensNormal(["beside", "besideTab", "flowType"], "#")).toBe(false);
  });
  it("the normal version: asked for, or pointed into", () => {
    for (const name of ["version", "tab", "change", "layer", "anything-new"])
      expect(opensNormal(["beside", name]), name).toBe(true);
    expect(opensNormal([], "#runs")).toBe(true);
  });
  it("each version's address opens that version, and drops what pointed inside", () => {
    const from = new URLSearchParams("tab=runs&flowType=automation");
    expect(versionHref("/open/run/1", from, "page")).toBe(
      "/open/run/1?flowType=automation"
    );
    const normal = versionHref("/open/run/1", from, "normal");
    expect(opensNormal(new URL(normal, "http://x").searchParams.keys())).toBe(
      true
    );
  });
  it("survives the way of a pod admin's link to the console page", () => {
    const link = parseOpenParams("playbook", ID);
    expect(openRedirect(link, true, null, { normal: true })).toBe(
      `/processes/${ID}?version=normal`
    );
    expect(openRedirect(link, true, null, { normal: false })).toBe(
      `/processes/${ID}`
    );
  });
});
