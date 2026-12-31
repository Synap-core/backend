// @vitest-environment jsdom
/**
 * What People says of an invitation's email, in Add people and in "Change the
 * owner": the pod's answer (`emailIssue`), never "no email service" or "no
 * email went" for one that may still arrive. The link is there each time.
 * tRPC and the dialog's shell are stubbed. Not covered: the look.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({ answer: {} as Record<string, unknown> }));

vi.mock("../../../../lib/trpc", () => {
  const query = (data: unknown) => ({
    useQuery: () => ({ data, isError: false, isLoading: false, error: null }),
  });
  const idle = { invalidate: () => Promise.resolve() };
  return {
    trpc: {
      useUtils: () => ({
        workspaces: { ownerChange: idle, listInvites: idle },
      }),
      // The invite's role picker (the one table, 0597): no roles listed here.
      grantRoles: { list: query([]) },
      workspaces: {
        adminListAll: query([]),
        podInviteSpaces: query([{ name: "Research" }]),
        createInvite: {
          useMutation: () => ({ mutateAsync: async () => h.answer }),
        },
        changeOwner: {
          useMutation: (on: {
            onSuccess: (data: unknown, vars: unknown) => void;
          }) => ({
            mutate: (vars: unknown) => on.onSuccess(h.answer, vars),
            reset: () => undefined,
            isPending: false,
            isError: false,
            error: null,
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
    Modal: Pass,
    ModalContent: Pass,
    ModalHeader: Pass,
    ModalBody: Pass,
    ModalFooter: Pass,
    Input: (p: { value: string; onValueChange: (v: string) => void }) => (
      <input
        value={p.value}
        onChange={(e) => p.onValueChange(e.target.value)}
      />
    ),
    Button: (p: {
      children?: ReactNode;
      onPress?: () => void;
      isDisabled?: boolean;
    }) => (
      <button type="button" disabled={p.isDisabled} onClick={p.onPress}>
        {p.children}
      </button>
    ),
  };
});

import { AddPeopleModal } from "./add-people-modal";
import { ChangeOwnerModal } from "../../settings/ownership/_lib/owner-change";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

/** Type an address and press the dialog's one act; what it then says. */
async function sent(el: ReactElement, press: string): Promise<string> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(el);
  });
  await act(async () => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, "ada@example.com");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const button = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === press
  );
  expect(button, press).toBeTruthy();
  await act(async () => button!.click());
  return document.body.textContent ?? "";
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const add = () =>
  sent(
    <AddPeopleModal isOpen onClose={() => undefined} />,
    "Send the invitation"
  );
const own = () =>
  sent(
    <ChangeOwnerModal isOpen onClose={() => undefined} />,
    "Send the invitation"
  );

const failed = (emailIssue: string) => ({
  id: "i1",
  token: "tok1",
  emailSent: false,
  emailError: "pod detail",
  emailIssue,
});

describe.each([
  ["Add people", add, /The email didn’t go/],
  ["Change the owner", own, /No email went out \(pod detail\)/],
] as const)("%s says what is known of the email", (_name, send, notSent) => {
  const WORDS = {
    no_mailer: /Email can’t be sent from here/,
    no_answer: /The email may still arrive, but nothing confirmed it/,
    not_sent: notSent,
  };

  it.each(["no_mailer", "no_answer", "not_sent"] as const)(
    "%s, with the link",
    async (issue) => {
      h.answer = failed(issue);
      const said = await send();
      for (const [key, words] of Object.entries(WORDS)) {
        if (key === issue) expect(said).toMatch(words);
        else expect(said).not.toMatch(words);
      }
      expect(said).toContain("/invite/tok1");
    }
  );

  it("an email that went is said as sent", async () => {
    h.answer = {
      ...failed("not_sent"),
      emailSent: true,
      emailError: null,
      emailIssue: null,
    };
    const said = await send();
    expect(said).toMatch(/Email sent|Invitation sent to ada@example.com/);
    for (const words of Object.values(WORDS)) expect(said).not.toMatch(words);
  });
});
