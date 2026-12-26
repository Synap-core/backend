// @vitest-environment jsdom
/**
 * The spaces that wait only for a key or an account, on the real Updates tab
 * with fixtures (the readme in `app/_lib/__shots__`): none, one,
 * three.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/marketplace",
  useSearchParams: () => new URLSearchParams("tab=updates"),
}));
vi.mock("../../../../../lib/trpc", async () => {
  const mock = await import("../../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

import { reads } from "../../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../../_lib/__shots__/shot-harness";
import { PageShell } from "../../../components/page-header";
import { ConsoleRoleProvider } from "../../../components/side-nav-role";
import { UpdatesTab } from "./updates-tab";

const SPACES = [
  {
    workspaceId: "11111111-0000-4000-8000-000000000001",
    name: "Content studio",
    slug: "content-os",
    needs: ["Apify API token"],
  },
  {
    workspaceId: "11111111-0000-4000-8000-000000000002",
    name: "Clients",
    slug: "crm",
    needs: ["Unipile API key", "Google"],
  },
  {
    workspaceId: "11111111-0000-4000-8000-000000000003",
    name: "Bookings",
    slug: "cal-extension",
    needs: ["Cal.com API key"],
  },
];
const fold = (box: ParentNode) =>
  [...box.querySelectorAll("button")].find((b) =>
    b.textContent?.startsWith("Waits for your setup (")
  );

function Opened({ children }: { children: ReactNode }) {
  useEffect(() => fold(document)?.click(), []);
  return children;
}

describe("Updates › Waits for your setup", () => {
  const draw = (
    n: number,
    shows: string[],
    { opened = false, width = 1440 } = {}
  ) =>
    renderShot({
      screen: "updates-setup",
      state: `${n}-${opened ? "open" : "closed"}`,
      width,
      height: 420,
      reads: reads()
        .ok("packageUpdates.list", {
          parts: [],
          updates: [],
          unreadable: [],
          installed: [],
          ...(n > 0 ? { spacesToSetUp: SPACES.slice(0, n) } : {}),
        })
        .ok("workspaces.templateHealth", { workspaces: [] } as never),
      element: (
        <QueryClientProvider client={new QueryClient()}>
          <ConsoleRoleProvider role="admin">
            <PageShell>
              {opened ? (
                <Opened>
                  <UpdatesTab />
                </Opened>
              ) : (
                <UpdatesTab />
              )}
            </PageShell>
          </ConsoleRoleProvider>
        </QueryClientProvider>
      ),
      shows: ["Everything you installed matches the catalog", ...shows],
    });

  it("none: no line", async () => {
    expect(await draw(0, [])).not.toContain("Waits for");
  });

  it.each([1, 3])("%i: one closed line, no space named yet", async (n) => {
    const html = await draw(n, [`Waits for your setup (${n})`]);
    expect(html).not.toContain("Content studio");
  });

  it.each([
    [1, 1440],
    [3, 1440],
    [3, 390],
  ])("%i opened at %i: what each waits for, and its page", async (n, width) => {
    const html = await draw(
      n,
      SPACES.slice(0, n).flatMap((s) => [
        s.name,
        `Waits for: ${s.needs.join(", ")}`,
      ]),
      { opened: true, width }
    );
    for (const s of SPACES.slice(0, n))
      expect(html).toContain(`href="/marketplace/updates/${s.slug}"`);
  });
});
