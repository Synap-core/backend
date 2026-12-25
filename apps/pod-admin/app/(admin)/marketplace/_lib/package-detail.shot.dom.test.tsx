// @vitest-environment jsdom
/**
 * The page of a template before "Add", with fixtures (the readme in
 * `app/_lib/__shots__`): two of its tools need the person's own account, or
 * none does. Either way it can be added.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/marketplace",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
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
const draw = (state: string, needsAccounts: string[], shows: string[]) =>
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
        ...(needsAccounts.length > 0 ? { needsAccounts } : {}),
      } as never)
      .ok("capabilities.catalog", [])
      .ok("connectors.providers", [] as never)
      .ok("preferences.codeHostConnections", [] as never),
    element: (
      <ConsoleRoleProvider role="admin">
        <Detail target={{ kind: "template", slug: "crm" }} />
      </ConsoleRoleProvider>
    ),
    shows: ["Clients", "Add Clients to my pod", ...shows],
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
