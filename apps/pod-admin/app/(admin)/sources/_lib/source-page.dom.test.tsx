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
  setPaused: vi.fn(),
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
      setPaused: {
        useMutation: () => ({ mutate: h.setPaused, isPending: false }),
      },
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
          <li
            key={m.action}
            onClick={() => handlers[m.action as keyof ConnectionHandlers]?.()}
          >
            {CONNECTION_CATALOGS.en[`action.${m.action}`]}
          </li>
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

describe("pausing and resuming a source", () => {
  const press = (word: string) =>
    act(() => {
      [...host.querySelectorAll<HTMLElement>("[data-menu] li")]
        .find((l) => l.textContent === word)!
        .click();
    });

  it("a live account offers Pause; pressing it pauses this connection", () => {
    h.setPaused.mockClear();
    draw(ROW, ["refresh", "pause", "disconnect"]);
    expect(menu()).toEqual(["Bring in again", "Pause", "Disconnect"]);
    press("Pause");
    expect(h.setPaused).toHaveBeenCalledWith(
      { connectionId: h.ID, paused: true },
      expect.anything()
    );
  });

  it("a paused account says Paused and offers Resume, which resumes it", () => {
    h.setPaused.mockClear();
    draw({ ...ROW, paused: true }, ["resume", "disconnect"]);
    expect(host.textContent).toContain("Paused");
    expect(host.textContent).toContain("It brings nothing in while paused.");
    expect(menu()).toEqual(["Resume", "Disconnect"]);
    press("Resume");
    expect(h.setPaused).toHaveBeenCalledWith(
      { connectionId: h.ID, paused: false },
      expect.anything()
    );
  });

  it("the server did not offer it (not the owner): no Pause is drawn", () => {
    draw(ROW, []);
    expect(menu()).toEqual([]);
  });
});

describe("the records inside the records it brought", () => {
  const FILLING = {
    ...ROW,
    kind: "record.playlist",
    members: {
      kind: "record.track",
      parents: { done: 12, known: 84 },
      read: 4000,
      announced: null,
      filling: true,
      failed: 0,
    },
  };

  it("still coming in: says how far, once, and never up to date", () => {
    draw(FILLING, ["disconnect"]);
    const line = "Bringing in tracks: 4,000 so far, 12 of 84 playlists done.";
    expect(host.textContent!.split(line)).toHaveLength(2);
    expect(host.textContent).not.toContain("Up to date");
  });

  it("stopped: says some are missing, with the reason behind Details", () => {
    draw(
      { ...FILLING, members: { ...FILLING.members, error: "The rule holds" } },
      ["disconnect"]
    );
    expect(host.textContent).toContain(
      "Some tracks did not come in: 12 of 84 playlists done."
    );
    expect(host.querySelector("details")?.textContent).toContain(
      "The rule holds"
    );
    expect(host.textContent).not.toContain("Up to date");
  });

  it("all read: up to date, and nothing more is said", () => {
    draw({ ...FILLING, members: { ...FILLING.members, filling: false } }, [
      "disconnect",
    ]);
    expect(host.textContent).toContain("Up to date");
    expect(host.textContent).not.toContain("so far");
  });
});

describe("what the first import left out", () => {
  const CUT = {
    ...ROW,
    kind: "email",
    firstImportTruncated: { itemLimit: 200, windowDays: 90 },
  };

  it("a list the first import cut and later runs do not read again says what was not brought in", () => {
    draw(CUT, ["disconnect"]);
    expect(host.textContent).toContain("were not brought in");
    expect(host.textContent).toContain("Bring in again from");
  });

  it("a list read by offset keeps coming: it says the rest arrives in the next runs, never that it was left out", () => {
    draw({ ...CUT, firstImportContinues: true }, ["disconnect"]);
    expect(host.textContent).toContain("The rest arrives in the next runs");
    expect(host.textContent).not.toContain("were not brought in");
  });
});
