import { describe, expect, it } from "vitest";
import { CLI_MIN_VERSION } from "@synap-core/types/agents";
import { cliMinimumVersion, cliOutdatedRefusal } from "./cli-minimum.js";

describe("cliMinimumVersion: the constant, raised only by the pod's env", () => {
  it("no override: the shipped minimum", () => {
    expect(cliMinimumVersion({})).toBe(CLI_MIN_VERSION);
  });
  it("a higher override raises it; a lower or invalid one is ignored", () => {
    expect(cliMinimumVersion({ SYNAP_MIN_CLI_VERSION: "99.0.0" })).toBe(
      "99.0.0"
    );
    expect(cliMinimumVersion({ SYNAP_MIN_CLI_VERSION: "0.1.0" })).toBe(
      CLI_MIN_VERSION
    );
    expect(cliMinimumVersion({ SYNAP_MIN_CLI_VERSION: "soon" })).toBe(
      CLI_MIN_VERSION
    );
  });
});

describe("cliOutdatedRefusal: the one check the poll and the run claim share", () => {
  const MIN = "1.13.1";

  it("a waker or worker below the minimum is refused, with both versions", () => {
    for (const runner of ["synap-waker", "synap-worker"])
      expect(cliOutdatedRefusal(`${runner}/1.13.0`, MIN)).toMatchObject({
        code: "cli_outdated",
        minimum: MIN,
        current: "1.13.0",
      });
    expect(cliOutdatedRefusal("synap-waker/1.13.1-next.1", MIN)).toMatchObject({
      current: "1.13.1-next.1",
    });
  });

  it("at or above the minimum: not refused", () => {
    expect(cliOutdatedRefusal("synap-waker/1.13.1", MIN)).toBeNull();
    expect(cliOutdatedRefusal("synap-worker/2.0.0", MIN)).toBeNull();
  });

  it("no header, a bare runner, another runner: not refused (the wire contract)", () => {
    for (const h of [undefined, null, "", "synap-waker", "other/0.0.1"])
      expect(cliOutdatedRefusal(h, MIN)).toBeNull();
  });

  it("a version it cannot read is not refused (the roster agrees: not outdated)", () => {
    for (const h of ["synap-waker/dev", "synap-worker/next"])
      expect(cliOutdatedRefusal(h, MIN)).toBeNull();
  });

  it("reads the pod's minimum by default", () => {
    expect(cliOutdatedRefusal(`synap-waker/${CLI_MIN_VERSION}`)).toBeNull();
  });
});
