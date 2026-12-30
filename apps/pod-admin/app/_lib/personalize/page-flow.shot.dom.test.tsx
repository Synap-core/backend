// @vitest-environment jsdom
/**
 * The Page panel's steps, and Share on the page they lead to, drawn for the
 * screenshot harness (the readme in `app/_lib/__shots__`). Made-up content
 * only. The popover is drawn in place, at the panel's width: its portal leaves
 * the harness' host. The full page has its own file
 * (`page-studio.shot.dom.test.tsx`). Without `SHOTS_OUT` it proves each step
 * says what it is.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, it, vi } from "vitest";
import { useReducer, type ReactElement, type ReactNode } from "react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/open/document/d1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../lib/trpc", async () => {
  const mock = await import("../__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  Popover: (p: { children: ReactNode }) => (
    <div className="flex flex-col items-end gap-2">{p.children}</div>
  ),
  PopoverTrigger: (p: { children: ReactNode }) => <>{p.children}</>,
  PopoverContent: (p: { children: ReactNode; className?: string }) => (
    <Box className={p.className}>{p.children}</Box>
  ),
  // The phone's sheet, open; a frame's own full-screen view stays closed.
  Modal: (p: { hideCloseButton?: boolean; children: ReactNode }) =>
    p.hideCloseButton ? <>{p.children}</> : null,
  ModalContent: (p: { children: ReactNode }) => (
    <div className="bg-content1">{p.children}</div>
  ),
}));

import { reads } from "../__shots__/mock-trpc";
import { renderShot } from "../__shots__/shot-harness";
import { defaultRecipe } from "../object/content/made-page";
import { WithShare } from "../object/share/share-menu";
import { PageShare as SharePanel } from "./page-share";
import { PagePanel } from "./page-panel";
import { PdfStep } from "./pdf-step";
import {
  PANEL_START,
  panelMove,
  type MadePage,
  type PanelMove,
} from "./personalize-model";

/** Beside its button on a wide window; the whole phone. */
const Box = ({
  children,
  className = "w-[560px]",
}: {
  children: ReactNode;
  className?: string;
}) => (
  <div
    className={`flex bg-content1 max-sm:h-dvh max-sm:!w-full max-sm:flex-col sm:max-h-[calc(100dvh-5rem)] sm:rounded-2xl sm:shadow-medium ${className}`}
  >
    {children}
  </div>
);

const DOC = "aaaaaaaa-0000-4000-8000-000000000001";
const PAGE = "aaaaaaaa-0000-4000-8000-000000000002";
const TEXT = `The harbour repair is on time. This note says where it stands.

## Where we are

The north pier is closed and the new beams are in.

## What comes next

Finish the deck before the autumn storms, then open the pier to boats.
`;
const PAGES: MadePage[] = [
  {
    pageId: PAGE,
    recipe: defaultRecipe("page"),
    mine: true,
    public: "live",
    pdf: false,
    changedAt: new Date("2026-12-26T10:00:00Z"),
  },
  {
    pageId: "p2",
    recipe: defaultRecipe("slides"),
    mine: true,
    public: "off",
    pdf: false,
    changedAt: new Date("2026-12-26T10:00:00Z"),
  },
  {
    pageId: "p3",
    recipe: { ...defaultRecipe("page"), template: "memo" },
    mine: false,
    public: "off",
    pdf: true,
    changedAt: new Date("2026-12-26T10:00:00Z"),
  },
];

/** The page as the pod holds it. */
const STORED = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font-family:var(--synap-font-body);line-height:1.6}h1,h2{font-family:var(--synap-font-heading)}</style></head><body><main><header class="cover"><p class="eyebrow">Report</p><h1>Harbour repair review</h1></header><section><p>The harbour repair is on time. This note says where it stands.</p></section><section><h2>Where we are</h2><p>The north pier is closed and the new beams are in.</p></section><section><h2>What comes next</h2><p>Finish the deck before the autumn storms, then open the pier to boats.</p></section></main></body></html>`;

const answers = () =>
  reads()
    .ok("documents.get", {
      document: { id: DOC, type: "markdown", title: "Harbour repair review" },
      content: TEXT,
      canShare: true,
    })
    .ok("documents.getAt", {
      document: { title: "Harbour repair review", releasedVersionId: null },
      content: STORED,
    })
    .ok("documents.pageVariables", {
      owner: "Ines Marin",
      date: "2026-12-26T10:00:00Z",
    })
    .ok("documents.madePages", { pages: PAGES, truncated: false })
    .ok("documents.exportStatus", { pdfEngine: "ok", keep: "ok" })
    .ok("preferences.pageTemplates", { templates: [] })
    .ok("surfaces.context", {})
    .ok("shares.pageSending", {
      partOf: null,
      reads: [],
      pageFingerprint: "f1",
      versions: {
        revision: 1,
        newest: {
          id: "v1",
          number: 1,
          createdAt: new Date("2026-12-26T10:00:00Z"),
          isCurrent: true,
        },
        released: null,
      },
    })
    .loading("shares.publicCopy")
    .loading("shares.listPageShares");

/** The panel after these moves. */
function Panel({ moves, pages }: { moves: PanelMove[]; pages: MadePage[] }) {
  const [state, move] = useReducer(
    panelMove,
    moves.reduce(panelMove, PANEL_START)
  );
  return (
    <WithShare documentId={DOC}>
      {(share) => (
        <Box>
          <PagePanel
            state={state}
            onMove={move}
            onSave={() => {}}
            onClose={() => {}}
            onFull={() => {}}
            documentId={DOC}
            title="Harbour repair review"
            workspaceId="s1"
            spaceName="Harbour"
            documentShare={share}
            made={{ pages, failed: false, retry: () => {} }}
          />
        </Box>
      )}
    </WithShare>
  );
}

const PageShare = () => (
  <WithShare documentId={PAGE} webPage>
    {(share) => (
      <SharePanel
        share={share}
        pageId={PAGE}
        made={{ sourceId: DOC, recipe: defaultRecipe("page"), paper: null }}
        workspaceId="s1"
        spaceName="Harbour"
      />
    )}
  </WithShare>
);

/** The page as the pod stores it, on the paper chosen for its PDF. */
const Pdf = () => (
  <Box className="w-[420px]">
    <div className="flex w-full flex-1 flex-col">
      <PdfStep
        pageId={PAGE}
        type="page"
        workspaceId="s1"
        startsAs={null}
        onMake={() => {}}
        onBack={() => {}}
      />
    </div>
  </Box>
);

const STEPS: {
  state: string;
  element: ReactElement;
  shows: string[];
}[] = [
  {
    state: "its-pages",
    element: <Panel moves={[]} pages={PAGES} />,
    shows: ["Make another", "Update", "Made by someone else"],
  },
  {
    state: "choose",
    element: <Panel moves={[{ do: "choose" }]} pages={[]} />,
    shows: ["Step 1 of 2", "Preview", "Share the document as it is"],
  },
  {
    state: "choose-slides",
    element: (
      <Panel
        moves={[{ do: "choose" }, { do: "type", type: "slides" }]}
        pages={[]}
      />
    ),
    shows: ["Pitch", "Recap"],
  },
  {
    state: "preview-slides",
    element: (
      <Panel
        moves={[{ do: "preview" }, { do: "type", type: "slides" }]}
        pages={[]}
      />
    ),
    shows: ["Speaker notes", "Save"],
  },
  {
    state: "preview",
    element: <Panel moves={[{ do: "preview" }]} pages={[]} />,
    shows: ["Step 2 of 2", "Enlarge", "Save"],
  },
  {
    state: "changed-by-hand",
    element: (
      <Panel
        moves={[
          { do: "save", pageId: PAGE },
          { do: "notSaved", why: "edited" },
        ]}
        pages={PAGES}
      />
    ),
    shows: ["Replace the changes"],
  },
  {
    state: "share-on-the-page",
    element: <PageShare />,
    shows: ["Who can see it now", "Copy link", "Download a copy"],
  },
  {
    state: "pdf",
    element: <Pdf />,
    shows: ["Make the PDF", "Margins", "Header"],
  },
];

describe("the guided flow, drawn", () => {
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
    STEPS.flatMap((step) =>
      ([720, 390] as const).flatMap((width) =>
        (["light", "dark"] as const).map((theme) => ({ ...step, width, theme }))
      )
    )
  )("$theme $state $width", async ({ state, element, shows, width, theme }) => {
    document.documentElement.className = theme;
    window.matchMedia = ((media: string) => ({
      matches: width >= 640,
      media,
      // (The animation library's older names for the same.)
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    await renderShot({
      screen: "page-flow",
      state: `${theme}-${state}`,
      width,
      height: width === 390 ? 844 : 900,
      reads: answers(),
      element: <div className="sm:p-4">{element}</div>,
      shows,
    });
  });
});
