// @vitest-environment jsdom
/**
 * `/sources/<id>` draws ONE connection page for every kind: its read's own
 * answers (not found, failed), an account with no sync row (own: what comes
 * in and Disconnect; another member's: read-only), the key drawn in place with its moves from the
 * server's `actions`, and every other kind's body carrying the same closing
 * sections (last used, what uses it). A failed "what uses it" read is said,
 * never "nothing uses it".
 *
 * Stood in: tRPC (`connectors.connection`), the events-hook body (its own
 * tests are the webhook model's), the address, the role and the language
 * (English). Not covered: the look.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  ID: "7d6b3f0a-0000-4000-8000-000000000001",
  result: { current: null as unknown },
  syncRows: { current: [] as unknown[] },
  disconnect: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ connectionId: h.ID }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("./webhook-source-page", () => ({
  WebhookSourcePage: ({
    row,
    extras,
  }: {
    row: { name: string };
    extras: unknown;
  }) => (
    <div>
      <h1>{row.name}</h1>
      {extras as never}
    </div>
  ),
}));
vi.mock("../../../_lib/object/use-reauth", () => ({
  useReauthOnUnauthorized: () => {},
}));
vi.mock("../../components/side-nav-role", () => ({
  useConsoleRole: () => "member",
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    connectors: {
      connection: { useQuery: () => h.result.current },
      syncStatus: {
        useQuery: () => ({
          data: h.syncRows.current,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }),
      },
      allConnections: { useQuery: () => ({ data: undefined }) },
      disconnect: {
        useMutation: () => ({ mutate: h.disconnect, isPending: false }),
      },
      removeKeySource: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
    workspaces: {
      list: {
        useQuery: () => ({ data: [], isLoading: false, isError: false }),
      },
    },
    useUtils: () => ({ connectors: { sources: { invalidate: vi.fn() } } }),
  },
}));

import SourceRoute from "../[connectionId]/page";

const base = {
  id: h.ID,
  provider: "generic",
  account: null,
  binding: null,
  workspaceId: null,
  ownerUserId: "u1",
  ownerName: "Ada",
  ownedByCaller: true,
  href: `/sources/${h.ID}`,
  state: "live",
};
const ok = (data: unknown) => ({
  data,
  isLoading: false,
  isError: false,
  error: null,
  refetch: vi.fn(),
});

const keyRead = (usedBy: unknown) =>
  ok({
    connection: {
      ...base,
      store: "connection",
      kind: "key",
      name: "Acme",
      intakes: [{ type: "booking", mode: "push", lastArrivalAt: null }],
    },
    service: { key: "capability:acme", name: "Acme" },
    usedBy,
    actions: ["remove"],
    lastUsedAt: null,
  });

let root: Root | null = null;
let host: HTMLDivElement;

async function render() {
  await act(async () => {
    root = createRoot(host);
    root.render(<SourceRoute />);
  });
}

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

describe("/sources/<id> of a key", () => {
  it("shows the source, says nothing has arrived, and what uses it", async () => {
    h.result.current = keyRead({
      status: "ok",
      items: [{ id: h.ID, name: "cal_com", kind: "tool" }],
    });
    await render();
    const text = host.textContent ?? "";
    expect(text).toContain("Acme");
    expect(text).toContain("Nothing has arrived yet.");
    expect(text).toContain("data arrives only when Acme sends it");
    expect(text).toContain("What uses it");
    expect(text).toContain("cal_com");
    expect(text).toContain("Not used yet");
  });

  it("offers a way to remove the key, behind the ⋯", async () => {
    h.result.current = keyRead({ status: "ok", items: [] });
    await render();
    expect(
      host.querySelector('button[aria-label="More actions"]')
    ).not.toBeNull();
    expect(host.textContent).toContain("Nothing uses it yet.");
  });

  it("a failed 'what uses it' read is said, not an empty list", async () => {
    h.result.current = keyRead({ status: "unavailable" });
    await render();
    expect(host.textContent).toContain("Couldn’t read what uses it.");
    expect(host.textContent).not.toContain("Nothing uses it yet.");
  });

  it("has no ⋯ when the caller has no move on it", async () => {
    const r = keyRead({ status: "ok", items: [] });
    (r.data as { actions: string[] }).actions = [];
    h.result.current = r;
    await render();
    expect(host.querySelector('button[aria-label="More actions"]')).toBeNull();
  });
});

describe("/sources/<id> of an events hook", () => {
  it("is drawn by the hook's body, with the same closing sections", async () => {
    h.result.current = ok({
      connection: {
        ...base,
        store: "webhook_subscription",
        kind: "webhook",
        name: "Status hook",
        intakes: [],
      },
      service: { key: "address:x", name: "Status hook" },
      usedBy: { status: "ok", items: [] },
      actions: [],
      lastUsedAt: "2026-12-20T10:00:00.000Z",
    });
    await render();
    const text = host.textContent ?? "";
    expect(text).toContain("Status hook");
    expect(text).toContain("Last used");
    expect(text).toContain("What uses it");
  });
});

const accountRead = (over: Record<string, unknown>, actions: string[]) =>
  ok({
    connection: {
      ...base,
      store: "connection",
      kind: "account",
      provider: "spotify",
      name: "Spotify",
      intakes: [],
      ...over,
    },
    connectionIds: [h.ID],
    disconnectId: actions.includes("disconnect") ? "brk-1" : null,
    service: { key: "spotify", name: "Spotify" },
    usedBy: { status: "ok", items: [] },
    actions,
    lastUsedAt: null,
  });

describe("/sources/<id> of an account nothing syncs", () => {
  it("own: a page that says nothing comes in, with its Disconnect behind ⋯", async () => {
    h.syncRows.current = [];
    h.result.current = accountRead({}, ["disconnect"]);
    await render();
    const text = host.textContent ?? "";
    expect(text).toContain("Spotify");
    expect(text).toContain("You");
    expect(text).toContain(
      "Nothing comes into the pod from this connection yet."
    );
    expect(text).toContain("What uses it");
    expect(text).not.toContain("Not one of your sources");
    expect(
      host.querySelector('button[aria-label="More actions"]')
    ).not.toBeNull();
  });

  it("another member's: read-only, saying whose it is", async () => {
    h.result.current = accountRead(
      { ownedByCaller: false, account: "bo@x.test", ownerName: "Bo" },
      []
    );
    await render();
    const text = host.textContent ?? "";
    expect(text).toContain("Belongs to Bo");
    expect(text).toContain("bo@x.test");
    expect(text).not.toContain("Nothing comes into the pod");
    expect(host.querySelector('button[aria-label="More actions"]')).toBeNull();
  });
});

describe("/sources/<id> answers", () => {
  it("another member's connection reads as not here", async () => {
    h.result.current = {
      ...ok(undefined),
      data: undefined,
      isError: true,
      error: { data: { code: "NOT_FOUND" } },
    };
    await render();
    expect(host.textContent).toContain("This connection is not here");
  });

  it("a failed read is a failed read, with a retry", async () => {
    h.result.current = {
      ...ok(undefined),
      data: undefined,
      isError: true,
      error: { data: { code: "INTERNAL_SERVER_ERROR" } },
    };
    await render();
    expect(host.textContent).toContain("Couldn’t read this connection.");
    expect(host.textContent).not.toContain("not here");
  });
});
