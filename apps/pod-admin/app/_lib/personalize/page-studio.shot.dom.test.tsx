// @vitest-environment jsdom
/**
 * The full page of the Page button, drawn for the screenshot harness (the
 * readme in `app/_lib/__shots__`): each type on a wide window, and a phone at
 * rest and with its settings open. Made-up content only. The modal is drawn in
 * place (its portal leaves the harness' host); the preview is the real frame.
 * Without `SHOTS_OUT` it proves each state says what it is.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, it, vi } from "vitest";
import { useEffect, type ReactNode } from "react";

let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/open/document/d1",
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock("../../../lib/trpc", async () => {
  const mock = await import("../__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  Modal: (p: { isOpen: boolean; children: ReactNode }) =>
    p.isOpen ? <>{p.children}</> : null,
  ModalContent: (p: { children: ReactNode }) => (
    <div className="fixed inset-0 z-50 bg-background">{p.children}</div>
  ),
}));

import { reads } from "../__shots__/mock-trpc";
import { renderShot } from "../__shots__/shot-harness";
import { PageMenu } from "./page-door";

const DOC = "aaaaaaaa-0000-4000-8000-000000000001";
const TEXT = `The harbour repair is on time. This note says where it stands.

## Where we are

The north pier is closed and the new beams are in.

| Part | Planned | Done |
| --- | --- | --- |
| Beams | 40 | 31 |
| Deck | 120 m | 45 m |

## What we learned

- Order timber in spring
- Two small crews beat one large one

> The tide sets the calendar, not the plan.

## What comes next

Finish the deck before the autumn storms, then open the pier to boats.

## Who decides

The harbour council, in its next meeting.
`;

const answers = () =>
  reads()
    .ok("documents.get", {
      document: { id: DOC, type: "markdown", title: "Harbour repair review" },
      content: TEXT,
      canShare: true,
    })
    .ok("documents.pageVariables", {
      owner: "Ines Marin",
      date: "2026-12-26T10:00:00Z",
    })
    .ok("documents.madePages", { pages: [], truncated: false })
    .ok("documents.exportStatus", { pdfEngine: "ok", keep: "ok" })
    .ok("preferences.pageTemplates", { templates: [] })
    .ok("surfaces.context", {});

/** Presses a button once the page is drawn. */
function Pressed({ name, children }: { name: string; children: ReactNode }) {
  useEffect(() => {
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent === name)
      ?.click();
  }, [name]);
  return children;
}

describe("the full page, drawn", () => {
  // The frame copies the console's tokens from its stylesheets.
  beforeAll(() => {
    const style = document.createElement("style");
    style.textContent = readFileSync(
      // Not `new URL(…css, import.meta.url)`: the bundler makes that an asset.
      join(dirname(fileURLToPath(import.meta.url)), "../../synap-tokens.css"),
      "utf8"
    )
      .replaceAll(":root", ":root, body")
      .replaceAll(".light", ".light body")
      .replaceAll(".dark", ".dark body");
    document.head.append(style);
  });

  it.each(
    [
      { state: "page", make: "page.report", width: 1440, shows: ["Width"] },
      {
        state: "slides",
        make: "slides.pitch",
        width: 1440,
        shows: ["Slide size"],
      },
      { state: "memo", make: "page.memo", width: 1440, shows: ["Cover"] },
      {
        state: "phone",
        make: "slides.status",
        width: 390,
        shows: ["Settings"],
      },
      {
        state: "phone-settings",
        make: "page.report",
        width: 390,
        press: "Settings",
        shows: ["Width"],
      },
    ].flatMap((shot) =>
      // The frame copies the theme's own values, so each theme is drawn apart:
      // `shots.sh`, then `THEME=dark shots.sh` for the `dark-` ones.
      (["light", "dark"] as const).map((theme) => ({ ...shot, theme }))
    )
  )("$theme $state", async ({ state, make, width, press, shows, theme }) => {
    document.documentElement.className = theme;
    window.matchMedia = ((media: string) => ({
      matches: width >= 1024,
      media,
      // (The animation library's older names for the same.)
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    search = `make=${make}`;
    const door = (
      <PageMenu
        documentId={DOC}
        title="Harbour repair review"
        workspaceId={null}
        spaceName={null}
      />
    );
    await renderShot({
      screen: "page-studio",
      state: `${theme}-${state}`,
      width,
      height: width < 600 ? 844 : 900,
      reads: answers(),
      element: press ? <Pressed name={press}>{door}</Pressed> : door,
      shows: ["Harbour repair review", "Save", ...shows],
    });
  });
});

// Run beside the rules taken out; not kept.
