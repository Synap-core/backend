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
const ONE = "Everything is installed except what needs this account.";
const account = (key: string, name: string, need: string, more = {}) => ({
  key,
  name,
  need,
  ready: false,
  ...more,
});
const APIFY = account("apify", "Apify", "Apify API token");
const UNIPILE = account("unipile-linkedin", "LinkedIn", "Unipile API key");
const waits = (...setup: Array<ReturnType<typeof account>>) => ({
  installedVersion: "h-2",
  waitsForSetup: setup.map((a) => a.need),
  setup,
});
const door = (key: string) =>
  `href="/marketplace/${key}?kind=capability&amp;source=synap"`;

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
  const space = {
    workspaceId: "11111111-0000-4000-8000-000000000002",
    name: "Clients",
  };
  const replaced = {
    ...space,
    changes: [
      {
        path: "updatePreview.automationsReplaced",
        label: "Automations replaced",
        before: null,
        after: ["Remind me of quiet leads"],
      },
    ],
    choices: [],
  };
  // [state, plan, says, never says, its one filled button]
  it.each([
    [
      "waits-for-a-key",
      // At the catalog's version, as the pod says of one that only waits.
      waits(APIFY, UNIPILE),
      [
        "Everything is installed except what needs these accounts.",
        "Finish the setup",
        "Once they are there, update here to finish.",
        door("apify"),
        door("unipile-linkedin"),
      ],
      [
        STOPPED,
        "new version",
        "What changes in",
        "Review the update",
        "Finishes the space",
      ],
      "Set up Apify",
    ],
    [
      "waits-first-one-there",
      waits({ ...APIFY, ready: true }, UNIPILE),
      [door("unipile-linkedin")],
      [door("apify"), "new version"],
      "Set up LinkedIn",
    ],
    [
      "waits-all-there",
      waits({ ...APIFY, ready: true }),
      [
        "What it waited for is there now: update to finish.",
        "Ready to finish",
        "Everything it needed is set up.",
      ],
      [door("apify"), "new version", "Set up", ONE, "Waits for your setup"],
      "Update space",
    ],
    [
      "waits-not-checked",
      waits({ ...APIFY, ready: undefined as never }),
      [door("apify"), "The pod could not check whether this is there"],
      ["is there now", "Waits for:", "Set up"],
      "Update space",
    ],
    [
      "waits-one-without-a-page",
      {
        ...waits({ ...APIFY, ready: true }),
        waitsForSetup: ["Apify API token", "A key of your own"],
      },
      ["Waits for: A key of your own."],
      [door("apify"), "is there now"],
      "Update space",
    ],
    [
      "waits-an-edit-replaced",
      { ...waits(APIFY), spaces: [replaced] },
      [
        ONE,
        "Remind me of quiet leads",
        "your edits are kept, except in what is listed as replaced",
      ],
      [STOPPED, "Finishes the space", "new version"],
      "Set up Apify",
    ],
    [
      "waits-boxes-not-read",
      { ...waits(APIFY), spaces: [{ ...space, changes: [] }] },
      ["What changes in", "your edits are kept"],
      [STOPPED, "Finishes the space", "new version"],
      "Set up Apify",
    ],
    [
      "waits-ahead-of-the-catalog",
      {
        ...waits(APIFY),
        installedVersion: "1.10.0",
        latestVersion: "1.9.0",
      },
      [ONE, "Once it is there, update here to finish."],
      [STOPPED, "new version"],
      "Set up Apify",
    ],
    [
      "waits-and-a-new-version",
      { ...waits(APIFY), installedVersion: "h-1", spaces: [replaced] },
      [door("apify"), "The catalog has a new version", "Review the update"],
      [STOPPED, ONE, "Finish the setup"],
      "Update space",
    ],
    [
      "really-stopped",
      { unfinished: STOPPED },
      [STOPPED, "Not finished", "Updating again finishes it"],
      ["Waits for:", ONE, "new version", "What changes in", "Ready"],
      "Update space",
    ],
  ])("%s", async (state, more, says, never, filled) => {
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
      shows: says.filter((words) => !words.startsWith("href=")),
    });
    for (const words of says.filter((w) => w.startsWith("href=")))
      expect(html).toContain(words);
    for (const words of never) expect(html).not.toContain(words);
    const box = document.createElement("div");
    box.innerHTML = html;
    expect(
      [
        ...box.querySelectorAll('[data-review-decision] [class*="bg-primary"]'),
      ].map((b) => b.textContent)
    ).toEqual([filled]);
  });
});
