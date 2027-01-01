// @vitest-environment jsdom
/**
 * Share on a web page somebody wrote, drawn for the screenshot harness (the
 * readme in `app/_lib/__shots__`): the real panel over fixtures, made-up
 * content only. One drawing per state of the list and of each step. What its
 * buttons do is `open/_views/document-share.dom.test.tsx`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, useEffect, type ReactElement, type ReactNode } from "react";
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
// Beside its button the panel is drawn in place (its portal, and its measured
// position, leave the harness' host); the phone's sheet is HeroUI's own.
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const { cloneElement, createContext, useContext } = await import("react");
  const Panel = createContext({ isOpen: false, open: () => {} });
  return {
    ...real,
    Popover: (p: {
      isOpen: boolean;
      onOpenChange: (open: boolean) => void;
      children: ReactNode;
    }) => (
      <Panel value={{ isOpen: p.isOpen, open: () => p.onOpenChange(true) }}>
        <div className="flex flex-col items-end gap-2">{p.children}</div>
      </Panel>
    ),
    PopoverTrigger: (p: { children: ReactElement }) =>
      cloneElement(p.children as ReactElement<{ onPress: () => void }>, {
        onPress: useContext(Panel).open,
      }),
    PopoverContent: (p: { children: ReactNode; className?: string }) =>
      useContext(Panel).isOpen ? (
        <div
          className={`flex rounded-2xl bg-content1 shadow-medium ${p.className}`}
        >
          {p.children}
        </div>
      ) : null,
    Modal: (p: Parameters<typeof real.Modal>[0]) => (
      <real.Modal
        {...p}
        disableAnimation
        portalContainer={
          document.querySelector<HTMLElement>("[data-shot-window]") ?? undefined
        }
      />
    ),
  };
});

import { ConsoleLocaleProvider } from "../../../lib/i18n/locale-provider";
import { writtenPage } from "../../open/_views/__tests__/written-page";
import { reads, type FixtureData, type Reads } from "../__shots__/mock-trpc";
import { renderShot } from "../__shots__/shot-harness";
import { exportT } from "../object/export/copy";
import { WithShare, type ShareState } from "../object/share/share-menu";
import { PageShare } from "./page-share";

const PAGE = "aaaaaaaa-0000-4000-8000-000000000002";
const SAVED = new Date(Date.now() - 5 * 60_000);

type Person = NonNullable<
  FixtureData<"shares.listPageShares">["people"]
>[number];
const READY = {
  kind: "ready" as const,
  fileEntityId: "f1",
  title: "Season plan",
};
const LINK = "https://pages.example/d/K7mQ2xR9";

const pod = (
  over: {
    html?: string;
    sending?: FixtureData<"shares.pageSending">;
    publicCopy?: FixtureData<"shares.publicCopy">;
    link?: FixtureData<"shares.publicLink">;
    people?: Person[];
    allowed?: boolean;
  } = {}
): Reads => {
  const html = over.html ?? writtenPage();
  return reads()
    .ok("documents.get", {
      document: { id: PAGE, type: "html", title: "Season plan" },
      content: html,
      canShare: false,
    })
    .ok("documents.exportStatus", { pdfEngine: "ok", keep: "ok" })
    .ok("shares.sharedNow", {
      publicLink: !!over.publicCopy?.publication,
      people: over.people?.length ?? 0,
    })
    .ok("shares.listPageShares", {
      latestVersion: { id: "v2", number: 2, createdAt: SAVED },
      allowed: over.allowed ?? true,
      people: over.people ?? [],
      truncated: false,
    })
    .ok("shares.pageSending", {
      partOf: null,
      reads: [],
      pageFingerprint: "f1",
      versions: {
        revision: 1,
        newest: { id: "v2", number: 2, createdAt: SAVED, isCurrent: true },
        released: null,
      },
      ...over.sending,
    })
    .ok("shares.publicLink", over.link ?? { link: LINK, missing: null })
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
};

/** Presses each in turn, a row by its name (`data-share-row`) or by selector. */
function Pressed({ at }: { at: readonly string[] }) {
  useEffect(() => {
    let stopped = false;
    void (async () => {
      for (const what of at) {
        const found = () =>
          document.querySelector<HTMLElement>(
            /^[a-z0-9-]+$/i.test(what) ? `[data-share-row="${what}"]` : what
          );
        for (let i = 0; i < 30 && !found() && !stopped; i++)
          await new Promise((r) => setTimeout(r, 2));
        if (stopped) return;
        await act(async () => found()?.click());
      }
    })();
    return () => {
      stopped = true;
    };
    // Once, when it is drawn.
  }, []);
  return null;
}

/** The page's bar, its Share pressed, then each of `at`. */
const Panel = ({
  at = [],
  over = (share) => share,
  closed = false,
}: {
  at?: readonly string[];
  /** A moment of a press, which the drawing cannot wait for. */
  over?: (share: ShareState) => ShareState;
  closed?: boolean;
}) => (
  <WithShare documentId={PAGE} webPage>
    {(share) => (
      <div data-shot-window="" className="flex justify-end">
        <PageShare
          share={over(share)}
          pageId={PAGE}
          made={null}
          spaceName="Operations"
        />
        {!closed && <Pressed at={["[data-shot-window] button", ...at]} />}
      </div>
    )}
  </WithShare>
);

const person = (
  shareId: string,
  name: string | null,
  over: Partial<Person> = {}
): Person => ({
  shareId,
  email: `${(name ?? "leo").split(" ")[0]!.toLowerCase()}@example.com`,
  name,
  status: "joined",
  behind: false,
  expiresAt: null,
  ...over,
});
const ANA = person("ana", "Ana Example");
const LIVE = {
  live: true,
  publishedAt: new Date(2026, 11, 30, 10),
  hasToken: true,
  behind: false,
};
const OLD = { ...LIVE, behind: true };
const OFF = { availability: "policy_denies" as const };
const STOP = "[data-share-stop]";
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
    state: "01-button-both",
    answers: pod({ publicCopy: { publication: LIVE }, people: [ANA] }),
    element: <Panel closed />,
    shows: ["Share", "1"],
    fr: ["Partager", "1"],
  },
  {
    state: "02-not-shared",
    answers: pod(),
    shows: ["Invite someone", "Public link", "Download as PDF"],
    fr: ["Inviter une personne", "Télécharger en PDF"],
  },
  {
    state: "03-public-link",
    answers: pod({ publicCopy: { publication: LIVE } }),
    shows: ["Shared now", "Anyone with the link", "Copy"],
    fr: ["Partagé en ce moment", "Copier"],
  },
  {
    state: "04-one-person",
    answers: pod({ people: [ANA] }),
    shows: ["Ana Example", "Can open it", "Invite someone else"],
    fr: ["Ana Example", "Inviter une autre personne"],
  },
  {
    state: "05-both",
    answers: pod({ publicCopy: { publication: LIVE }, people: [ANA] }),
    shows: ["Anyone with the link", "Ana Example"],
    fr: ["Toute personne qui a le lien", "Ana Example"],
  },
  {
    state: "06-changed-since",
    answers: pod({
      publicCopy: { publication: OLD },
      people: [{ ...ANA, behind: true }],
    }),
    shows: ["Shows an older version", "Has an older version"],
    fr: ["Montre une version plus ancienne"],
  },
  {
    state: "07-many-people",
    answers: pod({
      publicCopy: { publication: LIVE },
      people: [
        ANA,
        person("bo", null, { email: "bo@example.com", status: "invited" }),
        person("cleo", "Cleo Martin", {
          expiresAt: new Date(2027, 1, 14, 12),
        }),
        person("dan", "Dan Roche", { status: "expired" }),
        person("eva", "Eva Lind"),
        person("fay", "Fay Moss"),
      ],
    }),
    shows: ["bo@example.com", "Invited", "Access ended", "Show all 6"],
    fr: ["Cleo Martin", "bo@example.com"],
  },
  {
    state: "08-checking",
    answers: pod().loading("shares.listPageShares"),
    shows: ["Checking who has this page"],
    fr: ["Vérification : qui a cette page"],
  },
  {
    state: "09-not-read",
    answers: pod()
      .failed("shares.listPageShares")
      .failed("shares.publicCopy")
      .failed("shares.sharedNow"),
    shows: [
      "Couldn’t check who this page is shared with.",
      "Couldn’t check whether this page has a public link.",
      "Try again",
    ],
    fr: ["Impossible de vérifier si cette page a un lien public."],
  },
  {
    state: "10-links-off-member",
    answers: pod({ publicCopy: { ...OFF, askWho: "Ines Marin" } }),
    shows: ["Public links are off in Operations. Ines Marin can allow them."],
    fr: ["Ines Marin peut les autoriser."],
  },
  {
    state: "11-a-look",
    answers: pod({ sending: { partOf: "look" } }),
    shows: ["how something else looks here", "Copy link for your team"],
    fr: ["l’apparence d’un autre élément"],
  },
  {
    state: "12-pdf-running",
    answers: pod(),
    element: (
      <Panel
        over={(share) => ({
          ...share,
          download: share.download && {
            ...share.download,
            state: { ...share.download.state, running: true },
          },
        })}
      />
    ),
    shows: ["Making the PDF"],
    fr: ["Création du PDF"],
  },
  {
    state: "13-pdf-ready",
    answers: pod(),
    element: (
      <Panel
        over={(share) => ({
          ...share,
          download: share.download && {
            ...share.download,
            receipt: READY,
          },
        })}
      />
    ),
    shows: ["PDF ready", "Open"],
    fr: ["PDF prêt", "Ouvrir"],
  },
  {
    state: "20-invite",
    answers: pod(),
    element: <Panel at={["invite"]} />,
    shows: ["Add an end date", "Send invitation"],
    fr: ["Ajouter une date de fin", "Envoyer l’invitation"],
  },
  {
    state: "21-invite-date",
    answers: pod(),
    element: (
      <Panel
        at={["invite", "[data-share-step=invite] form button[type=button]"]}
        over={(share) => ({
          ...share,
          people: share.people && {
            ...share.people,
            email: "ana@example.com",
          },
        })}
      />
    ),
    shows: ["Access ends on"],
    fr: ["L’accès se termine le"],
  },
  {
    state: "22-invite-data",
    answers: pod({
      html: LIMITED,
      sending: {
        reads: [
          {
            op: "entities.list",
            kind: "deal",
            kindName: "Deal",
            role: "client",
            limit: "20",
            goesOut: true,
          },
          { op: "entities.list", kind: null, goesOut: false },
        ],
      },
    }),
    element: <Panel at={["invite"]} />,
    shows: ["records of the kind “Deal”", "code from code.example"],
    fr: ["les fiches du type « Deal »"],
  },
  {
    state: "23-invite-failed",
    answers: pod(),
    element: (
      <Panel
        at={["invite"]}
        over={(share) => ({
          ...share,
          people: share.people && {
            ...share.people,
            email: "ana@example.com",
            failure: "pageChanged",
          },
        })}
      />
    ),
    shows: ["The page just changed, so nothing was sent."],
    fr: ["La page vient de changer : rien n’a été envoyé."],
  },
  {
    state: "30-link-create",
    answers: pod(),
    element: <Panel at={["public"]} />,
    shows: ["without an account", "Create link"],
    fr: ["sans compte", "Créer le lien"],
  },
  {
    state: "31-link-turn-on",
    answers: pod({ publicCopy: { ...OFF, canAllowInSpace: true } }),
    element: <Panel at={["public"]} />,
    shows: [
      "Public links are off in Operations. This turns them on for everyone",
      "Turn on and create link",
    ],
    fr: ["Activer et créer le lien"],
  },
  {
    state: "32-link",
    answers: pod({ publicCopy: { publication: LIVE } }),
    element: <Panel at={["public"]} />,
    shows: ["Copy link", "Stop sharing"],
    fr: ["Copier le lien", "Arrêter le partage"],
  },
  {
    state: "33-link-old",
    answers: pod({ publicCopy: { publication: OLD } }),
    element: <Panel at={["public"]} />,
    shows: ["The page changed since you shared it.", "Update"],
    fr: ["La page a changé", "Mettre à jour"],
  },
  {
    state: "34-link-old-turn-on",
    answers: pod({
      publicCopy: { ...OFF, canAllowInSpace: true, publication: OLD },
    }),
    element: <Panel at={["public"]} />,
    shows: ["Updating turns them on for everyone", "Turn on and update"],
    fr: ["Activer et mettre à jour"],
  },
  {
    state: "35-link-not-kept",
    answers: pod({
      publicCopy: { publication: LIVE },
      link: { link: null, missing: "not_kept" },
    }),
    element: <Panel at={["public"]} />,
    shows: ["This link can’t be shown again.", "Stop sharing"],
    fr: ["Ce lien ne peut plus être affiché."],
  },
  {
    state: "36-link-owner",
    answers: pod({
      publicCopy: { publication: LIVE, canTurnOffInSpace: true },
    }),
    element: <Panel at={["public"]} />,
    shows: ["Copy link", "Turn public links off in Operations"],
    fr: ["Désactiver les liens publics dans Operations"],
  },
  {
    state: "37-link-stop",
    answers: pod({ publicCopy: { publication: LIVE } }),
    element: <Panel at={["public", STOP]} />,
    shows: ["Stop the public link?", "It can’t be brought back."],
    fr: ["Arrêter le lien public ?"],
  },
  {
    state: "40-person",
    answers: pod({ people: [ANA] }),
    element: <Panel at={["ana"]} />,
    shows: ["Sees the newest version of this page.", "Copy their link"],
    fr: ["Voit la dernière version", "Copier son lien"],
  },
  {
    state: "41-person-old",
    answers: pod({ people: [{ ...ANA, behind: true }] }),
    element: <Panel at={["ana"]} />,
    shows: ["as it was before your changes", "Send new"],
    fr: ["d’avant vos changements"],
  },
  {
    state: "42-person-no-email",
    answers: pod({ people: [{ ...ANA, name: null, status: "invited" }] }),
    element: (
      <Panel
        at={["ana"]}
        over={(share) => ({
          ...share,
          people: share.people && {
            ...share.people,
            links: [
              {
                documentId: PAGE,
                email: "ana@example.com",
                url: "https://pages.example/invite/abc",
              },
            ],
            outcome: {
              kind: "copyLink",
              email: "ana@example.com",
              words: exportT()("share.page.copyLink", {
                email: "ana@example.com",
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
    state: "43-person-expired-invite",
    answers: pod({
      people: [{ ...ANA, name: null, status: "invite_expired" }],
    }),
    element: <Panel at={["ana"]} />,
    shows: ["Their invitation expired", "Invite again"],
    fr: ["Inviter à nouveau"],
  },
  {
    state: "44-person-stop",
    answers: pod({ people: [ANA] }),
    element: <Panel at={["ana", STOP]} />,
    shows: ["Stop sharing with Ana Example?", "can no longer open this page."],
    fr: ["ne pourra plus ouvrir cette page."],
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
      ...([1300, 390] as const).flatMap((width) =>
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
        height: width === 390 ? 844 : 620,
        locale,
        reads: answers.ok("users.me", { locale }),
        element: (
          <ConsoleLocaleProvider>
            <div className="p-3">{element ?? <Panel />}</div>
          </ConsoleLocaleProvider>
        ),
        shows,
      });
    }
  );
});
