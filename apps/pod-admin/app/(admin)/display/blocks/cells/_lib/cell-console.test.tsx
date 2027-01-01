/**
 * The cell page's header over the pod's version doors, end to end from the
 * wire: `cells.versions.list` (the selected version and its state),
 * `workspaces.list` (the viewer's role in the cell's space) and the console
 * role, through `useCellVersions` and `cellMoves`, to what the header OFFERS.
 * The consent change (founder, 7 Dec 2026: only an owner or admin of the
 * space makes a version live) is visible here: an editor reads who can
 * approve and is never offered Approve.
 *
 * The console frame (`ObjectConsole`) is replaced by a stub that draws what
 * it is handed (badge, primary, menu, summary): the frame's own layout has
 * its own tests.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

// Read by the mock factories, which are hoisted above the file.
const { h, mutation } = vi.hoisted(() => ({
  mutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  h: {
    role: "owner" as string | null,
    spacesFail: false,
    consoleRole: "member" as "admin" | "member",
    versions: [] as Array<Record<string, unknown>>,
    liveVersion: 2 as number | null,
    /** `widgetDefinitions.sites`: what the live code needs and may reach. */
    sites: null as unknown,
    /** `proposals.get`: the open review (its answer, and how the read stands). */
    review: [] as unknown as [unknown, Record<string, unknown>?],
  },
}));

const SPACE = "11111111-1111-4111-8111-111111111111";
const CELL = "33333333-3333-4333-8333-333333333333";
const PROPOSAL = "22222222-2222-4222-8222-222222222222";

const query = (data: unknown, over: Record<string, unknown> = {}) => ({
  data,
  isLoading: false,
  isError: false,
  isSuccess: true,
  refetch: () => {},
  ...over,
});

vi.mock("../../../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    widgetDefinitions: {
      sites: { useQuery: () => query(h.sites) },
      setSites: { useMutation: mutation },
      get: {
        useQuery: () =>
          query({
            id: CELL,
            workspaceId: SPACE,
            name: "Deal card",
            rendererSource: "export default function C() { return null; }",
          }),
      },
    },
    cells: {
      versions: {
        list: {
          useQuery: () =>
            query({
              cellId: CELL,
              liveVersion: h.liveVersion,
              versions: h.versions,
            }),
        },
        get: {
          useQuery: (input: { version: number }) =>
            query({
              version: input.version,
              definition: {
                name: "Deal card",
                description: "Shows a deal.",
                rendererSource: "export default function C() { return null; }",
              },
            }),
        },
        saveDraft: { useMutation: mutation },
        revise: { useMutation: mutation },
        sendForReview: { useMutation: mutation },
        approve: { useMutation: mutation },
      },
    },
    surfaces: {
      usageHealth: {
        useQuery: () =>
          query({
            usage: [
              {
                key: "generated:deal-card",
                kind: "cell",
                bindings: [
                  {
                    store: "profile",
                    id: "p1",
                    name: "Deal",
                    profileSlug: "deal",
                  },
                  { store: "view", id: "v1", name: "Sales board" },
                ],
              },
            ],
          }),
      },
    },
    proposals: {
      get: {
        useQuery: (_input: unknown, opts?: { enabled?: boolean }) =>
          opts?.enabled === false ? query(undefined) : query(...h.review),
      },
    },
    workspaces: {
      list: {
        useQuery: () =>
          h.spacesFail
            ? query(undefined, { isError: true, isSuccess: false })
            : query([{ id: SPACE, name: "Sales", role: h.role }]),
      },
    },
  },
}));
vi.mock("../../../../components/side-nav-role", () => ({
  useConsoleRole: () => h.consoleRole,
}));
vi.mock("../../../../../_lib/presence/use-approve", () => ({
  useApproveProposal: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("./cell-version-preview", () => ({ CellVersionPreview: () => null }));
vi.mock("../../../_lib/console/cell-preview", () => ({
  CellPreview: () => null,
}));
vi.mock("../../../../../open/_views/cell-view", () => ({
  CellPlacements: () => null,
}));
vi.mock("../../../_lib/console/object-console", () => ({
  InspectorSection: ({ children }: { children: ReactNode }) => <>{children}</>,
  InspectorFact: ({ children }: { children: ReactNode }) => <>{children}</>,
  ObjectConsole: (p: {
    badge?: { kind: string; label: string } | null;
    summary?: ReactNode;
    primary?: ReactNode | ((api: unknown) => ReactNode);
    canvas?: (api: unknown) => ReactNode;
    menu?: Array<{ key: string; label: string; href?: string }>;
    inspector?: Array<{ key: string; label: string }>;
  }) => (
    <div>
      <ol>
        {(p.inspector ?? []).map((tab) => (
          <li key={tab.key} data-tab={tab.key}>
            {tab.label}
          </li>
        ))}
      </ol>
      <p data-badge={p.badge?.kind ?? ""}>{p.badge?.label ?? ""}</p>
      <div data-primary="">
        {typeof p.primary === "function"
          ? p.primary({ openInspector: () => {} })
          : p.primary}
      </div>
      <ul>
        {(p.menu ?? []).map((m) => (
          <li key={m.key} data-menu={m.key} data-href={m.href ?? ""}>
            {m.label}
          </li>
        ))}
      </ul>
      <div data-summary="">{p.summary}</div>
      <div data-canvas="">{p.canvas?.({ openInspector: () => {} })}</div>
    </div>
  ),
}));

import { en as openEn } from "../../../../../open/copy";
import { en } from "./copy";
import { CellConsole } from "./cell-console";
import type { CellRow } from "./cells-model";

const ROW: CellRow = {
  id: `custom:${SPACE}:generated:deal-card`,
  key: "generated:deal-card",
  name: "Deal card",
  description: "Shows a deal.",
  origin: "custom",
  workspaceId: SPACE,
  usage: {
    kind: "counted",
    uses: [{ store: "kind", name: "Deal" }],
    partial: false,
  },
  retirable: true,
};

const draw = (contentKind: string | null = null) =>
  renderToStaticMarkup(
    <CellConsole
      row={ROW}
      back={{
        href: "/building-blocks/cells",
        label: "Cells",
        section: "cells",
      }}
      spaceName={(id) => (id === SPACE ? "Sales" : "Every space")}
      contentKind={contentKind}
      onRetire={() => {}}
    />
  );

const version = (
  n: number,
  state: string,
  reviewProposalId: string | null = null
) => ({
  version: n,
  state,
  reviewProposalId,
  createdAt: "2026-12-07T10:00:00Z",
  name: "Deal card",
  draft: state !== "live" && state !== "superseded",
  approvedFrom: null,
  contentSha256: null,
  createdBy: null,
  proposalId: null,
});

const fill = (s: string, vars: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));

beforeEach(() => {
  h.sites = null;
  h.review = [{ data: { data: {} } }];
  h.role = "owner";
  h.spacesFail = false;
  h.consoleRole = "member";
  h.liveVersion = 2;
  h.versions = [version(3, "in_review", PROPOSAL), version(2, "live")];
});

describe("the cell page's header: the selected version and its next move", () => {
  it("in review, for an owner of the space: the state mark and Approve v3", () => {
    const out = draw();
    expect(out).toContain('data-badge="stale"');
    expect(out).toContain(fill(en["cells.version.state.in_review"], { n: 3 }));
    expect(out).toContain(fill(en["cells.move.approve"], { n: 3 }));
    expect(out).toContain(`data-href="/proposal/${PROPOSAL}"`);
  });

  it("new code saved with no word on its websites: the live version says which is blocked, with Allow beside it", () => {
    h.sites = {
      allowed: [],
      missing: ["https://api.example.org"],
      proposalId: null,
      note: "These websites can receive your deals.",
      contentSha256: "sha",
      mayChange: true,
    };
    const said = "Blocked for this cell: api.example.org";
    // Not under a version in review: its own websites are said by Approve.
    expect(draw()).not.toContain(said);
    h.versions = [version(2, "live")];
    const out = draw();
    expect(out).toContain(said);
    expect(out.split(said)[1]).toMatch(/<button[^>]*>[\s\S]*?Allow/);
  });

  const approveButton = (out: string) =>
    /<button[^>]*>/.exec(
      out.split('data-primary="">')[1]!.split("</div>")[0]!
    )![0];

  it("in review: the websites approving allows are named beside Approve", () => {
    h.review = [
      {
        data: {
          data: {
            keptExternalHosts: ["https://api.example.org"],
            sites: ["https://pictures.example.org"],
            sitesNote: "These websites can receive your deals.",
          },
        },
      },
    ];
    const out = draw();
    expect(out).toContain(
      fill(en["cells.review.sites"], {
        sites: "api.example.org, pictures.example.org",
      })
    );
    expect(out).toContain("These websites can receive your deals.");
    expect(approveButton(out)).not.toMatch(/\sdisabled/);
  });

  it.each([
    ["still being read", { isLoading: true, isSuccess: false }],
    ["could not be read", { isError: true, isSuccess: false }],
  ])("in review: Approve waits while what it allows is %s", (what, state) => {
    h.review = [undefined, state];
    const out = draw();
    expect(approveButton(out)).toMatch(/\sdisabled/);
    expect(out.includes(en["cells.review.unread"])).toBe(
      what === "could not be read"
    );
  });

  it("in review, for an editor: no Approve anywhere, and who can approve is said", () => {
    h.role = "editor";
    const out = draw();
    expect(out).not.toContain(fill(en["cells.move.approve"], { n: 3 }));
    expect(out).not.toContain(fill(en["cells.move.approveNow"], { n: 3 }));
    expect(out).toContain(fill(en["cells.waits.space"], { space: "Sales" }));
  });

  it("the role could not be read: nothing is offered, the page says so with Try again", () => {
    h.spacesFail = true;
    h.consoleRole = "admin";
    const out = draw();
    expect(out).not.toContain(fill(en["cells.move.approve"], { n: 3 }));
    // Curly apostrophes are not escaped by the markup.
    expect(out).toContain(en["cells.waits.unknown"]);
    expect(out).toContain(en["cells.waits.retry"]);
  });

  it("a draft: Send for review; an owner also finds Approve without review in ⋯", () => {
    h.versions = [version(3, "draft"), version(2, "live")];
    const out = draw();
    expect(out).toContain(fill(en["cells.version.state.draft"], { n: 3 }));
    // The move names the version it sends (review round, 8 Dec 2026).
    expect(out).toContain("Send v3 for review");
    expect(out).toContain('data-menu="approve-now"');
    h.role = "editor";
    const asEditor = draw();
    expect(asEditor).toContain("Send v3 for review");
    expect(asEditor).not.toContain('data-menu="approve-now"');
  });

  it("a cell that keeps no version yet: no state invented, its use is its mark", () => {
    h.versions = [];
    h.liveVersion = null;
    const out = draw();
    expect(out).toContain('data-badge="healthy"');
    expect(out).toContain(en["cells.mark.used"]);
    expect(out).not.toContain("for review");
  });
});

describe("the cell page leads with where it is used (design f1979d03, state a)", () => {
  it("Used in · N is the first inspector tab, counted from where it is placed", () => {
    const out = draw();
    const tabs = [...out.matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]);
    expect(tabs).toEqual(["used", "settings", "props"]);
    expect(out).toContain(fill(openEn["cell.placed.count"], { n: 2 }));
    // One noun set: the console and the cell's own page say "Used in".
    expect(out).toContain("Used in · 2");
  });

  it("a live card cell offers Use it for… as its one move, even when it is already used", () => {
    h.consoleRole = "admin";
    h.versions = [version(2, "live")];
    const out = draw("entity-card");
    const primary = out.split('data-primary="">')[1]!.split("</div>")[0]!;
    expect(primary).toContain(en["cells.use.open"]);
    expect(primary).toContain('aria-pressed="false"');
    // A cell made for no kind's part has no such move.
    expect(draw(null)).not.toContain(en["cells.use.open"]);
  });

  it("a member's console never offers to bind it", () => {
    h.versions = [version(2, "live")];
    expect(draw("entity-card")).not.toContain(en["cells.use.open"]);
  });
});
