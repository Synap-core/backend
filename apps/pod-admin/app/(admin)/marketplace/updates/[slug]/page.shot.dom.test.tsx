// @vitest-environment jsdom
/**
 * An update's page with fixtures (the readme in `app/_lib/__shots__`), for a
 * space that did not get all of it: one that only waits for its person's key,
 * and one whose update really stopped. The two are never said alike.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ slug: "crm" }),
  usePathname: () => "/marketplace/updates/crm",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../../lib/trpc", async () => {
  const mock = await import("../../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

import { reads } from "../../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../../_lib/__shots__/shot-harness";
import { ConsoleRoleProvider } from "../../../components/side-nav-role";
import PackageUpdatePage from "./page";

const STOPPED =
  "Its last update stopped half way. Accept it again to finish it.";
const WAITS =
  "Waits for: Apify API token, Unipile API key. Once it is there, update here to finish.";

const plan = (more: object) =>
  ({
    slug: "crm",
    kind: "workspace",
    comparedBy: "package",
    name: "Clients",
    installedVersion: "h-1",
    latestVersion: "h-2",
    rows: [],
    counts: { updates: 0, yours: 0, both: 0, same: 0 },
    needs: "review",
    recommended: {},
    spaces: [
      {
        workspaceId: "11111111-0000-4000-8000-000000000002",
        name: "Clients",
        changes: [],
        choices: [],
      },
    ],
    ...more,
  }) as never;

describe("an update's page, for a space that did not get all of it", () => {
  it.each([
    [
      "waits-for-a-key",
      { waitsForSetup: ["Apify API token", "Unipile API key"] },
      WAITS,
      STOPPED,
    ],
    ["really-stopped", { unfinished: STOPPED }, STOPPED, "Waits for:"],
  ])("%s", async (state, more, says, never) => {
    const html = await renderShot({
      screen: "update-page",
      state,
      width: 1440,
      height: 620,
      reads: reads()
        .ok("packageUpdates.get", plan(more))
        .ok("packageUpdates.getForSpace", plan(more))
        .ok("packageUpdates.list", {
          parts: [],
          updates: [],
          unreadable: [],
          installed: [],
        })
        .ok("packageUpdates.history", [] as never)
        .ok("workspaces.templateHealth", { workspaces: [] } as never),
      element: (
        <QueryClientProvider client={new QueryClient()}>
          <ConsoleRoleProvider role="admin">
            <PackageUpdatePage />
          </ConsoleRoleProvider>
        </QueryClientProvider>
      ),
      shows: [says],
    });
    expect(html).not.toContain(never);
  });
});
