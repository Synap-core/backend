import { describe, it, expect } from "vitest";
import {
  hostedOnSchema,
  mergeHostedOn,
  readHostedOn,
  type HostedOn,
} from "./hosted-on.js";

const LINK: HostedOn = {
  podId: "pod_team-1",
  projectId: "8f6c1c1e-5b0e-4a49-9a77-1f2b3c4d5e6f",
  name: "Sillage",
  status: "active",
  checkedAt: "2026-12-21T17:00:00.000Z",
};

describe("mergeHostedOn", () => {
  it("sets the link and keeps every other key", () => {
    expect(mergeHostedOn({ a: 1 }, LINK)).toEqual({ a: 1, hostedOn: LINK });
  });
  it("null removes only the link", () => {
    expect(mergeHostedOn({ a: 1, hostedOn: LINK }, null)).toEqual({ a: 1 });
  });
  it("survives a project whose metadata is not an object", () => {
    expect(mergeHostedOn(null, LINK)).toEqual({ hostedOn: LINK });
    expect(mergeHostedOn([1, 2], LINK)).toEqual({ hostedOn: LINK });
  });
});

describe("readHostedOn", () => {
  it("reads a well-formed link and ignores a malformed one", () => {
    expect(readHostedOn({ hostedOn: LINK })).toEqual(LINK);
    expect(readHostedOn({ hostedOn: { podId: "x" } })).toBeNull();
    expect(readHostedOn({})).toBeNull();
    expect(readHostedOn(undefined)).toBeNull();
  });
});

describe("a link to the whole pod", () => {
  const POD_LINK: HostedOn = {
    podId: "pod_team-1",
    name: "Sillage",
    checkedAt: "2026-12-21T17:00:00.000Z",
  };
  it("needs no project id and round-trips", () => {
    expect(hostedOnSchema.safeParse(POD_LINK).success).toBe(true);
    expect(readHostedOn(mergeHostedOn({}, POD_LINK))).toEqual(POD_LINK);
  });
  it("still refuses a project id that is not a uuid", () => {
    expect(
      hostedOnSchema.safeParse({ ...POD_LINK, projectId: "nope" }).success
    ).toBe(false);
  });
});

describe("hostedOnSchema", () => {
  it("never takes a URL for the pod id, and rejects stray keys", () => {
    expect(
      hostedOnSchema.safeParse({ ...LINK, podId: "https://team.example.com" })
        .success
    ).toBe(false);
    expect(hostedOnSchema.safeParse({ ...LINK, token: "x" }).success).toBe(
      false
    );
  });
});
