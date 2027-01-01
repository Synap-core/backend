// @vitest-environment jsdom
/**
 * Share › Public copy, mounted for real (jsdom): the REAL `usePublicCopy`
 * and `PublicSection` against a fake tRPC whose answers a row sets.
 *
 * Rows that rule something out:
 *   - Publish sends the document to `shares.publish`, and the page link THAT
 *     publish returned is what Copy public link copies (reachability: the
 *     `pageUrl` arrives in the button, not a link the console builds);
 *   - a live copy's link is the one the pod gives back; one it did not keep
 *     says so (never a copy button with nothing to copy), and one it could
 *     not read is a failure, never "not kept";
 *   - Stop sharing asks first (named question, Keep sharing focused), and
 *     only the confirm revokes;
 *   - the policy's refusal: the owner gets Allow (the policy edit:
 *     document cell opened, title added), anyone else one line and no
 *     button; a copy published before the policy closed stays live, cannot
 *     be updated, can be stopped;
 *   - no share right: one line, and the pod is not asked;
 *   - a failed read is a failure with Try again, never a calm state, and
 *     Try again re-reads the read that failed (the document's, or the
 *     copy's status);
 *   - a Stop confirm and a failure line do not survive the popover closing;
 *     a re-read that fails after an act is a failure line;
 *   - public pages off: the mark is not the healthy one;
 *   - a document the public page does not draw: the pod is not asked;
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
  /** What `shares.publicLink` answers. */
  link: { data: undefined as unknown, error: null as unknown },
  linkRefetches: 0,
  queryOptions: [] as Array<{ enabled?: boolean }>,
  refetches: 0,
  docRefetches: 0,
  invalidate: async () => undefined as unknown,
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
        publicCopy: { invalidate: () => h.invalidate() },
        publicLink: {
          invalidate: async () => undefined,
          reset: async () => undefined,
        },
        sharedNow: { invalidate: async () => undefined },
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
    documents: {
      get: {
        useQuery: () => ({
          ...h.doc,
          refetch: async () => {
            h.docRefetches += 1;
          },
        }),
      },
    },
    shares: {
      // A page shared by name (`people-steps.dom.test.tsx`).
      listPageShares: {
        useQuery: () => ({ data: undefined, error: null }),
      },
      sharePage: { useMutation: () => ({}) },
      updatePage: { useMutation: () => ({}) },
      unsharePage: { useMutation: () => ({}) },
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
      publicLink: {
        useQuery: (_input: unknown, options: { enabled?: boolean }) => ({
          data: options.enabled ? h.link.data : undefined,
          error: options.enabled ? h.link.error : null,
          refetch: async () => {
            h.linkRefetches += 1;
          },
        }),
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
    // Each time it opens, not each time it draws.
  }, [open]);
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
  h.link = { data: { link: null, missing: "not_kept" }, error: null };
  h.linkRefetches = 0;
  h.queryOptions.length = 0;
  h.refetches = 0;
  h.docRefetches = 0;
  h.invalidate = async () => undefined;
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
/** The popover closes, then opens again (the page keeps the section's state). */
async function reopen() {
  await mount(false);
  await mount(true);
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
    await press("Create a public link");
    expect(h.published).toEqual([
      { resourceType: "document", resourceId: "d1" },
    ]);
    expect(section()).toBe("live");
    expect(host.textContent).toContain("Published 14 Dec");
    expect(host.querySelector("[data-copy]")?.getAttribute("data-copy")).toBe(
      "https://admin.alice.pod.synap.live/d/tok-1"
    );
    // The pod did not keep it, so it is shown once: said beside it.
    expect(host.querySelector("[data-public-link-once]")?.textContent).toBe(
      "Copy this link now: it is shown only once. If you lose it, stop sharing and create it again."
    );
    expect(said).toContain("Public link created");
  });

  it("live: the link the pod kept is copied, with nothing said of a last chance", async () => {
    h.status.data = LIVE();
    h.link.data = { link: "https://admin.x/d/kept", missing: null };
    await mount();
    expect(host.querySelector("[data-copy]")?.getAttribute("data-copy")).toBe(
      "https://admin.x/d/kept"
    );
    expect(host.querySelector("[data-public-link-once]")).toBeNull();
  });

  it("live, but its link could not be read: a failure with Try again, never 'not kept'", async () => {
    h.status.data = LIVE();
    h.link = { data: undefined, error: new Error("boom") };
    await mount();
    expect(host.textContent).toContain("Couldn’t read the link.");
    expect(host.querySelector("[data-public-link-not-held]")).toBeNull();
    await press("Try again");
    expect(h.linkRefetches).toBe(1);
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
    expect(host.textContent).toContain("Stop sharing the public link?");
    expect(document.activeElement?.textContent).toBe("Keep sharing");
    await press("Keep sharing");
    expect(section()).toBe("live");
    await press("Stop sharing");
    h.status.data = { ...LIVE(), publication: null };
    await press("Stop sharing");
    expect(h.revoked).toEqual([{ resourceType: "document", resourceId: "d1" }]);
    expect(said).toContain("Stopped sharing the public link");
  });

  it("a Stop confirm, or a failure line, does not survive the popover closing", async () => {
    h.status.data = LIVE();
    await mount();
    await press("Stop sharing");
    expect(section()).toBe("confirmStop");
    await reopen();
    expect(section()).toBe("live");
    expect(h.revoked).toEqual([]);
    // A failed update leaves its line; opening Share again starts clean.
    h.onPublish = () => {
      throw new Error("boom");
    };
    await press("Update the copy");
    expect(host.querySelector("[data-public-failed]")).toBeTruthy();
    await reopen();
    expect(host.querySelector("[data-public-failed]")).toBeNull();
  });

  it("a re-read that fails after an act is a failure line, never an unhandled rejection", async () => {
    h.status.data = LIVE();
    await mount();
    h.publishAnswer = { status: "republished" };
    h.invalidate = async () => {
      throw new Error("offline");
    };
    await press("Update the copy");
    expect(
      host
        .querySelector("[data-public-failed]")
        ?.getAttribute("data-public-failed")
    ).toBe("refresh");
    expect(said).toContain(
      "Done, but the public link couldn’t be checked again. Close and reopen Share to see where it stands."
    );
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
    await press("Allow public links in this space");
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
      "Public links are off in this space. Its owner can allow them."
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

  it("public pages off: the mark is not the healthy one, and the line says the link shows nothing", async () => {
    h.status.data = { ...LIVE(), publicPagesOn: false };
    await mount();
    expect(section()).toBe("live");
    expect(host.querySelector("[data-public-pages-off]")).toBeTruthy();
    expect(host.innerHTML).toContain("status-stale");
    expect(host.innerHTML).not.toContain("status-healthy");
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

  it("a failed DOCUMENT read: Try again reads the document again (the read that failed)", async () => {
    h.doc = { data: undefined, error: new Error("boom"), isLoading: false };
    await mount();
    expect(section()).toBe("unread");
    await press("Try again");
    expect(h.docRefetches).toBe(1);
    // The copy's status was never asked: nothing of it to read again.
    expect(h.refetches).toBe(0);
  });

  it("a web page: not offered yet, said plainly", async () => {
    h.doc = {
      data: { document: { type: "html" }, canShare: true },
      error: null,
      isLoading: false,
    };
    await mount();
    expect(section()).toBe("notText");
    // Nothing to offer: the pod is not asked about a copy.
    expect(h.queryOptions.every((o) => o.enabled === false)).toBe(true);
  });
});
