// @vitest-environment jsdom
/**
 * How the agent pages name a person who set no name (`useAgentPeople`): a pod
 * admin reads their address, anyone else "Member"; the viewer reads "You".
 * Stubbed: the tRPC client. The role is the real provider's.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    users: { me: { useQuery: () => ({ data: { id: "me" } }) } },
    workspaces: {
      listPodMembers: {
        useQuery: () => ({
          data: [
            { id: "me", name: null, email: "me@example.test" },
            { id: "ann", name: null, email: "ann@example.test" },
            { id: "bea", name: "Bea", email: "bea@example.test" },
          ],
        }),
      },
    },
  },
}));

import { ConsoleRoleProvider } from "../../../(admin)/components/side-nav-role";
import { useAgentPeople } from "./agent-object";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function Names() {
  const { ownerName } = useAgentPeople();
  return createElement(
    "p",
    null,
    ["me", "ann", "bea"].map((id) => ownerName(id)).join(", ")
  );
}

let root: Root | null = null;
afterEach(() => act(() => root?.unmount()));

function read(role: "admin" | "member"): string | null {
  const host = document.createElement("div");
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(ConsoleRoleProvider, {
        role,
        children: createElement(Names),
      })
    )
  );
  return host.textContent;
}

describe("a person who set no name, on the agent pages", () => {
  it("reads Member to somebody who is no pod admin", () => {
    expect(read("member")).toBe("You, Member, Bea");
  });

  it("reads as their address to a pod admin", () => {
    expect(read("admin")).toBe("You, ann@example.test, Bea");
  });
});
