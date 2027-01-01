// @vitest-environment jsdom
/**
 * The document switch on the real document page, drawn for the screenshot
 * harness (the readme in `app/_lib/__shots__`). Made-up content only. The
 * menu is drawn in place, open: its portal leaves the harness' host. Without
 * `SHOTS_OUT` it proves each state says what it is.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";

const drawn = vi.hoisted(() => ({
  open: false,
  /** The bar's ⋯, open. */
  more: false,
  /** How the document is looked at (`useState("read")`, its only such state). */
  mode: "read",
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (init: unknown) =>
      actual.useState(init === "read" ? drawn.mode : init),
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/open/document/d1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../lib/trpc", async () => {
  const mock = await import("../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
// Read from a nested router, which the fake client does not answer.
vi.mock("../../_lib/object/time/version-column", () => ({
  DocumentColumn: () => null,
}));
vi.mock(
  "../../_lib/object/time/use-document-versions",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useCanRelease: () => ({ can: false }),
  })
);
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  return {
    ...real,
    Dropdown: (p: { children: ReactNode }) => (
      <span className="relative inline-flex shrink-0">{p.children}</span>
    ),
    DropdownTrigger: (p: { children: ReactNode }) => <>{p.children}</>,
    Popover: (p: { children: ReactNode }) => (
      <span className="relative inline-flex shrink-0">{p.children}</span>
    ),
    PopoverTrigger: (p: { children: ReactNode }) => <>{p.children}</>,
    // The bar's ⋯ alone: Share's panel has its own pictures.
    PopoverContent: (p: { children: ReactNode; className?: string }) =>
      drawn.more && p.className?.includes("min-w-[260px]") ? (
        <div
          className={`absolute right-0 top-full z-50 mt-2 rounded-large bg-content1 shadow-medium ${p.className}`}
        >
          {p.children}
        </div>
      ) : null,
    DropdownMenu: (p: Parameters<typeof real.Menu>[0]) =>
      drawn.open ? (
        <div className="absolute left-0 top-full z-50 mt-2 rounded-large bg-content1 p-1 shadow-medium">
          <real.Menu {...p} />
        </div>
      ) : null,
  };
});

import { reads } from "../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../_lib/__shots__/shot-harness";
import { defaultRecipe } from "../../_lib/object/content/made-page";
import { DocumentView } from "./document-view";

const DOC = "aaaaaaaa-0000-4000-8000-000000000001";
const DECK = "aaaaaaaa-0000-4000-8000-000000000002";
const TEXT = `# Harbour repair

The harbour repair is on time. This note says where it stands.

## Where we are

The north pier is closed and the new beams are in.
`;
const SLIDE = `<!doctype html><html><body style="margin:0;font-family:sans-serif;background:#fff;color:#111"><div style="display:grid;place-content:center;height:420px;text-align:center"><h1>Harbour repair</h1><p>The north pier is closed and the new beams are in.</p></div></body></html>`;
const when = new Date("2026-12-26T10:00:00Z");
const page = (
  pageId: string,
  type: "page" | "slides",
  over: Record<string, unknown> = {}
) => ({
  pageId,
  recipe: defaultRecipe(type),
  mine: true,
  public: "off" as "off" | "live",
  pdf: false,
  changedAt: when,
  ...over,
});
const PAGES = [
  page(DECK, "slides", { public: "live" }),
  page("p2", "page"),
  page("p3", "page", {
    recipe: { ...defaultRecipe("page"), template: "memo" },
    mine: false,
  }),
];
const MANY = [
  ...PAGES,
  ...["update", "onepager", "brief", "blank"].map((template, i) =>
    page(`m${i}`, "page", {
      recipe: { ...defaultRecipe("page"), template },
    })
  ),
];

type On = "document" | "deck" | "page";
const idOf = { document: DOC, deck: DECK, page: "p2" };
const answers = (on: On, pages: typeof PAGES) =>
  reads()
    .ok("documents.get", {
      document: {
        id: idOf[on],
        title: "Harbour repair",
        type: on === "document" ? "markdown" : "html",
        size: 10,
        workspaceId: null,
        storageKey: "k",
        storageUrl: null,
        updatedAt: when,
      },
      content: on === "document" ? TEXT : SLIDE,
      canEdit: true,
    } as never)
    .ok("documents.madePages", { pages, truncated: false } as never)
    // What Share's button shows: the page's public link, as `pages` has it.
    .ok("shares.sharedNow", {
      publicLink: pages.some(
        (p) => p.pageId === idOf[on] && p.public === "live"
      ),
      people: 0,
    })
    .ok(
      "documents.pageSource",
      (on === "document"
        ? { madeFrom: null }
        : {
            madeFrom: {
              documentId: DOC,
              revision: 2,
              recipe: defaultRecipe(on === "page" ? "page" : "slides"),
              lang: "en",
              paper: null,
            },
            source: { id: DOC, title: "Harbour repair", revision: 2 },
            mine: true,
            changed: false,
          }) as never
    )
    .ok("proposals.list", {
      items: [],
      pagination: { hasMore: false },
    } as never)
    .ok("renderers.status", {
      bundle: {
        slug: "synap",
        version: "1",
        setSha256: "s",
        reactVersion: "19",
      },
      defaults: { slides: "slides" },
      installed: [
        {
          key: "cell:synap:slides",
          runtime: "frame",
          contentKind: "document",
          viewTypes: [],
        },
      ],
    } as never)
    .loading("documents.pageVariables")
    .loading("documents.exportStatus")
    .loading("surfaces.context")
    .loading("users.me")
    .loading("sync.getStatus")
    .loading("shares.listPageShares")
    .loading("shares.publicCopy")
    .loading("preferences.pageTemplates")
    // No look was chosen for it: the page waits for that answer.
    .ok("profiles.getEffectiveRenderers", {} as never)
    .loading("widgetDefinitions.listMeta")
    .ok("workspaces.list", [] as never);

const STATES: {
  state: string;
  more?: boolean;
  mode?: string;
  open: boolean;
  on: On;
  pages: typeof PAGES;
  shows: string[];
}[] = [
  {
    state: "document-one",
    open: false,
    on: "document",
    pages: PAGES.slice(0, 1),
    shows: ["Document", "Slides"],
  },
  {
    state: "document-several",
    open: false,
    on: "document",
    pages: PAGES,
    shows: ["Document", "Slides"],
  },
  {
    state: "slides-one",
    open: false,
    on: "deck",
    pages: PAGES.slice(0, 1),
    shows: ["Slides", "Edit", "Share"],
  },
  {
    state: "slides-several",
    open: false,
    on: "deck",
    pages: PAGES,
    shows: ["Slides", "Edit", "Share"],
  },
  {
    state: "page-several",
    open: false,
    on: "page",
    pages: PAGES,
    shows: ["Document", "Page", "Share"],
  },
  {
    state: "slides-open",
    open: true,
    on: "deck",
    pages: PAGES,
    shows: ["open now", "Made by someone else"],
  },
  {
    state: "document-open",
    open: true,
    on: "document",
    pages: PAGES,
    shows: ["Slides · Pitch"],
  },
  {
    state: "document-many",
    open: true,
    on: "document",
    pages: MANY,
    shows: ["Show all 7"],
  },
  {
    state: "document-none",
    open: true,
    on: "document",
    pages: [],
    shows: ["Make a page or slides"],
  },
];

for (const [on, mode, more] of [
  ["deck", "read", true],
  ["deck", "source", false],
  ["deck", "source", true],
  ["document", "source", false],
] as const)
  STATES.push({
    state: `${on}-${mode}${more ? "-menu" : ""}`,
    open: false,
    on,
    mode,
    more,
    pages: PAGES,
    shows:
      mode === "source"
        ? ["Back to reading"]
        : ["View source", "Edit", "Share"],
  });

describe("the document switch, drawn", () => {
  // The frame copies the console's tokens from its stylesheets.
  beforeAll(() => {
    const style = document.createElement("style");
    style.textContent = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../synap-tokens.css"),
      "utf8"
    )
      .replaceAll(":root", ":root, body")
      .replaceAll(".light", ".light body")
      .replaceAll(".dark", ".dark body");
    document.head.append(style);
  });

  it.each(
    STATES.flatMap((state) =>
      ([1300, 390] as const).flatMap((width) =>
        (["light", "dark"] as const).map((theme) => ({
          ...state,
          width,
          theme,
        }))
      )
    )
  )(
    "$theme $state $width",
    async ({ state, open, more, mode, on, pages, shows, width, theme }) => {
      drawn.open = open;
      drawn.more = more ?? false;
      drawn.mode = mode ?? "read";
      document.documentElement.className = theme;
      window.matchMedia = ((media: string) => ({
        matches: width >= 640,
        media,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
      })) as unknown as typeof window.matchMedia;
      const element: ReactElement = <DocumentView id={idOf[on]} />;
      await renderShot({
        screen: "document-switch",
        state: `${theme}-${state}`,
        width,
        height: width === 390 ? 700 : 560,
        reads: answers(on, pages),
        element,
        shows,
      });
    }
  );
});

// Run beside the rules taken out; not kept.
