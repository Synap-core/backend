// @vitest-environment jsdom
/**
 * Views and boards, drawn for the screenshot harness
 * (the readme in `app/_lib/__shots__`): the real page body, three states, fixture
 * views only. Without `SHOTS_OUT` this still proves each state draws what it
 * says and writes no file.
 */
import { describe, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/display/views",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../../../lib/trpc", async () => {
  const mock = await import("../../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

import { reads } from "../../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../../_lib/__shots__/shot-harness";
import DisplayViewsPage from "../views-page";
import { en } from "./copy";

const SPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const items = [
  {
    id: "11111111-0000-4000-8000-000000000001",
    name: "Launch pipeline",
    type: "kanban",
    workspaceId: SPACE,
    workspaceName: "Sales",
    updatedAt: new Date("2026-12-16T10:00:00Z"),
  },
  {
    id: "11111111-0000-4000-8000-000000000002",
    name: "Team calendar",
    type: "calendar",
    workspaceId: SPACE,
    workspaceName: "Sales",
    updatedAt: new Date("2026-12-15T10:00:00Z"),
  },
  {
    id: "11111111-0000-4000-8000-000000000003",
    name: "Reading list",
    type: "table",
    workspaceId: null,
    workspaceName: null,
    updatedAt: new Date("2026-12-14T10:00:00Z"),
  },
];
const census = (list: typeof items) => ({
  items: list,
  total: list.length,
  typeCounts: [...new Set(list.map((v) => v.type))].map((type) => ({
    type,
    count: list.filter((v) => v.type === type).length,
  })),
  layoutCounts: [...new Set(list.map((v) => v.type))].map((type) => ({
    type,
    render: null,
    count: list.filter((v) => v.type === type).length,
  })),
  projectSpaceIds: [],
});
const base = () =>
  reads()
    .ok("preferences.getViewModes", { display: "list" })
    .ok("renderers.status", { installed: [], bundle: null });

const states = [
  {
    state: "default",
    reads: () => base().ok("views.adminList", census(items)),
    shows: ["Launch pipeline", "Team calendar", "Reading list"],
  },
  {
    state: "empty",
    reads: () => base().ok("views.adminList", census([])),
    shows: [en["list.empty"]],
  },
  {
    state: "failed",
    reads: () => base().failed("views.adminList"),
    shows: [en["list.failed"]],
  },
] as const;

describe("Views shots", () => {
  for (const s of states) {
    it(`draws ${s.state} at 1440`, async () => {
      await renderShot({
        screen: "views",
        state: s.state,
        width: 1440,
        reads: s.reads(),
        element: <DisplayViewsPage />,
        shows: s.shows,
      });
    });
  }
});
