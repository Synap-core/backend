// @vitest-environment jsdom
/**
 * SHARING A VIEW, FROM ITS PAGE TO THE POD'S DOOR: the REAL view page
 * (`ViewView`, its reader, `WithShare`, the panel), the REAL tRPC client and
 * its wire, and the REAL page somebody outside opens (`SharedPage` in its
 * sandboxed frame). Only the network is a stand-in: a pod that knows ONE view
 * and ONE share, and refuses any call that does not name them. So an id the
 * page drops, renames or never had is a refusal here, as on a real pod; the
 * panel's own tests hand it an id and can't see that.
 *
 * Not real: the renderer's drawing of the view (its frame has its own tests)
 * and HeroUI's popovers, drawn open.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpLink } from "@trpc/client";
import SuperJSON from "superjson";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: Record<string, unknown>) =>
    createElement("a", { href, ...rest }, children as ReactNode),
}));
vi.mock("../../_lib/object/content/rendered-object", async (original) => ({
  ...(await original<
    typeof import("../../_lib/object/content/rendered-object")
  >()),
  RenderedObject: () => null,
  useDrawsCell: () => true,
}));
vi.mock("../../_lib/object/content/renderer-switch", () => ({
  RendererSwitch: () => null,
}));
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  type P = Record<string, unknown> & { children?: ReactNode };
  const Popover = (p: P) => {
    const tell = p.onOpenChange as ((open: boolean) => void) | undefined;
    // Once, on mount: the real popover tells its owner when it opens.
    useEffect(() => tell?.(true), []);
    return createElement("div", null, p.children);
  };
  const Pass = (p: P) => createElement("div", null, p.children);
  const Button = (p: P) =>
    createElement(
      "button",
      {
        type: (p.type as "submit" | undefined) ?? "button",
        "aria-label": p["aria-label"] as string | undefined,
        "data-share-row": p["data-share-row"] as string | undefined,
        onClick: p.onPress as (() => void) | undefined,
      },
      p.children
    );
  const Input = (p: P) =>
    createElement("input", {
      "aria-label": p["aria-label"] as string,
      value: p.value as string,
      onChange: (e: { target: { value: string } }) =>
        (p.onValueChange as (v: string) => void)(e.target.value),
    });
  return {
    ...real,
    Popover,
    PopoverTrigger: Pass,
    PopoverContent: Pass,
    Button,
    Input,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu: Pass,
    DropdownItem: Button,
  };
});

import { trpc } from "../../../lib/trpc";
import { SharedPage } from "../../_lib/shared-page/shared-page";
import { ViewView } from "./view-view";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const VIEW = "11111111-1111-4111-8111-111111111111";
const SHARE = "22222222-2222-4222-8222-222222222222";
const SPACE = "33333333-3333-4333-8333-333333333333";
const ZOE = "zoe@x.test";
const COPY = {
  rows: 42,
  more: false,
  columns: [
    { key: "title", label: "Title", core: "title" },
    { key: "stage", label: "Stage", core: null },
  ],
  leftOut: [],
};

class Refused extends Error {
  code: "BAD_REQUEST" | "NOT_FOUND";
  constructor(code: "BAD_REQUEST" | "NOT_FOUND") {
    super(code);
    this.code = code;
  }
}
/** The pod: what it was asked, what it refused, and who has a copy. */
const pod = {
  asked: [] as Array<{ path: string; input: Record<string, unknown> }>,
  refused: [] as string[],
  shared: false,
};
function answer(path: string, input: Record<string, unknown>): unknown {
  const names = (key: string, id: string) => {
    if (input[key] !== id) throw new Refused("BAD_REQUEST");
  };
  switch (path) {
    case "views.get":
      names("id", VIEW);
      return {
        view: {
          id: VIEW,
          name: "Open deals",
          type: "table",
          description: null,
          workspaceId: SPACE,
          updatedAt: null,
          config: {},
        },
      };
    case "shares.listViewCopies":
      names("viewId", VIEW);
      return {
        people: pod.shared
          ? [
              {
                shareId: SHARE,
                email: ZOE,
                name: null,
                status: "invited",
                sharedAt: new Date("2026-12-30T10:00:00Z"),
              },
            ]
          : [],
        truncated: false,
      };
    case "shares.viewPerson":
      names("viewId", VIEW);
      names("email", ZOE);
      return { mode: "copy", here: false, copy: COPY };
    case "shares.shareViewCopy":
      names("viewId", VIEW);
      names("email", ZOE);
      if (String(input.columns) !== "title,stage") {
        throw new Refused("BAD_REQUEST");
      }
      pod.shared = true;
      return {
        status: "created",
        shareId: SHARE,
        email: ZOE,
        // One row came in between the preview and the send.
        copy: { ...COPY, rows: 43 },
        person: {
          status: "invited",
          emailSent: true,
          token: "tok",
          expiresAt: null,
        },
      };
    case "shares.unsharePage":
      names("shareId", SHARE);
      pod.shared = false;
      return { status: "revoked" };
    case "shares.openPage":
      names("shareId", SHARE);
      if (!pod.shared) throw new Refused("NOT_FOUND");
      return {
        title: "Open deals",
        page: "<!doctype html><html><body><p>Atelier Nord</p></body></html>",
        sharedBy: "Ada",
        sharedAt: new Date("2026-12-30T10:00:00Z"),
        copy: { rows: 43, more: false },
      };
    default:
      throw new Refused("NOT_FOUND");
  }
}

/** The wire, as the pod speaks it. */
const network = async (url: unknown, init?: { body?: unknown }) => {
  const at = new URL(String(url));
  const path = at.pathname.replace("/trpc/", "");
  const sent = init?.body ?? at.searchParams.get("input");
  const input = (
    sent ? SuperJSON.deserialize(JSON.parse(String(sent))) : {}
  ) as Record<string, unknown>;
  pod.asked.push({ path, input });
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  try {
    const data = SuperJSON.serialize(answer(path, input));
    return reply(200, { result: { data } });
  } catch (error) {
    const code = error instanceof Refused ? error.code : "BAD_REQUEST";
    pod.refused.push(path);
    const status = code === "NOT_FOUND" ? 404 : 400;
    return reply(status, {
      error: SuperJSON.serialize({
        message: code,
        code: code === "NOT_FOUND" ? -32004 : -32600,
        data: { code, httpStatus: status, path },
      }),
    });
  }
};

let roots: Array<{ root: Root; host: HTMLDivElement }> = [];
/** Draw a page as a tab of its own: its own client, its own memory. */
async function open(page: ReactNode): Promise<HTMLDivElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const client = trpc.createClient({
    links: [
      httpLink({
        url: "https://pod.example/trpc",
        transformer: SuperJSON,
        fetch: network as never,
      }),
    ],
  });
  await act(async () =>
    root.render(
      <trpc.Provider client={client} queryClient={queries}>
        <QueryClientProvider client={queries}>{page}</QueryClientProvider>
      </trpc.Provider>
    )
  );
  return host;
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: true,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  setAmbientCatalogLocale("en");
  pod.asked.length = 0;
  pod.refused.length = 0;
  pod.shared = false;
});
afterEach(() => {
  for (const { root, host } of roots) {
    act(() => root.unmount());
    host.remove();
  }
  roots = [];
});

/** Let reads and timers run until `there` is on the page. */
async function shows(host: HTMLElement, there: string) {
  for (let i = 0; i < 100 && !host.textContent?.includes(there); i++) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 30));
    });
  }
  expect(host.textContent).toContain(there);
}
const press = async (host: HTMLElement, name: string, last = false) => {
  const found = [...host.querySelectorAll("button")].filter(
    (b) => b.textContent === name
  );
  expect(found.length, name).toBeGreaterThan(0);
  await act(async () => found.at(last ? -1 : 0)!.click());
};
const inputsOf = (path: string) =>
  pod.asked.filter((a) => a.path === path).map((a) => a.input);
const refusedShares = () => pod.refused.filter((p) => p.startsWith("shares."));

it("a view's page shares it: check, preview, send, what they open, stop", async () => {
  const page = await open(<ViewView id={VIEW} />);
  // Inviting is offered once the pod said who has a copy OF THIS VIEW.
  await vi.waitFor(() =>
    expect(inputsOf("shares.listViewCopies")).toContainEqual({ viewId: VIEW })
  );
  await shows(page, "Invite someone");
  await press(page, "Invite someone");
  await shows(page, "Someone on your team here sees the live view.");

  // Check: the person, by the address typed; what they would get is said.
  await act(async () => {
    const field = page.querySelector("input:not([type=file])")!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(field, ZOE);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await shows(page, "Rows: 42. Columns: Title, Stage.");
  expect(inputsOf("shares.viewPerson")).toEqual([{ viewId: VIEW, email: ZOE }]);

  // Send: that view, the columns that were said; then the rows that went.
  await press(page, "Send a copy");
  await shows(page, "The copy holds 43 rows.");
  expect(inputsOf("shares.shareViewCopy")).toEqual([
    { viewId: VIEW, email: ZOE, columns: ["title", "stage"] },
  ]);
  // Back on the list, which says it and who has it now.
  await shows(page, "Copy of 30 Dec");
  expect(page.textContent).toContain("Shared now");

  // What they open: the pod's page, in the sandboxed frame.
  const reader = await open(<SharedPage shareId={SHARE} />);
  await shows(reader, "Shared with you by Ada");
  const frame = reader.querySelector("iframe");
  expect(frame?.getAttribute("srcdoc")).toContain("<p>Atelier Nord</p>");
  expect(frame?.getAttribute("sandbox")).not.toContain("allow-same-origin");

  // Stop: that share, then nobody holds a copy and the page is gone.
  await act(async () =>
    page.querySelector<HTMLElement>(`[data-share-row="${SHARE}"]`)!.click()
  );
  await press(page, "Stop sharing");
  await shows(page, "They can’t open their copy any more");
  expect(inputsOf("shares.unsharePage")).toEqual([]);
  await press(page, "Stop sharing");
  await shows(page, "Stopped sharing.");
  expect(inputsOf("shares.unsharePage")).toEqual([{ shareId: SHARE }]);
  await vi.waitFor(() => expect(page.textContent).not.toContain("Copy of"));
  expect(refusedShares()).toEqual([]);
  const gone = await open(<SharedPage shareId={SHARE} />);
  await shows(gone, "This page isn’t shared with you");
  expect(gone.querySelector("iframe")).toBeNull();
}, 20_000);
