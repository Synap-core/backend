// @vitest-environment jsdom
/**
 * "Invite to the team" on a phone, in English and in French, for the
 * screenshot harness (the readme in `app/_lib/__shots__`). The real form in a
 * plain shell: the dialog itself is drawn outside the page's body. Without
 * `SHOTS_OUT` it proves the form draws its words.
 */
import { describe, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
vi.mock("@heroui/react", async (importOriginal) => {
  const Pass = ({
    children,
    className = "",
  }: {
    children?: ReactNode;
    className?: string;
  }) => <div className={`flex flex-col ${className}`}>{children}</div>;
  return {
    ...(await importOriginal<typeof import("@heroui/react")>()),
    Modal: ({ children }: { children?: ReactNode }) => (
      <div className="m-4 rounded-2xl bg-content1 shadow-medium">
        {children}
      </div>
    ),
    ModalContent: Pass,
    ModalHeader: Pass,
    ModalBody: Pass,
    ModalFooter: Pass,
  };
});

import { ReaderLocaleScope } from "../../../../lib/i18n/locale-provider";
import { reads } from "../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../_lib/__shots__/shot-harness";
import { AddPeopleModal } from "./add-people-modal";

const WORDS = {
  en: ["Invite to the team", "Can edit", "This one stays closed: Money"],
  fr: ["Inviter dans l’équipe", "Peut modifier", "Reste fermé : Money"],
} as const;

describe("the invitation window on a phone", () => {
  it.each(["en", "fr"] as const)("%s", async (locale) => {
    await renderShot({
      screen: "invite-spaces",
      state: locale,
      width: 375,
      height: 760,
      locale,
      reads: reads()
        .loading("users.me")
        .ok("workspaces.podInviteSpaces", [
          {
            id: "s1",
            name: "Building sites and workshops of the west coast",
            description:
              "Sites, tasks, quotes and everything that goes with them",
            openToPod: true,
          },
          { id: "s2", name: "Meetings", description: null, openToPod: true },
          {
            id: "s3",
            name: "Money",
            description: "Invoices, spending",
            openToPod: false,
          },
        ]),
      element: (
        <ReaderLocaleScope readerLocale={locale}>
          <AddPeopleModal isOpen onClose={() => undefined} />
        </ReaderLocaleScope>
      ),
      shows: WORDS[locale],
    });
  });
});
