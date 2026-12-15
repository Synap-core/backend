// @vitest-environment jsdom
/**
 * The invite page's CONFIRM step, mounted for real (jsdom): opening an email
 * link is a GET, and a mail scanner (Outlook Safe Links and its kind) opens
 * it first. The page must only READ (`previewInvite`) on load; spending the
 * invite (`acceptInvite`, a POST) happens only when the person presses the
 * button. Each row rules out one way that breaks:
 *   - loaded and settled, signed in as the invited person: the button is
 *     there, and NO accept call was made and nothing navigated (a page that
 *     accepts in an effect, "to save a click", fails here);
 *   - the press: exactly one accept call with the link's token, and a record
 *     shared by email lands on its signed-in object page.
 * Stubbed: the tRPC client (the calls are what is counted), the Kratos
 * session read, the receiver shell and HeroUI's Button (a plain button whose
 * click is `onPress`). What this cannot see: the server half (the preview
 * spends nothing, the accept door is a mutation: the API's
 * `share-person-invite.pglite.test.ts`) and a real browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  accepts: [] as unknown[],
  previewReads: 0,
  assigned: [] as string[],
}));

const PREVIEW = {
  expired: false as const,
  type: "project" as const,
  inviterName: "Ada Owner",
  role: "guest",
  email: "grace@example.test",
  expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
  projectName: "Portal",
  resourceTitle: "Q3 plan",
  resource: { type: "document" as const, id: "doc-1" },
};

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("../../../lib/kratos-flow", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Signed in as the invited person: the state where "accept on load" would
  // be one call away.
  whoami: async () => ({
    identity: { id: "grace-1", traits: { email: "grace@example.test" } },
  }),
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    workspaces: {
      previewInvite: {
        useQuery: () => {
          h.previewReads += 1;
          return {
            data: PREVIEW,
            isLoading: false,
            isError: false,
            refetch: async () => undefined,
          };
        },
      },
      acceptInvite: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            h.accepts.push(input);
            return {
              status: "accepted",
              type: "project",
              projectId: "p-1",
              seated: true,
              resource: PREVIEW.resource,
            };
          },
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

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  const Button = (props: Record<string, unknown>) =>
    createElement(
      "button",
      { type: "button", onClick: props.onPress as () => void },
      props.children as ReactNode
    );
  return { ...real, Button, CardBody: Pass };
});

import { AcceptForm } from "./AcceptForm";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const realLocation = window.location;

/** Let the effects and the session read settle. */
async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

const acceptButton = () =>
  [...host.querySelectorAll("button")].find((b) =>
    /Accept and open/.test(b.textContent ?? "")
  );

beforeEach(() => {
  h.accepts.length = 0;
  h.previewReads = 0;
  h.assigned.length = 0;
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      href: realLocation.href,
      origin: realLocation.origin,
      host: realLocation.host,
      hostname: realLocation.hostname,
      protocol: realLocation.protocol,
      pathname: realLocation.pathname,
      search: realLocation.search,
      assign: (url: string) => h.assigned.push(url),
    },
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: realLocation,
  });
});

describe("the invite page: a GET reads, a press spends", () => {
  it("loaded and settled (signed in as the invitee): the confirm button, and NO accept call", async () => {
    await act(async () => {
      root.render(
        createElement(AcceptForm, { token: "tok-1", cloudSignIn: false })
      );
    });
    await settle();
    // non-vacuity: the page did read the invite and reach its confirm step.
    expect(h.previewReads).toBeGreaterThan(0);
    expect(host.textContent).toContain("Open Q3 plan");
    expect(acceptButton()).toBeDefined();
    // The GET spent nothing and went nowhere.
    expect(h.accepts).toEqual([]);
    expect(h.assigned).toEqual([]);
  });

  it("the press spends it once and lands on the shared record", async () => {
    await act(async () => {
      root.render(
        createElement(AcceptForm, { token: "tok-1", cloudSignIn: false })
      );
    });
    await settle();
    await act(async () => {
      acceptButton()!.click();
    });
    await settle();
    expect(h.accepts).toEqual([{ token: "tok-1" }]);
    expect(h.assigned).toEqual(["/open/document/doc-1"]);
  });
});
