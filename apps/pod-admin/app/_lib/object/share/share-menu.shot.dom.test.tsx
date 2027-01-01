// @vitest-environment jsdom
/**
 * Share on a document and on a view, drawn for the screenshot harness (the
 * readme in `app/_lib/__shots__`): the real button, list and steps over
 * fixtures, made-up content only. A web page's is `personalize/
 * page-share.shot.dom.test.tsx`; what the buttons do is `share-steps.dom.test.tsx`
 * and `view-people.dom.test.tsx`.
 */
import type { ReactElement } from "react";
import { describe, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/open/document/d1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
vi.mock("../../media/use-stored-media", () => ({
  useStoredMedia: () => ({
    status: "ready",
    data: {
      url: "https://pages.example/files/plan.png",
      expiresAt: null,
      mimeType: "image/png",
    },
    podConfigured: true,
    refetch: () => undefined,
  }),
}));
vi.mock("@heroui/react", async (importOriginal) =>
  (await import("../../__shots__/panel-in-place")).panelInPlace(
    await importOriginal()
  )
);

import { ConsoleLocaleProvider } from "../../../../lib/i18n/locale-provider";
import { reads, type FixtureData, type Reads } from "../../__shots__/mock-trpc";
import { Pressed } from "../../__shots__/panel-in-place";
import { renderShot } from "../../__shots__/shot-harness";
import type { StoredMediaRef } from "../../media/stored-media-model";
import { PagePanel } from "../../personalize/page-panel";
import { panelStart } from "../../personalize/personalize-model";
import { exportT } from "../export/copy";
import type { ViewCopyHolder, ViewStanding } from "./person-share-model";
import { ShareMenuView, WithShare, type ShareState } from "./share-menu";

const DOC = "aaaaaaaa-0000-4000-8000-000000000003";
const VIEW = "aaaaaaaa-0000-4000-8000-000000000004";
const LINK = "https://pages.example/d/K7mQ2xR9";
const STOP = "[data-share-stop]";

const doc = (
  over: {
    type?: string;
    canShare?: boolean;
    publicCopy?: FixtureData<"shares.publicCopy">;
  } = {}
): Reads =>
  reads()
    .ok("documents.get", {
      document: {
        id: DOC,
        type: over.type ?? "markdown",
        mimeType: over.type === "file" ? "image/png" : "text/markdown",
        title: "Season plan",
      },
      content: "# Season plan",
      canShare: over.canShare ?? true,
      canEdit: over.canShare ?? true,
    })
    .ok("documents.exportStatus", { pdfEngine: "ok", keep: "ok" })
    .ok("shares.sharedNow", {
      publicLink: !!over.publicCopy?.publication,
      people: null,
    })
    .ok("shares.publicLink", { link: LINK, missing: null })
    .ok("shares.publicCopy", {
      availability: "allowed",
      refusal: null,
      workspaceId: "s1",
      canAllowInSpace: false,
      canTurnOffInSpace: false,
      askWho: null,
      publicPagesOn: true,
      publication: null,
      ...over.publicCopy,
    });
const LIVE = {
  live: true,
  publishedAt: new Date(2026, 11, 28, 10),
  hasToken: true,
  behind: false,
  text: "same" as const,
};
const OLD = { ...LIVE, behind: true, text: "changed" as const };

const HOLDERS: ViewCopyHolder[] = [
  {
    shareId: "ana",
    email: "ana@example.com",
    name: "Ana Example",
    status: "joined",
    sharedAt: new Date(2026, 11, 28, 10),
  },
  {
    shareId: "leo",
    email: "leo@example.com",
    name: null,
    status: "invited",
    sharedAt: new Date(2026, 11, 29, 10),
  },
];
const view = (people: ViewCopyHolder[] = []): Reads =>
  reads().ok("shares.listViewCopies", { people, truncated: false });

const COPY = {
  rows: 42,
  more: false,
  columns: [
    { key: "title", label: "Title", core: "title" as const },
    { key: "stage", label: "Stage", core: null },
    { key: "budget", label: "Budget", core: null },
  ],
  leftOut: ["Company"],
};

const nothing = () => undefined;

type Over = (share: ShareState) => ShareState;
/** A moment of a press, which the drawing cannot wait for. */
const Bar = ({
  of,
  file = null,
  at = [],
  over = (share) => share,
  closed = false,
}: {
  of: "document" | "view";
  file?: StoredMediaRef | null;
  at?: readonly string[];
  over?: Over;
  closed?: boolean;
}) => (
  <WithShare
    documentId={of === "document" ? DOC : null}
    file={file}
    subject={
      of === "view" ? { resourceType: "view", resourceId: VIEW } : undefined
    }
  >
    {(share) => (
      <div data-shot-window="" className="flex justify-end">
        <ShareMenuView
          share={over(share)}
          link={`https://pod.example/open/${of}/x`}
          documentId={of === "document" ? DOC : null}
        />
        {!closed && <Pressed at={["[data-shot-window] button", ...at]} />}
      </div>
    )}
  </WithShare>
);

const asked =
  (email: string, standing: ViewStanding): Over =>
  (share) => ({
    ...share,
    person: share.person && {
      ...share.person,
      email,
      standing: { state: "read", standing },
    },
  });

const STATES: {
  state: string;
  answers: Reads;
  element: ReactElement;
  shows: string[];
  /** Words the French drawing must show. */
  fr: string[];
}[] = [
  {
    state: "50-document-button",
    answers: doc({ publicCopy: { publication: LIVE } }),
    element: <Bar of="document" closed />,
    shows: ["Share"],
    fr: ["Partager"],
  },
  {
    state: "51-document",
    answers: doc(),
    element: <Bar of="document" />,
    shows: ["Public link", "Download a copy", "Copy link for your team"],
    fr: ["Lien public", "Télécharger une copie"],
  },
  {
    state: "52-document-link",
    answers: doc({
      publicCopy: { publication: OLD },
    }),
    element: <Bar of="document" />,
    shows: ["Shared now", "Shows an older version"],
    fr: ["Montre une version plus ancienne"],
  },
  {
    state: "53-document-not-read",
    answers: doc().failed("shares.publicCopy").failed("shares.sharedNow"),
    element: <Bar of="document" />,
    shows: ["Couldn’t check whether this has a public link.", "Try again"],
    fr: ["Impossible de vérifier s’il y a un lien public ici."],
  },
  {
    state: "54-document-reader",
    answers: doc({ canShare: false }),
    element: <Bar of="document" />,
    shows: ["Only people who can edit this document"],
    fr: ["Lien public"],
  },
  {
    state: "55-file",
    answers: doc({ type: "file" }),
    element: (
      <Bar
        of="document"
        file={{ via: "stored", documentId: DOC, mime: "image/png" }}
      />
    ),
    shows: ["Download", "Copy link for your team"],
    fr: ["Télécharger", "Copier le lien pour votre équipe"],
  },
  {
    state: "56-document-create",
    answers: doc(),
    element: <Bar of="document" at={["public"]} />,
    shows: ["can read a copy of this text", "Create link"],
    fr: ["peut lire une copie de ce texte", "Créer le lien"],
  },
  {
    state: "57-document-link-step",
    answers: doc({ publicCopy: { publication: LIVE } }),
    element: <Bar of="document" at={["public"]} />,
    shows: ["The link shows the text as it is now.", "Copy link"],
    fr: ["Le lien montre le texte tel qu’il est maintenant."],
  },
  {
    state: "57b-document-link-not-compared",
    answers: doc({ publicCopy: { publication: { ...LIVE, text: "unread" } } }),
    element: <Bar of="document" at={["public"]} />,
    shows: ["Couldn’t check whether the text changed since.", "Try again"],
    fr: ["Impossible de vérifier si le texte a changé depuis."],
  },
  {
    state: "57c-document-link-release",
    answers: doc({ publicCopy: { publication: { ...LIVE, text: "release" } } }),
    element: <Bar of="document" at={["public"]} />,
    shows: ["The link shows this document’s release."],
    fr: ["Le lien montre la version publiée de ce document."],
  },
  {
    state: "58-document-link-old",
    answers: doc({
      publicCopy: { publication: OLD },
    }),
    element: <Bar of="document" at={["public"]} />,
    shows: ["The text changed since you shared it.", "Update"],
    fr: ["Le texte a changé"],
  },
  {
    state: "59-document-download",
    answers: doc(),
    element: <Bar of="document" at={["download"]} />,
    shows: ["PDF", "Markdown (.md)", "Print"],
    fr: ["Markdown"],
  },
  {
    state: "60-in-the-page-panel",
    answers: doc({ publicCopy: { publication: LIVE } }),
    element: (
      <WithShare documentId={DOC}>
        {(share) => (
          <div className="ms-auto flex w-full max-w-[560px] rounded-2xl bg-content1 shadow-medium">
            <PagePanel
              state={{ ...panelStart(null), step: "document" }}
              onMove={nothing}
              onSave={nothing}
              onClose={nothing}
              onFull={nothing}
              documentId={DOC}
              title="Season plan"
              workspaceId="s1"
              spaceName="Operations"
              documentShare={share}
              made={{ pages: [], failed: false, retry: nothing }}
            />
          </div>
        )}
      </WithShare>
    ),
    shows: ["Share the document as it is", "Anyone with the link"],
    fr: ["Toute personne qui a le lien"],
  },
  {
    state: "70-view",
    answers: view(),
    element: <Bar of="view" />,
    shows: ["Invite someone", "Copy link for your team"],
    fr: ["Inviter une personne"],
  },
  {
    state: "71-view-people",
    answers: view(HOLDERS),
    element: <Bar of="view" />,
    shows: ["Shared now", "Ana Example", "Copy of", "Invite someone else"],
    fr: ["Copie du"],
  },
  {
    state: "72-view-not-read",
    answers: reads().failed("shares.listViewCopies"),
    element: <Bar of="view" />,
    shows: ["Couldn’t check who has a copy of this view.", "Try again"],
    fr: ["Réessayer"],
  },
  {
    state: "73-view-not-allowed",
    answers: view(),
    element: (
      <Bar
        of="view"
        over={(share) => ({
          ...share,
          person: share.person && {
            ...share.person,
            copies: { state: "refused" },
          },
        })}
      />
    ),
    shows: ["Only the view’s owner"],
    fr: ["Inviter une personne"],
  },
  {
    state: "74-view-invite",
    answers: view(),
    element: <Bar of="view" at={["invite"]} />,
    shows: ["Someone on your team here sees the live view."],
    fr: ["Une personne de votre équipe ici voit la vue en direct."],
  },
  {
    state: "75-view-outsider",
    answers: view(),
    element: (
      <Bar
        of="view"
        at={["invite"]}
        over={asked("zoe@example.com", {
          mode: "copy",
          here: false,
          copy: COPY,
        })}
      />
    ),
    shows: ["is not on your team here", "Rows: 42.", "Send a copy"],
    fr: ["Envoyer une copie"],
  },
  {
    state: "76-view-teammate",
    answers: view(),
    element: (
      <Bar
        of="view"
        at={["invite"]}
        over={asked("max@example.com", {
          mode: "live",
          rows: { seen: 38, of: 42, more: false },
        })}
      />
    ),
    shows: ["they see the live view", "38 of the 42 rows", "Copy link"],
    fr: ["Copier le lien"],
  },
  {
    state: "77-view-teammate-not-in-space",
    answers: view(),
    element: (
      <Bar
        of="view"
        at={["invite"]}
        over={asked("max@example.com", {
          mode: "live_blocked",
          copy: COPY,
          space: { id: "w1", name: "Sales" },
          add: { userId: "u1" },
          admins: [],
        })}
      />
    ),
    shows: ["the Viewer role in Sales", "Add to Sales as Viewer"],
    fr: ["le rôle Lecteur dans Sales"],
  },
  {
    state: "78-view-person",
    answers: view(HOLDERS),
    element: <Bar of="view" at={["ana"]} />,
    shows: ["They have the view as it was on", "Copy their link"],
    fr: ["Copier son lien"],
  },
  {
    state: "79-view-person-no-email",
    answers: view(HOLDERS),
    element: (
      <Bar
        of="view"
        at={["leo"]}
        over={(share) => ({
          ...share,
          person: share.person && {
            ...share.person,
            links: [
              {
                viewId: VIEW,
                email: "leo@example.com",
                url: "https://pages.example/invite/abc",
              },
            ],
            outcome: {
              kind: "copyLink",
              email: "leo@example.com",
              words: exportT()("share.page.copyLink", {
                email: "leo@example.com",
                mail: exportT()("share.page.mail.no_mailer"),
              }),
            },
          },
        })}
      />
    ),
    shows: ["copy this link and send it yourself", "Copy their link"],
    fr: ["Copier son lien"],
  },
  {
    state: "80-view-person-stop",
    answers: view(HOLDERS),
    element: <Bar of="view" at={["ana", STOP]} />,
    shows: ["Stop sharing with Ana Example?", "can’t open their copy"],
    fr: ["ne pourra plus ouvrir sa copie"],
  },
];

describe("Share on a document and a view, drawn", () => {
  it.each(
    STATES.flatMap((s) => [
      ...([1300, 390] as const).map((width) => ({
        ...s,
        width,
        locale: "en" as const,
      })),
      {
        ...s,
        state: `${s.state}-fr`,
        shows: s.fr,
        width: 390 as const,
        locale: "fr" as const,
      },
    ])
  )("$state $width", async (drawn) => {
    const { state, answers, element, shows, locale, width } = drawn;
    window.matchMedia = ((media: string) => ({
      matches: width >= 640,
      media,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    await renderShot({
      screen: "share-menu",
      state,
      width,
      height: width === 390 ? 844 : 620,
      locale,
      reads: answers.ok("users.me", { locale }),
      element: (
        <ConsoleLocaleProvider>
          <div className="p-3">{element}</div>
        </ConsoleLocaleProvider>
      ),
      shows,
    });
  });
});
