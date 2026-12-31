// @vitest-environment jsdom
/**
 * "Copy a new link" always gives the person the link: when the browser refuses
 * the clipboard (iOS, outside the tap), the link shows under the row with a
 * Copy button whose own tap copies it. And "Add people" speaks French in a
 * French console. tRPC and the dialog's shell are stubbed. Not covered: the
 * look, a real iPhone's clipboard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

vi.mock("../../../../lib/trpc", () => {
  const query = (data: unknown) => ({
    useQuery: () => ({
      data,
      isError: false,
      isLoading: false,
      error: null,
      refetch: () => Promise.resolve(),
    }),
  });
  const idle = { invalidate: () => Promise.resolve() };
  type On = {
    onSuccess: (data: { id: string; token: string }) => void;
  };
  return {
    trpc: {
      useUtils: () => ({
        workspaces: { ownerChange: idle, listInvites: idle },
      }),
      users: { me: query(undefined) },
      // The roles an invite may give: none listed, the picker draws its empty state.
      grantRoles: { list: query([]) },
      workspaces: {
        listInvites: query([
          {
            id: "i1",
            email: "ada@example.com",
            role: "editor",
            expiresAt: new Date(Date.now() + 86_400_000),
          },
        ]),
        adminListAll: query([]),
        podInviteSpaces: query([{ name: "Studio" }]),
        createInvite: { useMutation: () => ({ mutateAsync: vi.fn() }) },
        revokeInvite: {
          useMutation: () => ({ mutate: vi.fn(), isPending: false }),
        },
        regenerateInvite: {
          useMutation: (on: On) => ({
            mutate: ({ id }: { id: string }) =>
              on.onSuccess({ id, token: "tok2" }),
            isPending: false,
          }),
        },
      },
    },
  };
});
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    ...real,
    addToast: vi.fn(),
    Modal: Pass,
    ModalContent: Pass,
    ModalHeader: Pass,
    ModalBody: Pass,
    ModalFooter: Pass,
    Button: (p: { children?: ReactNode; onPress?: () => void }) => (
      <button type="button" onClick={p.onPress}>
        {p.children}
      </button>
    ),
  };
});

import { addToast } from "@heroui/react";
import { ReaderLocaleScope } from "../../../../lib/i18n/locale-provider";
import { AddPeopleModal } from "./add-people-modal";
import { PendingOwnerChange } from "../../settings/ownership/_lib/owner-change";
import { PendingInvitesSection } from "./pending-invites-section";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const writeText = vi.fn<(text: string) => Promise<void>>();
let root: Root | null = null;

async function draw(el: ReactElement): Promise<void> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    root.render(el);
  });
}

async function press(words: string): Promise<void> {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === words
  );
  expect(button, words).toBeTruthy();
  await act(async () => button!.click());
}

const said = () => document.body.textContent ?? "";

beforeEach(() => {
  writeText.mockReset();
  vi.mocked(addToast).mockClear();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  setAmbientCatalogLocale("en");
});

describe.each([
  [
    "a pending invitation",
    () => <PendingInvitesSection />,
    /The link already sent still works/,
  ],
  [
    "a change of owner",
    () => (
      <PendingOwnerChange
        pending={{
          id: "o1",
          email: "ada@example.com",
          expiresAt: new Date(Date.now() + 86_400_000),
        }}
      />
    ),
    /The previous link no longer works/,
  ],
] as const)("Copy a new link on %s", (_name, el, words) => {
  it("shows the link when the clipboard refuses, and a fresh tap copies it", async () => {
    writeText.mockRejectedValueOnce(new Error("NotAllowedError"));
    await draw(el());
    await press("Copy a new link");
    expect(said()).toContain("/invite/tok2");
    expect(said()).toMatch(words);

    writeText.mockResolvedValueOnce(undefined);
    await press("Copy");
    expect(writeText).toHaveBeenLastCalledWith(
      `${window.location.origin}/invite/tok2`
    );
    expect(said()).toContain("Copied");
  });

  it("only says it is copied when the clipboard took it", async () => {
    writeText.mockResolvedValueOnce(undefined);
    await draw(el());
    await press("Copy a new link");
    expect(said()).not.toContain("/invite/tok2");
    expect(addToast).toHaveBeenCalledOnce();
  });
});

describe("Add people in a French console", () => {
  it("says every word in French", async () => {
    await draw(
      <ReaderLocaleScope readerLocale="fr">
        <AddPeopleModal isOpen onClose={() => undefined} />
      </ReaderLocaleScope>
    );
    for (const words of [
      "Ajouter des personnes",
      "Tout le pod",
      "Certains espaces",
      "Envoyer l’invitation",
      "Annuler",
      "Cette personne entre dans les espaces ouverts à tout le pod : Studio",
    ])
      expect(said()).toContain(words);
    expect(said()).not.toMatch(
      /Add people|Pod-wide|workspaces|Send|Cancel|They get into|links are valid/
    );
  });
});
