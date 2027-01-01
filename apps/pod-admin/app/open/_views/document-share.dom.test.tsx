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
  /** What each read last answered: kept until it is read again. */
  cache: new Map<string, { data: unknown; error: unknown }>(),
}));

const PAGE = "aaaaaaaa-0000-4000-8000-000000000002";
interface Pod {
  html: string;
  /** Goes up with every write of the text. */
  revision: number;
  /** The page's name, space and reads, as one value. */
  fingerprint: string;
  versions: Version[];
  canEdit: boolean;
  madeFrom: unknown;
  partOf: string | null;
  reads: Record<string, unknown>[] | null;
  /** `saveVersion` writes the version (a job on the pod); false = it never lands. */
  saves: boolean;
  policy: "allowed" | "policy_denies";
  owns: boolean;
  askWho: string | null;
  published: { versionId: string } | null;
  /** The pod keeps the link (`shares.publicLink`); false: it cannot. */
  keepsLink: boolean;
  /** A Synap app whose person did not sign in lately: the link is refused. */
  oldSignIn: boolean;
  /**
   * What stops an act, by its path: a code the pod refuses with, or "lost":
   * it is done, and no answer comes back.
   */
  breaks: Record<string, string>;
  /** What `shares.sharedNow` answers; null = it fails. */
  nowFails: boolean;
  people: { shareId: string; email: string; versionId: string }[];
  sendingFails: boolean;
  /** Reads that fail, by their path. */
  unread: string[];
  /** What was asked, by its path. */
  asked: string[];
  /** `shares.pageSending` has not answered. */
  sendingWaits: boolean;
  /** While set, an act waits. */
  held: Promise<void> | null;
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
      contentRevision: pod().revision,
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
    if (pod().sendingWaits) return undefined;
    const released = pod().versions.find((v) => v.release);
    return {
      partOf: pod().partOf,
      reads: pod().reads,
      pageFingerprint: pod().canEdit ? pod().fingerprint : null,
      versions: pod().canEdit
        ? {
            revision: pod().revision,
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
    canTurnOffInSpace: pod().policy === "allowed" && pod().owns,
    askWho: pod().owns ? null : pod().askWho,
    publicPagesOn: true,
    publication: pod().published && {
      live: true,
      publishedAt: new Date(2026, 11, 30),
      hasToken: true,
      behind:
        pod().published!.versionId !==
        (pod().versions.find((v) => v.release) ?? newest()).id,
    },
  }),
  "shares.publicLink": () => {
    if (pod().oldSignIn)
      throw Object.assign(new Error("Confirm it's you"), {
        data: { code: "FORBIDDEN", reasonCode: "STEP_UP_REQUIRED" },
      });
    return pod().keepsLink
      ? { link: "https://pod.test/d/t", missing: null }
      : { link: null, missing: "not_kept" };
  },
  "shares.sharedNow": () => {
    if (pod().nowFails) throw refusal("INTERNAL_SERVER_ERROR");
    return pod().canEdit
      ? { publicLink: !!pod().published, people: pod().people.length }
      : { publicLink: null, people: null };
  },
  "shares.getPolicy": () => ({
    document: {
      public: {
        read: pod().policy === "allowed" ? "direct" : "denied",
        create: "denied",
        fields: [],
      },
    },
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
    if (
      input.pageFingerprint !== undefined &&
      input.pageFingerprint !== pod().fingerprint
    )
      throw refusal("CONFLICT", "This page changed since it was shown");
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
  "shares.publish": (input) => {
    const shown = input.shown as
      { versionId: string; pageFingerprint: string } | undefined;
    const pin = pod().versions.find((x) => x.release) ?? newest();
    if (
      shown &&
      (shown.versionId !== pin.id ||
        shown.pageFingerprint !== pod().fingerprint)
    )
      throw refusal("CONFLICT", "This page changed since it was shown");
    const v = pod().versions.find((x) => x.release) ?? newest();
    pod().published = { versionId: v.id };
    return { status: "published", token: "t", pageUrl: "https://pod.test/d/t" };
  },
  "shares.revokePublication": () => {
    pod().published = null;
    return {};
  },
  "shares.unsharePage": () => {
    pod().people = [];
    return {};
  },
  "shares.setPolicy": (input) => {
    const { kinds } = input.policy as {
      kinds: { document: { public: { read: string } } };
    };
    pod().policy =
      kinds.document.public.read === "direct" ? "allowed" : "policy_denies";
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
  const keyOf = (path: string, input: unknown) =>
    `${path}:${JSON.stringify(input)}`;
  /** Asks the pod; a failed read keeps the last answer beside its error. */
  const read = (path: string, input: unknown) => {
    const key = keyOf(path, input);
    let out: { data: unknown; error: unknown };
    pod().asked.push(path);
    try {
      if (pod().unread.includes(path)) throw refusal("INTERNAL_SERVER_ERROR");
      out = { data: answers[path]?.((input ?? {}) as Fields), error: null };
    } catch (error) {
      out = { data: h.cache.get(key)?.data, error };
    }
    h.cache.set(key, out);
    return out;
  };
  const ask = (path: string, input: unknown) =>
    h.cache.get(keyOf(path, input)) ?? read(path, input);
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
          const out = read(path, input);
          tell();
          return out;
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
        await pod().held;
        const broken = pod().breaks[path];
        if (broken && broken !== "lost") throw refusal(broken);
        const out = acts[path]?.(input);
        tell();
        if (broken) throw new Error("Failed to fetch");
        return out;
      },
    }),
    fetch: async (input: unknown) => read(path, input).data,
    invalidate: async () => {
      // Read again, the last answer kept until then, as React Query does.
      for (const key of [...h.cache.keys()])
        if (key.startsWith(`${path}:`))
          read(path, JSON.parse(key.slice(path.length + 1)));
      tell();
    },
    reset: async (input: unknown) => {
      h.cache.delete(keyOf(path, input));
      tell();
    },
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
      title={p.title as string}
      data-color={(p.color as string) ?? "default"}
      data-share-row={p["data-share-row"] as string}
      disabled={((p.isLoading || p.isDisabled) as boolean) || undefined}
      onClick={() => (p.onPress as (() => void) | undefined)?.()}
    >
      {p.children}
      {p.endContent as ReactNode}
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
  const PopoverContent = (p: P) => {
    const { open, flip } = useContext(Pop);
    return open ? (
      <div
        role="dialog"
        // As HeroUI's: Esc closes it, unless what is in it took the key.
        onKeyDown={(e) => {
          if (e.key === "Escape") flip();
        }}
      >
        {p.children}
      </div>
    ) : null;
  };
  const Input = (p: P) => (
    <>
      <input
        type={(p.type as string) ?? "text"}
        readOnly={p.isReadOnly as boolean}
        aria-label={(p["aria-label"] ?? p.label) as string}
        value={p.value as string}
        onChange={(e) =>
          (p.onValueChange as (v: string) => void)(e.target.value)
        }
      />
      {p.endContent as ReactNode}
    </>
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
    revision: 7,
    fingerprint: "f1",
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
    keepsLink: true,
    oldSignIn: false,
    breaks: {},
    nowFails: false,
    people: [],
    sendingFails: false,
    unread: [],
    asked: [],
    sendingWaits: false,
    held: null,
    older: false,
  };
  h.pod = start as unknown as Record<string, unknown>;
  h.calls.length = 0;
  h.cache.clear();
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
/** The page's Share button, by its words: what it shows is beside them. */
const share = () =>
  [...host.querySelectorAll("button")].find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent)?.startsWith("Share")
  );
const openShare = async () => {
  await act(async () => root.render(<DocumentView id={PAGE} />));
  await press(share());
};
/** A row of the list, by its name there. */
const row = (name: string) =>
  panel().querySelector<HTMLElement>(`[data-share-row="${name}"]`);
const step = () =>
  panel().querySelector("[data-share-step]")!.getAttribute("data-share-step");
const back = () => press(panel().querySelector('[aria-label="Back"]'));
const escape = () =>
  act(async () => {
    (document.activeElement ?? panel()).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });
const send = async (email = "a@example.com") => {
  await write("Email address", email);
  await press(button("Send invitation", panel()));
};
const invite = async (email?: string) => {
  await press(row("invite"));
  await send(email);
};
const createLink = async (words = "Create link") => {
  await press(row("public"));
  await press(button(words, panel()));
};
const did = (path: string) =>
  h.calls.filter(([p]) => p === path).map(([, input]) => input);
const filled = () =>
  [...panel().querySelectorAll('[data-color="primary"], [data-color="danger"]')]
    .filter(
      (b) => b.textContent !== "Stop sharing" || step()!.startsWith("stop")
    )
    .map((b) => b.textContent);
/** What a person can press or fill in, in this state. */
const controls = () => panel().querySelectorAll("button, a[href], input");
const live = () => {
  pod().policy = "allowed";
  pod().published = { versionId: "v1" };
};

describe("the list", () => {
  it("nothing shared: three things to do and the team's link, none filled", async () => {
    await openShare();
    expect(step()).toBe("home");
    expect(row("invite")!.textContent).toBe("Invite someone");
    expect(row("public")!.textContent).toBe("Public link");
    expect(row("pdf")!.textContent).toContain("Download as PDF");
    expect(button("Copy link for your team", panel())).toBeTruthy();
    expect(controls()).toHaveLength(4);
    expect(filled()).toEqual([]);
    expect(panel().querySelector("[data-shared-list]")).toBeNull();
  });

  it("what is shared comes first: the link with Copy beside it, then the people", async () => {
    live();
    pod().people = [{ shareId: "s0", email: "b@example.com", versionId: "v1" }];
    await openShare();
    expect(
      [...panel().querySelectorAll("[data-share-row]")].map((r) =>
        r.getAttribute("data-share-row")
      )
    ).toEqual(["public", "s0", "invite", "pdf"]);
    expect(row("public")!.textContent).toContain("Anyone with the link");
    expect(row("invite")!.textContent).toBe("Invite someone else");
    expect(filled()).toEqual([]);
    const copied: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (x: string) => void copied.push(x) },
    });
    await press(panel().querySelector('[aria-label="Copy public link"]'));
    expect(copied).toEqual(["https://pod.test/d/t"]);
    expect(step()).toBe("home");
  });

  it("its fullest states keep to fifteen controls, and one filled at most", async () => {
    live();
    pod().versions.push({ id: "v2", number: 2, html: pod().html });
    pod().people = Array.from({ length: 9 }, (_, i) => ({
      shareId: `s${i}`,
      email: `p${i}@example.com`,
      versionId: "v1",
    }));
    await openShare();
    const seen: Record<string, [number, number]> = {};
    const count = () => {
      seen[step()!] = [controls().length, filled().length];
    };
    count();
    await press(row("public"));
    count();
    await press(button("Stop sharing", panel()));
    count();
    await back();
    await back();
    await press(row("s0"));
    count();
    await press(button("Stop sharing", panel()));
    count();
    await back();
    await back();
    await press(row("invite"));
    count();
    expect(seen).toEqual({
      // The link, its Copy, four people, Show all, Invite, PDF, the team's.
      home: [10, 0],
      // Back, Update, the address, its door, Copy, Stop, the space's rule.
      public: [7, 1],
      stopPublic: [2, 1],
      // Back, Send new, their link, Stop.
      person: [4, 0],
      stopPerson: [2, 1],
      // Back, the address, the date's door, Send.
      invite: [4, 1],
    });
  });

  it("Back and Esc go one step back; Esc on the list closes", async () => {
    live();
    await openShare();
    await press(row("public"));
    // The step has the focus: on its name, a link to copy is no field.
    expect(document.activeElement?.textContent).toBe("Public link");
    await press(button("Stop sharing", panel()));
    expect(step()).toBe("stopPublic");
    await escape();
    expect(step()).toBe("public");
    await escape();
    expect(step()).toBe("home");
    // Where it was left from.
    expect(document.activeElement).toBe(row("public"));
    await escape();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it("the invite step puts the focus in its field", async () => {
    await openShare();
    await press(row("invite"));
    expect(document.activeElement).toBe(field("Email address"));
  });
});

describe("the Share button, before it is opened", () => {
  const drawn = () => act(async () => root.render(<DocumentView id={PAGE} />));
  const mark = () => host.querySelector("[data-shared-mark]");

  it("says a public link and how many people, in its mark, its name and its tooltip", async () => {
    live();
    pod().people = [{ shareId: "s0", email: "b@example.com", versionId: "v1" }];
    await drawn();
    expect(mark()!.textContent).toBe("1");
    expect(mark()!.querySelectorAll("svg")).toHaveLength(2);
    expect(share()!.getAttribute("aria-label")).toBe(
      "Share. Shared with a public link and 1 person"
    );
    expect(share()!.title).toBe("Shared with a public link and 1 person");
  });

  it("nothing shared: the word alone", async () => {
    await drawn();
    expect(mark()).toBeNull();
    expect(share()!.getAttribute("aria-label")).toBeNull();
    expect(share()!.title).toBe("Share this page");
  });

  it("it could not be read: no mark, and never said not to be shared", async () => {
    live();
    pod().nowFails = true;
    await drawn();
    expect(mark()).toBeNull();
    expect(share()!.title).toBe("Share this page");
  });

  it("read once, then not any more: the last answer is not shown as now", async () => {
    live();
    await openShare();
    expect(mark()).toBeTruthy();
    pod().nowFails = true;
    await press(row("public"));
    await press(button("Turn public links off in Operations", panel()));
    expect(mark()).toBeNull();
  });

  it("follows what is done in the panel", async () => {
    pod().policy = "allowed";
    await openShare();
    await createLink();
    expect(mark()).toBeTruthy();
    await press(button("Stop sharing", panel()));
    await press(button("Stop sharing", panel()));
    expect(mark()).toBeNull();
  });
});

describe("a page somebody wrote, that needs nothing but itself", () => {
  it("is sent to a person as it is, held to what was shown", async () => {
    await openShare();
    await invite();
    expect(did("shares.sharePage")).toMatchObject([
      {
        documentId: PAGE,
        versionId: "v1",
        pageFingerprint: "f1",
        email: "a@example.com",
      },
    ]);
    // It already held the page as it is: nothing to save.
    expect(did("documents.saveVersion")).toEqual([]);
    expect(step()).toBe("home");
    expect(said()).toContain("Invitation sent to a@example.com.");
  });

  it("says nothing of data, limits or versions", async () => {
    await openShare();
    await press(row("invite"));
    expect(said()).toContain("They get an email and see this page only.");
    expect(panel().querySelector("[data-goes-out]")).toBeNull();
    expect(panel().querySelector("[data-sending-note]")).toBeNull();
  });

  it("its PDF is made from its row, on the usual paper", async () => {
    await openShare();
    await press(row("pdf"));
    expect(did("documents.exportPdf")).toMatchObject([
      { documentId: PAGE, paper: { paper: "a4" } },
    ]);
    expect(said()).toContain("PDF ready");
    expect(
      panel().querySelector(
        '[data-share-still="pdf"] button, [data-share-still="pdf"] a'
      )
    ).toBeTruthy();
    // What it leaves out is still said once it is made.
    expect(said()).toContain("Made before anything in the page runs");
    // The row pressed is gone: the focus is not lost with it.
    expect(panel().contains(document.activeElement)).toBe(true);
    // Opened again, it can be made again.
    await escape();
    await press(share());
    expect(row("pdf")).toBeTruthy();
  });

  it("drawn by its own scripts: the PDF's row says what it leaves out", async () => {
    await openShare();
    expect(row("pdf")!.textContent).toContain(
      "Made before anything in the page runs"
    );
    await act(async () => root.unmount());
    root = createRoot(host);
    pod().html = "<p>only words</p>";
    pod().versions[0]!.html = pod().html;
    h.cache.clear();
    await openShare();
    expect(row("pdf")!.textContent).toBe("Download as PDF");
  });
});

describe("the public link", () => {
  it("off in the space: turned on and created in one press, told it is for everyone there", async () => {
    await openShare();
    await press(row("public"));
    expect(said()).toContain(
      "Public links are off in Operations. This turns them on for everyone in that space."
    );
    await press(button("Turn on and create link", panel()));
    expect(h.calls.map(([path]) => path)).toEqual([
      "shares.setPolicy",
      "shares.publish",
    ]);
    // Held to what was shown.
    expect(did("shares.publish")).toEqual([
      {
        resourceType: "document",
        resourceId: PAGE,
        shown: { versionId: "v1", pageFingerprint: "f1" },
      },
    ]);
    expect(step()).toBe("public");
    expect(field("Public link")!.value).toBe("https://pod.test/d/t");
    expect(filled()).toEqual(["Copy link"]);
  });

  it("turned on, but the link not created: exactly that is said, and it can be tried again", async () => {
    pod().breaks = { "shares.publish": "FORBIDDEN" };
    await openShare();
    await createLink("Turn on and create link");
    expect(pod().policy).toBe("allowed");
    expect(said()).toContain(
      "Public links are now on in this space, but nothing was published."
    );
    pod().breaks = {};
    await press(button("Create link", panel()));
    expect(pod().published).toBeTruthy();
    expect(did("shares.setPolicy")).toHaveLength(1);
  });

  it("no answer to turning them on: never said not to be on, and the link is not created on a guess", async () => {
    pod().breaks = { "shares.setPolicy": "lost" };
    await openShare();
    await createLink("Turn on and create link");
    expect(did("shares.publish")).toEqual([]);
    expect(said()).toContain(
      "public links may be on in this space now, or not"
    );
    expect(said()).toContain("Nothing was published.");
    // Read again: they are on, so the next press only creates the link.
    expect(button("Create link", panel())).toBeTruthy();
  });

  it("they could not be turned on, and the pod said so: nothing was done", async () => {
    pod().breaks = { "shares.setPolicy": "FORBIDDEN" };
    await openShare();
    await createLink("Turn on and create link");
    expect(said()).toContain("couldn’t be allowed in this space");
    expect(said()).not.toContain("No confirmation came back");
    expect(button("Turn on and create link", panel())).toBeTruthy();
  });

  it("no answer to creating it: said, and what the pod has is what is shown", async () => {
    pod().breaks = { "shares.publish": "lost" };
    await openShare();
    await createLink("Turn on and create link");
    expect(said()).toContain("Public links are now on in this space.");
    expect(said()).toContain("it may have happened or not");
    expect(said()).not.toContain("nothing was published");
    // It was created: its link is here.
    expect(field("Public link")!.value).toBe("https://pod.test/d/t");
  });

  it("the page changed first: links are not turned on for nothing", async () => {
    await openShare();
    await press(row("public"));
    pod().fingerprint = "f2";
    await press(button("Turn on and create link", panel()));
    expect(did("shares.setPolicy")).toEqual([]);
    expect(said()).toContain("The page just changed");
    expect(said()).not.toContain("now on in this space");
  });

  it("who may not turn them on is told who can, and has no way in", async () => {
    pod().owns = false;
    pod().askWho = "Ada Owner";
    await openShare();
    expect(said()).toContain(
      "Public links are off in Operations. Ada Owner can allow them."
    );
    expect(row("public")).toBeNull();
  });

  it("made before: copied again, whoever made it, and after a reload", async () => {
    live();
    await openShare();
    await press(row("public"));
    expect(field("Public link")!.value).toBe("https://pod.test/d/t");
    expect(said()).not.toContain("shown only once");
  });

  it("the pod could not keep it: there this once, then said, never made up", async () => {
    pod().policy = "allowed";
    pod().keepsLink = false;
    await openShare();
    await createLink();
    expect(field("Public link")!.value).toBe("https://pod.test/d/t");
    expect(said()).toContain("shown only once");
    await act(async () => root.unmount());
    root = createRoot(host);
    await openShare();
    expect(panel().querySelector('[aria-label="Copy public link"]')).toBeNull();
    await press(row("public"));
    expect(field("Public link")).toBeNull();
    expect(said()).toContain("This link can’t be shown again.");
    expect(button("Stop sharing", panel())).toBeTruthy();
  });

  it("on a Synap app without a recent sign-in: shared as ever, and never a reason to stop it", async () => {
    live();
    pod().oldSignIn = true;
    await openShare();
    // What is shared is known without the link itself.
    expect(host.querySelector("[data-shared-mark]")).toBeTruthy();
    expect(row("public")!.textContent).toContain("Anyone with the link");
    expect(panel().querySelector('[aria-label="Copy public link"]')).toBeNull();
    await press(row("public"));
    expect(said()).toContain(
      "The link works, but it can’t be shown here. Open Synap in a browser to copy it."
    );
    expect(said()).not.toContain("create it again");
    expect(said()).not.toContain("Couldn’t read the link");
  });

  it("an older version is marked on its row, and one press updates it", async () => {
    live();
    pod().versions.push({ id: "v2", number: 2, html: pod().html });
    await openShare();
    expect(row("public")!.textContent).toContain("Shows an older version");
    await press(row("public"));
    expect(said()).toContain("The page changed since you shared it.");
    await press(button("Update", panel()));
    expect(pod().published).toEqual({ versionId: "v2" });
    expect(said()).toContain("The link now shows the newest version.");
    expect(button("Update", panel())).toBeFalsy();
  });

  it("links turned off since: turned on again with the update, in one press", async () => {
    live();
    pod().policy = "policy_denies";
    pod().versions.push({ id: "v2", number: 2, html: pod().html });
    await openShare();
    await press(row("public"));
    expect(said()).toContain(
      "Updating turns them on for everyone in that space."
    );
    await press(button("Turn on and update", panel()));
    expect(h.calls.map(([path]) => path)).toEqual([
      "shares.setPolicy",
      "shares.publish",
    ]);
    expect(said()).toContain("The link now shows the newest version.");
  });

  it("links turned off since, by somebody else's hand: it stays, is stopped here, and says who can", async () => {
    live();
    pod().policy = "policy_denies";
    pod().owns = false;
    pod().askWho = "Ada Owner";
    pod().versions.push({ id: "v2", number: 2, html: pod().html });
    await openShare();
    await press(row("public"));
    expect(button("Update", panel())).toBeFalsy();
    expect(button("Turn on and update", panel())).toBeFalsy();
    expect(said()).toContain("Ada Owner can allow them.");
    expect(button("Stop sharing", panel())).toBeTruthy();
  });

  it("stopped for good, after a step that says so", async () => {
    live();
    await openShare();
    await press(row("public"));
    await press(button("Stop sharing", panel()));
    expect(did("shares.revokePublication")).toEqual([]);
    expect(said()).toContain("It can’t be brought back.");
    await press(button("Stop sharing", panel()));
    expect(did("shares.revokePublication")).toHaveLength(1);
    expect(step()).toBe("home");
    expect(panel().querySelector("[data-shared-list]")).toBeNull();
  });

  it("the space's owner turns public links off again where they turned them on: a live one stays", async () => {
    live();
    await openShare();
    await press(row("public"));
    await press(button("Turn public links off in Operations", panel()));
    expect(pod().policy).toBe("policy_denies");
    expect(did("shares.revokePublication")).toEqual([]);
    expect(button("Stop sharing", panel())).toBeTruthy();
    expect(button("Turn public links on in Operations", panel())).toBeTruthy();
  });

  it("nobody else sees that line", async () => {
    live();
    pod().owns = false;
    await openShare();
    await press(row("public"));
    expect(said()).not.toContain("Turn public links");
  });
});

describe("the page on screen is newer than its newest version", () => {
  beforeEach(() => {
    pod().versions[0]!.html = "<p>before</p>";
    pod().policy = "allowed";
  });

  it("a person: saved before it is sent", async () => {
    await openShare();
    await invite();
    expect(h.calls.map(([path]) => path)).toEqual([
      "documents.saveVersion",
      "shares.sharePage",
    ]);
    expect(did("shares.sharePage")).toMatchObject([{ versionId: "v2" }]);
  });

  it("the public: the same", async () => {
    await openShare();
    await createLink();
    expect(h.calls.map(([path]) => path)).toEqual([
      "documents.saveVersion",
      "shares.publish",
    ]);
    expect(pod().published).toEqual({ versionId: "v2" });
  });

  it("whoever has it, and the link, are marked, and offered the page as it is now", async () => {
    live();
    pod().people = [{ shareId: "s0", email: "b@example.com", versionId: "v1" }];
    await openShare();
    expect(row("public")!.textContent).toContain("Shows an older version");
    expect(row("s0")!.textContent).toContain("Has an older version");
    await press(row("s0"));
    await press(button("Send new", panel()));
    expect(did("shares.updatePage")).toEqual([
      { shareId: "s0", versionId: "v2", pageFingerprint: "f1" },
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
      await back();
      await createLink();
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
    expect(row("pdf")!.textContent).toContain("Made from its release");
    await press(row("public"));
    expect(said()).toContain("Sends release 1");
    expect(said()).toContain("The changes made since");
    await press(button("Create link", panel()));
    expect(did("documents.saveVersion")).toEqual([]);
    expect(did("shares.publish")).toHaveLength(1);
  });
});

describe("a page whose copy is not all it is here", () => {
  it("the data that goes out, and what is left out, on both steps before anything is sent", async () => {
    const none = { kind: null, kindName: null, role: null, limit: null };
    const deals = {
      op: "entities.list",
      kind: "deal",
      kindName: "Deal",
      role: "client",
      limit: "20",
      goesOut: true,
    };
    pod().reads = [
      deals,
      { ...deals },
      { ...none, op: "entities.list", goesOut: false },
      { ...none, op: "graph.of", goesOut: false },
      { ...none, op: "later.thing", goesOut: false },
    ];
    await openShare();
    for (const step of ["invite", "public"]) {
      await press(row(step));
      expect(
        panel().querySelector("[data-goes-out-data]")?.textContent
      ).toContain(
        "never more than you can see: records of the kind “Deal”, with the role “client”, 20 at most."
      );
      // What is left out has a name too.
      expect(
        panel().querySelector("[data-goes-out-left]")?.textContent
      ).toContain(
        "records of every kind, links between records, what it reads as “later.thing”."
      );
      await back();
    }
  });

  it("one line for each limit that applies", async () => {
    pod().html = `<html><head><link rel="stylesheet" href="https://fonts.example/a.css"></head><body><script>synap.query("entities.list");synap.mutate("entities.update",{id:"${PAGE}"})</script></body></html>`;
    pod().reads = null;
    await openShare();
    await press(row("invite"));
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
    expect(button("Copy link for your team", panel())).toBeTruthy();
    for (const name of ["invite", "public", "pdf"])
      expect(row(name), name).toBeNull();
  });

  it("what goes out could not be read: said, with Try again, and nothing offered", async () => {
    pod().sendingFails = true;
    await openShare();
    expect(said()).toContain("Couldn’t check what sharing this page sends.");
    expect(row("invite")).toBeNull();
    pod().sendingFails = false;
    await press(button("Try again", panel()));
    expect(row("invite")).toBeTruthy();
  });

  const READS = {
    sending: "shares.pageSending",
    people: "shares.listPageShares",
    link: "shares.publicCopy",
  };
  it.each([
    ["people", "Couldn’t check who this page is shared with."],
    ["link", "Couldn’t check whether this has a public link."],
    ["people link", "Couldn’t check what is shared here."],
    ["sending people link", "Couldn’t check what is shared here."],
  ])(
    "%s not read: one line, one Try again that asks for each of them, never 'not shared'",
    async (which, words) => {
      const failed = which
        .split(" ")
        .map((name) => READS[name as keyof typeof READS]);
      live();
      pod().people = [
        { shareId: "s0", email: "b@example.com", versionId: "v1" },
      ];
      pod().unread = failed;
      await openShare();
      expect(
        [...panel().querySelectorAll("[role=alert]")].map((x) => x.textContent)
      ).toEqual([words]);
      const again = () =>
        [...panel().querySelectorAll("button")].filter(
          (b) => b.textContent === "Try again"
        );
      expect(again()).toHaveLength(1);
      // Nothing that rests on what was not read is offered as if there were none.
      if (which.includes("people")) expect(row("invite")).toBeNull();
      if (which.includes("link")) expect(row("public")).toBeNull();
      pod().unread = [];
      pod().asked = [];
      await press(again()[0]);
      expect(pod().asked).toEqual(expect.arrayContaining(failed));
      // Only what failed.
      expect(
        pod()
          .asked.filter((p) => Object.values(READS).includes(p))
          .sort()
      ).toEqual([...failed].sort());
      expect(panel().querySelector("[role=alert]")).toBeNull();
      expect(row("public")!.textContent).toContain("Anyone with the link");
      expect(row("s0")).toBeTruthy();
      expect(row("invite")!.textContent).toBe("Invite someone else");
    }
  );

  it("somebody who only reads the page: who can share it, and its PDF", async () => {
    pod().canEdit = false;
    await openShare();
    expect(said()).toContain("Only the page’s owner or an admin");
    expect(said()).toContain(
      "This document can’t be shared publicly from here"
    );
    expect(row("invite")).toBeNull();
    expect(row("public")).toBeNull();
    expect(row("pdf")).toBeTruthy();
    expect(host.querySelector("[data-shared-mark]")).toBeNull();
  });
});

describe("an older pod, which cannot say what goes out", () => {
  beforeEach(() => {
    pod().older = true;
    pod().policy = "allowed";
  });

  it("a page somebody wrote keeps its link and its PDF, and nothing reads as an error", async () => {
    await openShare();
    expect(button("Copy link for your team", panel())).toBeTruthy();
    expect(row("pdf")).toBeTruthy();
    // Not sent blind: what goes out could not be said first.
    expect(row("invite")).toBeNull();
    expect(row("public")).toBeNull();
    expect(button("Try again", panel())).toBeFalsy();
    expect(said()).not.toContain("Couldn’t check");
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
    await createLink();
    expect(did("shares.publish")).toHaveLength(1);
    expect(did("documents.saveVersion")).toEqual([]);
  });
});

describe("what is out already", () => {
  const out = () => {
    pod().people = [{ shareId: "s0", email: "b@example.com", versionId: "v1" }];
    pod().published = { versionId: "v1" };
  };

  it.each(["sendingWaits", "sendingFails"] as const)(
    "is seen and stopped even when what goes out is not known (%s); nothing new is offered",
    async (why) => {
      out();
      pod().versions.push({ id: "v2", number: 2, html: pod().html });
      pod()[why] = true;
      await openShare();
      expect(row("invite")).toBeNull();
      await press(row("public"));
      expect(button("Update", panel())).toBeFalsy();
      await press(button("Stop sharing", panel()));
      await press(button("Stop sharing", panel()));
      expect(did("shares.revokePublication")).toHaveLength(1);
      await press(row("s0"));
      expect(button("Send new", panel())).toBeFalsy();
      // Not known to be the newest, so not said to be.
      expect(said()).not.toContain("newest version");
      await press(button("Stop sharing", panel()));
      await press(button("Stop sharing", panel()));
      expect(did("shares.unsharePage")).toEqual([{ shareId: "s0" }]);
    }
  );

  it("on an older pod too", async () => {
    out();
    pod().older = true;
    await openShare();
    expect(row("s0")).toBeTruthy();
    expect(row("public")).toBeTruthy();
    expect(row("invite")).toBeNull();
  });
});

describe("what is sent is what was shown", () => {
  /** Somebody else writes the page, and a version of it. */
  const written = () => {
    pod().html = "<p>somebody else's</p>";
    pod().revision += 1;
    pod().versions.push({ id: "v2", number: 2, html: pod().html });
  };
  const CHANGED = "The page just changed";

  it("written by somebody else meanwhile: nothing goes, it is said, and the press after sends what is shown then", async () => {
    await openShare();
    written();
    await invite();
    expect(did("shares.sharePage")).toEqual([]);
    expect(said()).toContain(CHANGED);
    // On screen too, and the address is still there.
    expect(host.querySelector("[data-page]")!.getAttribute("data-page")).toBe(
      pod().html
    );
    await press(button("Send invitation", panel()));
    expect(did("shares.sharePage")).toMatchObject([{ versionId: "v2" }]);
    expect(said()).not.toContain(CHANGED);
  });

  it("written between the page opening and Share: the same", async () => {
    await act(async () => root.render(<DocumentView id={PAGE} />));
    written();
    await press(share());
    await invite();
    expect(did("shares.sharePage")).toEqual([]);
    expect(said()).toContain(CHANGED);
  });

  it("it reads something else now: not published", async () => {
    pod().policy = "allowed";
    await openShare();
    pod().fingerprint = "f2";
    await createLink();
    expect(did("shares.publish")).toEqual([]);
    expect(said()).toContain(CHANGED);
    await press(button("Create link", panel()));
    expect(did("shares.publish")).toMatchObject([
      { shown: { versionId: "v1", pageFingerprint: "f2" } },
    ]);
  });

  it.each(["invite", "public"])(
    "changed at the last moment, the pod refuses (%s): said the same way",
    async (at) => {
      pod().policy = "allowed";
      await openShare();
      let go = () => {};
      pod().held = new Promise((r) => (go = r));
      if (at === "invite") await invite();
      else await createLink();
      written();
      pod().fingerprint = "f2";
      pod().held = null;
      await act(async () => go());
      expect(pod().people).toEqual([]);
      expect(pod().published).toBeNull();
      expect(said()).toContain(CHANGED);
      expect(step()).toBe(at);
    }
  );

  it("saved first, but written by somebody else while it was saved: not sent", async () => {
    pod().versions[0]!.html = "<p>before</p>";
    await openShare();
    let go = () => {};
    pod().held = new Promise((r) => (go = r));
    await invite();
    // Said at once, not after the wait.
    expect(said()).toContain("Saving a version…");
    written();
    pod().held = null;
    await act(async () => go());
    expect(did("shares.sharePage")).toEqual([]);
    expect(said()).toContain(CHANGED);
    expect(said()).not.toContain("Saving a version…");
  });

  it("a slow email: what is under way is said at once", async () => {
    await openShare();
    let go = () => {};
    pod().held = new Promise((r) => (go = r));
    await invite();
    expect(said()).toContain("Sending the invitation…");
    await act(async () => go());
    expect(said()).not.toContain("Sending the invitation…");
  });
});
