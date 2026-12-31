// @vitest-environment jsdom
/**
 * Where the version chip opens the history, with the real beside host and
 * the real panel: beside the page when something opens beside; else (a
 * window under 640 px, the side panel switched off) in a sheet over the
 * page, which closes when the person opens a version on that page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HeroUIProvider } from "@heroui/react";

const DOC = "66666666-6666-4666-8666-666666666666";
const EMAIL = "a@example.com";
const h = vi.hoisted(() => ({ href: "" }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/open/document/x",
  useRouter: () => ({ push() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("../../../../lib/trpc", () => {
  const row = {
    id: "a-1",
    kind: "draft",
    releaseNumber: null,
    label: null,
    releasedBy: null,
    releasedByName: null,
    releasedAt: null,
    isCurrentRelease: false,
    authorKind: "ai",
    authorId: "ag-1",
    authorName: "Claude",
    createdAt: "2026-12-01T12:00:00.000Z",
    message: null,
  };
  const page = (versions: unknown[]) => ({
    versions,
    nextCursor: null,
    currentReleaseId: null,
    canRelease: false,
  });
  // Stable answers, one object per read.
  const read = (data: unknown) => {
    const answer = { data, isError: false, refetch: () => undefined };
    return { useQuery: () => answer };
  };
  const pages = {
    data: { pages: [page([row])] },
    isError: false,
    refetch: () => undefined,
    hasNextPage: false,
    isFetchingNextPage: false,
  };
  return {
    trpc: {
      users: { me: read({ id: "u-1" }) },
      proposals: { list: read({ items: [] }) },
      activity: { list: read({ items: [], nextCursor: null }) },
      comments: { list: read({ threads: [] }) },
      documents: {
        versions: {
          list: { ...read(page([])), useInfiniteQuery: () => pages },
        },
      },
    },
  };
});

import type { BesideWindow } from "../../beside/beside-actions";
import { BesideHost } from "../../beside/beside-host";
import { writeBesideOn } from "../../beside/beside-model";
import { VersionChip } from "./version-chip";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  h.href = `/open/document/${DOC}`;
  window.localStorage.clear();
  window.history.replaceState(null, "", h.href);
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

/** The page's chip in its host, in a window `wide` enough for a panel or not. */
async function page(wide: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: wide,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  const win: BesideWindow = {
    href: () => h.href,
    replace: (next) => {
      h.href = next;
    },
    activeElement: () => null,
    wide: () => wide,
    pageFallback: () => null,
    later: (run) => run(),
  };
  await act(async () =>
    root.render(
      <HeroUIProvider disableAnimation>
        <BesideHost email={EMAIL} canSwitchOff win={win}>
          <VersionChip documentId={DOC} />
        </BesideHost>
      </HeroUIProvider>
    )
  );
}

const click = (selector: string) =>
  act(async () => {
    const el = document.querySelector<HTMLElement>(selector);
    expect(el, selector).not.toBeNull();
    el!.click();
  });
const sheet = () =>
  document.querySelector('[role="dialog"] [data-time-panel="ok"]');

describe("where the version chip opens the history", () => {
  it("beside the page when the window fits a panel: no sheet", async () => {
    await page(true);
    await click("[data-version-chip]");
    expect(h.href).toContain(`beside=time%3A${DOC}`);
    expect(sheet()).toBeNull();
  });

  it("under 640 px: the same panel in a sheet, the address left alone", async () => {
    await page(false);
    expect(sheet()).toBeNull();
    await click("[data-version-chip]");
    expect(sheet()).not.toBeNull();
    expect(
      document.querySelector('[role="dialog"] [data-version-line]')
    ).not.toBeNull();
    expect(h.href).not.toContain("beside=");
  });

  it("side panels switched off: the sheet too, in a wide window", async () => {
    writeBesideOn(window.localStorage, EMAIL, false);
    await page(true);
    await click("[data-version-chip]");
    expect(sheet()).not.toBeNull();
    expect(h.href).not.toContain("beside=");
  });

  it("opening a version closes the sheet that lies over it", async () => {
    await page(false);
    await click("[data-version-chip]");
    await click('[data-version-mark="draft"] button');
    await click('[data-version-open="a-1"]');
    expect(window.location.search).toContain("at=a-1");
    expect(sheet()).toBeNull();
  });
});
