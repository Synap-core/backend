// @vitest-environment jsdom
/**
 * The page of a template before "Add", with fixtures (the readme in
 * `app/_lib/__shots__`): two of its tools need the person's own account, or
 * none does. Either way it can be added. Then what it says once it was.
 */
import { useEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ install: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/marketplace",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../../_lib/__shots__/mock-trpc");
  const trpc = mock.trpc as Record<string, Record<string, unknown>>;
  return {
    trpc: new Proxy(trpc, {
      get: (t, router: string) =>
        router !== "marketplace"
          ? t[router]
          : new Proxy(t[router]!, {
              get: (m, proc: string) =>
                proc === "install"
                  ? { useMutation: () => ({ mutateAsync: h.install }) }
                  : m[proc],
            }),
    }),
  };
});

import { reads } from "../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../_lib/__shots__/shot-harness";
import { ConsoleRoleProvider } from "../../components/side-nav-role";
import { Detail } from "./package-detail";

const ID = {
  kind: "template" as const,
  slug: "crm",
  source: "synap",
  sourceName: "Synap",
  trust: "official" as const,
  name: "Clients",
  version: "h-1",
};
const ASK = "Ask an admin to add it";

/** The page once the person pressed "Add". */
function Added({ children }: { children: ReactNode }) {
  useEffect(
    () =>
      [...document.querySelectorAll("button")]
        .find((b) =>
          ["Add Clients to my pod", ASK].includes(b.textContent ?? "")
        )
        ?.click(),
    []
  );
  return children;
}

const draw = (
  state: string,
  needsAccounts: string[],
  shows: string[],
  added = false,
  needsAdmin = false
) =>
  renderShot({
    screen: "template-preview",
    state,
    width: 1440,
    height: 720,
    reads: reads()
      .ok("marketplace.get", {
        ...ID,
        id: "crm",
        objectKind: "workspace",
        description: "People, companies and deals, from first word to signed.",
        installed: false,
        definition: {},
        installMode: "install",
        official: true,
      } as never)
      .ok("marketplace.preflight", {
        ...ID,
        workspace: "creates",
        ok: true,
        blockers: [],
        adds: [
          { kind: "capability", names: ["Apify", "Unipile"] },
          { kind: "playbook", names: ["Qualify a lead"] },
        ],
        notices: [],
        params: [],
        report: null,
        plan: [],
        risks: {
          code: [],
          networkHosts: [],
          connectors: [],
          connections: [],
        },
        requires: { code: false, network: false, connectors: false },
        connect: null,
        setup: [],
        needsAdmin,
        ...(needsAccounts.length > 0 ? { needsAccounts } : {}),
      } as never)
      .ok("capabilities.catalog", [])
      .ok("connectors.providers", [] as never)
      .ok("connectors.connections", [] as never)
      .ok("preferences.codeHostConnections", [] as never),
    element: (
      <ConsoleRoleProvider role={needsAdmin ? "member" : "admin"}>
        {added ? (
          <Added>
            <Detail target={{ kind: "template", slug: "crm" }} />
          </Added>
        ) : (
          <Detail target={{ kind: "template", slug: "crm" }} />
        )}
      </ConsoleRoleProvider>
    ),
    shows: [
      "Clients",
      ...(added ? [] : [needsAdmin ? ASK : "Add Clients to my pod"]),
      ...shows,
    ],
  });

describe("a template before Add", () => {
  it("says which accounts it needs, and can be added without them", async () => {
    await draw(
      "needs-accounts",
      ["Apify", "Unipile"],
      [
        "Needs your own account: Apify, Unipile. Without them, the rest is added",
      ]
    );
  });
  it("needs none: says nothing of it", async () => {
    expect(await draw("needs-none", [], [])).not.toContain("your own account");
  });
});

describe("a template just added", () => {
  const FAILED = {
    layer: "post-workspace",
    status: "failed",
    message: "A rule could not be saved.",
  };
  const add = (more: object, state: string, shows: string[]) => {
    h.install.mockResolvedValue({
      status: "installed",
      result: {
        kind: "template",
        workspaceId: "11111111-0000-4000-8000-000000000001",
        created: true,
        layers: [FAILED],
        ...more,
      },
    });
    return draw(state, [], shows, true);
  };

  it("only a key is missing: what it waits for, and the page that finishes it", async () => {
    const html = await add(
      { waitsForSetup: ["Apify API token", "Unipile API key"] },
      "added-waits",
      [
        "The space is there. It waits for: Apify API token, Unipile API key.",
        "Open the space",
        "Finish it once that is set up",
      ]
    );
    expect(html).toContain('href="/marketplace/updates/crm"');
    expect(html).not.toContain("Install again");
    expect(html).not.toContain("approval");
  });

  it("an approval waits too: both are said, each with its page", async () => {
    const html = await add(
      { waitsForSetup: ["Apify API token"], waitsForApproval: true },
      "added-waits-both",
      [
        "It waits for: Apify API token.",
        "Part of it also waits for an approval.",
      ]
    );
    expect(html).toContain('href="/review"');
  });

  it("a part failed: install again, as before", async () => {
    const html = await add({}, "added-failed", ["Install again to resume."]);
    expect(html).not.toContain("/marketplace/updates/");
  });
});

describe("a member who cannot add it themselves", () => {
  it("is told before that they ask an admin", async () => {
    const html = await draw("member-asks", [], [], false, true);
    expect(html).not.toContain("Add Clients to my pod");
  });

  it("is told after that the request waits for an admin", async () => {
    h.install.mockResolvedValue({
      status: "proposed",
      proposalId: "22222222-0000-4000-8000-000000000002",
      reviewUrl: "/open/proposal/22222222-0000-4000-8000-000000000002",
    });
    await draw(
      "member-asked",
      [],
      ["Your request is waiting for an admin of this pod."],
      true,
      true
    );
  });
});
