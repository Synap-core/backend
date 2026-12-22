/**
 * `/login?flow=<id>` while the browser still holds a session: what the page
 * renders.
 *
 * Kratos sends the browser back to `/login?flow=<id>` (no `return`) when a
 * Synap Cloud round trip fails, often during a re-auth whose session is
 * still active. The page used to see that session and render
 * `CloudPasskeyStep` with the destination `/`: the error was never shown
 * and the person landed on the home page instead of where they were going
 * (founder, lab pod on v1.2.12, 19 Dec 2026).
 *
 * Rows, each ruling out a wrong rule:
 *  - a flow id with an active session renders the form, told to read the
 *    destination from the flow (rules out "active ⇒ send on");
 *  - an explicit `return` beside the flow id wins (rules out "the flow
 *    always overrides the address");
 *  - no flow id with an active session still sends on (rules out "always the
 *    form", which would ask a freshly signed-in person to sign in again).
 *
 * Stood in: the session check and the two client components (their own
 * tests mount them); the page's choice between them is what is read.
 */
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  state: "active" as "active" | "none",
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../../lib/kratos", () => ({
  checkSession: async () =>
    session.state === "active"
      ? {
          state: "active",
          identity: { id: "identity-1", email: "a@b.c", name: null },
        }
      : { state: "none" },
}));
vi.mock("./LoginForm", () => ({ LoginForm: () => null }));
vi.mock("./CloudPasskeyStep", () => ({ CloudPasskeyStep: () => null }));

import LoginPage from "./page";
import { LoginForm } from "./LoginForm";
import { CloudPasskeyStep } from "./CloudPasskeyStep";

async function render(sp: Record<string, string>) {
  return (await LoginPage({
    searchParams: Promise.resolve(sp),
  })) as ReactElement<Record<string, unknown>>;
}

beforeEach(() => {
  session.state = "active";
});

describe("/login?flow=<id>", () => {
  it("with an active session, shows the flow in the form and reads the destination from it", async () => {
    const page = await render({ flow: "flow-1" });
    expect(page.type).toBe(LoginForm);
    expect(page.props.initialFlowId).toBe("flow-1");
    expect(page.props.destinationFromFlow).toBe(true);
  });

  it("an explicit return beside the flow id wins", async () => {
    const page = await render({ flow: "flow-1", return: "/start/access" });
    expect(page.type).toBe(LoginForm);
    expect(page.props.returnTo).toBe("/start/access");
    expect(page.props.destinationFromFlow).toBe(false);
  });

  it("no flow id, active session: sent on as before", async () => {
    const page = await render({ return: "/start/access" });
    expect(page.type).toBe(CloudPasskeyStep);
    expect(page.props.returnTo).toBe("/start/access");
  });
});
