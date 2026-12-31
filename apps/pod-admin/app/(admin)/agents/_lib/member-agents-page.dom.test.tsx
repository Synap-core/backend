// @vitest-environment jsdom
/**
 * Where a member's agent row goes: the page is mounted and the row pressed.
 * The console's agent page is pod-admin only, so it must be the receiver's
 * (`/open/agent/<id>`), never `/agents/<id>`.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ pushed: [] as string[] }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents",
  useRouter: () => ({ replace() {}, push: (to: string) => h.pushed.push(to) }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: (props: Record<string, unknown>) => <a {...props} />,
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    agentUsers: {
      list: {
        useQuery: () => ({
          data: [
            {
              id: "a1",
              name: "My worker",
              createdByUserId: "me",
              lastSeenAt: null,
              host: null,
              activeKeys: 1,
              pendingKeys: 0,
              revokedKeys: 0,
              origin: "cli",
              hostComputer: null,
            },
          ],
          isError: false,
          error: null,
          refetch: () => {},
        }),
      },
    },
  },
}));

import { MemberAgentsPage } from "./member-agents-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  h.pushed.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("a member's agent row", () => {
  it("opens the agent's receiver page", async () => {
    await act(async () => root.render(<MemberAgentsPage />));
    const row = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("My worker")
    );
    expect(row).toBeDefined();
    await act(async () => row!.click());
    expect(h.pushed).toEqual(["/open/agent/a1"]);
  });
});
