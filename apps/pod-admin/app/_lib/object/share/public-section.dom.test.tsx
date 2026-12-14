// @vitest-environment jsdom
/**
 * Share › Public copy, mounted for real (jsdom): the REAL `usePublicCopy`
 * and `PublicSection` against a fake tRPC whose answers a row sets.
 *
 * Rows that rule something out:
 *   - Publish sends the document to `shares.publish`, and the page link THAT
 *     publish returned is what Copy public link copies (reachability: the
 *     `pageUrl` arrives in the button, not a link the console builds);
 *   - a live copy whose link this page does not hold says so (never a copy
 *     button with nothing to copy), and its update is offered;
 *   - Stop sharing asks first (named question, Keep sharing focused), and
 *     only the confirm revokes;
 *   - the policy's refusal: the owner gets Allow (the policy edit:
 *     document cell opened, title added), anyone else one line and no
 *     button; a copy published before the policy closed stays live, cannot
 *     be updated, can be stopped;
 *   - no share right: one line, and the pod is not asked;
 *   - a failed read is a failure with Try again, never a calm state;
 *   - no Public section button is filled at rest (the popover's one filled
 *     act stays Send a link's Copy link).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  doc: {
    data: { document: { type: "markdown" }, canShare: true } as unknown,
    error: null as unknown,
    isLoading: false,
  },
  status: { data: undefined as unknown, error: null as unknown },
  queryOptions: [] as Array<{ enabled?: boolean }>,
  refetches: 0,
  published: [] as unknown[],
  revoked: [] as unknown[],
  policies: [] as unknown[],
  publishAnswer: {} as unknown,
  onPublish: () => {},
  buttons: [] as Array<{ text: string; variant?: string; color?: string }>,
  copies: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      shares: {
        publicCopy: { invalidate: async () => undefined },
        getPolicy: {
          fetch: async () => ({
            entity: {
              guest: { read: "direct", create: "proposal" },
              link: { read: "direct", create: "proposal" },
              public: { read: "denied", create: "denied", fields: [] },
            },
            document: {
              guest: { read: "direct", create: "proposal" },
              link: { read: "direct", create: "proposal" },
              public: { read: "denied", create: "denied", fields: ["price"] },
            },
          }),
        },
      },
    }),
    documents: { get: { useQuery: () => h.doc } },
    shares: {
      publicCopy: {
        useQuery: (_input: unknown, options: { enabled?: boolean }) => {
          h.queryOptions.push(options);
          return {
            data: options.enabled ? h.status.data : undefined,
            error: options.enabled ? h.status.error : null,
            refetch: async () => {
              h.refetches += 1;
            },
          };
        },
      },
      publish: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            h.published.push(input);
            h.onPublish();
            return h.publishAnswer;
          },
        }),
      },
      revokePublication: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            h.revoked.push(input);
            return { status: "revoked" };
          },
        }),
      },
      setPolicy: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            h.policies.push(input);
            return {};
          },
        }),
      },
    },
  },
}));

vi.mock("../../copy-button", () => ({
  CopyButton: (props: Record<string, unknown>) => {
    h.copies.push(props);
    return createElement(
      "button",
      { type: "button", "data-copy": props.text as string },
      props.label as string
    );
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    h.buttons.push({
      text: String(props.children),
      variant: props.variant as string | undefined,
      color: props.color as string | undefined,
    });
    return createElement(
      "button",
      {
        type: "button",
        autoFocus: props.autoFocus as boolean | undefined,
        "data-variant": props.variant as string | undefined,
        onClick: props.onPress as () => void,
      },
      props.children as ReactNode
    );
  };
  return { ...real, Button };
});

import { PublicSection, usePublicCopy } from "./public-section";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const said: string[] = [];
function Harness({ open = true }: { open?: boolean }) {
  const copy = usePublicCopy("d1", (w) => said.push(w));
  const { onOpen } = copy;
  useEffect(() => {
    if (open) onOpen();
  }, [open, onOpen]);
  return <PublicSection copy={copy} />;
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.doc = {
    data: { document: { type: "markdown" }, canShare: true },
    error: null,
    isLoading: false,
  };
  h.status = { data: undefined, error: null };
  h.queryOptions.length = 0;
  h.refetches = 0;
  h.published.length = 0;
  h.revoked.length = 0;
  h.policies.length = 0;
  h.publishAnswer = {};
  h.onPublish = () => {};
  h.copies.length = 0;
  said.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const LIVE = (availability = "allowed") => ({
  availability,
  workspaceId: "w1",
  canAllowInSpace: availability === "policy_denies",
  publicPagesOn: true,
  publication: {
    live: true,
    publishedAt: new Date(2026, 11, 14),
    hasToken: true,
  },
});

async function mount(open = true) {
  h.buttons.length = 0;
  await act(async () => {
    root.render(<Harness open={open} />);
  });
}
const section = () =>
  host
    .querySelector("[data-public-section]")
    ?.getAttribute("data-public-section");
const button = (text: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (b) => b.textContent === text
  );
async function press(text: string) {
  const b = button(text);
  expect(b, text).toBeTruthy();
  await act(async () => {
    b!.click();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}
const filled = () =>
  Array.from(host.querySelectorAll("button")).filter(
    (b) => b.getAttribute("data-variant") === "solid"
  );

describe("Publish, and the link it hands out", () => {
  it("not published: one Publish; it sends the document; the link the pod returned is what is copied", async () => {
    h.status.data = {
      availability: "allowed",
      workspaceId: "w1",
      canAllowInSpace: false,
      publicPagesOn: true,
      publication: null,
    };
    await mount();
    expect(section()).toBe("off");
    expect(host.textContent).toContain(
      "A copy anyone with the link can read; updated when you publish again."
    );
    expect(filled()).toHaveLength(0);
    h.publishAnswer = {
      status: "published",
      token: "tok-1",
      pageUrl: "https://admin.alice.pod.synap.live/d/tok-1",
    };
    h.onPublish = () => {
      h.status.data = LIVE();
    };
    await press("Publish a copy");
    expect(h.published).toEqual([
      { resourceType: "document", resourceId: "d1" },
    ]);
    expect(section()).toBe("live");
    expect(host.textContent).toContain("Published 14 Dec");
    expect(host.querySelector("[data-copy]")?.getAttribute("data-copy")).toBe(
      "https://admin.alice.pod.synap.live/d/tok-1"
    );
    expect(said).toContain("Copy published");
  });

  it("live, link not held here: says so (no empty copy button) and offers the update", async () => {
    h.status.data = LIVE();
    await mount();
    expect(section()).toBe("live");
    expect(host.querySelector("[data-copy]")).toBeNull();
    expect(host.querySelector("[data-public-link-not-held]")).toBeTruthy();
    expect(button("Update the copy")).toBeTruthy();
    expect(filled()).toHaveLength(0);
    // A republish of a copy whose link exists hands no new link.
    h.publishAnswer = { status: "republished" };
    await press("Update the copy");
    expect(host.querySelector("[data-copy]")).toBeNull();
    expect(said).toContain("Copy updated");
  });

  it("Stop sharing asks first; only the confirm revokes", async () => {
    h.status.data = LIVE();
    await mount();
    await press("Stop sharing");
    expect(section()).toBe("confirmStop");
    expect(h.revoked).toEqual([]);
    expect(host.textContent).toContain("Stop sharing the public copy?");
    expect(document.activeElement?.textContent).toBe("Keep sharing");
    await press("Keep sharing");
    expect(section()).toBe("live");
    await press("Stop sharing");
    h.status.data = { ...LIVE(), publication: null };
    await press("Stop sharing");
    expect(h.revoked).toEqual([{ resourceType: "document", resourceId: "d1" }]);
    expect(said).toContain("Stopped sharing the copy");
  });
});

describe("the space's policy", () => {
  it("the owner: Allow opens the document cell, adds the title, sends the rest back as read", async () => {
    h.status.data = {
      availability: "policy_denies",
      workspaceId: "w1",
      canAllowInSpace: true,
      publicPagesOn: true,
      publication: null,
    };
    await mount();
    expect(section()).toBe("policyOff");
    await press("Allow public copies in this space");
    expect(h.policies).toHaveLength(1);
    const sent = h.policies[0] as {
      workspaceId: string;
      policy: { version: number; kinds: Record<string, any> };
    };
    expect(sent.workspaceId).toBe("w1");
    expect(sent.policy.version).toBe(1);
    expect(sent.policy.kinds.document.public).toEqual({
      read: "direct",
      create: "denied",
      fields: ["title", "price"],
    });
    expect(sent.policy.kinds.entity.public.read).toBe("denied");
  });

  it("anyone else: one line, no button", async () => {
    h.status.data = {
      availability: "policy_denies",
      workspaceId: "w1",
      canAllowInSpace: false,
      publicPagesOn: true,
      publication: null,
    };
    await mount();
    expect(host.textContent).toContain(
      "Public copies are off in this space. Its owner can allow them."
    );
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("a copy published before the policy closed: still live, can't be updated, can be stopped", async () => {
    h.status.data = LIVE("policy_denies");
    await mount();
    expect(section()).toBe("live");
    expect(button("Update the copy")).toBeUndefined();
    expect(button("Stop sharing")).toBeTruthy();
    expect(host.textContent).toContain("can’t be updated");
  });
});

describe("what the section says when it cannot act", () => {
  it("no share right: one line, and the pod is not asked", async () => {
    h.doc = {
      data: { document: { type: "markdown" }, canShare: false },
      error: null,
      isLoading: false,
    };
    h.status.data = LIVE();
    await mount();
    expect(section()).toBe("notAllowed");
    expect(h.queryOptions.every((o) => o.enabled === false)).toBe(true);
  });

  it("not opened yet: the pod is not asked", async () => {
    await mount(false);
    expect(h.queryOptions.every((o) => o.enabled === false)).toBe(true);
    expect(section()).toBe("checking");
  });

  it("a failed read: a failure with Try again, which asks again", async () => {
    h.status.error = new Error("boom");
    await mount();
    expect(section()).toBe("unread");
    await press("Try again");
    expect(h.refetches).toBe(1);
  });

  it("a web page: not offered yet, said plainly", async () => {
    h.doc = {
      data: { document: { type: "html" }, canShare: true },
      error: null,
      isLoading: false,
    };
    await mount();
    expect(section()).toBe("notText");
  });
});
