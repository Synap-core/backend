// @vitest-environment jsdom
/**
 * The account page takes its header moves from the server's `actions`
 * (`controlsOf`): a broken sign-in makes Reconnect the ONE filled button (to
 * the failure's connect door), a healthy account draws NO filled button, and
 * Disconnect / Bring in again sit behind ⋯. A broken account whose caller was
 * not offered Reconnect (not the owner) gets no Reconnect at all.
 *
 * Stood in: tRPC, the role, `next/link`, the language (English), and the ⋯
 * popover (replaced by a list of what it would hold, from the real
 * `menuItemsOf`). Not covered: the look, the opened popover, the body.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  ID: "7d6b3f0a-0000-4000-8000-000000000001",
  rows: { current: [] as unknown[] },
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/sources/x",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));
vi.mock("../../components/side-nav-role", () => ({
  useConsoleRole: () => "member",
}));
vi.mock("../../../_lib/object/use-reauth", () => ({
  useReauthOnUnauthorized: () => {},
}));
const empty = { data: undefined, isLoading: false, isError: false };
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ connectors: {} }),
    workspaces: { list: { useQuery: () => ({ ...empty, data: [] }) } },
    connectors: {
      syncStatus: {
        useQuery: () => ({
          ...empty,
          data: h.rows.current,
          refetch: vi.fn(),
        }),
      },
      allConnections: { useQuery: () => ({ ...empty, data: [] }) },
      intakeRules: {
        useQuery: () => ({ ...empty, data: { kinds: [] } }),
      },
      syncNow: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      rereadKind: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
      disconnect: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
      sourceFeed: {
        useInfiniteQuery: () => ({
          ...empty,
          data: undefined,
          isLoading: true,
          fetchNextPage: vi.fn(),
        }),
      },
    },
  },
}));
vi.mock("../../../_lib/connections/connection-menu", async (orig) => {
  const real =
    await orig<typeof import("../../../_lib/connections/connection-menu")>();
  const { CONNECTION_CATALOGS } =
    await import("../../../_lib/connections/connection-copy");
  return {
    ...real,
    ConnectionMenu: ({
      controls,
      handlers,
    }: {
      controls: ConnectionControls;
      handlers: ConnectionHandlers;
    }) => (
      <ul data-menu="">
        {menuItemsOf(controls, handlers).map((m) => (
          <li key={m.action}>{CONNECTION_CATALOGS.en[`action.${m.action}`]}</li>
        ))}
      </ul>
    ),
  };
});

import { SourcePage } from "./source-page";
import {
  menuItemsOf,
  type ConnectionAction,
  type ConnectionControls,
  type ConnectionHandlers,
} from "../../../_lib/connections/connection-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

const ROW = {
  provider: "gmail",
  sourceName: "Gmail",
  kind: "email",
  enabled: true,
  workspaceId: null,
  connectionId: h.ID,
  phase: "synced",
  keepSyncing: { enabled: true, available: true },
  failure: null,
};
const BROKEN = {
  ...ROW,
  phase: "failed",
  connectionState: "needs_reauth",
  failure: {
    remedy: "reconnect",
    next: { kind: "connect", hint: "Sign in again", url: "/connect/gmail" },
  },
};

function draw(row: unknown, actions: ConnectionAction[]) {
  h.rows.current = [row];
  act(() => {
    root = createRoot(host);
    root.render(
      <SourcePage
        connectionIds={[h.ID]}
        disconnectId="brk-1"
        noSync={null}
        actions={actions}
      />
    );
  });
}
const header = () =>
  [
    ...host.querySelectorAll<HTMLElement>(
      "[data-header-actions] button, [data-header-actions] a"
    ),
  ].map((e) => e.textContent?.trim());
const menu = () =>
  [...host.querySelectorAll("[data-menu] li")].map((l) => l.textContent);

describe("the account page's header moves", () => {
  it("broken: Reconnect is the ONE filled button, to the connect door; Disconnect is behind ⋯", () => {
    draw(BROKEN, ["reconnect", "disconnect"]);
    expect(header()).toEqual(["Reconnect"]);
    expect(
      host
        .querySelector<HTMLAnchorElement>("[data-header-actions] a")
        ?.getAttribute("href")
    ).toBe("/connect/gmail");
    expect(menu()).not.toContain("Reconnect");
  });

  it("broken: the Add a source connect link replaces THIS connection only", () => {
    const url = "/sources/add?step=service&service=gmail";
    draw(
      {
        ...BROKEN,
        failure: { ...BROKEN.failure, next: { ...BROKEN.failure.next, url } },
      },
      ["reconnect", "disconnect"]
    );
    expect(
      host
        .querySelector<HTMLAnchorElement>("[data-header-actions] a")
        ?.getAttribute("href")
    ).toBe(`${url}&replaces=brk-1`);
  });

  it("healthy: NO filled button; Bring in again then Disconnect (last) behind ⋯", () => {
    draw(ROW, ["refresh", "disconnect"]);
    expect(header()).toEqual([]);
    expect(menu()).toEqual(["Bring in again", "Disconnect"]);
  });

  it("broken but Reconnect not offered (not the owner): no Reconnect is drawn", () => {
    draw(BROKEN, []);
    expect(host.textContent).not.toContain("Reconnect");
    expect(menu()).toEqual([]);
  });
});
