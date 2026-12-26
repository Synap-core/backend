// @vitest-environment jsdom
/**
 * The GitHub account page (slice BE5, POC states 2a / 2b / 3), drawn by
 * `GithubAccountView` from a `code_host` row: the header holds ONE move only
 * when one applies, "What came in" waits for a space, the needs-you state
 * warns and sends the person to GitHub, and Disconnect sits behind ⋯.
 *
 * Stood in: `next/link` (its children), the list's `IntakeChip` (a label;
 * its own test is the list's), tRPC (the view makes no request) and the
 * language (English). NOT COVERED: the container's reads and writes (the
 * pglite test covers the doors), the look, the ⋯ menu's opened items.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("./sources-list", () => ({
  IntakeChip: ({ kind }: { kind: string }) => <span>{kind}</span>,
}));

import {
  GithubAccountView,
  type InstallationRead,
} from "./github-account-page";
import type { GithubAccountRow } from "./github-account-model";
import { en } from "./github-account-copy";
import type { ConnectionAction } from "../../../_lib/connections/connection-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  setAmbientCatalogLocale("en");
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

const ROW: GithubAccountRow = {
  id: "code_host:4242",
  name: "GitHub · acme",
  binding: "acme",
  workspaceId: "11111111-1111-4111-8111-111111111111",
  state: "live",
  intakes: [{ type: "code-activity", lastArrivalAt: null }],
};

const READY: InstallationRead = {
  kind: "ready",
  onRetry: () => {},
  installation: {
    installationId: "4242",
    account: { login: "acme", type: "Organization" },
    verifiedAs: "org_admin",
    repositories: {
      selection: "selected",
      names: ["acme/api", "acme/web"],
      truncated: false,
    },
  },
};

function draw(
  row: Partial<GithubAccountRow>,
  onChooseSpace = vi.fn(),
  actions?: readonly ConnectionAction[]
) {
  act(() => {
    root = createRoot(host);
    root.render(
      <GithubAccountView
        row={{ ...ROW, ...row }}
        spaceName="Builder"
        installation={READY}
        onChooseSpace={onChooseSpace}
        onDisconnect={() => {}}
        actions={actions}
      />
    );
  });
  return onChooseSpace;
}

/** The header's actions, by their visible words (⋯ is named "More actions"). */
const headerActions = () =>
  [
    ...host.querySelectorAll<HTMLElement>(
      "[data-header-actions] button, [data-header-actions] a"
    ),
  ].map((e) => e.textContent?.trim() || e.getAttribute("aria-label"));
const headings = () =>
  [...host.querySelectorAll("h2, h3")].map((h) => h.textContent?.trim());
/** Every control of the page (buttons and links), the count of ui-composition §0. */
const controls = () => host.querySelectorAll("button, a[href]").length;

describe("the GitHub account page", () => {
  it("live in a space: no filled button, what comes in and what came in", () => {
    draw({});
    expect(headerActions()).toEqual(["More actions"]);
    expect(headings()).toEqual(
      expect.arrayContaining(["What comes in", "What came in"])
    );
    // Lands in its space, a door to it, with one door to change it.
    const space = [...host.querySelectorAll("a")].find(
      (a) => a.textContent === "Builder"
    );
    expect(space?.getAttribute("href")).toBeTruthy();
    expect(host.textContent).toContain("Nothing has come in yet");
    // The rail: verified as, the repositories, the agents' access door.
    expect(host.textContent).toContain("Admin of acme");
    expect(host.textContent).toContain("acme/web");
    expect(
      [...host.querySelectorAll("a")].some(
        (a) => a.getAttribute("href") === "/settings/review#code-host"
      )
    ).toBe(true);
    expect(controls()).toBeLessThanOrEqual(15);
  });

  it("just connected (no space): the one move is Choose a space, nothing came in is not drawn", () => {
    const choose = draw({ workspaceId: null });
    expect(headerActions()).toEqual(["Choose a space", "More actions"]);
    expect(headings()).not.toContain("What came in");
    expect(host.textContent).toContain(
      "Choose where pull requests and checks land"
    );
    expect(host.textContent).toContain("No space yet");
    const button = [
      ...host.querySelectorAll<HTMLButtonElement>(
        "[data-header-actions] button"
      ),
    ].find((b) => b.textContent === "Choose a space")!;
    act(() => button.click());
    expect(choose).toHaveBeenCalledTimes(1);
    expect(controls()).toBeLessThanOrEqual(15);
  });

  it("needs you: a warning, and Open GitHub settings is the one move", () => {
    draw({ state: "needs_you" });
    expect(headerActions()).toEqual(["Open GitHub settings", "More actions"]);
    const open = [
      ...host.querySelectorAll<HTMLAnchorElement>("[data-header-actions] a"),
    ].find((a) => a.textContent === "Open GitHub settings");
    expect(open?.getAttribute("href")).toBe(
      "https://github.com/organizations/acme/settings/installations/4242"
    );
    expect(host.textContent).toContain("suspended on GitHub");
    expect(controls()).toBeLessThanOrEqual(15);
  });

  it("the server offering Reconnect makes it the ONE filled button (to GitHub's settings); Disconnect stays behind ⋯", () => {
    draw({ state: "needs_you" }, vi.fn(), ["reconnect", "disconnect"]);
    expect(headerActions()).toEqual(["Reconnect", "More actions"]);
    const a = host.querySelector<HTMLAnchorElement>("[data-header-actions] a");
    expect(a?.getAttribute("href")).toBe(
      "https://github.com/organizations/acme/settings/installations/4242"
    );
  });

  it("the server offering no Disconnect draws no ⋯ at all", () => {
    draw({}, vi.fn(), []);
    expect(headerActions()).toEqual([]);
  });

  it("a failed read of the installation says so with Try again, never an empty rail", () => {
    act(() => {
      root = createRoot(host);
      root.render(
        <GithubAccountView
          row={ROW}
          spaceName="Builder"
          installation={{ kind: "failed", onRetry: () => {} }}
          onChooseSpace={() => {}}
          onDisconnect={() => {}}
        />
      );
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn’t read this account’s details."
    );
    expect(host.textContent).toContain(en.retry);
  });
});
