// @vitest-environment jsdom
/**
 * A link that opens nothing (the invite was used or withdrawn), mounted for
 * real (jsdom). What the page says depends on who is signed in on this pod,
 * asked of the pod each time. Each row rules out one way it breaks:
 *   - a member who opens their old link again reads "already a member", with
 *     their spaces and the address they are signed in with, whatever address
 *     the invitation was for;
 *   - back from a Synap Cloud sign-up: "you're in", and the same after a
 *     reload or when the page is drawn again (a saved language that differs
 *     from the browser's draws it a second time);
 *   - signed out: the not-valid words and a way to sign in, and nothing about
 *     this invitation or an account, even when this tab remembers the join;
 *   - a removed person, whatever this tab remembers: not valid;
 *   - a pod that did not answer is not a dead link.
 * Stubbed: the tRPC client, the Kratos session, the receiver shell, HeroUI's
 * Button. Not covered: the pod's own rule (`workspaces.isPodMember`), a real
 * browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

type Answer = { data?: unknown; isError?: boolean; error?: unknown };

const h = vi.hoisted(() => ({
  params: "",
  email: null as string | null,
  preview: null as unknown,
  member: {} as Answer,
  spaces: {} as Answer,
  refetched: 0,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.params),
}));
vi.mock("../../../lib/kratos-flow", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  whoami: async () =>
    h.email ? { identity: { id: "p-1", traits: { email: h.email } } } : null,
}));
vi.mock("../../../lib/trpc", () => {
  const query = (read: () => Answer) => ({
    useQuery: (_input: unknown, opts?: { enabled?: boolean }) => {
      const on = opts?.enabled !== false;
      return {
        data: on ? read().data : undefined,
        isError: on && read().isError === true,
        error: on ? (read().error ?? null) : null,
        isLoading: false,
        refetch: async () => {
          h.refetched += 1;
        },
      };
    },
  });

  return {
    trpc: {
      workspaces: {
        previewInvite: query(() => ({ data: h.preview })),
        acceptInvite: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async () => ({}),
          }),
        },
        isPodMember: query(() => h.member),
        list: query(() => h.spaces),
      },
      preferences: { get: query(() => ({ data: {} })) },
      apps: { podApproved: query(() => ({ data: [] })) },
    },
  };
});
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

const DEAD = /no longer valid/;
const STUDIO = { id: "w1", name: "Studio", accessKind: "member" };
const OPEN_TO_ALL = { id: "w2", name: "Library", accessKind: "pod_visible" };
const POD_ADMIN = {
  id: "w3",
  name: "Pod admin",
  accessKind: "member",
  systemSlug: "pod-admin",
};

let root: Root;
let host: HTMLDivElement;

const tick = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function draw() {
  await act(async () => {
    root.render(createElement(AcceptForm, { token: "t", cloudSignIn: true }));
  });
  for (let i = 0; i < 5; i++) await tick();
  return host.textContent ?? "";
}

/** The page thrown away and drawn from nothing, in the same tab. */
async function drawAgain() {
  act(() => root.unmount());
  root = createRoot(host);
  return draw();
}

/** What the page kept before it left for Synap Cloud. */
function leftForCloud(email: string) {
  sessionStorage.setItem(
    "synap:invite-join:t",
    JSON.stringify({ type: "pod", inviterName: "Ada", role: "editor", email })
  );
  h.params = "joined=synap_cloud";
}

beforeEach(() => {
  setPodAddress("https://pod.example.test");
  sessionStorage.clear();
  h.params = "";
  h.email = null;
  h.preview = null;
  h.member = { data: false };
  h.spaces = { data: [] };
  h.refetched = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a signed-in member opens a dead link", () => {
  it("is told they are already a member: their spaces, their address, the way in", async () => {
    h.email = "someone.else@example.test";
    h.member = { data: true };
    h.spaces = { data: [STUDIO, OPEN_TO_ALL, POD_ADMIN] };
    const said = await draw();
    expect(said).toContain("You’re already a member of pod.example.test");
    expect(said).toContain("You can now work in Studio.");
    expect(said).toContain("You are signed in as someone.else@example.test.");
    expect(said).toContain("Open pod.example.test");
    expect(said).not.toMatch(DEAD);
  });

  it("someone invited to one space only is a member too", async () => {
    h.email = "grace@example.test";
    h.spaces = { data: [STUDIO] };
    expect(await draw()).toContain("already a member");
  });
});

describe("back from the Synap Cloud sign-up", () => {
  it("says they are in, and says it again when the page is drawn again", async () => {
    leftForCloud("grace@example.test");
    h.email = "grace@example.test";
    h.member = { data: true };
    h.spaces = { data: [] };
    for (const said of [await draw(), await drawAgain()]) {
      expect(said).toContain("You’re in pod.example.test");
      // The inviter's name: the one thing only the invitation knew.
      expect(said).toContain("Ask Ada");
      expect(said).not.toMatch(DEAD);
      expect(said).not.toContain("already a member");
    }
  });

  it("says it in another tab too, where nothing was kept", async () => {
    h.params = "joined=synap_cloud";
    h.email = "grace@example.test";
    h.member = { data: true };
    h.spaces = { data: [STUDIO] };
    expect(await draw()).toContain("You’re in pod.example.test");
  });
});

describe("nobody the pod knows", () => {
  it("signed out: not valid, a way to sign in, and nothing about the invitation", async () => {
    leftForCloud("grace@example.test");
    const said = await draw();
    expect(said).toMatch(DEAD);
    expect(said).toContain("Already have an account?");
    expect(said).not.toMatch(/grace|Ada|member|You’re in/);
    const signIn = [...host.querySelectorAll("a")].find(
      (a) => a.textContent === "Sign in"
    );
    expect(signIn?.getAttribute("href")).toBe("/login?return=%2Finvite%2Ft");
  });

  it("a removed person: not valid, whatever this tab remembers", async () => {
    leftForCloud("grace@example.test");
    h.email = "grace@example.test";
    h.spaces = { data: [OPEN_TO_ALL] };
    const said = await draw();
    expect(said).toMatch(DEAD);
    expect(said).not.toContain("Already have an account?");
  });

  it("a pod that refuses to answer them: not valid", async () => {
    h.email = "grace@example.test";
    const refused = {
      isError: true,
      error: { data: { code: "UNAUTHORIZED" } },
    };
    h.member = refused;
    h.spaces = refused;
    expect(await draw()).toMatch(DEAD);
  });

  it("a pod that did not answer: says so with a retry, never 'not valid'", async () => {
    h.email = "grace@example.test";
    h.member = { isError: true, error: { data: null } };
    const said = await draw();
    expect(said).toContain("We could not load this invitation");
    expect(said).not.toMatch(DEAD);
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "Try again")!
        .click()
    );
    expect(h.refetched).toBe(1);
  });
});

describe("once joined, nothing draws over it", () => {
  it("the invite read again after the accept (now spent) keeps the Done screen", async () => {
    h.email = "grace@example.test";
    h.preview = {
      expired: false,
      type: "pod",
      inviterName: "Ada",
      role: "editor",
      email: "grace@example.test",
      expiresAt: new Date(Date.now() + 86_400_000),
      spaceNames: ["Studio"],
    };
    await draw();
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "Accept and join")!
        .click()
    );
    expect(host.textContent).toContain("You’re in pod.example.test");
    h.preview = null;
    const said = await draw();
    expect(said).toContain("You’re in pod.example.test");
    expect(said).not.toMatch(DEAD);
  });
});
