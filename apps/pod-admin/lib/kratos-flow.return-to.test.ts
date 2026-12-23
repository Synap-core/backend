/**
 * `loginFlowReturnTo`: where Kratos sends the browser after a Synap Cloud
 * round trip. A re-auth that came back to `/login?refresh=1` asked again,
 * forever (investigation R1, 17 Dec 2026). The mounted form is covered by
 * `app/login/login-return.dom.test.tsx`.
 */
import { describe, expect, it } from "vitest";
import { loginFlowReturnTo } from "./kratos-flow";

const ORIGIN = "https://admin.pod.example.com";

describe("loginFlowReturnTo", () => {
  it("a re-auth returns to the destination, absolute, on the console origin", () => {
    expect(
      loginFlowReturnTo({
        href: `${ORIGIN}/login?refresh=1&return=%2Fdevice%3Fcode%3DABCD-EFGH`,
        origin: ORIGIN,
        returnTo: "/device?code=ABCD-EFGH",
        refresh: true,
      })
    ).toBe(`${ORIGIN}/device?code=ABCD-EFGH`);
  });

  it("a re-auth to the root returns to the root, not to /login", () => {
    const back = loginFlowReturnTo({
      href: `${ORIGIN}/login?refresh=1`,
      origin: ORIGIN,
      returnTo: "/",
      refresh: true,
    });
    expect(back).toBe(`${ORIGIN}/`);
  });

  it("a first sign-in returns to the page itself (the server routes on)", () => {
    const href = `${ORIGIN}/login?return=%2Fsettings`;
    expect(
      loginFlowReturnTo({
        href,
        origin: ORIGIN,
        returnTo: "/settings",
        refresh: false,
      })
    ).toBe(href);
  });
});
