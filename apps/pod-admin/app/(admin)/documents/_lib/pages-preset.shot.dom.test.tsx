// @vitest-environment jsdom
/**
 * The Pages preset of the Documents collection, drawn for the screenshot
 * harness (the readme in `app/_lib/__shots__`): the real page body, three states,
 * fixture pages only. Without `SHOTS_OUT` this still proves each state draws
 * what it says and writes no file.
 */
import { describe, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/pages",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

import { reads } from "../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../_lib/__shots__/shot-harness";
import Pages from "../../pages/page";
import { en } from "./copy";

const SPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const rows = [
  {
    id: "22222222-0000-4000-8000-000000000001",
    title: "Launch deck",
    type: "html",
    workspaceId: SPACE,
    updatedAt: new Date("2026-12-16T10:00:00Z"),
  },
  {
    id: "22222222-0000-4000-8000-000000000002",
    title: "Quarterly report",
    type: "html",
    workspaceId: null,
    updatedAt: new Date("2026-12-15T10:00:00Z"),
  },
];
const page = (list: typeof rows) => ({
  documents: list,
  total: list.length,
  pagination: { hasMore: false, limit: 25, offset: 0, total: list.length },
});
const base = () =>
  reads()
    .ok("preferences.getViewModes", { display: "list" })
    .ok("workspaces.list", [{ id: SPACE, name: "Sales", role: "editor" }]);

const states = [
  {
    state: "default",
    reads: () => base().ok("documents.list", page(rows)),
    shows: ["Launch deck", "Quarterly report"],
  },
  {
    state: "empty",
    reads: () => base().ok("documents.list", page([])),
    shows: [en["pages.list.empty"]],
  },
  {
    state: "failed",
    // An opaque failure (no readable reason): the page says the plain line.
    reads: () => base().failed("documents.list", "ECONNRESET"),
    shows: [en["pages.list.failed"]],
  },
] as const;

describe("Documents › Pages preset shots", () => {
  for (const s of states) {
    it(`draws ${s.state} at 1440`, async () => {
      await renderShot({
        screen: "pages",
        state: s.state,
        width: 1440,
        reads: s.reads(),
        element: <Pages />,
        shows: s.shows,
      });
    });
  }
});
