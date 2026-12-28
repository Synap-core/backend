// @vitest-environment jsdom
/**
 * Joining by invitation asks for a name, mounted for real (jsdom): the two
 * ways that make the account here (a passkey, a password) stay closed until a
 * name is written, say why it is asked, and send it. A person who joined with
 * none would only read "Member" to the others.
 * Stubbed: the tRPC client, the Kratos session read, the passkey menu (a
 * button), the receiver shell and HeroUI's Button. What this cannot see: a
 * browser's own required-field message, and Synap Cloud (its account's name).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({ passkey: false }));

// ONE object, as the query cache hands it back: a new one per render would
// make the page read the invite again and again.
const PREVIEW = {
  expired: false as const,
  type: "workspace" as const,
  workspaceName: "Studio",
  inviterName: "Ada Owner",
  role: "editor",
  email: "grace@example.test",
  expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
};

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("../../../lib/kratos-flow", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  whoami: async () => null,
}));

vi.mock("../../../lib/passkey", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPasskeySupported: () => h.passkey,
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    workspaces: {
      previewInvite: {
        useQuery: () => ({
          data: PREVIEW,
          isLoading: false,
          isError: false,
          refetch: async () => undefined,
        }),
      },
      acceptInvite: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async () => ({}),
        }),
      },
    },
    apps: {
      adminPodApps: {
        useQuery: () => ({ data: [], isError: false, error: null }),
      },
    },
  },
}));

vi.mock("../../_lib/receiver-shell", () => ({
  ReceiverShell: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
}));

vi.mock("../../_lib/passkey-placement/passkey-placement-menu", () => ({
  PasskeyPlacementMenu: (p: { children: ReactNode; isDisabled?: boolean }) =>
    createElement(
      "button",
      { type: "button", "data-way": "passkey", disabled: p.isDisabled },
      p.children
    ),
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  const Button = (p: Record<string, unknown>) =>
    createElement(
      "button",
      {
        type: (p.type as "submit" | undefined) ?? "button",
        disabled: p.isDisabled as boolean | undefined,
        onClick: p.onPress as () => void,
      },
      p.children as ReactNode
    );
  return { ...real, Button, CardBody: Pass };
});

import { setPodAddress } from "../../../lib/pod-address";
import { AcceptForm } from "./AcceptForm";

// The app mounts no child before it knows its pod: without it every send
// fails by name before anything leaves the page.
setPodAddress("https://pod.example.test");

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let root: Root;
let host: HTMLDivElement;

async function settle() {
  for (let i = 0; i < 6; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
}

async function mount() {
  await act(async () => {
    root.render(
      createElement(AcceptForm, { token: "tok-1", cloudSignIn: false })
    );
  });
  await settle();
}

async function write(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const NAME = 'input[autocomplete="name"]';

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("joining by invitation asks for a name", () => {
  it("with a passkey: closed until a name is written, and says why", async () => {
    h.passkey = true;
    await mount();
    const create = () =>
      host.querySelector<HTMLButtonElement>('[data-way="passkey"]')!;
    expect(host.textContent).toContain("Your colleagues see this name.");
    expect(create().disabled).toBe(true);
    await write(NAME, "   ");
    expect(create().disabled).toBe(true);
    await write(NAME, "Grace");
    expect(create().disabled).toBe(false);
  });

  it("with a password: closed until a name is written, then sends it", async () => {
    h.passkey = false;
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ error: "stop here" }), {
        status: 500,
      });
    });
    await mount();
    const submit = () =>
      host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(host.textContent).toContain("Your colleagues see this name.");
    await write('input[autocomplete="new-password"]', "a long password");
    expect(submit().disabled).toBe(true);
    await write(NAME, " Grace ");
    expect(submit().disabled).toBe(false);
    await act(async () => {
      submit().click();
    });
    await settle();
    expect(sent).toEqual([expect.objectContaining({ name: "Grace" })]);
  });
});
