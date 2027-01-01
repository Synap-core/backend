// @vitest-environment jsdom
/**
 * `/welcome` in a real DOM (jsdom): what the keyboard and a screen reader get.
 *  - after "Skip for now" focus lands on the next step's heading, not on
 *    <body> (rules out focus lost when the pressed button unmounts);
 *  - skipping the last open step moves focus to the page title;
 *  - one status region is there from the first paint: it says loading while
 *    the steps are checked, then names where to start;
 *  - every tappable control carries the 44 px hit area (`min-h-11`).
 * Not covered: the look of the focus ring.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("../../_lib/keep-access/KeepYourAccess", () => ({
  KeepYourAccess: () => <div data-keep-access="" />,
}));
vi.mock("../../_lib/connect-agent/ConnectAgentGrid", () => ({
  ConnectAgentGrid: () => <div data-connect-agent-grid="" />,
}));

import { WelcomeView } from "./welcome-view";
import {
  memberSetupSteps,
  type AccountsFact,
  type MemberSetupFacts,
  type Read,
  type WelcomeStepId,
} from "./welcome-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const read = <T,>(data: T): Read<T> => ({ state: "read", data });
const base: MemberSetupFacts = {
  accounts: read<AccountsFact>({
    kind: "read",
    offered: [
      {
        providerId: "google-mail",
        name: "Gmail",
        connected: false,
        waitsOnApproval: false,
      },
    ],
  }),
  apps: read({ offered: 1, connected: 0 }),
  ai: read({ connected: 1 }),
  access: read({ passkeys: 1 }),
};

/** The island's job, in a test: skipping is state the view re-reads. */
function Harness({
  facts,
  asked = null,
}: {
  facts: MemberSetupFacts;
  asked?: WelcomeStepId | null;
}) {
  const [skipped, setSkipped] = useState<ReadonlySet<WelcomeStepId>>(new Set());
  return (
    <WelcomeView
      setup={memberSetupSteps({ ...facts, skipped }, { first: asked })}
      asked={asked}
      accounts={facts.accounts}
      apps={[
        {
          clientId: "https://crm.acme.example/",
          name: "Acme CRM",
          domain: "crm.acme.example",
          href: "https://crm.acme.example",
          verified: true,
        },
      ]}
      onSkip={(id) => setSkipped((s) => new Set([...s, id]))}
      onReopen={(id) =>
        setSkipped((s) => new Set([...s].filter((x) => x !== id)))
      }
      onRetry={() => {}}
      retrying={false}
    />
  );
}

let root: Root | undefined;
let host: HTMLElement | undefined;
async function mount(
  facts: MemberSetupFacts,
  asked: WelcomeStepId | null = null
) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<Harness facts={facts} asked={asked} />);
  });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

const skipButton = () =>
  [...document.querySelectorAll("button")].find((b) =>
    /Skip for now/.test(b.textContent ?? "")
  );
async function press(el: Element | undefined) {
  expect(el).toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
  });
}

describe("focus after Skip", () => {
  it("moves to the next step's heading", async () => {
    await mount(base);
    await press(skipButton());
    expect(document.activeElement?.id).toBe("welcome-apps");
    expect(document.activeElement?.tagName).toBe("H2");
  });

  it("moves to the page title when nothing is left", async () => {
    await mount({
      ...base,
      accounts: read<AccountsFact>({ kind: "read", offered: [] }),
    });
    // Only the apps step is open: skipping it completes the setup.
    await press(skipButton());
    expect(document.activeElement?.id).toBe("welcome-title");
  });
});

describe("opened on one step from Home (?step=)", () => {
  const facts = { ...base, access: read({ passkeys: 0 }) };
  it("draws that step open, puts the keyboard on it, and offers the way back", async () => {
    await mount(facts, "access");
    expect(document.activeElement?.id).toBe("welcome-access");
    expect(document.querySelector("[data-keep-access]")).not.toBeNull();
    expect(document.querySelector('a[href="/home"]')).not.toBeNull();
  });

  it("without it, access waits its turn and no door back is drawn", async () => {
    await mount(facts);
    expect(document.querySelector("[data-keep-access]")).toBeNull();
    expect(document.querySelector('a[href="/home"]')).toBeNull();
  });
});

describe("live region", () => {
  it("says loading in a polite status region", async () => {
    await mount({
      accounts: { state: "loading" },
      apps: { state: "loading" },
      ai: { state: "loading" },
      access: { state: "loading" },
    });
    const region = document.querySelector('[role="status"]');
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(region?.textContent).toContain("Checking what is left to do");
  });

  it("names where to start once the steps have arrived", async () => {
    await mount(base);
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      "Ready. Step 1 of 4: Connect your accounts"
    );
  });
});

describe("hit areas", () => {
  it("every button and link in the steps is at least 44 px", async () => {
    await mount(base);
    const controls = [...document.querySelectorAll("button, a")];
    expect(controls.length).toBeGreaterThan(0);
    for (const c of controls)
      expect(c.className, c.textContent ?? "").toContain("min-h-11");
  });
});
