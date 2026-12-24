// @vitest-environment jsdom
/**
 * `/sources/<id>` of a connection that is only a key draws the source, not the
 * connection page's "not yours" answer (that page reads `syncStatus`, which
 * never has a row for a key).
 *
 * Stood in: tRPC (the list's row, an empty `syncStatus`), the address, the
 * role and the language (English). Not covered: the look.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const { ID } = vi.hoisted(() => ({
  ID: "7d6b3f0a-0000-4000-8000-000000000001",
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ connectionId: ID }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("../../components/side-nav-role", () => ({
  useConsoleRole: () => "member",
}));
vi.mock("../../../../lib/trpc", () => {
  const read = (data: unknown) => () => ({
    data,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });
  return {
    trpc: {
      connectors: {
        sources: {
          useQuery: read({
            unavailable: [],
            // The door always returns both: `services` groups the same rows.
            services: [
              {
                key: "capability:acme",
                kind: "service",
                provider: "generic",
                name: "Acme",
                state: "live",
                connections: [
                  {
                    id: ID,
                    store: "connection",
                    provider: "generic",
                    kind: "key",
                    name: "Acme",
                    account: null,
                    workspaceId: null,
                    ownerUserId: null,
                    intakes: [{ type: "booking", lastArrivalAt: null }],
                    state: "live",
                    href: `/sources/${ID}`,
                  },
                ],
              },
            ],
            sources: [
              {
                id: ID,
                store: "connection",
                name: "Acme",
                state: "live",
                keyOnly: true,
                intakes: [
                  { type: "booking", mode: "push", lastArrivalAt: null },
                ],
              },
            ],
          }),
        },
        syncStatus: { useQuery: read([]) },
        allConnections: { useQuery: read(undefined) },
        removeKeySource: {
          useMutation: () => ({ mutate: vi.fn(), isPending: false }),
        },
      },
      workspaces: { list: { useQuery: read([]) } },
      useUtils: () => ({ connectors: { sources: { invalidate: vi.fn() } } }),
    },
  };
});

import SourceRoute from "../[connectionId]/page";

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

describe("/sources/<id> of a key", () => {
  it("shows the source and says nothing has arrived", async () => {
    await act(async () => {
      root = createRoot(host);
      root.render(<SourceRoute />);
    });
    const text = host.textContent ?? "";
    expect(text).toContain("Acme");
    expect(text).toContain("Nothing has arrived yet.");
    expect(text).toContain("data arrives only when Acme sends it");
  });

  it("offers a way to remove the key (it had none)", async () => {
    await act(async () => {
      root = createRoot(host);
      root.render(<SourceRoute />);
    });
    expect(
      host.querySelector('button[aria-label="More actions"]')
    ).not.toBeNull();
  });
});
