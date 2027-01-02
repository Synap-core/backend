/**
 * The proxy says when it does not know which console to show, so the shell
 * asks again. Driven through the real gate with only `fetch` stubbed. Rows,
 * each ruling out a wrong outcome: a missing answer passed off as a member, an
 * answered page asked again for nothing, the mark taken from a client.
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxy } from "../proxy";
import { CONSOLE_ROLE_HEADER, CONSOLE_UNSETTLED_HEADER } from "./route-policy";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const yes = () => json({});
const busy = () => json({}, 503);
const refused = () => json({}, 403);
const view = () =>
  json({
    result: {
      data: { json: { podRole: "owner", viewAs: "owner", view: "admin" } },
    },
  });

let sessions = 0;
/** Opens a page in a new session: the role and the mark the page is given. */
async function open(
  path: string,
  probe: () => Response,
  consoleView: () => Response
) {
  vi.stubGlobal("fetch", async (url: string) =>
    url.includes("whoami")
      ? json({ active: true, identity: { id: "u1", traits: {} } })
      : url.includes("consoleView")
        ? consoleView()
        : probe()
  );
  const res = await proxy(
    new NextRequest(new URL(path, "https://admin.pod.test"), {
      headers: {
        cookie: `ory_kratos_session=s${++sessions}`,
        [CONSOLE_UNSETTLED_HEADER]: "client",
      },
    })
  );
  const given = (name: string) =>
    res.headers.get(`x-middleware-request-${name}`);
  return [given(CONSOLE_ROLE_HEADER), given(CONSOLE_UNSETTLED_HEADER)];
}

afterEach(() => vi.unstubAllGlobals());

describe("the console's role, when the pod did not answer", () => {
  it.each([
    ["the role is missing", "/settings/security", busy, view, null, "1"],
    ["only the view is missing", "/home", yes, busy, "admin", "1"],
    ["both answered", "/home", yes, view, "admin", null],
    ["a member", "/home", refused, busy, "member", null],
  ] as const)("%s", async (_, path, probe, consoleView, role, mark) => {
    expect(await open(path, probe, consoleView)).toEqual([role, mark]);
  });
});
