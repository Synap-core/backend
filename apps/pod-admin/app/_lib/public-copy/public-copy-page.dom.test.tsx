// @vitest-environment jsdom
/**
 * The public copy page (`/d/<token>`), mounted for real (jsdom) with the
 * root providers the layout mounts for it (`Providers publicPage`), against a
 * recording `fetch`:
 *   - the page makes ONE request, to the pod's public read, credentialless:
 *     nothing else asks the pod. Negative control: with the providers'
 *     `publicPage` branch removed, the console's providers mount and read
 *     `users.me` at once, and the first row goes red on the extra request;
 *   - the copy is drawn by the console's markdown renderer (title, day,
 *     text); a published web page runs in the scripts-only sandbox with the
 *     console's tokens and no other request, and is stopped when it leaves
 *     for another address; one with no published form is said, not run; a
 *     PDF is named as a PDF, never "no text";
 *   - a 404 is the one missing state, the same page whatever its body says;
 *     a 500 is a failure with Try again, which reads again and then draws
 *     the copy (never a calm "missing");
 *   - no internal id reaches the page, even one a door sent out of contract;
 *   - the page draws ONCE, in the language the server read from the request
 *     (no remount: one public read), and only a failure is an alert.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } =
    await import("../object/content/markdown-view");
  return { default: () => MarkdownView };
});

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: Record<string, unknown>) =>
    createElement("a", { href, ...rest }, children as ReactNode),
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) =>
    createElement(
      "button",
      { type: "button", onClick: props.onPress as () => void },
      props.children as ReactNode
    );
  return { ...real, Button };
});

import { resetPodAddress } from "../../../lib/pod-address";
import { Providers } from "../../providers";
import { PublicCopyPage } from "./public-copy-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const POD = "https://pod.acme.io";
const DOOR = `${POD}/api/hub/public/shares/tok-1`;

const COPY = {
  resourceType: "entity",
  title: "Offer for Ana",
  properties: {},
  body: { format: "markdown", content: "# Offer\n\nHello **Ana**." },
  publishedOn: "2026-12-14",
};

let answers: Array<{ status: number; body: unknown }> = [];
let calls: Array<{ url: string; init?: RequestInit }> = [];
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  setAmbientCatalogLocale("en");
  resetPodAddress();
  // next-themes (the public providers' theme) reads the system scheme.
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
      }) as unknown as MediaQueryList
  );
  calls = [];
  answers = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      calls.push({ url, init });
      const answer = answers.shift() ?? { status: 404, body: {} };
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { "Content-Type": "application/json" },
      });
    })
  );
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

async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mountPage(publicLocale?: "en" | "fr") {
  await act(async () => {
    root.render(
      <Providers
        podUrl={POD}
        publicPage
        publicLocale={publicLocale}
        identityId={null}
        consoleRole="member"
      >
        <PublicCopyPage token="tok-1" />
      </Providers>
    );
  });
  await settle();
}

const text = () => host.textContent ?? "";

describe("the public copy page reads ONE thing: the copy's public read", () => {
  it("one credentialless request, to the public door; the copy is drawn", async () => {
    answers = [{ status: 200, body: COPY }];
    await mountPage();
    expect(calls.map((c) => c.url)).toEqual([DOOR]);
    expect(calls[0]!.init).toMatchObject({ credentials: "omit" });
    expect(host.querySelector("h1")?.textContent).toBe("Offer for Ana");
    expect(text()).toContain("Hello Ana.");
    expect(text()).toMatch(/Published 14 Dec/);
    expect(
      host.querySelector("[data-public-copy]")?.getAttribute("data-public-copy")
    ).toBe("ready");
  });

  it("puts no internal id on the page, even ids a door sent out of contract", async () => {
    // The pod redacts ids before a copy leaves it (public-copy.pglite.test.ts
    // proves the read carries none); the page draws only the title, the day,
    // the plain values and the text, so a wider answer adds nothing.
    // Negative control: a property holding an object drawn as its JSON puts
    // the nested id on the page.
    const ids = [
      "0b6c3c1e-8d1f-4c55-9a43-6a2f1e0c9d11",
      "1c7d4d2f-9e2a-4d66-8b54-7b3a2f1d0e22",
      "2d8e5e3a-af3b-4e77-9c65-8c4b3a2e1f33",
      "3e9f6f4b-b04c-4f88-8d76-9d5c4b3f2a44",
    ];
    answers = [
      {
        status: 200,
        body: {
          ...COPY,
          resourceId: ids[0],
          workspaceId: ids[1],
          ownerId: ids[2],
          properties: { stage: "Draft", owner: { id: ids[3] } },
        },
      },
    ];
    await mountPage();
    expect(text()).toContain("Draft");
    const html = host.innerHTML;
    for (const id of ids) expect(html).not.toContain(id);
    expect(html).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    );
  });

  it("drawn ONCE in the reader's language the server read: one request, French from the first render", async () => {
    // The browser (jsdom) says en-US; the request's Accept-Language said
    // French. Negative control: a provider that re-resolves from the browser
    // after mount remounts the page in English and reads the copy twice.
    answers = [{ status: 200, body: COPY }];
    await mountPage("fr");
    expect(calls.map((c) => c.url)).toEqual([DOOR]);
    expect(text()).toContain("Publiée le");
    expect(text()).not.toContain("Published");
  });

  it("a published web page runs in the sandboxed frame, in the console's tokens, and asks the pod nothing more", async () => {
    // Negative control: the page as it was (a sentence for every html body)
    // draws no frame.
    const style = document.createElement("style");
    style.textContent = "body{--synap-color:red}";
    document.head.appendChild(style);
    try {
      const page =
        '<!doctype html><p style="color:var(--synap-color)">Hello Ana</p>';
      answers = [
        {
          status: 200,
          body: {
            ...COPY,
            body: { format: "html", content: "<p>RAW</p>", page },
          },
        },
      ];
      await mountPage();
      const frame = host.querySelector("iframe")!;
      expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
      expect(frame.getAttribute("title")).toBe("Offer for Ana");
      expect(frame.getAttribute("data-frame-reads")).toBe("none");
      const doc = frame.getAttribute("srcdoc")!;
      // The published form, never the raw body; the policy comes first.
      expect(doc).toContain("Hello Ana");
      expect(doc).not.toContain("RAW");
      expect(
        doc.startsWith(
          '<!doctype html><meta http-equiv="Content-Security-Policy"'
        )
      ).toBe(true);
      expect(doc).toContain("--synap-color:red");
      // A clicked link is handed to this page, never followed in the frame.
      expect(doc).toContain("synap:navigate");
      expect(calls.map((c) => c.url)).toEqual([DOOR]);
    } finally {
      style.remove();
    }
  });

  it("a web page fills the window under one bar: no card, its title for a screen reader only", async () => {
    answers = [
      {
        status: 200,
        body: {
          ...COPY,
          properties: {},
          body: { format: "html", content: "<p>x</p>", page: "<p>x</p>" },
        },
      },
    ];
    await mountPage();
    const frame = host.querySelector("iframe")!;
    expect(frame.className).toContain("h-full");
    expect(frame.className).not.toContain("80vh");
    expect(host.querySelector("h1")!.className).toContain("sr-only");
    expect(host.querySelector("h1")!.textContent).toBe("Offer for Ana");
    expect(host.querySelector("header time")).not.toBeNull();
    expect(host.querySelector("header")!.textContent).toContain("Shared copy");
  });

  it("a web page that leaves for another address is stopped, and can be run again", async () => {
    answers = [
      {
        status: 200,
        body: {
          ...COPY,
          body: { format: "html", content: "<p>x</p>", page: "<p>x</p>" },
        },
      },
    ];
    await mountPage();
    const frame = host.querySelector("iframe")!;
    // The page's own load, then the one that takes it away.
    act(() => {
      frame.dispatchEvent(new Event("load"));
      frame.dispatchEvent(new Event("load"));
    });
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    const again = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "Try again"
    )!;
    act(() => again.click());
    expect(host.querySelector("iframe")).not.toBeNull();
  });

  it("a PDF is named as a PDF, never as a copy with no text", async () => {
    answers = [{ status: 200, body: { ...COPY, body: null, file: "pdf" } }];
    await mountPage();
    expect(text()).toContain("This copy is a PDF file");
    expect(text()).not.toContain("has no text");
  });

  it("a web page with no published form is not run, and says so", async () => {
    answers = [
      {
        status: 200,
        body: { ...COPY, body: { format: "html", content: "<p>x</p>" } },
      },
    ];
    await mountPage();
    expect(host.querySelector("iframe")).toBeNull();
    expect(text()).toContain("This copy is a web page");
  });
});

describe("misses and failures", () => {
  it("404: the one missing state", async () => {
    answers = [{ status: 404, body: { error: "Not found" } }];
    await mountPage();
    expect(text()).toContain("This link doesn’t open a copy");
    expect(text()).not.toContain("Try again");
    // The page's answer, not an alarm: only a failure is announced.
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("500: a failure with Try again, which reads again and draws the copy", async () => {
    answers = [
      { status: 500, body: { error: "Internal error" } },
      { status: 200, body: COPY },
    ];
    await mountPage();
    expect(text()).toContain("The copy couldn’t be opened");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "The copy couldn’t be opened"
    );
    expect(text()).not.toContain("doesn’t open a copy");
    const retry = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "Try again"
    )!;
    await act(async () => {
      retry.click();
    });
    await settle();
    expect(calls.map((c) => c.url)).toEqual([DOOR, DOOR]);
    expect(host.querySelector("h1")?.textContent).toBe("Offer for Ana");
  });

  it("every miss draws the SAME page, whatever the door's body says", async () => {
    // The pod answers one 404 for a revoked, an expired and a never-minted
    // token; the page must not tell them apart from anything else it gets
    // (a body, a code). Negative control: a 404 that carries a code read as
    // `closed` turns the second page into another one.
    const pages: string[] = [];
    for (const body of [
      { error: "Not found" },
      { error: "Revoked", code: "revoked" },
      {},
    ]) {
      answers = [{ status: 404, body }];
      await mountPage();
      // The copy's region (the header's mark carries a per-root id).
      pages.push(host.querySelector("main")!.outerHTML);
      act(() => root.unmount());
      root = createRoot(host);
    }
    expect(pages[0]).toContain("This link doesn’t open a copy");
    expect(pages[1]).toBe(pages[0]);
    expect(pages[2]).toBe(pages[0]);
    expect(pages[0]).not.toMatch(/revoked/i);
  });

  it("public pages switched off: its own state, not a miss", async () => {
    answers = [
      {
        status: 403,
        body: { error: "…", code: "public_doors_disabled" },
      },
    ];
    await mountPage();
    expect(text()).toContain("This copy isn’t available right now");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});
