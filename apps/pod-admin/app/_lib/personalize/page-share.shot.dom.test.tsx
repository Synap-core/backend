// @vitest-environment jsdom
/**
 * Share on a web page somebody wrote, drawn for the screenshot harness (the
 * readme in `app/_lib/__shots__`): the real panel over fixtures, made-up
 * content only. What its buttons do is `open/_views/document-share.dom.test.tsx`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { useEffect, type ReactElement, type ReactNode } from "react";
import { beforeAll, describe, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/open/document/d1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../lib/trpc", async () => {
  const mock = await import("../__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
// The panel is drawn in place: its portal leaves the harness' host.
vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  Popover: (p: { children: ReactNode }) => (
    <div className="flex flex-col items-end gap-2">{p.children}</div>
  ),
  PopoverTrigger: (p: { children: ReactNode }) => <>{p.children}</>,
  PopoverContent: (p: { children: ReactNode; className?: string }) => (
    <div
      className={`flex rounded-2xl bg-content1 shadow-medium ${p.className}`}
    >
      {p.children}
    </div>
  ),
  Modal: (p: { hideCloseButton?: boolean; children: ReactNode }) =>
    p.hideCloseButton ? <>{p.children}</> : null,
  ModalContent: (p: { children: ReactNode }) => (
    <div className="bg-content1">{p.children}</div>
  ),
}));

import { ConsoleLocaleProvider } from "../../../lib/i18n/locale-provider";
import { writtenPage } from "../../open/_views/__tests__/written-page";
import { reads, type FixtureData, type Reads } from "../__shots__/mock-trpc";
import { renderShot } from "../__shots__/shot-harness";
import {
  WithShare,
  openShare,
  type ShareState,
} from "../object/share/share-menu";
import { PageShare } from "./page-share";
import { PdfStep } from "./pdf-step";

const PAGE = "aaaaaaaa-0000-4000-8000-000000000002";
const SAVED = new Date(Date.now() - 5 * 60_000);

const pod = (over: {
  html?: string;
  sending?: FixtureData<"shares.pageSending">;
  publicCopy?: FixtureData<"shares.publicCopy">;
}): Reads => {
  const html = over.html ?? writtenPage();
  return reads()
    .ok("documents.get", {
      document: { id: PAGE, type: "html", title: "Season plan" },
      content: html,
      canShare: false,
    })
    .ok("documents.getAt", {
      document: { title: "Season plan", releasedVersionId: null },
      content: html,
    })
    .ok("documents.exportStatus", { pdfEngine: "ok", keep: "ok" })
    .ok("surfaces.context", {})
    .ok("shares.listPageShares", {
      latestVersion: { id: "v2", number: 2, createdAt: SAVED },
      allowed: true,
      people: [],
      truncated: false,
    })
    .ok("shares.pageSending", {
      partOf: null,
      reads: [],
      versions: {
        newest: { id: "v2", number: 2, createdAt: SAVED, isCurrent: true },
        released: null,
      },
      ...over.sending,
    })
    .ok("shares.publicCopy", {
      availability: "allowed",
      refusal: null,
      workspaceId: "s1",
      canAllowInSpace: false,
      askWho: null,
      publicPagesOn: true,
      publication: null,
      ...over.publicCopy,
    });
};

/** The panel, opened. */
function Opened({ share }: { share: ShareState }) {
  useEffect(() => {
    openShare(share);
    // Once: `share` is a new object each time it draws.
  }, []);
  return (
    <PageShare
      share={share}
      pageId={PAGE}
      made={null}
      workspaceId="s1"
      spaceName="Operations"
    />
  );
}
const Panel = () => (
  <WithShare documentId={PAGE} webPage>
    {(share) => <Opened share={share} />}
  </WithShare>
);

const OFF = { availability: "policy_denies" as const };
const LIVE = {
  live: true,
  publishedAt: new Date(2026, 11, 30, 10),
  hasToken: true,
};
/** Every limit a copy can have, at once. */
const LIMITED = `<html><head><link rel="stylesheet" href="https://fonts.example/a.css"><script src="https://code.example/a.js"></script></head><body><h1>Deals</h1><script>synap.query("entities.list");synap.mutate("entities.update",{id:"${PAGE}"})</script></body></html>`;

const STATES: {
  state: string;
  answers: Reads;
  element?: ReactElement;
  shows: string[];
  /** Words the French drawing must show; drawn at the phone's width. */
  fr: string[];
}[] = [
  {
    state: "at-rest",
    answers: pod({}),
    shows: ["Share with a person", "Sends version 2", "Publish a copy", "PDF"],
    fr: ["Partager avec une personne", "Envoie la version 2"],
  },
  {
    state: "public-off-owner",
    answers: pod({ publicCopy: { ...OFF, canAllowInSpace: true } }),
    shows: [
      "Public copies are off in Operations.",
      "Allow public copies in this space",
    ],
    fr: ["Les copies publiques sont désactivées dans Operations."],
  },
  {
    state: "public-off-other",
    answers: pod({ publicCopy: { ...OFF, askWho: "Ines Marin" } }),
    shows: ["Ines Marin can allow them."],
    fr: ["Ines Marin peut les autoriser."],
  },
  {
    state: "live",
    answers: pod({ publicCopy: { publication: LIVE } }),
    shows: ["Published 30 Dec", "Update the copy", "Stop sharing"],
    fr: ["Mettre à jour la copie", "Arrêter le partage"],
  },
  {
    state: "live-rule-closed",
    answers: pod({
      publicCopy: { ...OFF, canAllowInSpace: true, publication: LIVE },
    }),
    shows: ["Published 30 Dec", "can’t be updated", "Stop sharing"],
    fr: ["ne peut plus être mise à jour", "Arrêter le partage"],
  },
  {
    state: "with-data",
    answers: pod({
      sending: {
        reads: [
          { op: "entities.list", kind: "deal", goesOut: true },
          { op: "views.execute", kind: null, goesOut: true },
          { op: "graph.around", kind: null, goesOut: false },
        ],
      },
    }),
    shows: ["records of the kind “deal”, views", "Left out of a copy"],
    fr: ["les fiches du type « deal », des vues", "Absent de la copie"],
  },
  {
    state: "with-limits",
    answers: pod({ html: LIMITED, sending: { reads: null } }),
    shows: [
      "code from code.example",
      "from fonts.example",
      "without saying which",
      "does nothing in a copy",
      "blanked out",
    ],
    fr: ["code venant de code.example", "ne fait rien dans une copie"],
  },
  {
    state: "newer-than-saved",
    answers: pod({
      sending: {
        versions: {
          newest: { id: "v2", number: 2, createdAt: SAVED, isCurrent: false },
          released: null,
        },
      },
    }),
    shows: ["Sends the page as it is now"],
    fr: ["Envoie la page dans son état actuel"],
  },
  {
    state: "a-look",
    answers: pod({ sending: { partOf: "look" } }),
    shows: ["how something else looks here", "Copy link"],
    fr: ["l’apparence d’un autre élément", "Copier le lien"],
  },
  {
    state: "pdf",
    answers: pod({}),
    element: (
      <div className="flex w-full flex-col rounded-2xl bg-content1 sm:w-[420px]">
        <PdfStep
          pageId={PAGE}
          type="page"
          written
          workspaceId="s1"
          startsAs={null}
          onMake={() => {}}
          onBack={() => {}}
        />
      </div>
    ),
    shows: ["Make the PDF", "before anything in it runs"],
    fr: ["Créer le PDF", "avant que quoi que ce soit"],
  },
];

describe("Share on a web page, drawn", () => {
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
    STATES.flatMap((s) => [
      ...([720, 390] as const).flatMap((width) =>
        (["light", "dark"] as const).map((theme) => ({
          ...s,
          width,
          theme,
          locale: "en" as const,
        }))
      ),
      {
        ...s,
        state: `${s.state}-fr`,
        shows: s.fr,
        width: 390 as const,
        theme: "light" as const,
        locale: "fr" as const,
      },
    ])
  )(
    "$theme $state $width",
    async ({ state, answers, element, shows, locale, width, theme }) => {
      document.documentElement.className = theme;
      window.matchMedia = ((media: string) => ({
        matches: width >= 640,
        media,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
      })) as unknown as typeof window.matchMedia;
      await renderShot({
        screen: "page-share",
        state: `${theme}-${state}`,
        width,
        height: width === 390 ? 1000 : 900,
        locale,
        reads: answers.ok("users.me", { locale }),
        element: (
          <ConsoleLocaleProvider>
            <div className="sm:p-4">{element ?? <Panel />}</div>
          </ConsoleLocaleProvider>
        ),
        shows,
      });
    }
  );
});
