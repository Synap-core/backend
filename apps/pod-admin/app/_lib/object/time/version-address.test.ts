/**
 * Which version a document's page shows, as its address: `?at=` reads one,
 * `?compare=` compares, `latest` is the working copy and never stays, and
 * every other parameter (the beside panel's) survives a move.
 */
import { describe, expect, it } from "vitest";
import {
  WORKING_COPY,
  isPastAddress,
  parseVersionAddress,
  versionHref,
} from "./version-address";

const params = (qs: string) => new URLSearchParams(qs);

describe("the version address", () => {
  it("reads nothing as the working copy, and outside Next (no params) too", () => {
    expect(parseVersionAddress(params(""))).toEqual(WORKING_COPY);
    expect(parseVersionAddress(null)).toEqual(WORKING_COPY);
    expect(isPastAddress(WORKING_COPY)).toBe(false);
  });

  it("reads a version, a compare, and `latest` as the working copy", () => {
    expect(parseVersionAddress(params("at=v-2"))).toEqual({
      at: "v-2",
      compare: null,
    });
    expect(parseVersionAddress(params("compare=v-1"))).toEqual({
      at: null,
      compare: "v-1",
    });
    expect(parseVersionAddress(params("at=latest&compare=v-1"))).toEqual({
      at: null,
      compare: "v-1",
    });
    expect(isPastAddress({ at: null, compare: "v-1" })).toBe(true);
  });

  it("a version compared with itself is that version, read", () => {
    expect(parseVersionAddress(params("at=v-2&compare=v-2"))).toEqual({
      at: "v-2",
      compare: null,
    });
  });

  it("refuses a ref longer than the pod's own limit", () => {
    expect(parseVersionAddress(params(`at=${"x".repeat(201)}`)).at).toBeNull();
  });

  it("moves keep the beside panel and leave no empty parameter behind", () => {
    const here = "https://pod.test/open/document/d1?beside=time%3Ad1&at=v-1";
    expect(versionHref(here, { at: "v-2", compare: "v-1" })).toBe(
      "/open/document/d1?beside=time%3Ad1&at=v-2&compare=v-1"
    );
    expect(versionHref(here, WORKING_COPY)).toBe(
      "/open/document/d1?beside=time%3Ad1"
    );
    expect(
      versionHref("https://pod.test/open/document/d1?at=v-1", WORKING_COPY)
    ).toBe("/open/document/d1");
  });
});
