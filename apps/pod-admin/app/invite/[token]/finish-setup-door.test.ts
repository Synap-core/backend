import { describe, expect, it } from "vitest";
import { finishSetupHref } from "./finish-setup-door";

describe("finishSetupHref: the Done screen's one primary door", () => {
  it("signed in: straight to the member's setup", () => {
    expect(finishSetupHref({ ownership: false, signedIn: true })).toBe(
      "/welcome"
    );
  });
  it("signed out: sign in, then the setup", () => {
    expect(finishSetupHref({ ownership: false, signedIn: false })).toBe(
      "/login?return=%2Fwelcome"
    );
  });
  it("an ownership invite has no member setup", () => {
    expect(finishSetupHref({ ownership: true, signedIn: true })).toBeNull();
    expect(finishSetupHref({ ownership: true, signedIn: false })).toBeNull();
  });
});
