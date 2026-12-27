import { describe, expect, it } from "vitest";
import {
  mirroredConnectionName,
  providerKeyOfMirroredName,
} from "./mirrored-connection-name.js";

describe("mirrored connection name", () => {
  it("reads back the provider config key it wrote", () => {
    const name = mirroredConnectionName("google", "conn-abcdef7b7e2d");
    expect(name).toBe("google · 7b7e2d");
    expect(providerKeyOfMirroredName(name)).toBe("google");
  });

  it("keeps a hyphenated key", () => {
    expect(providerKeyOfMirroredName("google-mail · 91624f")).toBe(
      "google-mail"
    );
  });

  it("names no key for any other name", () => {
    for (const name of [
      null,
      "",
      "My Gmail",
      " · 7b7e2d",
      "google · ",
      "google · a-much-longer-tail",
    ]) {
      expect(providerKeyOfMirroredName(name)).toBeNull();
    }
  });
});
