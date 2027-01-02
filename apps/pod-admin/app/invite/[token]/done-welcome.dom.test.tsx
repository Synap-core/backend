// @vitest-environment jsdom
/**
 * The invite's Done screen as a welcome, mounted for real (jsdom). Each row
 * rules out one way it breaks:
 *   - apps approved: each is named with ONE "Open <App>" button to its https
 *     address, the pod's own door follows it as the second choice;
 *   - none approved: no apps section, and "Open <pod>" is the first choice;
 *   - the read failed: no apps section and no error wall;
 *   - a pod join that gave no space says so and names who to ask.
 * Stubbed: the tRPC client, the Kratos session, the receiver shell and HeroUI's
 * Button (a link when `as="a"`). Not seen: a real browser at 390 px.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  spaceNames: [] as string[],
  accepted: {} as Record<string, unknown>,
  // One object per mount, as the query client gives: a new one at each render
  // would re-run the form's read effect for ever.
  preview: null as unknown,
  apps: { data: [] as unknown[], isError: false },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../lib/kratos-flow", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  whoami: async () => ({
    identity: { id: "g-1", traits: { email: "grace@example.test" } },
  }),
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    workspaces: {
      previewInvite: {
        useQuery: () => ({
          data: h.preview,
          isLoading: false,
          isError: false,
          refetch: async () => undefined,
        }),
      },
      acceptInvite: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async () => h.accepted,
        }),
      },
    },
    apps: {
      adminPodApps: { useQuery: () => ({ data: [], isError: false }) },
      podApproved: { useQuery: () => h.apps },
    },
  },
}));
vi.mock("../../_lib/receiver-shell", () => ({
  ReceiverShell: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
}));
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (p: Record<string, unknown>) =>
    createElement(
      p.as === "a" ? "a" : "button",
      { href: p.href as string, onClick: p.onPress as () => void },
      p.children as ReactNode
    );
  const Pass = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  return { ...real, Button, CardBody: Pass };
});

import { setPodAddress } from "../../../lib/pod-address";
import { AcceptForm } from "./AcceptForm";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const APP = {
  clientId: "c1",
  name: "Acme CRM",
  domain: "crm.acme.test",
  href: "https://crm.acme.test",
  verified: true,
  permissions: [],
};

let root: Root;
let host: HTMLDivElement;

const tick = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function joined() {
  h.preview = {
    expired: false,
    type: "pod",
    inviterName: "Ada Owner",
    role: "member",
    email: "grace@example.test",
    expiresAt: new Date(Date.now() + 86_400_000),
    spaceNames: h.spaceNames,
  };
  await act(async () => {
    root.render(createElement(AcceptForm, { token: "t", cloudSignIn: false }));
  });
  for (let i = 0; i < 5; i++) await tick();
  const accept = [...host.querySelectorAll("button")].find((b) =>
    /Accept and join/.test(b.textContent ?? "")
  );
  await act(async () => accept!.click());
  for (let i = 0; i < 3; i++) await tick();
}
const labels = () => [...host.querySelectorAll("a")].map((a) => a.textContent);

beforeEach(() => {
  setPodAddress("https://pod.example.test");
  h.spaceNames = ["Studio"];
  h.accepted = {};
  h.apps = { data: [], isError: false };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the Done screen welcomes the person", () => {
  it("with apps: names the pod, the space, one Open button per app, then the pod", async () => {
    h.apps = { data: [APP], isError: false };
    await joined();
    expect(host.textContent).toContain("You’re in pod.example.test");
    expect(host.textContent).toContain("You can now work in Studio.");
    expect(host.textContent).toContain("The apps your team uses");
    const open = [...host.querySelectorAll("a")].find(
      (a) => a.textContent === "Open Acme CRM"
    );
    expect(open?.getAttribute("href")).toBe("https://crm.acme.test/");
    const order = labels();
    expect(order.indexOf("Open Acme CRM")).toBeLessThan(
      order.findIndex((x) => /Open pod\.example\.test/.test(x ?? ""))
    );
  });

  it("without apps: no apps section, the pod door is there", async () => {
    await joined();
    expect(host.textContent).not.toContain("The apps your team uses");
    expect(host.textContent).toContain("Open pod.example.test");
  });

  it("an app with no https address is not offered", async () => {
    h.apps = { data: [{ ...APP, href: null }], isError: false };
    await joined();
    expect(host.textContent).not.toContain("The apps your team uses");
  });

  it("a failed read: no apps section, no error wall", async () => {
    h.apps = { data: [APP], isError: true };
    await joined();
    expect(host.textContent).not.toContain("The apps your team uses");
    expect(host.textContent).not.toMatch(/error|failed|wrong/i);
    expect(host.textContent).toContain("You’re in pod.example.test");
  });

  it("names the spaces the pod really gave, and what is only to read", async () => {
    h.spaceNames = ["Closed since", "Money", "Studio"];
    h.accepted = {
      type: "pod",
      spaces: [
        { id: "s1", name: "Money", role: "viewer" },
        { id: "s2", name: "Studio", role: "editor" },
      ],
    };
    await joined();
    expect(host.textContent).toContain(
      "You can now open Money (view only), Studio."
    );
    expect(host.textContent).not.toContain("Closed since");
  });

  it("no space joined: says so kindly and who to ask", async () => {
    h.spaceNames = [];
    await joined();
    expect(host.textContent).toContain("No space is shared with you yet");
    expect(host.textContent).toContain("Ask Ada Owner");
  });
});
