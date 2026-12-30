// @vitest-environment jsdom
/**
 * The step panel on a process page, end to end on the host: the flow frame
 * (replaced by a probe holding the page's selection door) says which step,
 * and the page draws ONE side for it. Each row rules out one way it breaks:
 * a selection the page ignores, a frame mounted again by the selection, a
 * panel that will not close, two sides at once, a panel on a page that did
 * not ask for one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ProcessRead, ProcessStep } from "@synap-core/types/processes";
import type { FrameSelectionDoor } from "../content/frame-selection";

const PLAYBOOK = "11111111-1111-4111-8111-111111111111";
const SPACE = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  process: undefined as unknown,
  /** The page's address query (`?beside=` is an object open beside it). */
  search: "",
  /** The door the flow frame reports through (null: the page gave none). */
  door: undefined as unknown,
  /** How many times the flow frame mounted. */
  mounts: 0,
  /** Whether what a step makes was being read, per render. */
  gets: [] as boolean[],
  besideClosed: 0,
}));

vi.mock("../../../../lib/trpc", () => {
  const query = (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
      isLoading: false,
      isSuccess: true,
      isError: false,
      error: null,
      refetch: () => undefined,
    }),
  });
  const mutation = {
    useMutation: () => ({
      mutate: vi.fn(),
      mutateAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
  };
  return {
    trpc: {
      useUtils: () => ({}),
      playbooks: {
        process: query(() => h.process),
        get: {
          useQuery: (_input: unknown, opts: { enabled: boolean }) => {
            h.gets.push(opts.enabled);
            return { data: undefined, isError: opts.enabled };
          },
        },
        archive: mutation,
        update: mutation,
      },
      workspaces: {
        list: query(() => [{ id: SPACE, name: "Builder" }]),
        adminListAll: query(() => []),
      },
      needs: {
        forWorkspace: query(() => ({ coverage: { needs: [] } })),
        bind: mutation,
      },
      // `useProcessStatus` holds both status doors, whichever object it serves.
      automations: { activate: mutation, pause: mutation, trigger: mutation },
      users: { me: query(() => ({ id: "me" })) },
      profiles: { getEffectiveRenderers: query(() => null) },
      renderers: { status: query(() => null) },
      diagnose: { resolveOpen: query(() => undefined) },
    },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/processes/x",
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
vi.mock("../../beside/beside-host", () => ({
  useBeside: () => ({ close: () => void h.besideClosed++ }),
}));
// The flow frame: a probe that holds the door the page gave it.
vi.mock("../content/rendered-object", async () => {
  const { useFrameSelection } = await import("../content/frame-selection");
  return {
    RenderedObject: () => {
      h.door = useFrameSelection();
      useEffect(() => {
        h.mounts++;
      }, []);
      return <div data-the-flow="" />;
    },
  };
});

import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { ObjectPage } from "../object-page";
import type { ObjectFrame } from "../views/object-frame";
import { ProcessObject } from "../views/process-object";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

const step = (key: string, name: string): ProcessStep => ({
  key,
  name,
  goal: `Do ${name}.`,
  category: "work",
  runner: null,
  runnerKind: "ai",
  tools: [],
  requires: [],
  gate: null,
  subjectStatus: null,
  onApproved: null,
});

function processRead(): ProcessRead {
  return {
    playbook: {
      id: PLAYBOOK,
      name: "Analyze pod health",
      description: null,
      workspaceId: SPACE,
      status: "active",
      version: 1,
      executor: "is-agent",
      runner: null,
      scope: "session",
      subjectProfileSlug: null,
      preApprovedVersion: null,
      installedFrom: null,
      updateAvailable: null,
    },
    when: { automations: [], workers: [], manualStart: true },
    steps: [
      step("read-marks", "Read the marks"),
      step("file-pack", "File one pack"),
    ],
    checks: { criteria: [], gates: [] },
    moves: null,
    needs: [],
    skills: [],
    runs: {
      counts: {
        open: 0,
        needsYou: 0,
        doneThisWeek: 0,
        failedThisWeek: 0,
        total: 0,
      },
      recent: [],
    },
    health: { state: "running", reason: "running", runId: null },
    unavailable: [],
  } as unknown as ProcessRead;
}

let root: Root | null = null;
let host: HTMLDivElement;
const page = (stepPanel: boolean) => (
  <ProcessObject
    id={PLAYBOOK}
    frame={FRAME}
    viewerIsPodAdmin={false}
    stepPanel={stepPanel}
  />
);
function mount(stepPanel = true) {
  host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(page(stepPanel));
  });
}
const door = () => h.door as FrameSelectionDoor;
const select = (id: string, type: "step" | "playbook" = "step") =>
  act(() => door().select({ type, id }));
const side = () => host.querySelector("aside[data-step-panel]");

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.process = processRead();
  h.search = "";
  h.door = undefined;
  h.mounts = 0;
  h.gets = [];
  h.besideClosed = 0;
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

describe("a process page with the step panel", () => {
  it("draws the step its flow selects in ONE side, and never mounts the flow again", () => {
    mount();
    expect(side()).toBeNull();
    expect(door().opens).toBe("pass");
    select("file-pack");
    expect(host.querySelectorAll("aside").length).toBe(1);
    expect(side()?.textContent).toContain("File one pack");
    expect(side()?.textContent).toContain("Step 2 of 2");
    expect(side()?.textContent).toContain("Do File one pack.");
    // What it makes is read only now, and its failed read is said.
    expect(h.gets[0]).toBe(false);
    expect(h.gets[h.gets.length - 1]).toBe(true);
    expect(side()?.textContent).toContain("couldn’t be read");
    select("read-marks");
    expect(side()?.textContent).toContain("Step 1 of 2");
    expect(h.mounts).toBe(1);
  });

  it("closes by its Close and by Esc, and the selection is cleared", () => {
    mount();
    select("file-pack");
    const close = side()!.querySelector<HTMLButtonElement>(
      'button[aria-label="Close the step"]'
    )!;
    act(() => close.click());
    expect(side()).toBeNull();
    select("file-pack");
    expect(side()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(side()).toBeNull();
    expect(h.mounts).toBe(1);
  });

  it("is no side for a selection that names no step of this process", () => {
    mount();
    select("gone");
    expect(side()).toBeNull();
    select("file-pack", "playbook");
    expect(side()).toBeNull();
    act(() => door().select(null));
    expect(side()).toBeNull();
  });

  it("keeps one side per screen with an object open beside the page, both ways", () => {
    h.search = "beside=playbook%3Aabc";
    window.history.replaceState(null, "", "?beside=playbook%3Aabc");
    mount();
    // A step selected takes the place of the object open beside.
    select("file-pack");
    expect(h.besideClosed).toBe(1);
    expect(side()).not.toBeNull();
    h.search = "";
    window.history.replaceState(null, "", "?");
    act(() => root!.render(page(true)));
    expect(side()).not.toBeNull();
    // An object opened beside afterwards (from anywhere) drops the step.
    h.search = "beside=playbook%3Aabc";
    act(() => root!.render(page(true)));
    expect(side()).toBeNull();
    expect(h.besideClosed).toBe(1);
  });
});

describe("a process drawn without the step panel (the receiver card, beside)", () => {
  it("gives its flow no selection door and draws no side", () => {
    mount(false);
    expect(h.door).toBeNull();
    expect(side()).toBeNull();
    expect(host.querySelector("[data-step-panel-page]")).toBeNull();
    expect(host.querySelector("[data-the-flow]")).not.toBeNull();
  });
});
