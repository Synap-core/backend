/**
 * `continueSetupLine`: the rule behind the console's "Continue setup" line
 * (founder, 19 Dec 2026: "we don't forget the user when they move away").
 *
 * Rows, each ruling out a wrong outcome:
 *  - due at each step: the line names THAT step, its place in the same
 *    count the `/start` trail shows, and that step's own page (rules out
 *    "always /start, step 1");
 *  - done (`due` false), no next step, or a journey whose next is `done`:
 *    nothing (rules out a line that outlives setup);
 *  - `due` false while a step is still open (an existing pod with spaces,
 *    `isStartDue`): nothing (rules out "next step open" read as "due");
 *  - the journey's own pages and sign-in: nothing, but a deep page whose
 *    path merely contains "start" still gets it (rules out a substring
 *    match);
 *  - a member, or no role: nothing even when the read says due;
 *  - no answer (failed, or not asked in this page life): nothing.
 */
import { describe, expect, it } from "vitest";
import {
  STEPS_WITH_PAGE,
  continueSetupLine,
  startStepHref,
} from "./start-model";

const DEEP = "/settings/members";

describe("continueSetupLine", () => {
  it("names each open step, its place and its own page", () => {
    expect(STEPS_WITH_PAGE.length).toBe(6);
    expect(
      continueSetupLine({
        role: "admin",
        pathname: DEEP,
        read: { due: true, next: "start:intent" },
      })
    ).toEqual({ step: "start:intent", n: 1, of: 6, href: "/start" });
    expect(
      continueSetupLine({
        role: "admin",
        pathname: DEEP,
        read: { due: true, next: "start:tools" },
      })
    ).toEqual({ step: "start:tools", n: 2, of: 6, href: "/start/tools" });
    expect(
      continueSetupLine({
        role: "admin",
        pathname: "/home",
        read: { due: true, next: "start:access" },
      })
    ).toEqual({ step: "start:access", n: 6, of: 6, href: "/start/access" });
    expect(
      continueSetupLine({
        role: "admin",
        pathname: "/home",
        read: { due: true, next: "start:ai" },
      })
    ).toEqual({ step: "start:ai", n: 5, of: 6, href: "/start/ai" });
  });

  it("every step with a page gets a line that leads to that page (derived)", () => {
    for (const step of STEPS_WITH_PAGE) {
      const line = continueSetupLine({
        role: "admin",
        pathname: DEEP,
        read: { due: true, next: step },
      });
      expect(line?.href, step).toBe(startStepHref(step));
      expect(line?.n, step).toBe(STEPS_WITH_PAGE.indexOf(step) + 1);
    }
  });

  it("draws nothing once setup is done", () => {
    for (const read of [
      { due: false, next: null },
      { due: true, next: null },
      { due: true, next: "start:done" as const },
    ]) {
      expect(
        continueSetupLine({ role: "admin", pathname: DEEP, read }),
        JSON.stringify(read)
      ).toBeNull();
    }
  });

  it("an open step on a pod where setup is not due draws nothing", () => {
    expect(
      continueSetupLine({
        role: "admin",
        pathname: DEEP,
        read: { due: false, next: "start:intent" },
      })
    ).toBeNull();
  });

  it("never on the journey's own pages or sign-in, but on any other page", () => {
    for (const pathname of [
      "/start",
      "/start/access",
      "/start/tools",
      "/start/defaults",
      "/login",
      "/login/two-factor",
    ]) {
      expect(
        continueSetupLine({
          role: "admin",
          pathname,
          read: { due: true, next: "start:access" },
        }),
        pathname
      ).toBeNull();
    }
    for (const pathname of ["/home", "/startups", "/settings/start", DEEP]) {
      expect(
        continueSetupLine({
          role: "admin",
          pathname,
          read: { due: true, next: "start:access" },
        })?.step,
        pathname
      ).toBe("start:access");
    }
  });

  it("only a pod admin is asked to continue", () => {
    for (const role of ["member", null] as const) {
      expect(
        continueSetupLine({
          role,
          pathname: DEEP,
          read: { due: true, next: "start:intent" },
        }),
        String(role)
      ).toBeNull();
    }
  });

  it("no answer (failed, or not read in this page life) draws nothing", () => {
    expect(
      continueSetupLine({ role: "admin", pathname: DEEP, read: null })
    ).toBeNull();
  });
});
