// @vitest-environment jsdom
/**
 * Share on a document that is not a web page (a text, a record's body, a stored
 * file), and on a page that has only its link, mounted for real (jsdom): the
 * REAL `ShareMenu`, its state, list and steps against a fake tRPC whose answers
 * a row sets. A web page's is `open/_views/document-share.dom.test.tsx`, a
 * view's `view-people.dom.test.tsx`.
 *
 * Rows that rule something out:
 *   - nothing is asked until Share opens, nor of a document that can have no
 *     public link; what nobody can do here has no row, and what somebody else
 *     can do says who;
 *   - the link copied is the one the pod gives, or the one a publish just
 *     handed out, never one the console builds;
 *   - a copy that is not known to be old is not said to be up to date;
 *   - a failed read is said, with ONE Try again that asks for it again, and is
 *     never drawn as "no link";
 *   - Stop asks first; the space's rule is opened with every other cell sent
 *     back as it was read;
 *   - ONE live region, outside the panel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  catalogProblems,
  setAmbientCatalogLocale,
} from "@synap-core/types/i18n";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  doc: { data: undefined as unknown, error: null as unknown },
  status: { data: undefined as unknown, error: null as unknown },
  /** What `shares.publicLink` answers. */
  link: { data: undefined as unknown, error: null as unknown },
  now: null as unknown,
  /** Every read asked again, by its name. */
  again: [] as string[],
  /** Was `shares.publicCopy` ever let ask? */
  asked: false,
  published: [] as unknown[],
  revoked: [] as unknown[],
  policies: [] as unknown[],
  publishAnswer: {} as unknown,
  onPublish: () => {},
  invalidate: async () => undefined as unknown,
  signed: "https://files.example/a.png" as string | null,
}));

vi.mock("../../../../lib/trpc", () => {
  const cell = (read: string, fields: string[] = []) => ({
    guest: { read: "direct", create: "proposal" },
    link: { read: "direct", create: "proposal" },
    public: { read, create: "denied", fields },
  });
  const again = (name: string) => async () => void h.again.push(name);
  return {
    trpc: {
      useUtils: () => ({
        documents: { get: { fetch: async () => ({}) } },
        shares: {
          publicCopy: { invalidate: () => h.invalidate() },
          publicLink: {
            invalidate: async () => undefined,
            reset: async () => undefined,
          },
          sharedNow: { invalidate: async () => undefined },
          getPolicy: {
            fetch: async () => ({
              entity: cell("denied"),
              document: cell("denied", ["price"]),
            }),
          },
        },
      }),
      documents: {
        get: {
          useQuery: () => ({
            ...h.doc,
            isLoading: false,
            refetch: again("documents.get"),
          }),
        },
        exportStatus: {
          useQuery: () => ({
            data: { pdfEngine: "ok", keep: "ok" },
            error: null,
          }),
        },
        exportPdf: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async () => ({
              status: "created",
              fileEntityId: "f1",
              title: "Q",
            }),
          }),
        },
      },
      shares: {
        sharedNow: { useQuery: () => ({ data: h.now, error: null }) },
        listPageShares: {
          useQuery: () => ({
            data: undefined,
            error: null,
            refetch: again("shares.listPageShares"),
          }),
        },
        sharePage: { useMutation: () => ({}) },
        updatePage: { useMutation: () => ({}) },
        unsharePage: { useMutation: () => ({}) },
        publicCopy: {
          useQuery: (_: unknown, { enabled }: { enabled?: boolean }) => {
            if (enabled) h.asked = true;
            return {
              data: enabled ? h.status.data : undefined,
              error: enabled ? h.status.error : null,
              refetch: again("shares.publicCopy"),
            };
          },
        },
        publicLink: {
          useQuery: (_: unknown, { enabled }: { enabled?: boolean }) => ({
            data: enabled ? h.link.data : undefined,
            error: enabled ? h.link.error : null,
            refetch: again("shares.publicLink"),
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
  };
});

vi.mock("../../media/use-stored-media", () => ({
  useStoredMedia: () => ({
    status: h.signed ? "ready" : "error",
    data: h.signed
      ? { url: h.signed, expiresAt: null, mimeType: "image/png" }
      : undefined,
    error: h.signed ? null : new Error("refused"),
    podConfigured: true,
    refetch() {},
  }),
}));
vi.mock("next/link", () => ({
  default: (p: { href: string; children?: ReactNode }) => (
    <a href={p.href}>{p.children}</a>
  ),
}));
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const { createContext, useContext } = await import("react");
  type P = Record<string, unknown> & { children?: ReactNode };
  const Pop = createContext({ open: false, flip: () => {} });
  return {
    ...real,
    Button: (p: P) => {
      const said = {
        "aria-label": p["aria-label"] as string | undefined,
        title: p.title as string | undefined,
        "data-color": (p.color as string | undefined) ?? "default",
        "data-share-row": p["data-share-row"] as string | undefined,
      };
      return p.href ? (
        <a href={p.href as string} {...said}>
          {p.children}
        </a>
      ) : (
        <button
          type="button"
          {...said}
          disabled={(p.isLoading as boolean) || undefined}
          onClick={() => (p.onPress as (() => void) | undefined)?.()}
        >
          {p.children}
          {p.endContent as ReactNode}
        </button>
      );
    },
    Input: (p: P) => (
      <>
        <input
          readOnly
          aria-label={p["aria-label"] as string}
          value={p.value as string}
        />
        {p.endContent as ReactNode}
      </>
    ),
    Popover: (p: P) => (
      <Pop.Provider
        value={{
          open: p.isOpen as boolean,
          flip: () => (p.onOpenChange as (v: boolean) => void)(!p.isOpen),
        }}
      >
        {p.children}
      </Pop.Provider>
    ),
    PopoverTrigger: (p: P) => {
      const { flip } = useContext(Pop);
      return (
        <span data-trigger="" onClick={flip}>
          {p.children}
        </span>
      );
    },
    PopoverContent: (p: P) =>
      useContext(Pop).open ? (
        <div role="dialog" aria-label={p["aria-label"] as string}>
          {p.children}
        </div>
      ) : null,
    Spinner: () => null,
    addToast: () => "",
  };
});

import { en, fr } from "../export/copy";
import { ShareMenu, shareLink } from "./share-menu";

const FILE = { via: "stored", documentId: "d1", mime: "image/png" } as const;
const LINK = "https://pages.example/d/kept";
const text = (over: Record<string, unknown> = {}) => ({
  document: { type: "markdown", mimeType: "text/markdown" },
  content: "# Q",
  canShare: true,
  canEdit: true,
  ...over,
});
const ALLOWED = {
  availability: "allowed",
  workspaceId: "w1",
  canAllowInSpace: false,
  publicPagesOn: true,
  publication: null,
};
const LIVE = {
  ...ALLOWED,
  publication: {
    live: true,
    publishedAt: new Date(2026, 11, 14),
    hasToken: true,
    behind: false,
  },
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  Object.assign(h, {
    doc: { data: text(), error: null },
    status: { data: ALLOWED, error: null },
    link: { data: { link: LINK, missing: null }, error: null },
    now: null,
    again: [],
    asked: false,
    published: [],
    revoked: [],
    policies: [],
    publishAnswer: { status: "republished" },
    onPublish: () => {},
    invalidate: async () => undefined,
    signed: "https://files.example/a.png",
  });
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: true,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  setAmbientCatalogLocale("en");
});

type Menu = Parameters<typeof ShareMenu>[0];
const draw = (props: Menu = { documentId: "d1" }) =>
  act(async () => root.render(<ShareMenu {...props} />));
const trigger = () => host.querySelector("[data-trigger] button")!;
const press = (el: Element | null | undefined, name = "the control") => {
  expect(el, name).toBeTruthy();
  return act(async () => {
    (el as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 0));
  });
};
const open = async (props?: Menu) => {
  await draw(props);
  await press(trigger());
};
const panel = () => host.querySelector("[role=dialog]")!;
const said = () => panel().textContent ?? "";
const button = (words: string) =>
  [...panel().querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === words
  );
const row = (name: string) =>
  panel().querySelector<HTMLElement>(`[data-share-row="${name}"]`);
const rows = () =>
  [...panel().querySelectorAll<HTMLElement>("[data-share-row]")].map(
    (r) => r.dataset.shareRow
  );
const step = () =>
  panel().querySelector("[data-share-step]")!.getAttribute("data-share-step");
const filled = () =>
  [...panel().querySelectorAll("[data-color=primary], [data-color=danger]")]
    .map((b) => b.textContent)
    .filter((b) => b !== "Stop sharing" || step() === "stopPublic");
const heard = () => host.querySelector("[data-share-live]")!.textContent;
const linkField = () =>
  panel().querySelector<HTMLInputElement>('input[aria-label="Public link"]');

describe("the list", () => {
  it("a text nobody has: its public link, its copies, the team's link; none filled", async () => {
    await open();
    expect(step()).toBe("home");
    expect(rows()).toEqual(["public", "download"]);
    expect(button("Copy link for your team")).toBeTruthy();
    expect(filled()).toEqual([]);
    expect(panel().querySelector("[data-shared-list]")).toBeNull();
    // Nobody is invited to a text by name, so nothing says so.
    expect(said()).not.toMatch(/invite|email/i);
  });

  it("with a link: it comes first, with Copy beside it", async () => {
    h.status.data = LIVE;
    await open();
    expect(said()).toContain("Shared now");
    expect(row("public")!.textContent).toContain("Anyone with the link");
    expect(button("Copy public link")).toBeTruthy();
    expect(filled()).toEqual([]);
  });

  it("somebody who only reads it is told who can, and is not asked about", async () => {
    h.doc.data = text({ canShare: false, canEdit: false });
    await open();
    expect(rows()).toEqual(["download"]);
    expect(said()).toContain("Only people who can edit this document");
    expect(h.asked).toBe(false);
  });

  it("somebody who may edit it is told the pod's own reason, never that they may not", async () => {
    h.doc.data = text({ canShare: false });
    for (const [refusal, words] of [
      ["session_report", "the report of a work session"],
      ["capture", "This is a capture"],
      ["library_item", "kept in your Library"],
      ["item_in_trash", "is in the trash"],
      ["part_of_another", "part of something else"],
      ["pod_wide", "isn’t in a space"],
      ["no_owner", "doesn’t belong to an item"],
    ] as const) {
      act(() => root.unmount());
      root = createRoot(host);
      h.status.data = { ...ALLOWED, availability: "refused", refusal };
      await open();
      expect(h.asked).toBe(true);
      expect(said()).toContain(words);
      expect(said()).not.toContain("Only people who can edit");
    }
  });

  it("nothing is asked until it opens", async () => {
    await draw();
    expect(h.asked).toBe(false);
    await press(trigger());
    expect(h.asked).toBe(true);
  });

  it("a stored file: its own download and the team's link, no row that can never work", async () => {
    h.doc.data = text({ document: { type: "file", mimeType: "image/png" } });
    await open({ documentId: "d1", file: FILE });
    expect(rows()).toEqual(["download"]);
    expect(row("download")!.textContent).toBe("Download");
    expect(row("download")!.getAttribute("href")).toBe(h.signed);
    expect(panel().querySelector("[data-share-still]")).toBeNull();
    expect(h.asked).toBe(false);
  });

  it("a file whose link could not be made, or read by somebody who may not edit it: the team's link alone", async () => {
    h.signed = null;
    h.doc.data = text({
      document: { type: "file", mimeType: "image/png" },
      canShare: false,
    });
    await open({ documentId: "d1", file: FILE });
    expect(rows()).toEqual([]);
    expect(said()).toBe("ShareCopy link for your team");
  });

  it("no document at all: the team's link alone", async () => {
    await open({});
    expect(said()).toBe("ShareCopy link for your team");
    expect(h.asked).toBe(false);
  });
});

describe("the team's link", () => {
  const clipboard = (writeText: (words: string) => Promise<void>) =>
    vi.stubGlobal("navigator", { clipboard: { writeText } });

  it("is the object's own page, wherever it is drawn, and is said to be copied", async () => {
    const copied: string[] = [];
    clipboard(async (words) => void copied.push(words));
    await open({ documentId: "d1", path: "/open/entity/e1" });
    await press(button("Copy link for your team"));
    expect(copied).toEqual([`${window.location.origin}/open/entity/e1`]);
    expect(heard()).toBe("Link copied");
    const here = {
      href: "https://a.example/x?y=1",
      origin: "https://a.example",
    };
    expect(shareLink(null, here)).toBe("https://a.example/x?y=1");
    expect(shareLink("/open/entity/e 1", here)).toBe(
      "https://a.example/open/entity/e%201"
    );
  });

  it("refused by the clipboard: said aloud and in view", async () => {
    clipboard(async () => {
      throw new Error("denied");
    });
    await open();
    await press(button("Copy link for your team"));
    expect(heard()).toContain("Couldn’t copy the link");
    expect(
      panel().querySelector("[data-share-copy-failed]")?.textContent
    ).toContain("Couldn’t copy the link");
  });
});

describe("the button", () => {
  it("shows a public link before it is opened, in its mark and its name", async () => {
    h.now = { publicLink: true, people: null };
    await draw();
    expect(trigger().querySelector("[data-shared-mark]")).toBeTruthy();
    expect(trigger().getAttribute("aria-label")).toBe(
      "Share. Shared with a public link"
    );
  });

  it("claims nothing when that is not known", async () => {
    await draw();
    expect(trigger().querySelector("[data-shared-mark]")).toBeNull();
    expect(trigger().textContent).toBe("Share");
    expect(trigger().getAttribute("aria-label")).toBeNull();
    expect(trigger().getAttribute("title")).toBeNull();
  });

  it("opens a dialog named Share, with one live region outside it", async () => {
    await open();
    expect(panel().getAttribute("aria-label")).toBe("Share");
    const live = host.querySelectorAll("[data-share-live]");
    expect(live).toHaveLength(1);
    expect(panel().contains(live[0]!)).toBe(false);
  });
});

describe("the public link", () => {
  it("is created from its step, told it is a copy; the link the pod returned is there, once", async () => {
    h.link.data = { link: null, missing: "not_kept" };
    h.publishAnswer = {
      status: "published",
      token: "tok-1",
      pageUrl: "https://pages.example/d/tok-1",
    };
    h.onPublish = () => {
      h.status.data = LIVE;
    };
    await open();
    await press(row("public"));
    expect(said()).toContain("can read a copy of this text");
    expect(said()).toContain("changes only when you update it");
    expect(filled()).toEqual(["Create link"]);
    await press(button("Create link"));
    expect(h.published).toEqual([
      { resourceType: "document", resourceId: "d1" },
    ]);
    expect(linkField()!.value).toBe("https://pages.example/d/tok-1");
    expect(said()).toContain("shown only once");
    expect(heard()).toBe("Public link created");
  });

  it("the one the pod kept is copied, with nothing said of a last chance", async () => {
    h.status.data = LIVE;
    await open();
    await press(row("public"));
    expect(linkField()!.value).toBe(LINK);
    expect(filled()).toEqual(["Copy link"]);
    expect(said()).not.toContain("shown only once");
  });

  it.each([
    ["same", "The link shows the text as it is now."],
    ["release", "The link shows this document’s release."],
    ["held", "Only people who can edit it can update the link."],
  ])(
    "%s: said, of the text only, and no Update that would change nothing",
    async (state, words) => {
      h.status.data = {
        ...LIVE,
        publication: { ...LIVE.publication, text: state },
      };
      await open();
      expect(row("public")!.textContent).not.toContain("older");
      await press(row("public"));
      expect(said()).toContain(words);
      expect(button("Update")).toBeUndefined();
      expect(button("Stop sharing")).toBeTruthy();
      if (state !== "same") expect(said()).not.toContain("as it is now");
    }
  );

  it("not compared: a failure with Try again, never that it is up to date, and still stopped", async () => {
    h.status.data = {
      ...LIVE,
      publication: { ...LIVE.publication, text: "unread" },
    };
    await open();
    await press(row("public"));
    expect(said()).toContain("Couldn’t check whether the text changed since.");
    expect(said()).not.toMatch(/as it is now|up to date/);
    expect(button("Stop sharing")).toBeTruthy();
    await press(button("Try again"));
    expect(h.again).toEqual(["shares.publicCopy"]);
  });

  it("the text would not rest: said so, nothing was published, and no other words", async () => {
    h.onPublish = () => {
      throw Object.assign(new Error("still being changed"), {
        data: { code: "CONFLICT", reasonCode: "TEXT_STILL_CHANGING" },
      });
    };
    await open();
    await press(row("public"));
    await press(button("Create link"));
    expect(panel().querySelector("[role=alert]")!.textContent).toBe(
      "The text is still being changed, so nothing was published. Try again in a moment."
    );
  });

  it("the text could not be saved: that did not work, and nothing was published", async () => {
    h.onPublish = () => {
      throw Object.assign(new Error("not saved"), {
        data: { code: "PRECONDITION_FAILED" },
      });
    };
    await open();
    await press(row("public"));
    await press(button("Create link"));
    expect(panel().querySelector("[role=alert]")!.textContent).toBe(
      "That didn’t work, so nothing was published."
    );
  });

  it("an older pod, which does not compare: of which day it is, that it may have changed, never that it is up to date", async () => {
    h.status.data = LIVE;
    await open();
    expect(row("public")!.textContent).not.toContain("older");
    await press(row("public"));
    expect(said()).toContain("Copy made on 14 Dec");
    expect(said()).toContain("the text may have changed since");
    expect(said()).not.toMatch(/newest|up to date/);
    await press(button("Update"));
    expect(h.published).toHaveLength(1);
    expect(said()).toContain("The link was updated.");
    expect(said()).not.toMatch(/newest|up to date/);
  });

  it("known to be old: marked on the list, and one Update", async () => {
    h.status.data = {
      ...LIVE,
      publication: { ...LIVE.publication, behind: true },
    };
    await open();
    expect(row("public")!.textContent).toContain("Shows an older version");
    await press(row("public"));
    expect(said()).toContain("The text changed since you shared it.");
    expect(said()).not.toContain("may have changed");
    expect(
      [...panel().querySelectorAll("button")].filter(
        (b) => b.textContent === "Update"
      )
    ).toHaveLength(1);
  });

  it("its link could not be read: a failure with Try again, never 'can't be shown again'", async () => {
    h.status.data = LIVE;
    h.link = { data: undefined, error: new Error("boom") };
    await open();
    await press(row("public"));
    expect(said()).toContain("Couldn’t read the link.");
    expect(said()).not.toContain("can’t be shown again");
    await press(button("Try again"));
    expect(h.again).toEqual(["shares.publicLink"]);
  });

  it("the pod did not keep it: said, with no empty field to copy", async () => {
    h.status.data = LIVE;
    h.link.data = { link: null, missing: "not_kept" };
    await open();
    expect(button("Copy public link")).toBeUndefined();
    await press(row("public"));
    expect(linkField()).toBeNull();
    expect(said()).toContain("This link can’t be shown again.");
  });

  it("Stop asks first, Back keeps it, and only the press after stops it", async () => {
    h.status.data = LIVE;
    await open();
    await press(row("public"));
    await press(button("Stop sharing"));
    expect(step()).toBe("stopPublic");
    expect(h.revoked).toEqual([]);
    await press(button("Back"));
    expect(step()).toBe("public");
    await press(button("Stop sharing"));
    h.status.data = ALLOWED;
    await press(button("Stop sharing"));
    expect(h.revoked).toEqual([{ resourceType: "document", resourceId: "d1" }]);
    expect(step()).toBe("home");
    expect(heard()).toBe("Stopped sharing the public link");
  });

  it("what failed is not said again once Share was closed", async () => {
    h.status.data = LIVE;
    h.onPublish = () => {
      throw new Error("boom");
    };
    await open();
    await press(row("public"));
    await press(button("Update"));
    expect(panel().querySelector("[role=alert]")).toBeTruthy();
    await press(trigger());
    await press(trigger());
    expect(step()).toBe("home");
    await press(row("public"));
    expect(panel().querySelector("[role=alert]")).toBeNull();
  });

  it("done, but not read again after: said, never an unhandled rejection", async () => {
    h.status.data = LIVE;
    h.invalidate = async () => {
      throw new Error("offline");
    };
    await open();
    await press(row("public"));
    await press(button("Update"));
    expect(said()).toContain("couldn’t be checked again");
    expect(heard()).toContain("couldn’t be checked again");
  });

  it("the space's public pages are off: marked, and said to show nothing", async () => {
    h.status.data = { ...LIVE, publicPagesOn: false };
    await open();
    expect(row("public")!.textContent).toContain("Shows nothing for now");
    await press(row("public"));
    expect(said()).toContain("the link shows nothing until its owner");
  });
});

describe("the space's rule", () => {
  it("its owner opens it with the link: the title added, every other cell sent back as read", async () => {
    h.status.data = {
      ...ALLOWED,
      availability: "policy_denies",
      canAllowInSpace: true,
    };
    await open();
    await press(row("public"));
    expect(said()).toContain("This turns them on for everyone in it.");
    await press(button("Turn on and create link"));
    expect(h.policies).toHaveLength(1);
    const sent = h.policies[0] as {
      workspaceId: string;
      policy: {
        version: number;
        kinds: Record<string, { public: { read: string } }>;
      };
    };
    expect(sent.workspaceId).toBe("w1");
    expect(sent.policy.version).toBe(1);
    expect(sent.policy.kinds.document!.public).toEqual({
      read: "direct",
      create: "denied",
      fields: ["title", "price"],
    });
    expect(sent.policy.kinds.entity!.public.read).toBe("denied");
    expect(h.published).toHaveLength(1);
  });

  it("anybody else: who can, and no way in", async () => {
    h.status.data = { ...ALLOWED, availability: "policy_denies" };
    await open();
    expect(said()).toContain(
      "Public links are off in this space. Its owner can allow them."
    );
    expect(row("public")).toBeNull();
  });

  it("closed since: the link stays, can be stopped, and is not updated", async () => {
    h.status.data = { ...LIVE, availability: "policy_denies" };
    await open();
    await press(row("public"));
    expect(linkField()!.value).toBe(LINK);
    expect(button("Update")).toBeUndefined();
    expect(button("Stop sharing")).toBeTruthy();
  });
});

describe("what could not be read", () => {
  it("the link: said, not drawn as none, and Try again asks for it", async () => {
    h.status = { data: undefined, error: new Error("boom") };
    await open();
    expect(said()).toContain("Couldn’t check whether this has a public link.");
    expect(rows()).toEqual(["download"]);
    await press(button("Try again"));
    expect(h.again).toEqual(["shares.publicCopy"]);
  });

  it("the document itself: Try again asks for the document, which nothing was asked after", async () => {
    h.doc = { data: undefined, error: new Error("boom") };
    await open();
    expect(rows()).toEqual([]);
    expect(said()).toContain("Couldn’t check whether this has a public link.");
    expect(said()).toContain("Couldn’t read the document");
    expect(
      [...panel().querySelectorAll("button")].filter(
        (b) => b.textContent === "Try again"
      )
    ).toHaveLength(1);
    await press(button("Try again"));
    expect(h.again).toEqual(["documents.get"]);
    expect(h.asked).toBe(false);
  });
});

describe("its copies", () => {
  it("are one step further; Back leads to the row it was opened from", async () => {
    await open();
    await press(row("download"));
    expect(step()).toBe("download");
    expect(rows()).toEqual(["pdf", "markdown", "print"]);
    expect(filled()).toEqual([]);
    await press(button("Back"));
    expect(document.activeElement).toBe(row("download"));
  });

  it("a PDF made there can be opened there, and the list says it is ready", async () => {
    await open();
    await press(row("download"));
    await press(row("pdf"));
    expect(panel().querySelector("[data-share-still=pdf]")).toBeTruthy();
    expect(said()).toContain("PDF ready");
    // The others stay.
    expect(rows()).toEqual(["markdown", "print"]);
    await press(button("Back"));
    expect(row("download")!.textContent).toContain("PDF ready");
  });
});

describe("words", () => {
  it("every English key has its French, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });

  it("speaks French, and gives nobody a gender", async () => {
    setAmbientCatalogLocale("fr");
    h.status.data = LIVE;
    await open();
    expect(trigger().textContent).toBe("Partager");
    expect(said()).toContain("Télécharger une copie");
    await press(row("public"));
    expect(said()).toContain("le texte a pu changer depuis");
    expect(fr["share.person.list.invited"]).toBe("Invitation créée");
  });
});
