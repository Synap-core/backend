// @vitest-environment jsdom
/**
 * `/sources/service/<key>` shows its connections ONCE, as the shared
 * connection row (a card per connection, then "Add another"); there is no
 * second per-connection list under it.
 *
 * Stood in: tRPC (`connectors.sources`), the address, the role, `next/link`
 * and the language (English). Not covered: the look.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({ data: { current: null as unknown } }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/sources/service/spotify",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: (p: { children: unknown; href: string; [k: string]: unknown }) => (
    <a href={p.href} data-connection-row={p["data-connection-row"] as never}>
      {p.children as never}
    </a>
  ),
}));
vi.mock("../../components/side-nav-role", () => ({
  useConsoleRole: () => "member",
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    connectors: {
      sources: {
        useQuery: () => ({
          data: h.data.current,
          isLoading: false,
          isError: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
    },
  },
}));

import { ServicePage } from "./service-page";

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

const conn = (id: string, account: string) => ({
  id,
  store: "connection",
  provider: "spotify",
  kind: "account",
  name: "Spotify",
  account,
  binding: null,
  workspaceId: null,
  ownerUserId: "u1",
  intakes: [],
  state: "live",
  href: `/sources/${id}`,
});

describe("ServicePage", () => {
  it("lists each connection once, in the connection row, with no second list", async () => {
    h.data.current = {
      sources: [],
      unavailable: [],
      services: [
        {
          key: "spotify",
          kind: "service",
          provider: "spotify",
          name: "Spotify",
          state: "live",
          connections: [conn("a1", "me@x.test"), conn("a2", "work@x.test")],
        },
      ],
    };
    await act(async () => {
      root = createRoot(host);
      root.render(<ServicePage serviceKey="spotify" />);
    });
    expect(host.querySelector("[data-connection-row-section]")).toBeTruthy();
    expect(host.querySelectorAll('a[href="/sources/a1"]')).toHaveLength(1);
    expect(host.querySelectorAll('a[href="/sources/a2"]')).toHaveLength(1);
    expect(host.querySelector("[data-connection-row]")).toBeNull();
  });
});
