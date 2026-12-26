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
      // At the catalog's version, as the pod says of one that only waits.
      {
        installedVersion: "h-2",
        waitsForSetup: ["Apify API token", "Unipile API key"],
      },
      [
        WAITS,
        "All of it is here but what waits for your setup.",
        "Finishes the space, once that is set up.",
      ],
      [STOPPED, "new version", "What changes in"],
    ],
    [
      "waits-an-edit-replaced",
      {
        installedVersion: "h-2",
        waitsForSetup: ["Apify API token"],
        spaces: [
          {
            workspaceId: "11111111-0000-4000-8000-000000000002",
            name: "Clients",
            changes: [
              {
                path: "updatePreview.automationsReplaced",
                label: "Automations replaced",
                before: null,
                after: ["Remind me of quiet leads"],
              },
            ],
            choices: [],
          },
        ],
      },
      [
        "Waits for: Apify API token.",
        "All of it is here but what waits for your setup.",
        "Remind me of quiet leads",
        "your edits are kept, except in what is listed as replaced",
      ],
      [STOPPED, "Finishes the space", "new version"],
    ],
    [
      "waits-boxes-not-read",
      {
        installedVersion: "h-2",
        waitsForSetup: ["Apify API token"],
        spaces: [
          {
            workspaceId: "11111111-0000-4000-8000-000000000002",
            name: "Clients",
            changes: [],
          },
        ],
      },
      ["Waits for: Apify API token.", "What changes in", "your edits are kept"],
      [STOPPED, "Finishes the space", "new version"],
    ],
    [
      "waits-ahead-of-the-catalog",
      {
        installedVersion: "1.10.0",
        latestVersion: "1.9.0",
        waitsForSetup: ["Apify API token"],
      },
      ["All of it is here", "Finishes the space, once that is set up."],
      [STOPPED, "new version"],
    ],
    [
      "waits-and-a-new-version",
      { waitsForSetup: ["Apify API token"] },
      ["Waits for: Apify API token.", "The catalog has a new version"],
      [STOPPED, "All of it is here"],
    ],
    [
      "really-stopped",
      { unfinished: STOPPED },
      [STOPPED],
      ["Waits for:", "All of it is here"],
    ],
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
      shows: says,
    });
    for (const words of never) expect(html).not.toContain(words);
  });
});
