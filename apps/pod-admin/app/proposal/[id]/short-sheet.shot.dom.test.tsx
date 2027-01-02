// @vitest-environment jsdom
/**
 * The confirm window's short view, drawn for the screenshot harness (the
 * readme in `app/_lib/__shots__`), on a phone. Without `SHOTS_OUT` this still
 * proves what each state says, and writes no file.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/proposal",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../lib/trpc", async () => {
  const mock = await import("../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

import { DEFAULT_PRESENCE_SENSITIVITY } from "@synap-core/types/presence";
import { reads } from "../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../_lib/__shots__/shot-harness";
import { ConsoleLocaleProvider } from "../../../lib/i18n/locale-provider";
import { SheetReview } from "./SheetReview";
import {
  APP_ID,
  REQUEST_ID,
  deleteRequest,
  emailRequest,
  messageRequest,
} from "./short-sheet-fixture";

const LONG_TEXT = Array.from(
  { length: 9 },
  (_, i) =>
    `${i + 1}. Le chantier de la salle de bain avance. Voici ce qui reste à faire cette semaine, avec le détail du devis : https://exemple.fr/devis`
).join("\n\n");

const states: {
  state: string;
  request: unknown;
  locale?: "en" | "fr";
  shows: string[];
  /** The text is taller than its area: jsdom measures nothing by itself. */
  tall?: boolean;
}[] = [
  {
    state: "message",
    request: emailRequest(),
    shows: [
      "Demandé par Atelier",
      "Envoyer cet e-mail ?",
      "Ada Lovelace, ada@exemple.fr",
      "grace@exemple.fr",
      "Envoyer",
      "Tout voir",
      "Fermer",
    ],
  },
  {
    state: "first-message",
    request: emailRequest({ send: { firstTo: ["ada@exemple.fr"] } }),
    shows: ["Premier message à cette adresse depuis votre compte"],
  },
  {
    state: "conversation",
    request: messageRequest({ send: { first: true } }),
    shows: [
      "Envoyer ce message ?",
      "WhatsApp",
      "Premier message à cette personne depuis votre compte",
    ],
  },
  {
    state: "long-text",
    request: emailRequest({ parameters: { body: LONG_TEXT } }),
    shows: ["Liens", "https://exemple.fr/devis", "La suite est plus bas."],
    tall: true,
  },
  {
    state: "several-recipients",
    request: emailRequest({
      parameters: {
        to: "Ada Lovelace <ada@exemple.fr>, alan@exemple.fr, grace.h@exemple.fr",
      },
      send: { recipientName: null, firstTo: ["alan@exemple.fr"] },
    }),
    shows: [
      "ada@exemple.fr",
      "alan@exemple.fr",
      "grace.h@exemple.fr",
      "Premier message à 1 de ces adresses",
    ],
  },
  {
    state: "deletion",
    request: deleteRequest(),
    shows: [
      "Supprimer « Devis D-118 » ?",
      "4 liens que vous pouvez voir",
      "oui, à tout moment",
      "Supprimer",
    ],
  },
  {
    state: "document-deletion",
    request: deleteRequest({ targetType: "document", days: 30 }),
    shows: ["toutes ses versions", "jusqu’au"],
  },
  {
    state: "message-en",
    locale: "en",
    request: emailRequest({
      parameters: {
        subject: "Invoice F-2031",
        body: "Hello Ada,\n\nThe invoice is due.",
      },
    }),
    shows: ["Asked by Atelier", "Send this email?", "See everything", "Close"],
  },
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the short confirm window, shots", () => {
  for (const { state, request, locale = "fr", shows, tall } of states)
    it(`draws ${state}`, async () => {
      if (tall)
        vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(900);
      const html = await renderShot({
        screen: "short-sheet",
        state,
        width: 390,
        height: 640,
        locale,
        reads: reads()
          .ok("users.me", { locale } as never)
          .ok("proposals.get", request as never)
          .ok("proposals.sheetTarget", {
            trusted: true,
            redirectUris: ["https://app.example.com/cb"],
          } as never)
          .ok("presence.sensitivity", {
            ...DEFAULT_PRESENCE_SENSITIVITY,
            mode: "enforce",
          } as never),
        element: (
          <ConsoleLocaleProvider>
            <SheetReview
              proposalId={REQUEST_ID}
              podHost="pod.exemple.fr"
              identity="grace@exemple.fr"
              sheet={{
                clientId: APP_ID,
                returnTo: null,
                expectedRevision: null,
                state: null,
              }}
            />
          </ConsoleLocaleProvider>
        ),
        shows,
      });
      expect(html).toContain("data-short-sheet");
      if (!tall) expect(html).not.toContain("data-short-more");
    });
});
