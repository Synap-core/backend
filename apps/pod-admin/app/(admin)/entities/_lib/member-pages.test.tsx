/**
 * A member's /entities, /data and /agents read only their own floor: every
 * procedure a render calls is in the page's list below, none of them an
 * `admin*` one. The admin renders prove the recorder sees those.
 */
import { objectHrefFor } from "../../../../lib/console-nav";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as string[],
  answers: new Map<string, unknown>(),
  inputs: new Map<string, unknown>(),
  failed: new Set<string>(),
}));

vi.mock("../../../../lib/trpc", () => {
  const read = (path: string) => {
    h.calls.push(path);
    const isError = h.failed.has(path);
    return {
      data: isError ? undefined : h.answers.get(path),
      isError,
      isLoading: !isError && !h.answers.has(path),
      isFetching: false,
      error: null,
      refetch: () => {},
    };
  };
  const hooks = (path: string) => ({
    useQueries: (build: (q: unknown) => unknown[]) =>
      build(
        new Proxy(
          {},
          {
            get: (_q, router: string) =>
              new Proxy(
                {},
                {
                  get: (_r, proc: string) => () => read(`${router}.${proc}`),
                }
              ),
          }
        )
      ),
    useQuery: (input: unknown, options?: { enabled?: boolean }) => {
      if (options?.enabled === false) return { isLoading: false };
      h.inputs.set(path, input);
      return read(path);
    },
    useMutation: () => {
      h.calls.push(path);
      return { mutate: () => {}, isPending: false };
    },
    useUtils: () => node([]),
  });
  const node = (path: string[]): unknown =>
    new Proxy(() => {}, {
      get(_target, key: string) {
        const at = path.join(".");
        const known = hooks(at) as Record<string, unknown>;
        return key in known ? known[key] : node([...path, key]);
      },
    });
  return { trpc: node([]) };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/entities",
  useSearchParams: () => new URLSearchParams("view=list"),
  useParams: () => ({}),
}));
vi.mock("../../components/map-section/map-section-page", () => ({
  MapSectionPage: () => <p>the-map</p>,
}));

import { ConsoleRoleProvider } from "../../components/side-nav-role";
import AgentsPage from "../../agents/page";
import DataPage from "../../data/page";
import EntitiesPage from "../page";

const ME = "44444444-4444-4444-8444-444444444444";

function draw(Page: () => React.ReactNode, role: "admin" | "member") {
  h.calls.length = 0;
  return renderToStaticMarkup(
    <ConsoleRoleProvider role={role}>
      <Page />
    </ConsoleRoleProvider>
  );
}

const onlyReads = (allowed: string[]) => {
  expect(h.calls.filter((c) => !allowed.includes(c))).toEqual([]);
  expect(h.calls.filter((c) => c.includes("admin"))).toEqual([]);
  expect(h.calls.length).toBeGreaterThan(0);
};

const RECORDS = [
  "entities.list",
  "entities.get",
  "entities.count",
  "profiles.list",
  "graph.getSystemMapOverview",
  "workspaces.list",
];

beforeEach(() => {
  h.failed.clear();
  h.answers.clear();
  h.answers.set("entities.list", {
    items: [
      {
        id: "11111111-0000-4000-8000-000000000001",
        title: "Acme",
        type: "company",
        workspaceId: "s1",
        updatedAt: new Date(),
      },
    ],
    total: 1,
  });
  h.answers.set("workspaces.list", [{ id: "s1", name: "CRM" }]);
  h.answers.set("profiles.list", { profiles: [{ slug: "company" }] });
  h.answers.set("graph.getSystemMapOverview", {
    kindClusters: [{ kind: "company", count: 3 }],
  });
  h.answers.set("entities.count", { total: 3 });
});

describe("a member's Entities", () => {
  it("reads only their floor, and a row is the receiver's door", () => {
    const html = draw(EntitiesPage, "member");
    onlyReads(RECORDS);
    expect(html).toContain("Acme");
    expect(html).toContain("CRM");
    expect(html).toContain(
      'href="/open/entity/11111111-0000-4000-8000-000000000001"'
    );
    expect(html).not.toContain("Delete");
  });

  it("says a failed read failed, never that there is nothing", () => {
    h.failed.add("entities.list");
    const html = draw(EntitiesPage, "member");
    expect(html).toContain("Couldn’t load your records.");
    expect(html).not.toContain("Nothing here yet");
  });

  it("is not what an admin gets", () => {
    draw(EntitiesPage, "admin");
    expect(h.calls).toContain("entities.adminList");
  });
});

describe("a member's Data", () => {
  it("draws type tiles counted by the list's own rule, never the map", () => {
    const html = draw(DataPage, "member");
    onlyReads(RECORDS);
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Companies");
    expect(html).toContain(">3<");
    expect(html).not.toContain("the-map");
  });

  it("draws a tile without a number when its count failed", () => {
    h.failed.add("entities.count");
    const html = draw(DataPage, "member");
    expect(html).toContain("Companies");
    expect(html).not.toContain(">3<");
  });

  it("leaves the admin the map", () => {
    expect(draw(DataPage, "admin")).toContain("the-map");
  });
});

describe("a member's Agents", () => {
  const agent = (id: string, name: string, createdByUserId: string) => ({
    id,
    name,
    createdByUserId,
    lastSeenAt: null,
    host: null,
    activeKeys: 1,
    pendingKeys: 0,
    revokedKeys: 0,
    origin: "cli",
    hostComputer: null,
  });
  beforeEach(() => {
    h.answers.set("agentUsers.list", [agent("a1", "My worker", ME)]);
  });

  it("asks the pod for their own only, with no pod-wide read", () => {
    const html = draw(AgentsPage, "member");
    onlyReads(["agentUsers.list"]);
    expect(h.inputs.get("agentUsers.list")).toMatchObject({ mine: true });
    expect(html).toContain("My worker");
    expect(html).toContain('href="/connect"');
    expect(objectHrefFor("member", "/agents/a1", "agent", "a1")).toBe(
      "/open/agent/a1"
    );
  });

  it("is not what an admin gets", () => {
    draw(AgentsPage, "admin");
    expect(h.calls).toContain("synapAi.status");
  });

  it("says a failed read failed, never that there is none", () => {
    h.failed.add("agentUsers.list");
    const html = draw(AgentsPage, "member");
    expect(html).toContain("Couldn’t load your agents.");
    expect(html).not.toContain("No agent of yours yet");
  });
});
