// @vitest-environment jsdom
/**
 * Share on a web page's own address, from the REAL document view down to the
 * calls the pod gets: `DocumentView`, the reader, the panel and its sections are
 * the shipped ones. Behind them is a small pod (`pod`, below) that keeps the
 * page's text, its versions, who has it and the space's rule, and answers as
 * `services/sharing/{page-sending,page-share,public-copy}.ts` do (their own
 * tests hold those answers). HeroUI's controls are drawn plain; the frame is
 * not run here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { writtenPage } from "./__tests__/written-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Fields = Record<string, unknown>;
type Version = { id: string; number: number; html: string; release?: number };

const h = vi.hoisted(() => ({
  pod: {} as Record<string, unknown>,
  calls: [] as [string, Record<string, unknown>][],
  rev: 0,
  heard: new Set<() => void>(),
}));

const PAGE = "aaaaaaaa-0000-4000-8000-000000000002";
interface Pod {
  html: string;
  versions: Version[];
  canEdit: boolean;
  madeFrom: unknown;
  partOf: string | null;
  reads: { op: string; kind: string | null; goesOut: boolean }[] | null;
  /** `saveVersion` writes the version (a job on the pod); false = it never lands. */
  saves: boolean;
  policy: "allowed" | "policy_denies";
  owns: boolean;
  askWho: string | null;
  published: { versionId: string } | null;
  people: { shareId: string; email: string; versionId: string }[];
  sendingFails: boolean;
  /** A pod from before `shares.pageSending`. */
  older: boolean;
}
const pod = () => h.pod as unknown as Pod;
const refusal = (code: string, message = "") =>
  Object.assign(new Error(message), { data: { code } });

const newest = () => pod().versions.at(-1)!;
const sent = (v: Version) => ({
  id: v.id,
  number: v.number,
  createdAt: new Date(Date.now() - 5 * 60_000),
  isCurrent: v.html === pod().html,
});

const answers: Record<string, (input: Fields) => unknown> = {
  "documents.get": () => ({
    document: {
      id: PAGE,
      title: "Season plan",
      type: "html",
      mimeType: "text/html",
      size: pod().html.length,
      workspaceId: "w1",
      updatedAt: null,
      storageKey: "k",
      storageUrl: null,
    },
    content: pod().html,
    canEdit: pod().canEdit,
    // As the pod answers it: false whenever the space's rule says no.
    canShare: pod().canEdit && pod().policy === "allowed",
  }),
  "documents.getAt": () => ({
    document: { title: "Season plan", releasedVersionId: null },
    content: pod().html,
  }),
  "documents.pageSource": () => ({ madeFrom: pod().madeFrom }),
  "documents.madePages": () => ({ pages: [], truncated: false }),
  "documents.exportStatus": () => ({ pdfEngine: "ok", keep: "ok" }),
  "workspaces.list": () => [{ id: "w1", name: "Operations" }],
  "proposals.list": () => ({ items: [], pagination: { hasMore: false } }),
  "renderers.status": () => ({ bundle: null, defaults: {}, installed: [] }),
  "surfaces.context": () => ({ brand: null }),
  "shares.pageSending": () => {
    if (pod().older)
      throw refusal(
        "NOT_FOUND",
        'No procedure found on path "shares.pageSending"'
      );
    if (pod().sendingFails) throw refusal("INTERNAL_SERVER_ERROR");
    const released = pod().versions.find((v) => v.release);
    return {
      partOf: pod().partOf,
      reads: pod().reads,
      versions: pod().canEdit
        ? {
            newest: sent(newest()),
            released: released
              ? { ...sent(released), releaseNumber: released.release }
              : null,
          }
        : null,
    };
  },
  "shares.listPageShares": () => {
    if (!pod().canEdit) throw refusal("FORBIDDEN");
    return {
      latestVersion: { id: newest().id, number: newest().number },
      allowed: true,
      truncated: false,
      people: pod().people.map((p) => ({
        ...p,
        name: null,
        status: "joined",
        behind: p.versionId !== newest().id,
        expiresAt: null,
      })),
    };
  },
  "shares.publicCopy": () => ({
    availability: pod().canEdit ? pod().policy : "refused",
    refusal: pod().canEdit ? null : "not_allowed",
    workspaceId: "w1",
    canAllowInSpace: pod().policy === "policy_denies" && pod().owns,
    askWho: pod().owns ? null : pod().askWho,
    publicPagesOn: true,
    publication: pod().published && {
      live: true,
      publishedAt: new Date(2026, 11, 30),
      hasToken: true,
    },
  }),
  "shares.getPolicy": () => ({
    document: { public: { read: "denied", create: "denied", fields: [] } },
  }),
};

const acts: Record<string, (input: Fields) => unknown> = {
  "documents.saveVersion": () => {
    if (pod().saves)
      pod().versions.push({
        id: `v${newest().number + 1}`,
        number: newest().number + 1,
        html: pod().html,
      });
    return { status: "requested" };
  },
  "shares.sharePage": (input) => {
    pod().people.push({
      shareId: "s1",
      email: input.email as string,
      versionId: input.versionId as string,
    });
    return {
      status: "created",
      shareId: "s1",
      email: input.email,
      expiresAt: null,
      person: { status: "invited", emailSent: true },
    };
  },
  "shares.updatePage": () => ({
    status: "updated",
    email: "b@example.com",
    expiresAt: null,
    person: { status: "joined", emailSent: false },
  }),
  "shares.publish": () => {
    const v = pod().versions.find((x) => x.release) ?? newest();
    pod().published = { versionId: v.id };
    return { status: "published", token: "t", pageUrl: "https://pod.test/d/t" };
  },
  "shares.setPolicy": () => {
    pod().policy = "allowed";
    return {};
  },
  "documents.exportPdf": () => ({
    status: "created",
    fileEntityId: "f1",
    title: "PDF",
  }),
};

vi.mock("../../../lib/trpc", async () => {
  const { useSyncExternalStore } = await import("react");
  const cache = new Map<string, unknown>();
  const ask = (path: string, input: unknown) => {
    const key = `${h.rev}:${path}:${JSON.stringify(input)}`;
    if (!cache.has(key)) {
      let out: unknown;
      try {
        out = {
          data: answers[path]?.((input ?? {}) as Fields),
          error: null,
        };
      } catch (error) {
        out = { data: undefined, error };
      }
      cache.set(key, out);
    }
    return cache.get(key) as { data: unknown; error: unknown };
  };
  const tell = () => {
    h.rev += 1;
    h.heard.forEach((f) => f());
  };
  const procedure = (path: string) => ({
    useQuery: (
      input: unknown,
      { enabled = true }: { enabled?: boolean } = {}
    ) => {
      useSyncExternalStore(
        (f) => {
          h.heard.add(f);
          return () => h.heard.delete(f);
        },
        () => h.rev
      );
      const { data, error } = enabled
        ? ask(path, input)
        : { data: undefined, error: null };
      return {
        data,
        error,
        isError: error !== null,
        isLoading: enabled && data === undefined && error === null,
        isFetching: false,
        isSuccess: data !== undefined,
        refetch: async () => {
          tell();
          return ask(path, input);
        },
      };
    },
    useInfiniteQuery: () => ({
      data: undefined,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      refetch() {},
      fetchNextPage() {},
    }),
    useMutation: () => ({
      isPending: false,
      isError: false,
      error: null,
      reset() {},
      mutate() {},
      mutateAsync: async (input: Fields) => {
        h.calls.push([path, input]);
        const out = acts[path]?.(input);
        tell();
        return out;
      },
    }),
    fetch: async (input: unknown) => ask(path, input).data,
    invalidate: async () => tell(),
  });
  /** `trpc.a.b.useQuery`, whatever the depth of the path. */
  const at = (path: string): unknown =>
    new Proxy(path ? procedure(path) : {}, {
      get: (target, key) =>
        typeof key !== "string" || key === "then"
          ? undefined
          : key === "useUtils"
            ? () => at("")
            : key in target
              ? (target as Record<string, unknown>)[key]
              : at(path ? `${path}.${key}` : key),
    });
  return { trpc: at("") };
});

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRouter: () => ({ push() {}, replace() {} }),
  usePathname: () => `/open/document/${PAGE}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: (p: { href: string; children?: ReactNode }) => (
    <a href={p.href}>{p.children}</a>
  ),
}));
vi.mock("../../_lib/object/document-delete/document-more-menu", () => ({
  DocumentMoreMenu: () => null,
}));
// The frame itself has its own tests; here, what it is handed.
vi.mock("../../_lib/object/content/html-frame", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  HtmlFrame: (p: { html: string }) => <div data-frame={p.html} />,
  HtmlPageBody: (p: { html: string }) => <div data-page={p.html} />,
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const { createContext, useContext, useState } = await import("react");
  type P = Record<string, unknown> & { children?: ReactNode };
  const Button = (p: P) => (
    <button
      type={p.type === "submit" ? "submit" : "button"}
      aria-label={p["aria-label"] as string}
      data-color={(p.color as string) ?? "default"}
      disabled={(p.isLoading as boolean) || undefined}
      onClick={() => (p.onPress as (() => void) | undefined)?.()}
    >
      {p.children}
    </button>
  );
  const Pass = (p: P) => <>{p.children}</>;
  const Pop = createContext({ open: false, flip: () => {} });
  /** Held by its owner (`isOpen`) or on its own, as HeroUI's. */
  const Popover = (p: P) => {
    const [own, setOwn] = useState(false);
    const open = (p.isOpen as boolean | undefined) ?? own;
    const flip = () => {
      setOwn(!open);
      (p.onOpenChange as ((v: boolean) => void) | undefined)?.(!open);
    };
    return <Pop.Provider value={{ open, flip }}>{p.children}</Pop.Provider>;
  };
  const PopoverTrigger = (p: P) => {
    const { flip } = useContext(Pop);
    return <span onClick={flip}>{p.children}</span>;
  };
  const PopoverContent = (p: P) =>
    useContext(Pop).open ? <div role="dialog">{p.children}</div> : null;
  const Input = (p: P) => (
    <input
      type={(p.type as string) ?? "text"}
      aria-label={(p["aria-label"] ?? p.label) as string}
      value={p.value as string}
      onChange={(e) => (p.onValueChange as (v: string) => void)(e.target.value)}
    />
  );
  const Listbox = (p: P) => (
    <ul>
      {(p.children as ReactElement[]).map((item) => (
        <li key={item.key}>
          <button
            type="button"
            onClick={() => (p.onAction as (k: unknown) => void)(item.key)}
          >
            {item}
          </button>
        </li>
      ))}
    </ul>
  );
  return {
    ...real,
    Button,
    Popover,
    PopoverTrigger,
    PopoverContent,
    Input,
    Select: () => null,
    SelectItem: () => null,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu: Pass,
    DropdownItem: Button,
    Listbox,
    ListboxItem: Pass,
    Spinner: () => null,
    addToast: () => "",
  };
});

import { DocumentView } from "./document-view";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  const html = writtenPage(980_000);
  const start: Pod = {
    html,
    versions: [{ id: "v1", number: 1, html }],
    canEdit: true,
    madeFrom: null,
    partOf: null,
    reads: [],
    saves: true,
    policy: "policy_denies",
    owns: true,
    askWho: null,
    published: null,
    people: [],
    sendingFails: false,
    older: false,
  };
  h.pod = start as unknown as Record<string, unknown>;
  h.calls.length = 0;
  h.rev += 1;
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
});

const press = (el: Element | null | undefined) => {
  expect(el, "the control to press").toBeTruthy();
  return act(async () => (el as HTMLElement).click());
};
const button = (words: string, within: Element = host) =>
  [...within.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === words
  );
const panel = () => host.querySelector('[role="dialog"]')!;
const said = () => panel().textContent ?? "";
const field = (label: string) =>
  panel().querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
const write = (label: string, value: string) =>
  act(async () => {
    const el = field(label);
    expect(el, `the field ${label}`).toBeTruthy();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
const openShare = async () => {
  await act(async () => root.render(<DocumentView id={PAGE} />));
  await press(button("Share"));
};
const invite = async (email = "a@example.com") => {
  await write("Email address", email);
  await press(button("Invite", panel()));
};
const did = (path: string) =>
  h.calls.filter(([p]) => p === path).map(([, input]) => input);
const filled = () =>
  [...panel().querySelectorAll('[data-color="primary"]')].map(
    (b) => b.textContent
  );

describe("a page somebody wrote, that needs nothing but itself", () => {
  it("is sent to a person: the version named, then sent", async () => {
    await openShare();
    expect(said()).toContain("Sends version 1 (5m ago).");
    const open = [...panel().querySelectorAll("a")].find(
      (a) => a.textContent === "Open it"
    );
    expect(open?.getAttribute("href")).toBe(`/open/document/${PAGE}?at=v1`);
    await invite();
    expect(did("shares.sharePage")).toMatchObject([
      { documentId: PAGE, versionId: "v1", email: "a@example.com" },
    ]);
    // It already held the page as it is: nothing to save.
    expect(did("documents.saveVersion")).toEqual([]);
    expect(said()).toContain("Invitation sent to a@example.com.");
  });

  it("a person comes first, one button is filled, and nothing is said of data or limits", async () => {
    await openShare();
    const titles = [...panel().querySelectorAll("h2")].map(
      (x) => x.textContent
    );
    expect(titles).toEqual([
      "Share with a person",
      "Send a link",
      "Public copy",
      "Download a copy",
    ]);
    expect(filled()).toEqual(["Copy link"]);
    await write("Email address", "a@example.com");
    expect(filled()).toEqual(["Invite"]);
    expect(panel().querySelector("[data-goes-out]")).toBeNull();
    expect(said()).not.toContain("the document it was made from");
  });

  it("public copies off in the space: said as that, allowed there, then published", async () => {
    await openShare();
    expect(said()).toContain("Public copies are off in Operations.");
    expect(said()).not.toContain("can edit this document");
    await press(button("Allow public copies in this space", panel()));
    expect(did("shares.setPolicy")).toHaveLength(1);
    expect(said()).not.toContain("Public copies are off");
    await press(button("Publish a copy", panel()));
    expect(did("shares.publish")).toEqual([
      { resourceType: "document", resourceId: PAGE },
    ]);
    expect(button("Copy public link", panel())).toBeTruthy();
    // It names the version as well; the one door to it is above.
    expect(
      panel().querySelector("[data-public-section]")!.textContent
    ).toContain("Sends version 1");
    expect(
      [...panel().querySelectorAll("a")].filter(
        (a) => a.textContent === "Open it"
      )
    ).toHaveLength(1);
  });

  it("published while the space's rule is closed again: live, stopped here, and not updated", async () => {
    pod().published = { versionId: "v1" };
    await openShare();
    const section = panel().querySelector("[data-public-section]")!;
    expect(section.getAttribute("data-public-section")).toBe("live");
    expect(section.textContent).toContain("Published 30 Dec");
    expect(button("Stop sharing", section)).toBeTruthy();
    expect(button("Update the copy", section)).toBeFalsy();
    expect(section.textContent).toContain("it can’t be updated");
    // It sends nothing now, so no version is named.
    expect(section.textContent).not.toContain("Sends version");
    pod().policy = "allowed";
    h.rev += 1;
    await act(async () => root.render(<DocumentView id={PAGE} />));
    await press(button("Share"));
    await press(button("Share"));
    expect(button("Update the copy", panel())).toBeTruthy();
  });

  it("who may not allow them is told who can", async () => {
    pod().owns = false;
    pod().askWho = "Ada Owner";
    await openShare();
    expect(said()).toContain(
      "Public copies are off in Operations. Ada Owner can allow them."
    );
    expect(button("Allow public copies in this space", panel())).toBeFalsy();
  });

  it("its PDF is looked at first, with nothing in it running, and what it leaves out is said", async () => {
    await openShare();
    await press(button("PDF", panel()));
    expect(said()).toContain("A PDF shows the page before anything in it runs");
    const drawn = panel()
      .querySelector("[data-frame]")!
      .getAttribute("data-frame")!;
    expect(drawn).toContain("Season plan");
    const noScripts = drawn.indexOf("script-src 'none'");
    expect(noScripts).toBeGreaterThan(-1);
    expect(noScripts).toBeLessThan(drawn.indexOf("<script>"));
    await press(button("Make the PDF", panel()));
    expect(did("documents.exportPdf")).toMatchObject([
      { documentId: PAGE, paper: { paper: "a4" } },
    ]);
  });
});

describe("the page on screen is newer than its newest version", () => {
  beforeEach(() => {
    pod().versions[0]!.html = "<p>before</p>";
    pod().policy = "allowed";
  });

  it("a person: said, and saved before it is sent", async () => {
    await openShare();
    expect(said()).toContain("Sends the page as it is now");
    await invite();
    expect(h.calls.map(([path]) => path)).toEqual([
      "documents.saveVersion",
      "shares.sharePage",
    ]);
    expect(did("shares.sharePage")).toMatchObject([{ versionId: "v2" }]);
  });

  it("the public: the same", async () => {
    await openShare();
    await press(button("Publish a copy", panel()));
    expect(h.calls.map(([path]) => path)).toEqual([
      "documents.saveVersion",
      "shares.publish",
    ]);
    expect(pod().published).toEqual({ versionId: "v2" });
  });

  it("whoever has it is offered the page as it is now", async () => {
    pod().people = [{ shareId: "s0", email: "b@example.com", versionId: "v1" }];
    await openShare();
    await press(button("Send the new version", panel()));
    expect(did("shares.updatePage")).toEqual([
      { shareId: "s0", versionId: "v2" },
    ]);
  });

  it("it could not be saved: nothing is sent, and that is said", async () => {
    pod().saves = false;
    await openShare();
    vi.useFakeTimers();
    try {
      await invite();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(did("documents.saveVersion")).toHaveLength(1);
      expect(did("shares.sharePage")).toEqual([]);
      expect(said()).toContain("so nothing was sent");
      await press(button("Publish a copy", panel()));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(did("shares.publish")).toEqual([]);
      expect(said()).toContain("so nothing was published");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a page with a release publishes the release, and says what is not in it", async () => {
    pod().versions[0]!.release = 1;
    await openShare();
    const section = panel().querySelector("[data-public-section]")!;
    expect(section.textContent).toContain("Sends release 1");
    expect(section.textContent).toContain("The changes made since");
    await press(button("Publish a copy", panel()));
    expect(did("documents.saveVersion")).toEqual([]);
    expect(did("shares.publish")).toHaveLength(1);
  });
});

describe("a page whose copy is not all it is here", () => {
  it("the data that goes out, and what is left out, before anything is sent", async () => {
    pod().reads = [
      { op: "entities.list", kind: "deal", goesOut: true },
      { op: "entities.list", kind: "deal", goesOut: true },
      { op: "graph.around", kind: null, goesOut: false },
    ];
    await openShare();
    expect(
      panel().querySelector("[data-goes-out-data]")?.textContent
    ).toContain("never more than you can see: records of the kind “deal”.");
    expect(
      panel().querySelector("[data-goes-out-left]")?.textContent
    ).toContain("other data");
  });

  it("one line for each limit that applies", async () => {
    pod().html = `<html><head><link rel="stylesheet" href="https://fonts.example/a.css"></head><body><script>synap.query("entities.list");synap.mutate("entities.update",{id:"${PAGE}"})</script></body></html>`;
    pod().reads = null;
    await openShare();
    expect(
      [...panel().querySelectorAll("[data-goes-out-limit]")].map((x) =>
        x.getAttribute("data-goes-out-limit")
      )
    ).toEqual(["assets", "reads", "acts", "ids"]);
    expect(said()).toContain("fonts.example");
  });
});

describe("what is not sent", () => {
  it("a page that is how something else looks: why, and only its link", async () => {
    pod().partOf = "look";
    await openShare();
    expect(said()).toContain("how something else looks here");
    expect(button("Copy link", panel())).toBeTruthy();
    for (const words of ["Publish a copy", "PDF"])
      expect(button(words, panel()), words).toBeFalsy();
    expect(field("Email address")).toBeNull();
  });

  it("what goes out could not be read: said, with Try again, and nothing offered", async () => {
    pod().sendingFails = true;
    await openShare();
    expect(said()).toContain("Couldn’t check what sharing this page sends.");
    expect(field("Email address")).toBeNull();
    pod().sendingFails = false;
    await press(button("Try again", panel()));
    expect(field("Email address")).toBeTruthy();
  });

  it("somebody who only reads the page: who can share it, and its PDF", async () => {
    pod().canEdit = false;
    await openShare();
    expect(said()).toContain("Only the page’s owner or an admin");
    expect(button("PDF", panel())).toBeTruthy();
    expect(button("Publish a copy", panel())).toBeFalsy();
  });
});

describe("an older pod, which cannot say what goes out", () => {
  beforeEach(() => {
    pod().older = true;
    pod().policy = "allowed";
  });

  it("a page somebody wrote keeps its link and its PDF, and nothing reads as an error", async () => {
    await openShare();
    expect(button("Copy link", panel())).toBeTruthy();
    expect(button("PDF", panel())).toBeTruthy();
    // Not sent blind: what goes out could not be said first.
    expect(field("Email address")).toBeNull();
    expect(button("Publish a copy", panel())).toBeFalsy();
    expect(button("Try again", panel())).toBeFalsy();
    expect(said()).not.toContain("Couldn’t check what sharing this page sends");
  });

  it("a page made from a document is shared as it was before", async () => {
    pod().madeFrom = {
      documentId: "d0",
      revision: 1,
      recipe: { type: "page", template: "report", settings: {} },
      paper: null,
    };
    await openShare();
    await invite();
    expect(did("shares.sharePage")).toMatchObject([{ versionId: "v1" }]);
    await press(button("Publish a copy", panel()));
    expect(did("shares.publish")).toHaveLength(1);
    expect(did("documents.saveVersion")).toEqual([]);
  });
});
