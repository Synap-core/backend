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
 *     text); a web page body is not drawn, and says so;
 *   - a 404 is the one missing state; a 500 is a failure with Try again,
 *     which reads again and then draws the copy (never a calm "missing").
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

async function mountPage() {
  await act(async () => {
    root.render(
      <Providers podUrl={POD} publicPage identityId={null} consoleRole="member">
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
    expect(text()).toMatch(/Copy from 14 Dec/);
    expect(
      host.querySelector("[data-public-copy]")?.getAttribute("data-public-copy")
    ).toBe("ready");
  });

  it("a web page body is not drawn here, and says so", async () => {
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
  });

  it("500: a failure with Try again, which reads again and draws the copy", async () => {
    answers = [
      { status: 500, body: { error: "Internal error" } },
      { status: 200, body: COPY },
    ];
    await mountPage();
    expect(text()).toContain("The copy couldn’t be opened");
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

  it("public pages switched off: its own state, not a miss", async () => {
    answers = [
      {
        status: 403,
        body: { error: "…", code: "public_doors_disabled" },
      },
    ];
    await mountPage();
    expect(text()).toContain("This copy isn’t available right now");
  });
});
