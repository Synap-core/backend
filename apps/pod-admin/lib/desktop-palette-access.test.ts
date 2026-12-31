/**
 * Who `/desktop/palette` opens for, asked of the proxy itself: any member and
 * any admin, each with their OWN role stamped (it shapes what the bar offers:
 * a page the proxy did not ask the role for would give an admin the member's
 * bar), and a signed-out reader is sent to sign in and back.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ answers: {} as Record<string, unknown> }));
vi.mock("./gate-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./gate-cache")>()),
  // The role, and the console shown for it, are answered only when asked, as
  // the real one does.
  gateAnswers: async (_headers: Headers, needsRole: boolean) => {
    const role = needsRole ? (h.answers.role as ConsoleRole | null) : null;
    return {
      ...h.answers,
      role,
      ...(role ? { shown: consoleShown(role, null) } : {}),
    };
  },
}));

import { proxy } from "../proxy";
import {
  CONSOLE_ROLE_HEADER,
  consoleShown,
  type ConsoleRole,
} from "./route-policy";

const PATH = "/desktop/palette";
const open = (path = PATH) =>
  proxy(new NextRequest(new URL(path, "https://admin.pod.test")));
const stamped = (res: Response) =>
  res.headers.get(`x-middleware-request-${CONSOLE_ROLE_HEADER}`);

describe("/desktop/palette", () => {
  beforeEach(() => {
    h.answers = {
      session: { state: "active", identity: { id: "p1", email: "a@pod.test" } },
      role: "member",
    };
  });

  it.each(["member", "admin"])(
    "opens for a %s, with that role",
    async (role) => {
      h.answers.role = role;
      const res = await open();
      expect(res.headers.get("location")).toBeNull();
      expect(res.status).toBe(200);
      expect(stamped(res)).toBe(role);
    }
  );

  it("sends a signed-out reader to sign in, and back to it", async () => {
    h.answers = { session: { state: "none" }, role: null };
    const to = new URL((await open()).headers.get("location")!);
    expect(to.pathname).toBe("/login");
    expect([...to.searchParams.values()]).toContain(PATH);
  });

  it("opens nothing under it to a member", async () => {
    const res = await open(`${PATH}/x`);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/forbidden");
  });
});
